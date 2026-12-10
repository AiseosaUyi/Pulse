import { describe, it, expect } from "vitest";
import { resolveInsightsWindow } from "@/lib/ads/insights-window";

const now = new Date("2026-12-10T12:00:00Z");

function days(since: string, until: string): number {
  return (Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000 + 1;
}

describe("resolveInsightsWindow", () => {
  it("defaults to the rolling 3-day window ending today", () => {
    const w = resolveInsightsWindow({}, now);
    expect(w).toEqual({ ok: true, since: "2026-12-07", until: "2026-12-10", chunks: [{ since: "2026-12-07", until: "2026-12-10" }] });
  });

  it("splits a backfill into chunks of at most 30 days covering every day once", () => {
    const w = resolveInsightsWindow({ since: "2026-03-01", until: "2026-12-10" }, now);
    if (!w.ok) throw new Error(w.error);
    expect(w.chunks[0].since).toBe("2026-03-01");
    expect(w.chunks.at(-1)!.until).toBe("2026-12-10");
    let total = 0;
    w.chunks.forEach((c, i) => {
      expect(days(c.since, c.until)).toBeLessThanOrEqual(30);
      total += days(c.since, c.until);
      if (i > 0) expect(days(w.chunks[i - 1].until, c.since)).toBe(2); // next day, no gap, no overlap
    });
    expect(total).toBe(days("2026-03-01", "2026-12-10"));
  });

  it("defaults until to today when only since is given", () => {
    const w = resolveInsightsWindow({ since: "2026-12-01" }, now);
    expect(w.ok && w.until).toBe("2026-12-10");
  });

  it.each([
    [{ since: "2026-3-1" }, "real date"],
    [{ since: "2026-02-31" }, "real date"],
    [{ since: "2026-12-05", until: "2026-12-01" }, "after"],
    [{ since: "2026-12-01", until: "2026-12-11" }, "future"],
    [{ since: "2025-01-01", until: "2026-12-10" }, "most is"],
    [{ until: "2026-12-01" }, "needs since"],
  ])("rejects %j", (params, message) => {
    const w = resolveInsightsWindow(params, now);
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error).toContain(message);
  });
});
