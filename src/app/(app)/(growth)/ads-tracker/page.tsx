// Ads overview: the page a founder opens every morning to run Meta ads.
// Main column: how the ads are doing (numbers, spend over time, campaigns,
// the best three ads). Right column: what to do now (setup left, today's
// moves). On a phone the right column comes first. Settings live on
// /ads-tracker/setup and the critic, competitors and full ad list on
// /ads-tracker/tools. Spec: docs/ADS-V2-SPEC.md.

import Link from "next/link";
import { Megaphone } from "lucide-react";
import { resultLabelFor } from "@/lib/ads/metrics";
import { AdCritiquePanel } from "./ad-critique";
import { CampaignsTable } from "./campaigns-table";
import { KpiTiles, Moves, SetupChecklist } from "./overview";
import { Trend } from "./trend";
import { WinnersStrip } from "./winners";
import { AdsShell } from "./shell";
import { loadAdsPage, type AdsSearchParams } from "./data";

export default async function AdsPage({ searchParams }: { searchParams: AdsSearchParams }) {
  const data = await loadAdsPage(searchParams);
  if (!data) return null;
  const { tenant, d, hasAccounts } = data;

  if (!hasAccounts) {
    return (
      <AdsShell data={data} route="overview" initialTab="critic">
        <section className="rounded-2xl border border-border/50 bg-card p-8 text-center">
          <span className="mx-auto grid size-12 place-items-center rounded-full bg-primary-50 text-primary-500">
            <Megaphone className="size-5" aria-hidden />
          </span>
          <h2 className="mt-3 text-lg font-semibold text-foreground">Connect Meta to run ads from here</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-text-secondary">
            See real spend and results, get a short list of what to do each day, and launch or pause ads without opening Ads Manager.
          </p>
          <Link href="/settings/integrations" className="mt-4 inline-flex h-10 items-center rounded-full bg-primary-500 px-6 text-sm font-medium text-white hover:bg-primary-600">
            Connect an ad account
          </Link>
        </section>
        <section className="rounded-2xl border border-border/50 bg-card p-5" aria-labelledby="critic-h">
          <h2 id="critic-h" className="text-sm font-semibold text-foreground">
            Meanwhile, check an ad before you run it
          </h2>
          <p className="mb-4 mt-0.5 text-xs text-text-muted">Paste the words of any ad. Pulse scores it and suggests a stronger version.</p>
          <AdCritiquePanel tenantSlug={tenant.slug} />
        </section>
      </AdsShell>
    );
  }

  return (
    <AdsShell data={data} route="overview" initialTab="creatives">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start">
        <aside className="space-y-4 xl:order-last" aria-label="What to do now">
          <SetupChecklist items={d.setup} />
          <Moves
            insights={d.insights}
            period={d.period.key}
            accountId={d.selectedAccountId}
            hasAccounts={hasAccounts}
            budgets={Object.fromEntries(d.campaigns.filter((c) => c.budgetAmount).map((c) => [c.externalId, { amount: c.budgetAmount as number, mode: c.budgetMode }]))}
          />
        </aside>
        <div className="min-w-0 space-y-5">
          <KpiTiles
            kpis={d.kpis}
            deltas={d.deltas}
            currency={d.currency}
            resultKind={d.mainResultKind}
            mixed={d.mixedResults}
            targetCost={d.business.targetCost}
            hasPixel={d.hasPixel}
          />
          <Trend daily={d.daily} monthly={d.monthly} currency={d.currency} resultLabel={resultLabelFor(d.mainResultKind, d.playbook).many} periodLabel={d.period.label} />
          <CampaignsTable
            campaigns={d.campaigns}
            currency={d.currency}
            targetCost={d.business.targetCost}
            accountExternalIds={Object.fromEntries(d.accounts.map((a) => [a.id, a.externalAccountId]))}
            insights={d.insights}
            changes={d.changes}
          />
          <WinnersStrip campaigns={d.campaigns} currency={d.currency} />
        </div>
      </div>
    </AdsShell>
  );
}
