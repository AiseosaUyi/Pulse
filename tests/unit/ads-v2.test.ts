import { describe, expect, it } from "vitest";
import { compare, computeMetrics, periodRange, resultKindFor, type InsightRow } from "@/lib/ads/metrics";
import { buildInsights, healthByTarget, type CampaignInput, type InsightsInput } from "@/lib/ads/insights";
import { canChangeLiveAds, canRunAds, checkBudgetChange, stepBudget } from "@/lib/ads/control-guards";
import { buildLaunchPlan, dailyBudgetProblem, geoTargeting, launchedStructure, launchInputSchema, normalizeCta, suggestedDailyBudget, type LaunchInput } from "@/lib/ads/launch-plan";
import { businessNumbers, citiesFromGeoScope, parseAdsProfile } from "@/lib/ads/profile";

const row = (p: Partial<InsightRow> = {}): InsightRow => ({
  date: "2026-12-09",
  spend: 0,
  impressions: 0,
  reach: null,
  frequency: null,
  clicks: 0,
  linkClicks: null,
  conversions: 0,
  conversionValue: 0,
  actions: [],
  ...p,
});

// The real shape of a Sippy sales-campaign day (2026-12-09).
const sippyDay = row({
  spend: 1581.81,
  impressions: 2000,
  frequency: 1.11,
  clicks: 135,
  linkClicks: 134,
  actions: [
    { actionType: "link_click", value: 134 },
    { actionType: "landing_page_view", value: 38 },
    { actionType: "omni_landing_page_view", value: 38 },
    { actionType: "post_engagement", value: 265 },
  ],
});

describe("resultKindFor", () => {
  it("follows the objective and the ad set goal", () => {
    expect(resultKindFor("OUTCOME_SALES")).toBe("purchase");
    expect(resultKindFor("OUTCOME_LEADS")).toBe("lead");
    expect(resultKindFor("LINK_CLICKS")).toBe("landing_page_view");
    expect(resultKindFor("OUTCOME_AWARENESS")).toBe("reach");
    expect(resultKindFor("OUTCOME_ENGAGEMENT")).toBe("engagement");
    expect(resultKindFor("OUTCOME_ENGAGEMENT", "CONVERSATIONS")).toBe("conversation");
  });
});

describe("computeMetrics", () => {
  it("handles no rows", () => {
    const m = computeMetrics([]);
    expect(m.spend).toBe(0);
    expect(m.linkCtr).toBeNull();
    expect(m.costPerResult).toBeNull();
    expect(m.frequency).toBeNull();
  });

  it("counts landing page views once, not once per omni duplicate", () => {
    const m = computeMetrics([sippyDay], "landing_page_view");
    expect(m.results).toBe(38);
    expect(m.landingPageViews).toBe(38);
    expect(m.landingRate).toBeCloseTo(28.4, 1);
    expect(m.linkCtr).toBeCloseTo(6.7, 1);
    expect(m.costPerResult).toBeCloseTo(41.63, 1);
  });

  it("a sales campaign with no pixel has 0 purchases and no cost per result", () => {
    const m = computeMetrics([sippyDay], "purchase");
    expect(m.results).toBe(0);
    expect(m.costPerResult).toBeNull();
  });

  it("weights frequency by impressions and ignores rows without it", () => {
    const m = computeMetrics([row({ impressions: 100, frequency: 1 }), row({ impressions: 300, frequency: 3 }), row({ impressions: 50 })]);
    expect(m.frequency).toBe(2.5);
  });
});

describe("compare", () => {
  it("returns null when there is nothing to compare against", () => {
    const cur = computeMetrics([row({ spend: 100, impressions: 1000, linkClicks: 10 })]);
    const prev = computeMetrics([]);
    const d = compare(cur, prev);
    expect(d.spend).toBeNull();
    expect(d.linkCtr).toBeNull();
  });
  it("computes percent change", () => {
    const d = compare(computeMetrics([row({ spend: 150 })]), computeMetrics([row({ spend: 100 })]));
    expect(d.spend).toBe(50);
  });
});

