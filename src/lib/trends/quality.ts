// Trend quality rules, shared by the scrape-trends cron, the trends read
// service (/trends page, /api/v1/trends, MCP pulse_trends) and the
// pulse_record_trends write tool:
//
// - Fresh: the post itself is at most TREND_MAX_AGE_DAYS old. The post date
//   comes from the scraper, else is decoded from the TikTok video id or the
//   Instagram shortcode, else (stored rows only) the captured date.
// - Unique: one row per canonical URL (no query string, no www/m., one
//   form per Instagram post or TikTok video).
// - Relevant: when the tenant set settings.trends.mustMatchAny, the title,
//   summary or hashtag must contain one of those words.
//
// All pure functions.

export const TREND_MAX_AGE_DAYS = 14;
const DAY_MS = 86_400_000;

const IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const IG_EPOCH_MS = BigInt(1314220021721);

/** Post time from an Instagram shortcode (the media id's top bits are ms since IG's epoch). */
export function instagramShortcodeDate(shortcode: string): Date | null {
  const code = shortcode.slice(0, 11);
  if (!/^[A-Za-z0-9_-]{6,11}$/.test(code)) return null;
  let id = BigInt(0);
  for (const ch of code) id = id * BigInt(64) + BigInt(IG_ALPHABET.indexOf(ch));
  const ms = Number((id >> BigInt(23)) + IG_EPOCH_MS);
  return plausible(new Date(ms));
}

/** Post time from a TikTok video id (top 32 bits are unix seconds). */
export function tiktokIdDate(id: string): Date | null {
  if (!/^\d{15,22}$/.test(id)) return null;
  const secs = Number(BigInt(id) >> BigInt(32));
  return plausible(new Date(secs * 1000));
}

function plausible(d: Date): Date | null {
  const t = d.getTime();
  // After 2010 and not more than a day in the future.
  if (!Number.isFinite(t) || t < Date.UTC(2010, 0, 1) || t > Date.now() + DAY_MS) return null;
  return d;
}

/** Post date decoded from a post URL, when the URL carries one. */
export function postDateFromUrl(url: string | null | undefined): Date | null {
  if (!url) return null;
  const ig = url.match(/instagram\.com\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
  if (ig) return instagramShortcodeDate(ig[1]);
  const tt = url.match(/tiktok\.com\/.*?(?:video|photo)\/(\d{15,22})/i);
  if (tt) return tiktokIdDate(tt[1]);
  return null;
}

/** Parse a date from a scraper field: ISO string, unix seconds or ms. */
export function parseLooseDate(v: unknown): Date | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const ms = v < 1e12 ? v * 1000 : v;
    return plausible(new Date(ms));
  }
  if (typeof v === "string") {
    if (/^\d+$/.test(v)) return parseLooseDate(Number(v));
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : plausible(d);
  }
  return null;
}

/** One stable key per post. Falls back to a normalised URL. */
export function canonicalTrendUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|vm|vt)\./, "");
  const path = u.pathname.replace(/\/+$/, "");
  if (host === "instagram.com") {
    const m = path.match(/\/(?:[A-Za-z0-9_.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    if (m) return `https://instagram.com/p/${m[1]}`;
  }
  if (host === "tiktok.com") {
    const m = path.match(/\/(?:video|photo)\/(\d{15,22})/i);
    if (m) return `https://tiktok.com/video/${m[1]}`;
  }
  if (host === "twitter.com" || host === "x.com") {
    const m = path.match(/\/status\/(\d+)/);
    if (m) return `https://x.com/i/status/${m[1]}`;
  }
  return `https://${host}${path.toLowerCase()}`;
}

export function isFresh(publishedAt: Date | string | null | undefined, now: Date = new Date(), maxAgeDays = TREND_MAX_AGE_DAYS): boolean {
  if (!publishedAt) return false;
  const t = typeof publishedAt === "string" ? new Date(publishedAt).getTime() : publishedAt.getTime();
  if (!Number.isFinite(t)) return false;
  return t >= now.getTime() - maxAgeDays * DAY_MS && t <= now.getTime() + DAY_MS;
}

/** The tenant's relevance keywords (settings.trends.mustMatchAny), lowercased, or []. */
export function readTrendKeywords(settings: Record<string, unknown> | null | undefined): string[] {
  const trends = (settings?.trends ?? null) as { mustMatchAny?: unknown } | null;
  const raw = Array.isArray(trends?.mustMatchAny) ? trends!.mustMatchAny : [];
  return (raw as unknown[])
    .filter((w): w is string => typeof w === "string")
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);
}

/** True when there are no keywords, or the text contains one as a whole word or phrase. */
export function matchesKeywords(text: string, keywords: string[]): boolean {
  if (keywords.length === 0) return true;
  const hay = ` ${text.toLowerCase().replace(/[#@]/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const squashed = hay.replace(/\s+/g, "");
  return keywords.some((k) => {
    const needle = k.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    if (!needle) return false;
    // Whole word or phrase, plus a joined form so #dettydecember matches "detty december".
    return hay.includes(` ${needle} `) || (needle.includes(" ") && squashed.includes(needle.replace(/\s+/g, "")));
  });
}

export interface TrendLike {
  url: string | null | undefined;
  title?: string | null;
  summary?: string | null;
  hashtag?: string | null;
  publishedAt?: Date | string | null;
  capturedAt?: Date | string | null;
  /** Skip the keyword check: the AI already judged this one a fit (daily Google Trends). */
  fitJudged?: boolean;
}

/** Best post date: explicit, else decoded from the URL, else captured date. */
export function effectivePostDate(t: TrendLike): Date | null {
  const explicit = t.publishedAt ? new Date(t.publishedAt) : null;
  if (explicit && Number.isFinite(explicit.getTime())) return explicit;
  const decoded = postDateFromUrl(t.url);
  if (decoded) return decoded;
  const cap = t.capturedAt ? new Date(t.capturedAt) : null;
  return cap && Number.isFinite(cap.getTime()) ? cap : null;
}

export type TrendRejectReason = "stale" | "duplicate" | "off_topic";

/** Keep fresh, unique, relevant trends; report why the rest were dropped. Order is kept. */
export function filterTrends<T extends TrendLike>(
  items: T[],
  opts: { now?: Date; keywords?: string[]; seenCanonical?: Set<string> } = {}
): { kept: T[]; rejected: Array<{ item: T; reason: TrendRejectReason }> } {
  const now = opts.now ?? new Date();
  const keywords = opts.keywords ?? [];
  const seen = new Set(opts.seenCanonical ?? []);
  const kept: T[] = [];
  const rejected: Array<{ item: T; reason: TrendRejectReason }> = [];
  for (const item of items) {
    if (!isFresh(effectivePostDate(item), now)) {
      rejected.push({ item, reason: "stale" });
      continue;
    }
    const key = canonicalTrendUrl(item.url);
    if (key && seen.has(key)) {
      rejected.push({ item, reason: "duplicate" });
      continue;
    }
    if (!item.fitJudged && !matchesKeywords(`${item.title ?? ""} ${item.summary ?? ""} ${item.hashtag ?? ""}`, keywords)) {
      rejected.push({ item, reason: "off_topic" });
      continue;
    }
    if (key) seen.add(key);
    kept.push(item);
  }
  return { kept, rejected };
}
