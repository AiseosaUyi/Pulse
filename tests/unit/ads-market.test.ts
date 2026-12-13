import { describe, expect, it } from "vitest";
import { cleanAmount, countryCodeFromName, countryName, fallbackCountryFromSettings, metaCurrencyOffset, minDailyBudgetMajor, utcOffsetFor } from "@/lib/ads/market";
import { money, resultKindFor, resultLabelFor, winResultKind } from "@/lib/ads/metrics";
import { friendlyLaunchError, isMissingPageRole, pageIdFromError } from "@/lib/ads/launch-errors";
import { pageAdAccess } from "@/lib/composio/ads-executors";
import { playbookFromPreset } from "@/lib/ads/playbook";
import { stepBudget } from "@/lib/ads/control-guards";

describe("countries", () => {
  it("names and codes both ways", () => {
    expect(countryName("NG")).toBe("Nigeria");
    expect(countryName("gh")).toBe("Ghana");
    expect(countryCodeFromName("Nigeria")).toBe("NG");
    expect(countryCodeFromName("kenya")).toBe("KE");
    expect(countryCodeFromName("GB")).toBe("GB");
    expect(countryCodeFromName("Atlantis")).toBeNull();
    expect(countryCodeFromName("")).toBeNull();
  });

  it("fallback country: finder country, then service area, then the default", () => {
    expect(fallbackCountryFromSettings({ finder: { country: "gh" } }, "NG")).toBe("GH");
    expect(fallbackCountryFromSettings({ outbound_filters: { geoScope: [{ country: "Kenya", states: [] }] } }, "NG")).toBe("KE");
    expect(fallbackCountryFromSettings({ outboundFilters: { geoScope: [{ country: "Nowhere" }] } }, "NG")).toBe("NG");
    expect(fallbackCountryFromSettings(null, "US")).toBe("US");
  });
});

describe("Meta budgets", () => {
  it("min_daily_budget is in minor units, except offset-1 currencies", () => {
    expect(metaCurrencyOffset("NGN")).toBe(100);
    expect(metaCurrencyOffset("JPY")).toBe(1);
    expect(minDailyBudgetMajor("100000", "NGN")).toBe(1000);
    expect(minDailyBudgetMajor(100, "USD")).toBe(1);
    expect(minDailyBudgetMajor(150, "JPY")).toBe(150);
    expect(minDailyBudgetMajor(undefined, "USD")).toBeNull();
    expect(minDailyBudgetMajor("abc", "USD")).toBeNull();
    expect(minDailyBudgetMajor(0, "USD")).toBeNull();
  });

  it("clean amounts at any scale", () => {
    expect(cleanAmount(3600)).toBe(3500);
    expect(cleanAmount(36)).toBe(35);
    expect(cleanAmount(7)).toBe(7);
    expect(cleanAmount(0)).toBe(0);
  });

  it("budget steps round to two significant figures in any currency", () => {
    expect(stepBudget(50, 20)).toBe(60);
    expect(stepBudget(5000, 20)).toBe(6000);
  });
});

describe("timezone offsets", () => {
  it("formats the zone's offset on that date", () => {
    expect(utcOffsetFor("2026-12-31", "Africa/Lagos")).toBe("+0100");
    expect(utcOffsetFor("2026-12-31", "America/New_York")).toBe("-0500");
    expect(utcOffsetFor("2026-07-01", "America/New_York")).toBe("-0400");
    expect(utcOffsetFor("2026-12-31", "Asia/Kolkata")).toBe("+0530");
    expect(utcOffsetFor("2026-12-31", "UTC")).toBe("+0000");
    expect(utcOffsetFor("2026-12-31", "Not/AZone")).toBe("+0000");
    expect(utcOffsetFor("2026-12-31", null)).toBe("+0000");
  });
});

describe("money", () => {
  it("formats any currency, keeping ₦ for NGN", () => {
    expect(money(3000, "NGN")).toBe("₦3,000");
    expect(money(3000.4, "USD")).toBe("$3,000");
    expect(money(12.5, "USD")).toBe("$12.5");
    expect(money(2500, "GBP")).toBe("£2,500");
    expect(money(1200, "KES")).toBe("KES 1,200");
    expect(money(10, "XX1")).toBe("XX1 10");
  });
});