describe("periodRange", () => {
  const now = new Date("2026-12-13T09:00:00Z");
  it("last 7 days ends today in the account timezone and compares with the 7 before", () => {
    const p = periodRange("last7", now, "Africa/Lagos");
    expect(p).toMatchObject({ from: "2026-12-07", to: "2026-12-13", prevFrom: "2026-11-30", prevTo: "2026-12-06", days: 7 });
  });
  it("the current month runs to today", () => {
    const p = periodRange("2026-12", now);
    expect(p).toMatchObject({ from: "2026-12-01", to: "2026-12-13", days: 13, prevTo: "2026-11-30", prevFrom: "2026-11-18" });
    expect(p.label).toContain("so far");
  });
  it("a past month is the whole month", () => {
    expect(periodRange("2026-10", now)).toMatchObject({ from: "2026-10-01", to: "2026-10-31", days: 31 });
  });
  it("junk and future months fall back to last 7 days", () => {
    expect(periodRange("nonsense", now).key).toBe("last7");
    expect(periodRange("2027-03", now).key).toBe("last7");
    expect(periodRange(null, now).key).toBe("last7");
  });
});

// ─── Insights ────────────────────────────────────────────────────────

function campaign(p: Partial<CampaignInput> & { curRows?: InsightRow[]; prevRows?: InsightRow[] } = {}): CampaignInput {
  const kind = p.resultKind ?? "purchase";
  const cur = computeMetrics(p.curRows ?? [], kind);
  const prev = computeMetrics(p.prevRows ?? [], kind);
  return {
    adAccountId: "acc",
    externalId: "c1",
    name: "UGC sales",
    status: "active",
    budgetMode: "daily",
    budgetAmount: 5000,
    resultKind: kind,
    activeAdSetCount: 1,
    daysWithSpend: (p.curRows ?? []).filter((r) => r.spend > 0).length,
    cur,
    prev,
    deltas: compare(cur, prev),
    utmMatched: true,
    ...p,
  };
}

function input(p: Partial<InsightsInput> = {}): InsightsInput {
  const campaigns = p.campaigns ?? [];
  const all = computeMetrics([]);
  return {
    currency: "NGN",
    targetCost: 1500,
    periodDays: 7,
    monthlyBudget: null,
    monthToDateSpend: 0,
    dayOfMonth: 13,
    daysInMonth: 31,
    hasPixel: true,
    hasOrders: false,
    spentLast2Days: 1000,
    account: { cur: all, deltas: compare(all, all) },
    campaigns,
    ads: [],
    ...p,
  };
}

const days = (n: number, p: Partial<InsightRow>) => Array.from({ length: n }, (_, i) => row({ date: `2026-12-0${i + 1}`, ...p }));
const ids = (i: InsightsInput) => buildInsights(i).map((x) => x.id.split(":")[0]);

