// The Ads page's "Today's moves": plain-language advice computed from real
// numbers by fixed rules. Pure (no DB, no AI) so every rule is unit tested
// in tests/unit/ads-insights.test.ts. The AI summary only rephrases what
// these rules found; it never invents a finding.
//
// Copy rules: short sentences, real numbers, no em or en dashes.

import { RESULT_LABEL, count, money, pct, type Deltas, type Metrics, type ResultKind, type ResultLabel } from "@/lib/ads/metrics";

// Thresholds. Rough industry rules of thumb, tuned to stay quiet on noise.
export const BLEED_MULTIPLE = 2; // spent 2x the target cost with nothing to show
export const BLEED_MIN_DAYS = 3;
export const EXPENSIVE_MULTIPLE = 1.5;
export const WINNER_MULTIPLE = 0.7;
export const WINNER_MIN_RESULTS = 5;
export const WINNER_MAX_FREQUENCY = 2.5;
export const MIN_RESULTS_TO_JUDGE = 3;
export const COST_RISE_PCT = 30;
export const FATIGUE_FREQUENCY = 2.5; // average daily frequency
export const FATIGUE_CTR_DROP_PCT = -25;
export const WEAK_HOOK_CTR = 0.8;
export const WEAK_HOOK_MIN_IMPRESSIONS = 2000;
export const CPM_SPIKE_PCT = 30;
export const LEARNING_RESULTS_PER_WEEK = 50;
export const LANDING_RATE_MIN = 60;
export const LANDING_MIN_CLICKS = 100;
export const SUSPICIOUS_CTR = 8; // link CTR %, normal is about 1 to 2
export const SUSPICIOUS_LANDING_RATE = 50;
export const CLICK_INFLATION_MULTIPLE = 2;
export const BUDGET_STEP_PCT = 20;
export const PACING_HIGH = 1.1;
export const PACING_LOW = 0.7;

export type InsightSeverity = "urgent" | "warn" | "tip";

export type InsightActionKind =
  | "pause"
  | "budget"
  | "setup_tracking"
  | "match_utm"
  | "new_ad"
  | "new_creative"
  | "critic"
  | "open_settings"
  | "learn";

export interface InsightTarget {
  level: "campaign" | "adset" | "ad";
  externalId: string;
  adAccountId: string;
  name: string;
}

export interface Insight {
  id: string;
  severity: InsightSeverity;
  title: string;
  why: string;
  /** What to do, in one short line. */
  fix: string;
  /** Money per week at risk or to gain, in the account currency. Used to sort. */
  moneyAtStake: number;
  action: { kind: InsightActionKind; label: string; target?: InsightTarget; budgetPct?: number };
}

/** "Customer actions": results worth a target cost. Traffic and reach are judged on trend instead. */
export const CUSTOMER_KINDS: ResultKind[] = ["purchase", "signup", "lead", "conversation"];

export interface CampaignInput {
  adAccountId: string;
  externalId: string;
  name: string;
  status: string; // active | paused | ...
  budgetMode: "daily" | "lifetime" | "adset_managed" | null;
  budgetAmount: number | null;
  resultKind: ResultKind;
  activeAdSetCount: number;
  daysWithSpend: number;
  cur: Metrics;
  prev: Metrics;
  deltas: Deltas;
  utmMatched: boolean;
}

export interface AdInput {
  adAccountId: string;
  externalId: string;
  name: string;
  campaignName: string;
  status: string;
  cur: Metrics;
  deltas: Deltas;
  fatigueAlert: boolean;
}

export interface InsightsInput {
  currency: string;
  /** What one sale, lead or chat is worth paying, already resolved from the profile. */
  targetCost: number | null;
  periodDays: number;
  monthlyBudget: number | null;
  monthToDateSpend: number;
  dayOfMonth: number;
  daysInMonth: number;
  hasPixel: boolean;
  hasOrders: boolean;
  spentLast2Days: number;
  account: { cur: Metrics; deltas: Deltas };
  campaigns: CampaignInput[];
  ads: AdInput[];
  /** Wording per result kind, from the playbook (resultLabelFor). Defaults to RESULT_LABEL. */
  labelFor?: (kind: ResultKind) => ResultLabel;
}

