// Weekly competitor watch (Sunday 21:00 UTC, before Monday's market notes).
// For every tenant with settings.competitorWatch on: refresh competitor
// Instagram follower counts and add new web mentions to the Intel Feed,
// inside that tenant's own weekly Serper budget. See
// src/lib/intel/competitor-watch.ts. COMPETITOR_WATCH_DISABLED=true turns it
// off for everyone. Research only: nothing is sent, no AI call.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { isSerperConfigured, scrapeViaSerper } from "@/lib/scrape/serper-serp";
import { runCompetitorWatch } from "@/lib/intel/competitor-watch";
import { readCompetitorWatchConfig } from "@/lib/tenant-config/research-config";
import { estimatedQueryCost } from "@/lib/outbound/finder-targets";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const result = await withCronRun("competitor-watch", async () => {
    if (process.env.COMPETITOR_WATCH_DISABLED === "true") return { status: "skipped" as const, metadata: { note: "COMPETITOR_WATCH_DISABLED" } };
    if (!isSerperConfigured()) return { status: "skipped" as const, metadata: { note: "SERPER_API_KEY not set" } };
    const admin = createAdminClient();
    const { data: tenants, error } = await admin.from("tenants").select("slug, settings");
    if (error) throw new Error(error.message);
    const cost = estimatedQueryCost().usd;
    const search = (q: string, region: string) => scrapeViaSerper({ query: q, region, limit: 10 });

    const perTenant: Record<string, unknown> = {};
    let queries = 0;
    let estCostUsd = 0;
    let rows = 0;
    let failed = 0;
    for (const t of (tenants ?? []) as { slug: string; settings: Record<string, unknown> | null }[]) {
      const cfg = readCompetitorWatchConfig(t.settings);
      if (!cfg.enabled) continue;
      try {
        const r = await runCompetitorWatch(admin, t.slug, cfg, search, { costPerQueryUsd: cost });
        perTenant[t.slug] = r;
        queries += r.queries;
        estCostUsd += r.estCostUsd;
        rows += r.followersUpdated + r.cardsAdded;
        console.info(`[competitor-watch] ${t.slug}: ${r.queries} serper queries, est cost US$${r.estCostUsd.toFixed(4)}, ${r.followersUpdated} follower counts, ${r.cardsAdded} new cards`);
      } catch (err) {
        failed++;
        perTenant[t.slug] = { error: (err as Error).message.slice(0, 300) };
      }
    }
    return {
      status: failed ? ("partial" as const) : ("ok" as const),
      rowsProcessed: rows,
      metadata: { queries, estCostUsd: Math.round(estCostUsd * 10_000) / 10_000, perTenant },
    };
  });
  return NextResponse.json(result);
}

export const GET = POST;
