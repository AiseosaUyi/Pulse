// Server-to-server entry into the publish queue, for posts a human already
// approved somewhere else (Sippy Admin's marketing approvals).
//
// POST (publish:write): creates one scheduled_posts row, source 'api'.
//   Pulse does not post to social accounts: the row is a plan. With
//   schedule=true and a future time it is 'scheduled' (planned for that
//   time); otherwise it waits as a 'draft'. Someone posts it by hand and
//   records it through the manual publish queue (pulse_publish_queue,
//   pulse_record_published). `externalRef` makes
//   the call idempotent per tenant: a retry returns the existing row.
//   `mediaUrls` (optional, https, up to 10 JPEG/PNG/WebP images) attaches
//   images: each is copied into Pulse storage (R2) and its key stored in
//   media_paths, the same field the publish queue reads, so an Instagram
//   post with media publishes like any other. An Instagram post without
//   media always waits as a draft, since Instagram rejects text-only posts.
// GET ?ids=a,b (publish:read): status of those posts, so the caller can
//   track scheduled -> published / failed, plus their media URLs.
//
// Needs migration 121 (facebook + 'api' source + external_ref/note).

import { z } from "zod";
import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import {
  MAX_POST_MEDIA,
  RemoteMediaError,
  importPostMedia,
  isAcceptableMediaUrl,
  mediaPathToUrl,
} from "@/lib/storage/remote-media";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST";
const SELECT = "id, platform, status, scheduled_for, posted_at, platform_post_url, error_message, external_ref, media_paths";

const Body = z.object({
  platform: z.enum(["linkedin", "instagram", "tiktok", "youtube", "facebook"]),
  content: z.string().trim().min(1).max(5000),
  note: z.string().max(2000).nullable().optional(),
  externalRef: z.string().trim().min(1).max(200).nullable().optional(),
  schedule: z.boolean().optional(),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  mediaUrls: z
    .array(
      z
        .string()
        .trim()
        .max(2000)
        .refine(isAcceptableMediaUrl, "Each media URL must be a public https URL")
    )
    .max(MAX_POST_MEDIA)
    .nullable()
    .optional(),
});

// Platforms that cannot publish without an image.
const NEEDS_MEDIA = new Set(["instagram"]);

interface Row {
  id: string;
  platform: string;
  status: string;
  scheduled_for: string | null;
  posted_at: string | null;
  platform_post_url: string | null;
  error_message: string | null;
  external_ref: string | null;
  media_paths: string[] | null;
}

function out(r: Row) {
  return {
    id: r.id,
    platform: r.platform,
    status: r.status,
    scheduledFor: r.scheduled_for,
    postedAt: r.posted_at,
    platformPostUrl: r.platform_post_url,
    errorMessage: r.error_message,
    externalRef: r.external_ref,
    mediaUrls: (r.media_paths ?? []).map(mediaPathToUrl).filter((u): u is string => Boolean(u)),
  };
}

export function OPTIONS() {
  return corsPreflight(METHODS);
}

export async function GET(req: Request) {
  const ctx = await requireApiContext(req, "publish:read", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin } = ctx.context;
  const headers = corsHeaders(METHODS);

  const ids = (new URL(req.url).searchParams.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f-]{36}$/i.test(s))
    .slice(0, 100);
  if (!ids.length) return apiError(400, "Pass ids=<uuid>,<uuid>", headers);

  const { data, error } = await admin.from("scheduled_posts").select(SELECT).eq("tenant_slug", tenantSlug).in("id", ids);
  if (error) return apiError(500, error.message, headers);
  return apiOk({ data: ((data ?? []) as Row[]).map(out) }, headers);
}

export async function POST(req: Request) {
  const ctx = await requireApiContext(req, "publish:write", METHODS);
  if (!ctx.ok) return ctx.response;
  const { tenantSlug, admin, createdBy } = ctx.context;
  const headers = corsHeaders(METHODS);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return apiError(400, "Invalid body", headers, parsed.error.issues);
  const b = parsed.data;

  if (b.externalRef) {
    const { data: existing } = await admin
      .from("scheduled_posts")
      .select(SELECT)
      .eq("tenant_slug", tenantSlug)
      .eq("external_ref", b.externalRef)
      .maybeSingle();
    if (existing) return apiOk({ data: out(existing as Row), duplicate: true }, headers);
  }

  const mediaUrls = [...new Set(b.mediaUrls ?? [])];
  let mediaPaths: string[] = [];
  if (mediaUrls.length) {
    try {
      mediaPaths = await importPostMedia(tenantSlug, mediaUrls);
    } catch (err) {
      if (err instanceof RemoteMediaError) {
        const status = err.reason === "upload_failed" ? 502 : err.reason === "fetch_failed" ? 422 : 400;
        return apiError(status, `Media rejected (${err.reason}): ${err.message}`, headers);
      }
      throw err;
    }
  }

  // Planned for a time only when one was given and it is in the future.
  let scheduledFor: Date | null = b.scheduledFor ? new Date(b.scheduledFor) : null;
  let schedule = Boolean(b.schedule && scheduledFor && scheduledFor.getTime() > Date.now());
  if (NEEDS_MEDIA.has(b.platform) && !mediaPaths.length) schedule = false;
  if (!scheduledFor || Number.isNaN(scheduledFor.getTime())) scheduledFor = new Date();

  const { data: row, error } = await admin
    .from("scheduled_posts")
    .insert({
      tenant_slug: tenantSlug,
      platform: b.platform,
      content: b.content,
      media_paths: mediaPaths,
      note: b.note ?? null,
      external_ref: b.externalRef ?? null,
      scheduled_for: scheduledFor.toISOString(),
      status: schedule ? "scheduled" : "draft",
      source: "api",
      created_by: createdBy,
    })
    .select(SELECT)
    .single();
  if (error || !row) return apiError(500, error?.message ?? "Insert failed", headers);

  return apiOk({ data: out(row as Row) }, headers, 201);
}
