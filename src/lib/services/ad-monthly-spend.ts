// Month-by-month ad spend (campaign level). Backs GET /api/v1/ads/monthly,
// the pulse_ad_monthly MCP tool and the "Spend by month" section on /ads-tracker.
// Grouping logic is pure and lives in src/lib/ads/monthly-spend.ts.
//
// Uses the admin client, same as src/lib/attribution/ads.ts: callers are the
// token-gated API/MCP routes and the tenant-checked ads page, and the tenant
// slug always comes from the auth context, never from user input.

import { createAdminClient } from "@/lib/supabase/admin";
import { getFallbackMarket } from "@/lib/services/ads-playbook";
import {
  DEFAULT_AD_TIMEZONE,
  clampMonths,
  currentMonthKey,
  groupAdSpendByMonth,
  monthRange,
  pickCurrency,
  rangeStartDate,
  summarizeCampaignRows,
  type AdInsightRowInput,
  type AdMonthSpend,
  type AdMonthlySpendResponse,
  type CampaignLookup,
} from "@/lib/ads/monthly-spend";

const PAGE_SIZE = 1000;

interface Lookups {
  campaigns: Map<string, CampaignLookup>;
  accountNames: Map<string, string | null>;
  currency: string;
  timeZone: string;
}

async function loadLookups(tenantSlug: string): Promise<Lookups> {
  const admin = createAdminClient();
  const [accountsRes, campaignsRes] = await Promise.all([
    admin.from("ad_accounts").select("id, account_name, external_account_id, currency, timezone").eq("tenant_slug", tenantSlug),
    admin.from("ad_campaigns").select("ad_account_id, external_id, name").eq("tenant_slug", tenantSlug),
  ]);
  if (accountsRes.error) throw new Error(`ad_accounts: ${accountsRes.error.message}`);
  if (campaignsRes.error) throw new Error(`ad_campaigns: ${campaignsRes.error.message}`);

  const accounts = accountsRes.data ?? [];
  const accountNames = new Map<string, string | null>(
    accounts.map((a) => [a.id as string, (a.account_name as string | null) ?? (a.external_account_id as string | null) ?? null])
  );
  const campaigns = new Map<string, CampaignLookup>();
  for (const c of campaignsRes.data ?? []) {
    campaigns.set(`${c.ad_account_id}:${c.external_id}`, {
      name: (c.name as string) ?? "",
      accountName: accountNames.get(c.ad_account_id as string) ?? null,
    });
  }
  const own = accounts.find((a) => a.timezone)?.timezone as string | undefined;
  const hasCurrency = accounts.some((a) => a.currency);
  const fallback = own && hasCurrency ? null : await getFallbackMarket(tenantSlug).catch(() => null);
  const timeZone = own ?? fallback?.timezone ?? DEFAULT_AD_TIMEZONE;
  return { campaigns, accountNames, currency: pickCurrency(accounts.map((a) => a.currency as string), fallback?.currency), timeZone };
}

/** All campaign-level insight rows with since <= date <= until, paged past PostgREST's row cap. */
async function loadCampaignRows(tenantSlug: string, since: string, until?: string): Promise<AdInsightRowInput[]> {
  const admin = createAdminClient();
  const out: AdInsightRowInput[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let q = admin
      .from("ad_insights_daily")
      .select("id, ad_account_id, external_id, date, spend, impressions, clicks, conversions")
      .eq("tenant_slug", tenantSlug)
      .eq("level", "campaign")
      .gte("date", since);
    if (until) q = q.lte("date", until);
    const { data, error } = await q.order("date", { ascending: true }).order("id", { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`ad_insights_daily: ${error.message}`);
    for (const r of data ?? []) {
      out.push({
        adAccountId: r.ad_account_id as string,
        externalId: r.external_id as string,
        date: r.date as string,
        spend: r.spend,
        impressions: r.impressions,
        clicks: r.clicks,
        conversions: r.conversions,
      });
    }
    if (!data || data.length < PAGE_SIZE) break;
  }
  return out;
}

export async function getAdMonthlySpend(tenantSlug: string, months: number = 12, now: Date = new Date()): Promise<AdMonthlySpendResponse> {
  const count = clampMonths(months);
  const lookups = await loadLookups(tenantSlug);
  const latest = currentMonthKey(now, lookups.timeZone);
  const range = monthRange(latest, count);
  const rows = await loadCampaignRows(tenantSlug, rangeStartDate(latest, count));
  return {
    currency: lookups.currency,
    months: groupAdSpendByMonth(rows, range, lookups.campaigns, lookups.accountNames),
  };
}

/** Same shape as one month, over the trailing `days` days (the page's "Last 30 days" option). */
export async function getAdSpendLastDays(
  tenantSlug: string,
  days = 30,
  now: Date = new Date()
): Promise<{ currency: string; period: Omit<AdMonthSpend, "month"> }> {
  const lookups = await loadLookups(tenantSlug);
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const rows = await loadCampaignRows(tenantSlug, since);
  return { currency: lookups.currency, period: summarizeCampaignRows(rows, lookups.campaigns, lookups.accountNames) };
}
