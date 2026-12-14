import { describe, it, expect } from "vitest";
import { planMoves, type Insight } from "@/lib/ads/insights";

const ins = (id: string, kind: Insight["action"]["kind"], name?: string, money = 10): Insight => ({
  id,
  severity: "warn",
  title: id,
  why: "",
  fix: "",
  moneyAtStake: money,
  action: { kind, label: "Do it", target: name ? { level: "campaign", externalId: name, adAccountId: "a", name } : undefined },
});

describe("planMoves", () => {
  it("keeps explanations out of the moves", () => {
    const { moves, notes } = planMoves([ins("cpm_spike", "learn"), ins("no_tracking", "setup_tracking")]);
    expect(moves.map((m) => m.id)).toEqual(["no_tracking"]);
    expect(notes.map((n) => n.id)).toEqual(["cpm_spike"]);
  });

  it("folds the same problem on several campaigns into the first one", () => {
    const { moves } = planMoves([
      ins("weak_hook:1", "new_creative", "Xmas", 30),
      ins("bleeding:2", "pause", "Promo", 50),
      ins("weak_hook:3", "new_creative", "Bundle", 20),
      ins("weak_hook:4", "new_creative", "Gin", 10),
    ]);
    expect(moves.map((m) => m.id)).toEqual(["weak_hook:1", "bleeding:2"]);
    expect(moves[0].also).toEqual(["Bundle", "Gin"]);
    expect(moves[0].moneyAtStake).toBe(60);
    expect(moves[1].also).toEqual([]);
  });
});
