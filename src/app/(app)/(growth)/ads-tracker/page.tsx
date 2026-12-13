// Ads: the page a founder opens every morning to run Meta ads.
// Wide screens: two columns. The main column shows how the ads are doing
// (numbers, spend over time, campaigns, then tabs for winning ads,
// guardrails, the critic, competitors and setup). The right column shows
// what to do now (finish setup, today's moves, ad ideas). On a phone the
// right column comes first. One period control drives every number.
// Spec: docs/ADS-V2-SPEC.md.

import Link from "next/link";
import { Megaphone } from "lucide-react";
import { getCurrentTenant } from "@/lib/auth";
import { getAdsDashboard } from "@/lib/services/ads-dashboard";
import { resultLabelFor } from "@/lib/ads/metrics";
import { AdCritiquePanel } from "./ad-critique";
import { BudgetRulesPanel } from "./budget-rules-panel";
import { AdsUiProvider } from "./ads-ui";
import { CampaignsTable } from "./campaigns-table";
import { MoreTabs } from "./more-tabs";
import { NewAdWizard } from "./new-ad-wizard";
import { KpiTiles, Moves, SetupChecklist, Toolbar } from "./overview";
import { CompetitorsSection } from "./sections";
import { HelpPanel } from "./help-panel";
import { Trend } from "./trend";

type SP = Promise<{ period?: string | string[]; month?: string | string[]; account?: string | string[] }>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function AdsPage({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const tenant = await getCurrentTenant();
  if (!tenant) return null;

  // ?month= is the old link format; it still works. periodRange() validates.
  const period = one(sp.period) ?? one(sp.month) ?? "last7";
  const d = await getAdsDashboard(tenant.slug, { period, accountId: one(sp.account) ?? null });
  const canEdit = tenant.role === "owner" || tenant.role === "admin";
  const hasAccounts = d.accounts.length > 0;
  const metaAccounts = d.accounts.filter((a) => a.platform === "meta" && a.status === "active");

  const moreTabs = (
  <MoreTabs
    hasAccounts={hasAccounts}
    campaigns={d.campaigns}
    currency={d.currency}
    rules={d.rules}
    accounts={d.accounts}
    profile={d.profile}
    playbookConfigured={d.playbookConfigured}
    market={d.market}
    business={d.business}
    hasOrders={d.hasOrders}
    changes={d.changes}
    critic={<AdCritiquePanel tenantSlug={tenant.slug} />}
    competitors={<CompetitorsSection tenantSlug={tenant.slug} country={d.playbook.country} />}
    guardrailsPanel={hasAccounts ? <BudgetRulesPanel tenantSlug={tenant.slug} accounts={d.accounts} initialRules={d.rules} /> : null}
  />
  );

  return (
    <AdsUiProvider canEdit={canEdit} currency={d.currency} playbook={d.playbook} initialTab={!d.playbookConfigured ? "setup" : hasAccounts ? "creatives" : "critic"}>
      <div className="p-4 md:p-8 max-w-[1440px] space-y-5">
        <header className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-foreground">Ads</h1>
            <p className="text-text-secondary text-sm mt-0.5">
              {hasAccounts ? `${d.period.label} · ${fmt(d.period.from)} to ${fmt(d.period.to)}` : "Run and improve your Meta ads from one page."}
            </p>
          </div>
          {hasAccounts && (
            <Toolbar
              period={d.period.key}
              months={[...d.monthly.map((m) => m.month)].reverse()}
              accounts={d.accounts.map((a) => ({ id: a.id, name: `${a.accountName ?? a.externalAccountId}${a.platform === "tiktok" ? " (TikTok)" : ""}`, platform: a.platform }))}
              accountId={d.selectedAccountId}
              canLaunch={metaAccounts.length > 0}
            />
          )}
        </header>

        {!hasAccounts ? (
          <section className="rounded-2xl border border-border/50 bg-card p-8 text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-full bg-primary-50 text-primary-500">
              <Megaphone className="size-5" />
            </span>
            <h2 className="mt-3 text-lg font-semibold text-foreground">Connect Meta to run ads from here</h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-text-secondary">
              See real spend and results, get a short list of what to do each day, and launch or pause ads without opening Ads Manager.
            </p>
            <Link href="/settings/integrations" className="mt-4 inline-flex h-10 items-center rounded-full bg-primary-500 px-6 text-sm font-medium text-white hover:bg-primary-600">
              Connect an ad account
            </Link>
          </section>
        ) : (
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
            />
            {moreTabs}
            </div>
          </div>
        )}

        {!hasAccounts && moreTabs}

        <HelpPanel targetCost={d.business.targetCost} currency={d.currency} />
        {metaAccounts.length > 0 && (
          <NewAdWizard
            accounts={metaAccounts.map((a) => ({ id: a.id, name: a.accountName ?? a.externalAccountId, hasPixel: !!a.metaPixelId, externalId: a.externalAccountId }))}
            profile={d.profile}
            market={d.market}
            targetCost={d.business.targetCost}
            currency={d.currency}
            pageName={tenant.name}
          />
        )}
      </div>
    </AdsUiProvider>
  );
}

function fmt(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}
