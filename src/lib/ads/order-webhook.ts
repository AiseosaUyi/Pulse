// Pure rules for the orders webhook (src/app/api/orders/webhook/route.ts):
// parse the body, decide the order's next status, strip customer data
// before anything is stored, and decide whether (and as which event) a
// server-side conversion is sent. No I/O, no clock: callers pass `now`.
// Tested in tests/unit/order-webhook.test.ts.

import { WIN_META_EVENT, type Playbook, type WinKind } from "@/lib/ads/playbook";

export const ORDER_STATUSES = ["created", "paid", "fulfilled", "refunded", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_CHANNELS = ["web", "whatsapp", "phone", "dm"] as const;
export type OrderChannel = (typeof ORDER_CHANNELS)[number];

/** Statuses that count as a win (a real, completed order). */
export const WIN_STATUSES: ReadonlySet<OrderStatus> = new Set(["paid", "fulfilled"]);

/** Meta drops server events older than 7 days. Keep a small margin. */
export const MAX_EVENT_AGE_SECONDS = 7 * 24 * 3600 - 600;

/** order_events.event written once a conversion reached at least one ad platform. */
export const CONVERSION_SENT_EVENT = "conversion_sent";
export const CONVERSION_SKIPPED_EVENT = "conversion_skipped";

export interface OrderCustomer {
  email?: string;
  phone?: string;
  ip?: string;
  userAgent?: string;
  fbc?: string;
  fbp?: string;
  ttclid?: string;
}

export interface ParsedOrderWebhook {
  externalId: string | null;
  status: OrderStatus;
  channel: OrderChannel;
  amount: number | null;
  currency: string;
  source: string | null;
  utm: { source: string | null; medium: string | null; campaign: string | null; content: string | null };
  /** Unix seconds; null when the body had none (caller uses now). */
  eventTime: number | null;
  eventSourceUrl: string | null;
  /** Meta event id the store's own pixel / Conversions API used for this sale, so Meta counts it once. */
  eventId: string | null;
  customer: OrderCustomer | null;
}

export type ParseResult = { ok: true; order: ParsedOrderWebhook } | { ok: false; error: string };

const str = (v: unknown, max = 500): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/**
 * Reads the agreed body. `status` must be one of ORDER_STATUSES when given
 * (an unknown status is a sender bug, reported as 400 rather than silently
 * stored as "created"); missing status means "created", as before.
 */
export function parseOrderWebhookBody(body: Record<string, unknown>): ParseResult {
  const statusRaw = typeof body.status === "string" ? body.status.trim().toLowerCase() : null;
  if (statusRaw && !(ORDER_STATUSES as readonly string[]).includes(statusRaw)) {
    return { ok: false, error: `Unknown status "${statusRaw}". Use one of: ${ORDER_STATUSES.join(", ")}` };
  }
  const channelRaw = typeof body.channel === "string" ? body.channel.trim().toLowerCase() : "web";
  const amountRaw = typeof body.amount === "string" && body.amount.trim() !== "" ? Number(body.amount) : body.amount;
  const amount = typeof amountRaw === "number" && Number.isFinite(amountRaw) && amountRaw >= 0 ? amountRaw : null;
  const currencyRaw = str(body.currency, 10)?.toUpperCase() ?? null;
  const eventTimeRaw = typeof body.event_time === "string" ? Number(body.event_time) : body.event_time;
  const eventTime =
    typeof eventTimeRaw === "number" && Number.isFinite(eventTimeRaw) && eventTimeRaw > 0
      ? Math.floor(eventTimeRaw > 1e12 ? eventTimeRaw / 1000 : eventTimeRaw) // tolerate milliseconds
      : null;
  const url = str(body.event_source_url, 1000);
  const externalIdRaw = typeof body.external_id === "number" ? String(body.external_id) : body.external_id;

  const c = body.customer && typeof body.customer === "object" ? (body.customer as Record<string, unknown>) : null;
  const customer: OrderCustomer | null = c
    ? {
        email: str(c.email, 320) ?? undefined,
        phone: str(c.phone, 40) ?? undefined,
        ip: str(c.ip, 64) ?? undefined,
        userAgent: str(c.user_agent, 1000) ?? undefined,
        fbc: str(c.fbc, 500) ?? undefined,
        fbp: str(c.fbp, 500) ?? undefined,
        ttclid: str(c.ttclid, 500) ?? undefined,
      }
    : null;

  return {
    ok: true,
    order: {
      externalId: str(externalIdRaw, 200),
      status: (statusRaw as OrderStatus | null) ?? "created",
      channel: (ORDER_CHANNELS as readonly string[]).includes(channelRaw) ? (channelRaw as OrderChannel) : "web",
      amount,
      currency: currencyRaw && /^[A-Z]{3}$/.test(currencyRaw) ? currencyRaw : "NGN",
      source: str(body.source, 200),
      utm: {
        source: str(body.utm_source, 200),
        medium: str(body.utm_medium, 200),
        campaign: str(body.utm_campaign, 200),
        content: str(body.utm_content, 200),
      },
      eventTime,
      eventSourceUrl: url && /^https?:\/\//i.test(url) ? url : null,
      eventId: str(typeof body.event_id === "number" ? String(body.event_id) : body.event_id, 200),
      customer,
    },
  };
}

const RANK: Record<OrderStatus, number> = { created: 0, paid: 1, fulfilled: 2, refunded: 3, cancelled: 3 };

/**
 * The status to store when `incoming` arrives for an order currently at
 * `current`. Webhooks can arrive late or out of order: a "created" after
 * "paid" never moves the order back. Refunded and cancelled always apply
 * and are final.
 */
export function nextOrderStatus(current: OrderStatus | null, incoming: OrderStatus): OrderStatus {
  if (!current) return incoming;
  if (current === "refunded" || current === "cancelled") return current;
  return RANK[incoming] >= RANK[current] ? incoming : current;
}

const PII_TOP_LEVEL_KEYS = ["customer", "email", "phone", "customer_email", "customer_phone", "name", "customer_name", "address", "ip", "user_agent"];

/**
 * What may be stored in order_events.meta: the body without customer data.
 * Keeps only whether each identifier was present, which is enough to debug
 * match quality without holding anyone's email or phone number.
 */
export function storableOrderBody(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) if (!PII_TOP_LEVEL_KEYS.includes(k)) out[k] = v;
  const c = body.customer && typeof body.customer === "object" ? (body.customer as Record<string, unknown>) : null;
  if (c) {
    out.customer_signals = {
      email: typeof c.email === "string" && c.email.trim() !== "",
      phone: typeof c.phone === "string" && c.phone.trim() !== "",
      ip: typeof c.ip === "string" && c.ip.trim() !== "",
      user_agent: typeof c.user_agent === "string" && c.user_agent.trim() !== "",
      fbc: typeof c.fbc === "string" && c.fbc.trim() !== "",
      fbp: typeof c.fbp === "string" && c.fbp.trim() !== "",
    };
  }
  return out;
}

