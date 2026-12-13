"use client";

import { useEffect, useState } from "react";
import { Radar } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { AddPostModal } from "@/components/intelligence/AddPostModal";
import { IntelCard } from "@/components/intelligence/IntelCard";
import { ViralTrendsClient } from "@/app/(app)/(social)/viral-trends/client";
import type { Competitor, IntelCard as IntelCardType } from "@/lib/types/intelligence";
import type { TrendScout } from "@/lib/types/trends";

type Tab = "competitors" | "trends";

interface Props {
  feed: IntelCardType[];
  competitors: Competitor[];
  tenantSlug: string;
  trends: TrendScout[];
}

export function IntelFeedTabs({ feed, competitors, tenantSlug, trends }: Props) {
  // Initial state must be deterministic (same on server + first client render) to
  // avoid a hydration mismatch — reading window.location.search here previously made
  // the very first client render diverge from the server-rendered markup whenever a
  // `?tab=` param was present, which showed up as a badge/active-tab styling mismatch.
  // The URL is instead read post-mount, in the effect below.
  const [tab, setTab] = useState<Tab>("competitors");
  const [showModal, setShowModal] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("tab");
    if (t === "trends" || t === "competitors") {
      setTab(t);
    }
    // Only ever read on mount — subsequent tab changes are driven by the tab bar itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "competitors", label: "Competitor intel", count: feed.length || undefined },
    { id: "trends", label: "Trends", count: trends.length || undefined },
  ];

  return (
    <>
      {/* Tab bar */}
      <div className="flex items-center justify-between mb-4">
        <div className="flex gap-1 border-b border-border w-full">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 -mb-px ${
                tab === t.id
                  ? "border-primary-500 text-primary-500"
                  : "border-transparent text-text-muted hover:text-foreground"
              }`}
            >
              {t.label}
              {t.count != null && t.count > 0 && (
                <span
                  className={`ml-2 text-[11px] rounded-full px-1.5 py-0.5 font-semibold ${
                    tab === t.id
                      ? "bg-primary-50 text-primary-600 dark:bg-primary-500/15 dark:text-primary-400"
                      : "bg-gray-100 dark:bg-white/10 text-text-muted"
                  }`}
                >
                  {t.count}
                </span>
              )}
            </button>
          ))}

          {/* Right-side actions */}
          <div className="ml-auto flex items-center gap-2 pb-1">
            {tab === "competitors" && (
              <button
                onClick={() => setShowModal(true)}
                className="px-3 py-1.5 rounded-full text-xs font-semibold text-white bg-primary-500 hover:bg-primary-600 transition-colors"
              >
                + Log competitor post
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Competitor intel */}
      {tab === "competitors" && (
        <>
          {feed.length === 0 ? (
            competitors.length === 0 ? (
              <EmptyState
                icon={Radar}
                illustration="intel"
                title="No competitors to watch yet"
                description="Add the brands you compete with first. Then save their posts here and Pulse explains what worked and how to answer it."
                action={{ label: "Add a competitor", href: "/competition" }}
              />
            ) : (
              <EmptyState
                icon={Radar}
                illustration="intel"
                title="No competitor posts yet"
                description="Paste a competitor's post and Pulse breaks down why it worked and what you could post in reply."
                action={{ label: "Add a competitor post", onClick: () => setShowModal(true) }}
              />
            )
          ) : (
            <div className="space-y-4">
              {feed.map((card) => (
                <IntelCard key={card.id} card={card} tenantSlug={tenantSlug} />
              ))}
            </div>
          )}

          <AddPostModal
            isOpen={showModal}
            onClose={() => setShowModal(false)}
            competitors={competitors}
            tenantSlug={tenantSlug}
          />
        </>
      )}

      {/* Trends (merged from Viral Trends) */}
      {tab === "trends" && (
        <ViralTrendsClient trends={trends} tenantSlug={tenantSlug} />
      )}
    </>
  );
}
