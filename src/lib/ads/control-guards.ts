// Pure safety checks for anything that changes a live ad account.
// Tested in tests/unit/ads-control-guards.test.ts.

export const MAX_BUDGET_STEP = 0.5; // 50% per change
export const MIN_DAILY_BUDGET = 1000; // naira; Meta's floor for NGN is around this

export type Guard = { ok: true } | { ok: false; error: string };

export function canChangeLiveAds(role: string | null | undefined): Guard {
  return role === "owner" || role === "admin" ? { ok: true } : { ok: false, error: "Only owners or admins can change live ads." };
}

export function checkBudgetChange(input: {
  budgetMode: string | null;
  current: number | null;
  next: number;
  currency?: string;
}): Guard {
  if (input.budgetMode !== "daily" && input.budgetMode !== "lifetime") {
    return { ok: false, error: "Budget is set per ad set. Change it in Ads Manager." };
  }
  if (!input.current || input.current <= 0) return { ok: false, error: "This campaign has no budget Pulse can read yet." };
  if (!Number.isFinite(input.next) || input.next <= 0) return { ok: false, error: "Enter a budget above zero." };
  if (input.budgetMode === "daily" && (input.currency ?? "NGN") === "NGN" && input.next < MIN_DAILY_BUDGET) {
    return { ok: false, error: `Meta needs at least ₦${MIN_DAILY_BUDGET.toLocaleString("en-NG")} a day.` };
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
  const unit = raw >= 10000 ? 500 : 100;
  return Math.max(unit, Math.round(raw / unit) * unit);
}
