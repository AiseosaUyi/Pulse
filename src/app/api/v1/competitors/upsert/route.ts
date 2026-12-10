// POST intel:write  create or update a competitor by name. Never deletes:
// active: false deactivates. Twin of the MCP tool pulse_upsert_competitor.
// (POST /api/v1/competitors stays the admin-scoped add-only route.)

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { upsertCompetitor, upsertCompetitorSchema } from "@/lib/services/intel-writes";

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

  const parsed = upsertCompetitorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const result = await upsertCompetitor(admin, tenantSlug, parsed.data);
  return apiOk(result, headers, result.created ? 201 : 200);
}
