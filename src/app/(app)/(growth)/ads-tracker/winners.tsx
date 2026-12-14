"use client";

// The three best ads of the period on the overview, with a link to the
// full list on the Tools page. An ad without an image shows its words.

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { count, money } from "@/lib/ads/metrics";
import type { CampaignRow } from "@/lib/services/ads-dashboard";
import { useAdsUi } from "./ads-ui";
import { rankAds } from "./more-tabs";

export function WinnersStrip({ campaigns, currency }: { campaigns: CampaignRow[]; currency: string }) {
  const { openWizard, labelFor } = useAdsUi();
  const params = useSearchParams();
  const ads = rankAds(campaigns).slice(0, 3);
  const qs = new URLSearchParams();
  for (const k of ["account", "period"]) {
    const v = params.get(k);
    if (v) qs.set(k, v);
  }
  qs.set("tab", "creatives");

  return (
    <section className="bg-card rounded-2xl border border-border/50 p-5" aria-labelledby="winners-h">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h2 id="winners-h" className="text-sm font-semibold text-foreground">
          Ads that work
        </h2>
        <Link href={`/ads-tracker/tools?${qs.toString()}`} className="text-xs font-medium text-primary-500 hover:underline">
          See all
        </Link>
      </div>
      {ads.length === 0 ? (
        <p className="text-sm text-text-muted">No ad spent money in this period, so there is nothing to compare yet.</p>
      ) : (
        <ol className="grid gap-3 sm:grid-cols-3">
          {ads.map((a, i) => (
            <li key={a.externalId} className="flex gap-3 rounded-xl border border-border/50 p-2.5">
              {a.imageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={a.imageUrl} alt="" className="size-16 shrink-0 rounded-lg object-cover" loading="lazy" />
              ) : (
                <div className="grid size-16 shrink-0 place-items-center rounded-lg bg-sidebar p-1.5 text-center text-[10px] leading-tight text-text-secondary line-clamp-4">
                  {a.body || a.headline || "Text ad"}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-[11px] text-text-muted">Number {i + 1}</p>
                <p className="truncate text-sm font-medium text-foreground" title={a.headline || a.name}>
                  {a.headline || a.name}
                </p>
                <p className="text-[11px] text-text-secondary">
                  {count(a.cur.results)} {labelFor(a.kind).many}
                  {a.cur.costPerResult != null && ` · ${money(a.cur.costPerResult, currency)} each`}
                </p>
                <button
                  onClick={() => openWizard({ primaryText: a.body ?? "", headline: a.headline ?? "", brief: `A new version of the ad "${a.headline || a.name}" with a different first line.` })}
                  className="mt-0.5 text-xs font-medium text-primary-500 hover:underline"
                >
                  Make a variant
                </button>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
