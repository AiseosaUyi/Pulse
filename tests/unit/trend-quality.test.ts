import { describe, it, expect } from "vitest";
import {
  canonicalTrendUrl,
  effectivePostDate,
  filterTrends,
  instagramShortcodeDate,
  isFresh,
  matchesKeywords,
  postDateFromUrl,
  readTrendKeywords,
  tiktokIdDate,
} from "@/lib/trends/quality";

const IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Build a shortcode whose media id encodes `ms`, the way Instagram does. */
function shortcodeFor(ms: number): string {
  let id = (BigInt(ms) - BigInt(1314220021721)) << BigInt(23);
  let out = "";
  while (id > BigInt(0)) {
    out = IG_ALPHABET[Number(id % BigInt(64))] + out;
    id = id / BigInt(64);
  }
  return out;
}
const tiktokIdFor = (ms: number) => (BigInt(Math.floor(ms / 1000)) << BigInt(32)).toString();

const NOW = new Date("2026-12-10T12:00:00Z");
const daysAgo = (d: number) => NOW.getTime() - d * 86_400_000;

describe("post dates from ids", () => {
  it("decodes an Instagram shortcode", () => {
    const ms = Date.UTC(2026, 11, 5, 10, 0, 0);
    const d = instagramShortcodeDate(shortcodeFor(ms))!;
    expect(Math.abs(d.getTime() - ms)).toBeLessThan(1000);
  });

  it("decodes a TikTok video id, including a 2022 one", () => {
    const ms = Date.UTC(2022, 2, 1);
    expect(tiktokIdDate(tiktokIdFor(ms))!.getTime()).toBe(ms);
    expect(postDateFromUrl(`https://www.tiktok.com/@someone/video/${tiktokIdFor(ms)}`)!.getTime()).toBe(ms);
  });

  it("returns null for urls without an id", () => {
    expect(postDateFromUrl("https://example.com/post")).toBeNull();
    expect(tiktokIdDate("abc")).toBeNull();
  });
});

