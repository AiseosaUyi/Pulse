// Server-rendered pieces shown inside the Ads page tabs.

import Link from "next/link";
import { ExternalLink } from "lucide-react";

import { listCompetitorAds } from "@/lib/services/competitor-ads";
import { getCompetitors } from "@/lib/services/intelligence";
import { isMetaAdLibraryConfigured } from "@/lib/integrations/meta-ad-library";
import { BeatThisButton, CritiqueThisButton } from "./competitor-actions";

function daysRunning(firstSeenAtIso: string): number {
  return Math.max(1, Math.round((Date.now() - new Date(firstSeenAtIso).getTime()) / 86400000));
}

/** Meta's public Ad Library, searched for this name in the tenant's country. Works for anyone, no token. */
function adLibraryUrl(name: string, country: string): string {
  const q = new URLSearchParams({ active_status: "active", ad_type: "all", country, q: name, search_type: "keyword_unordered", media_type: "all" });
  return `https://www.facebook.com/ads/library/?${q.toString()}`;
}

export async function CompetitorsSection({ tenantSlug, country }: { tenantSlug: string; country: string }) {
  const [ads, competitors] = await Promise.all([
    listCompetitorAds(tenantSlug, { activeOnly: true, limit: 12 }),
    getCompetitors(tenantSlug),
  ]);
  const active = competitors.filter((c) => c.active);
  const synced = isMetaAdLibraryConfigured();

  return (
    <div className="space-y-5">
      <p className="text-xs text-text-secondary">
        An ad that keeps running for weeks is almost always making money, so its hook and offer are worth copying. Meta shows the ads and how long they run, not what anyone spends.
      </p>

      {ads.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-foreground">Their longest-running ads</h3>
          <ul className="mt-2 space-y-2">
            {ads.map((ad) => (
              <li key={ad.id} className="rounded-lg border border-border/50 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">{ad.pageOrAccountName ?? "Unknown page"}</p>
                    <p className="text-xs text-text-secondary line-clamp-2">{ad.creativeBody ?? "No text captured"}</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-status-green/10 px-2 py-0.5 text-[11px] font-medium text-status-green">{daysRunning(ad.firstSeenAt)} days live</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-4">
                  <BeatThisButton name={ad.pageOrAccountName ?? "this competitor"} adText={ad.creativeBody} />
                  {ad.creativeBody && <CritiqueThisButton text={ad.creativeBody} />}
                  {ad.snapshotUrl && (
                    <a href={ad.snapshotUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-text-secondary hover:text-foreground">
                      See the ad <ExternalLink className="size-3" />
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-foreground">Check who is advertising now</h3>
        <p className="text-xs text-text-muted mt-0.5">
          {ads.length === 0
            ? synced
              ? "Pulse hasn't seen any of their ads running yet. Open each one in Meta's Ad Library to check by hand."
              : "Pulse can't pull their ads automatically yet. Open each one in Meta's Ad Library, it takes ten seconds."
            : "Open any of them in Meta's Ad Library to see every ad they run today."}
        </p>
        {active.length === 0 ? (
          <p className="mt-2 text-xs text-text-muted">
            No competitors saved.{" "}
            <Link href="/competition" className="font-medium text-primary-500 hover:underline">
              Add the brands you compete with
            </Link>
          </p>
        ) : (
          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
            {active.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/50 px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{c.name}</p>
                  {c.weaknesses[0] && <p className="truncate text-[11px] text-text-muted">Weak spot: {c.weaknesses[0]}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <a href={adLibraryUrl(c.name, country)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:underline">
                    Their ads <ExternalLink className="size-3" />
                  </a>
                  <BeatThisButton name={c.name} weakSpot={c.weaknesses[0] ?? null} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
