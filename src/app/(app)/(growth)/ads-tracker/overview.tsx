"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, BookOpen, ChevronDown, ChevronRight, Info, Lightbulb, Loader2, Plus, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getAdsSummaryAction } from "@/lib/actions/ads-control";
import type { AdsSummary } from "@/lib/ai/ads-coach";
import type { Insight } from "@/lib/ads/insights";
import { count, money, pct, winResultKind, type Deltas, type Metrics, type ResultKind } from "@/lib/ads/metrics";
import type { SetupItem } from "@/lib/services/ads-dashboard";
import { planMoves } from "@/lib/ads/insights";
import { useAdControls, useAdsUi } from "./ads-ui";

// ─── Toolbar ─────────────────────────────────────────────────────────

const monthName = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

export function Toolbar({
  period,
  months,
  accounts,
  accountId,
  canLaunch,
  showPeriod = true,
}: {
  period: string;
  months: string[];
  accounts: Array<{ id: string; name: string; platform: string }>;
  accountId: string | null;
  canLaunch: boolean;
  /** The period only changes numbers on the overview, so other pages hide it. */
  showPeriod?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [pending, start] = useTransition();
  const { openWizard, canEdit, setHelpOpen } = useAdsUi();

  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("month");
    start(() => router.push(`${pathname}?${next.toString()}`, { scroll: false }));
  };

  const select = "h-9 rounded-full border border-border/60 bg-card pl-3 pr-8 text-sm text-foreground appearance-none disabled:opacity-60";

  return (
    <div className="flex items-center gap-2 flex-wrap">
      {accounts.length > 1 && (
        <div className="relative">
          <select aria-label="Ad account" value={accountId ?? ""} disabled={pending} onChange={(e) => set("account", e.target.value || null)} className={select}>
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 size-4 text-text-muted" />
        </div>
      )}
      {showPeriod && (
      <div className="relative">
        <select aria-label="Period" value={period} disabled={pending} onChange={(e) => set("period", e.target.value)} className={select}>
          <option value="last7">Last 7 days</option>
          <option value="last14">Last 14 days</option>
          <option value="last30">Last 30 days</option>
          <optgroup label="By month">
            {months.map((m) => (
              <option key={m} value={m}>
                {monthName.format(new Date(`${m}-01T00:00:00Z`))}
              </option>
            ))}
          </optgroup>
        </select>
        <ChevronDown className="pointer-events-none absolute right-2.5 top-2.5 size-4 text-text-muted" />
      </div>
      )}
      {pending && <Loader2 className="size-4 animate-spin text-text-muted" aria-label="Loading" />}
      <Button size="sm" variant="ghost" onClick={() => setHelpOpen(true)} aria-label="How this page works">
        <BookOpen /> Help
      </Button>
      {canLaunch && (
        <Button size="sm" onClick={() => openWizard()} disabled={!canEdit} title={canEdit ? undefined : "Only owners or admins can launch ads"}>
          <Plus /> New ad
        </Button>
      )}
    </div>
  );
}

// ─── Finish setup ────────────────────────────────────────────────────

