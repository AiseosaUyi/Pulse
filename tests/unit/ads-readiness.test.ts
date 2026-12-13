import { describe, expect, it } from "vitest";
import { isMetaPermissionDenied } from "@/lib/composio/ads-executors";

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
