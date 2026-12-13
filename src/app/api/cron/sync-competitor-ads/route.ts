// Daily cron: for every tenant's tracked competitors (the existing
// `competitors` table — Intel Feed's competitor list, not ad-specific),
// search Meta's Ad Library for that competitor's active ads and upsert
// into competitor_ads. See src/lib/integrations/meta-ad-library.ts for the
// real scope of what this API returns for ordinary commercial advertisers.

import { createAdminClient } from "@/lib/supabase/admin";
import {
  isMetaAdLibraryConfigured,
  searchMetaAdLibrary,
  creativeVariantGroupKey,
} from "@/lib/integrations/meta-ad-library";
import { upsertCompetitorAd, markStaleCompetitorAdsInactive } from "@/lib/services/competitor-ads";
import { playbookFromSettings } from "@/lib/services/ads-playbook";

export const maxDuration = 300;

// Each tenant's competitors are searched in that tenant's own country: the
// ads playbook's country (tenants.settings.ads.playbook), else its fallback.

interface CompetitorRow {
  id: string;
  tenant_id: string;
  name: string;
}

export async function GET(request: Request): Promise<Response> {
  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!isMetaAdLibraryConfigured()) {
    return Response.json({ skipped: true, reason: "META_AD_LIBRARY_ACCESS_TOKEN not set" });
  }

  const admin = createAdminClient();
  const { data: competitors, error } = await admin
    .from("competitors")
    .select("id, tenant_id, name");
  if (error || !competitors) {
    return Response.json({ error: error?.message ?? "Query failed" }, { status: 500 });
  }

  let synced = 0;
  let errors = 0;
  const syncStartedAt = new Date().toISOString();

  const tenantIds = [...new Set((competitors as CompetitorRow[]).map((c) => c.tenant_id))];
  const { data: tenants } = tenantIds.length ? await admin.from("tenants").select("slug, settings").in("slug", tenantIds) : { data: [] };
  const countryByTenant = new Map<string, string>(
    (tenants ?? []).map((t) => [t.slug as string, playbookFromSettings((t.settings ?? {}) as Record<string, unknown>).playbook.country])
  );

  for (const c of competitors as CompetitorRow[]) {
    try {
      const country = countryByTenant.get(c.tenant_id) ?? playbookFromSettings(null).playbook.country;
      const ads = await searchMetaAdLibrary(c.name, [country], true);
      for (const ad of ads) {
        await upsertCompetitorAd({
          tenantSlug: c.tenant_id,
          competitorId: c.id,
          platform: "meta",
          externalAdId: ad.id,
          pageOrAccountName: ad.pageName,
          snapshotUrl: ad.adSnapshotUrl,
          creativeBody: ad.creativeBody,
          stillActive: ad.isActive,
          platformsDelivered: ad.publisherPlatforms,
          variantGroupKey: creativeVariantGroupKey(ad.pageName, ad.creativeBody),
          raw: ad as unknown as Record<string, unknown>,
        });
      }
      await markStaleCompetitorAdsInactive(c.tenant_id, c.id, syncStartedAt);
      synced++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[sync-competitor-ads] failed for competitor", c.id, msg);
      errors++;
    }
  }

  return Response.json({ synced, errors, total: competitors.length });
}
