/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

// The MCP gate builds an admin client per call; hand it the fake below.
let currentClient: any = null;
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => currentClient }));

import {
  platformsWithHandle,
  recordIntelCard,
  recordIntelCardSchema,
  recordTrends,
  recordTrendsSchema,
  upsertCompetitor,
  upsertCompetitorSchema,
} from "@/lib/services/intel-writes";
import { registerIntelTools } from "@/lib/mcp/tools/intel";

const NOW = new Date("2026-12-10T12:00:00Z");
const daysAgoIso = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

type Op = { table: string; op: string; payload?: any; filters: Array<[string, unknown]> };

/** Minimal Supabase stand-in: serves `tables` for selects, records writes. */
function fakeClient(tables: Record<string, any[]>) {
  const ops: Op[] = [];
  const client = {
    from(table: string) {
      const rec: Op = { table, op: "select", filters: [] };
      const b: any = {};
      const self = () => b;
      b.select = () => b;
      b.eq = (c: string, v: unknown) => (rec.filters.push([c, v]), b);
      for (const m of ["gte", "not", "limit", "order", "in"]) b[m] = self;
      b.insert = (p: any) => ((rec.op = "insert"), (rec.payload = p), b);
      b.update = (p: any) => ((rec.op = "update"), (rec.payload = p), b);
      const rows = () => {
        const all = tables[table] ?? [];
        return all.filter((r) => rec.filters.every(([c, v]) => !(c in r) || r[c] === v));
      };
      const resolve = () => {
        ops.push(rec);
        if (rec.op === "insert") return { data: { id: `new-${ops.length}` }, error: null };
        if (rec.op === "update") return { data: null, error: null };
        return { data: rows(), error: null };
      };
      b.single = async () => resolve();
      b.maybeSingle = async () => {
        const r = resolve();
        return { data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data, error: null };
      };
      b.then = (ok: (v: unknown) => void) => ok(resolve());
      return b;
    },
  };
  return { client: client as any, ops };
}

const inserts = (ops: Op[], table: string) => ops.filter((o) => o.table === table && o.op === "insert").map((o) => o.payload);

const trend = (over: Record<string, unknown> = {}) => ({
  platform: "instagram" as const,
  url: "https://www.instagram.com/p/AAA111/",
  title: "Cocktail night in Lekki",
  summary: "Big cocktail party reel",
  published_at: daysAgoIso(2),
  ...over,
});

describe("recordTrends", () => {
  it("rejects stale and future dates, keeps fresh ones", async () => {
    const { client, ops } = fakeClient({ tenants: [{ slug: "sippy", settings: {} }] });
    const res = await recordTrends(
      client,
      "sippy",
      [trend(), trend({ url: "https://example.com/old", published_at: daysAgoIso(15) }), trend({ url: "https://example.com/future", published_at: daysAgoIso(-3) })],
      NOW
    );
    expect(res.inserted.map((i) => i.index)).toEqual([0]);
    expect(res.rejected).toEqual([
      { index: 1, url: "https://example.com/old", reason: "stale" },
      { index: 2, url: "https://example.com/future", reason: "future_date" },
    ]);
    const rows = inserts(ops, "trend_scouts");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tenant_slug: "sippy",
      source: "manual",
      canonical_url: "https://instagram.com/p/AAA111",
      published_at: daysAgoIso(2),
    });
  });

  it("dedupes by canonical url against stored rows and within the batch", async () => {
    const { client } = fakeClient({
      tenants: [{ slug: "sippy", settings: {} }],
      trend_scouts: [{ tenant_slug: "sippy", external_url: "https://instagram.com/reel/STORED1", canonical_url: null }],
    });
    const res = await recordTrends(
      client,
      "sippy",
      [
        trend({ url: "https://www.instagram.com/p/STORED1/?utm=x" }),
        trend({ url: "https://www.tiktok.com/@a/video/7400000000000000000" }),
        trend({ url: "https://tiktok.com/@b/video/7400000000000000000?lang=en" }),
      ],
      NOW
    );
    expect(res.inserted.map((i) => i.index)).toEqual([1]);
    expect(res.rejected.map((r) => [r.index, r.reason])).toEqual([
      [0, "duplicate"],
      [2, "duplicate"],
    ]);
  });

  it("applies the tenant's relevance keywords and stores x as twitter", async () => {
    const { client, ops } = fakeClient({ tenants: [{ slug: "sippy", settings: { trends: { mustMatchAny: ["cocktail"] } } }] });
    const res = await recordTrends(
      client,
      "sippy",
      [trend({ platform: "x", url: "https://x.com/a/status/1" }), trend({ url: "https://example.com/food", title: "Jollof", summary: "Rice recipe" })],
      NOW
    );
    expect(res.rejected).toEqual([{ index: 1, url: "https://example.com/food", reason: "off_topic" }]);
    expect(inserts(ops, "trend_scouts")[0].platform).toBe("twitter");
  });

  it("requires published_at and a real url in the body", () => {
    expect(recordTrendsSchema.safeParse({ items: [{ ...trend(), published_at: undefined }] }).success).toBe(false);
    expect(recordTrendsSchema.safeParse({ items: [{ ...trend(), url: "javascript:alert(1)" }] }).success).toBe(false);
    expect(recordTrendsSchema.safeParse({ items: [] }).success).toBe(false);
  });

  it("drops any tenant field sent in the body", () => {
    const parsed = recordTrendsSchema.parse({ tenant_slug: "gruve", items: [{ ...trend(), tenant_slug: "gruve" }] });
    expect(parsed).not.toHaveProperty("tenant_slug");
    expect(parsed.items[0]).not.toHaveProperty("tenant_slug");
  });
});

