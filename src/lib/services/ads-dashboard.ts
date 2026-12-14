// Everything the Ads page shows, in one call. Read-only.
//
// Uses the admin client like src/lib/attribution/ads.ts: the caller is the
// tenant-checked ads page and the tenant slug always comes from the session,
// never from user input. The optional account filter is matched against the
// tenant's own accounts before use.

import { createAdminClient } from "@/lib/supabase/admin";
import { listAdAccountsForTenant } from "@/lib/services/ad-accounts";
import { listAdAlerts } from "@/lib/services/ad-alerts";
import { listAdBudgetRules } from "@/lib/services/ad-budget-rules";
import { getAdMonthlySpend } from "@/lib/services/ad-monthly-spend";
import { pickCurrency, currentMonthKey, monthEndDate, DEFAULT_AD_TIMEZONE } from "@/lib/ads/monthly-spend";
import { todayKey, addDays } from "@/lib/ads/daily-insights";
import {
  EMPTY_METRICS,
  compare,
  computeMetrics,
  periodRange,
  resultKindFor,
  resultLabelFor,
  winResultKind,
  type Deltas,
  type InsightRow,
  type Metrics,
  type PeriodRange,
  type RawAction,
  type ResultKind,
} from "@/lib/ads/metrics";
import { buildInsights, healthByTarget, type Insight, type InsightSeverity } from "@/lib/ads/insights";
import { businessNumbers, citiesFromGeoScope, parseAdsProfile, type AdsProfile, type BusinessNumbers } from "@/lib/ads/profile";
import type { AdAccountRecord, AdBudgetRuleRecord } from "@/lib/types/ads-platform";
import type { AdAlertRecord } from "@/lib/services/ad-alerts";
import { resolveMarket, type Playbook } from "@/lib/ads/playbook";
import { playbookFromSettings } from "@/lib/services/ads-playbook";

const PAGE = 1000;

export interface AdRow {
  externalId: string;
  name: string;
  status: string;
  effectiveStatus: string | null;
  headline: string | null;
  body: string | null;
  imageUrl: string | null;
  cur: Metrics;
  deltas: Deltas;
  health: { severity: InsightSeverity; title: string } | null;
}

export interface AdSetRow {
  externalId: string;
  name: string;
  status: string;
  budgetMode: string | null;
  budgetAmount: number | null;
  cur: Metrics;
  ads: AdRow[];
}

export interface CampaignRow {
  adAccountId: string;
  accountName: string;
  platform: "meta" | "tiktok";
  externalId: string;
  name: string;
  objective: string | null;
  status: string;
  effectiveStatus: string | null;
  budgetMode: "daily" | "lifetime" | "adset_managed" | null;
  budgetAmount: number | null;
  resultKind: ResultKind;
  utmCampaign: string | null;
  utmConfirmed: boolean;
  /** When Pulse launched this campaign, if it did so in the last 14 days. */
  launchedAt: string | null;
  cur: Metrics;
  prev: Metrics;
  deltas: Deltas;
  health: { severity: InsightSeverity; title: string } | null;
  adSets: AdSetRow[];
}

export interface SetupItem {
  id: "playbook" | "tracking" | "target" | "orders" | "page" | "guardrail" | "connect";
  title: string;
  why: string;
  action: string;
  href?: string;
}

export interface DailyPoint {
  date: string;
  spend: number;
  results: number;
  linkClicks: number;
}

export interface ChangeLogRow {
  id: string;
  level: string;
  externalId: string;
  changeType: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  ok: boolean;
  error: string | null;
  createdAt: string;
}

