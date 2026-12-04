/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/scrape/serper-places", () => ({ searchPlaces: vi.fn(), isSerperPlacesConfigured: () => true }));
vi.mock("@/lib/services/outbound", () => ({ upsertProspect: vi.fn() }));

import {
  buildFinderQueries,
  estimatedQueryCost,
  finderQueriesForNight,
  isLagosSunday,
  nightIndex,
  partnerCitiesFrom,
  queriesPerNight,
  toFind,
  weave,
  weeklyQueryBudget,
  FALLBACK_PARTNER_CITIES,
  CUSTOMER_AREAS,
  CUSTOMER_SEGMENTS,
  PARTNER_SEGMENTS,
} from "@/lib/outbound/finder-targets";
import { runSippyFinder, toFinderPlaceDto } from "@/lib/outbound/finder";
import { upsertProspect } from "@/lib/services/outbound";

const cities = ["Lagos", "Abuja", "Calabar", "Port Harcourt"];

describe("finder queries", () => {
  it("covers every customer segment in Lagos and Abuja, and every partner segment in every city", () => {
    const all = buildFinderQueries(cities);
    const customer = all.filter((q) => q.target === "customer");
    const partner = all.filter((q) => q.target === "partner");
    expect(customer).toHaveLength(CUSTOMER_AREAS.length * CUSTOMER_SEGMENTS.length);
    expect(new Set(customer.map((q) => q.city))).toEqual(new Set(["Lagos", "Abuja"]));
    expect(new Set(customer.map((q) => q.segment))).toEqual(new Set(["event_planner", "caterer", "corporate", "hotel", "lounge", "restaurant"]));
    expect(partner).toHaveLength(cities.length * PARTNER_SEGMENTS.length);
    expect(new Set(partner.map((q) => q.city))).toEqual(new Set(cities));
    expect(new Set(partner.map((q) => q.kind))).toEqual(new Set(["vendor", "distributor", "brand", "sponsor", "other"]));
    expect(partner.find((q) => q.segment === "event_organiser")).toMatchObject({ q: "event organiser in Lagos", kind: "other" });
    expect(customer.every((q) => q.kind === null)).toBe(true);
  });

  it("weaves the two lists so both appear early", () => {
    expect(weave<number | string>([1, 2, 3, 4], ["a", "b"])).toEqual([1, "a", 2, 3, "b", 4]);
    const first9 = buildFinderQueries(cities).slice(0, 9);
    expect(first9.some((q) => q.target === "partner")).toBe(true);
    expect(first9.some((q) => q.target === "customer")).toBe(true);
  });

  it("reads Sippy's city list and falls back when it cannot", () => {
    expect(partnerCitiesFrom({ result: [{ name: "lagos" }, { name: "port harcourt" }, { name: "lagos" }] })).toEqual(["Lagos", "Port Harcourt"]);
    expect(partnerCitiesFrom({ result: [] })).toEqual(FALLBACK_PARTNER_CITIES);
    expect(partnerCitiesFrom(null)).toEqual(FALLBACK_PARTNER_CITIES);
  });
});

describe("quota and rotation", () => {
  it("never runs more a week than the old weekly run (24)", () => {
    expect(weeklyQueryBudget(undefined)).toBe(24);
    expect(weeklyQueryBudget("abc")).toBe(24);
    expect(weeklyQueryBudget("35")).toBe(35);
    expect(queriesPerNight(24)).toBe(3);
    expect(queriesPerNight(24) * 7).toBeLessThanOrEqual(24);
    expect(queriesPerNight(3)).toBe(1);
  });

  it("moves on each night and covers the whole list before repeating", () => {
    const all = buildFinderQueries(cities);
    const start = new Date("2026-12-01T20:00:00Z");
    const seen = new Set<string>();
    const nights = Math.ceil(all.length / 3);
    for (let n = 0; n < nights; n++) {
      for (const q of finderQueriesForNight(new Date(start.getTime() + n * 86_400_000), 3, all)) seen.add(q.q);
    }
    expect(seen.size).toBe(all.length);
    const a = finderQueriesForNight(start, 3, all);
    const b = finderQueriesForNight(new Date(start.getTime() + 86_400_000), 3, all);
    expect(a[0].q).not.toBe(b[0].q);
    expect(finderQueriesForNight(start, 3, [])).toEqual([]);
  });

  it("counts nights in Lagos time", () => {
    expect(nightIndex(new Date("2026-12-01T23:30:00Z"))).toBe(nightIndex(new Date("2026-12-02T10:00:00Z")));
    expect(isLagosSunday(new Date("2026-12-06T20:00:00Z"))).toBe(true);
    expect(isLagosSunday(new Date("2026-12-05T23:30:00Z"))).toBe(true);
    expect(isLagosSunday(new Date("2026-12-07T20:00:00Z"))).toBe(false);
  });

  it("estimates the cost of a query", () => {
    expect(estimatedQueryCost({})).toEqual({ usd: 0.001, ngn: 1.6 });
    expect(estimatedQueryCost({ SERPER_COST_PER_QUERY_USD: "0.002", USD_NGN_RATE: "1500" })).toEqual({ usd: 0.002, ngn: 3 });
  });
});