describe("canonicalTrendUrl", () => {
  it("collapses the forms of one Instagram post", () => {
    const a = canonicalTrendUrl("https://www.instagram.com/p/ABC123xyz/?utm_source=ig_web");
    const b = canonicalTrendUrl("https://instagram.com/reel/ABC123xyz/");
    const c = canonicalTrendUrl("https://m.instagram.com/someuser/p/ABC123xyz");
    expect(a).toBe("https://instagram.com/p/ABC123xyz");
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it("collapses TikTok and X forms and drops query strings elsewhere", () => {
    expect(canonicalTrendUrl("https://www.tiktok.com/@a/video/7300000000000000000?lang=en")).toBe("https://tiktok.com/video/7300000000000000000");
    expect(canonicalTrendUrl("https://twitter.com/a/status/123")).toBe(canonicalTrendUrl("https://x.com/b/status/123"));
    expect(canonicalTrendUrl("https://www.Blog.com/Post/?x=1#y")).toBe("https://blog.com/post");
    expect(canonicalTrendUrl("not a url")).toBeNull();
  });
});

describe("relevance keywords", () => {
  const kw = readTrendKeywords({ trends: { mustMatchAny: ["Drinks", "bar", "detty december", 3] } });

  it("reads and lowercases settings.trends.mustMatchAny", () => {
    expect(kw).toEqual(["drinks", "bar", "detty december"]);
    expect(readTrendKeywords(null)).toEqual([]);
  });

  it("matches whole words and hashtags, not substrings", () => {
    expect(matchesKeywords("Best #drinks in Lagos", kw)).toBe(true);
    expect(matchesKeywords("New rooftop bar opens", kw)).toBe(true);
    expect(matchesKeywords("My barber is the best", kw)).toBe(false);
    expect(matchesKeywords("Jollof rice recipe reel", kw)).toBe(false);
    expect(matchesKeywords("#dettydecember is here", kw)).toBe(true);
  });

  it("lets everything through when no keywords are set", () => {
    expect(matchesKeywords("anything", [])).toBe(true);
  });
});

describe("filterTrends", () => {
  it("drops stale, duplicate and off-topic items and keeps order", () => {
    const fresh = shortcodeFor(daysAgo(2));
    const items = [
      { id: 1, url: `https://www.instagram.com/p/${fresh}/`, title: "Cocktail night", publishedAt: null },
      { id: 2, url: `https://instagram.com/reel/${fresh}`, title: "Cocktail night again", publishedAt: null },
      { id: 3, url: `https://www.tiktok.com/@x/video/${tiktokIdFor(Date.UTC(2022, 0, 1))}`, title: "Old party clip", publishedAt: null },
      { id: 4, url: "https://example.com/food", title: "Jollof recipe", publishedAt: new Date(daysAgo(1)) },
      { id: 5, url: "https://example.com/wine", title: "Wine tasting", publishedAt: null, capturedAt: new Date(daysAgo(20)) },
      { id: 6, url: "https://example.com/beer", title: "Beer festival", publishedAt: new Date(daysAgo(3)) },
    ];
    const { kept, rejected } = filterTrends(items, { now: NOW, keywords: ["cocktail", "party", "wine", "beer"] });
    expect(kept.map((k) => k.id)).toEqual([1, 6]);
    expect(rejected.map((r) => [r.item.id, r.reason])).toEqual([
      [2, "duplicate"],
      [3, "stale"],
      [4, "off_topic"],
      [5, "stale"],
    ]);
  });

  it("keeps an AI-judged trend that names none of the keywords", () => {
    const { kept } = filterTrends(
      [
        { url: "https://news.example/a", title: "is whatsapp down", publishedAt: new Date(daysAgo(1)), fitJudged: true },
        { url: "https://news.example/b", title: "is whatsapp down", publishedAt: new Date(daysAgo(1)) },
      ],
      { now: NOW, keywords: ["drinks"] }
    );
    expect(kept.map((k) => k.url)).toEqual(["https://news.example/a"]);
  });

  it("treats already-stored canonical urls as duplicates", () => {
    const { kept, rejected } = filterTrends(
      [{ url: "https://example.com/beer?ref=1", title: "Beer", publishedAt: new Date(daysAgo(1)) }],
      { now: NOW, seenCanonical: new Set(["https://example.com/beer"]) }
    );
    expect(kept).toHaveLength(0);
    expect(rejected[0].reason).toBe("duplicate");
  });

  it("uses the captured date when no post date can be found", () => {
    expect(effectivePostDate({ url: "https://example.com/x", capturedAt: new Date(daysAgo(1)) })!.getTime()).toBe(daysAgo(1));
    expect(isFresh(null, NOW)).toBe(false);
    expect(isFresh(new Date(daysAgo(13)), NOW)).toBe(true);
    expect(isFresh(new Date(daysAgo(15)), NOW)).toBe(false);
  });
});

describe("applyTrendQuality (Google Trends fit)", () => {
  it("keeps only high-fit Google Trends rows and leaves other sources alone", async () => {
    const { applyTrendQuality } = await import("@/lib/services/trends");
    const now = new Date();
    const base = { published_at: now.toISOString(), captured_at: now.toISOString(), hashtag: null, summary: null };
    const rows = [
      { ...base, id: "a", source: "google_trends", applicability: "high", title: "detty december", external_url: "https://n.example/a", canonical_url: null },
      { ...base, id: "b", source: "google_trends", applicability: "medium", title: "travel visa", external_url: "https://n.example/b", canonical_url: null },
      { ...base, id: "c", source: "manual", applicability: "medium", title: "cocktail clip", external_url: "https://n.example/c", canonical_url: null },
    ];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const kept = applyTrendQuality(rows as any, [], now);
    expect(kept.map((r) => r.id)).toEqual(["a", "c"]);
  });
});
