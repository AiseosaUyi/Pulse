import { describe, expect, it } from "vitest";
import {
  costPerWinLabel,
  goalCards,
  parsePlaybook,
  playbookFromPreset,
  playbookSchema,
  PRESETS,
  resolveMarket,
  WIN_META_EVENT,
} from "@/lib/ads/playbook";
import { GOAL_INFO } from "@/lib/ads/launch-plan";

describe("ads playbook", () => {
  it("every preset is a valid playbook", () => {
    for (const p of PRESETS) expect(playbookSchema.safeParse(playbookFromPreset(p, "ng")).success).toBe(true);
  });

  it("no stored playbook means custom, not configured, in the fallback country", () => {
    const { playbook, configured } = parsePlaybook(undefined, "GH");
    expect(configured).toBe(false);
    expect(playbook.preset).toBe("custom");
    expect(playbook.country).toBe("GH");
  });

  it("keeps good fields when one is bad", () => {
    const { playbook, configured } = parsePlaybook({ preset: "events", country: "ng", currency: "naira", win: { kind: "ticket", singular: "ticket", plural: "tickets" } });
    expect(configured).toBe(true);
    expect(playbook.country).toBe("NG");
    expect(playbook.currency).toBeNull();
    expect(playbook.win.singular).toBe("ticket");
  });

  it("the default goal is always one that is enabled", () => {
    const { playbook } = parsePlaybook({ preset: "delivery", goals: { enabled: ["awareness"], default: "traffic", labels: {} } });
    expect(playbook.goals.default).toBe("awareness");
  });

  it("goal cards use the tenant's wording", () => {
    const cards = goalCards(playbookFromPreset("events", "NG"), GOAL_INFO);
    expect(cards.map((c) => c.goal)).toEqual(["traffic", "sales", "awareness"]);
    expect(cards[1].label).toBe("Ticket sales");
    expect(cards[0].label).toBe(GOAL_INFO.traffic.label);
  });

  it("wording and Meta events follow the win", () => {
    expect(costPerWinLabel(playbookFromPreset("education", "NG"))).toBe("Cost per signup");
    expect(WIN_META_EVENT.signup.pixelEvent).toBe("CompleteRegistration");
  });

  it("market comes from the playbook, then the ad account", () => {
    const pb = playbookFromPreset("delivery", "NG");
    expect(resolveMarket(pb, { currency: "NGN", timezone: "Africa/Lagos" })).toEqual({ country: "NG", currency: "NGN", timezone: "Africa/Lagos" });
    expect(resolveMarket({ ...pb, currency: "USD" }, { currency: "NGN" }).currency).toBe("USD");
  });
});