/** Finish setup, as a short stacked checklist in the right column. */
export function SetupChecklist({ items }: { items: SetupItem[] }) {
  const { openTab } = useAdsUi();
  const [hidden, setHidden] = useState(false);
  if (items.length === 0 || hidden) return null;
  const rowCls =
    "group flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-card-hover transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500";
  const row = (s: SetupItem) => (
    <>
      <span className="size-4 shrink-0 rounded-full border-2 border-border" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{s.title}</span>
        {s.why && <span className="block text-xs text-text-muted line-clamp-1">{s.why}</span>}
      </span>
      <ChevronRight className="size-4 shrink-0 text-text-muted group-hover:text-foreground" aria-hidden />
    </>
  );
  return (
    <section className="bg-card rounded-2xl border border-border/50 overflow-hidden" aria-label="Finish setup">
      <div className="flex items-center justify-between gap-3 px-4 pt-4 pb-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Finish setup</h2>
          <p className="text-xs text-text-muted">{items.length} left, about a minute each</p>
        </div>
        <button onClick={() => setHidden(true)} className="p-1 rounded-md text-text-muted hover:text-foreground" aria-label="Hide setup for now">
          <X className="size-4" />
        </button>
      </div>
      <ul className="divide-y divide-border/40 border-t border-border/40">
        {items.map((s) => (
          <li key={s.id}>
            {s.href ? (
              <Link href={s.href} className={rowCls}>
                {row(s)}
              </Link>
            ) : (
              <button type="button" className={rowCls} onClick={() => (s.id === "guardrail" ? openTab("guardrails") : openTab("setup", s.id))}>
                {row(s)}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

// ─── Coach + Today's moves ───────────────────────────────────────────

const SEV: Record<Insight["severity"], { label: string; cls: string }> = {
  urgent: { label: "Do now", cls: "bg-status-red/10 text-status-red" },
  warn: { label: "Soon", cls: "bg-status-yellow/15 text-status-yellow" },
  tip: { label: "Tip", cls: "bg-sidebar text-text-secondary" },
};

export function Moves({
  insights,
  period,
  accountId,
  budgets,
  hasAccounts,
}: {
  insights: Insight[];
  period: string;
  accountId: string | null;
  budgets: Record<string, { amount: number; mode: string | null }>;
  hasAccounts: boolean;
}) {
  const { openTab, openWizard } = useAdsUi();
  const { setStatus, changeBudget, busyId } = useAdControls();
  const [summary, setSummary] = useState<AdsSummary | null>(null);
  const [coachError, setCoachError] = useState<string | null>(null);
  const [loading, setLoading] = useState(hasAccounts);
  const [showAll, setShowAll] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  const load = (refresh = false) => {
    setLoading(true);
    setCoachError(null);
    getAdsSummaryAction({ period, accountId, refresh }).then((res) => {
      setLoading(false);
      if (res.success) setSummary(res.summary);
      else setCoachError(res.error);
    });
  };

  useEffect(() => {
    if (hasAccounts) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, accountId, hasAccounts]);

  const { moves, notes } = planMoves(insights);
  const visible = moves.filter((i) => !dismissed.has(i.id));
  const list = showAll ? visible : visible.slice(0, 3);

  const act = (i: Insight) => {
    const t = i.action.target;
    switch (i.action.kind) {
      case "pause":
        if (t) void setStatus({ ...t }, "paused", { source: "insight" });
        return;
      case "budget": {
        const b = t ? budgets[t.externalId] : undefined;
        if (t && b) void changeBudget({ ...t }, b.amount, { pct: i.action.budgetPct, source: "insight", mode: b.mode });
        else openTab("setup");
        return;
      }
      case "setup_tracking":
        return openTab("setup", "tracking");
      case "match_utm":
        return openTab("setup", "orders");
      case "open_settings":
        return openTab("setup", "target");
      case "critic":
        return openTab("critic");
      case "new_ad":
      case "new_creative":
        return openWizard({ brief: t ? `A fresh ad to replace "${t.name}".` : "" });
      case "learn":
        return;
    }
  };

  return (
    <>
    <section className="bg-card rounded-2xl border border-border/50 p-4" aria-label="Today's moves">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">Today&apos;s moves</h2>
          {loading ? (
            <div className="mt-2 space-y-1.5" aria-busy="true">
              <div className="h-3.5 w-56 max-w-full rounded bg-sidebar animate-pulse" />
              <div className="h-3 w-64 max-w-full rounded bg-sidebar animate-pulse" />
            </div>
          ) : summary ? (
            <>
              <p className="mt-1 text-sm font-medium text-foreground text-pretty">{summary.headline}</p>
              <p className="text-xs text-text-secondary mt-1 text-pretty">{summary.summary}</p>
            </>
          ) : (
            <p className="mt-1 text-xs text-text-secondary">
              {coachError ?? (visible.length ? "Here is what to do first." : "Nothing needs you right now.")}
            </p>
          )}
        </div>
        {hasAccounts && (
          <button onClick={() => load(true)} disabled={loading} className="-mr-1 p-1.5 rounded-md text-text-muted hover:text-foreground disabled:opacity-50" aria-label="Refresh the coach">
            <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        )}
      </div>

      {visible.length > 0 && (
        <ul className="mt-3 space-y-2">
          {list.map((i) => (
            <li key={i.id} className="rounded-xl border border-border/50 p-3">
              <div className="flex items-start justify-between gap-2">
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${SEV[i.severity].cls}`}>{SEV[i.severity].label}</span>
                <button
                  onClick={() => setDismissed((d) => new Set(d).add(i.id))}
                  className="-mr-1 -mt-1 p-1 rounded-md text-text-muted opacity-60 hover:opacity-100 hover:text-foreground"
                  aria-label={`Dismiss: ${i.title}`}
                  title="Hide for now"
                >
                  <X className="size-3.5" />
                </button>
              </div>
              <p className="mt-1.5 text-sm font-medium text-foreground">{i.title}</p>
              <p className="text-xs text-text-secondary mt-0.5">{i.why}</p>
              {i.also.length > 0 && (
                <p className="text-xs text-text-secondary mt-1">
                  Same for {i.also.slice(0, 3).join(", ")}
                  {i.also.length > 3 && ` and ${i.also.length - 3} more`}.
                </p>
              )}
              <p className="text-xs text-foreground/80 mt-1">
                <span className="font-medium">Fix:</span> {i.fix}
              </p>
              <Button
                size="xs"
                className="mt-2.5"
                variant={i.severity === "urgent" ? "default" : "outline"}
                onClick={() => act(i)}
                disabled={!!i.action.target && busyId === i.action.target.externalId}
              >
                {busyId && i.action.target?.externalId === busyId ? <Loader2 className="animate-spin" /> : null}
                {i.action.label}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {visible.length > 3 && (
        <button onClick={() => setShowAll((v) => !v)} className="mt-2 text-xs font-medium text-primary-500 hover:underline">
          {showAll ? "Show fewer" : `Show ${visible.length - 3} more`}
        </button>
      )}
      {notes.length > 0 && (
        <details className="mt-3 border-t border-border/40 pt-2.5 text-xs">
          <summary className="cursor-pointer font-medium text-text-secondary hover:text-foreground">Good to know ({notes.length})</summary>
          <ul className="mt-2 space-y-2">
            {notes.map((n) => (
              <li key={n.id}>
                <p className="font-medium text-foreground">{n.title}</p>
                <p className="text-text-secondary">{n.why}</p>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>

    {summary && summary.ideas.length > 0 && (
      <section className="bg-card rounded-2xl border border-border/50 p-4" aria-label="Ad ideas">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Lightbulb className="size-4 text-status-yellow" aria-hidden /> Ad ideas for you
        </h2>
        <ul className="mt-2 divide-y divide-border/40">
          {summary.ideas.map((idea) => (
            <li key={idea} className="py-2.5 first:pt-1 last:pb-0">
              <p className="text-xs text-text-secondary text-pretty">{idea}</p>
              <button onClick={() => openWizard({ brief: idea })} className="mt-1 text-xs font-medium text-primary-500 hover:underline">
                Make this ad
              </button>
            </li>
          ))}
        </ul>
      </section>
    )}
    </>
  );
}

// ─── KPI tiles ───────────────────────────────────────────────────────

function DeltaBadge({ value, goodWhen }: { value: number | null; goodWhen: "up" | "down" | "none" }) {
  if (value == null || Math.abs(value) < 0.5) return <span className="text-[11px] text-text-muted">No change</span>;
  const up = value > 0;
  const good = goodWhen === "none" ? null : (goodWhen === "up") === up;
  const cls = good == null ? "text-text-secondary" : good ? "text-status-green" : "text-status-red";
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={`inline-flex items-center gap-0.5 text-[11px] font-medium ${cls}`}>
      <Icon className="size-3" />
      {pct(Math.abs(value), 0)} <span className="font-normal text-text-muted">vs last period</span>
    </span>
  );
}

function Tile({
  label,
  value,
  muted,
  delta,
  goodWhen,
  help,
  sub,
}: {
  label: string;
  value: string;
  muted?: boolean;
  delta: number | null;
  goodWhen: "up" | "down" | "none";
  help: string;
  sub?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/50 bg-card p-3.5">
      <div className="flex items-center gap-1">
        <p className="text-text-secondary text-[11px]">{label}</p>
        <span className="group relative inline-flex">
          <Info className="size-3 text-text-muted" aria-hidden />
          <span className="sr-only">{help}</span>
          <span
            role="tooltip"
            className="pointer-events-none absolute left-1/2 top-5 z-20 w-56 -translate-x-1/2 rounded-lg border border-border bg-card p-2.5 text-xs leading-snug text-foreground opacity-0 shadow-lg transition-opacity group-hover:opacity-100"
          >
            {help}
          </span>
        </span>
      </div>
      <p className={`font-bold mt-1 tabular-nums whitespace-nowrap ${muted ? "text-lg text-text-muted" : "text-xl text-foreground"}`}>{value}</p>
      <div className="mt-1 min-h-4">{sub ?? <DeltaBadge value={delta} goodWhen={goodWhen} />}</div>
    </div>
  );
}

export function KpiTiles({
  kpis,
  deltas,
  currency,
  resultKind,
  mixed,
  targetCost,
  hasPixel,
}: {
  kpis: Metrics;
  deltas: Deltas;
  currency: string;
  resultKind: ResultKind;
  mixed: boolean;
  targetCost: number | null;
  hasPixel: boolean;
}) {
  const { openTab, labelFor, playbook } = useAdsUi();
  const label = labelFor(resultKind);
  const salesBlind = resultKind === winResultKind(playbook.win.kind) && resultKind !== "conversation" && !hasPixel && kpis.results === 0;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Tile label="Spend" value={money(kpis.spend, currency)} delta={deltas.spend} goodWhen="none" help="What Meta charged for this period, in your account currency." />
      <Tile
        label={label.many.charAt(0).toUpperCase() + label.many.slice(1)}
        value={salesBlind ? "Not tracked" : count(kpis.results)}
        muted={salesBlind}
        delta={deltas.results}
        goodWhen="up"
        help={`What your ads are set to get, and what each one cost. ${mixed ? `Counted for campaigns aiming at ${label.many}. ` : ""}${targetCost ? `Your target is ${money(targetCost, currency)} each. ` : "Set a target cost in Setup so Pulse can judge it. "}${playbook.win.plural.charAt(0).toUpperCase() + playbook.win.plural.slice(1)} from your site only show once the Meta pixel is connected.`}
        sub={
          salesBlind ? (
            <button onClick={() => openTab("setup", "tracking")} className="text-[11px] font-medium text-primary-500 hover:underline">
              Connect the pixel
            </button>
          ) : kpis.costPerResult != null ? (
            <span className="text-[11px] text-text-secondary">
              {money(kpis.costPerResult, currency)} each
              {targetCost ? (
                <span className={`font-medium ${kpis.costPerResult <= targetCost ? "text-status-green" : "text-status-red"}`}>
                  {" "}· {kpis.costPerResult <= targetCost ? "under" : "over"} target
                </span>
              ) : null}
            </span>
          ) : undefined
        }
      />
      <Tile
        label="Link click rate"
        value={kpis.linkCtr != null ? pct(kpis.linkCtr, 2) : "Not yet"}
        muted={kpis.linkCtr == null}
        delta={deltas.linkCtr}
        goodWhen="up"
        help="Share of people who saw an ad and tapped your link. 1% or more is healthy. Below 0.8% usually means a weak first line or image."
      />
      <Tile
        label="Reach your site"
        value={kpis.landingRate != null ? pct(kpis.landingRate, 0) : kpis.cpm != null ? money(kpis.cpm, currency) : "Not yet"}
        muted={kpis.landingRate == null && kpis.cpm == null}
        delta={kpis.landingRate != null ? deltas.landingRate : deltas.cpm}
        goodWhen={kpis.landingRate != null ? "up" : "down"}
        help={
          kpis.landingRate != null
            ? "Of the people who tapped your link, how many waited for the page to load. 70% or more is good. Low means a slow page."
            : "Cost per 1,000 views (CPM). Rising CPM means the audience is getting pricier."
        }
        sub={
          kpis.landingRate != null && kpis.landingRate < 60 ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-status-red">
              <AlertTriangle className="size-3" /> Most clicks are lost
            </span>
          ) : undefined
        }
      />
    </div>
  );
}
