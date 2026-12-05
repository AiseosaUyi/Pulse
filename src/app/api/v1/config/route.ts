// The tenant's research settings: the nightly finder, the weekly competitor
// watch and the daily rank check's budget (src/lib/tenant-config/
// research-config.ts). Stored in tenants.settings, one key per section.
//
// GET   any of intel:read, sales:read, seo:read. Returns the effective
//       config (stored values over defaults).
// PATCH admin. Body: { finder?, competitorWatch?, seoRankCheck? }, each a
//       subset of that section's fields; merged into what is stored, never
//       replacing a section or touching other settings.

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { hasAnyScope, type ApiV1Scope } from "@/lib/api/scopes";
import { mergeResearchConfig, readResearchConfig, researchConfigPatchSchema } from "@/lib/tenant-config/research-config";

export const dynamic = "force-dynamic";

const METHODS = "GET, PATCH";
const READ_SCOPES: readonly ApiV1Scope[] = ["intel:read", "sales:read", "seo:read"];

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, null, METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin, scopes } = ctx.context;
  const headers = corsHeaders(METHODS);
  if (!hasAnyScope(scopes, READ_SCOPES)) {
    return apiError(403, `Missing required scope: one of ${READ_SCOPES.join(", ")}`, headers);
  }
  const { data, error } = await admin.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle();
  if (error) return apiError(500, error.message, headers);
  if (!data) return apiError(404, "Tenant not found", headers);
  return apiOk({ data: readResearchConfig(data.settings as Record<string, unknown> | null) }, headers);
}

export async function PATCH(req: Request) {
  const ctx = await requireApiContext(req, "admin", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = researchConfigPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);

  const { data, error } = await admin.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle();
  if (error) return apiError(500, error.message, headers);
  if (!data) return apiError(404, "Tenant not found", headers);

  const settings = mergeResearchConfig(data.settings as Record<string, unknown> | null, parsed.data);
  const { error: upErr } = await admin.from("tenants").update({ settings }).eq("slug", tenantSlug);
  if (upErr) return apiError(500, upErr.message, headers);
  return apiOk({ data: readResearchConfig(settings) }, headers);
}
