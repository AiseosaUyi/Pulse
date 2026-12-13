"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { count, money } from "@/lib/ads/metrics";
import type { DailyPoint } from "@/lib/services/ads-dashboard";

const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const monthFmt = new Intl.DateTimeFormat("en-GB", { month: "short", timeZone: "UTC" });

export function Trend({
  daily,
  monthly,
  currency,
  resultLabel,
  periodLabel,
}: {
  daily: DailyPoint[];
  monthly: { month: string; spend: number }[];
  currency: string;
  resultLabel: string;
  periodLabel: string;
}) {
  const [view, setView] = useState<"daily" | "monthly">("daily");
  const [hover, setHover] = useState<number | null>(null);
  const router = useRouter();

  const bars =
    view === "daily"
      ? daily.map((d) => ({ key: d.date, label: dayFmt.format(new Date(`${d.date}T00:00:00Z`)), spend: d.spend, results: d.results, href: null as string | null }))
      : monthly.map((m) => ({ key: m.month, label: monthFmt.format(new Date(`${m.month}-01T00:00:00Z`)), spend: m.spend, results: null as number | null, href: `?period=${m.month}` }));
  const max = Math.max(1, ...bars.map((b) => b.spend));
  const maxRes = Math.max(1, ...bars.map((b) => b.results ?? 0));
  const total = bars.reduce((s, b) => s + b.spend, 0);
  const h = hover != null ? bars[hover] : null;

  return (
    <section className="bg-card rounded-2xl border border-border/50 p-5" aria-label="Spend over time">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Spend over time</h2>
          <p className="text-xs text-text-muted mt-0.5">
            {h
              ? `${h.label}: ${money(h.spend, currency)}${h.results != null ? ` · ${count(h.results)} ${resultLabel}` : ""}`
              : view === "daily"
                ? `${periodLabel} · ${money(total, currency)}. The line shows ${resultLabel}.`
                : `Last 12 months · ${money(total, currency)}. Tap a month to open it.`}
          </p>
        </div>
        <div className="inline-flex rounded-full border border-border/60 p-0.5 text-xs" role="tablist">
          {(["daily", "monthly"] as const).map((v) => (
            <button
              key={v}
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={`rounded-full px-3 py-1 font-medium ${view === v ? "bg-primary-500 text-white" : "text-text-secondary hover:text-foreground"}`}
            >
              {v === "daily" ? "Daily" : "Monthly"}
            </button>
          ))}
        </div>
      </div>

      {total === 0 ? (
        <p className="mt-6 mb-2 text-sm text-text-muted">No spend in this period.</p>
      ) : (
        <div className="mt-4">
          <div className="relative flex h-36 items-end gap-[3px]" onMouseLeave={() => setHover(null)}>
            {bars.map((b, i) => (
              <button
                key={b.key}
                type="button"
                onMouseEnter={() => setHover(i)}
                onFocus={() => setHover(i)}
                onClick={() => b.href && router.push(b.href, { scroll: false })}
                className={`group relative flex-1 max-w-16 h-full flex items-end ${b.href ? "cursor-pointer" : "cursor-default"}`}
                aria-label={`${b.label}: ${money(b.spend, currency)}`}
              >
                <span
                  className={`block w-full rounded-t-md transition-colors ${hover === i ? "bg-primary-600" : "bg-primary-500/80"}`}
                  style={{ height: `${b.spend > 0 ? Math.max(3, (b.spend / max) * 100) : 0}%` }}
                />
                {b.results != null && b.results > 0 && (
                  <span
                    className="absolute left-1/2 size-2 -translate-x-1/2 rounded-full border-2 border-card bg-status-green"
                    style={{ bottom: `calc(${(b.results / maxRes) * 100}% - 4px)` }}
                    aria-hidden
                  />
                )}
              </button>
            ))}
          </div>
          <div className="mt-1.5 flex justify-between text-[10px] text-text-muted">
            <span>{bars[0]?.label}</span>
            {bars.length > 2 && <span>{bars[Math.floor(bars.length / 2)]?.label}</span>}
            <span>{bars[bars.length - 1]?.label}</span>
          </div>
        </div>
      )}
    </section>
  );
}
