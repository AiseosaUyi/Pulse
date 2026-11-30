import { EmptyState } from "@/components/ui/EmptyState";
import { BarChart3 } from "lucide-react";
import { getCurrentTenant } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { listOwnMetrics, listImportSessions } from "@/lib/services/own-metrics";
import { ImportDataButton } from "@/components/own-analytics/ImportDataButton";
import { PlatformTabsClient } from "@/components/own-analytics/PlatformTabsClient";
import type { OwnMetricsPlatform } from "@/lib/types/own-metrics";

async function getLatestReport(tenantSlug: string, platform: string) {
  const admin = createAdminClient();
  const { data } = await admin
    .from("analytics_ai_reports")
    .select("narrative, recommendations, generated_at, raw_metrics")
    .eq("tenant_slug", tenantSlug)
    .eq("platform", platform)
    .order("generated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

const PLATFORMS: OwnMetricsPlatform[] = ["instagram", "twitter", "tiktok", "linkedin"];

export default async function OwnAnalyticsPage() {
  const tenant = await getCurrentTenant();
  const tenantSlug = tenant?.slug ?? "";

  const [allMetrics, allSessions, ...reports] = await Promise.all([
    listOwnMetrics(tenantSlug, { limit: 2000 }),
    listImportSessions(tenantSlug),
    ...PLATFORMS.map((p) => getLatestReport(tenantSlug, p)),
  ]);

  const reportsByPlatform = Object.fromEntries(
    PLATFORMS.map((p, i) => [p, reports[i]])
  );

  const hasPosts = allMetrics.length > 0;

  return (
    <div className="p-4 md:p-8 max-w-[1280px] space-y-8">
      {/* Header */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-bold text-foreground">Analytics</h1>
          <p className="text-text-secondary text-sm mt-0.5">Platform-by-platform performance, AI analysis, top posts.</p>
        </div>
        <ImportDataButton tenantSlug={tenantSlug} />
      </div>

      {/* Platform tabs + analytics */}
      {hasPosts ? (
        <PlatformTabsClient
          posts={allMetrics}
          tenantSlug={tenantSlug}
          reportsByPlatform={reportsByPlatform}
          importSessions={allSessions}
          isOwner={tenant?.role === "owner"}
        />
      ) : (
        <EmptyState
          icon={BarChart3}
          title="No analytics yet"
          description="Import your Instagram, TikTok or LinkedIn export (the ZIP the app emails you) or a CSV. Pulse charts reach, saves and your top posts from it."
          secondary={{ label: "Connect accounts for automatic stats", href: "/settings/social-publishing" }}
        />
      )}
    </div>
  );
}
