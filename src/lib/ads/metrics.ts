// Pure ad metrics for the Ads page. No DB, no network, no clock: callers pass
// `now`. Tested in tests/unit/ads-metrics.test.ts.
//
// "Results" follow the campaign's goal, the way Ads Manager counts them:
// a sales campaign counts purchases, a traffic campaign counts landing page
// views, a messages campaign counts conversations started, and so on. The
// stored `conversions` column only holds purchases, so results are read from
// Meta's raw `actions` list when it is there.

import { DEFAULT_AD_TIMEZONE, isMonthKey, monthEndDate } from "@/lib/ads/monthly-spend";
import { addDays, daySpan, todayKey } from "@/lib/ads/daily-insights";
import { costPerWinLabel, type Playbook, type WinKind } from "@/lib/ads/playbook";

export type ResultKind = "purchase" | "signup" | "lead" | "conversation" | "landing_page_view" | "link_click" | "engagement" | "reach";

export interface ResultLabel {
  one: string;
  many: string;
  cost: string;
}

export const RESULT_LABEL: Record<ResultKind, ResultLabel> = {
  purchase: { one: "purchase", many: "purchases", cost: "Cost per purchase" },
  signup: { one: "signup", many: "signups", cost: "Cost per signup" },
  lead: { one: "lead", many: "leads", cost: "Cost per lead" },
  conversation: { one: "chat", many: "chats", cost: "Cost per chat" },
  landing_page_view: { one: "site visit", many: "site visits", cost: "Cost per site visit" },
  link_click: { one: "link click", many: "link clicks", cost: "Cost per click" },
  engagement: { one: "engagement", many: "engagements", cost: "Cost per engagement" },
  reach: { one: "person reached", many: "people reached", cost: "Cost per 1,000 reached" },
};

const ACTIONS_BY_KIND: Record<Exclude<ResultKind, "reach">, string[]> = {
  purchase: ["offsite_conversion.fb_pixel_purchase", "purchase", "omni_purchase", "onsite_web_purchase"],
  signup: ["offsite_conversion.fb_pixel_complete_registration", "complete_registration", "omni_complete_registration"],
  lead: ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead", "leadgen_grouped"],
  conversation: ["onsite_conversion.messaging_conversation_started_7d", "onsite_conversion.total_messaging_connection"],
  landing_page_view: ["landing_page_view", "omni_landing_page_view"],
  link_click: ["link_click"],
  engagement: ["post_engagement", "page_engagement"],
};

/** The result a "Sales" campaign optimises for, given what a win is for this tenant. */
export function winResultKind(win: WinKind | null | undefined): ResultKind {
  if (win === "signup") return "signup";
  if (win === "lead") return "lead";
  if (win === "chat") return "conversation";
  return "purchase";
}

/**
 * Which result a campaign is judged on, from its objective (and ad set goal
 * when known). Conversion campaigns count the tenant's win (`win`), so a
 * signup business is judged on signups, not purchases.
 */
export function resultKindFor(objective: string | null | undefined, optimizationGoal?: string | null, win?: WinKind | null): ResultKind {
  const goal = (optimizationGoal ?? "").toUpperCase();
  if (goal === "CONVERSATIONS") return "conversation";
  if (goal === "LEAD_GENERATION" || goal === "QUALITY_LEAD") return "lead";
  if (goal === "LANDING_PAGE_VIEWS") return "landing_page_view";
  if (goal === "OFFSITE_CONVERSIONS") return winResultKind(win);
  if (goal === "VALUE") return "purchase";
  if (goal === "REACH" || goal === "IMPRESSIONS") return "reach";

  const o = (objective ?? "").toUpperCase();
  if (o.includes("SALES") || o === "CONVERSIONS") return winResultKind(win);
  if (o === "PRODUCT_CATALOG_SALES") return "purchase";
  if (o.includes("LEADS") || o === "LEAD_GENERATION") return "lead";
  if (o === "MESSAGES") return "conversation";
  if (o.includes("TRAFFIC") || o === "LINK_CLICKS") return "landing_page_view";
  if (o.includes("AWARENESS") || o === "REACH" || o === "BRAND_AWARENESS") return "reach";
  return "engagement";
}

export interface RawAction {
  actionType: string;
  value: number;
}

