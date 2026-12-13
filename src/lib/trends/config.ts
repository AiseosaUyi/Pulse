// A tenant's trend settings, read from tenants.settings:
// - trends.enabled = false switches the daily trend check off (default on).
// - scout_config.country: the country whose searches to watch. Falls back to
//   the ads playbook's country, then the finder / outbound geo, then NG.
// - scout_config.topics: what the brand cares about, passed to the AI as a
//   hint. Older workspaces kept hashtags there; those still count.

import { fallbackCountryFromSettings } from "@/lib/ads/market";
import { normalizeCountry } from "@/lib/trends/google-trends";

export interface TrendConfig {
  enabled: boolean;
  country: string;
  topics: string[];
}

const DEFAULT_COUNTRY = "NG";

function strings(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((x): x is string => typeof x === "string").map((x) => x.trim().replace(/^#/, "")).filter(Boolean)
    : [];
}

export function readTrendConfig(settings: Record<string, unknown> | null | undefined): TrendConfig {
  const s = settings ?? {};
  const trends = (s.trends ?? {}) as { enabled?: unknown };
  const scout = (s.scout_config ?? {}) as {
    country?: unknown;
    topics?: unknown;
    instagram_hashtags?: unknown;
    tiktok_hashtags?: unknown;
  };
  const ads = (s.ads ?? {}) as { playbook?: { country?: unknown } };
  const country =
    normalizeCountry(scout.country) ??
    normalizeCountry(ads.playbook?.country) ??
    fallbackCountryFromSettings(s, DEFAULT_COUNTRY);
  const topics = strings(scout.topics);
  const legacy = [...strings(scout.instagram_hashtags), ...strings(scout.tiktok_hashtags)];
  return {
    enabled: trends.enabled !== false,
    country,
    topics: [...new Set((topics.length ? topics : legacy).map((t) => t.toLowerCase()))].slice(0, 20),
  };
}
