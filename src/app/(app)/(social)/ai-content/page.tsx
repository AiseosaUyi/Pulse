import Link from "next/link";
import { Sparkles } from "lucide-react";
import { listBriefs } from "@/lib/services/briefs";
import { getContentCalendar } from "@/lib/services/month-calendar";
import { getBrandVoice } from "@/lib/ai/brand-voice";
import { listForTenant as listContentPlans } from "@/lib/services/content-plans";
import { getCurrentTenant } from "@/lib/auth";
import { ContentBriefsClient } from "@/app/(app)/(intelligence)/content-briefs/client";
import { VideoPlansTab } from "./_video-plans-tab";
import { CalendarView } from "./CalendarView";
import { GenerateFromIntelButton } from "./_generate-from-intel-button";

type Tab = "calendar" | "briefs" | "videos";

function normalizeTab(raw: string | string[] | undefined): Tab {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "briefs") return "briefs";
  if (value === "videos") return "videos";
  return "calendar";
}

export default async function ContentPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[]; month?: string | string[] }>;
}) {
  const { tab: tabParam, month } = await searchParams;
  const tab = normalizeTab(tabParam);
  const currentTenant = await getCurrentTenant();
  const tenantSlug = currentTenant?.slug ?? "";
  const accountType = currentTenant?.accountType ?? "startup";

  const [allBriefs, calendar, voice, videoPlans] = await Promise.all([
    listBriefs(tenantSlug, { includeDismissed: true }),
    tab === "calendar" ? getContentCalendar(tenantSlug, month) : null,
    getBrandVoice(tenantSlug),
    listContentPlans(tenantSlug, { limit: 30 }),
  ]);

  return (
    <div className="p-4 md:p-8 max-w-[1200px]">
      <div className="flex items-center justify-between mb-5 flex-wrap gap-3 min-h-9">
        <h1 className="text-2xl font-bold text-foreground">Calendar</h1>
        {tab === "briefs" && (
          <div className="flex items-center gap-2">
            {accountType === "startup" && (
              <GenerateFromIntelButton tenantSlug={tenantSlug} />
            )}
            <Link
              href="/settings/brand-voice"
              className="inline-flex items-center gap-1.5 px-3 md:px-4 py-2 border border-border rounded-lg text-xs md:text-sm text-foreground hover:bg-card-hover transition-colors duration-150"
            >
              <Sparkles size={14} />
              Brand voice
            </Link>
          </div>
        )}
      </div>

      {/* Tab bar */}
      <div className="flex items-center gap-1 mb-5 border-b border-border">
        <TabLink href="/ai-content?tab=calendar" active={tab === "calendar"}>
          Calendar
        </TabLink>
        <TabLink href="/ai-content?tab=briefs" active={tab === "briefs"}>
          All briefs
          {allBriefs.length > 0 && (
            <span className="ml-1.5 text-[10px] px-1.5 rounded-full bg-sidebar">
              {allBriefs.length}
            </span>
          )}
        </TabLink>
        <TabLink href="/ai-content?tab=videos" active={tab === "videos"}>
          Video plans
          {videoPlans.length > 0 && (
            <span className="ml-1.5 text-[10px] px-1.5 rounded-full bg-sidebar">
              {videoPlans.length}
            </span>
          )}
        </TabLink>
      </div>

      {calendar && (
        <CalendarView key={calendar.month} calendar={calendar} tenantSlug={tenantSlug} />
      )}

      {tab === "briefs" && (
        <ContentBriefsClient
          briefs={allBriefs}
          tenantSlug={tenantSlug}
          hasVoice={voice !== null}
        />
      )}

      {tab === "videos" && (
        <VideoPlansTab tenantSlug={tenantSlug} initial={videoPlans} />
      )}
    </div>
  );
}

function TabLink({
  href,
  active,
  children,
}: {
  href: string;
  active: boolean;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className={`px-3 py-2 text-sm -mb-px border-b-2 transition-colors inline-flex items-center ${
        active
          ? "border-primary-500 text-foreground"
          : "border-transparent text-text-muted hover:text-foreground"
      }`}
    >
      {children}
    </Link>
  );
}
