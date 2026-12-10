// Write paths for research results from an external AI run (a scheduled
// Claude session): trends, intel cards, competitors, content briefs. Each
// function is shared by the /api/v1 route and its MCP twin (src/lib/mcp/
// tools/intel.ts). The tenant always comes from the caller's token, never
// from the payload: the schemas below have no tenant field and zod drops
// unknown keys.
//
// Server-side rules: trends must be posted within 14 days and are deduped by
// canonical URL against everything the tenant stored in the last 90 days;
// intel cards within 30 days, deduped by URL; competitors are matched by
// name and never deleted (deactivate with active: false).

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  TREND_MAX_AGE_DAYS,
  canonicalTrendUrl,
  isFresh,
  matchesKeywords,
  readTrendKeywords,
} from "@/lib/trends/quality";

export const INTEL_CARD_MAX_AGE_DAYS = 30;
const DAY_MS = 86_400_000;

const isoDate = z.string().datetime({ offset: true });
const httpUrl = z
  .string()
  .trim()
  .url()
  .max(2000)
  .refine((u) => /^https?:\/\//i.test(u), "Must be an http(s) URL");

// ─── Trends ──────────────────────────────────────────────────

export const recordTrendItemSchema = z.object({
  /** Social platform the post is on. "x" is stored as "twitter". */
  platform: z.enum(["instagram", "tiktok", "twitter", "x"]),
  /** Free-text origin label, e.g. "TikTok search" or "Google Trends". */
  source: z.string().trim().max(80).optional(),
  url: httpUrl,
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1000),
  /** When the post went up. Required; must be within the last 14 days. */
  published_at: isoDate,
  relevance_note: z.string().trim().max(500).optional(),
  hashtag: z.string().trim().max(80).optional(),
  metrics: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
});
export const recordTrendsSchema = z.object({
  items: z.array(recordTrendItemSchema).min(1).max(50),
});
export type RecordTrendItem = z.infer<typeof recordTrendItemSchema>;

export type TrendWriteRejection = {
  index: number;
  url: string;
  reason: "stale" | "future_date" | "duplicate" | "off_topic";
};

export interface RecordTrendsResult {
  inserted: Array<{ index: number; id: string; url: string }>;
  rejected: TrendWriteRejection[];
}

async function seenTrendKeys(client: SupabaseClient, tenantSlug: string, now: Date): Promise<Set<string>> {
  const since = new Date(now.getTime() - 90 * DAY_MS).toISOString();
  const { data } = await client
    .from("trend_scouts")
    .select("external_url, canonical_url")
    .eq("tenant_slug", tenantSlug)
    .gte("captured_at", since)
    .limit(5000);
  const seen = new Set<string>();
  for (const r of (data ?? []) as Array<{ external_url: string | null; canonical_url?: string | null }>) {
    const key = r.canonical_url ?? canonicalTrendUrl(r.external_url);
    if (key) seen.add(key);
  }
  return seen;
}

export async function recordTrends(
  client: SupabaseClient,
  tenantSlug: string,
  items: RecordTrendItem[],
  now: Date = new Date()
): Promise<RecordTrendsResult> {
  const [seen, tenantRow] = await Promise.all([
    seenTrendKeys(client, tenantSlug, now),
    client.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle(),
  ]);
  const keywords = readTrendKeywords((tenantRow.data?.settings as Record<string, unknown> | null) ?? null);
  const out: RecordTrendsResult = { inserted: [], rejected: [] };

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const published = new Date(it.published_at);
    if (published.getTime() > now.getTime() + DAY_MS) {
      out.rejected.push({ index: i, url: it.url, reason: "future_date" });
      continue;
    }
    if (!isFresh(published, now, TREND_MAX_AGE_DAYS)) {
      out.rejected.push({ index: i, url: it.url, reason: "stale" });
      continue;
    }
    const key = canonicalTrendUrl(it.url);
    if (key && seen.has(key)) {
      out.rejected.push({ index: i, url: it.url, reason: "duplicate" });
      continue;
    }
    if (!matchesKeywords(`${it.title} ${it.summary} ${it.hashtag ?? ""} ${it.relevance_note ?? ""}`, keywords)) {
      out.rejected.push({ index: i, url: it.url, reason: "off_topic" });
      continue;
    }

    const { data, error } = await client
      .from("trend_scouts")
      .insert({
        tenant_slug: tenantSlug,
        platform: it.platform === "x" ? "twitter" : it.platform,
        source: "manual",
        hashtag: it.hashtag ?? null,
        external_url: it.url,
        canonical_url: key,
        published_at: published.toISOString(),
        title: it.title,
        summary: it.summary,
        metrics: {
          ...(it.metrics ?? {}),
          relevance_note: it.relevance_note ?? null,
          source_label: it.source ?? null,
          recorded_via: "api",
        },
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`trend insert failed: ${error?.message ?? "no row"}`);
    if (key) seen.add(key);
    out.inserted.push({ index: i, id: data.id as string, url: it.url });
  }
  return out;
}

