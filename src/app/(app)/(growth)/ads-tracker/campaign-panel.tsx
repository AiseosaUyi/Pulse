"use client";

// The campaign side panel: opens from a row in the campaigns list. A
// right-hand panel on wide screens and a full-screen sheet on phones.
// Shows a preview, the numbers, what the coach says, every ad set and ad
// with its own switch, the budget, and the changes Pulse made.

import { useEffect, useRef } from "react";
import { ExternalLink, ImageOff, Pencil, X } from "lucide-react";
import { count, money, pct } from "@/lib/ads/metrics";
import type { Insight } from "@/lib/ads/insights";
import type { CampaignRow, ChangeLogRow } from "@/lib/services/ads-dashboard";
import { useAdControls, useAdsUi, type ControlTarget } from "./ads-ui";
import { adsManagerUrl, healthOf, HealthLabel, Switch } from "./controls";
import { reviewState } from "./status-line";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function CampaignPanel({
  c,
  currency,
  accountExternalId,
  insights,
  changes,
  onClose,
}: {
  c: CampaignRow;
  currency: string;
  accountExternalId?: string;
  insights: Insight[];
  changes: ChangeLogRow[];
  onClose: () => void;
}) {
  const { setStatus, changeBudget, busyId, canEdit } = useAdControls();
  const { labelFor, openWizard } = useAdsUi();
  const ref = useRef<HTMLDivElement>(null);
  const h = healthOf(c);
  const label = labelFor(c.resultKind);
  const target: ControlTarget = { adAccountId: c.adAccountId, level: "campaign", externalId: c.externalId, name: c.name };
  const editable = (c.budgetMode === "daily" || c.budgetMode === "lifetime") && (c.budgetAmount ?? 0) > 0;
  const ids = new Set([c.externalId, ...c.adSets.map((s) => s.externalId), ...c.adSets.flatMap((s) => s.ads.map((a) => a.externalId))]);
  const coach = insights.filter((i) => i.action.target && ids.has(i.action.target.externalId));
  const log = changes.filter((x) => ids.has(x.externalId)).slice(0, 8);
  const preview = c.adSets.flatMap((s) => s.ads).find((a) => a.imageUrl || a.body) ?? null;

  // Focus trap: focus moves into the panel, Tab cycles inside it, Escape
  // closes it, and focus goes back to the row that opened it. A confirm
  // dialog opened from here sits above and handles its own keys.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const node = ref.current;
    node?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (!node) return;
      // Another dialog (a confirm, the budget prompt) is open on top: it owns the keys.
      if (Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some((el) => el !== node)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, [onClose]);

  const stat = (k: string, v: string) => (
    <div>
      <dt className="text-[11px] text-text-muted">{k}</dt>
      <dd className="text-sm font-medium tabular-nums text-foreground">{v}</dd>
    </div>
  );

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="campaign-panel-title"
        className="relative flex h-full w-full flex-col bg-card shadow-xl md:w-[460px] md:border-l md:border-border/50 motion-safe:animate-slide-in-right"
      >
        <header className="flex items-start justify-between gap-3 border-b border-border/50 p-4">
          <div className="min-w-0">
            <h2 id="campaign-panel-title" className="truncate text-base font-semibold text-foreground" title={c.name}>
              {c.name}
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-text-muted">
              <HealthLabel h={h} />
              <span>·</span>
              <span>{label.many}</span>
              <span>·</span>
              <span>{c.accountName}</span>
            </div>
          </div>
          <button data-autofocus onClick={onClose} className="-mr-1 rounded-md p-1.5 text-text-muted hover:bg-sidebar hover:text-foreground" aria-label="Close campaign panel">
            <X className="size-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto p-4">
          {h.detail && <p className="rounded-lg bg-sidebar px-3 py-2 text-xs text-foreground">{h.detail}</p>}

          {/* Switch and budget */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/50 p-3">
            <label className="flex items-center gap-2.5 text-sm text-foreground">
              <Switch
                on={c.status === "active"}
                busy={busyId === c.externalId}
                disabled={!canEdit}
                label={`${c.status === "active" ? "Pause" : "Turn on"} campaign ${c.name}`}
                onChange={(next) => void setStatus(target, next ? "active" : "paused")}
              />
              {c.status === "active" ? "Campaign on" : "Campaign off"}
            </label>
            {editable ? (
              <button
                onClick={() => void changeBudget(target, c.budgetAmount as number, { mode: c.budgetMode })}
                disabled={!canEdit}
                className="inline-flex items-center gap-1.5 rounded-full border border-border/60 px-3 py-1 text-xs font-medium text-foreground hover:bg-sidebar disabled:opacity-60"
              >
                {money(c.budgetAmount as number, currency)} {c.budgetMode === "daily" ? "a day" : "in total"}
                <Pencil className="size-3 text-text-muted" aria-hidden />
                <span className="sr-only">Change budget</span>
              </button>
            ) : (
              <span className="text-xs text-text-muted">Budget is set per ad set</span>
            )}
          </div>

          {/* Preview */}
          {preview && (
            <section aria-labelledby="cp-preview">
              <h3 id="cp-preview" className="mb-2 text-xs font-semibold text-foreground">
                Preview
              </h3>
              <div className="overflow-hidden rounded-xl border border-border/50">
                {preview.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={preview.imageUrl} alt={`Image of the ad ${preview.headline || preview.name}`} className="aspect-[4/3] w-full bg-sidebar object-cover" loading="lazy" />
                ) : null}
                <div className="p-3">
                  {preview.body && <p className="text-xs text-foreground line-clamp-4 whitespace-pre-line">{preview.body}</p>}
                  {preview.headline && <p className="mt-1.5 text-sm font-semibold text-foreground">{preview.headline}</p>}
                </div>
              </div>
            </section>
          )}

          {/* Numbers */}
          <section aria-labelledby="cp-numbers">
            <h3 id="cp-numbers" className="mb-2 text-xs font-semibold text-foreground">
              This period
            </h3>
            <dl className="grid grid-cols-3 gap-x-3 gap-y-3">
              {stat("Spend", money(c.cur.spend, currency))}
              {stat(label.many.charAt(0).toUpperCase() + label.many.slice(1), count(c.cur.results))}
              {stat("Cost each", c.cur.costPerResult != null ? money(c.cur.costPerResult, currency) : "-")}
              {stat("Click rate", c.cur.linkCtr != null ? pct(c.cur.linkCtr, 2) : "-")}
              {c.resultKind === "landing_page_view"
                ? stat("Link clicks", c.cur.linkClicks != null ? count(c.cur.linkClicks) : "-")
                : stat("Site visits", count(c.cur.landingPageViews))}
              {stat("Cost per click", c.cur.cpc != null ? money(c.cur.cpc, currency) : "-")}
            </dl>
          </section>

          {/* Coach */}
          <section aria-labelledby="cp-coach">
            <h3 id="cp-coach" className="mb-2 text-xs font-semibold text-foreground">
              What the coach says
            </h3>
            {coach.length === 0 ? (
              <p className="text-xs text-text-muted">Nothing to change here right now.</p>
            ) : (
              <ul className="space-y-2">
                {coach.slice(0, 4).map((i) => (
                  <li key={i.id} className="rounded-lg border border-border/50 p-2.5">
                    <p className="text-xs font-medium text-foreground">{i.title}</p>
                    <p className="mt-0.5 text-xs text-text-secondary">{i.fix}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Ad sets and ads */}
          <section aria-labelledby="cp-sets">
            <h3 id="cp-sets" className="mb-2 text-xs font-semibold text-foreground">
              Ad sets and ads
            </h3>
            {c.adSets.length === 0 ? (
              <p className="text-xs text-text-muted">No ad sets synced yet. They appear within 24 hours of launch.</p>
            ) : (
              <ul className="space-y-3">
                {c.adSets.map((s) => (
                  <li key={s.externalId} className="rounded-xl border border-border/50">
                    <div className="flex items-center justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-foreground" title={s.name}>
                          {s.name}
                        </p>
                        <p className="text-[11px] text-text-muted">
                          Ad set · {money(s.cur.spend, currency)}
                          {s.budgetAmount ? ` · ${money(s.budgetAmount, currency)} ${s.budgetMode === "daily" ? "a day" : "total"}` : ""}
                        </p>
                      </div>
                      <Switch
                        on={s.status === "active"}
                        busy={busyId === s.externalId}
                        disabled={!canEdit}
                        label={`${s.status === "active" ? "Pause" : "Turn on"} ad set ${s.name}`}
                        onChange={(next) => void setStatus({ adAccountId: c.adAccountId, level: "adset", externalId: s.externalId, name: s.name }, next ? "active" : "paused")}
                      />
                    </div>
                    {s.ads.length > 0 && (
                      <ul className="divide-y divide-border/40 border-t border-border/40">
                        {s.ads.map((a) => {
                          const rv = reviewState(a.effectiveStatus);
                          return (
                            <li key={a.externalId} className="flex items-center gap-3 px-3 py-2.5">
                              <div className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-sidebar">
                                {a.imageUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={a.imageUrl} alt="" className="size-full object-cover" loading="lazy" />
                                ) : (
                                  <ImageOff className="size-4 text-text-muted" aria-hidden />
                                )}
                              </div>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-foreground" title={a.name}>
                                  {a.headline || a.name}
                                </p>
                                <p className="text-[11px] text-text-muted">
                                  {rv === "review" ? "In review · " : rv === "rejected" ? "Rejected or has issues · " : ""}
                                  {money(a.cur.spend, currency)} · {count(a.cur.results)} {label.many}
                                </p>
                              </div>
                              {c.platform === "meta" && (
                                <Switch
                                  on={a.status === "active"}
                                  busy={busyId === a.externalId}
                                  disabled={!canEdit}
                                  label={`${a.status === "active" ? "Pause" : "Turn on"} ad ${a.name}`}
                                  onChange={(next) => void setStatus({ adAccountId: c.adAccountId, level: "ad", externalId: a.externalId, name: a.name }, next ? "active" : "paused")}
                                />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Change log */}
          <section aria-labelledby="cp-log">
            <h3 id="cp-log" className="mb-2 text-xs font-semibold text-foreground">
              Changes made from Pulse
            </h3>
            {log.length === 0 ? (
              <p className="text-xs text-text-muted">None yet.</p>
            ) : (
              <ul className="space-y-1.5 text-xs">
                {log.map((x) => (
                  <li key={x.id} className="flex items-start justify-between gap-3">
                    <span className={x.ok ? "text-foreground" : "text-status-red"}>
                      {describeChange(x, currency)}
                      {!x.ok && x.error ? `. Failed: ${x.error}` : ""}
                    </span>
                    <time className="shrink-0 text-text-muted" dateTime={x.createdAt}>
                      {new Date(x.createdAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border/50 p-4">
          <a href={adsManagerUrl(accountExternalId, c.externalId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-primary-500 hover:underline">
            Open in Ads Manager <ExternalLink className="size-3" aria-hidden />
          </a>
          {canEdit && c.platform === "meta" && (
            <button
              onClick={() => {
                onClose();
                openWizard({ brief: `A fresh ad for the campaign "${c.name}".` });
              }}
              className="rounded-full bg-primary-500 px-4 py-1.5 text-xs font-medium text-white hover:bg-primary-600"
            >
              New ad like this
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}

function describeChange(x: ChangeLogRow, currency: string): string {
  const what = x.level === "adset" ? "Ad set" : x.level === "ad" ? "Ad" : "Campaign";
  if (x.changeType === "status") return `${what} ${x.after.status === "active" ? "turned on" : "paused"}`;
  if (x.changeType === "budget") {
    const to = Number(x.after.amount ?? x.after.budget ?? NaN);
    return Number.isFinite(to) ? `${what} budget set to ${money(to, currency)}` : `${what} budget changed`;
  }
  return `${what} ${x.changeType.replace(/_/g, " ")}`;
}
