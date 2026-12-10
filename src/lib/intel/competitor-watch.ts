// Weekly competitor watch, for any tenant with settings.competitorWatch on.
// Uses only Serper web search (SERPER_API_KEY, already used by the rank
// check and outbound discovery), no site: operator (the free tier rejects
// it), inside the tenant's own weekly query budget:
//
// 1. Followers: one search per competitor that has a stored Instagram
//    handle, "<handle> instagram". Google's snippet for an Instagram profile
//    reads "45K Followers, ...", so the follower count and the date checked
//    become real and current. A count is written only from the profile
//    whose handle equals the stored handle, and only when it is above zero
//    (a name match once wrote "Jumia 0k" from someone else's profile).
//    Competitors without a handle get no follower search at all. Nothing is
//    written when no profile snippet shows a count; readers treat a count
//    older than 30 days as stale (FOLLOWERS_STALE_DAYS).
// 2. Mentions: one search per competitor, "<name> <newsTerms>". Results on
//    other sites that name the competitor and are new to the tenant become
//    Intel Feed cards (source 'api', platform 'blog'). No AI call.
//
// Pure planning and parsing up top (unit tested); the runner at the bottom.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SerpResult } from "@/lib/scrape/google-serp";
import type { CompetitorWatchConfig } from "@/lib/tenant-config/research-config";

export interface WatchCompetitor {
  id: string;
  name: string;
  website: string | null;
  type: string;
  platforms: { platform: string; handle?: string; followers?: number; engagementRate?: string; lastChecked?: string }[];
}

export interface WatchQuery {
  competitorId: string;
  kind: "followers" | "mentions";
  q: string;
}

/** "45K Followers", "1.2M followers", "12,345 Followers" -> number; null when none. */
export function parseFollowerCount(text: string): number | null {
  const m = text.match(/([\d][\d,.]*)\s*([KkMm])?\+?\s+followers/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(n)) return null;
  const mult = m[2] ? (m[2].toLowerCase() === "m" ? 1_000_000 : 1_000) : 1;
  return Math.round(n * mult);
}

const IG_RESERVED = new Set(["p", "reel", "reels", "explore", "stories", "tv", "accounts", "about", "developer", "legal"]);

/** The profile handle in an Instagram URL, or null for posts, reels and other pages. */
export function instagramHandleFromUrl(url: string): string | null {
  const m = url.match(/^https?:\/\/(?:www\.|m\.)?instagram\.com\/([A-Za-z0-9_.]+)\/?(?:\?.*)?$/);
  if (!m || IG_RESERVED.has(m[1].toLowerCase())) return null;
  return m[1].toLowerCase();
}

const cleanHandle = (h: string | undefined) => (h ?? "").trim().replace(/^@/, "").toLowerCase();

export function instagramHandleOf(c: WatchCompetitor): string | null {
  const h = cleanHandle(c.platforms.find((p) => p.platform === "instagram")?.handle);
  return h || null;
}

/** Bare host of a website ("drinks.ng"), or null. */
export function siteHost(website: string | null | undefined): string | null {
  const raw = (website ?? "").trim();
  if (!raw) return null;
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

/** This week's searches, at most `budget`: each competitor's follower search, then its mention search, round-robin. */
export function planWatchQueries(competitors: WatchCompetitor[], cfg: Pick<CompetitorWatchConfig, "weeklyQueryBudget" | "newsTerms" | "trackFollowers" | "trackMentions">): WatchQuery[] {
  const out: WatchQuery[] = [];
  const terms = cfg.newsTerms.join(" ").trim();
  for (const c of competitors) {
    if (cfg.trackFollowers) {
      const h = instagramHandleOf(c);
      // No stored handle: nothing to verify a profile against, so no search.
      if (h) out.push({ competitorId: c.id, kind: "followers", q: `"${h}" instagram` });
    }
  }
  const mentions: WatchQuery[] = cfg.trackMentions
    ? competitors.map((c) => ({ competitorId: c.id, kind: "mentions" as const, q: `"${c.name}"${terms ? ` ${terms}` : ""}` }))
    : [];
  // Followers first for everyone (they keep the market note current), then mentions.
  return [...out, ...mentions].slice(0, Math.max(0, cfg.weeklyQueryBudget));
}

/** Days after which a follower count is stale and readers should hide it. */
export const FOLLOWERS_STALE_DAYS = 30;

/** True when a platform entry's count was never checked or was checked more than 30 days ago. */
export function isFollowerDataStale(lastChecked: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastChecked) return true;
  const t = new Date(lastChecked).getTime();
  if (!Number.isFinite(t)) return true;
  return now.getTime() - t > FOLLOWERS_STALE_DAYS * 86_400_000;
}

/** Followers from the competitor's own profile (handle equals the stored
 * handle), or null. No stored handle means no update, ever. */
export function pickFollowerUpdate(results: SerpResult[], c: WatchCompetitor): { handle: string; followers: number } | null {
  const known = instagramHandleOf(c);
  if (!known) return null;
  for (const r of results) {
    const handle = instagramHandleFromUrl(r.url);
    if (!handle || handle !== known) continue;
    const followers = parseFollowerCount(`${r.snippet} ${r.title}`);
    if (followers !== null && followers > 0) return { handle, followers };
  }
  return null;
}

