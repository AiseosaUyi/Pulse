import { z } from "zod";
import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { deleteKeywordRankingApi } from "@/lib/services/seo";

export const dynamic = "force-dynamic";

const METHODS = "DELETE";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireApiContext(req, "seo:write", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) return apiError(400, "id must be a uuid", headers);
  const result = await deleteKeywordRankingApi(admin, tenantSlug, id);
  if (!result.ok) return apiError(result.notFound ? 404 : 400, result.error, headers);
  return apiOk({ deleted: true }, headers);
}