describe("recordIntelCard", () => {
  const competitors = [{ id: "11111111-1111-4111-8111-111111111111", tenant_id: "sippy", name: "Drinks.ng", type: "direct", platforms: [] }];
  const card = (over: Record<string, unknown> = {}) =>
    recordIntelCardSchema.parse({
      competitor_name: "drinks.ng",
      url: "https://drinks.ng/promo",
      published_at: daysAgoIso(3),
      kind: "promo",
      summary: "20% off Hennessy",
      ...over,
    });

  it("inserts a card for a tracked competitor", async () => {
    const { client, ops } = fakeClient({ competitors, intel_cards: [] });
    const res = await recordIntelCard(client, "sippy", card({ price_ngn: 45000 }), NOW);
    expect(res).toMatchObject({ ok: true, duplicate: false });
    expect(inserts(ops, "intel_cards")[0]).toMatchObject({
      tenant_id: "sippy",
      competitor_id: competitors[0].id,
      competitor_name: "Drinks.ng",
      platform: "blog",
      source: "api",
      metrics: { kind: "promo", price_ngn: 45000 },
    });
  });

  it("rejects stale dates and unknown competitors", async () => {
    const { client, ops } = fakeClient({ competitors, intel_cards: [] });
    expect(await recordIntelCard(client, "sippy", card({ published_at: daysAgoIso(40) }), NOW)).toMatchObject({ ok: false, status: 400 });
    expect(await recordIntelCard(client, "sippy", card({ competitor_name: "Nobody" }), NOW)).toMatchObject({ ok: false, status: 404 });
    expect(inserts(ops, "intel_cards")).toHaveLength(0);
  });

  it("returns the existing card for a url already recorded", async () => {
    const { client, ops } = fakeClient({ competitors, intel_cards: [{ id: "card-1", tenant_id: "sippy", post_url: "https://www.drinks.ng/promo/" }] });
    expect(await recordIntelCard(client, "sippy", card(), NOW)).toEqual({ ok: true, id: "card-1", duplicate: true });
    expect(inserts(ops, "intel_cards")).toHaveLength(0);
  });

  it("needs a competitor id or name", () => {
    expect(recordIntelCardSchema.safeParse({ url: "https://a.com", published_at: daysAgoIso(1), kind: "post", summary: "x" }).success).toBe(false);
  });
});

describe("upsertCompetitor", () => {
  it("creates a new competitor with its handle", async () => {
    const { client, ops } = fakeClient({ competitors: [] });
    const res = await upsertCompetitor(client, "sippy", upsertCompetitorSchema.parse({ name: "Drinks.ng", instagram_handle: "@DrinksNG" }));
    expect(res).toMatchObject({ created: true, active: true });
    expect(inserts(ops, "competitors")[0]).toMatchObject({
      tenant_id: "sippy",
      platforms: [{ platform: "instagram", handle: "@drinksng", followers: 0 }],
      active: true,
    });
  });

  it("deactivates instead of deleting, matched by name", async () => {
    const { client, ops } = fakeClient({ competitors: [{ id: "c1", tenant_id: "sippy", name: "Drinks.ng", platforms: [] }] });
    const res = await upsertCompetitor(client, "sippy", { name: "  drinks.NG ", active: false });
    expect(res).toEqual({ id: "c1", created: false, active: false });
    const writes = ops.filter((o) => o.op !== "select");
    expect(writes.map((o) => o.op)).toEqual(["update"]);
    expect(writes[0].payload).toEqual({ active: false });
  });

  it("keeps the old follower count under previous when the handle changes", () => {
    const next = platformsWithHandle(
      [{ platform: "instagram", handle: "@jumia", followers: 0, lastChecked: "2026-11-01T00:00:00Z" }],
      "jumianigeria"
    );
    expect(next[0]).toMatchObject({ handle: "@jumianigeria", followers: 0, previous: { handle: "@jumia", followers: 0 } });
    expect(next[0]).not.toHaveProperty("lastChecked");
  });
});

describe("MCP write tools", () => {
  const handlers = new Map<string, (args: any, extra: any) => Promise<any>>();
  registerIntelTools({ registerTool: (name: string, _def: unknown, fn: any) => handlers.set(name, fn) } as any);
  const extra = (scopes: string[]) => ({ authInfo: { token: "t", clientId: "c", scopes, extra: { tenantSlug: "sippy", tokenId: `tok-${scopes.join()}`, createdBy: null } } });

  beforeEach(() => {
    currentClient = null;
  });

  it("registers the new tools", () => {
    for (const t of ["pulse_record_trends", "pulse_record_intel_card", "pulse_upsert_competitor", "pulse_save_brief"]) expect(handlers.has(t)).toBe(true);
  });

  it("writes under the token's tenant, never one from the arguments", async () => {
    const fake = fakeClient({ tenants: [{ slug: "sippy", settings: {} }] });
    currentClient = fake.client;
    const res = await handlers.get("pulse_record_trends")!({ tenant_slug: "gruve", items: [{ ...trend(), published_at: new Date(Date.now() - 86_400_000).toISOString(), tenant_slug: "gruve" }] }, extra(["intel:write"]));
    expect(res.isError).toBeUndefined();
    const rows = inserts(fake.ops, "trend_scouts");
    expect(rows).toHaveLength(1);
    expect(rows[0].tenant_slug).toBe("sippy");
    expect(fake.ops.filter((o) => o.filters.some(([, v]) => v === "gruve"))).toHaveLength(0);
  });

  it("refuses without intel:write", async () => {
    currentClient = fakeClient({}).client;
    const res = await handlers.get("pulse_record_trends")!({ items: [trend()] }, extra(["intel:read"]));
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("intel:write");
  });
});