describe("buildInsights", () => {
  it("no_tracking fires for sales spend with no pixel, and is urgent and first", () => {
    const c = campaign({ curRows: [sippyDay] });
    const out = buildInsights(input({ hasPixel: false, campaigns: [c] }));
    expect(out[0].id).toBe("no_tracking");
    expect(out[0].severity).toBe("urgent");
    expect(ids(input({ hasPixel: true, campaigns: [c] }))).not.toContain("no_tracking");
  });

  it("landing_drop fires when under 60% of clicks load the page", () => {
    const acct = computeMetrics([sippyDay], "purchase");
    expect(ids(input({ account: { cur: acct, deltas: compare(acct, acct) } }))).toContain("landing_drop");
    const good = computeMetrics([row({ linkClicks: 200, impressions: 5000, actions: [{ actionType: "landing_page_view", value: 180 }] })]);
    expect(ids(input({ account: { cur: good, deltas: compare(good, good) } }))).not.toContain("landing_drop");
  });

  it("accidental_clicks: very high CTR with few page loads replaces landing_drop", () => {
    const acct = computeMetrics([row({ impressions: 5000, linkClicks: 1000, spend: 10000, actions: [{ actionType: "landing_page_view", value: 240 }] })]);
    const out = ids(input({ account: { cur: acct, deltas: compare(acct, acct) } }));
    expect(out).toContain("accidental_clicks");
    expect(out).not.toContain("landing_drop");
  });

  it("bleeding: 3+ days, 2x target spent, 0 results", () => {
    expect(ids(input({ campaigns: [campaign({ curRows: days(3, { spend: 1200 }) })] }))).toContain("bleeding");
    expect(ids(input({ campaigns: [campaign({ curRows: days(2, { spend: 2000 }) })] }))).not.toContain("bleeding");
    expect(ids(input({ targetCost: null, campaigns: [campaign({ curRows: days(3, { spend: 1200 }) })] }))).not.toContain("bleeding");
  });

  it("expensive vs winner", () => {
    const pricey = campaign({ curRows: days(3, { spend: 3000, conversions: 1 }) }); // 3,000 per sale
    expect(ids(input({ campaigns: [pricey] }))).toContain("expensive");
    const cheap = campaign({ curRows: days(5, { spend: 900, conversions: 1, frequency: 1.2, impressions: 1000 }) }); // 900 per sale
    expect(ids(input({ campaigns: [cheap] }))).toContain("winner");
    expect(ids(input({ campaigns: [cheap] }))).not.toContain("expensive");
  });

  it("winner needs an editable budget", () => {
    const cheap = campaign({ budgetMode: "adset_managed", budgetAmount: null, curRows: days(5, { spend: 900, conversions: 1, frequency: 1.2, impressions: 1000 }) });
    expect(ids(input({ campaigns: [cheap] }))).not.toContain("winner");
  });

  it("weak_hook below 0.8% link CTR with enough impressions", () => {
    const weak = campaign({ resultKind: "landing_page_view", curRows: [row({ spend: 500, impressions: 5000, linkClicks: 20 })] });
    expect(ids(input({ campaigns: [weak] }))).toContain("weak_hook");
    const small = campaign({ resultKind: "landing_page_view", curRows: [row({ spend: 500, impressions: 500, linkClicks: 1 })] });
    expect(ids(input({ campaigns: [small] }))).not.toContain("weak_hook");
  });

  it("cost_rising when cost per result is up 30%+", () => {
    const c = campaign({
      resultKind: "landing_page_view",
      curRows: [row({ spend: 1300, actions: [{ actionType: "landing_page_view", value: 10 }] })],
      prevRows: [row({ spend: 1000, actions: [{ actionType: "landing_page_view", value: 10 }] })],
    });
    expect(ids(input({ campaigns: [c] }))).toContain("cost_rising");
  });

  it("fatigue on a Meta alert or high frequency with falling CTR", () => {
    const cur = computeMetrics([row({ impressions: 2000, linkClicks: 10, frequency: 3.2 })]);
    const prev = computeMetrics([row({ impressions: 2000, linkClicks: 30 })]);
    const ad = { adAccountId: "a", externalId: "ad1", name: "Stop scrolling", campaignName: "x", status: "active", cur, deltas: compare(cur, prev), fatigueAlert: false };
    expect(ids(input({ ads: [ad] }))).toContain("fatigue");
    const fresh = { ...ad, cur: computeMetrics([row({ impressions: 2000, linkClicks: 10, frequency: 1.2 })]) };
    expect(ids(input({ ads: [fresh] }))).not.toContain("fatigue");
    expect(ids(input({ ads: [{ ...fresh, fatigueAlert: true }] }))).toContain("fatigue");
  });

  it("learning_limited and tiny_budget", () => {
    const c = campaign({ activeAdSetCount: 3, budgetAmount: 2000, curRows: days(3, { spend: 500, conversions: 1 }) });
    const out = ids(input({ campaigns: [c] }));
    expect(out).toContain("learning");
    expect(out).toContain("tiny_budget");
  });

  it("nothing_running when everything is paused and nothing spent", () => {
    expect(ids(input({ spentLast2Days: 0, campaigns: [campaign({ status: "paused" })] }))).toContain("nothing_running");
    expect(ids(input({ spentLast2Days: 0, campaigns: [campaign({ status: "active" })] }))).not.toContain("nothing_running");
  });

  it("pacing high and low", () => {
    expect(ids(input({ monthlyBudget: 50000, monthToDateSpend: 30000, campaigns: [campaign()] }))).toContain("pacing_high");
    expect(ids(input({ monthlyBudget: 100000, monthToDateSpend: 10000, campaigns: [campaign()] }))).toContain("pacing_low");
    expect(ids(input({ monthlyBudget: 100000, monthToDateSpend: 40000, campaigns: [campaign()] }))).not.toContain("pacing_high");
  });

  it("unmatched only when Pulse has orders", () => {
    const c = campaign({ utmMatched: false, curRows: [row({ spend: 100 })] });
    expect(ids(input({ hasOrders: true, campaigns: [c] }))).toContain("unmatched");
    expect(ids(input({ hasOrders: false, campaigns: [c] }))).not.toContain("unmatched");
  });

  it("click_metric and cpm_spike", () => {
    const cur = computeMetrics([row({ clicks: 300, linkClicks: 100, impressions: 5000, spend: 6500 })]);
    const prev = computeMetrics([row({ clicks: 100, linkClicks: 90, impressions: 5000, spend: 4000 })]);
    const out = ids(input({ account: { cur, deltas: compare(cur, prev) } }));
    expect(out).toContain("click_metric");
    expect(out).toContain("cpm_spike");
  });

  it("sorts urgent, then warn, then tip, and never uses dashes or semicolons in copy", () => {
    const out = buildInsights(
      input({
        hasPixel: false,
        spentLast2Days: 0,
        monthlyBudget: 10000,
        monthToDateSpend: 20000,
        campaigns: [campaign({ curRows: [sippyDay] }), campaign({ externalId: "c2", status: "paused", activeAdSetCount: 3, curRows: days(3, { spend: 1200 }) })],
      })
    );
    const order = { urgent: 0, warn: 1, tip: 2 };
    for (let i = 1; i < out.length; i++) expect(order[out[i].severity]).toBeGreaterThanOrEqual(order[out[i - 1].severity]);
    for (const i of out) {
      expect(`${i.title} ${i.why} ${i.fix}`).not.toMatch(/[–—;]/);
      expect(i.title.length).toBeLessThanOrEqual(60);
    }
  });

  it("healthByTarget keeps the worst severity", () => {
    const out = buildInsights(input({ campaigns: [campaign({ activeAdSetCount: 3, budgetAmount: 2000, curRows: days(3, { spend: 1200 }) })] }));
    expect(healthByTarget(out).get("c1")?.severity).toBe("urgent");
  });
});

