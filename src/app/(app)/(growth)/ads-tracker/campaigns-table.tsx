"use client";

import { Fragment, useState } from "react";
import { ChevronRight, ExternalLink, ImageOff, Loader2, Pencil } from "lucide-react";
import { count, money, pct } from "@/lib/ads/metrics";
import type { CampaignRow } from "@/lib/services/ads-dashboard";
import { CUSTOMER_KINDS, type InsightSeverity } from "@/lib/ads/insights";
import { useAdControls, useAdsUi, type ControlTarget } from "./ads-ui";

const DOT: Record<InsightSeverity | "ok" | "idle", { cls: string; label: string }> = {
  urgent: { cls: "bg-status-red", label: "Needs action" },
  warn: { cls: "bg-status-yellow", label: "Watch" },
  tip: { cls: "bg-blue-400", label: "Tip available" },
  ok: { cls: "bg-status-green", label: "Healthy" },
  idle: { cls: "bg-border", label: "Not running" },
};

function Health({ health, active, spend }: { health: { severity: InsightSeverity; title: string } | null; active: boolean; spend: number }) {
  const key = health?.severity ?? (active && spend > 0 ? "ok" : "idle");
  const d = DOT[key];
  return <span className={`inline-block size-2.5 rounded-full ${d.cls}`} title={health?.title ?? d.label} aria-label={health?.title ?? d.label} />;
}

function Switch({ on, busy, onChange, label }: { on: boolean; busy: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!on);
      }}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:opacity-60 ${on ? "bg-status-green" : "bg-border"}`}
    >
      {busy ? (
        <Loader2 className="mx-auto size-3 animate-spin text-white" />
      ) : (
        <span className={`inline-block size-4 rounded-full bg-white shadow transition-transform ${on ? "translate-x-[18px]" : "translate-x-0.5"}`} />
      )}
    </button>
  );
}

function adsManagerUrl(accountExternalId: string | undefined, campaignId: string): string {
  const act = (accountExternalId ?? "").replace(/^act_/, "");
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${act}&selected_campaign_ids=${campaignId}`;
}

