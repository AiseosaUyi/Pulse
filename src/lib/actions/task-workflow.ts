"use server";

// Workflow board actions: move a card between columns, approve, send back for
// changes, and set who approves. The rules live in lib/tasks/workflow.ts; this
// file loads the occurrence, checks permission, carries out the decision and
// sends the emails.

import { revalidatePath } from "next/cache";
import { getCurrentTenant, requireUser } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  addTaskComment,
  completeOccurrence,
  logTaskEvent,
  uncompleteOccurrence,
} from "@/lib/services/tasks";
import { decideMove, columnFor, isApproverFor, COLUMN_LABEL, type BoardColumn } from "@/lib/tasks/workflow";
import {
  approverRecipients,
  getTaskApproverPersonIds,
  personIdsForUser,
  sendTaskEmail,
} from "@/lib/tasks/notify";
import type { WorkStatus } from "@/lib/types/tasks";
import { WORK_STATUSES } from "@/lib/types/tasks";

type Result = { success: true; movedTo?: BoardColumn; message?: string } | { success: false; error: string };

interface LoadedOcc {
  id: string;
  taskId: string;
  status: string;
  workStatus: WorkStatus;
  ownerPersonId: string;
  occursOn: string;
  title: string;
  needsApproval: boolean;
  createdBy: string | null;
  watcherPersonIds: string[];
}

async function context() {
  const user = await requireUser();
  const tenant = await getCurrentTenant();
  if (!tenant) return null;
  const admin = createAdminClient();
  const [userPersonIds, approverIds] = await Promise.all([
    personIdsForUser(admin, tenant.slug, user.id),
    getTaskApproverPersonIds(admin, tenant.slug),
  ]);
  const isAdmin = tenant.role === "owner" || tenant.role === "admin";
  const isApprover = isApproverFor({ approverPersonIds: approverIds, userPersonIds, role: tenant.role });
  return { user, tenant, admin, userPersonIds, isAdmin, isApprover };
}

async function loadOcc(
  admin: ReturnType<typeof createAdminClient>,
  tenantSlug: string,
  occurrenceId: string
): Promise<LoadedOcc | null> {
  const { data } = await admin
    .from("task_occurrences")
    .select(
      "id, task_id, status, work_status, owner_person_id, occurs_on, tasks ( title, needs_approval, created_by, watcher_person_ids )"
    )
    .eq("id", occurrenceId)
    .eq("tenant_slug", tenantSlug)
    .single();
  if (!data) return null;
  const t = data.tasks as unknown as {
    title: string;
    needs_approval: boolean | null;
    created_by: string | null;
    watcher_person_ids: string[] | null;
  } | null;
  return {
    id: data.id as string,
    taskId: data.task_id as string,
    status: data.status as string,
    workStatus: ((data.work_status as WorkStatus) ?? "todo"),
    ownerPersonId: data.owner_person_id as string,
    occursOn: data.occurs_on as string,
    title: t?.title ?? "Task",
    needsApproval: Boolean(t?.needs_approval),
    createdBy: t?.created_by ?? null,
    watcherPersonIds: t?.watcher_person_ids ?? [],
  };
}

async function setWorkStatus(
  admin: ReturnType<typeof createAdminClient>,
  tenantSlug: string,
  occurrenceId: string,
  workStatus: WorkStatus
) {
  return admin
    .from("task_occurrences")
    .update({ work_status: workStatus, work_status_updated_at: new Date().toISOString() })
    .eq("id", occurrenceId)
    .eq("tenant_slug", tenantSlug)
    .in("status", ["pending", "missed"]);
}

function revalidate() {
  revalidatePath("/tasks");
  revalidatePath("/dashboard");
}

async function actorName(admin: ReturnType<typeof createAdminClient>, tenantSlug: string, userPersonIds: string[]) {
  if (userPersonIds.length === 0) return "Someone";
  const { data } = await admin.from("team_people").select("name").eq("tenant_slug", tenantSlug).eq("id", userPersonIds[0]).single();
  return (data?.name as string) || "Someone";
}

