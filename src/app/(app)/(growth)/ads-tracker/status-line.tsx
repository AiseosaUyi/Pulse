// One line under the Ads header: when the numbers last synced, whether
// guardrails are on, and anything waiting on Meta's review. Turns amber,
// with the fix, when a sync has failed or the numbers are stale.

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { RetrySync } from "./retry-sync";
import type { CampaignRow } from "@/lib/services/ads-dashboard";
import type { AdAccountRecord, AdBudgetRuleRecord } from "@/lib/types/ads-platform";

const REVIEW = new Set(["PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED"]);
const REJECTED = new Set(["DISAPPROVED", "WITH_ISSUES"]);
const STALE_HOURS = 12;

export function reviewState(effectiveStatus: string | null | undefined): "review" | "rejected" | null {
  const s = (effectiveStatus ?? "").toUpperCase();
  if (REVIEW.has(s)) return "review";
  if (REJECTED.has(s)) return "rejected";
  return null;
}

function ago(iso: string, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function StatusLine({
  accounts,
  rules,
  campaigns,
  now = new Date(),
}: {
  accounts: AdAccountRecord[];
  rules: AdBudgetRuleRecord[];
  campaigns: CampaignRow[];
  now?: Date;
}) {
  const broken = accounts.filter((a) => a.status === "error");
  const failing = accounts.filter((a) => a.status === "active" && !!a.lastError);
  const synced = accounts
    .map((a) => a.lastInsightsSyncedAt ?? a.lastSyncedAt)
    .filter((x): x is string => !!x)
    .sort()
    .pop();
  const stale = !synced || now.getTime() - new Date(synced).getTime() > STALE_HOURS * 3600000;
  const rulesOn = rules.filter((r) => r.enabled).length;
  // Only campaigns that are on or newly launched: an old paused campaign's
  // rejected ad needs nothing from anyone.
  const ads = campaigns.filter((c) => c.status === "active" || !!c.launchedAt).flatMap((c) => c.adSets.flatMap((s) => s.ads));
  const inReview = ads.filter((a) => reviewState(a.effectiveStatus) === "review").length;
  const rejected = ads.filter((a) => reviewState(a.effectiveStatus) === "rejected").length;

  const sep = <span aria-hidden className="text-text-muted">·</span>;
  const warn = broken.length > 0 || failing.length > 0 || stale;

  return (
    <div
      role="status"
      className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-xs ${
        warn ? "border border-status-yellow/30 bg-status-yellow/10 text-foreground" : "text-text-secondary"
      }`}
    >
      {warn && <AlertTriangle className="size-3.5 text-status-yellow" aria-hidden />}
      {broken.length > 0 ? (
        <span>
          {broken.length === 1 ? "An ad account" : `${broken.length} ad accounts`} stopped syncing.{" "}
          <Link href="/settings/integrations" className="font-medium text-primary-500 hover:underline">
            Reconnect
          </Link>
        </span>
      ) : failing.length > 0 ? (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          {failing.length === 1
            ? `${failing[0].accountName ?? "One ad account"} didn't sync${failing[0].lastInsightsSyncedAt ? `, its numbers are from ${ago(failing[0].lastInsightsSyncedAt, now)}` : ""}.`
            : `${failing.length} ad accounts didn't sync.`}{" "}
          Meta often has short outages. <RetrySync />
        </span>
      ) : synced ? (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          Synced {ago(synced, now)}
          {stale && (
            <>
              . Numbers may be out of date. <RetrySync />
            </>
          )}
        </span>
      ) : (
        <span>Not synced yet. The first numbers arrive within 6 hours of connecting.</span>
      )}
      {sep}
      {rulesOn > 0 ? (
        <span>
          {rulesOn} guardrail{rulesOn === 1 ? "" : "s"} on
        </span>
      ) : (
        <span>
          Guardrails off,{" "}
          <Link href="/ads-tracker/setup?tab=guardrails" className="font-medium text-primary-500 hover:underline">
            set one up
          </Link>
        </span>
      )}
      {inReview > 0 && (
        <>
          {sep}
          <span>
            {inReview} ad{inReview === 1 ? "" : "s"} in review
          </span>
        </>
      )}
      {rejected > 0 && (
        <>
          {sep}
          <span className="font-medium text-status-red">
            {rejected} ad{rejected === 1 ? "" : "s"} rejected or with issues
          </span>
        </>
      )}
    </div>
  );
}