/** event_time to send, or why the conversion cannot be sent. Future times are clamped to now. */
export function resolveEventTime(eventTime: number | null, nowSeconds: number): { ok: true; eventTime: number } | { ok: false; reason: string } {
  if (eventTime == null) return { ok: true, eventTime: nowSeconds };
  if (eventTime > nowSeconds) return { ok: true, eventTime: nowSeconds };
  if (nowSeconds - eventTime > MAX_EVENT_AGE_SECONDS) {
    return { ok: false, reason: "event_time is more than 7 days old; Meta would reject it" };
  }
  return { ok: true, eventTime };
}

/** TikTok Events API standard event for each win. */
export const WIN_TIKTOK_EVENT: Record<WinKind, string> = {
  purchase: "CompletePayment",
  ticket: "CompletePayment",
  signup: "CompleteRegistration",
  lead: "SubmitForm",
  chat: "Contact",
};

export type ConversionDecision =
  | { send: true; metaEvent: string; tiktokEvent: string }
  | { send: false; reason: string };

/**
 * Whether this webhook call should send a server-side conversion.
 * - only on a win status (paid / fulfilled), never for created, refunded or cancelled;
 * - at most once per order (`alreadySent` comes from order_events);
 * - no playbook configured: today's behaviour, Purchase;
 * - playbook configured: the win's event, only when wins come from the orders webhook.
 */
export function conversionDecision(input: {
  status: OrderStatus;
  alreadySent: boolean;
  playbook: Playbook;
  playbookConfigured: boolean;
}): ConversionDecision {
  if (!WIN_STATUSES.has(input.status)) return { send: false, reason: `status ${input.status} is not a win` };
  if (input.alreadySent) return { send: false, reason: "conversion already sent for this order" };
  if (!input.playbookConfigured) return { send: true, metaEvent: "Purchase", tiktokEvent: "CompletePayment" };
  const src = input.playbook.winSource;
  if (src !== "orders_webhook" && src !== "both") {
    return { send: false, reason: `playbook counts wins from ${src}, not the orders webhook` };
  }
  const kind = input.playbook.win.kind;
  return { send: true, metaEvent: WIN_META_EVENT[kind].pixelEvent, tiktokEvent: WIN_TIKTOK_EVENT[kind] };
}

/**
 * Meta action_source for an order. Meta requires a user agent (and a source
 * URL) for "website" events, so a web order reported without one is sent as
 * "system_generated" instead of being rejected.
 */
export function metaActionSource(channel: OrderChannel, hasUserAgent: boolean): "website" | "chat" | "phone_call" | "system_generated" {
  if (channel === "whatsapp" || channel === "dm") return "chat";
  if (channel === "phone") return "phone_call";
  return hasUserAgent ? "website" : "system_generated";
}
