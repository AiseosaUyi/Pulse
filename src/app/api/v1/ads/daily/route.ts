import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { resolveDailyRange } from "@/lib/ads/daily-insights";
import { getAdDailyInsights, getAdTimezone } from "@/lib/services/ad-daily-insights";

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
  const since = searchParams.get("since");
  const until = searchParams.get("until");
  // The timezone only matters when `until` is left out (default: today).
  const timeZone = until ? undefined : await getAdTimezone(tenantSlug);
  const range = resolveDailyRange(since, until, new Date(), timeZone);
  if (!range.ok) return apiError(400, range.error, headers);

  const result = await getAdDailyInsights(tenantSlug, range.since, range.until);
  return apiOk(result, headers);
}
