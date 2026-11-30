import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/scrape/serper-places", () => ({ searchPlaces: vi.fn(), isSerperPlacesConfigured: () => true }));
vi.mock("@/lib/services/outbound", () => ({ upsertProspect: vi.fn() }));

import { scorePlace, cityOf, queriesForRun, allQueries, runPlacesDiscovery } from "@/lib/outbound/places-discovery";
import { searchPlaces } from "@/lib/scrape/serper-places";
import { upsertProspect } from "@/lib/services/outbound";

describe("scorePlace", () => {
  it("qualifies a well-reviewed lounge with a phone", () => {
    const r = scorePlace({ title: "Cubana Lounge", category: "Lounge", phoneNumber: "0803 000 0000", rating: 4.3, ratingCount: 820, website: "https://x" });
    expect(r.score).toBe(100);
    expect(r.reason).toContain("has a phone");
  });
  it("keeps a business with no phone below the qualify bar", () => {
    expect(scorePlace({ title: "Some Bar", category: "Bar", rating: 4.5, ratingCount: 300 }).score).toBeLessThan(85);
    expect(scorePlace({ title: "Hair Salon", category: "Beauty salon", phoneNumber: "0803" }).score).toBe(25);
  });
});

describe("helpers", () => {
  it("finds the city in a Google Maps address", () => {
    expect(cityOf("12 Admiralty Way, Lekki, Lagos 106104, Nigeria")).toBe("Lagos");
    expect(cityOf("Wuse 2, Abuja")).toBe("Abuja");
    expect(cityOf(undefined)).toBeNull();
  });
  it("rotates through every query week by week", () => {
    const all = allQueries();
    const a = queriesForRun(new Date("2026-12-06T17:00:00Z"), 24);
    const b = queriesForRun(new Date("2026-12-13T17:00:00Z"), 24);
    expect(a).toHaveLength(24);
    expect(a[0]).not.toBe(b[0]);
    expect(all.length).toBeGreaterThan(24);
  });
});

describe("runPlacesDiscovery", () => {
  const update = vi.fn();
  const admin: any = { from: () => ({ update: (v: unknown) => { update(v); return { eq: () => ({ in: async () => ({}) }) }; } }) };
  beforeEach(() => vi.clearAllMocks());

  it("saves each place once and qualifies only callable good fits", async () => {
    (searchPlaces as any).mockResolvedValue([
      { title: "Cubana Lounge", category: "Lounge", phoneNumber: "0803 000 0000", rating: 4.3, ratingCount: 820, cid: "1", address: "Lekki, Lagos" },
      { title: "Cubana Lounge", category: "Lounge", phoneNumber: "0803 000 0000", cid: "1" },
      { title: "Quiet Bar", category: "Bar", cid: "2" },
    ]);
    (upsertProspect as any).mockImplementation(async (_c: unknown, _t: string, input: { handle: string }) => ({ prospect: { id: input.handle } }));
    const r = await runPlacesDiscovery(admin, "sippy", new Date("2026-12-06T17:00:00Z"), 1);
    expect(r).toMatchObject({ queries: 1, found: 2, saved: 2, qualified: 1 });
    expect(upsertProspect).toHaveBeenCalledWith(admin, "sippy", expect.objectContaining({ platform: "other", handle: "gmaps-1", phone: "0803 000 0000", city: "Lagos" }));
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ status: "qualified", qualification_score: 95 }));
  });

  it("skips anything the ledger already holds", async () => {
    (searchPlaces as any).mockResolvedValue([{ title: "Known Bar", category: "Bar", phoneNumber: "0803", cid: "9" }]);
    (upsertProspect as any).mockResolvedValue({ prospect: null, skipped: true });
    const r = await runPlacesDiscovery(admin, "sippy", new Date(), 1);
    expect(r.saved).toBe(0);
  });
});
