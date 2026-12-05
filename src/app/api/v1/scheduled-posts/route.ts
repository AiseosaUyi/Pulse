// Server-to-server entry into the publish queue, for posts a human already
// approved somewhere else (Sippy Admin's marketing approvals).
//
// POST (publish:write): creates one scheduled_posts row, source 'api'.
//   schedule=true and a connected account for the platform -> 'scheduled'
//   and enqueued like a Composer post; otherwise it waits as a 'draft' for
//   someone to add a picture and schedule it in Pulse. `externalRef` makes
//   the call idempotent per tenant: a retry returns the existing row.
// GET ?ids=a,b (publish:read): status of those posts, so the caller can
//   track scheduled -> published / failed.
//
// Needs migration 121 (facebook + 'api' source + external_ref/note).

import { z } from "zod";
import { requireApiContext } from "@/lib/api/context";
import { corsHeaders, corsPreflight } from "@/lib/api/cors";
import { apiError, apiOk } from "@/lib/api/respond";
import { enqueueAt, isQStashConfigured, QSTASH_MAX_DELAY_DAYS } from "@/lib/qstash";
import { appUrl } from "@/lib/integrations/platform-oauth";

export const dynamic = "force-dynamic";

const METHODS = "GET, POST";
const SELECT = "id, platform, status, scheduled_for, posted_at, platform_post_url, error_message, external_ref";

const Body = z.object({
  platform: z.enum(["linkedin", "instagram", "tiktok", "youtube", "facebook"]),
  content: z.string().trim().min(1).max(5000),
  note: z.string().max(2000).nullable().optional(),
  externalRef: z.string().trim().min(1).max(200).nullable().optional(),
  schedule: z.boolean().optional(),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
});

interface Row {
  id: string;
  platform: string;
  status: string;
  scheduled_for: string | null;
  posted_at: string | null;
  platform_post_url: string | null;
  error_message: string | null;
  external_ref: string | null;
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

  // Only schedule when a time was given, it is in the future and the
  // tenant has an account connected for that platform. Otherwise the post
  // waits as a draft, so nothing fails silently at publish time.
  let scheduledFor: Date | null = b.scheduledFor ? new Date(b.scheduledFor) : null;
  let schedule = Boolean(b.schedule && scheduledFor && scheduledFor.getTime() > Date.now());
  if (schedule) {
    const { data: conn } = await admin
      .from("platform_connections")
      .select("id")
      .eq("tenant_slug", tenantSlug)
      .eq("platform", b.platform)
      .maybeSingle();
    if (!conn) schedule = false;
  }
  if (!scheduledFor || Number.isNaN(scheduledFor.getTime())) scheduledFor = new Date();

  const { data: row, error } = await admin
    .from("scheduled_posts")
    .insert({
      tenant_slug: tenantSlug,
      platform: b.platform,
      content: b.content,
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

  const daysUntil = (scheduledFor.getTime() - Date.now()) / 86_400_000;
  if (schedule && isQStashConfigured() && daysUntil <= QSTASH_MAX_DELAY_DAYS) {
    try {
      const msgId = await enqueueAt({
        url: appUrl(b.platform === "instagram" ? "/api/webhooks/qstash-ig-publish" : "/api/webhooks/qstash-publish"),
        body: { scheduledPostId: (row as Row).id, tenantSlug, platform: b.platform },
        notBefore: scheduledFor,
      });
      await admin.from("scheduled_posts").update({ qstash_message_id: msgId }).eq("id", (row as Row).id);
    } catch {
      // The schedule-flush cron re-enqueues scheduled rows with no message id.
    }
  }

  return apiOk({ data: out(row as Row) }, headers, 201);
}
