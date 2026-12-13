// Server-rendered pieces shown inside the Ads page tabs.

import { Radar } from "lucide-react";

import { FeatureSetupNotice } from "@/components/ui/FeatureSetupNotice";
import { listCompetitorAds } from "@/lib/services/competitor-ads";
import { isMetaAdLibraryConfigured } from "@/lib/integrations/meta-ad-library";

function daysRunning(firstSeenAtIso: string): number {
  return Math.max(1, Math.round((Date.now() - new Date(firstSeenAtIso).getTime()) / 86400000));
}

export async function CompetitorsSection({ tenantSlug }: { tenantSlug: string }) {
  const ads = await listCompetitorAds(tenantSlug, { activeOnly: true, limit: 12 });
  if (ads.length === 0) {
    if (!isMetaAdLibraryConfigured()) {
      return (
        <FeatureSetupNotice
          icon={Radar}
          title="Competitor ads aren't set up yet"
          description="Pulse can show which ads your competitors keep running. Meta only shares spend for political ads, so for normal businesses you see the ad itself and how long it has run. Long-running ads are the ones that work."
          steps={[
            "Get a Meta Ad Library access token (a verified developer account is enough)",
            "Add META_AD_LIBRARY_ACCESS_TOKEN to the deployment environment and redeploy",
            "The competitor sync picks them up on its next run",
          ]}
        />
      );
    }
    return <p className="text-sm text-text-muted">No competitor ads running right now. Add competitors under Competitor intel to watch them.</p>;
  }
  return (
    <div>
      <p className="text-xs text-text-muted mb-3">Longest running first. An ad that runs for weeks is almost always profitable, so study its hook and offer.</p>
      <ul className="space-y-2">
        {ads.map((ad) => (
          <li key={ad.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/50 p-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground truncate">{ad.pageOrAccountName ?? "Unknown page"}</p>
              <p className="text-xs text-text-muted line-clamp-2">{ad.creativeBody ?? "No text captured"}</p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-xs text-status-green font-medium">{daysRunning(ad.firstSeenAt)} days</span>
              {ad.snapshotUrl && (
                <a href={ad.snapshotUrl} target="_blank" rel="noreferrer" className="text-xs text-primary-500 hover:underline">
                  View
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