// ─── Competitors ─────────────────────────────────────────────

interface CompetitorRow {
  id: string;
  name: string;
  type: string | null;
  website: string | null;
  platforms: Array<Record<string, unknown>> | null;
  active?: boolean | null;
  notes?: string | null;
}

async function listCompetitorRows(client: SupabaseClient, tenantSlug: string): Promise<CompetitorRow[]> {
  const { data, error } = await client.from("competitors").select("*").eq("tenant_id", tenantSlug);
  if (error) throw new Error(`competitors read: ${error.message}`);
  return (data ?? []) as CompetitorRow[];
}

const normName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const cleanHandle = (h: string | null | undefined) => (h ?? "").trim().replace(/^@/, "").toLowerCase();

export const upsertCompetitorSchema = z.object({
  name: z.string().trim().min(1).max(120),
  website: z.string().trim().max(200).nullable().optional(),
  instagram_handle: z
    .string()
    .trim()
    .max(60)
    .regex(/^@?[A-Za-z0-9_.]*$/, "Instagram handle: letters, digits, . and _ only")
    .nullable()
    .optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  type: z.enum(["direct", "aspirational", "adjacent"]).optional(),
  /** false deactivates (nothing is ever deleted). */
  active: z.boolean().optional(),
});
export type UpsertCompetitorInput = z.infer<typeof upsertCompetitorSchema>;

/** The new platforms array after a handle change. The old handle's count
 * moves to `previous` so it is kept but never shown against the new handle. */
export function platformsWithHandle(
  platforms: Array<Record<string, unknown>>,
  handle: string
): Array<Record<string, unknown>> {
  const next = platforms.map((p) => ({ ...p }));
  const ig = next.find((p) => p.platform === "instagram");
  if (!ig) {
    next.push({ platform: "instagram", handle: `@${handle}`, followers: 0, engagementRate: "" });
    return next;
  }
  if (cleanHandle(ig.handle as string) === handle) return next;
  ig.previous = { handle: ig.handle ?? null, followers: ig.followers ?? null, lastChecked: ig.lastChecked ?? null };
  ig.handle = `@${handle}`;
  ig.followers = 0;
  delete ig.lastChecked;
  return next;
}

export async function upsertCompetitor(
  client: SupabaseClient,
  tenantSlug: string,
  input: UpsertCompetitorInput
): Promise<{ id: string; created: boolean; active: boolean }> {
  const rows = await listCompetitorRows(client, tenantSlug);
  const existing = rows.find((r) => normName(r.name) === normName(input.name));
  const handle = input.instagram_handle === undefined ? undefined : cleanHandle(input.instagram_handle);

  if (!existing) {
    const { data, error } = await client
      .from("competitors")
      .insert({
        tenant_id: tenantSlug,
        name: input.name,
        website: input.website ?? null,
        type: input.type ?? "direct",
        threat_level: "medium",
        strengths: [],
        weaknesses: [],
        platforms: handle ? [{ platform: "instagram", handle: `@${handle}`, followers: 0, engagementRate: "" }] : [],
        active: input.active ?? true,
        notes: input.notes ?? null,
      })
      .select("id")
      .single();
    if (error || !data) throw new Error(`competitor insert failed: ${error?.message ?? "no row"}`);
    return { id: data.id as string, created: true, active: input.active ?? true };
  }

  const patch: Record<string, unknown> = {};
  if (input.website !== undefined) patch.website = input.website;
  if (input.notes !== undefined) patch.notes = input.notes;
  if (input.type !== undefined) patch.type = input.type;
  if (input.active !== undefined) patch.active = input.active;
  // A blank handle never clears the stored one (no deletes).
  if (handle) patch.platforms = platformsWithHandle(existing.platforms ?? [], handle);

  if (Object.keys(patch).length > 0) {
    const { error } = await client.from("competitors").update(patch).eq("id", existing.id).eq("tenant_id", tenantSlug);
    if (error) throw new Error(`competitor update failed: ${error.message}`);
  }
  return { id: existing.id, created: false, active: (input.active ?? existing.active) !== false };
}

// ─── Intel cards ─────────────────────────────────────────────

export const recordIntelCardSchema = z
  .object({
    competitor_id: z.string().uuid().optional(),
    competitor_name: z.string().trim().min(1).max(120).optional(),
    url: httpUrl,
    published_at: isoDate,
    kind: z.enum(["promo", "price", "post", "news", "ad"]),
    summary: z.string().trim().min(1).max(1000),
    price_ngn: z.number().nonnegative().max(1_000_000_000).optional(),
    product: z.string().trim().max(200).optional(),
  })
  .refine((v) => !!v.competitor_id || !!v.competitor_name, {
    message: "Give competitor_id or competitor_name",
    path: ["competitor_id"],
  });
export type RecordIntelCardInput = z.infer<typeof recordIntelCardSchema>;

