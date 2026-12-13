import { describe, expect, it } from "vitest";
import {
  accountMedianCpc,
  breakEvenDecision,
  guardrailMessage,
  judgedOnWins,
  launchWatchDecision,
  median,
  metaReportedWins,
  pickWins,
  shouldAutoPause,
  weeklyMoneyLine,
  winsFromOrders,
} from "@/lib/ads/guardrails";
import { parsePlaybook, playbookFromPreset, autoPauseEnabled } from "@/lib/ads/playbook";
import type { InsightRow } from "@/lib/ads/metrics";

const g = { maxCostMultiple: 2, noWinSpendMultiple: 3 };
const row = (over: Partial<InsightRow>): InsightRow => ({
  date: "2026-12-10",
  spend: 0,
  impressions: 0,
  reach: null,
  frequency: null,
  clicks: 0,
  linkClicks: null,
  conversions: 0,
  conversionValue: 0,
  actions: [],
  ...over,
});
const DASHES = /[–—]/;

describe("breakEvenDecision", () => {
  it("skips without a target cost", () => {
    expect(breakEvenDecision({ spend: 100000, wins: 0, targetCost: null, guardrails: g }).kind).toBe("skip");
  });
  it("no wins past noWinSpendMultiple x target", () => {
    expect(breakEvenDecision({ spend: 2999, wins: 0, targetCost: 1000, guardrails: g }).kind).toBe("ok");
    const d = breakEvenDecision({ spend: 3000, wins: 0, targetCost: 1000, guardrails: g });
    expect(d.kind).toBe("no_wins");
    if (d.kind === "no_wins") expect(d.limit).toBe(3000);
  });
  it("cost per win above maxCostMultiple x target, only after the minimum spend", () => {
    // one sale at 2,500: cost per win 2.5x but too little spend to judge
    expect(breakEvenDecision({ spend: 2500, wins: 1, targetCost: 1000, guardrails: g }).kind).toBe("ok");
    const d = breakEvenDecision({ spend: 5000, wins: 2, targetCost: 1000, guardrails: g });
    expect(d.kind).toBe("cost_too_high");
    if (d.kind === "cost_too_high") expect(d.costPerWin).toBe(2500);
    expect(breakEvenDecision({ spend: 6000, wins: 3, targetCost: 1000, guardrails: g }).kind).toBe("ok");
  });
  it("the Sippy-like case: 11,337 spent, zero purchases, target 2,000", () => {
    expect(breakEvenDecision({ spend: 11337, wins: 0, targetCost: 2000, guardrails: g }).kind).toBe("no_wins");
  });
});

describe("wins", () => {
  it("source of wins follows the playbook", () => {
    expect(winsFromOrders("orders_webhook")).toBe(true);
    expect(winsFromOrders("both")).toBe(true);
    expect(winsFromOrders("pixel")).toBe(false);
    expect(pickWins("orders_webhook", 2, 9)).toBe(2);
    expect(pickWins("pixel", 2, 9)).toBe(9);
    expect(pickWins("none", 2, 9)).toBe(9);
    expect(pickWins("both", 4, 3)).toBe(4);
  });
  it("Meta-reported wins by win kind", () => {
    const rows = [
      row({ conversions: 2, actions: [{ actionType: "offsite_conversion.fb_pixel_purchase", value: 2 }, { actionType: "lead", value: 5 }] }),
      row({ actions: [{ actionType: "offsite_conversion.fb_pixel_complete_registration", value: 3 }, { actionType: "complete_registration", value: 3 }] }),
    ];
    expect(metaReportedWins(rows, "purchase")).toBe(2);
    expect(metaReportedWins(rows, "ticket")).toBe(2);
    expect(metaReportedWins(rows, "lead")).toBe(5);
    expect(metaReportedWins(rows, "signup")).toBe(3);
  });
  it("awareness and engagement campaigns are not judged on wins", () => {
    expect(judgedOnWins("OUTCOME_AWARENESS")).toBe(false);
    expect(judgedOnWins("OUTCOME_ENGAGEMENT")).toBe(false);
    expect(judgedOnWins("OUTCOME_SALES")).toBe(true);
    expect(judgedOnWins("OUTCOME_TRAFFIC")).toBe(true);
    expect(judgedOnWins(null)).toBe(true);
  });
});

