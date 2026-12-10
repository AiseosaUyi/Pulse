// Spend by month: a period picker (calendar month, or the trailing 30 days)
// showing totals and a per-campaign table, plus a 12-month bar list of
// spend. The choice is kept in the URL as ?month=YYYY-MM (or ?month=last30).
// Data: src/lib/services/ad-monthly-spend.ts, the same service behind
// GET /api/v1/ads/monthly and the pulse_ad_monthly MCP tool.

import Link from "next/link";
import { getAdMonthlySpend, getAdSpendLastDays } from "@/lib/services/ad-monthly-spend";
import { isMonthKey, type AdCampaignMonthSpend } from "@/lib/ads/monthly-spend";
import { formatCurrency } from "@/lib/utils/format";
import { MonthPicker } from "./month-picker";

export const LAST_30_DAYS = "last30";

const monthLong = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const intFmt = new Intl.NumberFormat("en-NG");

function monthDate(key: string): Date {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1));
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl p-3 border border-border/50 bg-sidebar/30">
      <p className="text-text-secondary text-[11px] uppercase tracking-wide">{label}</p>
      <p className="text-lg font-bold mt-0.5 text-foreground">{value}</p>
    </div>
  );
}

function CampaignTable({ campaigns, currency }: { campaigns: AdCampaignMonthSpend[]; currency: string }) {
  if (campaigns.length === 0) {
    return <p className="text-sm text-text-muted">No campaign spend in this period.</p>;
  }
  const th = "px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-text-muted";
  return (
    <div className="overflow-x-auto -mx-5 md:mx-0">
      <div className="rounded-xl border border-border/50 overflow-hidden min-w-[720px] md:min-w-0">
        <table className="w-full">
          <thead>
            <tr className="border-b border-border/50 bg-sidebar/40">
              <th className={`text-left ${th}`}>Campaign</th>
              <th className={`text-left ${th}`}>Account</th>
              <th className={`text-right ${th}`}>Spend</th>
              <th className={`text-right ${th}`}>Impressions</th>
              <th className={`text-right ${th}`}>Clicks</th>
              <th className={`text-right ${th}`}>Results</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={`${c.accountName}-${c.externalId}`} className="border-b border-border/30 last:border-0 hover:bg-card-hover transition-colors">
                <td className="px-4 py-3 text-sm text-foreground font-medium">{c.name}</td>
                <td className="px-4 py-3 text-sm text-text-secondary">{c.accountName}</td>
                <td className="px-4 py-3 text-sm text-foreground text-right">{formatCurrency(c.spend, currency)}</td>
                <td className="px-4 py-3 text-sm text-text-secondary text-right">{intFmt.format(c.impressions)}</td>
                <td className="px-4 py-3 text-sm text-text-secondary text-right">{intFmt.format(c.clicks)}</td>
                <td className="px-4 py-3 text-sm text-text-secondary text-right">{intFmt.format(c.results)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export async function MonthlySpendSection({ tenantSlug, month }: { tenantSlug: string; month?: string }) {
  const monthly = await getAdMonthlySpend(tenantSlug, 12);
  const currency = monthly.currency;
  const currentMonth = monthly.months[0].month;
  const isLast30 = month === LAST_30_DAYS;
  const selected = !isLast30 && isMonthKey(month) && monthly.months.some((m) => m.month === month) ? month : currentMonth;

  const period = isLast30
    ? (await getAdSpendLastDays(tenantSlug, 30)).period
    : monthly.months.find((m) => m.month === selected)!;

  const options = [
    ...monthly.months.map((m) => ({ value: m.month, label: m.month === currentMonth ? `${monthLong.format(monthDate(m.month))} (this month)` : monthLong.format(monthDate(m.month)) })),
    { value: LAST_30_DAYS, label: "Last 30 days" },
  ];
  const maxSpend = Math.max(0, ...monthly.months.map((m) => m.spend));
  const totalSpend = monthly.months.reduce((s, m) => s + m.spend, 0);

  return (
    <section className="bg-card rounded-2xl border border-border/50 p-5">
      <div className="flex items-start justify-between mb-4 gap-3 flex-wrap">
        <div>
          <h2 className="text-sm font-semibold text-foreground">Spend by month</h2>
          <p className="text-xs text-text-muted mt-1">
            {isLast30 ? "Last 30 days" : monthLong.format(monthDate(selected))} · campaign level, in account currency. Results are the
            conversions the platform reports.
          </p>
        </div>
        <MonthPicker value={isLast30 ? LAST_30_DAYS : selected} options={options} />
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Stat label="Spend" value={formatCurrency(period.spend, currency)} />
        <Stat label="Impressions" value={intFmt.format(period.impressions)} />
        <Stat label="Clicks" value={intFmt.format(period.clicks)} />
        <Stat label="Results" value={intFmt.format(period.results)} />
      </div>

      <CampaignTable campaigns={period.campaigns} currency={currency} />

      <div className="mt-6">
        <div className="flex items-baseline justify-between gap-2 mb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">Last 12 months</h3>
          <p className="text-xs text-text-muted">Total {formatCurrency(totalSpend, currency)}</p>
        </div>
        <ul className="space-y-1">
          {monthly.months.map((m) => {
            const pct = maxSpend > 0 ? (m.spend / maxSpend) * 100 : 0;
            const active = !isLast30 && m.month === selected;
            return (
              <li key={m.month}>
                <Link
                  href={`/ads-tracker?month=${m.month}`}
                  scroll={false}
                  aria-current={active ? "true" : undefined}
                  className={`grid grid-cols-[72px_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-card-hover ${active ? "bg-primary-50" : ""}`}
                >
                  <span className={`text-xs ${active ? "font-semibold text-foreground" : "text-text-secondary"}`}>{monthShort.format(monthDate(m.month))}</span>
                  <span className="h-2.5 rounded-full bg-sidebar/60 overflow-hidden">
                    <span className="block h-full rounded-full bg-primary-500" style={{ width: `${m.spend > 0 ? Math.max(pct, 1) : 0}%` }} />
                  </span>
                  <span className="text-xs text-foreground tabular-nums text-right min-w-[88px]">{formatCurrency(m.spend, currency)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
