// Pure month-grouping for ad spend. No DB access here so it can be unit
// tested on its own (tests/unit/ad-monthly.test.ts); the query lives in
// src/lib/services/ad-monthly-spend.ts.
//
// Input rows are campaign-level `ad_insights_daily` rows. Months are taken
// from the stored `date` column as-is (YYYY-MM-DD, already in the ad
// account's own timezone). `results` maps
// to the table's `conversions` column (the platform's reported
// conversions/results count).

export interface AdInsightRowInput {
  adAccountId: string;
  externalId: string;
  date: string; // YYYY-MM-DD
  spend: number | string | null;
  impressions: number | string | null;
  clicks: number | string | null;
  conversions: number | string | null;
}

export interface CampaignLookup {
  name: string;
  accountName: string | null;
}

export interface AdCampaignMonthSpend {
  externalId: string;
  name: string;
  accountName: string;
  spend: number;
  impressions: number;
  clicks: number;
  results: number;
}

export interface AdMonthSpend {
  month: string; // YYYY-MM
  spend: number;
  impressions: number;
  clicks: number;
  results: number;
  campaigns: AdCampaignMonthSpend[];
}

export interface AdMonthlySpendResponse {
  currency: string;
  months: AdMonthSpend[];
}

export const MIN_MONTHS = 1;
export const MAX_MONTHS = 24;
export const DEFAULT_MONTHS = 12;
/**
 * Last-resort zone for date math when neither the ad account nor the
 * playbook gives one. Callers should pass the resolved zone
 * (resolveMarket in src/lib/ads/playbook.ts).
 */
export const DEFAULT_AD_TIMEZONE = "UTC";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isMonthKey(value: string | null | undefined): value is string {
  return typeof value === "string" && MONTH_RE.test(value);
}

/** Clamp a raw `months` input (query string, tool arg) to 1..24, default 12. */
export function clampMonths(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (raw == null || raw === "" || !Number.isFinite(n)) return DEFAULT_MONTHS;
  return Math.min(MAX_MONTHS, Math.max(MIN_MONTHS, Math.trunc(n)));
}

/** The calendar month (YYYY-MM) `now` falls in, in the given IANA zone. */
export function currentMonthKey(now: Date = new Date(), timeZone: string = DEFAULT_AD_TIMEZONE): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  return `${y}-${m}`;
}

function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number);
  const idx = y * 12 + (m - 1) + delta;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

/** `count` month keys ending at `latest`, newest first. */
export function monthRange(latest: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => shiftMonth(latest, -i));
}

/** First day (YYYY-MM-DD) of the oldest month in the range, for the DB filter. */
export function rangeStartDate(latest: string, count: number): string {
  return `${shiftMonth(latest, -(count - 1))}-01`;
}

/** Last day (YYYY-MM-DD) of a month key. */
export function monthEndDate(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

function num(v: number | string | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Group campaign-level rows into one bucket. Shared by the monthly view and
 * the "Last 30 days" option so both render the same shape.
 */
export function summarizeCampaignRows(
  rows: AdInsightRowInput[],
  campaigns: Map<string, CampaignLookup>,
  accountNames: Map<string, string | null>
): Omit<AdMonthSpend, "month"> {
  const byCampaign = new Map<string, AdCampaignMonthSpend>();
  for (const r of rows) {
    const key = `${r.adAccountId}:${r.externalId}`;
    let c = byCampaign.get(key);
    if (!c) {
      const meta = campaigns.get(key);
      c = {
        externalId: r.externalId,
        name: meta?.name || `Unknown campaign ${r.externalId}`,
        accountName: meta?.accountName ?? accountNames.get(r.adAccountId) ?? "Unknown account",
        spend: 0,
        impressions: 0,
        clicks: 0,
        results: 0,
      };
      byCampaign.set(key, c);
    }
    c.spend += num(r.spend);
    c.impressions += num(r.impressions);
    c.clicks += num(r.clicks);
    c.results += num(r.conversions);
  }

  const list = [...byCampaign.values()]
    .map((c) => ({ ...c, spend: round2(c.spend) }))
    .filter((c) => c.spend > 0 || c.impressions > 0)
    .sort((a, b) => b.spend - a.spend || b.impressions - a.impressions || a.name.localeCompare(b.name));

  return {
    spend: round2(list.reduce((s, c) => s + c.spend, 0)),
    impressions: list.reduce((s, c) => s + c.impressions, 0),
    clicks: list.reduce((s, c) => s + c.clicks, 0),
    results: list.reduce((s, c) => s + c.results, 0),
    campaigns: list,
  };
}

/**
 * Group rows by calendar month. Every month in `months` appears (zeros when
 * empty), in the order given (newest first from `monthRange`). Rows outside
 * the range are ignored.
 */
export function groupAdSpendByMonth(
  rows: AdInsightRowInput[],
  months: string[],
  campaigns: Map<string, CampaignLookup>,
  accountNames: Map<string, string | null>
): AdMonthSpend[] {
  const byMonth = new Map<string, AdInsightRowInput[]>(months.map((m) => [m, []]));
  for (const r of rows) {
    const bucket = byMonth.get(String(r.date).slice(0, 7));
    if (bucket) bucket.push(r);
  }
  return months.map((month) => ({ month, ...summarizeCampaignRows(byMonth.get(month) ?? [], campaigns, accountNames) }));
}

/** Most common account currency, `fallback` when there are no accounts (pass resolveMarket's currency). */
export function pickCurrency(currencies: Array<string | null | undefined>, fallback = "USD"): string {
  const counts = new Map<string, number>();
  for (const c of currencies) if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  let best = fallback;
  let bestCount = 0;
  for (const [c, n] of counts) if (n > bestCount) [best, bestCount] = [c, n];
  return best;
}
