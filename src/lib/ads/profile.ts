// What the Ads page knows about the business, stored at
// tenants.settings.ads (JSONB, merged on save). Pure helpers only.

import { z } from "zod";

export const adsProfileSchema = z.object({
  /** What one sale, lead or chat is worth paying, in account currency. */
  targetCost: z.number().positive().max(100_000_000).nullable(),
  monthlyBudget: z.number().positive().max(10_000_000_000).nullable(),
  /** Average order value when Pulse has no orders to compute it from. */
  averageOrderValue: z.number().positive().max(100_000_000).nullable(),
  /** Gross margin as a percent, 1 to 100. */
  marginPct: z.number().min(1).max(100).nullable(),
  /** Default audience locations for new ads, e.g. ["Lagos", "Abuja"]. */
  cities: z.array(z.string().trim().min(1).max(60)).max(20),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  defaultPageId: z.string().trim().max(40).nullable(),
  defaultLandingUrl: z.string().trim().url().max(500).nullable(),
});

export type AdsProfile = z.infer<typeof adsProfileSchema>;

export const DEFAULT_ADS_PROFILE: AdsProfile = {
  targetCost: null,
  monthlyBudget: null,
  averageOrderValue: null,
  marginPct: null,
  cities: [],
  ageMin: 21,
  ageMax: 45,
  defaultPageId: null,
  defaultLandingUrl: null,
};

/** Read whatever is stored, field by field, so one bad value never hides the rest. */
export function parseAdsProfile(raw: unknown, fallbackCities: string[] = []): AdsProfile {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: AdsProfile = { ...DEFAULT_ADS_PROFILE, cities: fallbackCities };
  for (const key of Object.keys(adsProfileSchema.shape) as Array<keyof AdsProfile>) {
    if (!(key in src)) continue;
    const parsed = adsProfileSchema.shape[key].safeParse(src[key]);
    if (parsed.success) (out as Record<string, unknown>)[key] = parsed.data;
  }
  if (out.ageMin > out.ageMax) [out.ageMin, out.ageMax] = [out.ageMax, out.ageMin];
  return out;
}

export interface BusinessNumbers {
  /** From Pulse orders when there are any, else the profile value. */
  averageOrderValue: number | null;
  aovSource: "orders" | "profile" | null;
  /** The most you can pay for one sale and break even (AOV x margin). */
  breakEvenCost: number | null;
  /** Return on ad spend needed to break even (100 / margin). */
  breakEvenRoas: number | null;
  /** The yardstick every insight uses: profile target, else break-even cost. */
  targetCost: number | null;
  targetSource: "profile" | "break_even" | null;
}

export function businessNumbers(profile: AdsProfile, ordersAov: number | null): BusinessNumbers {
  const aov = ordersAov && ordersAov > 0 ? ordersAov : profile.averageOrderValue;
  const breakEvenCost = aov && profile.marginPct ? Math.round((aov * profile.marginPct) / 100) : null;
  const breakEvenRoas = profile.marginPct ? Math.round((100 / profile.marginPct) * 100) / 100 : null;
  const targetCost = profile.targetCost ?? breakEvenCost;
  return {
    averageOrderValue: aov ?? null,
    aovSource: ordersAov && ordersAov > 0 ? "orders" : profile.averageOrderValue ? "profile" : null,
    breakEvenCost,
    breakEvenRoas,
    targetCost,
    targetSource: profile.targetCost ? "profile" : breakEvenCost ? "break_even" : null,
  };
}

/** Service-area states from outbound filters, used as default ad cities. */
export function citiesFromGeoScope(geoScope: unknown): string[] {
  if (!Array.isArray(geoScope)) return [];
  const out: string[] = [];
  for (const g of geoScope) {
    const states = g && typeof g === "object" ? (g as { states?: unknown }).states : null;
    if (Array.isArray(states)) for (const s of states) if (typeof s === "string" && s.trim()) out.push(s.trim() === "FCT" ? "Abuja" : s.trim());
  }
  return [...new Set(out)];
}