const SEVERITY_ORDER: Record<InsightSeverity, number> = { urgent: 0, warn: 1, tip: 2 };

function perWeek(amount: number, days: number): number {
  return days > 0 ? (amount / days) * 7 : amount;
}

function short(name: string, max = 32): string {
  return name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name;
}

function campaignTarget(c: CampaignInput): InsightTarget {
  return { level: "campaign", externalId: c.externalId, adAccountId: c.adAccountId, name: c.name };
}

function budgetEditable(c: CampaignInput): boolean {
  return (c.budgetMode === "daily" || c.budgetMode === "lifetime") && (c.budgetAmount ?? 0) > 0;
}

export function buildInsights(input: InsightsInput): Insight[] {
  const out: Insight[] = [];
  const { currency: cur, targetCost, periodDays: days } = input;
  const m = (n: number) => money(n, cur);
  const acct = input.account.cur;
  const labelFor = input.labelFor ?? ((k: ResultKind) => RESULT_LABEL[k]);

  // Nothing is running.
  const anyActive = input.campaigns.some((c) => c.status === "active");
  if (!anyActive && input.spentLast2Days === 0) {
    out.push({
      id: "nothing_running",
      severity: "warn",
      title: "No ads are running right now",
      why: input.campaigns.length > 0
        ? `All ${input.campaigns.length} campaigns are paused, so nobody new is seeing you.`
        : "There are no campaigns on your connected accounts yet.",
      fix: "Turn your best campaign back on or launch a new ad.",
      moneyAtStake: 0,
      action: { kind: "new_ad", label: "New ad" },
    });
  }

  // Sales campaigns with no way to see sales.
  const pixelKinds: ResultKind[] = ["purchase", "signup"];
  const pixelCampaigns = input.campaigns.filter((c) => pixelKinds.includes(c.resultKind));
  const salesSpend = pixelCampaigns.reduce((s, c) => s + c.cur.spend, 0);
  const salesResults = pixelCampaigns.reduce((s, c) => s + c.cur.results, 0);
  const salesWord = labelFor(pixelCampaigns[0]?.resultKind ?? "purchase").many;
  if (!input.hasPixel && salesSpend > 0 && salesResults === 0) {
    out.push({
      id: "no_tracking",
      severity: "urgent",
      title: `Meta can't see your ${salesWord}`,
      why: `You spent ${m(salesSpend)} on sales campaigns and Meta recorded 0 ${salesWord}, because no pixel is connected.`,
      fix: "Connect the Meta pixel so Meta can find the people who act, not just clickers.",
      moneyAtStake: perWeek(salesSpend, days),
      action: { kind: "setup_tracking", label: "Set up tracking" },
    });
  }

  // A click rate far above normal plus few page loads = accidental taps,
  // usually from Audience Network or in-feed placements.
  const suspicious =
    (acct.linkClicks ?? 0) >= LANDING_MIN_CLICKS &&
    acct.linkCtr != null &&
    acct.linkCtr >= SUSPICIOUS_CTR &&
    acct.landingRate != null &&
    acct.landingRate < SUSPICIOUS_LANDING_RATE;
  if (suspicious) {
    out.push({
      id: "accidental_clicks",
      severity: "warn",
      title: "Most of your clicks look accidental",
      why: `${pct(acct.linkCtr ?? 0, 0)} of people clicked, about 10 times normal, but only ${pct(acct.landingRate ?? 0, 0)} waited for the page. Real interest does not look like this.`,
      fix: "Turn off Audience Network placements and optimise for landing page views, not link clicks.",
      moneyAtStake: perWeek(acct.spend * (1 - (acct.landingRate ?? 0) / 100), days),
      action: { kind: "new_ad", label: "New ad, set up right" },
    });
  }

  // Clicks that never load the site.
  if (!suspicious && (acct.linkClicks ?? 0) >= LANDING_MIN_CLICKS && acct.landingRate != null && acct.landingRate < LANDING_RATE_MIN) {
    out.push({
      id: "landing_drop",
      severity: "warn",
      title: "Most clicks never reach your site",
      why: `Only ${pct(acct.landingRate, 0)} of ${count(acct.linkClicks ?? 0)} link clicks loaded your page. Good is 70% or more.`,
      fix: "Make the page load in under 3 seconds on mobile data and check the link opens the right page.",
      moneyAtStake: perWeek(acct.spend * (1 - acct.landingRate / 100), days),
      action: { kind: "learn", label: "Why this matters" },
    });
  }

  for (const c of input.campaigns) {
    const label = labelFor(c.resultKind);
    const isCustomer = CUSTOMER_KINDS.includes(c.resultKind);
    const tgt = campaignTarget(c);

    if (isCustomer && targetCost && c.status === "active") {
      // Spending with nothing to show.
      if (c.cur.results === 0 && c.daysWithSpend >= BLEED_MIN_DAYS && c.cur.spend >= BLEED_MULTIPLE * targetCost) {
        out.push({
          id: `bleeding:${c.externalId}`,
          severity: "urgent",
          title: `${short(c.name)} is spending with no ${label.many}`,
          why: `It spent ${m(c.cur.spend)} over ${c.daysWithSpend} days with 0 ${label.many}. Your target is ${m(targetCost)} per ${label.one}.`,
          fix: "Pause it and test a new ad or audience.",
          moneyAtStake: perWeek(c.cur.spend, days),
          action: { kind: "pause", label: "Pause", target: tgt },
        });
        continue;
      }
      // Too expensive.
      if (c.cur.results >= MIN_RESULTS_TO_JUDGE && c.cur.costPerResult != null && c.cur.costPerResult > EXPENSIVE_MULTIPLE * targetCost) {
        out.push({
          id: `expensive:${c.externalId}`,
          severity: "warn",
          title: `${short(c.name)} costs too much per ${label.one}`,
          why: `${m(c.cur.costPerResult)} per ${label.one} against your ${m(targetCost)} target.`,
          fix: budgetEditable(c) ? `Lower the budget ${BUDGET_STEP_PCT}% while you test a new ad.` : "Test a new ad or a broader audience.",
          moneyAtStake: perWeek(c.cur.spend - c.cur.results * targetCost, days),
          action: budgetEditable(c)
            ? { kind: "budget", label: `Lower ${BUDGET_STEP_PCT}%`, target: tgt, budgetPct: -BUDGET_STEP_PCT }
            : { kind: "new_creative", label: "New ad", target: tgt },
        });
      }
      // A winner worth scaling.
      else if (
        c.cur.results >= WINNER_MIN_RESULTS &&
        c.cur.costPerResult != null &&
        c.cur.costPerResult < WINNER_MULTIPLE * targetCost &&
        (c.cur.frequency ?? 0) < WINNER_MAX_FREQUENCY &&
        budgetEditable(c)
      ) {
        out.push({
          id: `winner:${c.externalId}`,
          severity: "tip",
          title: `${short(c.name)} is a winner. Give it more`,
          why: `${m(c.cur.costPerResult)} per ${label.one}, well under your ${m(targetCost)} target, and people are not tired of it yet.`,
          fix: `Raise the budget ${BUDGET_STEP_PCT}%. Bigger jumps make Meta restart learning.`,
          moneyAtStake: perWeek(c.cur.results * (targetCost - c.cur.costPerResult), days),
          action: { kind: "budget", label: `Raise ${BUDGET_STEP_PCT}%`, target: tgt, budgetPct: BUDGET_STEP_PCT },
        });
      }

      // Not enough results for Meta to learn.
      if (c.activeAdSetCount > 1 && (c.cur.results / Math.max(days, 1)) * 7 < LEARNING_RESULTS_PER_WEEK && c.cur.spend > 0) {
        out.push({
          id: `learning:${c.externalId}`,
          severity: "tip",
          title: `${short(c.name)} is split too thin`,
          why: `${c.activeAdSetCount} ad sets share about ${count((c.cur.results / Math.max(days, 1)) * 7)} ${label.many} a week. Meta learns best with about ${LEARNING_RESULTS_PER_WEEK}.`,
          fix: "Merge into one ad set so the budget is not split.",
          moneyAtStake: 0,
          action: { kind: "learn", label: "How to merge" },
        });
      }

      // Budget too small to ever learn.
      if (c.budgetMode === "daily" && c.budgetAmount != null && c.budgetAmount < 2 * targetCost) {
        out.push({
          id: `tiny_budget:${c.externalId}`,
          severity: "tip",
          title: `${short(c.name)} has a very small budget`,
          why: `${m(c.budgetAmount)} a day buys less than 2 ${label.many} at your target. Meta needs room to test.`,
          fix: `Aim for at least ${m(2 * targetCost)} a day, or run fewer campaigns.`,
          moneyAtStake: 0,
          action: { kind: "budget", label: `Raise ${BUDGET_STEP_PCT}%`, target: tgt, budgetPct: BUDGET_STEP_PCT },
        });
      }
    }

    // Cost per result climbing (any goal).
    if (
      c.status === "active" &&
      c.cur.results >= MIN_RESULTS_TO_JUDGE &&
      c.prev.results >= MIN_RESULTS_TO_JUDGE &&
      (c.deltas.costPerResult ?? 0) >= COST_RISE_PCT &&
      !out.some((i) => i.id === `expensive:${c.externalId}`)
    ) {
      out.push({
        id: `cost_rising:${c.externalId}`,
        severity: "warn",
        title: `${short(c.name)} is getting more expensive`,
        why: `${label.cost} went from ${m(c.prev.costPerResult ?? 0)} to ${m(c.cur.costPerResult ?? 0)}, up ${pct(c.deltas.costPerResult ?? 0, 0)}.`,
        fix: "Usually tired ads. Add a fresh ad to the same ad set.",
        moneyAtStake: perWeek(c.cur.spend * ((c.deltas.costPerResult ?? 0) / 100), days),
        action: { kind: "new_creative", label: "New ad", target: tgt },
      });
    }

    // Weak hook.
    if (c.cur.impressions >= WEAK_HOOK_MIN_IMPRESSIONS && c.cur.linkCtr != null && c.cur.linkCtr < WEAK_HOOK_CTR && c.cur.spend > 0) {
      out.push({
        id: `weak_hook:${c.externalId}`,
        severity: "tip",
        title: `People scroll past ${short(c.name, 28)}`,
        why: `Only ${pct(c.cur.linkCtr, 2)} of people who saw it clicked. Good is 1% or more.`,
        fix: "Rewrite the first line and show the product in the first second.",
        moneyAtStake: 0,
        action: { kind: "critic", label: "Get a rewrite", target: tgt },
      });
    }

    // Spend with no order matching.
    if (input.hasOrders && !c.utmMatched && c.cur.spend > 0) {
      out.push({
        id: `unmatched:${c.externalId}`,
        severity: "tip",
        title: `Match ${short(c.name, 28)} to your orders`,
        why: `${m(c.cur.spend)} spent, but Pulse can't tell which orders it brought.`,
        fix: "Tell Pulse which utm_campaign tag this campaign's links use.",
        moneyAtStake: 0,
        action: { kind: "match_utm", label: "Match", target: tgt },
      });
    }
  }

  // Tired ads.
  for (const a of input.ads) {
    const tired =
      a.fatigueAlert ||
      ((a.cur.frequency ?? 0) > FATIGUE_FREQUENCY && (a.deltas.linkCtr ?? 0) <= FATIGUE_CTR_DROP_PCT && a.cur.impressions >= 1000);
    if (!tired || a.status !== "active") continue;
    out.push({
      id: `fatigue:${a.externalId}`,
      severity: "warn",
      title: `People are tired of "${short(a.name, 26)}"`,
      why: a.fatigueAlert
        ? "Meta flagged this ad as fatigued. Costs usually rise from here."
        : `Seen ${a.cur.frequency} times a day per person and clicks are down ${pct(Math.abs(a.deltas.linkCtr ?? 0), 0)}.`,
      fix: "Add a new ad with a different first frame and pause this one when it is live.",
      moneyAtStake: perWeek(a.cur.spend * 0.25, days),
      action: { kind: "new_creative", label: "New ad", target: { level: "ad", externalId: a.externalId, adAccountId: a.adAccountId, name: a.name } },
    });
  }

  // Auction got pricier.
  if ((input.account.deltas.cpm ?? 0) >= CPM_SPIKE_PCT && acct.cpm != null && acct.impressions >= 1000) {
    out.push({
      id: "cpm_spike",
      severity: "tip",
      title: "Reaching people costs more this period",
      why: `Cost per 1,000 views is ${m(acct.cpm)}, up ${pct(input.account.deltas.cpm ?? 0, 0)}. Holidays and small audiences push this up.`,
      fix: "Widen the audience or turn on Advantage+ audience.",
      moneyAtStake: 0,
      action: { kind: "learn", label: "Why" },
    });
  }

  // "Clicks" that are mostly not link clicks.
  if ((acct.linkClicks ?? 0) > 0 && acct.clicks >= CLICK_INFLATION_MULTIPLE * (acct.linkClicks ?? 0)) {
    out.push({
      id: "click_metric",
      severity: "tip",
      title: "Judge ads by link clicks, not all clicks",
      why: `${count(acct.clicks)} clicks, but only ${count(acct.linkClicks ?? 0)} went to your link. The rest are likes and profile taps.`,
      fix: "This page already uses link clicks for click rate and cost per click.",
      moneyAtStake: 0,
      action: { kind: "learn", label: "Got it" },
    });
  }

  // Monthly pacing.
  if (input.monthlyBudget && input.dayOfMonth >= 5) {
    const projected = (input.monthToDateSpend / input.dayOfMonth) * input.daysInMonth;
    if (projected > PACING_HIGH * input.monthlyBudget) {
      out.push({
        id: "pacing_high",
        severity: "warn",
        title: "On track to overspend this month",
        why: `At this pace you will spend about ${m(projected)} against your ${m(input.monthlyBudget)} budget.`,
        fix: "Lower daily budgets or pause the weakest campaign.",
        moneyAtStake: perWeek(projected - input.monthlyBudget, input.daysInMonth),
        action: { kind: "open_settings", label: "Edit budget plan" },
      });
    } else if (projected < PACING_LOW * input.monthlyBudget && anyActive) {
      out.push({
        id: "pacing_low",
        severity: "tip",
        title: "You are under your monthly budget",
        why: `About ${m(projected)} projected against ${m(input.monthlyBudget)}. Unspent budget is reach you planned for.`,
        fix: "Raise the budget on your best campaign.",
        moneyAtStake: 0,
        action: { kind: "open_settings", label: "Edit budget plan" },
      });
    }
  }

  const seen = new Set<string>();
  return out
    .filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.moneyAtStake - a.moneyAtStake);
}