export interface AdsDashboard {
  period: PeriodRange;
  currency: string;
  accounts: AdAccountRecord[];
  selectedAccountId: string | null;
  /** The result most campaigns in view are judged on, for the KPI label. */
  mainResultKind: ResultKind;
  mixedResults: boolean;
  kpis: Metrics;
  kpisPrev: Metrics;
  deltas: Deltas;
  campaigns: CampaignRow[];
  daily: DailyPoint[];
  monthly: { month: string; spend: number }[];
  insights: Insight[];
  setup: SetupItem[];
  profile: AdsProfile;
  /** What this tenant's ads are for: country, win wording, goals. */
  playbook: Playbook;
  /** False until an owner picks what their ads are for. */
  playbookConfigured: boolean;
  /** Country, currency and timezone in use (playbook, else ad account, else fallbacks). */
  market: { country: string; currency: string; timezone: string };
  business: BusinessNumbers;
  hasPixel: boolean;
  hasOrders: boolean;
  alerts: AdAlertRecord[];
  rules: AdBudgetRuleRecord[];
  changes: ChangeLogRow[];
}

type DbInsight = {
  ad_account_id: string;
  level: "campaign" | "adset" | "ad";
  external_id: string;
  date: string;
  spend: number | string;
  impressions: number | string;
  reach: number | string | null;
  frequency: number | string | null;
  clicks: number | string;
  link_clicks: number | string | null;
  conversions: number | string;
  conversion_value: number | string;
  actions: unknown;
};

const n = (v: unknown) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};
const nn = (v: unknown) => (v == null ? null : n(v));

function toActions(raw: unknown): RawAction[] {
  if (!Array.isArray(raw)) return [];
  const out: RawAction[] = [];
  for (const a of raw) {
    const t = a && typeof a === "object" ? (a as { action_type?: unknown }).action_type : null;
    if (typeof t === "string") out.push({ actionType: t, value: n((a as { value?: unknown }).value) });
  }
  return out;
}

function toRow(r: DbInsight): InsightRow {
  return {
    date: r.date,
    spend: n(r.spend),
    impressions: n(r.impressions),
    reach: nn(r.reach),
    frequency: nn(r.frequency),
    clicks: n(r.clicks),
    linkClicks: nn(r.link_clicks),
    conversions: n(r.conversions),
    conversionValue: n(r.conversion_value),
    actions: toActions(r.actions),
  };
}

