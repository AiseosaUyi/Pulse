// Commerce webhook: the store (e.g. a storefront backend) POSTs here every
// time an order changes status, so an order can be attributed back to a
// campaign and reported to the ad platforms as a win.
//
// Auth: `Authorization: Bearer <tenant API token>` (Settings, Integrations,
// API tokens). Any valid, unrevoked token of the tenant works; no scope is
// required, so existing tokens keep working.
//
// Body (JSON; everything optional except external_id and status):
//   external_id, status (created|paid|fulfilled|refunded|cancelled),
//   channel (web|whatsapp|phone|dm), amount (main currency units), currency,
//   source, utm_source, utm_medium, utm_campaign, utm_content,
//   event_time (unix seconds), event_source_url, event_id (the Meta event
//   id the store's own pixel used for this sale, for dedup),
//   customer { email, phone, ip, user_agent, fbc, fbp }
//
// One order row per (tenant, external_id); every call appends an
// order_events row. Customer data is never stored: it is used in memory,
// hashed, for the Conversions API push and dropped. The conversion is sent
// at most once per order, on the first paid or fulfilled status. Rules live
// in src/lib/ads/order-webhook.ts (pure, unit tested).

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { extractBearer, resolveApiToken } from "@/lib/api-tokens";
import { fireOrderConversionEvents } from "@/lib/attribution/ads-conversions";
import { parsePlaybook } from "@/lib/ads/playbook";
import {
  CONVERSION_SENT_EVENT,
  CONVERSION_SKIPPED_EVENT,
  conversionDecision,
  metaActionSource,
  nextOrderStatus,
  parseOrderWebhookBody,
  resolveEventTime,
  storableOrderBody,
  type OrderStatus,
} from "@/lib/ads/order-webhook";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: CORS_HEADERS });

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: Request) {
  const auth = await resolveApiToken(extractBearer(req) ?? "");
  if (!auth) return json({ error: "Unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    const raw = (await req.json()) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return json({ error: "Body must be a JSON object" }, 400);
    body = raw as Record<string, unknown>;
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const parsed = parseOrderWebhookBody(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const input = parsed.order;
  const tenantSlug = auth.tenantSlug;
  const admin = createAdminClient();
  const nowSeconds = Math.floor(Date.now() / 1000);

  // Fields only overwrite what is stored when the call carries them, so a
  // later "paid" without UTMs never wipes the UTMs the "created" call had.
  const provided: Record<string, unknown> = { channel: input.channel, currency: input.currency };
  if (input.source) provided.source = input.source;
  if (input.utm.campaign) provided.utm_campaign = input.utm.campaign;
  if (input.utm.content) provided.utm_content = input.utm.content;
  if (input.amount != null) provided.amount = input.amount;

  const findExisting = async () =>
    input.externalId
      ? (
          await admin
            .from("orders")
            .select("id, status")
            .eq("tenant_slug", tenantSlug)
            .eq("external_id", input.externalId)
            .maybeSingle()
        ).data
      : null;

  let orderId: string;
  let finalStatus: OrderStatus;
  const existing = await findExisting();

  if (existing) {
    finalStatus = nextOrderStatus(existing.status as OrderStatus, input.status);
    const { error } = await admin.from("orders").update({ ...provided, status: finalStatus }).eq("id", existing.id);
    if (error) return json({ error: error.message }, 500);
    orderId = existing.id;
  } else {
    finalStatus = input.status;
    const insertRow = {
      tenant_slug: tenantSlug,
      external_id: input.externalId,
      ...provided,
      status: finalStatus,
      // A backfilled order keeps the time it happened, so attribution windows line up.
      ...(input.eventTime && input.eventTime <= nowSeconds ? { created_at: new Date(input.eventTime * 1000).toISOString() } : {}),
    };
    const { data, error } = await admin.from("orders").insert(insertRow).select("id").single();
    if (data) {
      orderId = data.id;
    } else if (input.externalId && error?.code === "23505") {
      // Two calls for a new order raced and the other one inserted first: apply as an update.
      const row = await findExisting();
      if (!row) return json({ error: "Order write failed" }, 500);
      finalStatus = nextOrderStatus(row.status as OrderStatus, input.status);
      const { error: upErr } = await admin.from("orders").update({ ...provided, status: finalStatus }).eq("id", row.id);
      if (upErr) return json({ error: upErr.message }, 500);
      orderId = row.id;
    } else {
      return json({ error: error?.message ?? "Order write failed" }, 500);
    }
  }

  // History row for every call, without customer data.
  await admin.from("order_events").insert({
    order_id: orderId,
    tenant_slug: tenantSlug,
    event: input.status,
    meta: {
      body: storableOrderBody(body),
      stored_status: finalStatus,
      utm_source: input.utm.source,
      utm_medium: input.utm.medium,
    },
  });

  // Server-side conversion (Meta CAPI / TikTok Events API). Awaited so it
  // finishes before the function returns; never throws.
  let conversion: { sent: boolean; event?: string; reason?: string } = { sent: false };
  if (input.status === "paid" || input.status === "fulfilled") {
    const [{ data: sentRows }, { data: tenantRow }] = await Promise.all([
      admin.from("order_events").select("id").eq("order_id", orderId).eq("event", CONVERSION_SENT_EVENT).limit(1),
      admin.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle(),
    ]);
    const settings = (tenantRow?.settings ?? {}) as Record<string, unknown>;
    const adsSettings = settings.ads && typeof settings.ads === "object" ? (settings.ads as Record<string, unknown>) : {};
    const { playbook, configured } = parsePlaybook(adsSettings.playbook);

    const decision = conversionDecision({
      // A late "paid" for an order already refunded or cancelled is not a win.
      status: finalStatus === "refunded" || finalStatus === "cancelled" ? finalStatus : input.status,
      alreadySent: (sentRows ?? []).length > 0,
      playbook,
      playbookConfigured: configured,
    });
    const time = resolveEventTime(input.eventTime, nowSeconds);

    if (!decision.send) {
      conversion = { sent: false, reason: decision.reason };
    } else if (!time.ok) {
      conversion = { sent: false, reason: time.reason };
      await admin.from("order_events").insert({
        order_id: orderId,
        tenant_slug: tenantSlug,
        event: CONVERSION_SKIPPED_EVENT,
        meta: { reason: time.reason, event_time: input.eventTime },
      });
    } else {
      const push = await fireOrderConversionEvents({
        tenantSlug,
        orderId,
        // The store's order id, so a browser pixel fire using the same id is deduplicated by Meta.
        eventId: input.eventId ?? input.externalId ?? orderId,
        metaEventName: decision.metaEvent,
        tiktokEventName: decision.tiktokEvent,
        amount: input.amount,
        currency: input.currency,
        eventTime: time.eventTime,
        eventSourceUrl: input.eventSourceUrl ?? undefined,
        actionSource: metaActionSource(input.channel, !!input.customer?.userAgent),
        country: playbook.country,
        customer: input.customer ?? undefined,
      });
      if (push.sent > 0) {
        conversion = { sent: true, event: decision.metaEvent };
        await admin.from("order_events").insert({
          order_id: orderId,
          tenant_slug: tenantSlug,
          event: CONVERSION_SENT_EVENT,
          meta: { meta_event: decision.metaEvent, tiktok_event: decision.tiktokEvent, sent: push.sent, failed: push.failed, event_time: time.eventTime },
        });
      } else {
        // Nothing reached a platform (no pixel set up, or every push failed):
        // not marked as sent, so a later fulfilled call can try again.
        const reason = push.attempted === 0 ? "no ad account with a pixel and Conversions API token" : "every platform push failed";
        conversion = { sent: false, reason };
        if (push.attempted > 0) {
          await admin.from("order_events").insert({
            order_id: orderId,
            tenant_slug: tenantSlug,
            event: CONVERSION_SKIPPED_EVENT,
            meta: { reason, errors: push.errors },
          });
        }
      }
    }
  }

  return json({ ok: true, orderId, status: finalStatus, conversion }, 200);
}
