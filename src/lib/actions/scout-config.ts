"use server";

import { revalidatePath } from "next/cache";
import { requireTenantRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { normalizeCountry } from "@/lib/trends/google-trends";

type ActionResult = { success: true } | { success: false; error: string };

/**
 * Save the daily trend check's settings: on or off, the country whose
 * searches to watch, and the topics the brand cares about. Merges into
 * tenants.settings so nothing else there is lost.
 */
export async function updateScoutConfig(patch: {
  enabled: boolean;
  country: string;
  topics: string[];
}): Promise<ActionResult> {
  const { slug: tenantSlug } = await requireTenantRole(["owner", "admin"]);
  const country = normalizeCountry(patch.country);
  if (!country) return { success: false, error: "Pick a country." };

  const supabase = await createClient();
  const { data: tenant, error: readErr } = await supabase
    .from("tenants")
    .select("settings")
    .eq("slug", tenantSlug)
    .single();
  if (readErr || !tenant) return { success: false, error: "Workspace not found" };

  const settings = (tenant.settings as Record<string, unknown> | null) ?? {};
  const topics = [...new Set(patch.topics.map((t) => t.trim().replace(/^#/, "")).filter(Boolean))].slice(0, 20);
  const newSettings = {
    ...settings,
    trends: { ...((settings.trends as Record<string, unknown> | undefined) ?? {}), enabled: patch.enabled },
    scout_config: { ...((settings.scout_config as Record<string, unknown> | undefined) ?? {}), country, topics },
  };

  const { error } = await supabase.from("tenants").update({ settings: newSettings }).eq("slug", tenantSlug);
  if (error) return { success: false, error: error.message };

  revalidatePath("/settings/trend-scouts");
  return { success: true };
}