describe("control guards", () => {
  it("anyone on the team except support", () => {
    expect(canChangeLiveAds("owner").ok).toBe(true);
    expect(canChangeLiveAds("admin").ok).toBe(true);
    expect(canChangeLiveAds("member").ok).toBe(true);
    expect(canChangeLiveAds("support").ok).toBe(false);
    expect(canChangeLiveAds(null).ok).toBe(false);
    expect(canRunAds("member")).toBe(true);
    expect(canRunAds("support")).toBe(false);
    expect(canRunAds(undefined)).toBe(false);
  });
  it("budget steps of at most 50%, exactly 50% allowed", () => {
    expect(checkBudgetChange({ budgetMode: "daily", current: 5000, next: 7500 }).ok).toBe(true);
    expect(checkBudgetChange({ budgetMode: "daily", current: 5000, next: 2500 }).ok).toBe(true);
    expect(checkBudgetChange({ budgetMode: "daily", current: 5000, next: 7600 }).ok).toBe(false);
  });
  it("refuses ad-set budgets, zero and Meta's floor", () => {
    expect(checkBudgetChange({ budgetMode: "adset_managed", current: null, next: 3000 }).ok).toBe(false);
    expect(checkBudgetChange({ budgetMode: "daily", current: 5000, next: 0 }).ok).toBe(false);
    // Meta's minimum comes from the ad account; unknown never blocks.
    expect(checkBudgetChange({ budgetMode: "daily", current: 1200, next: 900, currency: "NGN", minDaily: 1000 })).toEqual({ ok: false, error: "Meta needs at least ₦1,000 a day on this ad account." });
    expect(checkBudgetChange({ budgetMode: "daily", current: 1200, next: 900 }).ok).toBe(true);
    expect(checkBudgetChange({ budgetMode: "daily", current: 12, next: 9, currency: "USD", minDaily: 1 }).ok).toBe(true);
    expect(checkBudgetChange({ budgetMode: "lifetime", current: 1200, next: 900 }).ok).toBe(true);
  });
  it("stepBudget rounds to clean amounts", () => {
    expect(stepBudget(5000, 20)).toBe(6000);
    expect(stepBudget(5000, -20)).toBe(4000);
    expect(stepBudget(12345, 20)).toBe(15000);
  });
});