function platformForUrl(url: string): "instagram" | "tiktok" | "twitter" | "linkedin" | "blog" {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "blog";
  }
  if (/(^|\.)instagram\.com$/.test(host)) return "instagram";
  if (/(^|\.)tiktok\.com$/.test(host)) return "tiktok";
  if (/(^|\.)(x|twitter)\.com$/.test(host)) return "twitter";
  if (/(^|\.)linkedin\.com$/.test(host)) return "linkedin";
  return "blog";
}

export type RecordIntelCardResult =
  | { ok: true; id: string; duplicate: boolean }
  | { ok: false; status: 400 | 404; error: string };

export async function recordIntelCard(
  client: SupabaseClient,
  tenantSlug: string,
  input: RecordIntelCardInput,
  now: Date = new Date()
): Promise<RecordIntelCardResult> {
  const published = new Date(input.published_at);
  if (published.getTime() > now.getTime() + DAY_MS) return { ok: false, status: 400, error: "published_at is in the future" };
  if (!isFresh(published, now, INTEL_CARD_MAX_AGE_DAYS)) {
    return { ok: false, status: 400, error: `published_at is older than ${INTEL_CARD_MAX_AGE_DAYS} days` };
  }

  const rows = await listCompetitorRows(client, tenantSlug);
  const competitor = input.competitor_id
    ? rows.find((r) => r.id === input.competitor_id)
    : rows.find((r) => normName(r.name) === normName(input.competitor_name ?? ""));
  if (!competitor) {
    return { ok: false, status: 404, error: "Competitor not found for this workspace. Add it with pulse_upsert_competitor first." };
  }

  const key = canonicalTrendUrl(input.url);
  const since = new Date(now.getTime() - 365 * DAY_MS).toISOString();
  const { data: seenRows } = await client
    .from("intel_cards")
    .select("id, post_url")
    .eq("tenant_id", tenantSlug)
    .gte("detected_at", since)
    .not("post_url", "is", null)
    .limit(5000);
  const dup = (seenRows ?? []).find((r) => canonicalTrendUrl(r.post_url as string) === key);
  if (dup) return { ok: true, id: dup.id as string, duplicate: true };

  const competitorType = ["direct", "aspirational", "adjacent"].includes(competitor.type ?? "") ? competitor.type : "direct";
  const { data, error } = await client
    .from("intel_cards")
    .insert({
      tenant_id: tenantSlug,
      competitor_id: competitor.id,
      competitor_name: competitor.name,
      competitor_type: competitorType,
      platform: platformForUrl(input.url),
      content_type: input.kind === "news" ? "blog" : "post",
      summary: input.summary,
      post_url: input.url,
      metrics: {
        engagement: 0,
        engagementRate: 0,
        vsAverage: null,
        kind: input.kind,
        price_ngn: input.price_ngn ?? null,
        product: input.product ?? null,
        published_at: published.toISOString(),
      },
      ai_recommendation: {
        impact: input.kind === "price" || input.kind === "promo" ? "medium" : "low",
        urgency: "fyi",
        analysis: `Recorded by a research run (${input.kind}).`,
        action: "Read it and decide whether it needs a response.",
        contentBriefReady: false,
      },
      source: "api",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`intel card insert failed: ${error?.message ?? "no row"}`);
  return { ok: true, id: data.id as string, duplicate: false };
}

// ─── Content briefs ──────────────────────────────────────────

export const saveBriefSchema = z.object({
  title: z.string().trim().min(1).max(200),
  platform: z.enum(["instagram", "tiktok", "twitter", "linkedin", "blog"]),
  content_type: z.enum(["reel", "post", "story", "blog", "video", "thread"]),
  outline: z.array(z.string().trim().min(1).max(500)).max(20).default([]),
  draft_content: z.string().trim().max(10_000).nullable().optional(),
  seo_keywords: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  /** Optional intel card this brief answers (must belong to the workspace). */
  intel_card_id: z.string().uuid().optional(),
});
export type SaveBriefInput = z.infer<typeof saveBriefSchema>;

export async function saveBrief(
  client: SupabaseClient,
  tenantSlug: string,
  input: SaveBriefInput
): Promise<{ ok: true; briefId: string } | { ok: false; status: 404; error: string }> {
  if (input.intel_card_id) {
    const { data: card } = await client
      .from("intel_cards")
      .select("id")
      .eq("id", input.intel_card_id)
      .eq("tenant_id", tenantSlug)
      .maybeSingle();
    if (!card) return { ok: false, status: 404, error: "Intel card not found" };
  }
  const { data, error } = await client
    .from("content_briefs")
    .insert({
      tenant_id: tenantSlug,
      triggered_by: input.intel_card_id ?? null,
      triggered_by_type: input.intel_card_id ? "intel_card" : "manual",
      platform: input.platform,
      content_type: input.content_type,
      title: input.title,
      outline: input.outline,
      draft_content: input.draft_content ?? null,
      seo_keywords: input.seo_keywords,
      status: "draft",
    })
    .select("id")
    .single();
  if (error || !data) throw new Error(`brief insert failed: ${error?.message ?? "no row"}`);
  return { ok: true, briefId: data.id as string };
}
