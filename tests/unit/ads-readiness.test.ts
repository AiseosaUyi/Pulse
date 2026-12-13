import { describe, expect, it } from "vitest";
import { isMetaPermissionDenied, isPrepaidEmpty } from "@/lib/composio/ads-executors";

describe("isMetaPermissionDenied", () => {
  it("matches Meta's (#10) error as Composio surfaces it", () => {
    const err = new Error(
      'Composio tool METAADS_GET_OBJECT failed: {"error":{"message":"(#10) Permission Denied.","type":"OAuthException","code":10}}'
    );
    expect(isMetaPermissionDenied(err)).toBe(true);
  });
  it("matches (#200) permission errors", () => {
    expect(isMetaPermissionDenied(new Error("(#200) Requires ads_management permission"))).toBe(true);
  });
  it("ignores other failures", () => {
    expect(isMetaPermissionDenied(new Error("Composio tool METAADS_GET_OBJECT failed: timeout"))).toBe(false);
    expect(isMetaPermissionDenied(new Error("(#100) Invalid parameter"))).toBe(false);
  });
});

describe("isPrepaidEmpty", () => {
  it("flags a zero prepaid balance as Meta returns it", () => {
    expect(isPrepaidEmpty({ id: "6325656250882061", type: 20, display_string: "Available balance (NGN0.00)" })).toBe(true);
  });
  it("passes a funded prepaid balance", () => {
    expect(isPrepaidEmpty({ type: 20, display_string: "Available balance (NGN1,500.00)" })).toBe(false);
  });
  it("ignores cards and missing details", () => {
    expect(isPrepaidEmpty({ type: 1, display_string: "Visa *1234" })).toBe(false);
    expect(isPrepaidEmpty(null)).toBe(false);
  });
});
