// Weekly Google Maps lead search (Sunday evening), for the tenants listed in
// PLACES_DISCOVERY_TENANTS (default "sippy"). Runs before Sippy Admin's
// Monday 06:30 import, so new qualified leads reach the sales agent that day.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { runPlacesDiscovery } from "@/lib/outbound/places-discovery";
import { isSerperPlacesConfigured } from "@/lib/scrape/serper-places";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

  const result = await withCronRun("places-discovery", async () => {
    if (!isSerperPlacesConfigured()) return { status: "skipped" as const, metadata: { note: "SERPER_API_KEY not set" } };
    const admin = createAdminClient();
    const tenants = (process.env.PLACES_DISCOVERY_TENANTS ?? "sippy").split(",").map((t) => t.trim()).filter(Boolean);
    const perTenant: Record<string, unknown> = {};
    let saved = 0;
    for (const slug of tenants) {
      const r = await runPlacesDiscovery(admin, slug);
      perTenant[slug] = r;
      saved += r.saved;
    }
    return { status: "ok" as const, rowsProcessed: saved, metadata: { perTenant } };
  });
  return NextResponse.json(result);
}

export const GET = POST;
