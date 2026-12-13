// Per-day, per-campaign ad insights. Backs GET /api/v1/ads/daily and the
// pulse_ad_daily MCP tool. Mapping logic is pure and lives in
// src/lib/ads/daily-insights.ts.
//
// Uses the admin client, same as ad-monthly-spend.ts: callers are the
// token-gated API/MCP routes, and the tenant slug always comes from the auth
// context, never from user input.

import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_AD_TIMEZONE } from "@/lib/ads/monthly-spend";
import { getFallbackMarket } from "@/lib/services/ads-playbook";
import { mapAdDailyRows, type AdDailyAccount, type AdDailyRow, type AdDailyRowInput } from "@/lib/ads/daily-insights";

const PAGE_SIZE = 1000;

export interface AdDailyResponse {
  since: string;
  until: string;
  timezone: string;
  rows: AdDailyRow[];
}

/** The tenant's ad account timezone (first one set), for the default range. */
export async function getAdTimezone(tenantSlug: string): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin.from("ad_accounts").select("timezone").eq("tenant_slug", tenantSlug);
  if (error) throw new Error(`ad_accounts: ${error.message}`);
  const own = (data ?? []).find((a) => a.timezone)?.timezone as string | undefined;
  return own ?? (await getFallbackMarket(tenantSlug).catch(() => null))?.timezone ?? DEFAULT_AD_TIMEZONE;
}

/** Campaign-level rows with since <= date <= until (inclusive), paged past PostgREST's row cap. */
export async function getAdDailyInsights(tenantSlug: string, since: string, until: string): Promise<AdDailyResponse> {
  const admin = createAdminClient();
  const [accountsRes, campaignsRes] = await Promise.all([
    admin.from("ad_accounts").select("id, account_name, external_account_id, timezone, currency").eq("tenant_slug", tenantSlug),
    admin.from("ad_campaigns").select("ad_account_id, external_id, name").eq("tenant_slug", tenantSlug),
  ]);
  if (accountsRes.error) throw new Error(`ad_accounts: ${accountsRes.error.message}`);
  if (campaignsRes.error) throw new Error(`ad_campaigns: ${campaignsRes.error.message}`);

  const accounts = new Map<string, AdDailyAccount>(
    (accountsRes.data ?? []).map((a) => [
      a.id as string,
      {
        name: (a.account_name as string | null) ?? null,
        externalAccountId: (a.external_account_id as string | null) ?? null,
        currency: (a.currency as string | null) ?? null,
      },
    ])
  );
  const campaignNames = new Map<string, string>(
    (campaignsRes.data ?? []).map((c) => [`${c.ad_account_id}:${c.external_id}`, (c.name as string) ?? ""])
  );

  const rows: AdDailyRowInput[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from("ad_insights_daily")
      .select("id, ad_account_id, external_id, date, spend, impressions, clicks, link_clicks, conversions, currency, raw")
      .eq("tenant_slug", tenantSlug)
      .eq("level", "campaign")
      .gte("date", since)
      .lte("date", until)
      .order("date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`ad_insights_daily: ${error.message}`);
    for (const r of data ?? []) {
      rows.push({
        adAccountId: r.ad_account_id as string,
        externalId: r.external_id as string,
        date: r.date as string,
        spend: r.spend,
        impressions: r.impressions,
        clicks: r.clicks,
        linkClicks: r.link_clicks,
        conversions: r.conversions,
        currency: (r.currency as string | null) ?? null,
        raw: r.raw,
      });
    }
    if (!data || data.length < PAGE_SIZE) break;
  }

  const own = (accountsRes.data ?? []).find((a) => a.timezone)?.timezone as string | undefined;
  const ownCurrency = (accountsRes.data ?? []).find((a) => a.currency)?.currency as string | undefined;
  const fallback = own && ownCurrency ? null : await getFallbackMarket(tenantSlug).catch(() => null);
  const timezone = own ?? fallback?.timezone ?? DEFAULT_AD_TIMEZONE;
  return { since, until, timezone, rows: mapAdDailyRows(rows, campaignNames, accounts, ownCurrency ?? fallback?.currency) };
}