export interface InsightRow {
  date: string; // YYYY-MM-DD
  spend: number;
  impressions: number;
  reach: number | null;
  frequency: number | null;
  clicks: number;
  linkClicks: number | null;
  conversions: number;
  conversionValue: number;
  actions: RawAction[];
}

export interface Metrics {
  spend: number;
  impressions: number;
  reach: number | null;
  frequency: number | null;
  clicks: number;
  linkClicks: number | null;
  landingPageViews: number;
  /** Landing page views / link clicks, as a percent. How many clicks actually reach the site. */
  landingRate: number | null;
  linkCtr: number | null;
  cpc: number | null;
  cpm: number | null;
  resultKind: ResultKind;
  results: number;
  costPerResult: number | null;
  purchaseValue: number;
  platformRoas: number | null;
}

const round = (n: number, dp = 2) => {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
};

function sumActions(rows: InsightRow[], types: string[]): number {
  // Meta reports both the specific and the "omni" type for the same event.
  // Take the first type that has any value on a row so nothing is counted twice.
  let total = 0;
  for (const r of rows) {
    for (const t of types) {
      const hit = r.actions.find((a) => a.actionType === t);
      if (hit && hit.value > 0) {
        total += hit.value;
        break;
      }
    }
  }
  return total;
}

export function computeMetrics(rows: InsightRow[], resultKind: ResultKind = "purchase"): Metrics {
  const spend = round(rows.reduce((s, r) => s + r.spend, 0));
  const impressions = rows.reduce((s, r) => s + r.impressions, 0);
  const clicks = rows.reduce((s, r) => s + r.clicks, 0);
  const anyLink = rows.some((r) => r.linkClicks != null);
  const linkClicks = anyLink ? rows.reduce((s, r) => s + (r.linkClicks ?? 0), 0) : null;
  const anyReach = rows.some((r) => r.reach != null && r.reach > 0);
  // Reach is not additive across days. Summing daily reach overstates it, so
  // frequency uses a weighted average of daily frequency instead.
  const reach = anyReach ? rows.reduce((s, r) => s + (r.reach ?? 0), 0) : null;
  const freqRows = rows.filter((r) => r.frequency != null && r.impressions > 0);
  const freqImpr = freqRows.reduce((s, r) => s + r.impressions, 0);
  const frequency = freqImpr > 0 ? round(freqRows.reduce((s, r) => s + (r.frequency ?? 0) * r.impressions, 0) / freqImpr) : null;

  const landingPageViews = sumActions(rows, ACTIONS_BY_KIND.landing_page_view);
  const purchaseValue = round(rows.reduce((s, r) => s + r.conversionValue, 0));

  let results: number;
  if (resultKind === "reach") results = reach ?? 0;
  else if (resultKind === "purchase") results = Math.max(rows.reduce((s, r) => s + r.conversions, 0), sumActions(rows, ACTIONS_BY_KIND.purchase));
  else if (resultKind === "link_click") results = linkClicks ?? 0;
  else results = sumActions(rows, ACTIONS_BY_KIND[resultKind]);

  const costPerResult = results > 0 ? round(resultKind === "reach" ? (spend / results) * 1000 : spend / results) : null;

  return {
    spend,
    impressions,
    reach,
    frequency,
    clicks,
    linkClicks,
    landingPageViews,
    landingRate: linkClicks && linkClicks > 0 && landingPageViews > 0 ? round((landingPageViews / linkClicks) * 100, 1) : null,
    linkCtr: impressions > 0 && linkClicks != null ? round((linkClicks / impressions) * 100) : null,
    cpc: linkClicks && linkClicks > 0 ? round(spend / linkClicks) : null,
    cpm: impressions > 0 ? round((spend / impressions) * 1000) : null,
    resultKind,
    results,
    costPerResult,
    purchaseValue,
    platformRoas: spend > 0 && purchaseValue > 0 ? round(purchaseValue / spend) : null,
  };
}

export const EMPTY_METRICS: Metrics = computeMetrics([]);

export type DeltaKey = "spend" | "results" | "costPerResult" | "linkCtr" | "cpm" | "frequency" | "landingRate" | "linkClicks";
export type Deltas = Record<DeltaKey, number | null>;

