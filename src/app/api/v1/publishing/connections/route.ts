// GET (publish:read): which social accounts this workspace can publish to,
// checked the same way the publish webhook picks a provider (Composio, then
// SocialAPI or a direct sign-in). Lets a caller such as Sippy Admin tell a
// person "connect Instagram first" before it hands a post over. No tokens.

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
