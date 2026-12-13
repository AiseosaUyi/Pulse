// Budget guardrails driven by each tenant's ads playbook. Pure decisions:
// numbers in, a decision out. No DB, no network, no clock (callers pass
// times). The cron side lives in src/lib/services/ad-guardrails.ts.
// Tested in tests/unit/ad-guardrails.test.ts.
//
// Two checks:
//   1. Break-even, for every active campaign over a rolling window:
//      spend >= noWinSpendMultiple x target cost with no win, or cost per
//      win above maxCostMultiple x target cost once enough has been spent.
//   2. Launch watch, for campaigns Pulse launched, during watchHours:
//      no link clicks after a meaningful spend, or cost per click far above
//      the account's own median.
//
// Nothing here knows which tenant it is judging. Thresholds come from the
// playbook and the business numbers.

import { autoPauseEnabled, type Playbook, type WinKind } from "@/lib/ads/playbook";
import { computeMetrics, type InsightRow, type ResultKind } from "@/lib/ads/metrics";

/** Days of spend and wins the break-even check looks at. */
export const GUARDRAIL_WINDOW_DAYS = 7;
/** Launch watch: "meaningful spend" before zero clicks counts, as a share of the target cost. */
export const LAUNCH_NO_CLICK_SPEND_SHARE = 0.5;
/** Launch watch without a target cost: meaningful spend is this many median clicks' worth. */
export const LAUNCH_NO_CLICK_MEDIAN_CLICKS = 20;
/** Launch watch: cost per click above this multiple of the account median is flagged. */
export const LAUNCH_CPC_MULTIPLE = 3;
/** Launch watch: clicks needed before a cost per click is judged. */
export const LAUNCH_MIN_CLICKS = 5;
/** Campaigns with fewer link clicks than this are left out of the account median. */
export const MEDIAN_MIN_CLICKS = 20;

export type GuardrailKind = "no_wins" | "cost_too_high";
export type LaunchWatchKind = "launch_no_clicks" | "launch_high_cpc";

export type BreakEvenDecision =
  | { kind: "ok"; reason: string }
  | { kind: "skip"; reason: string }
  | { kind: GuardrailKind; reason: string; spend: number; wins: number; costPerWin: number | null; limit: number };

/** Whether wins are counted from Pulse orders (the orders webhook) or from what Meta reports. */
export function winsFromOrders(winSource: Playbook["winSource"]): boolean {
  return winSource === "orders_webhook" || winSource === "both";
}

/**
 * Wins for a campaign. Orders when the playbook counts them; with "both",
 * the larger of orders and Meta-reported wins (the same sale can be counted
 * by both, so they are never added).
 */
export function pickWins(winSource: Playbook["winSource"], orderWins: number, metaWins: number): number {
  if (winSource === "both") return Math.max(orderWins, metaWins);
  return winsFromOrders(winSource) ? orderWins : metaWins;
}

/** Objectives whose results are not wins (awareness, engagement): the break-even check skips them. */
export function judgedOnWins(objective: string | null | undefined): boolean {
  const o = (objective ?? "").toUpperCase();
  if (!o) return true;
  return !(o.includes("AWARENESS") || o === "REACH" || o === "BRAND_AWARENESS" || o.includes("ENGAGEMENT") || o === "POST_ENGAGEMENT" || o === "PAGE_LIKES" || o === "VIDEO_VIEWS");
}

const SIGNUP_ACTIONS = ["offsite_conversion.fb_pixel_complete_registration", "complete_registration", "omni_complete_registration"];
const RESULT_KIND_FOR_WIN: Record<Exclude<WinKind, "signup">, ResultKind> = {
  purchase: "purchase",
  ticket: "purchase",
  lead: "lead",
  chat: "conversation",
};

/** Wins Meta reported for the win kind, from daily insight rows. */
export function metaReportedWins(rows: InsightRow[], kind: WinKind): number {
  if (kind !== "signup") return computeMetrics(rows, RESULT_KIND_FOR_WIN[kind]).results;
  let total = 0;
  for (const r of rows) {
    for (const t of SIGNUP_ACTIONS) {
      const hit = r.actions.find((a) => a.actionType === t);
      if (hit && hit.value > 0) {
        total += hit.value;
        break;
      }
    }
  }
  return total;
}

export function breakEvenDecision(input: {
  spend: number;
  wins: number;
  targetCost: number | null;
  guardrails: Pick<Playbook["guardrails"], "maxCostMultiple" | "noWinSpendMultiple">;
}): BreakEvenDecision {
  const { spend, wins, targetCost, guardrails } = input;
  if (!targetCost || targetCost <= 0) return { kind: "skip", reason: "no target cost set" };
  const noWinLimit = guardrails.noWinSpendMultiple * targetCost;
  if (wins <= 0) {
    if (spend >= noWinLimit) return { kind: "no_wins", reason: "spent past the no-win limit with no win", spend, wins: 0, costPerWin: null, limit: noWinLimit };
    return { kind: "ok", reason: "no win yet, still under the no-win limit" };
  }
  // A cost per win from one or two lucky or unlucky sales is noise until
  // the campaign has spent at least as much as the no-win limit.
  if (spend < noWinLimit) return { kind: "ok", reason: "not enough spend to judge cost per win" };
  const costPerWin = spend / wins;
  const costLimit = guardrails.maxCostMultiple * targetCost;
  if (costPerWin > costLimit) return { kind: "cost_too_high", reason: "cost per win above the limit", spend, wins, costPerWin, limit: costLimit };
  return { kind: "ok", reason: "cost per win within the limit" };
}

