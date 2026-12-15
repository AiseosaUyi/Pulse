// Pure safety checks for anything that changes a live ad account.
// Tested in tests/unit/ads-control-guards.test.ts.

import { money } from "@/lib/ads/metrics";

export const MAX_BUDGET_STEP = 0.5; // 50% per change
// No fixed minimum: Meta sets one per ad account (`min_daily_budget`). The
// caller passes it as `minDaily` when it knows it; unknown never blocks.

export type Guard = { ok: true } | { ok: false; error: string };

/** Anyone on the team can run ads, except the support role (inbox only). */
export function canRunAds(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin" || role === "member";
}

export function canChangeLiveAds(role: string | null | undefined): Guard {
  return canRunAds(role) ? { ok: true } : { ok: false, error: "Your role can't run ads. Ask the workspace owner." };
}

export function checkBudgetChange(input: {
  budgetMode: string | null;
  current: number | null;
  next: number;
  currency?: string;
  /** Meta's minimum daily budget for the account, in main units. */
  minDaily?: number | null;
}): Guard {
  if (input.budgetMode !== "daily" && input.budgetMode !== "lifetime") {
    return { ok: false, error: "Budget is set per ad set. Change it in Ads Manager." };
  }
  if (!input.current || input.current <= 0) return { ok: false, error: "This campaign has no budget Pulse can read yet." };
  if (!Number.isFinite(input.next) || input.next <= 0) return { ok: false, error: "Enter a budget above zero." };
  if (input.budgetMode === "daily" && input.minDaily && input.next < input.minDaily) {
    return { ok: false, error: `Meta needs at least ${input.currency ? money(input.minDaily, input.currency) : input.minDaily} a day on this ad account.` };
  }
  const step = Math.abs(input.next - input.current) / input.current;
  if (step > MAX_BUDGET_STEP + 1e-9) {
    return { ok: false, error: "Change budgets in steps of 50% or less so Meta does not restart learning." };
  }
  return { ok: true };
}

/** Apply a percent step to a budget, rounded to a clean amount. */
export function stepBudget(current: number, pct: number): number {
  const raw = current * (1 + pct / 100);
  // Two significant figures, whatever the currency: 14,814 -> 15,000, 60 -> 60.
  const unit = raw > 0 ? Math.max(1, 10 ** (Math.floor(Math.log10(raw)) - 1)) : 1;
  return Math.max(unit, Math.round(raw / unit) * unit);
}