/** Mentions worth a card: on another site, naming the competitor, not seen before. At most `max`. */
export function pickMentions(results: SerpResult[], c: WatchCompetitor, seenUrls: Set<string>, max = 3): SerpResult[] {
  const own = siteHost(c.website);
  const name = c.name.toLowerCase();
  const bare = name.replace(/\.[a-z]{2,3}$/, "");
  const out: SerpResult[] = [];
  for (const r of results) {
    if (out.length >= max) break;
    const host = siteHost(r.url);
    if (!host || (own && (host === own || host.endsWith(`.${own}`)))) continue;
    if (/(^|\.)instagram\.com$|(^|\.)facebook\.com$|(^|\.)x\.com$|(^|\.)twitter\.com$|(^|\.)tiktok\.com$/.test(host)) continue;
    const text = `${r.title} ${r.snippet}`.toLowerCase();
    if (!text.includes(name) && !(bare.length >= 4 && text.includes(bare))) continue;
    if (seenUrls.has(r.url)) continue;
    out.push(r);
  }
  return out;
}

/** The intel_cards row for one mention. */
export function mentionCard(tenantSlug: string, c: WatchCompetitor, r: SerpResult) {
  const competitorType = ["direct", "aspirational", "adjacent"].includes(c.type) ? c.type : "direct";
  return {
    tenant_id: tenantSlug,
    competitor_id: c.id,
    competitor_name: c.name,
    competitor_type: competitorType,
    platform: "blog",
    content_type: "blog",
    summary: `${r.title}${r.snippet ? `. ${r.snippet}` : ""}`.slice(0, 1000),
    post_url: r.url,
    metrics: { engagement: 0, engagementRate: 0, vsAverage: null },
    ai_recommendation: {
      impact: "low",
      urgency: "fyi",
      analysis: `Found in this week's web search for ${c.name}.`,
      action: "Read it and decide whether it needs a response.",
      contentBriefReady: false,
    },
    source: "api",
  };
}

/** The competitor's platforms with the instagram entry's followers and date updated. */
export function withFollowers(c: WatchCompetitor, update: { handle: string; followers: number }, nowIso: string): WatchCompetitor["platforms"] {
  const platforms = c.platforms.map((p) => ({ ...p }));
  const ig = platforms.find((p) => p.platform === "instagram");
  if (ig) {
    ig.followers = update.followers;
    ig.lastChecked = nowIso;
    if (!cleanHandle(ig.handle)) ig.handle = `@${update.handle}`;
  } else {
    platforms.push({ platform: "instagram", handle: `@${update.handle}`, followers: update.followers, engagementRate: "", lastChecked: nowIso });
  }
  return platforms;
}

export interface WatchRunResult {
  competitors: number;
  queries: number;
  followersUpdated: number;
  cardsAdded: number;
  estCostUsd: number;
  errors: string[];
}

/** One week's watch for one tenant. `search` is Serper web search. */
export async function runCompetitorWatch(
  admin: SupabaseClient,
  tenantSlug: string,
  cfg: CompetitorWatchConfig,
  search: (q: string, region: string) => Promise<SerpResult[]>,
  opts: { now?: Date; costPerQueryUsd?: number } = {},
): Promise<WatchRunResult> {
  const now = opts.now ?? new Date();
  const cost = opts.costPerQueryUsd ?? 0.001;
  const out: WatchRunResult = { competitors: 0, queries: 0, followersUpdated: 0, cardsAdded: 0, estCostUsd: 0, errors: [] };

  // select * so this works before and after migration 123 adds `active`.
  const { data: rows, error } = await admin.from("competitors").select("*").eq("tenant_id", tenantSlug);
  if (error) throw new Error(`competitors read: ${error.message}`);
  const competitors: WatchCompetitor[] = (rows ?? []).filter((r) => r.active !== false).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    website: (r.website as string | null) ?? null,
    type: String(r.type ?? "direct"),
    platforms: Array.isArray(r.platforms) ? (r.platforms as WatchCompetitor["platforms"]) : [],
  }));
  out.competitors = competitors.length;
  if (!competitors.length) return out;

  const since = new Date(now.getTime() - 365 * 86_400_000).toISOString();
  const { data: seenRows } = await admin.from("intel_cards").select("post_url").eq("tenant_id", tenantSlug).gte("detected_at", since).not("post_url", "is", null);
  const seen = new Set((seenRows ?? []).map((r) => String(r.post_url)));

  const byId = new Map(competitors.map((c) => [c.id, c]));
  for (const q of planWatchQueries(competitors, cfg)) {
    const c = byId.get(q.competitorId)!;
    out.queries++;
    out.estCostUsd += cost;
    let results: SerpResult[] = [];
    try {
      results = await search(q.q, cfg.region);
    } catch (err) {
      const msg = (err as Error).message.slice(0, 200);
      // An empty result is not an error worth reporting.
      if (!/empty|no results/i.test(msg)) out.errors.push(`${q.q}: ${msg}`);
      continue;
    }
    try {
      if (q.kind === "followers") {
        const update = pickFollowerUpdate(results, c);
        if (!update) continue;
        const platforms = withFollowers(c, update, now.toISOString());
        const { error: upErr } = await admin.from("competitors").update({ platforms }).eq("id", c.id).eq("tenant_id", tenantSlug);
        if (upErr) throw new Error(upErr.message);
        c.platforms = platforms;
        out.followersUpdated++;
      } else {
        for (const r of pickMentions(results, c, seen)) {
          const { error: insErr } = await admin.from("intel_cards").insert(mentionCard(tenantSlug, c, r));
          if (insErr) throw new Error(insErr.message);
          seen.add(r.url);
          out.cardsAdded++;
        }
      }
    } catch (err) {
      out.errors.push(`${c.name}: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  out.estCostUsd = Math.round(out.estCostUsd * 10_000) / 10_000;
  return out;
}