describe("results follow the tenant's win", () => {
  it("conversion campaigns count the win", () => {
    expect(winResultKind("purchase")).toBe("purchase");
    expect(winResultKind("ticket")).toBe("purchase");
    expect(winResultKind("signup")).toBe("signup");
    expect(winResultKind("lead")).toBe("lead");
    expect(winResultKind("chat")).toBe("conversation");
    expect(resultKindFor("OUTCOME_SALES", "OFFSITE_CONVERSIONS", "signup")).toBe("signup");
    expect(resultKindFor("OUTCOME_SALES", null, "lead")).toBe("lead");
    expect(resultKindFor("OUTCOME_SALES", "OFFSITE_CONVERSIONS")).toBe("purchase");
    expect(resultKindFor("OUTCOME_TRAFFIC", "LINK_CLICKS", "signup")).toBe("landing_page_view");
  });

  it("labels use the playbook's words for the win only", () => {
    const events = playbookFromPreset("events", "NG");
    expect(resultLabelFor("purchase", events)).toEqual({ one: "ticket", many: "tickets", cost: "Cost per ticket" });
    expect(resultLabelFor("landing_page_view", events).many).toBe("site visits");
    const edu = playbookFromPreset("education", "GB");
    expect(resultLabelFor("signup", edu).cost).toBe("Cost per signup");
    expect(resultLabelFor("purchase", edu).many).toBe("purchases");
    expect(resultLabelFor("purchase", null).cost).toBe("Cost per purchase");
  });
});

describe("launch errors", () => {
  const pageErr = new Error(
    'Composio tool METAADS_CREATE_AD failed: Application does not have permission for this action Missing Page permission - To create posts for Page 123456, contact an admin to get permission for Advertiser role or higher (#200)'
  );

  it("spots Meta's missing Page role", () => {
    expect(isMissingPageRole(pageErr.message)).toBe(true);
    expect(pageIdFromError(pageErr.message)).toBe("123456");
    expect(isMissingPageRole("(#200) Requires ads_management permission")).toBe(false);
  });

  it("explains it in plain words, with the Page name when known", () => {
    expect(friendlyLaunchError(pageErr, { pageName: "Acme", pageId: "123456" })).toBe(
      "Your Meta login has no role on the Facebook Page Acme (123456). In Meta Business settings, open Pages, pick the Page, then People, and give yourself Full control or at least Ads."
    );
    expect(friendlyLaunchError(pageErr)).toContain("Facebook Page 123456.");
  });

  it("keeps the other mappings", () => {
    expect(friendlyLaunchError(new Error("(#200) Requires ads_management permission"))).toMatch(/^Meta refused for permissions/);
    expect(friendlyLaunchError(new Error("Invalid parameter, error_subcode 3858558"))).toMatch(/below its minimum/);
    expect(friendlyLaunchError(new Error("Composio tool X failed: boom"))).toBe("Meta said: boom");
  });

  it("no dashes in what the founder reads", () => {
    expect(friendlyLaunchError(pageErr)).not.toMatch(/[–—]/);
  });
});

describe("page access", () => {
  const list = [
    { id: "1", name: "Acme", tasks: ["ANALYZE", "ADVERTISE"] },
    { id: "2", name: "Viewer", tasks: ["ANALYZE"] },
    { id: "3", name: "No tasks" },
  ];
  it("yes or no only when Meta lists the Page with tasks", () => {
    expect(pageAdAccess(list, "1")).toEqual({ access: "yes", name: "Acme" });
    expect(pageAdAccess(list, "2")).toEqual({ access: "no", name: "Viewer" });
    expect(pageAdAccess(list, "3")).toEqual({ access: "unknown", name: "No tasks" });
    expect(pageAdAccess(list, "9")).toEqual({ access: "unknown", name: null });
  });
});
