// Ads tools: every ad ranked, the ad critic, and competitors' ads.
// Each is a tab with its own link (?tab=creatives|critic|competitors).

import { AdCritiquePanel } from "../ad-critique";
import { MoreTabs } from "../more-tabs";
import { CompetitorsSection } from "../sections";
import { AdsShell } from "../shell";
import { loadAdsPage, type AdsSearchParams } from "../data";

export default async function AdsToolsPage({ searchParams }: { searchParams: AdsSearchParams }) {
  const data = await loadAdsPage(searchParams);
  if (!data) return null;
  const { tenant, d, hasAccounts, tab } = data;
  const initialTab = tab === "critic" || tab === "competitors" ? tab : hasAccounts ? "creatives" : "critic";
  return (
    <AdsShell data={data} route="tools" initialTab={initialTab} subtitle="Find what works, check an ad before it runs, and see what competitors are running.">
      <MoreTabs
        only={["creatives", "critic", "competitors"]}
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
        guardrailsPanel={null}
      />
    </AdsShell>
  );
}
