// Daily task reminders: "due tomorrow" and "overdue" emails for one-off tasks.
// Recurring habits are left to the morning digest, otherwise a daily task
// would email every day. Each reminder is sent once per occurrence
// (task_notifications dedupe key), so running this twice in a day is safe.

import { createAdminClient } from "@/lib/supabase/admin";
import { verifyCronRequest } from "@/lib/cron/auth";
import { getTenantTimezone } from "@/lib/services/tasks";
import { addDays, getTenantToday } from "@/lib/tasks/date-utils";
import { sendTaskEmail } from "@/lib/tasks/notify";

export const maxDuration = 300;

export async function GET(request: Request): Promise<Response> {
  return handle(request);
}

export async function POST(request: Request): Promise<Response> {
  return handle(request);
}

interface OccRow {
  id: string;
  task_id: string;
  owner_person_id: string;
  occurs_on: string;
  status: string;
  tasks: { title: string; kind: string; status: string; watcher_person_ids: string[] | null } | null;
}

async function handle(request: Request): Promise<Response> {
  const auth = verifyCronRequest({ getHeader: (name) => request.headers.get(name) });
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });

  const admin = createAdminClient();
  const { data: tenants, error } = await admin.from("tenants").select("slug");
  if (error || !tenants) {
    return Response.json({ error: error?.message ?? "Failed to fetch tenants" }, { status: 500 });
  }

  const results: Record<string, { dueTomorrow: number; overdue: number }> = {};
  for (const t of tenants) {
    const slug = t.slug as string;
    try {
      const tz = await getTenantTimezone(admin, slug);
      const today = getTenantToday(tz);
      const tomorrow = addDays(today, 1);
      const weekAgo = addDays(today, -7);

      const { data } = await admin
        .from("task_occurrences")
        .select("id, task_id, owner_person_id, occurs_on, status, tasks ( title, kind, status, watcher_person_ids )")
        .eq("tenant_slug", slug)
        .in("status", ["pending", "missed"])
        .gte("occurs_on", weekAgo)
        .lte("occurs_on", tomorrow);

      let dueTomorrow = 0;
      let overdue = 0;
      for (const r of (data ?? []) as unknown as OccRow[]) {
        const task = r.tasks;
        if (!task || task.kind !== "one_off" || task.status !== "active") continue;

        if (r.occurs_on === tomorrow && r.status === "pending") {
          dueTomorrow += await sendTaskEmail(admin, {
            kind: "due_tomorrow",
            tenantSlug: slug,
            taskId: r.task_id,
            occurrenceId: r.id,
            recipientPersonIds: [r.owner_person_id],
            taskTitle: task.title,
            headline: "This is due tomorrow.",
            facts: [`Due: ${r.occurs_on}`],
            dedupeKey: `${r.id}:due_tomorrow`,
          });
        } else if (r.occurs_on < today) {
          overdue += await sendTaskEmail(admin, {
            kind: "overdue",
            tenantSlug: slug,
            taskId: r.task_id,
            occurrenceId: r.id,
            recipientPersonIds: [r.owner_person_id, ...(task.watcher_person_ids ?? [])],
            taskTitle: task.title,
            headline: "This is past its due date. Finish it, or change the date and say why at the Friday review.",
            facts: [`Was due: ${r.occurs_on}`],
            dedupeKey: `${r.id}:overdue`,
          });
        }
      }
      results[slug] = { dueTomorrow, overdue };
    } catch (err) {
      console.error(`task-reminders failed for ${slug}:`, err);
    }
  }
  return Response.json({ ok: true, results });
}
