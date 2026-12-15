// Shared loader for the three Ads pages (overview, setup, tools), so each
// reads the same tenant, period and account the same way.

import { getCurrentTenant } from "@/lib/auth";
import { canRunAds } from "@/lib/ads/control-guards";
import { getAdsDashboard } from "@/lib/services/ads-dashboard";
import type { AdsTab } from "./ads-ui";

export type AdsSearchParams = Promise<{
  period?: string | string[];
  month?: string | string[];
  account?: string | string[];
  tab?: string | string[];
  focus?: string | string[];
}>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const TABS: AdsTab[] = ["creatives", "guardrails", "critic", "competitors", "setup"];

export async function loadAdsPage(searchParams: AdsSearchParams) {
  const sp = await searchParams;
  const tenant = await getCurrentTenant();
  if (!tenant) return null;
  // ?month= is the old link format; it still works. periodRange() validates.
  const period = one(sp.period) ?? one(sp.month) ?? "last7";
  const d = await getAdsDashboard(tenant.slug, { period, accountId: one(sp.account) ?? null });
  const tabParam = one(sp.tab);
  return {
    tenant,
    d,
    canEdit: canRunAds(tenant.role),
    hasAccounts: d.accounts.length > 0,
    metaAccounts: d.accounts.filter((a) => a.platform === "meta" && a.status === "active"),
    tab: TABS.includes(tabParam as AdsTab) ? (tabParam as AdsTab) : null,
    focus: one(sp.focus) ?? null,
  };
}

export type AdsPageData = NonNullable<Awaited<ReturnType<typeof loadAdsPage>>>;
