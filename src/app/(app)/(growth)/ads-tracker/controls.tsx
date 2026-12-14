"use client";

// Small pieces shared by the campaigns list and the campaign panel:
// the on/off switch, the health label and the Ads Manager link.

import { Loader2 } from "lucide-react";
import type { CampaignRow } from "@/lib/services/ads-dashboard";
import { reviewState } from "./status-line";

export function Switch({ on, busy, onChange, label, disabled }: { on: boolean; busy: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy || disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500 disabled:opacity-60 ${on ? "bg-status-green" : "bg-border"}`}
    >
      {busy ? (
        <Loader2 className="mx-auto size-3 animate-spin text-white" aria-hidden />
      ) : (
        <span className={`inline-block size-4 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
      )}
    </button>
  );
}

export interface HealthView {
  tone: "red" | "yellow" | "blue" | "green" | "grey";
  label: string;
  detail: string | null;
}

const DOT: Record<HealthView["tone"], string> = {
  red: "bg-status-red",
  yellow: "bg-status-yellow",
  blue: "bg-blue-400",
  green: "bg-status-green",
  grey: "bg-border",
};

/** One plain-words state per campaign, worst first. */
export function healthOf(c: CampaignRow): HealthView {
  const ads = c.adSets.flatMap((s) => s.ads);
  const on = c.status === "active";
  if (ads.some((a) => reviewState(a.effectiveStatus) === "rejected")) return { tone: "red", label: "Ad rejected", detail: "Meta rejected an ad or found an issue. Open it to see which." };
  if (c.health?.severity === "urgent") return { tone: "red", label: "Needs action", detail: c.health.title };
  if (on && c.adSets.length > 0 && !c.adSets.some((s) => s.status === "active")) return { tone: "yellow", label: "Ad sets off", detail: "The campaign is on but none of its ad sets are, so it is not running." };
  if (on && ads.some((a) => reviewState(a.effectiveStatus) === "review")) return { tone: "blue", label: "In review", detail: "Meta is reviewing an ad. This usually takes a few hours." };
  if (c.health?.severity === "warn") return { tone: "yellow", label: "Watch", detail: c.health.title };
  if (c.health?.severity === "tip") return { tone: "blue", label: "Tip", detail: c.health.title };
  if (on && c.cur.spend > 0) return { tone: "green", label: "Running", detail: null };
  if (on) return { tone: "grey", label: "On, no spend yet", detail: null };
  return { tone: "grey", label: "Off", detail: null };
}

export function HealthLabel({ h, className = "" }: { h: HealthView; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] text-text-secondary ${className}`} title={h.detail ?? undefined}>
      <span className={`inline-block size-2 shrink-0 rounded-full ${DOT[h.tone]}`} aria-hidden />
      {h.label}
    </span>
  );
}

export function adsManagerUrl(accountExternalId: string | undefined, campaignId: string): string {
  const act = (accountExternalId ?? "").replace(/^act_/, "");
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${act}&selected_campaign_ids=${campaignId}`;
}
