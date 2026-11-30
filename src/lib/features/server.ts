// Server side of feature switches: read tenants.settings.features. A key
// never set is on (registry defaultOn); only explicit switches turn a feature off.

import "server-only";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveFeatures, type FeatureKey } from "./registry";

type Stored = Partial<Record<FeatureKey, boolean>>;

async function readStored(admin: SupabaseClient, slug: string): Promise<{ settings: Record<string, unknown>; stored: Stored }> {
  const { data } = await admin.from("tenants").select("settings").eq("slug", slug).maybeSingle();
  const settings = (data?.settings as Record<string, unknown>) ?? {};
  const stored = (settings.features as Stored | undefined) ?? {};
  return { settings, stored };
}

/** Read-merge-write of settings.features only; sibling keys are kept. */
export async function writeFeatureSwitches(admin: SupabaseClient, slug: string, patch: Stored): Promise<{ error?: string }> {
  const { settings, stored } = await readStored(admin, slug);
  const { error } = await admin
    .from("tenants")
    .update({ settings: { ...settings, features: { ...stored, ...patch } } })
    .eq("slug", slug);
  return error ? { error: error.message } : {};
}

export async function loadFeatures(admin: SupabaseClient, slug: string): Promise<Record<FeatureKey, boolean>> {
  // Only switches someone set count; anything never set uses defaultOn (on).
  // Nothing is written back, so a new workspace never gets features locked off
  // just because it had no data on its first page load.
  const { stored } = await readStored(admin, slug);
  return resolveFeatures(stored, {});
}

/** Per-request cached. Use in layouts and pages. */
export const getFeatures = cache(async (slug: string) => loadFeatures(createAdminClient(), slug));

export async function isFeatureOn(slug: string, key: FeatureKey): Promise<boolean> {
  return (await getFeatures(slug))[key];
}
