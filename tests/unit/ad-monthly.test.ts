import { describe, it, expect } from "vitest";
import {
  clampMonths,
  currentMonthKey,
  groupAdSpendByMonth,
  isMonthKey,
  monthEndDate,
  monthRange,
  pickCurrency,
  rangeStartDate,
  type AdInsightRowInput,
  type CampaignLookup,
} from "@/lib/ads/monthly-spend";

const accountNames = new Map<string, string | null>([["acc1", "Sippy Life"]]);
const campaigns = new Map<string, CampaignLookup>([
  ["acc1:c1", { name: "Christmas push", accountName: "Sippy Life" }],
  ["acc1:c2", { name: "Brand awareness", accountName: "Sippy Life" }],
]);

function row(externalId: string, date: string, spend: number | string, extra: Partial<AdInsightRowInput> = {}): AdInsightRowInput {
  return { adAccountId: "acc1", externalId, date, spend, impressions: 100, clicks: 5, conversions: 1, ...extra };
}

describe("month helpers", () => {
  it("builds a newest-first range that crosses a year boundary", () => {
    expect(monthRange("2026-02", 4)).toEqual(["2026-02", "2026-01", "2025-12", "2025-11"]);
    expect(rangeStartDate("2026-02", 4)).toBe("2025-11-01");
  });

  it("clamps months to 1..24 with a default of 12", () => {
    expect(clampMonths(undefined)).toBe(12);
    expect(clampMonths(null)).toBe(12);
    expect(clampMonths("abc")).toBe(12);
    expect(clampMonths("0")).toBe(1);
    expect(clampMonths(99)).toBe(24);
    expect(clampMonths("6")).toBe(6);
  });

  it("uses the Lagos calendar month for 'now'", () => {
    // 23:30 UTC on 31 Dec is already 1 Jan in Lagos (UTC+1).
    expect(currentMonthKey(new Date("2026-12-31T23:30:00Z"), "Africa/Lagos")).toBe("2027-01");
    expect(currentMonthKey(new Date("2026-12-10T12:00:00Z"))).toBe("2026-12");
  });

  it("validates month keys and finds month ends", () => {
    expect(isMonthKey("2026-12")).toBe(true);
    expect(isMonthKey("2026-13")).toBe(false);
    expect(isMonthKey("last30")).toBe(false);
    expect(monthEndDate("2028-02")).toBe("2028-02-29");
  });

  it("picks the most common currency, the given fallback when none", () => {
    expect(pickCurrency([])).toBe("USD");
    expect(pickCurrency([], "NGN")).toBe("NGN");
    expect(pickCurrency(["USD", "NGN", "USD"])).toBe("USD");
  });
});

describe("groupAdSpendByMonth", () => {
  const months = monthRange("2026-12", 3); // 2026-12, 2026-11, 2026-10

  it("groups by calendar month, newest first, with zero months kept", () => {
    const rows = [
      row("c1", "2026-12-01", "1000.50"),
      row("c1", "2026-12-09", 500),
      row("c2", "2026-12-05", 2000),
      row("c1", "2026-10-31", 300),
    ];
    const out = groupAdSpendByMonth(rows, months, campaigns, accountNames);
    expect(out.map((m) => m.month)).toEqual(["2026-12", "2026-11", "2026-10"]);

    const dec = out[0];
    expect(dec.spend).toBe(3500.5);
    expect(dec.impressions).toBe(300);
    expect(dec.clicks).toBe(15);
    expect(dec.results).toBe(3);
    expect(dec.campaigns.map((c) => c.name)).toEqual(["Brand awareness", "Christmas push"]);
    expect(dec.campaigns[1]).toEqual({
      externalId: "c1",
      name: "Christmas push",
      accountName: "Sippy Life",
      spend: 1500.5,
      impressions: 200,
      clicks: 10,
      results: 2,
    });

    expect(out[1]).toEqual({ month: "2026-11", spend: 0, impressions: 0, clicks: 0, results: 0, campaigns: [] });
    expect(out[2].spend).toBe(300);
  });

  it("counts spend for campaigns with no ad_campaigns row", () => {
    const out = groupAdSpendByMonth([row("999", "2026-12-02", 250)], months, campaigns, accountNames);
    expect(out[0].spend).toBe(250);
    expect(out[0].campaigns[0]).toMatchObject({ externalId: "999", name: "Unknown campaign 999", accountName: "Sippy Life" });
  });

  it("drops campaigns with no spend and no impressions, keeps impression-only ones", () => {
    const rows = [
      row("c1", "2026-12-02", 0, { impressions: 0, clicks: 0, conversions: 0 }),
      row("c2", "2026-12-02", 0, { impressions: 40 }),
    ];
    const out = groupAdSpendByMonth(rows, months, campaigns, accountNames);
    expect(out[0].campaigns.map((c) => c.externalId)).toEqual(["c2"]);
    expect(out[0].impressions).toBe(40);
  });

  it("ignores rows outside the range and treats nulls as zero", () => {
    const rows = [row("c1", "2026-09-30", 999), row("c1", "2026-12-03", 10, { clicks: null, conversions: null })];
    const out = groupAdSpendByMonth(rows, months, campaigns, accountNames);
    expect(out.reduce((s, m) => s + m.spend, 0)).toBe(10);
    expect(out[0].clicks).toBe(0);
    expect(out[0].results).toBe(0);
  });

  it("avoids float drift when summing many small amounts", () => {
    const rows = Array.from({ length: 10 }, (_, i) => row("c1", `2026-12-${String(i + 1).padStart(2, "0")}`, 0.1));
    const out = groupAdSpendByMonth(rows, months, campaigns, accountNames);
    expect(out[0].spend).toBe(1);
  });
});
