import { describe, expect, it } from "vitest";
import { normalizeCountry, parseGoogleTrendsRss } from "@/lib/trends/google-trends";
import { readTrendConfig } from "@/lib/trends/config";

const FEED = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:ht="https://trends.google.com/trending/rss" version="2.0"><channel>
<item>
  <title>afcon draw</title>
  <ht:approx_traffic>20K+</ht:approx_traffic>
  <pubDate>Sun, 13 Dec 2026 14:00:00 -0800</pubDate>
  <ht:news_item>
    <ht:news_item_title>Super Eagles &amp; the AFCON draw</ht:news_item_title>
    <ht:news_item_url>https://example.com/afcon</ht:news_item_url>
    <ht:news_item_source>Punch</ht:news_item_source>
  </ht:news_item>
  <ht:news_item>
    <ht:news_item_title>Second story</ht:news_item_title>
    <ht:news_item_url>https://example.com/second</ht:news_item_url>
  </ht:news_item>
</item>
<item>
  <title>detty december</title>
  <ht:approx_traffic>500+</ht:approx_traffic>
  <pubDate>not a date</pubDate>
</item>
<item><title></title></item>
</channel></rss>`;

describe("parseGoogleTrendsRss", () => {
  it("reads each search with its traffic, date and first news story", () => {
    const out = parseGoogleTrendsRss(FEED);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      term: "afcon draw",
      approxTraffic: "20K+",
      trafficFloor: 20000,
      newsTitle: "Super Eagles & the AFCON draw",
      newsUrl: "https://example.com/afcon",
      newsSource: "Punch",
      rank: 1,
    });
    expect(out[0].publishedAt).toBe("2026-12-13T22:00:00.000Z");
  });

  it("copes with a search that has no story and a bad date", () => {
    const out = parseGoogleTrendsRss(FEED);
    expect(out[1]).toMatchObject({ term: "detty december", trafficFloor: 500, newsUrl: null, publishedAt: null, rank: 2 });
  });

  it("returns nothing for an empty or broken feed", () => {
    expect(parseGoogleTrendsRss("")).toEqual([]);
    expect(parseGoogleTrendsRss("<html>blocked</html>")).toEqual([]);
  });
});

describe("normalizeCountry", () => {
  it("accepts two-letter codes only", () => {
    expect(normalizeCountry(" ng ")).toBe("NG");
    expect(normalizeCountry("Nigeria")).toBeNull();
    expect(normalizeCountry(undefined)).toBeNull();
  });
});

describe("readTrendConfig", () => {
  it("is on by default and uses the ads playbook country", () => {
    expect(readTrendConfig({ ads: { playbook: { country: "gh" } } })).toEqual({ enabled: true, country: "GH", topics: [] });
  });

  it("prefers the trend country and topics, and honours the off switch", () => {
    const cfg = readTrendConfig({
      trends: { enabled: false },
      scout_config: { country: "KE", topics: ["Football", "#parties", "football"] },
      ads: { playbook: { country: "GH" } },
    });
    expect(cfg).toEqual({ enabled: false, country: "KE", topics: ["football", "parties"] });
  });

  it("falls back to old hashtags as topics, and to NG", () => {
    expect(readTrendConfig({ scout_config: { instagram_hashtags: ["lagosnightlife"] } })).toEqual({
      enabled: true,
      country: "NG",
      topics: ["lagosnightlife"],
    });
    expect(readTrendConfig(null).country).toBe("NG");
  });
});
