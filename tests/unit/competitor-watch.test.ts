/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi } from "vitest";
import {
  instagramHandleFromUrl,
  isFollowerDataStale,
  mentionCard,
  parseFollowerCount,
  pickFollowerUpdate,
  pickMentions,
  planWatchQueries,
  runCompetitorWatch,
  withFollowers,
  type WatchCompetitor,
} from "@/lib/intel/competitor-watch";
import { DEFAULT_COMPETITOR_WATCH_CONFIG } from "@/lib/tenant-config/research-config";

const r = (url: string, title: string, snippet = "") => ({ position: 1, url, domain: new URL(url).hostname.replace(/^www\./, ""), title, snippet });

const acme: WatchCompetitor = {
  id: "c1",
  name: "acme.ng",
  website: "acme.ng",
  type: "direct",
  platforms: [{ platform: "instagram", handle: "@acme.ng", followers: 100, engagementRate: "2%", lastChecked: "2026-08-01T00:00:00Z" }],
};
const beta: WatchCompetitor = { id: "c2", name: "Beta Drinks", website: null, type: "adjacent", platforms: [] };
const cfg = { ...DEFAULT_COMPETITOR_WATCH_CONFIG, enabled: true, weeklyQueryBudget: 12, newsTerms: ["Lagos"] };

describe("parsing", () => {
  it("reads follower counts from Google's Instagram snippet", () => {
    expect(parseFollowerCount("45K Followers, 812 Following, 1,203 Posts - See Instagram photos")).toBe(45000);
    expect(parseFollowerCount("1.2M followers")).toBe(1_200_000);
    expect(parseFollowerCount("12,345 Followers")).toBe(12345);
    expect(parseFollowerCount("no numbers here")).toBeNull();
  });
  it("reads profile handles and skips posts and reels", () => {
    expect(instagramHandleFromUrl("https://www.instagram.com/acme.ng/")).toBe("acme.ng");
    expect(instagramHandleFromUrl("https://www.instagram.com/p/DSXJm91As11/")).toBeNull();
    expect(instagramHandleFromUrl("https://www.instagram.com/reel/abc/")).toBeNull();
    expect(instagramHandleFromUrl("https://example.com/acme")).toBeNull();
  });
});

describe("planning", () => {
  it("puts follower searches first and stays inside the weekly budget", () => {
    const plan = planWatchQueries([acme, beta], cfg);
    // beta has no stored handle: no follower search at all.
    expect(plan.map((q) => q.kind)).toEqual(["followers", "mentions", "mentions"]);
    expect(plan[0].q).toBe('"acme.ng" instagram');
    expect(plan[1].q).toBe('"acme.ng" Lagos');
    expect(planWatchQueries([acme, beta], { ...cfg, weeklyQueryBudget: 2 })).toHaveLength(2);
    expect(planWatchQueries([acme], { ...cfg, trackFollowers: false }).map((q) => q.kind)).toEqual(["mentions"]);
  });
});

describe("picking", () => {
  it("takes followers only from the competitor's own profile", () => {
    const results = [
      r("https://www.instagram.com/someoneelse/", "Someone", "99K Followers"),
      r("https://www.instagram.com/acme.ng/", "Acme (@acme.ng)", "45K Followers, 10 Following"),
    ];
    expect(pickFollowerUpdate(results, acme)).toEqual({ handle: "acme.ng", followers: 45000 });
    expect(pickFollowerUpdate([r("https://www.instagram.com/acme.ng/", "Acme", "no count")], acme)).toBeNull();
    // No stored handle: a name match is never trusted (it once wrote "Jumia 0k").
    expect(pickFollowerUpdate([r("https://www.instagram.com/betadrinksng/", "Beta Drinks", "3,400 Followers")], beta)).toBeNull();
    // A zero count is never written.
    expect(pickFollowerUpdate([r("https://www.instagram.com/acme.ng/", "Acme", "0 Followers")], acme)).toBeNull();
  });

  it("marks follower counts stale after 30 days", () => {
    const now = new Date("2026-12-10T00:00:00Z");
    expect(isFollowerDataStale("2026-12-01T00:00:00Z", now)).toBe(false);
    expect(isFollowerDataStale("2026-11-01T00:00:00Z", now)).toBe(true);
    expect(isFollowerDataStale(undefined, now)).toBe(true);
  });

  it("updates the instagram entry and keeps the rest", () => {
    const p = withFollowers(acme, { handle: "acme.ng", followers: 45000 }, "2026-12-06T21:00:00Z");
    expect(p[0]).toMatchObject({ handle: "@acme.ng", followers: 45000, engagementRate: "2%", lastChecked: "2026-12-06T21:00:00Z" });
    const q = withFollowers(beta, { handle: "betadrinksng", followers: 3400 }, "2026-12-06T21:00:00Z");
    expect(q).toEqual([{ platform: "instagram", handle: "@betadrinksng", followers: 3400, engagementRate: "", lastChecked: "2026-12-06T21:00:00Z" }]);
  });

  it("keeps new mentions on other sites that name the competitor", () => {
    const results = [
      r("https://acme.ng/about", "About acme.ng", "acme.ng delivers"),
      r("https://www.instagram.com/acme.ng/", "acme.ng", ""),
      r("https://news.example.com/a", "acme.ng raises money", "Lagos startup acme.ng ..."),
      r("https://news.example.com/b", "Unrelated", "nothing"),
      r("https://blog.example.com/c", "Old", "acme.ng again"),
    ];
    const picked = pickMentions(results, acme, new Set(["https://blog.example.com/c"]));
    expect(picked.map((x) => x.url)).toEqual(["https://news.example.com/a"]);
    const card = mentionCard("tenant-a", acme, picked[0]);
    expect(card).toMatchObject({ tenant_id: "tenant-a", competitor_id: "c1", platform: "blog", content_type: "blog", source: "api", post_url: "https://news.example.com/a" });
    expect(JSON.stringify(card)).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("runCompetitorWatch", () => {
  it("updates followers, adds cards, counts queries and cost, and touches only its tenant", async () => {
    const updates: any[] = [];
    const inserts: any[] = [];
    const admin: any = {
      from: (table: string) => {
        if (table === "competitors") {
          return {
            select: () => ({ eq: async (_c: string, t: string) => ({ data: t === "tenant-a" ? [{ ...acme }] : [], error: null }) }),
            update: (row: any) => ({ eq: (_a: string, id: string) => ({ eq: async (_b: string, t: string) => (updates.push({ id, t, row }), { error: null }) }) }),
          };
        }
        return {
          select: () => ({ eq: () => ({ gte: () => ({ not: async () => ({ data: [], error: null }) }) }) }),
          insert: async (row: any) => (inserts.push(row), { error: null }),
        };
      },
    };
    const search = vi.fn(async (q: string) =>
      q.includes("instagram")
        ? [r("https://www.instagram.com/acme.ng/", "Acme", "46K Followers")]
        : [r("https://news.example.com/a", "acme.ng opens in Abuja", "")],
    );
    const res = await runCompetitorWatch(admin, "tenant-a", cfg, search, { now: new Date("2026-12-06T21:00:00Z") });
    expect(res).toMatchObject({ competitors: 1, queries: 2, followersUpdated: 1, cardsAdded: 1, estCostUsd: 0.002 });
    expect(search).toHaveBeenCalledWith('"acme.ng" instagram', "ng");
    expect(updates[0]).toMatchObject({ id: "c1", t: "tenant-a" });
    expect(updates[0].row.platforms[0].followers).toBe(46000);
    expect(inserts[0].tenant_id).toBe("tenant-a");
  });
});
