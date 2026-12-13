// Daily trends, free: what each tenant's country is searching for today,
// from Google Trends' public daily feed (one request per country, no key).
// The AI judges each search against the tenant's brand voice and topics, and
// only trends it rates high or medium fit are stored, so the Trends tab shows
// a few useful angles instead of everything Nigeria googled.
//
// Per tenant: settings.trends.enabled = false switches it off;
// settings.scout_config.country and .topics tune it (see lib/trends/config).
// Replaces the Apify Instagram/TikTok hashtag scrape, which cost money and
// returned nothing for most tenants.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyFromRequest } from "@/lib/cron/auth";
import { withCronRun } from "@/lib/cron/run-tracker";
import { getBrandVoice } from "@/lib/ai/brand-voice";
import { analyzeTrend } from "@/lib/ai/analyze-trend";
import { fetchGoogleTrends, type GoogleTrend } from "@/lib/trends/google-trends";
import { readTrendConfig } from "@/lib/trends/config";
import { canonicalTrendUrl } from "@/lib/trends/quality";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Searches judged per tenant per day: bounds the AI spend. */
const PER_TENANT = 15;
/** The same search term is not judged again for this many days. */
const REPEAT_DAYS = 3;

interface TenantRow {
  slug: string;
  name: string;
  settings: Record<string, unknown> | null;
}

function trendsUrl(country: string, term: string): string {
  return `https://trends.google.com/trends/explore?geo=${country}&q=${encodeURIComponent(term)}`;
}

export async function POST(req: Request) {
  const gate = verifyFromRequest(req);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }

  const result = await withCronRun("scrape-trends", async () => {
    const admin = createAdminClient();
    const summary = {
      tenants: 0,
      countries: [] as string[],
      judged: 0,
      inserted: 0,
      skippedRepeat: 0,
      skippedPoorFit: 0,
      failed: 0,
      errors: [] as Array<{ scope: string; message: string }>,
    };

    const { data: tenants, error } = await admin.from("tenants").select("slug, name, settings");
    if (error || !tenants) throw new Error(error?.message ?? "Failed to list tenants");

    const feeds = new Map<string, Promise<GoogleTrend[]>>();
    const since = new Date(Date.now() - REPEAT_DAYS * 86_400_000).toISOString();

    for (const tenant of tenants as TenantRow[]) {
      const cfg = readTrendConfig(tenant.settings);
      if (!cfg.enabled) continue;
      summary.tenants += 1;

      if (!feeds.has(cfg.country)) {
        feeds.set(cfg.country, fetchGoogleTrends(cfg.country));
        summary.countries.push(cfg.country);
      }
      let trends: GoogleTrend[];
      try {
        trends = await feeds.get(cfg.country)!;
      } catch (err) {
        summary.failed += 1;
        summary.errors.push({ scope: `feed:${cfg.country}`, message: err instanceof Error ? err.message : String(err) });
        continue;
      }

      const { data: recent } = await admin
        .from("trend_scouts")
        .select("title")
        .eq("tenant_slug", tenant.slug)
        .eq("source", "google_trends")
        .gte("captured_at", since)
        .limit(500);
      const seen = new Set((recent ?? []).map((r) => String(r.title ?? "").toLowerCase()));

      const fresh = trends.filter((t) => {
        if (seen.has(t.term.toLowerCase())) {
          summary.skippedRepeat += 1;
          return false;
        }
        return true;
      }).slice(0, PER_TENANT);
      if (fresh.length === 0) continue;

      const voice = await getBrandVoice(tenant.slug);
      const analyses = await Promise.allSettled(
        fresh.map((t) =>
          analyzeTrend({
            tenantSlug: tenant.slug,
            tenantName: tenant.name,
            voice,
            platform: "web",
            focus: cfg.topics,
            summary: [
              `People in ${cfg.country} are searching "${t.term}"${t.approxTraffic ? ` (${t.approxTraffic} searches)` : ""} today.`,
              t.newsTitle ? `Top story: ${t.newsTitle}${t.newsSource ? ` (${t.newsSource})` : ""}.` : "",
            ].filter(Boolean).join(" "),
            metrics: { trending_rank: t.rank, region: cfg.country, approx_traffic: t.approxTraffic },
          })
        )
      );

      for (let i = 0; i < fresh.length; i++) {
        const t = fresh[i];
        const a = analyses[i];
        summary.judged += 1;
        if (a.status !== "fulfilled") {
          summary.failed += 1;
          summary.errors.push({ scope: `ai:${tenant.slug}`, message: String(a.reason) });
          continue;
        }
        if (a.value.applicability !== "high" && a.value.applicability !== "medium") {
          summary.skippedPoorFit += 1;
          continue;
        }
        const url = t.newsUrl ?? trendsUrl(cfg.country, t.term);
        const { error: insertErr } = await admin.from("trend_scouts").insert({
          tenant_slug: tenant.slug,
          platform: "web",
          source: "google_trends",
          hashtag: null,
          external_url: url,
          canonical_url: canonicalTrendUrl(url),
          published_at: t.publishedAt,
          title: t.term,
          summary: t.newsTitle ?? `Trending search in ${cfg.country}`,
          metrics: {
            trending_rank: t.rank,
            region: cfg.country,
            views: t.trafficFloor ?? undefined,
            approx_traffic: t.approxTraffic ?? undefined,
            news_source: t.newsSource ?? undefined,
          },
          ai_analysis: a.value,
          applicability: a.value.applicability,
        });
        if (insertErr) {
          summary.failed += 1;
          summary.errors.push({ scope: `insert:${tenant.slug}`, message: insertErr.message });
        } else {
          summary.inserted += 1;
        }
      }
    }

    const status = summary.failed === 0 ? "ok" : summary.inserted > 0 ? "partial" : summary.judged > 0 ? "failed" : "ok";
    return { status, rowsProcessed: summary.inserted, metadata: summary };
  });

  return NextResponse.json(result.metadata ?? result);
}

// Vercel Cron invokes scheduled endpoints with GET.
export const GET = POST;
