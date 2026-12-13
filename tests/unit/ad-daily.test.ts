import { describe, it, expect } from "vitest";
import {
  actionsFromRaw,
  addDays,
  daySpan,
  isDateKey,
  mapAdDailyRows,
  resolveDailyRange,
  todayKey,
  type AdDailyAccount,
  type AdDailyRowInput,
} from "@/lib/ads/daily-insights";

// 2026-12-09 23:30 UTC is already 2026-12-10 in Lagos (UTC+1).
const NOW = new Date("2026-12-09T23:30:00Z");

describe("date helpers", () => {
  it("validates real calendar dates only", () => {
    expect(isDateKey("2026-12-01")).toBe(true);
    expect(isDateKey("2026-02-30")).toBe(false);
    expect(isDateKey("2026-12-1")).toBe(false);
    expect(isDateKey(null)).toBe(false);
  });

  it("uses the account timezone for today", () => {
    expect(todayKey(NOW, "Africa/Lagos")).toBe("2026-12-10");
    expect(todayKey(NOW, "UTC")).toBe("2026-12-09");
  });

  it("adds days across a year boundary and counts inclusive spans", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(daySpan("2026-12-01", "2026-12-01")).toBe(1);
    expect(daySpan("2026-12-01", "2026-12-07")).toBe(7);
  });
});

describe("resolveDailyRange", () => {
  it("defaults to the last 7 days ending today in the account timezone", () => {
    expect(resolveDailyRange(null, null, NOW, "Africa/Lagos")).toEqual({ ok: true, since: "2026-12-04", until: "2026-12-10" });
  });

  it("defaults since to 7 days ending at a given until", () => {
    expect(resolveDailyRange(undefined, "2026-12-07", NOW)).toEqual({ ok: true, since: "2026-12-01", until: "2026-12-07" });
  });

  it("accepts exactly 92 days and rejects 93", () => {
    expect(resolveDailyRange("2026-09-01", addDays("2026-09-01", 91), NOW).ok).toBe(true);
    const r = resolveDailyRange("2026-09-01", addDays("2026-09-01", 92), NOW);
    expect(r.ok).toBe(false);
  });

  it("rejects bad dates and an inverted range", () => {
    expect(resolveDailyRange("2026-13-01", null, NOW).ok).toBe(false);
    expect(resolveDailyRange(null, "yesterday", NOW).ok).toBe(false);
    expect(resolveDailyRange("2026-12-08", "2026-12-01", NOW)).toEqual({ ok: false, error: "since must be on or before until" });
  });
});

describe("actionsFromRaw", () => {
  it("reads Meta's actions list and skips junk", () => {
    expect(
      actionsFromRaw({
        actions: [
          { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "9" },
          { action_type: "link_click", value: 98 },
          { value: "3" },
          null,
        ],
      })
    ).toEqual([
      { actionType: "onsite_conversion.messaging_conversation_started_7d", value: 9 },
      { actionType: "link_click", value: 98 },
    ]);
    expect(actionsFromRaw({})).toEqual([]);
    expect(actionsFromRaw(null)).toEqual([]);
  });
});

describe("mapAdDailyRows", () => {
  const accounts = new Map<string, AdDailyAccount>([["acc1", { name: "Sippy Life", externalAccountId: "act_1" }]]);
  const names = new Map<string, string>([["acc1:c1", "Xmas CTWA"]]);
  const row = (externalId: string, date: string, spend: number | string, extra: Partial<AdDailyRowInput> = {}): AdDailyRowInput => ({
    adAccountId: "acc1",
    externalId,
    date,
    spend,
    impressions: "1000",
    clicks: 12,
    linkClicks: null,
    conversions: 0,
    currency: "NGN",
    raw: {},
    ...extra,
  });

  it("maps names, accounts and numbers, oldest day first then by spend", () => {
    const out = mapAdDailyRows(
      [
        row("c1", "2026-12-06", "100.456"),
        row("c2", "2026-12-05", 50, { linkClicks: "7", conversions: "2", raw: { actions: [{ action_type: "lead", value: "1" }] } }),
        row("c1", "2026-12-05", 200),
      ],
      names,
      accounts
    );
    expect(out.map((r) => `${r.date}:${r.campaignId}`)).toEqual(["2026-12-05:c1", "2026-12-05:c2", "2026-12-06:c1"]);
    expect(out[0]).toMatchObject({ campaignName: "Xmas CTWA", accountId: "act_1", accountName: "Sippy Life", spend: 200, impressions: 1000, clicks: 12, linkClicks: null, results: 0 });
    expect(out[1]).toMatchObject({ campaignName: "Unknown campaign c2", linkClicks: 7, results: 2, actions: [{ actionType: "lead", value: 1 }] });
    expect(out[2].spend).toBe(100.46);
  });

  it("copes with an account it does not know", () => {
    const [r] = mapAdDailyRows([row("c1", "2026-12-05", 1, { adAccountId: "other", currency: null })], names, accounts, "NGN");
    expect(r).toMatchObject({ accountId: null, accountName: null, currency: "NGN", campaignName: "Unknown campaign c1" });
    const [g] = mapAdDailyRows([row("c1", "2026-12-05", 1, { currency: null })], names, new Map([["acc1", { name: "X", externalAccountId: "act_1", currency: "GHS" }]]));
    expect(g.currency).toBe("GHS");
  });
});
