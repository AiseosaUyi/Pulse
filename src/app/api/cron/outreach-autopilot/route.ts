// Every 30 minutes: read replies, send the daily approval digest, send
// approved outreach email. Only workspaces whose mailbox an owner turned on
// are touched. See src/lib/outreach-autopilot/runner.ts.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { listEnabledMailboxTenants } from "@/lib/outreach-autopilot/mailbox";
import { runAutopilotForTenant, type TenantPassResult } from "@/lib/outreach-autopilot/runner";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  // No workspace has its mailbox on: stop here. No IMAP, no AI, no
  // cron_runs row every 30 minutes (it ran 595 times doing nothing). One
  // "skipped" row a day still lands so System health shows the job alive.
  const admin = createAdminClient();
  const tenants = await listEnabledMailboxTenants(admin);
  if (tenants.length === 0) {
    const dayStart = new Date();
    dayStart.setUTCHours(0, 0, 0, 0);
    const { count } = await admin
      .from("cron_runs")
      .select("id", { count: "exact", head: true })
      .eq("job_name", "outreach-autopilot")
      .gte("started_at", dayStart.toISOString());
    if ((count ?? 0) === 0) {
      await withCronRun("outreach-autopilot", async () => ({
        status: "skipped" as const,
        metadata: { note: "No enabled mailbox" },
      }));
    }
    return NextResponse.json({ status: "skipped", note: "No enabled mailbox" });
  }

  const result = await withCronRun("outreach-autopilot", async () => {
    const passes: TenantPassResult[] = [];
    // Stop claiming new sends well before the 300s function limit.
    const deadlineMs = Date.now() + 240_000;
    for (const slug of tenants) {
      // One workspace's failure (bad key, bad config) must not stop the others.
      try {
        passes.push(await runAutopilotForTenant(admin, slug, new Date(), deadlineMs));
      } catch (err) {
        passes.push({
          tenantSlug: slug,
          replies: 0,
          replyDrafts: 0,
          bounces: 0,
          emailsFound: 0,
          composed: 0,
          followUps: 0,
          digestSent: false,
          send: null,
          errors: [`run: ${err instanceof Error ? err.message : String(err)}`],
        });
      }
    }
    const errors = passes.flatMap((p) => p.errors.map((e) => `${p.tenantSlug}: ${e}`));
    return {
      status: errors.length ? ("partial" as const) : ("ok" as const),
      rowsProcessed: passes.reduce((n, p) => n + (p.send?.sent ?? 0), 0),
      metadata: { passes, errors },
    };
  });

  return NextResponse.json(result);
}
