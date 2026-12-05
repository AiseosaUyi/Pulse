// Per-tenant research settings: the nightly Google Maps finder, the weekly
// competitor watch and the daily keyword rank check. Each lives in
// tenants.settings (JSONB, same pattern as cadence / contentCalendar):
//
//   settings.finder          FinderConfig
//   settings.competitorWatch CompetitorWatchConfig
//   settings.seoRankCheck    SeoRankCheckConfig
//
// Nothing here names a tenant. A tenant with no settings gets the defaults:
// finder and competitor watch off (so no tenant starts spending Serper
// queries by surprise), rank check at the platform cap (the behaviour every
// tenant had before). Edit through GET/PATCH /api/v1/config (admin scope).
// Pure: parsing and defaults only, so it is unit tested.

import { z } from "zod";

/** Platform-wide ceiling on Serper queries one tenant may set for a week of finder or competitor watch. */
export const MAX_WEEKLY_QUERY_BUDGET = 200;
/** The rank check's platform-wide cap per run (kept from the original cron). */
export const RANK_CHECK_MAX_QUERIES = 60;

const term = z.string().trim().min(1).max(80);
const slug = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9_]+$/, "lowercase letters, digits and underscores");

export const partnerKinds = ["vendor", "distributor", "brand", "sponsor", "venue", "other"] as const;

export const finderConfigSchema = z.object({
  enabled: z.boolean(),
  /** Serper places queries a week; spread over the nights (budget / 7 a night, at least 1). */
  weeklyQueryBudget: z.number().int().min(1).max(MAX_WEEKLY_QUERY_BUDGET),
  /** Country appended to nothing; kept on prospects as the ISO code. */
  country: z.string().trim().length(2).toUpperCase(),
  /** Who buys from the tenant, and the words searched for each. */
  customerSegments: z.array(z.object({ segment: slug, term })).max(30),
  /** Where customer searches run: an area inside a city. */
  customerAreas: z.array(z.object({ area: term, city: term })).max(60),
  /** Who the tenant could stock from or work with. */
  partnerSegments: z.array(z.object({ segment: slug, term, kind: z.enum(partnerKinds) })).max(30),
  /** Cities partner searches run in, when no city source is set or it cannot be read. */
  partnerCities: z.array(term).max(40),
  /**
   * Optional https URL returning the tenant's live city list, as
   * `{ result: [{ name }] }`, `{ data: [{ name }] }`, `[{ name }]` or `["Lagos"]`.
   */
  citySourceUrl: z.string().url().startsWith("https://").max(300).nullable(),
});
export type FinderConfig = z.infer<typeof finderConfigSchema>;

export const DEFAULT_FINDER_CONFIG: FinderConfig = {
  enabled: false,
  weeklyQueryBudget: 24,
  country: "NG",
  customerSegments: [],
  customerAreas: [],
  partnerSegments: [],
  partnerCities: [],
  citySourceUrl: null,
};

export const competitorWatchConfigSchema = z.object({
  enabled: z.boolean(),
  /** Serper web queries a week across all of this tenant's competitors. */
  weeklyQueryBudget: z.number().int().min(1).max(MAX_WEEKLY_QUERY_BUDGET),
  /** Google country for the searches, e.g. "ng". */
  region: z.string().trim().length(2).toLowerCase(),
  /** Words added to each competitor's news search, e.g. "Lagos" or "drinks". */
  newsTerms: z.array(term).max(5),
  /** Look up each competitor's Instagram follower count from Google's profile snippet. */
  trackFollowers: z.boolean(),
  /** Turn new web mentions of a competitor into Intel Feed cards. */
  trackMentions: z.boolean(),
});
export type CompetitorWatchConfig = z.infer<typeof competitorWatchConfigSchema>;

export const DEFAULT_COMPETITOR_WATCH_CONFIG: CompetitorWatchConfig = {
  enabled: false,
  weeklyQueryBudget: 12,
  region: "ng",
  newsTerms: [],
  trackFollowers: true,
  trackMentions: true,
};

