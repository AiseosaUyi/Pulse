import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { getBrandVoice } from "@/lib/ai/brand-voice";
import { analyzeTrend } from "@/lib/ai/analyze-trend";
import {
  scrapeTikTokTopPosts,
  type ScrapedTrend,
} from "@/lib/scrape/tiktok-creative-center";
import { scrapeInstagramTopPosts } from "@/lib/scrape/instagram-hashtag";
import type { BrandVoice } from "@/lib/ai/brand-voice";
import type { TrendApplicability } from "@/lib/types/trends";
import {
  canonicalTrendUrl,
  effectivePostDate,
  filterTrends,
  readTrendKeywords,
} from "@/lib/trends/quality";
import { isProviderBlockedToday, noteProviderError } from "@/lib/providers/provider-blocks";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface ScoutConfig {
  instagram_hashtags?: string[];
  tiktok_hashtags?: string[];
}

interface TenantRow {
  slug: string;
  name: string;
  settings: ({ scout_config?: ScoutConfig } & Record<string, unknown>) | null;
}

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const result = await withCronRun("scrape-trends", async () => {
  const admin = createAdminClient();

  // Apify answered with a billing/quota/blocked error earlier today: skip
  // without calling it again (Needs You already shows the block).
  const blocked = await isProviderBlockedToday(admin, "apify");
  if (blocked) {
    return { status: "skipped" as const, rowsProcessed: 0, metadata: { note: "Apify blocked today", reason: blocked } };
  }

  const summary = {
    tenantsProcessed: 0,
    scraped: 0,
    inserted: 0,
    skipped: 0,
    droppedStale: 0,
    droppedDuplicate: 0,
    droppedOffTopic: 0,
    apifyBlocked: null as string | null,
    failed: 0,
    errors: [] as { tenant: string; scope: string; message: string }[],
    debug: {
      hasApifyToken: !!process.env.APIFY_API_TOKEN,
      tiktokActorId: process.env.APIFY_TIKTOK_ACTOR_ID ?? null,
      instagramActorId: process.env.APIFY_INSTAGRAM_ACTOR_ID ?? null,
      commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? "unknown",
      scrapeJobsQueued: 0,
    },
  };

  const { data: tenants, error: tenantsErr } = await admin
    .from("tenants")
    .select("slug, name, settings");
  if (tenantsErr || !tenants) {
    throw new Error(tenantsErr?.message ?? "Failed to list tenants");
  }

  // Phase 1: scrape all platforms all tenants in parallel.
  interface ScrapeJob {
    tenant: TenantRow;
    platform: "tiktok" | "instagram";
    trends: ScrapedTrend[];
    error?: string;
  }

  const scrapeJobs: Promise<ScrapeJob>[] = [];
  for (const tenant of tenants as TenantRow[]) {
    summary.tenantsProcessed += 1;
    const cfg = tenant.settings?.scout_config ?? {};
    if (cfg.tiktok_hashtags && cfg.tiktok_hashtags.length > 0) {
      scrapeJobs.push(
        scrapeTikTokTopPosts(cfg.tiktok_hashtags, { limitPerHashtag: 5 })
          .then((trends) => ({ tenant, platform: "tiktok" as const, trends }))
          .catch((err) => ({
            tenant,
            platform: "tiktok" as const,
            trends: [],
            error: err instanceof Error ? err.message : String(err),
          }))
      );
    }
    if (cfg.instagram_hashtags && cfg.instagram_hashtags.length > 0) {
      scrapeJobs.push(
        scrapeInstagramTopPosts(cfg.instagram_hashtags, { limitPerHashtag: 5 })
          .then((trends) => ({ tenant, platform: "instagram" as const, trends }))
          .catch((err) => ({
            tenant,
            platform: "instagram" as const,
            trends: [],
            error: err instanceof Error ? err.message : String(err),
          }))
      );
    }
  }

  summary.debug.scrapeJobsQueued = scrapeJobs.length;
  const scrapeResults = await Promise.all(scrapeJobs);
  const jobSummaries: Array<{
    tenant: string;
    platform: string;
    trendsReturned: number;
    error?: string;
  }> = [];
  for (const job of scrapeResults) {
    jobSummaries.push({
      tenant: job.tenant.slug,
      platform: job.platform,
      trendsReturned: job.trends.length,
      error: job.error,
    });
    if (job.error) {
      const reason = await noteProviderError(admin, "apify", job.error);
      if (reason) summary.apifyBlocked = reason;
      summary.failed += 1;
      summary.errors.push({
        tenant: job.tenant.slug,
        scope: `scrape:${job.platform}`,
        message: job.error,
      });
      console.error(
        `[cron/scrape-trends] scrape failed`,
        { tenant: job.tenant.slug, platform: job.platform, message: job.error }
      );
    }
    summary.scraped += job.trends.length;
  }
  (summary.debug as Record<string, unknown>).jobs = jobSummaries;

  // Phase 1b: quality gate before any AI spend. Drop posts older than 14
  // days, posts already stored for the tenant (canonical URL), and, when
  // the tenant set settings.trends.mustMatchAny, posts that mention none of
  // those words.
  const now = new Date();
  const seenByTenant = new Map<string, Set<string>>();
  for (const job of scrapeResults) {
    if (job.trends.length === 0) continue;
    let seen = seenByTenant.get(job.tenant.slug);
    if (!seen) {
      seen = new Set<string>();
      const since = new Date(now.getTime() - 90 * 86_400_000).toISOString();
      const { data: existing } = await admin
        .from("trend_scouts")
        .select("external_url, canonical_url")
        .eq("tenant_slug", job.tenant.slug)
        .gte("captured_at", since)
        .limit(2000);
      for (const r of existing ?? []) {
        const key = (r.canonical_url as string | null) ?? canonicalTrendUrl(r.external_url as string | null);
        if (key) seen.add(key);
      }
      seenByTenant.set(job.tenant.slug, seen);
    }
    const keywords = readTrendKeywords(job.tenant.settings);
    const { kept, rejected } = filterTrends(
      job.trends.map((t) => ({
        trend: t,
        url: t.external_url,
        title: t.title,
        summary: t.summary,
        hashtag: t.hashtag,
        publishedAt: t.published_at ?? null,
        capturedAt: now,
      })),
      { now, keywords, seenCanonical: seen }
    );
    for (const r of rejected) {
      if (r.reason === "stale") summary.droppedStale += 1;
      else if (r.reason === "duplicate") summary.droppedDuplicate += 1;
      else summary.droppedOffTopic += 1;
    }
    for (const k of kept) {
      const key = canonicalTrendUrl(k.url);
      if (key) seen.add(key);
    }
    job.trends = kept.map((k) => ({
      ...k.trend,
      published_at: k.trend.published_at ?? effectivePostDate(k)?.toISOString(),
    }));
  }

  // Phase 2: per job, analyze + persist. AI calls in parallel within a job.
  for (const job of scrapeResults) {
    if (job.trends.length === 0) continue;
    try {
      const voice = await getBrandVoice(job.tenant.slug);

      // Analyze all trends in parallel
      const analyses = await Promise.allSettled(
        job.trends.map((trend) =>
          analyzeTrend({
            tenantSlug: job.tenant.slug,
            tenantName: job.tenant.name,
            voice,
            platform: trend.platform,
            summary: trend.summary,
            hashtag: trend.hashtag,
            metrics: {
              views: trend.views,
              likes: trend.likes,
              comments: trend.comments,
              engagement_rate: trend.engagement_rate,
              trending_rank: trend.trending_rank,
              region: trend.region,
            } as Record<string, unknown>,
          })
        )
      );

      // Persist sequentially (DB is fast). Already deduped by canonical URL
      // against everything stored for the tenant in the last 90 days.
      for (let i = 0; i < job.trends.length; i++) {
        const trend = job.trends[i];
        const analysis = analyses[i];
        try {
          let ai_analysis = null;
          let applicability: TrendApplicability | null = null;
          if (analysis.status === "fulfilled") {
            ai_analysis = analysis.value;
            applicability = analysis.value.applicability;
          }

          const { error: insertErr } = await admin
            .from("trend_scouts")
            .insert({
              tenant_slug: job.tenant.slug,
              platform: trend.platform,
              source: trend.source,
              hashtag: trend.hashtag ?? null,
              external_url: trend.external_url ?? null,
              canonical_url: canonicalTrendUrl(trend.external_url),
              published_at: trend.published_at ?? null,
              title: trend.title,
              summary: trend.summary,
              metrics: {
                views: trend.views,
                likes: trend.likes,
                comments: trend.comments,
                engagement_rate: trend.engagement_rate,
                trending_rank: trend.trending_rank,
                region: trend.region,
                owner_handle: trend.owner_handle,
              },
              ai_analysis,
              applicability,
            });
          if (insertErr) throw insertErr;
          summary.inserted += 1;
        } catch (trendErr) {
          summary.failed += 1;
          const message =
            trendErr instanceof Error ? trendErr.message : String(trendErr);
          console.error("[cron/scrape-trends] trend insert failed", {
            tenant: job.tenant.slug,
            url: trend.external_url,
            message,
          });
          summary.errors.push({
            tenant: job.tenant.slug,
            scope: `trend:${trend.hashtag ?? trend.external_url ?? "?"}`,
            message,
          });
        }
      }
    } catch (tenantErr) {
      summary.failed += 1;
      const message =
        tenantErr instanceof Error ? tenantErr.message : String(tenantErr);
      console.error("[cron/scrape-trends] tenant job failed", {
        tenant: job.tenant.slug,
        platform: job.platform,
        message,
      });
      summary.errors.push({
        tenant: job.tenant.slug,
        scope: `persist:${job.platform}`,
        message,
      });
    }
  }

  console.log("[cron/scrape-trends] complete", summary);
    const status =
      summary.failed === 0 ? "ok" : summary.inserted > 0 ? "partial" : "failed";
    return { status, rowsProcessed: summary.inserted, metadata: summary };
  });

  return NextResponse.json(result.metadata ?? result);
}

// Vercel Cron invokes scheduled endpoints with GET; alias the handler so
// the scheduler reaches it (previously 405ed, so these crons never ran).
export const GET = POST;
