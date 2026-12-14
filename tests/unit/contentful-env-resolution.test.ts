import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/services/integrations", () => ({
  getIntegrationSecrets: vi.fn().mockImplementation((tenantSlug: string) => {
    if (tenantSlug === "custom-tenant") {
      return Promise.resolve({
        secretToken: "CFPAT-test",
        config: {
          space_id: "jy8xa6d4nxhk",
          environment: "master",
          // test_environment NOT provided -> should fallback to master (not hardcoded Production)
        },
      });
    }
    if (tenantSlug === "staging-tenant") {
      return Promise.resolve({
        secretToken: "CFPAT-test",
        config: {
          space_id: "space-staging",
          environment: "master",
          test_environment: "staging-env",
        },
      });
    }
    return Promise.resolve(null);
  }),
}));

const { resolveContentfulConfig, describeContentfulAuthError } = await import(
  "@/lib/integrations/contentful"
);

describe("resolveContentfulConfig environment resolution", () => {
  it("defaults test target to live environment (master) when test_environment is unset", async () => {
    const config = await resolveContentfulConfig("custom-tenant", "test");
    expect(config).not.toBeNull();
    expect(config?.spaceId).toBe("jy8xa6d4nxhk");
    expect(config?.envId).toBe("master"); // Safely uses master instead of invalid Production
  });

  it("uses explicit test_environment when configured by tenant", async () => {
    const config = await resolveContentfulConfig("staging-tenant", "test");
    expect(config).not.toBeNull();
    expect(config?.spaceId).toBe("space-staging");
    expect(config?.envId).toBe("staging-env");
  });

  it("returns null for a workspace with no Contentful connection, even when CONTENTFUL_* env vars are set", async () => {
    process.env.CONTENTFUL_SPACE_ID = "shared-space";
    process.env.CONTENTFUL_CMA_TOKEN = "CFPAT-shared";
    try {
      expect(await resolveContentfulConfig("unconnected-tenant", "live")).toBeNull();
      expect(await resolveContentfulConfig("unconnected-tenant", "test")).toBeNull();
    } finally {
      delete process.env.CONTENTFUL_SPACE_ID;
      delete process.env.CONTENTFUL_CMA_TOKEN;
    }
  });
});

describe("describeContentfulAuthError", () => {
  const blob = (status: number) =>
    new Error(JSON.stringify({ status, message: "x" }, null, 2));

  it("maps a 401 JSON-blob error to a reconnect message", () => {
    expect(describeContentfulAuthError(blob(401))).toMatch(/401.*reconnect/i);
  });

  it("maps a 403 to a permission message", () => {
    expect(describeContentfulAuthError(blob(403))).toMatch(/403/);
  });

  it("reads a numeric status property", () => {
    expect(describeContentfulAuthError({ status: 401 })).toMatch(/401/);
  });

  it("returns null for other errors", () => {
    expect(describeContentfulAuthError(blob(422))).toBeNull();
    expect(describeContentfulAuthError(new Error("network down"))).toBeNull();
  });
});