export async function moveOccurrenceAction(occurrenceId: string, to: BoardColumn): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { success: false, error: "No active workspace" };
  const { user, tenant, admin, userPersonIds, isAdmin, isApprover } = ctx;

  if (to !== "done" && !WORK_STATUSES.includes(to as WorkStatus)) {
    return { success: false, error: "Unknown column" };
  }
  const occ = await loadOcc(admin, tenant.slug, occurrenceId);
  if (!occ) return { success: false, error: "Task not found" };

  const isOwner = userPersonIds.includes(occ.ownerPersonId);
  if (!isOwner && !isAdmin && !isApprover) {
    return { success: false, error: "Only the person on this task, an approver or an admin can move it" };
  }

  const from = columnFor({ status: occ.status, workStatus: occ.workStatus });
  if (!from) return { success: false, error: "Excused or skipped tasks can't be moved" };

  const decision = decideMove({ from, to, needsApproval: occ.needsApproval, isApprover });
  const who = await actorName(admin, tenant.slug, userPersonIds);

  switch (decision.kind) {
    case "noop":
      return { success: true, movedTo: from };
    case "error":
      return { success: false, error: decision.error };

    case "set": {
      const { error } = await setWorkStatus(admin, tenant.slug, occ.id, decision.workStatus);
      if (error) return { success: false, error: error.message };
      await logTaskEvent(admin, tenant.slug, {
        taskId: occ.taskId,
        occurrenceId: occ.id,
        actor: user.id,
        action: "moved",
        payload: { from, to: decision.workStatus },
      });
      if (decision.notifyApprovers) {
        await sendTaskEmail(admin, {
          kind: "review_requested",
          tenantSlug: tenant.slug,
          taskId: occ.taskId,
          occurrenceId: occ.id,
          recipientPersonIds: await approverRecipients(admin, tenant.slug),
          excludePersonIds: userPersonIds,
          taskTitle: occ.title,
          headline: `${who} finished this and it's waiting for your approval.`,
          dedupeKey: `${occ.id}:review:${Date.now()}`,
        });
      } else if (!isOwner) {
        await sendTaskEmail(admin, {
          kind: "status_changed",
          tenantSlug: tenant.slug,
          taskId: occ.taskId,
          occurrenceId: occ.id,
          recipientPersonIds: [occ.ownerPersonId],
          excludePersonIds: userPersonIds,
          taskTitle: occ.title,
          headline: `${who} moved your task to ${COLUMN_LABEL[decision.workStatus]}.`,
          dedupeKey: `${occ.id}:moved:${Date.now()}`,
        });
      }
      revalidate();
      const message =
        to === "done" && decision.workStatus === "in_review"
          ? "Sent for approval. It moves to Done once an approver approves it."
          : undefined;
      return { success: true, movedTo: decision.workStatus, message };
    }

    case "complete": {
      const res = await completeOccurrence(admin, tenant.slug, {
        occurrenceId: occ.id,
        completedBy: user.id,
        isAdmin: isAdmin || isApprover,
      });
      if (!res.ok) return { success: false, error: res.error ?? "Couldn't mark it done" };
      if (decision.approvedByMover) {
        await admin
          .from("task_occurrences")
          .update({ approved_by: user.id, approved_at: new Date().toISOString() })
          .eq("id", occ.id)
          .eq("tenant_slug", tenant.slug);
        await logTaskEvent(admin, tenant.slug, {
          taskId: occ.taskId,
          occurrenceId: occ.id,
          actor: user.id,
          action: "approved",
        });
      }
      if (!isOwner || decision.approvedByMover) {
        await sendTaskEmail(admin, {
          kind: decision.approvedByMover ? "approved" : "status_changed",
          tenantSlug: tenant.slug,
          taskId: occ.taskId,
          occurrenceId: occ.id,
          recipientPersonIds: [occ.ownerPersonId, ...occ.watcherPersonIds],
          excludePersonIds: userPersonIds,
          taskTitle: occ.title,
          headline: decision.approvedByMover ? `${who} approved this. It's done.` : `${who} marked this done.`,
          dedupeKey: `${occ.id}:done:${Date.now()}`,
        });
      }
      revalidate();
      return { success: true, movedTo: "done" };
    }

    case "reopen": {
      const res = await uncompleteOccurrence(admin, tenant.slug, occ.id, user.id, isAdmin || isApprover);
      if (!res.ok) return { success: false, error: res.error ?? "Couldn't reopen it" };
      await setWorkStatus(admin, tenant.slug, occ.id, decision.workStatus);
      await admin
        .from("task_occurrences")
        .update({ approved_by: null, approved_at: null })
        .eq("id", occ.id)
        .eq("tenant_slug", tenant.slug);
      await logTaskEvent(admin, tenant.slug, {
        taskId: occ.taskId,
        occurrenceId: occ.id,
        actor: user.id,
        action: "reopened",
        payload: { to: decision.workStatus },
      });
      revalidate();
      return { success: true, movedTo: decision.workStatus };
    }
  }
}

