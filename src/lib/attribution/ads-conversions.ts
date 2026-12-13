// Fires server-side conversion events (Meta CAPI, TikTok Events API) for a
// real order, to every ad account on the tenant that has pixel config set
// up. Best-effort by design — a CAPI/Events API failure must never affect
// order recording, which has already succeeded by the time this runs.
//
// Deliberately does NOT persist any customer PII passed in `customer`.
// Email and phone are normalised and SHA-256 hashed before they leave the
// process (customer-hash.ts); ip, user agent and click ids go to the
// platform as is and are discarded after. The orders webhook stores the
// body with `customer` removed (storableOrderBody in ads/order-webhook.ts).

import { createAdminClient } from "@/lib/supabase/admin";
import { decryptToken } from "@/lib/integrations/platform-crypto";
import { pushMetaConversionEvent } from "@/lib/integrations/meta-capi";
import { pushTikTokEvent } from "@/lib/integrations/tiktok-ads";
import { metaHashedEmail, tiktokHashedPhone } from "@/lib/attribution/customer-hash";
import type { MetaActionSource } from "@/lib/integrations/meta-capi";

export interface OrderConversionEvent {
  tenantSlug: string;
  orderId: string;
  /** Dedup key shared with any browser pixel fire for the same order. */
  eventId: string;
  /** Meta standard event, e.g. "Purchase". */
  metaEventName: string;
  /** TikTok standard event, e.g. "CompletePayment". */
  tiktokEventName: string;
  amount: number | null;
  currency: string;
  eventTime: number; // unix seconds
  eventSourceUrl?: string;
  actionSource?: MetaActionSource;
  /** ISO country, to put a calling code on a local phone number. */
  country?: string;
  customer?: {
    email?: string;
    phone?: string;
    ip?: string;
    userAgent?: string;
    fbc?: string;
    fbp?: string;
    ttclid?: string;
  };
}

export interface ConversionPushResult {
  /** Accounts with pixel config that were tried. */
  attempted: number;
  sent: number;
  failed: number;
  errors: string[];
}

/** Best-effort — every platform push is independently caught so one
 *  platform's failure (or simply not having CAPI configured) never affects
 *  another, and never throws back to the caller. */
export async function fireOrderConversionEvents(input: OrderConversionEvent): Promise<ConversionPushResult> {
  const result: ConversionPushResult = { attempted: 0, sent: 0, failed: 0, errors: [] };
  const admin = createAdminClient();
  const { data: accounts } = await admin
    .from("ad_accounts")
    .select("id, platform, connected_account_id, tiktok_connection_id, meta_pixel_id, meta_capi_token_enc, tiktok_pixel_code")
    .eq("tenant_slug", input.tenantSlug)
    .eq("status", "active");

  if (!accounts || accounts.length === 0) return result;

  await Promise.allSettled(
    accounts.map(async (acc) => {
      try {
        if (acc.platform === "meta" && acc.meta_pixel_id && acc.meta_capi_token_enc) {
          result.attempted++;
          await pushMetaConversionEvent(acc.meta_pixel_id, decryptToken(acc.meta_capi_token_enc), {
            eventName: input.metaEventName,
            eventId: input.eventId,
            eventTime: input.eventTime,
            eventSourceUrl: input.eventSourceUrl,
            actionSource: input.actionSource,
            email: input.customer?.email,
            phone: input.customer?.phone,
            country: input.country,
            clientIpAddress: input.customer?.ip,
            clientUserAgent: input.customer?.userAgent,
            fbc: input.customer?.fbc,
            fbp: input.customer?.fbp,
            value: input.amount ?? undefined,
            currency: input.currency,
          });
          result.sent++;
        } else if (acc.platform === "tiktok" && acc.tiktok_pixel_code && acc.tiktok_connection_id) {
          const { data: connRow } = await admin
            .from("tiktok_ads_connections")
            .select("access_token_enc, status")
            .eq("id", acc.tiktok_connection_id)
            .maybeSingle();
          if (!connRow || connRow.status !== "active") return;
          result.attempted++;
          // TikTok wants email and phone SHA-256 hashed (phone in E.164 first).
          await pushTikTokEvent(decryptToken(connRow.access_token_enc), {
            pixelCode: acc.tiktok_pixel_code,
            event: input.tiktokEventName,
            eventId: input.eventId,
            eventTime: input.eventTime,
            email: metaHashedEmail(input.customer?.email),
            phone: tiktokHashedPhone(input.customer?.phone, input.country),
            ip: input.customer?.ip,
            userAgent: input.customer?.userAgent,
            ttclid: input.customer?.ttclid,
            value: input.amount ?? undefined,
            currency: input.currency,
          });
          result.sent++;
        }
      } catch (err) {
        result.failed++;
        result.errors.push(`${acc.platform}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
        console.error(
          `[ads-conversions] failed to push order ${input.orderId} to ${acc.platform} ad account ${acc.id}`,
          err instanceof Error ? err.message : err
        );
      }
    })
  );
  return result;
}
