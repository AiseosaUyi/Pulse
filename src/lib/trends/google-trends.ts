// What a country is searching for today, from Google Trends' public daily
// RSS feed (https://trends.google.com/trending/rss?geo=NG). Free, no key,
// one request per country per day. Each item is a search term with a rough
// traffic figure and the news story driving it. The trends cron asks the AI
// whether each one fits the tenant's brand and keeps only the ones that do.

export interface GoogleTrend {
  /** The search term people are typing, e.g. "afcon draw". */
  term: string;
  /** Google's rough count, e.g. "2000+". Null when missing. */
  approxTraffic: string | null;
  /** Parsed lower bound of approxTraffic (2000 for "2000+"). */
  trafficFloor: number | null;
  publishedAt: string | null;
  /** The top news story behind the search, when Google gives one. */
  newsTitle: string | null;
  newsUrl: string | null;
  newsSource: string | null;
  /** 1 = most searched in the feed. */
  rank: number;
}

const FEED_URL = "https://trends.google.com/trending/rss";

/** ISO 3166-1 alpha-2, upper case, or null when the value isn't one. */
export function normalizeCountry(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const c = raw.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : null;
}

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .trim();
}

function tag(block: string, name: string): string | null {
  const re = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`);
  const m = block.match(re);
  if (!m) return null;
  const v = decodeXml(m[1]);
  return v.length ? v : null;
}

function parseTraffic(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KkMm])?/);
  if (!m) return null;
  const n = Number(m[1]);
  const mult = m[2] ? (m[2].toLowerCase() === "m" ? 1_000_000 : 1_000) : 1;
  return Number.isFinite(n) ? Math.round(n * mult) : null;
}

/** Pure parser for the feed's XML, so it can be unit tested. */
export function parseGoogleTrendsRss(xml: string): GoogleTrend[] {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
  const out: GoogleTrend[] = [];
  items.forEach((item) => {
    const term = tag(item, "title");
    if (!term) return;
    const firstNews = item.match(/<ht:news_item>([\s\S]*?)<\/ht:news_item>/)?.[1] ?? "";
    const pub = tag(item, "pubDate");
    const pubDate = pub ? new Date(pub) : null;
    const approx = tag(item, "ht:approx_traffic");
    out.push({
      term,
      approxTraffic: approx,
      trafficFloor: parseTraffic(approx),
      publishedAt: pubDate && Number.isFinite(pubDate.getTime()) ? pubDate.toISOString() : null,
      newsTitle: tag(firstNews, "ht:news_item_title"),
      newsUrl: tag(firstNews, "ht:news_item_url"),
      newsSource: tag(firstNews, "ht:news_item_source"),
      rank: out.length + 1,
    });
  });
  return out;
}

/** Today's trending searches for one country. Throws on a network or HTTP error. */
export async function fetchGoogleTrends(country: string, opts: { timeoutMs?: number } = {}): Promise<GoogleTrend[]> {
  const geo = normalizeCountry(country);
  if (!geo) throw new Error(`Not a country code: ${country}`);
  const res = await fetch(`${FEED_URL}?geo=${geo}`, {
    headers: { Accept: "application/rss+xml, text/xml" },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 12_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Google Trends ${geo} answered ${res.status}`);
  return parseGoogleTrendsRss(await res.text());
}