/** Percent change per metric, 1 decimal. Null when there is nothing to compare against. */
export function compare(cur: Metrics, prev: Metrics): Deltas {
  const pct = (a: number | null, b: number | null): number | null => {
    if (a == null || b == null || b === 0) return null;
    return round(((a - b) / Math.abs(b)) * 100, 1);
  };
  return {
    spend: pct(cur.spend, prev.spend),
    results: pct(cur.results, prev.results),
    costPerResult: pct(cur.costPerResult, prev.costPerResult),
    linkCtr: pct(cur.linkCtr, prev.linkCtr),
    cpm: pct(cur.cpm, prev.cpm),
    frequency: pct(cur.frequency, prev.frequency),
    landingRate: pct(cur.landingRate, prev.landingRate),
    linkClicks: pct(cur.linkClicks, prev.linkClicks),
  };
}

// ─── Periods ─────────────────────────────────────────────────────────

export const PERIOD_PRESETS = ["last7", "last14", "last30"] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];
export const DEFAULT_PERIOD: PeriodPreset = "last7";

export interface PeriodRange {
  key: string;
  label: string;
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
  days: number;
}

const monthLabel = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/**
 * Resolve a period key to inclusive date ranges in the ad account timezone.
 * `lastN` = the N days ending today. A month = its first day to its last day
 * (or today, for the current month). The previous range is the same number
 * of days right before `from`. Anything else falls back to last 7 days.
 */
export function periodRange(period: string | null | undefined, now: Date, timeZone: string = DEFAULT_AD_TIMEZONE): PeriodRange {
  const today = todayKey(now, timeZone);
  const preset = /^last(7|14|30)$/.exec(period ?? "");
  if (preset || !isMonthKey(period)) {
    const n = preset ? Number(preset[1]) : 7;
    const from = addDays(today, -(n - 1));
    return { key: `last${n}`, label: `Last ${n} days`, from, to: today, prevFrom: addDays(from, -n), prevTo: addDays(from, -1), days: n };
  }
  const from = `${period}-01`;
  if (from > today) return periodRange("last7", now, timeZone);
  const end = monthEndDate(period);
  const to = end < today ? end : today;
  const days = daySpan(from, to);
  const [y, m] = period.split("-").map(Number);
  return {
    key: period,
    label: monthLabel.format(new Date(Date.UTC(y, m - 1, 1))) + (to === today ? " so far" : ""),
    from,
    to,
    prevFrom: addDays(from, -days),
    prevTo: addDays(from, -1),
    days,
  };
}

// ─── Formatting shared by the page and the insight copy ─────────────

const intFmt = new Intl.NumberFormat("en");

const moneyFmts = new Map<string, Intl.NumberFormat | null>();

function moneyFmt(currency: string, whole: boolean): Intl.NumberFormat | null {
  const key = `${currency}|${whole}`;
  if (!moneyFmts.has(key)) {
    try {
      moneyFmts.set(
        key,
        new Intl.NumberFormat("en", { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: 0, maximumFractionDigits: whole ? 0 : 2 })
      );
    } catch {
      moneyFmts.set(key, null);
    }
  }
  return moneyFmts.get(key) ?? null;
}

/** Any ISO currency: "₦3,000", "$12.5", "KES 3,000". Whole units from 100 up. */
export function money(n: number, currency: string): string {
  const whole = Math.abs(n) >= 100;
  const v = whole ? Math.round(n) : round(n);
  const f = currency ? moneyFmt(currency.toUpperCase(), whole) : null;
  return f ? f.format(v).replace(/\u00a0/g, " ") : `${currency} ${intFmt.format(v)}`.trim();
}

/**
 * Wording for a result kind. The kind a tenant's "Sales" ads aim at uses the
 * playbook's own words ("ticket", "Cost per order"...).
 */
export function resultLabelFor(kind: ResultKind, playbook: Pick<Playbook, "win"> | null | undefined): ResultLabel {
  if (playbook && kind === winResultKind(playbook.win.kind)) {
    return { one: playbook.win.singular, many: playbook.win.plural, cost: costPerWinLabel(playbook as Playbook) };
  }
  return RESULT_LABEL[kind];
}

export function count(n: number): string {
  return intFmt.format(Math.round(n));
}

export function pct(n: number, dp = 1): string {
  return `${round(n, dp)}%`;
}
