// Competitor set. `platforms` on each row is a snapshot
// (handle/followers/engagementRate/lastChecked). The weekly competitor
// watch (src/lib/intel/competitor-watch.ts) refreshes Instagram followers
// and lastChecked for tenants that turn it on; there is still no "latest
// deltas" computation (see docs/API-V1.md deviations).
//
// GET  intel:read  the set.
// POST admin       add one competitor. Add-only: a name the tenant already
//                  tracks (any case) returns the existing row, nothing changes.

import { z } from "zod";
import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { listCompetitors } from "@/lib/services/intelligence";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST";

const Body = z.object({
  name: z.string().trim().min(1).max(120),
  website: z.string().trim().max(200).nullable().optional(),
  type: z.enum(["direct", "aspirational", "adjacent"]).optional(),
  threatLevel: z.enum(["high", "medium", "low"]).optional(),
  instagramHandle: z.string().trim().max(60).nullable().optional(),
  strengths: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
  weaknesses: z.array(z.string().trim().min(1).max(200)).max(10).optional(),
});

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "intel:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;

  const data = await listCompetitors(admin, tenantSlug);
  return apiOk({ data }, corsHeaders(METHODS));
}

export async function POST(req: Request) {
  const ctx = await requireApiContext(req, "admin", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const b = parsed.data;

  const existing = (await listCompetitors(admin, tenantSlug)).find((c) => c.name.trim().toLowerCase() === b.name.toLowerCase());
  if (existing) return apiOk({ data: existing, duplicate: true }, headers);

  const handle = (b.instagramHandle ?? "").replace(/^@/, "").trim();
  const { error } = await admin.from("competitors").insert({
    tenant_id: tenantSlug,
    name: b.name,
    website: b.website ?? null,
    type: b.type ?? "direct",
    threat_level: b.threatLevel ?? "medium",
    strengths: b.strengths ?? [],
    weaknesses: b.weaknesses ?? [],
    // followers 0 and no lastChecked until the competitor watch fills them in.
    platforms: handle ? [{ platform: "instagram", handle: `@${handle}`, followers: 0, engagementRate: "" }] : [],
  });
  if (error) return apiError(500, error.message, headers);
  const created = (await listCompetitors(admin, tenantSlug)).find((c) => c.name === b.name) ?? null;
  return apiOk({ data: created }, headers, 201);
}