export function CampaignsTable({
  campaigns,
  currency,
  targetCost,
  accountExternalIds,
}: {
  campaigns: CampaignRow[];
  currency: string;
  targetCost: number | null;
  accountExternalIds: Record<string, string>;
}) {
  const { setStatus, changeBudget, busyId, canEdit } = useAdControls();
  const { labelFor } = useAdsUi();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<"spending" | "active" | "all">("spending");

  const spending = campaigns.filter((c) => c.cur.spend > 0 || c.status === "active");
  const shown = filter === "all" ? campaigns : filter === "active" ? campaigns.filter((c) => c.status === "active") : spending;
  const hiddenCount = campaigns.length - shown.length;

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const th = "px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted whitespace-nowrap";
  const td = "px-2.5 py-3 text-sm tabular-nums whitespace-nowrap";

  return (
    <section className="bg-card rounded-2xl border border-border/50 p-5" aria-label="Campaigns">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Campaigns</h2>
          <p className="text-xs text-text-muted mt-0.5">Tap a row to see its ad sets and ads. The dot shows health: red needs action, amber watch, green fine.</p>
        </div>
        <div className="inline-flex rounded-full border border-border/60 p-0.5 text-xs" role="tablist" aria-label="Filter campaigns">
          {(
            [
              ["spending", `With spend (${spending.length})`],
              ["active", "On"],
              ["all", `All (${campaigns.length})`],
            ] as const
          ).map(([k, l]) => (
            <button
              key={k}
              role="tab"
              aria-selected={filter === k}
              onClick={() => setFilter(k)}
              className={`rounded-full px-3 py-1 font-medium ${filter === k ? "bg-foreground text-background" : "text-text-secondary hover:text-foreground"}`}
            >
              {l}
            </button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center">
          <p className="text-sm text-foreground font-medium">No campaigns {filter === "active" ? "are on" : "spent in this period"}.</p>
          {hiddenCount > 0 && (
            <button onClick={() => setFilter("all")} className="mt-1 text-xs font-medium text-primary-500 hover:underline">
              Show all {campaigns.length}
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden md:block overflow-x-auto rounded-xl border border-border/50">
            <table className="w-full">
              <thead>
                <tr className="border-b border-border/50 bg-sidebar/40">
                  <th className={`text-left ${th} w-8`} />
                  <th className={`text-left ${th}`}>Campaign</th>
                  <th className={`text-left ${th}`}>On</th>
                  <th className={`text-right ${th}`}>Budget</th>
                  <th className={`text-right ${th}`}>Spend</th>
                  <th className={`text-right ${th}`}>Results</th>
                  <th className={`text-right ${th}`}>Cost each</th>
                  <th className={`text-right ${th}`}>Click rate</th>
                  <th className={`hidden 2xl:table-cell text-right ${th}`} title="Average times one person saw an ad per day">
                    Freq.
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => {
                  const id = `${c.adAccountId}:${c.externalId}`;
                  const isOpen = open.has(id);
                  const target: ControlTarget = { adAccountId: c.adAccountId, level: "campaign", externalId: c.externalId, name: c.name };
                  const label = labelFor(c.resultKind);
                  const editable = (c.budgetMode === "daily" || c.budgetMode === "lifetime") && (c.budgetAmount ?? 0) > 0;
                  const cost = c.cur.costPerResult;
                  return (
                    <Fragment key={id}>
                      <tr className="border-b border-border/30 hover:bg-card-hover cursor-pointer" onClick={() => toggle(id)}>
                        <td className="pl-3">
                          <ChevronRight className={`size-4 text-text-muted transition-transform ${isOpen ? "rotate-90" : ""}`} />
                        </td>
                        <td className="px-2.5 py-3 max-w-[220px] 2xl:max-w-[300px]">
                          <div className="flex items-center gap-2">
                            <Health health={c.health} active={c.status === "active"} spend={c.cur.spend} />
                            <span className="truncate text-sm font-medium text-foreground" title={c.name}>
                              {c.name}
                            </span>
                          </div>
                          <p className="ml-[18px] text-[11px] text-text-muted truncate">
                            {label.many} · {c.accountName}
                          </p>
                        </td>
                        <td className="px-3">
                          <Switch
                            on={c.status === "active"}
                            busy={busyId === c.externalId}
                            label={`${c.status === "active" ? "Pause" : "Turn on"} ${c.name}`}
                            onChange={(next) => void setStatus(target, next ? "active" : "paused")}
                          />
                        </td>
                        <td className={`${td} text-right`}>
                          {editable ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void changeBudget(target, c.budgetAmount as number, { mode: c.budgetMode });
                              }}
                              disabled={!canEdit}
                              className="group inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-foreground hover:bg-sidebar disabled:hover:bg-transparent"
                              title={canEdit ? "Change budget" : undefined}
                            >
                              {money(c.budgetAmount as number, currency)}
                              <span className="text-[11px] text-text-muted">{c.budgetMode === "daily" ? "/day" : "total"}</span>
                              {canEdit && <Pencil className="size-3 text-text-muted opacity-0 group-hover:opacity-100" />}
                            </button>
                          ) : (
                            <span className="text-xs text-text-muted" title="Budget is set per ad set. Change it in Ads Manager.">
                              Per ad set
                            </span>
                          )}
                        </td>
                        <td className={`${td} text-right text-foreground`}>{money(c.cur.spend, currency)}</td>
                        <td className={`${td} text-right text-foreground`}>{count(c.cur.results)}</td>
                        <td className={`${td} text-right`}>
                          {cost != null ? (
                            <span className={targetCost && CUSTOMER_KINDS.includes(c.resultKind) ? (cost <= targetCost ? "text-status-green" : "text-status-red") : "text-foreground"}>
                              {money(cost, currency)}
                            </span>
                          ) : (
                            <span className="text-text-muted">-</span>
                          )}
                        </td>
                        <td className={`${td} text-right text-text-secondary`}>{c.cur.linkCtr != null ? pct(c.cur.linkCtr, 2) : "-"}</td>
                        <td className={`hidden 2xl:table-cell ${td} text-right text-text-secondary`}>{c.cur.frequency != null ? c.cur.frequency.toFixed(1) : "-"}</td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-border/30 bg-sidebar/20">
                          <td colSpan={9} className="px-6 py-3">
                            <Expanded c={c} currency={currency} accountExternalId={accountExternalIds[c.adAccountId]} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <ul className="md:hidden space-y-2">
            {shown.map((c) => {
              const target: ControlTarget = { adAccountId: c.adAccountId, level: "campaign", externalId: c.externalId, name: c.name };
              const id = `${c.adAccountId}:${c.externalId}`;
              return (
                <li key={id} className="rounded-xl border border-border/50 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <button onClick={() => toggle(id)} className="flex min-w-0 items-center gap-2 text-left">
                      <Health health={c.health} active={c.status === "active"} spend={c.cur.spend} />
                      <span className="truncate text-sm font-medium text-foreground">{c.name}</span>
                    </button>
                    <Switch
                      on={c.status === "active"}
                      busy={busyId === c.externalId}
                      label={`${c.status === "active" ? "Pause" : "Turn on"} ${c.name}`}
                      onChange={(next) => void setStatus(target, next ? "active" : "paused")}
                    />
                  </div>
                  <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-text-muted">Spend</dt>
                      <dd className="font-medium text-foreground">{money(c.cur.spend, currency)}</dd>
                    </div>
                    <div>
                      <dt className="text-text-muted">{labelFor(c.resultKind).many}</dt>
                      <dd className="font-medium text-foreground">{count(c.cur.results)}</dd>
                    </div>
                    <div>
                      <dt className="text-text-muted">Cost each</dt>
                      <dd className="font-medium text-foreground">{c.cur.costPerResult != null ? money(c.cur.costPerResult, currency) : "-"}</dd>
                    </div>
                  </dl>
                  {open.has(id) && (
                    <div className="mt-3 border-t border-border/40 pt-3">
                      <Expanded c={c} currency={currency} accountExternalId={accountExternalIds[c.adAccountId]} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {hiddenCount > 0 && filter !== "all" && (
            <button onClick={() => setFilter("all")} className="mt-3 text-xs font-medium text-primary-500 hover:underline">
              Show {hiddenCount} with no spend in this period
            </button>
          )}
        </>
      )}
    </section>
  );
}

function Expanded({ c, currency, accountExternalId }: { c: CampaignRow; currency: string; accountExternalId?: string }) {
  const { setStatus, busyId } = useAdControls();
  const { labelFor } = useAdsUi();
  const ads = c.adSets.flatMap((s) => s.ads.map((a) => ({ ...a, adSetName: s.name })));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-text-secondary">
        <span>Link clicks {c.cur.linkClicks != null ? count(c.cur.linkClicks) : "-"}</span>
        <span>Site visits {count(c.cur.landingPageViews)}</span>
        <span>Reach your site {c.cur.landingRate != null ? pct(c.cur.landingRate, 0) : "-"}</span>
        <span>Cost per click {c.cur.cpc != null ? money(c.cur.cpc, currency) : "-"}</span>
        <span>Cost per 1,000 views {c.cur.cpm != null ? money(c.cur.cpm, currency) : "-"}</span>
        <a href={adsManagerUrl(accountExternalId, c.externalId)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-primary-500 hover:underline">
          Open in Ads Manager <ExternalLink className="size-3" />
        </a>
      </div>
      {ads.length === 0 ? (
        <p className="text-xs text-text-muted">No ads synced for this campaign yet.</p>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {ads.map((a) => (
            <li key={a.externalId} className="flex gap-3 rounded-lg border border-border/50 bg-card p-2.5">
              <div className="size-14 shrink-0 overflow-hidden rounded-md bg-sidebar grid place-items-center">
                {a.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.imageUrl} alt="" className="size-full object-cover" loading="lazy" />
                ) : (
                  <ImageOff className="size-4 text-text-muted" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="truncate text-xs font-medium text-foreground" title={a.name}>
                    {a.headline || a.name}
                  </p>
                  <Switch
                    on={a.status === "active"}
                    busy={busyId === a.externalId}
                    label={`${a.status === "active" ? "Pause" : "Turn on"} ad ${a.name}`}
                    onChange={(next) => void setStatus({ adAccountId: c.adAccountId, level: "ad", externalId: a.externalId, name: a.name }, next ? "active" : "paused")}
                  />
                </div>
                <p className="truncate text-[11px] text-text-muted">{a.adSetName}</p>
                <p className="mt-1 text-[11px] text-text-secondary">
                  {money(a.cur.spend, currency)} · {count(a.cur.results)} {labelFor(c.resultKind).many} · CTR {a.cur.linkCtr != null ? pct(a.cur.linkCtr, 2) : "-"}
                  {a.health && <span className="ml-1 font-medium text-status-yellow">· {a.health.title}</span>}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