export const seoRankCheckConfigSchema = z.object({
  /** Serper queries this tenant may use in one daily rank-check run. */
  dailyQueryBudget: z.number().int().min(0).max(RANK_CHECK_MAX_QUERIES),
});
export type SeoRankCheckConfig = z.infer<typeof seoRankCheckConfigSchema>;

export const DEFAULT_SEO_RANK_CHECK_CONFIG: SeoRankCheckConfig = {
  dailyQueryBudget: RANK_CHECK_MAX_QUERIES,
};

/** Field-by-field merge of stored settings over defaults; a bad field falls back to its default. */
function readWithDefaults<T extends Record<string, unknown>>(
  raw: unknown,
  defaults: T,
  schema: z.ZodObject<z.ZodRawShape>
): T {
  const out: Record<string, unknown> = { ...defaults };
  if (!raw || typeof raw !== "object") return out as T;
  for (const key of Object.keys(defaults)) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined) continue;
    const field = schema.shape[key] as unknown as z.ZodType;
    const parsed = field.safeParse(value);
    if (parsed.success) out[key] = parsed.data;
  }
  return out as T;
}

type Settings = Record<string, unknown> | null | undefined;

export function readFinderConfig(settings: Settings): FinderConfig {
  return readWithDefaults(settings?.finder, DEFAULT_FINDER_CONFIG, finderConfigSchema);
}

export function readCompetitorWatchConfig(settings: Settings): CompetitorWatchConfig {
  const cfg = readWithDefaults(settings?.competitorWatch, DEFAULT_COMPETITOR_WATCH_CONFIG, competitorWatchConfigSchema);
  // Fall back to the tenant's SEO region when the watch has none of its own.
  const own = (settings?.competitorWatch as Record<string, unknown> | undefined)?.region;
  const seoRegion = typeof settings?.seo_region === "string" ? settings.seo_region.trim().toLowerCase() : "";
  if (own === undefined && /^[a-z]{2}$/.test(seoRegion)) cfg.region = seoRegion;
  return cfg;
}

export function readSeoRankCheckConfig(settings: Settings): SeoRankCheckConfig {
  return readWithDefaults(settings?.seoRankCheck, DEFAULT_SEO_RANK_CHECK_CONFIG, seoRankCheckConfigSchema);
}

/** A finder is runnable when it is on and has at least one search to make. */
export function finderIsRunnable(cfg: FinderConfig): boolean {
  const customer = cfg.customerSegments.length > 0 && cfg.customerAreas.length > 0;
  const partner = cfg.partnerSegments.length > 0 && (cfg.partnerCities.length > 0 || Boolean(cfg.citySourceUrl));
  return cfg.enabled && (customer || partner);
}

/** PATCH body for /api/v1/config: any section, any subset of its fields. */
export const researchConfigPatchSchema = z
  .object({
    finder: finderConfigSchema.partial(),
    competitorWatch: competitorWatchConfigSchema.partial(),
    seoRankCheck: seoRankCheckConfigSchema.partial(),
  })
  .partial()
  .strict();
export type ResearchConfigPatch = z.infer<typeof researchConfigPatchSchema>;

/**
 * New settings object with the patch merged into each section (never
 * replacing the section wholesale, never touching other settings keys).
 */
export function mergeResearchConfig(settings: Settings, patch: ResearchConfigPatch): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(settings ?? {}) };
  for (const section of ["finder", "competitorWatch", "seoRankCheck"] as const) {
    const p = patch[section];
    if (!p) continue;
    const current = next[section] && typeof next[section] === "object" ? (next[section] as Record<string, unknown>) : {};
    next[section] = { ...current, ...p };
  }
  return next;
}

/** The effective config for every section, as the API returns it. */
export function readResearchConfig(settings: Settings) {
  return {
    finder: readFinderConfig(settings),
    competitorWatch: readCompetitorWatchConfig(settings),
    seoRankCheck: readSeoRankCheckConfig(settings),
  };
}
