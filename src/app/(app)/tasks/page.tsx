import { redirect } from "next/navigation";
import { getCurrentTenant, getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getTaskApproverPersonIds, personIdsForUser } from "@/lib/tasks/notify";
import { isApproverFor } from "@/lib/tasks/workflow";
import {
  getBreaches,
  getOccurrencesForDate,
  getOverdueOccurrences,
  getStandupReport,
  getStreaksAndBreaches,
  getTenantPeople,
  getTenantTimezone,
} from "@/lib/services/tasks";
import { addDays, getTenantToday } from "@/lib/tasks/date-utils";
import { TasksView } from "@/components/tasks/TasksView";
import type {
  TaskOccurrence,
  TaskPriority,
  TaskKind,
  TaskRecurrence,
  ProofRequired,
  LinkedType,
  TaskStatus,
  WorkStatus,
} from "@/lib/types/tasks";

export const metadata = {
  title: "Tasks and habits",
};

export default async function TasksPage(props: {
  searchParams: Promise<{ tab?: string; task?: string }>;
}) {
  const searchParams = await props.searchParams;
  const currentTenant = await getCurrentTenant();
  const user = await getCurrentUser();

  if (!currentTenant || !user) {
    redirect("/login");
  }

  const tenantSlug = currentTenant.slug;
  const isAdmin = currentTenant.role === "owner" || currentTenant.role === "admin";
  const supabase = await createClient();
  const admin = createAdminClient();

  const timezone = await getTenantTimezone(supabase, tenantSlug);
  const todayStr = getTenantToday(timezone);

  // Calculate Monday of current week
  const [y, m, d] = todayStr.split("-").map(Number);
  const nowUtc = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = nowUtc.getUTCDay(); // 0=Sun .. 6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayStr = addDays(todayStr, diffToMonday);

  // Parallel data loading
  const [
    people,
    overdueOccurrences,
    todayOccurrences,
    streakGroups,
    breaches,
    standupReport,
  ] = await Promise.all([
    getTenantPeople(supabase, tenantSlug),
    getOverdueOccurrences(supabase, tenantSlug, todayStr),
    getOccurrencesForDate(supabase, tenantSlug, todayStr),
    getStreaksAndBreaches(supabase, tenantSlug, { days: 30 }),
    getBreaches(supabase, tenantSlug, addDays(todayStr, -30), todayStr),
    getStandupReport(supabase, tenantSlug, mondayStr, todayStr),
  ]);

  // Occurrences for Board view (last 14 days up to today + 7 days)
  const boardStart = addDays(todayStr, -14);
  const boardEnd = addDays(todayStr, 7);
  const { data: boardRaw } = await supabase
    .from("task_occurrences")
    .select(`${OCC_SELECT}`)
    .eq("tenant_slug", tenantSlug)
    .gte("occurs_on", boardStart)
    .lte("occurs_on", boardEnd)
    .neq("status", "skipped");

  const boardOccurrences = (boardRaw ?? []).map((r) => mapOccRow(r as Record<string, unknown>, tenantSlug));

  // Workflow board: every open one-off task (any date) plus one-offs done in the last 7 days.
  const [{ data: openRaw }, { data: doneRaw }] = await Promise.all([
    supabase
      .from("task_occurrences")
      .select(OCC_SELECT.replace("tasks (", "tasks!inner ("))
      .eq("tenant_slug", tenantSlug)
      .eq("tasks.kind", "one_off")
      .eq("tasks.status", "active")
      .in("status", ["pending", "missed"])
      .order("occurs_on", { ascending: true })
      .limit(400),
    supabase
      .from("task_occurrences")
      .select(OCC_SELECT.replace("tasks (", "tasks!inner ("))
      .eq("tenant_slug", tenantSlug)
      .eq("tasks.kind", "one_off")
      .eq("status", "done")
      .gte("completed_at", new Date(Date.now() - 7 * 86400000).toISOString())
      .order("completed_at", { ascending: false })
      .limit(100),
  ]);
  const workflowOccurrences = [...(openRaw ?? []), ...(doneRaw ?? [])].map((r) =>
    mapOccRow(r as unknown as Record<string, unknown>, tenantSlug)
  );

  const [approverPersonIds, userPersonIds] = await Promise.all([
    getTaskApproverPersonIds(admin, tenantSlug),
    personIdsForUser(admin, tenantSlug, user.id),
  ]);
  const isApprover = isApproverFor({ approverPersonIds, userPersonIds, role: currentTenant.role });

  // Streaks lookup by taskId
  const streaksByTaskId: Record<string, number> = {};
  for (const g of streakGroups) {
    for (const t of g.tasks) {
      streaksByTaskId[t.task.id] = t.currentStreak;
    }
  }

  return (
    <div className="p-4 md:p-8 max-w-[1200px]">
      <TasksView
        initialTab={searchParams.tab || "today"}
        people={people}
        overdueOccurrences={overdueOccurrences}
        todayOccurrences={todayOccurrences}
        boardOccurrences={boardOccurrences as TaskOccurrence[]}
        workflowOccurrences={workflowOccurrences}
        approverPersonIds={approverPersonIds}
        userPersonIds={userPersonIds}
        isApprover={isApprover}
        focusTaskId={searchParams.task ?? null}
        streakGroups={streakGroups}
        breaches={breaches}
        standupReport={standupReport}
        streaksByTaskId={streaksByTaskId}
        isAdmin={isAdmin}
        currentUserId={user.id}
        tenantSlug={tenantSlug}
      />
    </div>
  );
}

