// POST content:write  save a brief written by a research run as a draft
// (no AI call). Twin of the MCP tool pulse_save_brief. POST /api/v1/briefs
// is the separate AI-generating route.

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { saveBrief, saveBriefSchema } from "@/lib/services/intel-writes";

export const dynamic = "force-dynamic";

const METHODS = "POST";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function POST(req: Request) {
  const ctx = await requireApiContext(req, "content:write", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = saveBriefSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const result = await saveBrief(admin, tenantSlug, parsed.data);
  if (!result.ok) return apiError(result.status, result.error, headers);
  return apiOk(result, headers, 201);
}