describe("launchWatchDecision", () => {
  const base = { hoursSinceLaunch: 10, watchHours: 72, accountMedianCpc: 50, targetCost: 2000 };
  it("only inside the watch window", () => {
    expect(launchWatchDecision({ ...base, hoursSinceLaunch: 80, spend: 5000, linkClicks: 0 }).kind).toBe("skip");
  });
  it("no clicks after meaningful spend (half the target)", () => {
    expect(launchWatchDecision({ ...base, spend: 999, linkClicks: 0 }).kind).toBe("ok");
    expect(launchWatchDecision({ ...base, spend: 1000, linkClicks: 0 }).kind).toBe("launch_no_clicks");
  });
  it("no target: meaningful spend is 20 median clicks", () => {
    expect(launchWatchDecision({ ...base, targetCost: null, spend: 999, linkClicks: 0 }).kind).toBe("ok");
    expect(launchWatchDecision({ ...base, targetCost: null, spend: 1000, linkClicks: 0 }).kind).toBe("launch_no_clicks");
    expect(launchWatchDecision({ ...base, targetCost: null, accountMedianCpc: null, spend: 99999, linkClicks: 0 }).kind).toBe("ok");
  });
  it("cost per click far above the account median", () => {
    expect(launchWatchDecision({ ...base, spend: 1000, linkClicks: 4 }).kind).toBe("ok"); // too few clicks
    expect(launchWatchDecision({ ...base, spend: 1000, linkClicks: 5 }).kind).toBe("launch_high_cpc"); // 200 > 150
    expect(launchWatchDecision({ ...base, spend: 750, linkClicks: 5 }).kind).toBe("ok"); // 150, not above
  });
});

describe("median", () => {
  it("odd, even, empty, and campaigns with too few clicks left out", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(accountMedianCpc([{ spend: 1000, linkClicks: 20 }, { spend: 3000, linkClicks: 20 }, { spend: 9999, linkClicks: 2 }])).toBe(100);
  });
});

describe("auto pause opt in", () => {
  it("is off unless the playbook says true", () => {
    const pb = playbookFromPreset("delivery", "NG");
    expect(autoPauseEnabled(pb)).toBe(false);
    expect(shouldAutoPause(pb, { kind: "no_wins" })).toBe(false);
    const on = parsePlaybook({ ...pb, guardrails: { ...pb.guardrails, autoPause: true } }).playbook;
    expect(autoPauseEnabled(on)).toBe(true);
    expect(shouldAutoPause(on, { kind: "no_wins" })).toBe(true);
    expect(shouldAutoPause(on, { kind: "cost_too_high" })).toBe(true);
    expect(shouldAutoPause(on, { kind: "launch_no_clicks" })).toBe(false);
  });
  it("an old playbook without autoPause still parses its guardrails", () => {
    const pb = parsePlaybook({ preset: "delivery", country: "NG", guardrails: { maxCostMultiple: 3, noWinSpendMultiple: 4, watchHours: 48 } }).playbook;
    expect(pb.guardrails.maxCostMultiple).toBe(3);
    expect(autoPauseEnabled(pb)).toBe(false);
  });
});

describe("wording", () => {
  const win = { kind: "ticket" as const, singular: "ticket", plural: "tickets" };
  it("alerts use the tenant's win words and no dashes", () => {
    const msgs = [
      guardrailMessage({ kind: "no_wins", reason: "", spend: 11337, wins: 0, costPerWin: null, limit: 6000 }, { campaignName: "Sales", currency: "NGN", win, windowDays: 7, paused: true }),
      guardrailMessage({ kind: "cost_too_high", reason: "", spend: 9000, wins: 1, costPerWin: 9000, limit: 4000 }, { campaignName: "Sales", currency: "NGN", win, windowDays: 7, paused: false }),
      guardrailMessage({ kind: "launch_no_clicks", reason: "", spend: 1000, linkClicks: 0, cpc: null, limit: 1000 }, { campaignName: "New", currency: "NGN", win, windowDays: 7, paused: false }),
      guardrailMessage({ kind: "launch_high_cpc", reason: "", spend: 1000, linkClicks: 5, cpc: 200, limit: 150 }, { campaignName: "New", currency: "NGN", win, windowDays: 7, paused: false }),
    ];
    expect(msgs[0]).toContain("no tickets");
    expect(msgs[0]).toContain("NGN 11,337");
    expect(msgs[0]).toContain("Pulse paused it");
    expect(msgs[1]).toContain("per ticket");
    expect(msgs[1]).toContain("1 ticket for");
    for (const m of msgs) expect(DASHES.test(m)).toBe(false);
  });
  it("weekly money line", () => {
    const line = weeklyMoneyLine({ spend: 11337, wins: 0, ordersRevenue: 46500, ordersCount: 3, currency: "NGN", win: { kind: "purchase", singular: "order", plural: "orders" } });
    expect(line).toBe("Ad spend NGN 11,337. 0 orders from ads. NGN 46,500 from 3 paid orders reported to Pulse.");
    const pixel = weeklyMoneyLine({ spend: 1000, wins: null, ordersRevenue: 0, ordersCount: 1, currency: "GHS", win });
    expect(pixel).toBe("Ad spend GHS 1,000. GHS 0 from 1 paid order reported to Pulse.");
    expect(DASHES.test(line)).toBe(false);
    expect(weeklyMoneyLine({ spend: 9000, wins: 3, ordersRevenue: 60000, ordersCount: 4, currency: "NGN", win: { kind: "purchase", singular: "order", plural: "orders" } })).toBe(
      "Ad spend NGN 9,000. 3 orders from ads. NGN 3,000 per order. NGN 60,000 from 4 paid orders reported to Pulse."
    );
  });
});