export async function approveOccurrenceAction(occurrenceId: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { success: false, error: "No active workspace" };
  if (!ctx.isApprover) return { success: false, error: "Only an approver can approve this" };
  return moveOccurrenceAction(occurrenceId, "done");
}

export async function requestChangesAction(occurrenceId: string, note: string): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { success: false, error: "No active workspace" };
  const { user, tenant, admin, userPersonIds, isApprover } = ctx;
  if (!isApprover) return { success: false, error: "Only an approver can send work back for changes" };
  const text = note.trim();
  if (!text) return { success: false, error: "Say what needs to change" };

  const occ = await loadOcc(admin, tenant.slug, occurrenceId);
  if (!occ) return { success: false, error: "Task not found" };
  if (occ.status === "done") {
    const res = await uncompleteOccurrence(admin, tenant.slug, occ.id, user.id, true);
    if (!res.ok) return { success: false, error: res.error ?? "Couldn't reopen it" };
  }
  const { error } = await setWorkStatus(admin, tenant.slug, occ.id, "changes_requested");
  if (error) return { success: false, error: error.message };

  await addTaskComment(admin, tenant.slug, {
    taskId: occ.taskId,
    occurrenceId: occ.id,
    author: user.id,
    body: `Changes needed: ${text}`,
  });
  await logTaskEvent(admin, tenant.slug, {
    taskId: occ.taskId,
    occurrenceId: occ.id,
    actor: user.id,
    action: "changes_requested",
  });
  const who = await actorName(admin, tenant.slug, userPersonIds);
  await sendTaskEmail(admin, {
    kind: "changes_requested",
    tenantSlug: tenant.slug,
    taskId: occ.taskId,
    occurrenceId: occ.id,
    recipientPersonIds: [occ.ownerPersonId, ...occ.watcherPersonIds],
    excludePersonIds: userPersonIds,
    taskTitle: occ.title,
    headline: `${who} looked at this and asked for changes.`,
    quote: text,
    dedupeKey: `${occ.id}:changes:${Date.now()}`,
  });
  revalidate();
  return { success: true, movedTo: "changes_requested" };
}

export async function setTaskApproversAction(personIds: string[]): Promise<Result> {
  const ctx = await context();
  if (!ctx) return { success: false, error: "No active workspace" };
  const { tenant, admin, isAdmin } = ctx;
  if (!isAdmin) return { success: false, error: "Only owners and admins can choose approvers" };

  const ids = [...new Set(personIds)];
  if (ids.length > 0) {
    const { data } = await admin
      .from("team_people")
      .select("id")
      .eq("tenant_slug", tenant.slug)
      .eq("active", true)
      .in("id", ids);
    if ((data ?? []).length !== ids.length) return { success: false, error: "Pick active team people only" };
  }
  // Read-modify-write the settings jsonb (same pattern as other settings writers).
  const { data: row } = await admin.from("tenants").select("settings").eq("slug", tenant.slug).single();
  const settings = { ...((row?.settings as Record<string, unknown>) ?? {}), taskApproverPersonIds: ids };
  const { error: upErr } = await admin.from("tenants").update({ settings }).eq("slug", tenant.slug);
  if (upErr) return { success: false, error: upErr.message };
  revalidate();
  return { success: true };
}
