import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiOk } from "@/lib/api/respond";
import { clampMonths } from "@/lib/ads/monthly-spend";
import { getAdMonthlySpend } from "@/lib/services/ad-monthly-spend";

export const dynamic = "force-dynamic";
const METHODS = "GET";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "analytics:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug } = ctx.context;
  const headers = corsHeaders(METHODS);

  const { searchParams } = new URL(req.url);
  const months = clampMonths(searchParams.get("months"));

  const result = await getAdMonthlySpend(tenantSlug, months);
  return apiOk(result, headers);
}
