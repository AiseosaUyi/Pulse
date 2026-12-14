// Ads setup: what a win is, the business numbers, Facebook Page and pixel
// (one step each, saved on its own), plus guardrails. "Today's moves" and
// the setup checklist link here with ?focus= so the right step is shown.

import { AdCritiquePanel } from "../ad-critique";
import { BudgetRulesPanel } from "../budget-rules-panel";
import { MoreTabs } from "../more-tabs";
import { CompetitorsSection } from "../sections";
import { AdsShell } from "../shell";
import { loadAdsPage, type AdsSearchParams } from "../data";

export default async function AdsSetupPage({ searchParams }: { searchParams: AdsSearchParams }) {
  const data = await loadAdsPage(searchParams);
  if (!data) return null;
  const { tenant, d, hasAccounts, tab } = data;
  const initialTab = tab === "guardrails" && hasAccounts ? "guardrails" : "setup";
  const left = d.setup.length;
  return (
    <AdsShell data={data} route="setup" initialTab={initialTab} subtitle={left > 0 ? `${left} step${left === 1 ? "" : "s"} left before Pulse can judge your ads well.` : "Everything Pulse needs is set."}>
      <MoreTabs
        only={["setup", "guardrails"]}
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
    </AdsShell>
  );
}
