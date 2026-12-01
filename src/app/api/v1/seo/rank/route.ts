import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { z } from "zod";
import { apiError, apiOk, apiPaginated, readPagination } from "@/lib/api/respond";
import { listKeywordRankingsApi, upsertKeywordRankingApi } from "@/lib/services/seo";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "seo:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const { searchParams } = new URL(req.url);
  const { limit, offset } = readPagination(searchParams);

  const { data, total } = await listKeywordRankingsApi(admin, tenantSlug, { limit, offset });
  const nextOffset = offset + data.length;
  return apiPaginated(data, nextOffset < total ? String(nextOffset) : null, headers);
}

const UpsertBody = z.object({
  keyword: z.string().trim().min(1).max(200),
  url: z.string().trim().min(1).max(500),
  volume: z.number().int().min(0).optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).optional(),
  notes: z.string().max(1000).optional(),
});

export async function POST(req: Request) {
  const ctx = await requireApiContext(req, "seo:write", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = UpsertBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const result = await upsertKeywordRankingApi(admin, tenantSlug, parsed.data);
  if (!result.ok) return apiError(400, result.error, headers);
  return apiOk({ data: result.data }, headers);
}
