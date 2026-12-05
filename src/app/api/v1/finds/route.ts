// Places the tenant's finder kept (only ones with a phone), tagged customer
// or partner, with segment, city and partner kind. A tenant's own lead
// import (e.g. an admin app) reads this. Scope sales:read.
//   GET /api/v1/finds?since=<ISO date>&target=customer|partner&limit=&offset=
// since defaults to 7 days ago.

import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiPaginated, readPagination } from "@/lib/api/respond";
import { listFinds } from "@/lib/outbound/finder";

export const dynamic = "force-dynamic";

const METHODS = "GET";

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "sales:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const { searchParams } = new URL(req.url);
  const { limit, offset } = readPagination(searchParams);

  const sinceRaw = searchParams.get("since");
  const since = sinceRaw ? new Date(sinceRaw) : new Date(Date.now() - 7 * 86_400_000);
  if (Number.isNaN(since.getTime())) return apiError(400, "since must be an ISO date", headers);

  const targetRaw = searchParams.get("target");
  if (targetRaw && targetRaw !== "customer" && targetRaw !== "partner") {
    return apiError(400, "target must be customer or partner", headers);
  }

  try {
    const { data, total } = await listFinds(admin, tenantSlug, {
      since,
      target: (targetRaw ?? undefined) as "customer" | "partner" | undefined,
      limit,
      offset,
    });
    const nextOffset = offset + data.length;
    return apiPaginated(data, nextOffset < total ? String(nextOffset) : null, headers);
  } catch (err) {
    return apiError(500, `Could not read finds: ${(err as Error).message}`, headers);
  }
}
