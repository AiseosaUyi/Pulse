import { getIntelFeed, getMorningBrief, getWeeklyDigest, getCompetitors } from "@/lib/services/intelligence";
import { listBriefs } from "@/lib/services/briefs";
import { detectAnomalies } from "@/lib/services/cross-brand";
import { listTrendScouts } from "@/lib/services/trends";
import { MorningBriefing } from "@/components/intelligence/MorningBriefing";
import { WeeklyDigest } from "@/components/intelligence/WeeklyDigest";
import { AnomalyAlerts } from "@/components/intelligence/AnomalyAlerts";
import { getCurrentTenant } from "@/lib/auth";
import { IntelFeedTabs } from "./client";

export default async function IntelFeedPage() {
  const tenant = await getCurrentTenant();
  const tenantSlug = tenant?.slug ?? "";
  const tenantName = tenant?.name ?? tenantSlug;

  const [feed, morningBrief, digest, briefs, competitors, anomalies, trends] =
    await Promise.all([
      getIntelFeed(tenantSlug),
      getMorningBrief(tenantSlug),
      getWeeklyDigest(tenantSlug),
      listBriefs(tenantSlug),
      getCompetitors(tenantSlug),
      detectAnomalies(tenantSlug),
      listTrendScouts(tenantSlug, { includeDismissed: false, limit: 100 }),
    ]);

  return (
    <div className="flex h-full">
      {/* Center: Competitor Intel Feed */}
      <div className="flex-1 overflow-y-auto p-4 md:p-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl md:text-2xl font-bold text-foreground">
              Competitor intel
            </h1>
            <p className="text-gray-1000 dark:text-text-secondary text-sm mt-0.5">
              What&apos;s working in your space. Watch it, react, and draft.
            </p>
          </div>
        </div>

        {/* Anomaly Alerts */}
        <AnomalyAlerts alerts={anomalies} />

        {/* Morning Briefing */}
        <MorningBriefing items={morningBrief} />

        {/* Tabbed feed: Competitor Intel + Trends */}
        <IntelFeedTabs
          feed={feed}
          competitors={competitors}
          tenantSlug={tenantSlug}
          trends={trends}
        />
      </div>

      {/* Right: Weekly Digest (hidden on mobile/tablet, visible on lg+) */}
      <div className="hidden lg:block w-80 border-l border-border bg-sidebar overflow-y-auto shrink-0">
        <WeeklyDigest
          digest={digest}
          tenantName={tenantName}
          briefCount={briefs.length}
        />
      </div>
    </div>
  );
}
