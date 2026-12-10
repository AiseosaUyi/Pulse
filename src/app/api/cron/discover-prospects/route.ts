// Nightly prospect discovery cron. For each tenant, runs every
// prospect_searches row through the shared runner.
//
// Cost guards (10 Dec 2026):
// - Per-tenant switch: tenants.settings.prospectDiscovery.enabled = false
//   skips the tenant (default on). Migration 123 sets it off for Sippy,
//   whose site: searches Serper's free plan rejects (19 searches a day,
//   0 leads). A setting was picked over "skip after 7 empty runs" because
//   cron_runs is one global row per run (no per-tenant history) and an
//   auto-skip has no safe way to turn itself back on.
// - Serper blocked today (out of credits): the whole run is skipped, and the
//   first such error in a run stops the remaining searches.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { executeProspectSearch } from "@/lib/services/prospect-searches-runner";
import { isProviderBlockedToday, noteProviderError } from "@/lib/providers/provider-blocks";
import { isProspectDiscoveryEnabled } from "@/lib/tenant-config/prospect-discovery";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface TenantRow {
  slug: string;
  name: string;
  settings: Record<string, unknown> | null;
}

interface SearchRow {
  id: string;
  tenant_slug: string;
  name: string;
}

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const result = await withCronRun("discover-prospects", async () => {
  const admin = createAdminClient();

  const blocked = await isProviderBlockedToday(admin, "serper");
  if (blocked) {
    return { status: "skipped" as const, rowsProcessed: 0, metadata: { note: "Serper blocked today", reason: blocked } };
  }

  let serperBlocked: string | null = null;
  const summary = {
    tenantsSkipped: [] as string[],
    tenantsProcessed: 0,
    searchesRun: 0,
    inserted: 0,
    qualified: 0,
    skipped: 0,
    failed: 0,
    errors: [] as Array<{
      tenant: string;
      search?: string;
      message: string;
    }>,
  };

  const { data: tenants, error: tenantsErr } = await admin
    .from("tenants")
    .select("slug, name, settings");
  if (tenantsErr || !tenants) {
    throw new Error(tenantsErr?.message ?? "Failed to list tenants");
  }

  for (const tenant of tenants as TenantRow[]) {
    if (serperBlocked) break;
    if (!isProspectDiscoveryEnabled(tenant.settings)) {
      summary.tenantsSkipped.push(tenant.slug);
      continue;
    }
    summary.tenantsProcessed += 1;

    const { data: searches, error: searchesErr } = await admin
      .from("prospect_searches")
      .select("id, tenant_slug, name")
      .eq("tenant_slug", tenant.slug);
    if (searchesErr || !searches) continue;

    for (const search of searches as SearchRow[]) {
      if (serperBlocked) break;
      summary.searchesRun += 1;
      try {
        const outcome = await executeProspectSearch(tenant.slug, search.id);
        summary.inserted += outcome.insertedCount;
        summary.qualified += outcome.qualifiedCount;
        summary.skipped += outcome.skippedCount;
        if (outcome.errors.length > 0) {
          serperBlocked = await noteProviderError(admin, "serper", outcome.errors.join("; "));
          summary.failed += 1;
          summary.errors.push({
            tenant: tenant.slug,
            search: search.name,
            message: outcome.errors.join("; "),
          });
        }
      } catch (err) {
        serperBlocked = await noteProviderError(admin, "serper", err instanceof Error ? err.message : String(err));
        summary.failed += 1;
        summary.errors.push({
          tenant: tenant.slug,
          search: search.name,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

    const status =
      summary.failed === 0 ? "ok" : summary.inserted > 0 ? "partial" : "failed";
    return { status, rowsProcessed: summary.inserted, metadata: { ...summary, serperBlocked } };
  });

  return NextResponse.json(result.metadata ?? result);
}

// Vercel Cron invokes scheduled endpoints with GET; alias the handler so
// the scheduler reaches it (previously 405ed, so these crons never ran).
export const GET = POST;
