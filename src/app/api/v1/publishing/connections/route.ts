// GET (publish:read): which social accounts this workspace has connected
// (Composio, else a saved connection). Pulse does not post; a planned post is
// posted by hand and recorded. Kept so callers such as Sippy Admin keep
// working. No tokens.

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiOk } from "@/lib/api/respond";
import { getPublishReadiness } from "@/lib/services/publish-readiness";

export const dynamic = "force-dynamic";

const METHODS = "GET";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "publish:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  return apiOk({ data: await getPublishReadiness(admin, tenantSlug) }, corsHeaders(METHODS));
}
