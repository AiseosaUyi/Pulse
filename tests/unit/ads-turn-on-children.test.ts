import { describe, it, expect, vi, beforeEach } from "vitest";

// In-memory stand-in for the service-role client: enough of the query
// builder for the status actions (select/eq/in/maybeSingle, update, insert).
type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  const run = () => {
    const rows = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
    if (patch) for (const r of rows) Object.assign(r, patch);
    return rows;
  };
  const b = {
    select: () => b,
    update: (p: Row) => ((patch = p), b),
    insert: (row: Row) => {
      (db[table] ??= []).push(row);
      return Promise.resolve({ data: null, error: null });
    },
    // Joined filters such as "ad_campaigns.ad_account_id" are not modelled.
    eq: (col: string, val: unknown) => (col.includes(".") || filters.push((r) => r[col] === val), b),
    in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), b),
    maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
    then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
  };
  return b;
}

const calls: Array<{ id: string; status: string }> = [];
let refuse: string | null = null;

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ id: "u1" }),
  getCurrentTenant: async () => ({ slug: "t1", name: "T", role: "owner" }),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: (t: string) => query(t) }) }));
vi.mock("@/lib/composio/resolve-alias", () => ({ resolveConnectionById: async () => ({ id: "conn" }) }));
vi.mock("@/lib/composio/ads-executors", () => ({
  setMetaObjectStatus: async (_c: unknown, id: string, status: string) => {
    if (id === refuse) throw new Error("Composio tool X failed: refused");
    calls.push({ id, status });
  },
}));

const { turnOnCampaignWithChildren, getPausedChildren } = await import("@/lib/actions/ads-control");

beforeEach(() => {
  calls.length = 0;
  refuse = null;
  db.ad_change_log = [];
  db.ad_accounts = [
    { id: "acc", tenant_slug: "t1", platform: "meta", external_account_id: "act_1", connected_account_id: "conn", tiktok_connection_id: null, meta_pixel_id: null, currency: "NGN" },
  ];
  db.ad_campaigns = [{ id: "c1", tenant_slug: "t1", ad_account_id: "acc", external_id: "C", status: "paused", name: "Xmas" }];
  db.ad_sets = [
    { id: "s1", tenant_slug: "t1", ad_campaign_id: "c1", external_id: "S1", status: "paused", name: "Lagos 25-45" },
    { id: "s2", tenant_slug: "t1", ad_campaign_id: "c1", external_id: "S2", status: "archived", name: "Old" },
  ];
  db.ads = [
    { id: "a1", tenant_slug: "t1", ad_set_id: "s1", external_id: "A1", status: "paused", name: "Bundle image" },
    { id: "a2", tenant_slug: "t1", ad_set_id: "s2", external_id: "A2", status: "paused", name: "Under archived set" },
  ];
});

describe("turning a campaign on with its paused ad sets and ads", () => {
  it("lists only paused, non-archived children", async () => {
    const res = await getPausedChildren({ adAccountId: "acc", externalId: "C" });
    expect(res.success && res.children.map((c) => c.externalId)).toEqual(["S1", "A1"]);
  });

  it("turns on the ad set, then the ad, then the campaign, and logs each", async () => {
    const res = await turnOnCampaignWithChildren({ adAccountId: "acc", externalId: "C" });
    expect(res).toEqual({ success: true, turnedOn: 3 });
    expect(calls).toEqual([
      { id: "S1", status: "ACTIVE" },
      { id: "A1", status: "ACTIVE" },
      { id: "C", status: "ACTIVE" },
    ]);
    expect(db.ad_campaigns[0].status).toBe("active");
    expect(db.ad_change_log.filter((r) => r.ok === true)).toHaveLength(3);
  });

  it("leaves the campaign off when Meta refuses a child", async () => {
    refuse = "A1";
    const res = await turnOnCampaignWithChildren({ adAccountId: "acc", externalId: "C" });
    expect(res.success).toBe(false);
    expect(!res.success && res.error).toMatch(/Bundle image.*campaign was left off/);
    expect(calls.map((c) => c.id)).toEqual(["S1"]);
    expect(db.ad_campaigns[0].status).toBe("paused");
  });
});
