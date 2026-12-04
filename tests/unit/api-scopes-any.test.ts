import { describe, it, expect } from "vitest";
import { hasAnyScope } from "../../src/lib/api/scopes";

describe("hasAnyScope", () => {
  it("passes when the token holds one of the listed scopes", () => {
    expect(hasAnyScope(["sales:read"], ["content:read", "sales:read"])).toBe(true);
  });
  it("admin passes everything", () => {
    expect(hasAnyScope(["admin"], ["content:read"])).toBe(true);
  });
  it("fails when none match", () => {
    expect(hasAnyScope(["seo:read"], ["content:read", "sales:read"])).toBe(false);
    expect(hasAnyScope([], ["content:read"])).toBe(false);
  });
});
