// Pure helpers for per-day, per-campaign ad insights. No DB access here so it
// can be unit tested on its own (tests/unit/ad-daily.test.ts); the query lives
// in src/lib/services/ad-daily-insights.ts.
//
// Input rows are campaign-level `ad_insights_daily` rows. Dates are the stored
// `date` column as-is (YYYY-MM-DD, already in the ad account's own
// timezone). `results` is the table's `conversions` column (the
// platform's reported purchase conversions). `actions` is Meta's raw action
// list for the day, so a caller can count its own result type (for example
// messaging conversations started, which `conversions` does not include).

import { DEFAULT_AD_TIMEZONE } from "@/lib/ads/monthly-spend";

export const MAX_DAILY_RANGE_DAYS = 92;
export const DEFAULT_DAILY_RANGE_DAYS = 7;

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isDateKey(value: string | null | undefined): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Today's calendar date (YYYY-MM-DD) in the ad account's timezone. */
export function todayKey(now: Date = new Date(), timeZone: string = DEFAULT_AD_TIMEZONE): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(dateKey: string, days: number): string {
  return new Date(new Date(`${dateKey}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Inclusive day count between two date keys. */
export function daySpan(since: string, until: string): number {
  return Math.round((new Date(`${until}T00:00:00Z`).getTime() - new Date(`${since}T00:00:00Z`).getTime()) / DAY_MS) + 1;
}

export type DailyRange = { ok: true; since: string; until: string } | { ok: false; error: string };

/**
 * Validates `since`/`until` (both optional). `until` defaults to today in the
 * account timezone, `since` to 7 days ending at `until`. The range is
 * inclusive and at most 92 days.
 */
export function resolveDailyRange(
  sinceRaw: string | null | undefined,
  untilRaw: string | null | undefined,
  now: Date = new Date(),
  timeZone: string = DEFAULT_AD_TIMEZONE
): DailyRange {
  const since = sinceRaw?.trim() || null;
  const until = untilRaw?.trim() || null;
  if (since && !isDateKey(since)) return { ok: false, error: "since must be a date like 2026-12-01" };
  if (until && !isDateKey(until)) return { ok: false, error: "until must be a date like 2026-12-07" };
  const end = until ?? todayKey(now, timeZone);
  const start = since ?? addDays(end, -(DEFAULT_DAILY_RANGE_DAYS - 1));
  if (start > end) return { ok: false, error: "since must be on or before until" };
  if (daySpan(start, end) > MAX_DAILY_RANGE_DAYS) return { ok: false, error: `The range can be at most ${MAX_DAILY_RANGE_DAYS} days` };
  return { ok: true, since: start, until: end };
}

export interface AdDailyRowInput {
  adAccountId: string;
  externalId: string;
  date: string;
  spend: number | string | null;
  impressions: number | string | null;
  clicks: number | string | null;
  linkClicks: number | string | null;
  conversions: number | string | null;
  currency: string | null;
  raw: unknown;
}

export interface AdDailyAccount {
  name: string | null;
  externalAccountId: string | null;
  currency?: string | null;
}

export interface AdDailyAction {
  actionType: string;
  value: number;
}

export interface AdDailyRow {
  date: string;
  campaignId: string;
  campaignName: string;
  accountId: string | null;
  accountName: string | null;
  currency: string;
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number | null;
  results: number;
  actions: AdDailyAction[];
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Meta's raw `actions` array to [{actionType, value}], skipping junk. */
export function actionsFromRaw(raw: unknown): AdDailyAction[] {
  const list = raw && typeof raw === "object" ? (raw as { actions?: unknown }).actions : null;
  if (!Array.isArray(list)) return [];
  const out: AdDailyAction[] = [];
  for (const a of list) {
    const type = a && typeof a === "object" ? (a as { action_type?: unknown }).action_type : null;
    if (typeof type !== "string" || !type) continue;
    out.push({ actionType: type, value: num((a as { value?: unknown }).value) });
  }
  return out;
}

/** DB rows to the API shape, oldest day first, then by spend descending. */
export function mapAdDailyRows(
  rows: AdDailyRowInput[],
  campaignNames: Map<string, string>,
  accounts: Map<string, AdDailyAccount>,
  /** Used when neither the row nor its account has a currency. */
  fallbackCurrency = "USD"
): AdDailyRow[] {
  return rows
    .map((r) => {
      const account = accounts.get(r.adAccountId) ?? null;
      return {
        date: String(r.date).slice(0, 10),
        campaignId: r.externalId,
        campaignName: campaignNames.get(`${r.adAccountId}:${r.externalId}`) || `Unknown campaign ${r.externalId}`,
        accountId: account?.externalAccountId ?? null,
        accountName: account?.name ?? null,
        currency: r.currency || account?.currency || fallbackCurrency,
        spend: Math.round(num(r.spend) * 100) / 100,
        impressions: num(r.impressions),
        clicks: num(r.clicks),
        linkClicks: r.linkClicks == null ? null : num(r.linkClicks),
        results: num(r.conversions),
        actions: actionsFromRaw(r.raw),
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || b.spend - a.spend || a.campaignId.localeCompare(b.campaignId));
}
