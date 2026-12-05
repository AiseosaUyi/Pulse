// Nightly Google Maps search (20:00 UTC, 21:00 Lagos).
// - sippy: the finder (src/lib/outbound/finder.ts) runs tonight's slice of
//   customer and partner searches, inside the old weekly query budget
//   (PLACES_WEEKLY_QUERY_BUDGET, default 24 a week, so 3 a night).
//   SIPPY_FINDER_DISABLED=true turns it off.
// - any other tenant in PLACES_DISCOVERY_TENANTS keeps the plain weekly
//   search, run on Sunday nights only, exactly as before.
// Sippy Admin imports the finds every morning through GET /api/v1/finds.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { runPlacesDiscovery } from "@/lib/outbound/places-discovery";
import { runSippyFinder } from "@/lib/outbound/finder";
import { isLagosSunday } from "@/lib/outbound/finder-targets";
import { isSerperPlacesConfigured } from "@/lib/scrape/serper-places";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const result = await withCronRun("places-discovery", async () => {
    if (!isSerperPlacesConfigured()) return { status: "skipped" as const, metadata: { note: "SERPER_API_KEY not set" } };
    const admin = createAdminClient();
    const now = new Date();
    const tenants = (process.env.PLACES_DISCOVERY_TENANTS ?? "sippy").split(",").map((t) => t.trim()).filter(Boolean);
    const perTenant: Record<string, unknown> = {};
    let saved = 0;
    let queries = 0;
    let estCostUsd = 0;
    for (const slug of tenants) {
      if (slug === "sippy") {
        if (process.env.SIPPY_FINDER_DISABLED === "true") {
          perTenant[slug] = { skipped: "SIPPY_FINDER_DISABLED" };
          continue;
        }
        const r = await runSippyFinder(admin, slug, now);
        perTenant[slug] = r;
        saved += r.newFinds;
        queries += r.queries;
        estCostUsd += r.estCostUsd;
        continue;
      }
      if (!isLagosSunday(now)) {
        perTenant[slug] = { skipped: "weekly search runs on Sunday nights" };
        continue;
      }
      const r = await runPlacesDiscovery(admin, slug, now);
      perTenant[slug] = r;
      saved += r.saved;
      queries += r.queries;
      estCostUsd += r.queries * 0.001;
    }
    return { status: "ok" as const, rowsProcessed: saved, metadata: { queries, estCostUsd: Math.round(estCostUsd * 10_000) / 10_000, perTenant } };
  });
  return NextResponse.json(result);
}

export const GET = POST;
