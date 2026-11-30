// Task emails: assigned, comment, mention, review requested, approved,
// changes requested, due tomorrow, overdue. Sent through Brevo, one email per
// recipient. Every send is recorded in task_notifications first; the unique
// (tenant, email, kind, dedupe_key) row means a retried action or a second
// cron run never emails the same thing twice. Never throws: a failed email
// must not fail the task action that triggered it.

import type { SupabaseClient } from "@supabase/supabase-js";
import { brevo } from "@/lib/email/brevo";

export type TaskEmailKind =
  | "assigned"
  | "comment"
  | "mention"
  | "review_requested"
  | "approved"
  | "changes_requested"
  | "status_changed"
  | "due_tomorrow"
  | "overdue";

export interface TaskEmail {
  kind: TaskEmailKind;
  tenantSlug: string;
  taskId: string;
  occurrenceId?: string | null;
  recipientPersonIds: string[];
  /** Person ids to leave out, normally whoever caused the email. */
  excludePersonIds?: string[];
  taskTitle: string;
  /** One plain sentence: what happened. */
  headline: string;
  /** Optional quoted text, e.g. the comment or the change request. */
  quote?: string | null;
  /** Optional facts shown under the headline, e.g. "Due: Fri 4 Dec". */
  facts?: string[];
  dedupeKey: string;
}

const looksLikeEmail = (s: string | null | undefined): s is string =>
  typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());

export function taskUrl(taskId: string): string {
  const base = (process.env.EMAIL_BASE_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/$/, "");
  return `${base}/tasks?tab=workflow&task=${encodeURIComponent(taskId)}`;
}

