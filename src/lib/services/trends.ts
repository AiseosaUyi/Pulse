import { createClient } from "@/lib/supabase/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  TrendScout,
  TrendPlatform,
  TrendSource,
  TrendMetrics,
  TrendAnalysis,
  TrendApplicability,
} from "@/lib/types/trends";
import {
  TREND_MAX_AGE_DAYS,
  effectivePostDate,
  filterTrends,
  readTrendKeywords,
} from "@/lib/trends/quality";

interface Row {
  id: string;
  tenant_slug: string;
  platform: TrendPlatform;
  source: TrendSource;
  hashtag: string | null;
  external_url: string | null;
  title: string | null;
  summary: string;
  metrics: TrendMetrics | null;
  ai_analysis: TrendAnalysis | null;
  applicability: TrendApplicability | null;
  dismissed_at: string | null;
  dismissed_reason: string | null;
  captured_at: string;
  created_at: string;
  published_at?: string | null;
  canonical_url?: string | null;
}

function rowTo(row: Row): TrendScout {
  return {
    id: row.id,
    tenantSlug: row.tenant_slug,
    platform: row.platform,
    source: row.source,
    hashtag: row.hashtag,
    externalUrl: row.external_url,
    title: row.title,
    summary: row.summary,
    metrics: row.metrics ?? {},
    aiAnalysis: row.ai_analysis,
    applicability: row.applicability,
    dismissedAt: row.dismissed_at,
    dismissedReason: row.dismissed_reason,
    capturedAt: row.captured_at,
    createdAt: row.created_at,
    publishedAt:
      row.published_at ??
      effectivePostDate({ url: row.external_url, capturedAt: row.captured_at })?.toISOString() ??
      null,
  };
}

// How many recent rows to scan before the in-memory quality filter. A post
// captured more than 14 days ago is at least that old, so the SQL window is
// a safe prefilter; volume is ~10-20 rows a day per tenant.
const QUALITY_SCAN_LIMIT = 500;

async function tenantTrendKeywords(client: SupabaseClient, tenantSlug: string): Promise<string[]> {
  const { data } = await client.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle();
  return readTrendKeywords((data?.settings as Record<string, unknown> | null) ?? null);
}

/** Fresh (post at most 14 days old), one per canonical URL (newest capture
 * wins), and matching the tenant's settings.trends.mustMatchAny when set.
 * Google Trends rows skip the keyword check: the AI judged their fit. */
export function applyTrendQuality(rows: Row[], keywords: string[], now: Date = new Date()): Row[] {
  // Google Trends rows must be a high fit. Rows stored before that rule
  // (high or medium) are hidden too, so the tab matches what is stored now.
  const fit = rows.filter((r) => r.source !== "google_trends" || r.applicability === "high");
  return filterTrends(
    fit.map((r) => ({
      row: r,
      url: r.canonical_url ?? r.external_url,
      title: r.title,
      summary: r.summary,
      hashtag: r.hashtag,
      publishedAt: r.published_at ?? null,
      capturedAt: r.captured_at,
      // Daily Google searches rarely name the brand's words; the AI rated
      // each one a high fit before it was stored, so keep it.
      fitJudged: r.source === "google_trends",
    })),
    { now, keywords }
  ).kept.map((k) => k.row);
}

async function queryQualityTrends(
  client: SupabaseClient,
  tenantSlug: string,
  filter: { includeDismissed?: boolean; platform?: TrendPlatform; source?: TrendSource }
): Promise<Row[]> {
  const since = new Date(Date.now() - TREND_MAX_AGE_DAYS * 86_400_000).toISOString();
  let query = client
    .from("trend_scouts")
    .select("*")
    .eq("tenant_slug", tenantSlug)
    .gte("captured_at", since)
    .order("captured_at", { ascending: false })
    .limit(QUALITY_SCAN_LIMIT);
  if (!filter.includeDismissed) query = query.is("dismissed_at", null);
  if (filter.platform) query = query.eq("platform", filter.platform);
  if (filter.source) query = query.eq("source", filter.source);
  const [{ data, error }, keywords] = await Promise.all([query, tenantTrendKeywords(client, tenantSlug)]);
  if (error || !data) return [];
  return applyTrendQuality(data as Row[], keywords);
}

export async function listTrendScouts(
  tenantSlug: string,
  options: {
    includeDismissed?: boolean;
    platform?: TrendPlatform;
    source?: TrendSource;
    limit?: number;
  } = {}
): Promise<TrendScout[]> {
  const supabase = await createClient();
  const rows = await queryQualityTrends(supabase, tenantSlug, options);
  return rows.slice(0, options.limit ?? 50).map(rowTo);
}

/** Client-injected, offset-paginated twin of listTrendScouts() for
 * /api/v1 + MCP — listTrendScouts() itself is left untouched (its 3
 * existing callers only need a `limit`, not a real total/offset). */
export async function listTrendScoutsApi(
  client: SupabaseClient,
  tenantSlug: string,
  filter: {
    includeDismissed?: boolean;
    platform?: TrendPlatform;
    source?: TrendSource;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{ data: TrendScout[]; total: number }> {
  const limit = filter.limit ?? 25;
  const offset = filter.offset ?? 0;
  const rows = await queryQualityTrends(client, tenantSlug, filter);
  return { data: rows.slice(offset, offset + limit).map(rowTo), total: rows.length };
}

export async function getTrendScout(
  tenantSlug: string,
  id: string
): Promise<TrendScout | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("trend_scouts")
    .select("*")
    .eq("tenant_slug", tenantSlug)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return rowTo(data as Row);
}