/** Worst severity per object, for the health dot in the campaigns table. */
export function healthByTarget(insights: Insight[]): Map<string, { severity: InsightSeverity; title: string }> {
  const map = new Map<string, { severity: InsightSeverity; title: string }>();
  for (const i of insights) {
    const id = i.action.target?.externalId;
    if (!id) continue;
    const prev = map.get(id);
    if (!prev || SEVERITY_ORDER[i.severity] < SEVERITY_ORDER[prev.severity]) map.set(id, { severity: i.severity, title: i.title });
  }
  return map;
}

export type Move = Insight & {
  /** Names of other campaigns or ads with the same problem, folded into this move. */
  also: string[];
};

/**
 * Turn insights into "Today's moves": only ones with something to click
 * (explanations go to `notes`), and one move per kind of problem. When
 * three campaigns all have a weak hook, the worst one is the move and the
 * other two are listed under it instead of filling the list.
 */
export function planMoves(insights: Insight[]): { moves: Move[]; notes: Insight[] } {
  const notes: Insight[] = [];
  const byFamily = new Map<string, Move>();
  const moves: Move[] = [];
  for (const i of insights) {
    if (i.action.kind === "learn") {
      notes.push(i);
      continue;
    }
    const family = i.id.split(":")[0];
    const first = byFamily.get(family);
    if (first) {
      first.also.push(i.action.target?.name ?? i.title);
      first.moneyAtStake += i.moneyAtStake;
      continue;
    }
    const move: Move = { ...i, also: [] };
    byFamily.set(family, move);
    moves.push(move);
  }
  return { moves, notes };
}
