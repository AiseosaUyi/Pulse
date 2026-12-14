"use client";

// Campaigns list. By default it shows what matters now: campaigns that are
// on, that spent in the period, or that Pulse launched in the last 14 days
// (marked New, so a fresh paused launch is easy to find). A row opens the
// campaign panel with its ad sets, ads, coach view and change log.

import { useCallback, useState } from "react";
import { Pencil } from "lucide-react";
import { count, money, pct } from "@/lib/ads/metrics";
import type { CampaignRow, ChangeLogRow } from "@/lib/services/ads-dashboard";
import { CUSTOMER_KINDS, type Insight } from "@/lib/ads/insights";
import { useAdControls, useAdsUi, type ControlTarget } from "./ads-ui";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { CampaignPanel } from "./campaign-panel";
import { healthOf, HealthLabel, Switch } from "./controls";

function NewBadge() {
  return <span className="shrink-0 rounded-full bg-primary-50 px-1.5 py-0.5 text-[10px] font-semibold text-primary-500">New</span>;
}

export function CampaignsTable({
  campaigns,
  currency,
  targetCost,
  accountExternalIds,
  insights = [],
  changes = [],
}: {
  campaigns: CampaignRow[];
  currency: string;
  targetCost: number | null;
  accountExternalIds: Record<string, string>;
  insights?: Insight[];
  changes?: ChangeLogRow[];
}) {
  const { setStatus, changeBudget, busyId, canEdit } = useAdControls();
  const { labelFor } = useAdsUi();
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"live" | "all">("live");
  const close = useCallback(() => setSelected(null), []);

  const keyOf = (c: CampaignRow) => `${c.adAccountId}:${c.externalId}`;
  const live = campaigns.filter((c) => c.status === "active" || c.cur.spend > 0 || !!c.launchedAt);
  const shown = filter === "all" ? campaigns : live;
  const hiddenCount = campaigns.length - shown.length;
  const open = campaigns.find((c) => keyOf(c) === selected) ?? null;

  const th = "px-2.5 py-2 text-[11px] font-semibold text-text-muted whitespace-nowrap";
  const td = "px-2.5 py-3 text-sm tabular-nums whitespace-nowrap";

  const toggleFor = (c: CampaignRow) => {
    const target: ControlTarget = { adAccountId: c.adAccountId, level: "campaign", externalId: c.externalId, name: c.name };
    return (
      <Switch
        on={c.status === "active"}
        busy={busyId === c.externalId}
        disabled={!canEdit}
        label={`${c.status === "active" ? "Pause" : "Turn on"} ${c.name}`}
        onChange={(next) => void setStatus(target, next ? "active" : "paused")}
      />
    );
  };

  return (
    <section className="bg-card rounded-2xl border border-border/50 p-5" aria-labelledby="campaigns-h">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <div>
          <h2 id="campaigns-h" className="text-sm font-semibold text-foreground">
            Campaigns
          </h2>
          <p className="text-xs text-text-muted mt-0.5">Open one to see its ad sets and ads, turn them on or off, and change the budget.</p>
        </div>
        <SegmentedControl
          label="Filter campaigns"
          value={filter}
          onChange={setFilter}
          options={[
            { key: "live", label: "Live and new", count: live.length },
            { key: "all", label: "All", count: campaigns.length },
          ]}
        />
      </div>

      {shown.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center">
          <p className="text-sm text-foreground font-medium">No campaign is on or spent money in this period.</p>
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
              <caption className="sr-only">Campaigns, with their spend and results in this period</caption>
              <thead>
                <tr className="border-b border-border/50 bg-sidebar/40">
                  <th scope="col" className={`text-left ${th}`}>Campaign</th>
                  <th scope="col" className={`text-left ${th}`}>On</th>
                  <th scope="col" className={`text-right ${th}`}>Budget</th>
                  <th scope="col" className={`text-right ${th}`}>Spend</th>
                  <th scope="col" className={`text-right ${th}`}>Results</th>
                  <th scope="col" className={`text-right ${th}`}>Cost each</th>
                  <th scope="col" className={`text-right ${th}`}>Click rate</th>
                  <th scope="col" className={`hidden 2xl:table-cell text-right ${th}`} title="Average times one person saw an ad">
                    Freq.
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((c) => {
                  const target: ControlTarget = { adAccountId: c.adAccountId, level: "campaign", externalId: c.externalId, name: c.name };
                  const editable = (c.budgetMode === "daily" || c.budgetMode === "lifetime") && (c.budgetAmount ?? 0) > 0;
                  const cost = c.cur.costPerResult;
                  const h = healthOf(c);
                  return (
                    <tr key={keyOf(c)} className="border-b border-border/30 last:border-0 hover:bg-card-hover cursor-pointer" onClick={() => setSelected(keyOf(c))}>
                      <td className="px-3 py-2.5 max-w-[240px] 2xl:max-w-[320px]">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelected(keyOf(c));
                            }}
                            className="truncate text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-primary-500"
                            title={c.name}
                          >
                            {c.name}
                          </button>
                          {c.launchedAt && <NewBadge />}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
                          <HealthLabel h={h} />
                          <span aria-hidden>·</span>
                          <span className="truncate">{labelFor(c.resultKind).many}</span>
                        </div>
                      </td>
                      <td className="px-3">{toggleFor(c)}</td>
                      <td className={`${td} text-right`}>
                        {editable ? (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void changeBudget(target, c.budgetAmount as number, { mode: c.budgetMode });
                            }}
                            disabled={!canEdit}
                            className="group inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-foreground hover:bg-sidebar disabled:hover:bg-transparent"
                            aria-label={`Change budget of ${c.name}, now ${money(c.budgetAmount as number, currency)} ${c.budgetMode === "daily" ? "a day" : "in total"}`}
                          >
                            {money(c.budgetAmount as number, currency)}
                            <span className="text-[11px] text-text-muted">{c.budgetMode === "daily" ? "/day" : "total"}</span>
                            {canEdit && <Pencil className="size-3 text-text-muted opacity-0 group-hover:opacity-100" aria-hidden />}
                          </button>
                        ) : (
                          <span className="text-xs text-text-muted" title="Budget is set per ad set. Open the campaign to see it.">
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
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Phone cards */}
          <ul className="md:hidden space-y-2">
            {shown.map((c) => (
              <li key={keyOf(c)} className="rounded-xl border border-border/50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <button onClick={() => setSelected(keyOf(c))} className="min-w-0 text-left">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-foreground">{c.name}</span>
                      {c.launchedAt && <NewBadge />}
                    </span>
                    <HealthLabel h={healthOf(c)} />
                  </button>
                  {toggleFor(c)}
                </div>
                <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <dt className="text-text-muted">Spend</dt>
                    <dd className="font-medium text-foreground">{money(c.cur.spend, currency)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted first-letter:uppercase">{labelFor(c.resultKind).many}</dt>
                    <dd className="font-medium text-foreground">{count(c.cur.results)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">Cost each</dt>
                    <dd className="font-medium text-foreground">{c.cur.costPerResult != null ? money(c.cur.costPerResult, currency) : "-"}</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>

          {hiddenCount > 0 && filter !== "all" && (
            <button onClick={() => setFilter("all")} className="mt-3 text-xs font-medium text-primary-500 hover:underline">
              Show {hiddenCount} more that are off with no spend
            </button>
          )}
        </>
      )}

      {open && (
        <CampaignPanel
          c={open}
          currency={currency}
          accountExternalId={accountExternalIds[open.adAccountId]}
          insights={insights}
          changes={changes}
          onClose={close}
        />
      )}
    </section>
  );
}
