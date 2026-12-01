import { describe, it, expect } from "vitest";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { jsonArg } from "@/lib/mcp/json-arg";
import { upsertKeywordRankingApi, deleteKeywordRankingApi } from "@/lib/services/seo";

describe("jsonArg", () => {
  const schema = jsonArg(z.record(z.string(), z.unknown())).optional();

  it("parses an object sent as a JSON string", () => {
    expect(schema.parse('{"tone":"warm","n":1}')).toEqual({ tone: "warm", n: 1 });
  });

  it("passes a real object through unchanged", () => {
    expect(schema.parse({ tone: "warm" })).toEqual({ tone: "warm" });
  });

  it("still rejects a string that is not JSON", () => {
    expect(schema.safeParse("not json").success).toBe(false);
  });

  it("stays optional", () => {
    expect(schema.parse(undefined)).toBeUndefined();
  });
});

/** Minimal stand-in for the Supabase query builder that records every call. */
function fakeClient(result: { data: unknown; error: unknown }) {
  const calls: { method: string; args: unknown[] }[] = [];
  const builder: Record<string, unknown> = {};
  for (const m of ["upsert", "delete", "select", "eq", "single"]) {
    builder[m] = (...args: unknown[]) => {
      calls.push({ method: m, args });
      return builder;
    };
  }
  builder.then = (resolve: (v: unknown) => void) => resolve(result);
  const client = {
    from: (table: string) => {
      calls.push({ method: "from", args: [table] });
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

const row = {
  id: "11111111-1111-4111-8111-111111111111",
  tenant_slug: "sippy",
  keyword: "drinks delivery Lagos",
  url: "/",
  position: null,
  previous_position: null,
  volume: 0,
  difficulty: "medium",
  last_checked: null,
  notes: null,
  created_at: "2026-12-01T00:00:00Z",
};

describe("upsertKeywordRankingApi", () => {
  it("writes the tenant from the caller, upserting on (tenant_slug, keyword)", async () => {
    const { client, calls } = fakeClient({ data: row, error: null });
    const result = await upsertKeywordRankingApi(client, "sippy", { keyword: "  drinks delivery Lagos ", url: "/" });
    expect(result.ok).toBe(true);
    const upsert = calls.find((c) => c.method === "upsert")!;
    expect((upsert.args[0] as Record<string, unknown>).tenant_slug).toBe("sippy");
    expect((upsert.args[0] as Record<string, unknown>).keyword).toBe("drinks delivery Lagos");
    expect(upsert.args[1]).toEqual({ onConflict: "tenant_slug,keyword" });
  });

  it("refuses an empty keyword without touching the database", async () => {
    const { client, calls } = fakeClient({ data: row, error: null });
    const result = await upsertKeywordRankingApi(client, "sippy", { keyword: "   ", url: "/" });
    expect(result.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });
});

describe("deleteKeywordRankingApi", () => {
  it("scopes the delete to the caller's tenant", async () => {
    const { client, calls } = fakeClient({ data: [{ id: row.id }], error: null });
    const result = await deleteKeywordRankingApi(client, "sippy", row.id);
    expect(result.ok).toBe(true);
    const eqs = calls.filter((c) => c.method === "eq").map((c) => c.args);
    expect(eqs).toContainEqual(["tenant_slug", "sippy"]);
    expect(eqs).toContainEqual(["id", row.id]);
  });

  it("reports not found when the id belongs to another tenant", async () => {
    const { client } = fakeClient({ data: [], error: null });
    const result = await deleteKeywordRankingApi(client, "gruve", row.id);
    expect(result).toEqual({ ok: false, notFound: true, error: "Keyword not found" });
  });
});