describe("toFind", () => {
  const q = { q: "liquor store in Calabar", target: "partner" as const, segment: "liquor_store", kind: "vendor" as const, city: "Calabar" };
  it("keeps only places with a name and a phone", () => {
    expect(toFind({ title: "Shop", cid: "1" }, q)).toBeNull();
    expect(toFind({ title: "Shop", phoneNumber: "n/a", cid: "1" }, q)).toBeNull();
    expect(toFind({ title: "", phoneNumber: "0803 000 0000", cid: "1" }, q)).toBeNull();
    expect(toFind({ title: "Big Drinks", phoneNumber: "0803 000 0000", cid: "123", address: "Marian Rd, Calabar" }, q)).toMatchObject({
      placeKey: "123", target: "partner", segment: "liquor_store", kind: "vendor", city: "Calabar", phone: "0803 000 0000",
    });
  });
  it("prefers the city in the address and keys by name when there is no cid", () => {
    const f = toFind({ title: "Wine Hub", phoneNumber: "0803 000 0000", address: "Wuse 2, Abuja" }, q);
    expect(f?.city).toBe("Abuja");
    expect(f?.placeKey).toBe("wine-hub|wuse-2-abuja");
  });
});

describe("runSippyFinder", () => {
  const inserted: any[] = [];
  const existingKeys = new Set<string>(["old-1"]);
  const admin: any = {
    from: (table: string) => ({
      select: () => {
        const filters: Record<string, string> = {};
        const chain: any = {
          eq: (col: string, v: string) => ((filters[col] = v), chain),
          maybeSingle: async () => ({ data: existingKeys.has(filters.place_key) ? { id: "x" } : null, error: null }),
        };
        return chain;
      },
      insert: async (row: any) => {
        inserted.push({ table, ...row });
        return { error: null };
      },
      update: () => ({ eq: () => ({ in: async () => ({}), then: (r: any) => r({}) }) }),
    }),
  };
  beforeEach(() => {
    vi.clearAllMocks();
    inserted.length = 0;
  });

  it("runs tonight's slice, keeps phones only, tags each find and logs the cost", async () => {
    (upsertProspect as any).mockImplementation(async (_c: unknown, _t: string, input: { handle: string }) => ({ prospect: { id: `p-${input.handle}` } }));
    const search = vi.fn(async (query: string) => [
      { title: `A ${query}`, phoneNumber: "0803 111 1111", cid: `c-${query}` },
      { title: "No phone", cid: `n-${query}` },
      { title: "Seen before", phoneNumber: "0803 222 2222", cid: "old-1" },
    ]);
    const r = await runSippyFinder(admin, "sippy", new Date("2026-12-01T20:00:00Z"), { search, cities });
    expect(search).toHaveBeenCalledTimes(3);
    expect(r.queries).toBe(3);
    expect(r.estCostUsd).toBe(0.003);
    expect(r.calls).toHaveLength(3);
    expect(r.newFinds).toBe(3);
    expect(inserted.every((i) => i.table === "finder_places" && i.phone)).toBe(true);
    for (const i of inserted) {
      expect(["customer", "partner"]).toContain(i.target);
      expect(i.segment).toBeTruthy();
      expect(i.city).toBeTruthy();
      if (i.target === "customer") expect(i.prospect_id).toMatch(/^p-gmaps-/);
      else expect(i.prospect_id).toBeNull();
    }
    // Only customer finds become Pulse prospects.
    const customerInserts = inserted.filter((i) => i.target === "customer").length;
    expect((upsertProspect as any).mock.calls.length).toBe(r.customers);
    expect(customerInserts).toBeLessThanOrEqual(r.customers);
  });

  it("records a failed search and carries on", async () => {
    const search = vi.fn(async () => {
      throw new Error("Serper places 429: slow down");
    });
    const r = await runSippyFinder(admin, "sippy", new Date("2026-12-01T20:00:00Z"), { search, cities });
    expect(r.queries).toBe(3);
    expect(r.errors).toHaveLength(3);
    expect(r.calls[0].error).toContain("429");
  });
});

describe("toFinderPlaceDto", () => {
  it("maps a row to the API shape", () => {
    expect(
      toFinderPlaceDto({ id: "1", place_key: "k", target: "partner", segment: "brand", kind: "brand", city: "Lagos", name: "N", phone: "080", rating: "4.5", rating_count: null, prospect_id: null, first_seen_at: "2026-12-01", last_seen_at: "2026-12-02" }),
    ).toMatchObject({ placeKey: "k", target: "partner", rating: 4.5, ratingCount: null, kind: "brand" });
  });
});
