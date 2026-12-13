// Read a tenant's ads playbook (tenants.settings.ads.playbook) with the
// tenant's own fallback country. Read-only. The tenant slug always comes
// from the session or the API token, never from user input.

import { createAdminClient } from "@/lib/supabase/admin";
import { costPerWinLabel, DEFAULT_COUNTRY, parsePlaybook, resolveMarket, WIN_META_EVENT, type Playbook } from "@/lib/ads/playbook";
import { countryName, fallbackCountryFromSettings } from "@/lib/ads/market";

export interface TenantPlaybook {
  playbook: Playbook;
  /** False until an owner picks what their ads are for. */
  configured: boolean;
}

/** Parse the playbook out of an already loaded tenants.settings object. */
export function playbookFromSettings(settings: Record<string, unknown> | null | undefined): TenantPlaybook {
  const s = settings ?? {};
  const ads = (s.ads ?? {}) as Record<string, unknown>;
  return parsePlaybook(ads.playbook, fallbackCountryFromSettings(s, DEFAULT_COUNTRY));
}

export async function getTenantPlaybook(tenantSlug: string): Promise<TenantPlaybook> {
  const { data } = await createAdminClient().from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle();
  return playbookFromSettings((data?.settings ?? {}) as Record<string, unknown>);
}

/** Timezone and currency when no ad account gives one. */
export async function getFallbackMarket(tenantSlug: string): Promise<{ country: string; currency: string; timezone: string }> {
  const { playbook } = await getTenantPlaybook(tenantSlug);
  return resolveMarket(playbook, null);
}

/**
 * The playbook as the API and MCP tools show it (read-only), so an AI
 * operator knows what a win is for this tenant and which Meta event Sales
 * ads optimise for.
 */
export async function getPlaybookForApi(tenantSlug: string) {
  const { playbook, configured } = await getTenantPlaybook(tenantSlug);
  return {
    ...playbook,
    configured,
    countryName: countryName(playbook.country),
    costPerWinLabel: costPerWinLabel(playbook),
    metaEvent: WIN_META_EVENT[playbook.win.kind],
  };
}