export type LaunchWatchDecision =
  | { kind: "ok"; reason: string }
  | { kind: "skip"; reason: string }
  | { kind: LaunchWatchKind; reason: string; spend: number; linkClicks: number; cpc: number | null; limit: number };

export function launchWatchDecision(input: {
  hoursSinceLaunch: number;
  watchHours: number;
  spend: number;
  linkClicks: number;
  accountMedianCpc: number | null;
  targetCost: number | null;
}): LaunchWatchDecision {
  const { hoursSinceLaunch, watchHours, spend, linkClicks, accountMedianCpc, targetCost } = input;
  if (hoursSinceLaunch < 0 || hoursSinceLaunch > watchHours) return { kind: "skip", reason: "outside the watch window" };

  const meaningfulSpend =
    targetCost && targetCost > 0
      ? LAUNCH_NO_CLICK_SPEND_SHARE * targetCost
      : accountMedianCpc && accountMedianCpc > 0
        ? LAUNCH_NO_CLICK_MEDIAN_CLICKS * accountMedianCpc
        : null;

  if (linkClicks <= 0) {
    if (meaningfulSpend != null && spend >= meaningfulSpend) {
      return { kind: "launch_no_clicks", reason: "no link clicks after a meaningful spend", spend, linkClicks: 0, cpc: null, limit: meaningfulSpend };
    }
    return { kind: "ok", reason: "no clicks yet, spend still small" };
  }

  if (!accountMedianCpc || accountMedianCpc <= 0) return { kind: "ok", reason: "no account median cost per click to compare with" };
  if (linkClicks < LAUNCH_MIN_CLICKS) return { kind: "ok", reason: "too few clicks to judge cost per click" };
  const cpc = spend / linkClicks;
  const limit = LAUNCH_CPC_MULTIPLE * accountMedianCpc;
  if (cpc > limit) return { kind: "launch_high_cpc", reason: "cost per click far above the account median", spend, linkClicks, cpc, limit };
  return { kind: "ok", reason: "cost per click in line with the account" };
}

export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Median cost per link click across an account's campaigns with enough clicks. */
export function accountMedianCpc(campaigns: Array<{ spend: number; linkClicks: number }>): number | null {
  return median(campaigns.filter((c) => c.linkClicks >= MEDIAN_MIN_CLICKS && c.spend > 0).map((c) => c.spend / c.linkClicks));
}

/** Only alerts the tenant opted into ever pause anything; launch watch only alerts. */
export function shouldAutoPause(playbook: Playbook, decision: { kind: string }): boolean {
  return autoPauseEnabled(playbook) && (decision.kind === "no_wins" || decision.kind === "cost_too_high");
}

const money = (n: number, currency: string) => `${currency} ${Math.round(n).toLocaleString("en-US")}`;

/** Alert text in the tenant's own win wording. No dashes. */
export function guardrailMessage(
  decision: Extract<BreakEvenDecision, { kind: GuardrailKind }> | Extract<LaunchWatchDecision, { kind: LaunchWatchKind }>,
  ctx: { campaignName: string; currency: string; win: Playbook["win"]; windowDays: number; paused: boolean }
): string {
  const name = `"${ctx.campaignName}"`;
  const tail = ctx.paused ? " Pulse paused it, as your playbook allows." : "";
  switch (decision.kind) {
    case "no_wins":
      return `${name} spent ${money(decision.spend, ctx.currency)} in the last ${ctx.windowDays} days with no ${ctx.win.plural}. That is past your limit of ${money(decision.limit, ctx.currency)} with nothing to show.${tail}`;
    case "cost_too_high":
      return `${name} is paying ${money(decision.costPerWin ?? 0, ctx.currency)} per ${ctx.win.singular} over the last ${ctx.windowDays} days (${decision.wins} ${decision.wins === 1 ? ctx.win.singular : ctx.win.plural} for ${money(decision.spend, ctx.currency)}). Your limit is ${money(decision.limit, ctx.currency)}.${tail}`;
    case "launch_no_clicks":
      return `New ad ${name} spent ${money(decision.spend, ctx.currency)} and nobody has clicked the link yet. Check the ad, the audience and the link.`;
    case "launch_high_cpc":
      return `New ad ${name} is paying ${money(decision.cpc ?? 0, ctx.currency)} per click, more than ${LAUNCH_CPC_MULTIPLE} times what your other campaigns usually pay. Check the audience and the creative.`;
  }
}

/**
 * The weekly money line: spend, wins, cost per win and revenue from Pulse
 * orders, in the tenant's win wording. `wins` is null when the playbook does
 * not count wins from Pulse orders. No dashes.
 */
export function weeklyMoneyLine(input: {
  spend: number;
  wins: number | null;
  ordersRevenue: number;
  ordersCount: number;
  currency: string;
  win: Playbook["win"];
}): string {
  const { spend, wins, ordersRevenue, ordersCount, currency, win } = input;
  const parts = [`Ad spend ${money(spend, currency)}`];
  if (wins != null) {
    parts.push(`${wins} ${wins === 1 ? win.singular : win.plural} from ads`);
    if (wins > 0) parts.push(`${money(spend / wins, currency)} per ${win.singular}`);
  }
  parts.push(`${money(ordersRevenue, currency)} from ${ordersCount} ${ordersCount === 1 ? "paid order" : "paid orders"} reported to Pulse`);
  return `${parts.join(". ")}.`;
}
