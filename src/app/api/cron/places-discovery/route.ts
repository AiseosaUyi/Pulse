// Nightly Google Maps search (20:00 UTC, 21:00 Lagos), for every tenant.
// - A tenant whose settings.finder is on and has targets runs the finder
//   (src/lib/outbound/finder.ts): tonight's slice of its customer and partner
//   searches, inside its own weekly query budget (finder.weeklyQueryBudget,
//   shared over seven nights). Edit it with PATCH /api/v1/config.
// - A tenant listed in PLACES_DISCOVERY_TENANTS with no finder settings keeps
//   the plain weekly search on Sunday nights (places-discovery.ts).
// FINDER_DISABLED=true turns every finder off. Research only: nothing is sent.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { runPlacesDiscovery } from "@/lib/outbound/places-discovery";
import { runFinder } from "@/lib/outbound/finder";
import { isLagosSunday } from "@/lib/outbound/finder-targets";
import { isSerperPlacesConfigured } from "@/lib/scrape/serper-places";
import { finderIsRunnable, readFinderConfig } from "@/lib/tenant-config/research-config";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const result = await withCronRun("places-discovery", async () => {
    if (!isSerperPlacesConfigured()) return { status: "skipped" as const, metadata: { note: "SERPER_API_KEY not set" } };
    const admin = createAdminClient();
    const now = new Date();
    const weeklyTenants = new Set(
      (process.env.PLACES_DISCOVERY_TENANTS ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    );
    const { data: tenants, error } = await admin.from("tenants").select("slug, settings");
    if (error) throw new Error(error.message);

    const perTenant: Record<string, unknown> = {};
    let saved = 0;
    let queries = 0;
    let estCostUsd = 0;
    for (const t of (tenants ?? []) as { slug: string; settings: Record<string, unknown> | null }[]) {
      const cfg = readFinderConfig(t.settings);
      if (finderIsRunnable(cfg)) {
        if (process.env.FINDER_DISABLED === "true") {
          perTenant[t.slug] = { skipped: "FINDER_DISABLED" };
          continue;
        }
        try {
          const r = await runFinder(admin, t.slug, cfg, now);
          perTenant[t.slug] = r;
          saved += r.newFinds;
          queries += r.queries;
          estCostUsd += r.estCostUsd;
        } catch (err) {
          perTenant[t.slug] = { error: (err as Error).message.slice(0, 300) };
        }
        continue;
      }
      if (!weeklyTenants.has(t.slug)) continue;
      if (!isLagosSunday(now)) {
        perTenant[t.slug] = { skipped: "weekly search runs on Sunday nights" };
        continue;
      }
      const r = await runPlacesDiscovery(admin, t.slug, now);
      perTenant[t.slug] = r;
      saved += r.saved;
      queries += r.queries;
      estCostUsd += r.queries * 0.001;
    }
    return { status: "ok" as const, rowsProcessed: saved, metadata: { queries, estCostUsd: Math.round(estCostUsd * 10_000) / 10_000, perTenant } };
  });
  return NextResponse.json(result);
}

export const GET = POST;