async function loadInsights(tenantSlug: string, accountIds: string[], from: string, to: string): Promise<DbInsight[]> {
  if (accountIds.length === 0) return [];
  const admin = createAdminClient();
  const out: DbInsight[] = [];
  for (let start = 0; ; start += PAGE) {
    const { data, error } = await admin
      .from("ad_insights_daily")
      .select("id, ad_account_id, level, external_id, date, spend, impressions, reach, frequency, clicks, link_clicks, conversions, conversion_value, actions:raw->actions")
      .eq("tenant_slug", tenantSlug)
      .in("ad_account_id", accountIds)
      .gte("date", from)
      .lte("date", to)
      .order("date", { ascending: true })
      .order("id", { ascending: true })
      .range(start, start + PAGE - 1);
    if (error) throw new Error(`ad_insights_daily: ${error.message}`);
    out.push(...((data ?? []) as unknown as DbInsight[]));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

function groupKey(level: string, accountId: string, externalId: string) {
  return `${level}:${accountId}:${externalId}`;
}

export async function getAdsDashboard(
  tenantSlug: string,
  opts: { period?: string | null; accountId?: string | null; now?: Date } = {}
): Promise<AdsDashboard> {
  const now = opts.now ?? new Date();
  const admin = createAdminClient();

  const allAccounts = (await listAdAccountsForTenant(tenantSlug)).filter((a) => a.status !== "disabled");
  const selected = opts.accountId && allAccounts.some((a) => a.id === opts.accountId) ? opts.accountId : null;
  const accounts = selected ? allAccounts.filter((a) => a.id === selected) : allAccounts;
  const accountIds = accounts.map((a) => a.id);
  const tenantRes = await admin.from("tenants").select("settings").eq("slug", tenantSlug).single();
  const settings = (tenantRes.data?.settings ?? {}) as Record<string, unknown>;
  const { playbook, configured: playbookConfigured } = playbookFromSettings(settings);
  const market = resolveMarket(playbook, {
    currency: pickCurrency(accounts.map((a) => a.currency), "") || null,
    timezone: accounts.find((a) => a.timezone)?.timezone ?? null,
  });
  const timeZone = market.timezone || DEFAULT_AD_TIMEZONE;
  const period = periodRange(opts.period, now, timeZone);
  const currency = market.currency;

  const since90 = new Date(now.getTime() - 90 * 86400000).toISOString();
  const monthKey = currentMonthKey(now, timeZone);

  const [campaignsRes, adSetsRes, adsRes, insightRows, alerts, rules, monthly, ordersRes, changesRes, launchesRes] = await Promise.all([
    accountIds.length
      ? admin
          .from("ad_campaigns")
          .select("id, ad_account_id, external_id, name, objective, status, effective_status, budget_mode, budget_amount, utm_campaign_override, utm_mapping_confirmed")
          .eq("tenant_slug", tenantSlug)
          .in("ad_account_id", accountIds)
      : Promise.resolve({ data: [], error: null }),
    admin.from("ad_sets").select("id, ad_campaign_id, external_id, name, status, budget_mode, budget_amount, optimization_goal").eq("tenant_slug", tenantSlug),
    admin
      .from("ads")
      .select("id, ad_set_id, external_id, name, status, effective_status, ad_creatives(headline, body, image_url)")
      .eq("tenant_slug", tenantSlug),
    loadInsights(tenantSlug, accountIds, period.prevFrom < `${monthKey}-01` ? period.prevFrom : `${monthKey}-01`, period.to),
    listAdAlerts(tenantSlug, { unresolvedOnly: true, limit: 20 }),
    listAdBudgetRules(tenantSlug),
    getAdMonthlySpend(tenantSlug, 12, now).catch(() => null),
    admin.from("orders").select("amount, status").eq("tenant_slug", tenantSlug).gte("created_at", since90).limit(5000),
    admin
      .from("ad_change_log")
      .select("id, level, external_id, change_type, before, after, ok, error, created_at")
      .eq("tenant_slug", tenantSlug)
      .order("created_at", { ascending: false })
      .limit(20),
    admin
      .from("ad_launches")
      .select("steps, created_at")
      .eq("tenant_slug", tenantSlug)
      .eq("status", "created")
      .gte("created_at", new Date(now.getTime() - 14 * 86400000).toISOString())
      .limit(50),
  ]);
  // Campaign ids Pulse launched in the last 14 days, so new paused launches
  // stay visible in the list instead of hiding behind "no spend".
  const launchedAt = new Map<string, string>();
  for (const l of launchesRes.data ?? []) {
    const id = (l.steps as { campaignId?: string } | null)?.campaignId;
    if (id && !launchedAt.has(id)) launchedAt.set(id, l.created_at as string);
  }

  const outbound = (settings.outbound_filters ?? settings.outboundFilters) as { geoScope?: unknown } | undefined;
  const profile = parseAdsProfile(settings.ads, citiesFromGeoScope(outbound?.geoScope));

  const paidOrders = (ordersRes.data ?? []).filter((o) => o.status !== "cancelled" && o.status !== "refunded" && n(o.amount) > 0);
  const hasOrders = paidOrders.length > 0;
  const ordersAov = hasOrders ? Math.round(paidOrders.reduce((s, o) => s + n(o.amount), 0) / paidOrders.length) : null;
  const business = businessNumbers(profile, ordersAov);
  const hasPixel = accounts.some((a) => (a.platform === "meta" && !!a.metaPixelId) || (a.platform === "tiktok" && !!a.tiktokPixelCode));

  // Group insight rows per object and split into current / previous period.
  const cur = new Map<string, InsightRow[]>();
  const prev = new Map<string, InsightRow[]>();
  const mtdByAccount = new Map<string, number>();
  const last2 = addDays(todayKey(now, timeZone), -1);
  let spentLast2Days = 0;
  for (const r of insightRows) {
    const row = toRow(r);
    const key = groupKey(r.level, r.ad_account_id, r.external_id);
    if (r.date >= period.from && r.date <= period.to) (cur.get(key) ?? cur.set(key, []).get(key)!).push(row);
    else if (r.date >= period.prevFrom && r.date <= period.prevTo) (prev.get(key) ?? prev.set(key, []).get(key)!).push(row);
    if (r.level === "campaign") {
      if (r.date >= `${monthKey}-01`) mtdByAccount.set(r.ad_account_id, (mtdByAccount.get(r.ad_account_id) ?? 0) + row.spend);
      if (r.date >= last2) spentLast2Days += row.spend;
    }
  }

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const campaignsRaw = (campaignsRes.data ?? []) as Array<Record<string, unknown>>;
  const adSetsRaw = (adSetsRes.data ?? []) as Array<Record<string, unknown>>;
  const adsRaw = (adsRes.data ?? []) as Array<Record<string, unknown>>;

  const adSetsByCampaign = new Map<string, Array<Record<string, unknown>>>();
  for (const s of adSetsRaw) {
    const k = s.ad_campaign_id as string;
    (adSetsByCampaign.get(k) ?? adSetsByCampaign.set(k, []).get(k)!).push(s);
  }
  const adsBySet = new Map<string, Array<Record<string, unknown>>>();
  for (const a of adsRaw) {
    const k = a.ad_set_id as string;
    (adsBySet.get(k) ?? adsBySet.set(k, []).get(k)!).push(a);
  }

  const fatigueIds = new Set(alerts.filter((a) => a.alertType === "creative_fatigue").map((a) => a.externalId));

  const campaigns: CampaignRow[] = campaignsRaw.map((c) => {
    const accountId = c.ad_account_id as string;
    const ext = c.external_id as string;
    const sets = adSetsByCampaign.get(c.id as string) ?? [];
    const goal = (sets.find((s) => s.status === "active") ?? sets[0])?.optimization_goal as string | undefined;
    const kind = resultKindFor(c.objective as string | null, goal, playbook.win.kind);
    const curM = computeMetrics(cur.get(groupKey("campaign", accountId, ext)) ?? [], kind);
    const prevM = computeMetrics(prev.get(groupKey("campaign", accountId, ext)) ?? [], kind);
    const account = accountById.get(accountId);
    return {
      adAccountId: accountId,
      accountName: account?.accountName ?? account?.externalAccountId ?? "Account",
      platform: (account?.platform ?? "meta") as "meta" | "tiktok",
      externalId: ext,
      name: (c.name as string) || `Campaign ${ext}`,
      objective: (c.objective as string | null) ?? null,
      status: c.status as string,
      effectiveStatus: (c.effective_status as string | null) ?? null,
      budgetMode: (c.budget_mode as CampaignRow["budgetMode"]) ?? null,
      budgetAmount: c.budget_amount == null ? null : n(c.budget_amount),
      resultKind: kind,
      utmCampaign: (c.utm_campaign_override as string | null) ?? null,
      utmConfirmed: !!c.utm_mapping_confirmed,
      launchedAt: launchedAt.get(ext) ?? null,
      cur: curM,
      prev: prevM,
      deltas: compare(curM, prevM),
      health: null,
      adSets: sets.map((s) => {
        const sExt = s.external_id as string;
        return {
          externalId: sExt,
          name: s.name as string,
          status: s.status as string,
          budgetMode: (s.budget_mode as string | null) ?? null,
          budgetAmount: s.budget_amount == null ? null : n(s.budget_amount),
          cur: computeMetrics(cur.get(groupKey("adset", accountId, sExt)) ?? [], kind),
          ads: (adsBySet.get(s.id as string) ?? []).map((a) => {
            const aExt = a.external_id as string;
            const creative = (Array.isArray(a.ad_creatives) ? a.ad_creatives[0] : a.ad_creatives) as
              | { headline?: string | null; body?: string | null; image_url?: string | null }
              | null;
            const aCur = computeMetrics(cur.get(groupKey("ad", accountId, aExt)) ?? [], kind);
            const aPrev = computeMetrics(prev.get(groupKey("ad", accountId, aExt)) ?? [], kind);
            return {
              externalId: aExt,
              name: a.name as string,
              status: a.status as string,
              effectiveStatus: (a.effective_status as string | null) ?? null,
              headline: creative?.headline ?? null,
              body: creative?.body ?? null,
              imageUrl: creative?.image_url ?? null,
              cur: aCur,
              deltas: compare(aCur, aPrev),
              health: null,
            };
          }),
        };
      }),
    };
  });

  // Account-level totals. Results only add up when campaigns share a goal,
  // so the KPI uses the goal that most of the spend went to.
  const spendByKind = new Map<ResultKind, number>();
  for (const c of campaigns) spendByKind.set(c.resultKind, (spendByKind.get(c.resultKind) ?? 0) + c.cur.spend + c.prev.spend * 0.001);
  const mainResultKind = [...spendByKind.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? winResultKind(playbook.win.kind);
  const mixedResults = [...spendByKind.entries()].filter(([, v]) => v > 0).length > 1;

  const allCur: InsightRow[] = [];
  const allPrev: InsightRow[] = [];
  const mainCur: InsightRow[] = [];
  const mainPrev: InsightRow[] = [];
  for (const c of campaigns) {
    const k = groupKey("campaign", c.adAccountId, c.externalId);
    allCur.push(...(cur.get(k) ?? []));
    allPrev.push(...(prev.get(k) ?? []));
    if (c.resultKind === mainResultKind) {
      mainCur.push(...(cur.get(k) ?? []));
      mainPrev.push(...(prev.get(k) ?? []));
    }
  }
  const withMainResults = (all: InsightRow[], main: InsightRow[]): Metrics => {
    const base = computeMetrics(all, mainResultKind);
    const m = computeMetrics(main, mainResultKind);
    return { ...base, results: m.results, costPerResult: m.results > 0 ? Math.round((m.spend / m.results) * 100) / 100 : null };
  };
  const kpis = withMainResults(allCur, mainCur);
  const kpisPrev = withMainResults(allPrev, mainPrev);
  const deltas = compare(kpis, kpisPrev);

  // Daily series for the chart (every day in the period, zeros included).
  const dayMap = new Map<string, DailyPoint>();
  for (let d = period.from; d <= period.to; d = addDays(d, 1)) dayMap.set(d, { date: d, spend: 0, results: 0, linkClicks: 0 });
  for (const c of campaigns) {
    for (const r of cur.get(groupKey("campaign", c.adAccountId, c.externalId)) ?? []) {
      const p = dayMap.get(r.date);
      if (!p) continue;
      p.spend += r.spend;
      p.linkClicks += r.linkClicks ?? 0;
      if (c.resultKind === mainResultKind) p.results += computeMetrics([r], mainResultKind).results;
    }
  }

  const dayOfMonth = Number(todayKey(now, timeZone).slice(8, 10));
  const daysInMonth = Number(monthEndDate(monthKey).slice(8, 10));
  const insights = buildInsights({
    currency,
    targetCost: business.targetCost,
    periodDays: period.days,
    monthlyBudget: profile.monthlyBudget,
    monthToDateSpend: [...mtdByAccount.values()].reduce((s, v) => s + v, 0),
    dayOfMonth,
    daysInMonth,
    hasPixel,
    hasOrders,
    spentLast2Days,
    labelFor: (k) => resultLabelFor(k, playbook),
    account: { cur: kpis, deltas },
    campaigns: campaigns.map((c) => ({
      adAccountId: c.adAccountId,
      externalId: c.externalId,
      name: c.name,
      status: c.status,
      budgetMode: c.budgetMode,
      budgetAmount: c.budgetAmount,
      resultKind: c.resultKind,
      activeAdSetCount: c.adSets.filter((s) => s.status === "active").length,
      daysWithSpend: (cur.get(groupKey("campaign", c.adAccountId, c.externalId)) ?? []).filter((r) => r.spend > 0).length,
      cur: c.cur,
      prev: c.prev,
      deltas: c.deltas,
      utmMatched: !!c.utmCampaign,
    })),
    ads: campaigns.flatMap((c) =>
      c.adSets.flatMap((s) =>
        s.ads.map((a) => ({
          adAccountId: c.adAccountId,
          externalId: a.externalId,
          name: a.name,
          campaignName: c.name,
          status: a.status,
          cur: a.cur,
          deltas: a.deltas,
          fatigueAlert: fatigueIds.has(a.externalId),
        }))
      )
    ),
  });

  const health = healthByTarget(insights);
  for (const c of campaigns) {
    c.health = health.get(c.externalId) ?? null;
    for (const s of c.adSets) for (const a of s.ads) a.health = health.get(a.externalId) ?? null;
  }
  campaigns.sort(
    (a, b) =>
      Number(b.status === "active") - Number(a.status === "active") || b.cur.spend - a.cur.spend || b.prev.spend - a.prev.spend || a.name.localeCompare(b.name)
  );

  const setup: SetupItem[] = [];
  if (!playbookConfigured)
    setup.push({ id: "playbook", title: "Set up what your ads are for", why: "Pick what a win is for your business, so Pulse uses your words, your country and the right Meta goal.", action: "Set it" });
  if (allAccounts.length === 0) {
    setup.push({ id: "connect", title: "Connect your Meta ad account", why: "See spend, get daily moves and launch ads from here.", action: "Connect", href: "/settings/integrations" });
  } else {
    if (!hasPixel && accounts.some((a) => a.platform === "meta"))
      setup.push({ id: "tracking", title: `Track ${playbook.win.plural} (Meta pixel)`, why: `Without the Meta pixel, Meta can only find clickers, not people who become ${playbook.win.plural}.`, action: "Set up" });
    if (!business.targetCost)
      setup.push({ id: "target", title: "Set your target cost", why: `Your target cost per ${playbook.win.singular} lets Pulse say what is working.`, action: "Set it" });
    if (!hasOrders && !profile.averageOrderValue)
      setup.push({ id: "orders", title: "Add average order value", why: "Pulse has no orders for you, so it can't work out your return on ad spend.", action: "Add it" });
    if (!profile.defaultPageId)
      setup.push({ id: "page", title: "Pick your Facebook page", why: "Needed before you can launch an ad from Pulse.", action: "Pick" });
    if (rules.length === 0)
      setup.push({ id: "guardrail", title: "Add a spend guardrail", why: "Pulse pauses or alerts you when a campaign wastes money, even at night.", action: "Add one" });
  }

  return {
    period,
    currency,
    accounts: allAccounts,
    selectedAccountId: selected,
    mainResultKind,
    mixedResults,
    kpis,
    kpisPrev,
    deltas,
    campaigns,
    daily: [...dayMap.values()].map((p) => ({ ...p, spend: Math.round(p.spend * 100) / 100 })),
    monthly: (monthly?.months ?? []).map((m) => ({ month: m.month, spend: m.spend })).reverse(),
    insights,
    setup,
    profile,
    playbook,
    playbookConfigured,
    market,
    business,
    hasPixel,
    hasOrders,
    alerts,
    rules,
    changes: ((changesRes.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      level: r.level as string,
      externalId: r.external_id as string,
      changeType: r.change_type as string,
      before: (r.before as Record<string, unknown>) ?? {},
      after: (r.after as Record<string, unknown>) ?? {},
      ok: !!r.ok,
      error: (r.error as string | null) ?? null,
      createdAt: r.created_at as string,
    })),
  };
}

export { EMPTY_METRICS };
