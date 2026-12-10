// POST intel:write  one Intel Feed card from a research run. Twin of the
// MCP tool pulse_record_intel_card (same service function).

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { recordIntelCard, recordIntelCardSchema } from "@/lib/services/intel-writes";

export const dynamic = "force-dynamic";

const METHODS = "POST";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function POST(req: Request) {
  const ctx = await requireApiContext(req, "intel:write", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = recordIntelCardSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const result = await recordIntelCard(admin, tenantSlug, parsed.data);
  if (!result.ok) return apiError(result.status, result.error, headers);
  return apiOk(result, headers, result.duplicate ? 200 : 201);
}