describe("launch plan", () => {
  const base: LaunchInput = {
    adAccountId: "6f1c8b8e-0000-4000-8000-000000000000",
    goal: "traffic",
    name: "Weekend drinks",
    primaryText: "House party tonight? Chilled drinks at your door in an hour.",
    headline: "Drinks in an hour",
    description: null,
    cta: "SHOP_NOW",
    link: "https://sippy.life",
    imageUrl: "https://cdn.example.com/a.jpg",
    pageId: "12345",
    cities: ["Lagos"],
    ageMin: 21,
    ageMax: 45,
    dailyBudget: 3000,
    endDate: null,
  };

  it("validates the form", () => {
    expect(launchInputSchema.safeParse(base).success).toBe(true);
    expect(launchInputSchema.safeParse({ ...base, headline: "" }).success).toBe(true);
    expect(launchInputSchema.safeParse({ ...base, link: null }).success).toBe(false);
    // Composio can't build WhatsApp ads yet.
    expect(launchInputSchema.safeParse({ ...base, goal: "messages", link: null }).success).toBe(false);
    expect(launchInputSchema.safeParse({ ...base, ageMin: 50, ageMax: 30 }).success).toBe(false);
    // No fixed floor in the schema: Meta's per-account minimum is checked in the wizard and mapped from Meta's refusal.
    expect(launchInputSchema.safeParse({ ...base, dailyBudget: 1000 }).success).toBe(true);
    expect(launchInputSchema.safeParse({ ...base, dailyBudget: 5 }).success).toBe(true);
    expect(launchInputSchema.safeParse({ ...base, dailyBudget: 0 }).success).toBe(false);
  });

  it("traffic optimises for link clicks (Composio's enum) with a campaign budget in kobo", () => {
    const p = buildLaunchPlan(base, { pixelId: null });
    expect(p.campaign).toEqual({ name: "Weekend drinks", objective: "OUTCOME_TRAFFIC", dailyBudgetMinor: 300000 });
    expect(p.adSet.optimizationGoal).toBe("LINK_CLICKS");
    expect(p.adSet).not.toHaveProperty("destinationType");
    expect(p.adSet.targetingBase.publisher_platforms).toEqual(["facebook", "instagram"]);
    expect(p.creative).toEqual({ link: "https://sippy.life", message: base.primaryText, callToAction: "SHOP_NOW" });
  });

  it("Advantage+ audience only with the top age at 65", () => {
    expect(buildLaunchPlan(base, { pixelId: null }).adSet.targetingBase.targeting_automation).toEqual({ advantage_audience: 0 });
    expect(buildLaunchPlan({ ...base, ageMax: 65 }, { pixelId: null }).adSet.targetingBase.targeting_automation).toEqual({ advantage_audience: 1 });
  });

  it("maps old buttons to ones Composio takes", () => {
    expect(normalizeCta("ORDER_NOW")).toBe("SHOP_NOW");
    expect(normalizeCta("BOOK_TRAVEL")).toBe("BOOK_NOW");
    expect(normalizeCta("LEARN_MORE")).toBe("LEARN_MORE");
    expect(buildLaunchPlan({ ...base, cta: "ORDER_NOW" as never }, { pixelId: null }).creative.callToAction).toBe("SHOP_NOW");
  });

  it("sales needs a pixel", () => {
    expect(() => buildLaunchPlan({ ...base, goal: "sales" }, { pixelId: null })).toThrow(/pixel/);
    expect(buildLaunchPlan({ ...base, goal: "sales" }, { pixelId: "999" }).adSet.promotedObject).toEqual({ pixel_id: "999", custom_event_type: "PURCHASE" });
  });

  it("sales optimises for the tenant's win event", () => {
    expect(buildLaunchPlan({ ...base, goal: "sales" }, { pixelId: "999", customEventType: "COMPLETE_REGISTRATION" }).adSet.promotedObject).toEqual({
      pixel_id: "999",
      custom_event_type: "COMPLETE_REGISTRATION",
    });
  });

  it("end date uses the ad account's timezone offset", () => {
    expect(buildLaunchPlan({ ...base, endDate: "2026-12-31" }, { pixelId: null, timeZone: "Africa/Lagos" }).adSet.endTime).toBe("2026-12-31T23:59:00+0100");
    expect(buildLaunchPlan({ ...base, endDate: "2026-12-31" }, { pixelId: null, timeZone: "Africa/Nairobi" }).adSet.endTime).toBe("2026-12-31T23:59:00+0300");
    expect(buildLaunchPlan({ ...base, endDate: "2026-12-31" }, { pixelId: null }).adSet.endTime).toBe("2026-12-31T23:59:00+0000");
  });

  it("geo targeting in Composio's shape, whole country from the playbook", () => {
    expect(geoTargeting([], "NG")).toEqual({ location_type: "countries", locations: ["NG"] });
    expect(geoTargeting([], "GH")).toEqual({ location_type: "countries", locations: ["GH"] });
    expect(geoTargeting([{ key: "1630653", type: "city" }, { key: "1611075", type: "city" }], "NG")).toEqual({
      location_type: "cities",
      locations: ["1630653", "1611075"],
      location_radius: 16,
    });
    expect(geoTargeting([{ key: "2575", type: "region" }], "NG")).toEqual({ location_type: "regions", locations: ["2575"] });
    expect(() => geoTargeting([{ key: "2575", type: "region" }, { key: "1", type: "city" }], "NG")).toThrow(/cities or states/);
  });

  it("suggested budget", () => {
    expect(suggestedDailyBudget(null)).toBeNull();
    expect(suggestedDailyBudget(null, 3000)).toBe(6000);
    expect(suggestedDailyBudget(null, null, 90000)).toBe(3000);
    expect(suggestedDailyBudget(500, 3000)).toBe(3000);
    expect(suggestedDailyBudget(1800, 3000)).toBe(3500);
    expect(suggestedDailyBudget(12, 1)).toBe(25);
  });

  it("daily budget problems", () => {
    const fmt = (n: number) => `$${n}`;
    expect(dailyBudgetProblem(0, null, fmt)).toMatch(/above zero/);
    expect(dailyBudgetProblem(5, null, fmt)).toBeNull();
    expect(dailyBudgetProblem(5, 10, fmt)).toBe("Meta needs at least $10 a day on this ad account.");
    expect(dailyBudgetProblem(10, 10, fmt)).toBeNull();
  });

  it("launched structure rows, so the campaign shows before the nightly sync", () => {
    const plan = buildLaunchPlan(base, { pixelId: null });
    const targeting = { ...plan.adSet.targetingBase, location_type: "countries", locations: ["NG"] };
    const rows = launchedStructure(base, plan, { campaignId: "c1", adSetId: "s1", adId: "a1" }, targeting);
    expect(rows.campaign).toMatchObject({ externalId: "c1", name: "Weekend drinks", objective: "OUTCOME_TRAFFIC", status: "paused", budgetMode: "daily", budgetAmount: 3000 });
    expect(rows.adSet).toMatchObject({ externalId: "s1", campaignExternalId: "c1", optimizationGoal: "LINK_CLICKS", status: "paused", targeting });
    expect(rows.ad).toMatchObject({ externalId: "a1", adSetExternalId: "s1", status: "paused", creativeExternalId: null });
    const partial = launchedStructure(base, plan, { campaignId: "c1" }, targeting);
    expect(partial.adSet).toBeNull();
    expect(partial.ad).toBeNull();
  });
});