const OCC_SELECT = `
      id,
      tenant_slug,
      task_id,
      owner_person_id,
      occurs_on,
      due_at,
      status,
      completed_at,
      completed_by,
      completed_late,
      proof_url,
      proof_note,
      proof_image_path,
      metric_value,
      excused_by,
      excused_reason,
      work_status,
      approved_by,
      approved_at,
      created_at,
      tasks (
        id,
        tenant_slug,
        title,
        description,
        owner_person_id,
        created_by,
        priority,
        kind,
        start_date,
        end_date,
        due_date,
        due_time,
        recurrence,
        recurrence_days,
        recurrence_month_day,
        proof_required,
        proof_hint,
        metric_label,
        metric_target,
        tags,
        needs_approval,
        watcher_person_ids,
        linked_type,
        linked_id,
        status,
        paused_until,
        created_at,
        updated_at
      ),
      team_people (
        id,
        name
      )
    `;

// The joined owner is a partial TeamPerson (id and name only), as before this refactor.
function mapOccRow(r: Record<string, unknown>, tenantSlug: string): TaskOccurrence {
  return mapOccRowLoose(r, tenantSlug) as TaskOccurrence;
}

function mapOccRowLoose(r: Record<string, unknown>, tenantSlug: string) {
    const taskRaw = r.tasks as unknown as Record<string, unknown> | null;
    const ownerRaw = r.team_people as unknown as Record<string, unknown> | null;
    return {
      id: r.id as string,
      tenantSlug: r.tenant_slug as string,
      taskId: r.task_id as string,
      ownerPersonId: r.owner_person_id as string,
      occursOn: r.occurs_on as string,
      dueAt: r.due_at as string,
      status: r.status as TaskOccurrence["status"],
      completedAt: (r.completed_at as string) ?? null,
      completedBy: (r.completed_by as string) ?? null,
      completedLate: r.completed_late as boolean,
      proofUrl: (r.proof_url as string) ?? null,
      proofNote: (r.proof_note as string) ?? null,
      proofImagePath: (r.proof_image_path as string) ?? null,
      metricValue: r.metric_value !== null ? Number(r.metric_value) : null,
      excusedBy: (r.excused_by as string) ?? null,
      excusedReason: (r.excused_reason as string) ?? null,
      workStatus: ((r.work_status as WorkStatus) ?? "todo"),
      approvedBy: (r.approved_by as string) ?? null,
      approvedAt: (r.approved_at as string) ?? null,
      createdAt: r.created_at as string,
      checks: [],
      owner: ownerRaw
        ? {
            id: ownerRaw.id as string,
            tenantSlug,
            name: ownerRaw.name as string,
            userId: null,
            leadPersonId: null,
            active: true,
            createdAt: "",
          }
        : undefined,
      task: taskRaw
        ? {
            id: taskRaw.id as string,
            tenantSlug,
            title: taskRaw.title as string,
            description: (taskRaw.description as string) ?? null,
            ownerPersonId: r.owner_person_id as string,
            createdBy: (taskRaw.created_by as string) ?? "",
            priority: (taskRaw.priority as TaskPriority) ?? "normal",
            kind: (taskRaw.kind as TaskKind) ?? "recurring",
            startDate: (taskRaw.start_date as string) ?? "",
            endDate: (taskRaw.end_date as string) ?? null,
            dueDate: (taskRaw.due_date as string) ?? null,
            dueTime: (taskRaw.due_time as string) ?? null,
            recurrence: (taskRaw.recurrence as TaskRecurrence) ?? null,
            recurrenceDays: (taskRaw.recurrence_days as number[]) ?? null,
            recurrenceMonthDay: (taskRaw.recurrence_month_day as number) ?? null,
            proofRequired: (taskRaw.proof_required as ProofRequired) ?? "none",
            proofHint: (taskRaw.proof_hint as string) ?? null,
            metricLabel: (taskRaw.metric_label as string) ?? null,
            metricTarget: taskRaw.metric_target !== null && taskRaw.metric_target !== undefined ? Number(taskRaw.metric_target) : null,
            linkedType: (taskRaw.linked_type as LinkedType) ?? null,
            linkedId: (taskRaw.linked_id as string) ?? null,
            status: (taskRaw.status as TaskStatus) ?? "active",
            pausedUntil: (taskRaw.paused_until as string) ?? null,
            tags: (taskRaw.tags as string[]) ?? [],
            needsApproval: Boolean(taskRaw.needs_approval),
            watcherPersonIds: (taskRaw.watcher_person_ids as string[]) ?? [],
            createdAt: (taskRaw.created_at as string) ?? "",
            updatedAt: (taskRaw.updated_at as string) ?? "",
          }
        : undefined,
    };
}