const SUBJECT_PREFIX: Record<TaskEmailKind, string> = {
  assigned: "Assigned to you",
  comment: "New comment",
  mention: "You were mentioned",
  review_requested: "Needs your review",
  approved: "Approved",
  changes_requested: "Changes needed",
  status_changed: "Moved",
  due_tomorrow: "Due tomorrow",
  overdue: "Overdue",
};

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function taskEmailHtml(params: {
  workspaceName: string;
  kind: TaskEmailKind;
  taskTitle: string;
  headline: string;
  quote?: string | null;
  facts?: string[];
  url: string;
}): string {
  const quote = params.quote?.trim()
    ? `<div style="margin:14px 0;padding:12px 14px;background:#f3f4f6;border-radius:8px;font-size:14px;color:#1f2937;line-height:1.5;white-space:pre-wrap;">${esc(params.quote.trim().slice(0, 1200))}</div>`
    : "";
  const facts = (params.facts ?? [])
    .map((f) => `<p style="margin:4px 0;font-size:13px;color:#4b5563;">${esc(f)}</p>`)
    .join("");
  const button =
    params.kind === "review_requested" ? "Review it" : params.kind === "changes_requested" ? "See what to change" : "Open the task";
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:#f9fafb;">
  <div style="max-width:560px;margin:32px auto;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;">
    <div style="padding:18px 28px;border-bottom:1px solid #e5e7eb;">
      <p style="margin:0;font-size:12px;color:#6b7280;">${esc(params.workspaceName)} · ${esc(SUBJECT_PREFIX[params.kind])}</p>
      <p style="margin:6px 0 0;font-size:17px;font-weight:600;color:#111827;">${esc(params.taskTitle)}</p>
    </div>
    <div style="padding:20px 28px 24px;">
      <p style="margin:0;font-size:14px;color:#374151;line-height:1.5;">${esc(params.headline)}</p>
      ${quote}${facts}
      <a href="${params.url}" style="display:inline-block;margin-top:16px;background:#111827;color:#fff;padding:10px 20px;border-radius:20px;text-decoration:none;font-size:13px;font-weight:600;">${button} →</a>
      <p style="margin:18px 0 0;font-size:11px;color:#9ca3af;">You get this because you're on this task in Pulse.</p>
    </div>
  </div>
</body>
</html>`;
}

/** team_people ids -> email addresses (team_people.email, else the login's email). Inactive people are skipped. */
export async function resolvePersonEmails(
  admin: SupabaseClient,
  tenantSlug: string,
  personIds: string[]
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(personIds.filter(Boolean))];
  if (ids.length === 0) return out;
  const { data } = await admin
    .from("team_people")
    .select("id, user_id, email, active")
    .eq("tenant_slug", tenantSlug)
    .in("id", ids);
  for (const p of data ?? []) {
    if (p.active === false) continue;
    let email = looksLikeEmail(p.email as string | null) ? (p.email as string) : null;
    if (!email && p.user_id) {
      try {
        const { data: u } = await admin.auth.admin.getUserById(p.user_id as string);
        email = looksLikeEmail(u?.user?.email) ? (u!.user!.email as string) : null;
      } catch {
        email = null;
      }
    }
    if (email) out.set(p.id as string, email.trim().toLowerCase());
  }
  return out;
}

/** The team_people ids that belong to a login in this workspace. */
export async function personIdsForUser(
  admin: SupabaseClient,
  tenantSlug: string,
  userId: string
): Promise<string[]> {
  const { data } = await admin
    .from("team_people")
    .select("id")
    .eq("tenant_slug", tenantSlug)
    .eq("user_id", userId);
  return (data ?? []).map((r) => r.id as string);
}

export async function getTaskApproverPersonIds(admin: SupabaseClient, tenantSlug: string): Promise<string[]> {
  const { data } = await admin.from("tenants").select("settings").eq("slug", tenantSlug).single();
  const ids = (data?.settings as Record<string, unknown> | null)?.taskApproverPersonIds;
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Approver person ids to email. With no approvers set, falls back to the
 * team people of workspace owners and admins.
 */
export async function approverRecipients(admin: SupabaseClient, tenantSlug: string): Promise<string[]> {
  const configured = await getTaskApproverPersonIds(admin, tenantSlug);
  if (configured.length > 0) return configured;
  const { data: members } = await admin
    .from("memberships")
    .select("user_id, role")
    .eq("tenant_slug", tenantSlug)
    .in("role", ["owner", "admin"]);
  const userIds = (members ?? []).map((m) => m.user_id as string);
  if (userIds.length === 0) return [];
  const { data: people } = await admin
    .from("team_people")
    .select("id")
    .eq("tenant_slug", tenantSlug)
    .in("user_id", userIds);
  return (people ?? []).map((p) => p.id as string);
}

async function workspaceName(admin: SupabaseClient, tenantSlug: string): Promise<string> {
  const { data } = await admin.from("tenants").select("name").eq("slug", tenantSlug).single();
  return (data?.name as string) || tenantSlug;
}

/** Sends one task email to each recipient. Returns how many were sent. */
export async function sendTaskEmail(admin: SupabaseClient, email: TaskEmail): Promise<number> {
  try {
    const exclude = new Set(email.excludePersonIds ?? []);
    const ids = [...new Set(email.recipientPersonIds)].filter((id) => id && !exclude.has(id));
    if (ids.length === 0) return 0;
    const emails = await resolvePersonEmails(admin, email.tenantSlug, ids);
    if (emails.size === 0) return 0;

    const name = await workspaceName(admin, email.tenantSlug);
    const subject = `[${name}] ${SUBJECT_PREFIX[email.kind]}: ${email.taskTitle}`.slice(0, 180);
    const html = taskEmailHtml({
      workspaceName: name,
      kind: email.kind,
      taskTitle: email.taskTitle,
      headline: email.headline,
      quote: email.quote,
      facts: email.facts,
      url: taskUrl(email.taskId),
    });

    let sent = 0;
    for (const to of new Set(emails.values())) {
      // Claim the send first: a duplicate key means it already went out.
      const { data: claimed, error: claimErr } = await admin
        .from("task_notifications")
        .upsert(
          {
            tenant_slug: email.tenantSlug,
            task_id: email.taskId,
            occurrence_id: email.occurrenceId ?? null,
            recipient_email: to,
            kind: email.kind,
            dedupe_key: email.dedupeKey,
          },
          { onConflict: "tenant_slug,recipient_email,kind,dedupe_key", ignoreDuplicates: true }
        )
        .select("id");
      if (claimErr || !claimed || claimed.length === 0) continue;
      const rowId = claimed[0].id as number;

      try {
        await brevo.transactionalEmails.sendTransacEmail({
          sender: {
            name: "Pulse",
            email: process.env.BREVO_FROM_EMAIL ?? "digest@pulse.gruve.events",
          },
          to: [{ email: to }],
          subject,
          htmlContent: html,
        });
        await admin.from("task_notifications").update({ sent_at: new Date().toISOString() }).eq("id", rowId);
        sent++;
      } catch (err) {
        await admin
          .from("task_notifications")
          .update({ error: err instanceof Error ? err.message.slice(0, 500) : "send failed" })
          .eq("id", rowId);
      }
    }
    return sent;
  } catch (err) {
    console.error("sendTaskEmail failed:", err);
    return 0;
  }
}