describe("profile", () => {
  it("keeps good fields when one is bad", () => {
    const p = parseAdsProfile({ targetCost: 1500, marginPct: 500, cities: ["Lagos"] });
    expect(p.targetCost).toBe(1500);
    expect(p.marginPct).toBeNull();
    expect(p.cities).toEqual(["Lagos"]);
  });
  it("falls back to service-area cities, FCT becomes Abuja", () => {
    expect(citiesFromGeoScope([{ states: ["Lagos", "FCT", "Abuja"] }])).toEqual(["Lagos", "Abuja"]);
    expect(parseAdsProfile({}, ["Lagos"]).cities).toEqual(["Lagos"]);
  });
  it("break-even numbers and target fallback", () => {
    const b = businessNumbers(parseAdsProfile({ averageOrderValue: 20000, marginPct: 25 }), null);
    expect(b).toMatchObject({ breakEvenCost: 5000, breakEvenRoas: 4, targetCost: 5000, targetSource: "break_even", aovSource: "profile" });
    const withOrders = businessNumbers(parseAdsProfile({ targetCost: 1500, marginPct: 25 }), 30000);
    expect(withOrders).toMatchObject({ averageOrderValue: 30000, aovSource: "orders", targetCost: 1500, targetSource: "profile" });
  });
});
