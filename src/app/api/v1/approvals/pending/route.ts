import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { hasAnyScope, type ApiV1Scope } from "@/lib/api/scopes";
import { listPendingApprovals } from "@/lib/services/approvals";

export const dynamic = "force-dynamic";

const METHODS = "GET";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

// The pending list mixes posts, replies, DMs, campaigns and blog posts, so
// any read scope over those areas may list it (it shows ids, types and
// who it went to and expiry, never the content). Sippy Admin's token was minted with
// sales:read for lead import and got 403 on every call when this required
// content:read alone.
const READ_SCOPES: readonly ApiV1Scope[] = ["content:read", "sales:read", "engage:read", "publish:read"];

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, null, METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin, scopes } = ctx.context;
  const headers = corsHeaders(METHODS);
  if (!hasAnyScope(scopes, READ_SCOPES)) {
    return apiError(403, `Missing required scope: one of ${READ_SCOPES.join(", ")}`, headers);
  }

  const data = await listPendingApprovals(admin, tenantSlug);
  return apiOk({ data }, headers);
}
