import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  conversionDecision,
  metaActionSource,
  nextOrderStatus,
  parseOrderWebhookBody,
  resolveEventTime,
  storableOrderBody,
  MAX_EVENT_AGE_SECONDS,
} from "@/lib/ads/order-webhook";
import { metaHashedEmail, metaHashedPhone, normalizePhoneDigits, tiktokHashedPhone } from "@/lib/attribution/customer-hash";
import { parsePlaybook, playbookFromPreset } from "@/lib/ads/playbook";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const fullBody = {
  external_id: "ord_123",
  status: "paid",
  channel: "whatsapp",
  amount: 15500,
  currency: "ngn",
  source: "store-backend",
  utm_source: "facebook",
  utm_medium: "paid",
  utm_campaign: "weekend-promo",
  utm_content: "ad-1",
  event_time: 1765650000,
  event_source_url: "https://shop.example/checkout",
  customer: { email: " Ada@Example.com ", phone: "+234 803 000 0000", ip: "1.2.3.4", user_agent: "UA", fbc: "fb.1.1.abc", fbp: "fb.1.1.123" },
};

describe("parseOrderWebhookBody", () => {
  it("reads every agreed field", () => {
    const r = parseOrderWebhookBody(fullBody);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.order).toMatchObject({
      externalId: "ord_123",
      status: "paid",
      channel: "whatsapp",
      amount: 15500,
      currency: "NGN",
      source: "store-backend",
      utm: { source: "facebook", medium: "paid", campaign: "weekend-promo", content: "ad-1" },
      eventTime: 1765650000,
      eventSourceUrl: "https://shop.example/checkout",
    });
    expect(r.order.customer?.userAgent).toBe("UA");
    expect(r.order.eventId).toBeNull();
  });

  it("keeps the store's own Meta event id so Meta counts the sale once", () => {
    const r = parseOrderWebhookBody({ ...fullBody, event_id: "PSK_ref_9" });
    expect(r.ok && r.order.eventId).toBe("PSK_ref_9");
  });

  it("rejects an unknown status instead of storing it as created", () => {
    const r = parseOrderWebhookBody({ external_id: "x", status: "delivered" });
    expect(r.ok).toBe(false);
  });

  it("defaults: missing status is created, unknown channel is web, bad url dropped, ms event_time tolerated", () => {
    const r = parseOrderWebhookBody({ external_id: 42, channel: "fax", event_source_url: "javascript:alert(1)", event_time: 1765650000123 });
    expect(r.ok && r.order.status).toBe("created");
    expect(r.ok && r.order.channel).toBe("web");
    expect(r.ok && r.order.externalId).toBe("42");
    expect(r.ok && r.order.eventSourceUrl).toBeNull();
    expect(r.ok && r.order.eventTime).toBe(1765650000);
  });
});

describe("nextOrderStatus", () => {
  it("never moves an order back", () => {
    expect(nextOrderStatus("paid", "created")).toBe("paid");
    expect(nextOrderStatus("fulfilled", "paid")).toBe("fulfilled");
    expect(nextOrderStatus("created", "paid")).toBe("paid");
    expect(nextOrderStatus(null, "fulfilled")).toBe("fulfilled");
  });
  it("refunded and cancelled always apply and are final", () => {
    expect(nextOrderStatus("fulfilled", "refunded")).toBe("refunded");
    expect(nextOrderStatus("cancelled", "paid")).toBe("cancelled");
    expect(nextOrderStatus("refunded", "fulfilled")).toBe("refunded");
  });
});

describe("storableOrderBody", () => {
  it("drops customer data and keeps only presence flags", () => {
    const stored = storableOrderBody({ ...fullBody, email: "top@level.com" });
    const text = JSON.stringify(stored);
    expect(text).not.toContain("Ada@Example.com");
    expect(text).not.toContain("803");
    expect(text).not.toContain("1.2.3.4");
    expect(text).not.toContain("top@level.com");
    expect(stored.customer).toBeUndefined();
    expect(stored.customer_signals).toEqual({ email: true, phone: true, ip: true, user_agent: true, fbc: true, fbp: true });
    expect(stored.utm_source).toBe("facebook");
    expect(stored.external_id).toBe("ord_123");
  });
});

describe("resolveEventTime", () => {
  const now = 1_800_000_000;
  it("defaults to now and clamps the future", () => {
    expect(resolveEventTime(null, now)).toEqual({ ok: true, eventTime: now });
    expect(resolveEventTime(now + 500, now)).toEqual({ ok: true, eventTime: now });
  });
  it("keeps a recent time and refuses one older than 7 days", () => {
    expect(resolveEventTime(now - 3600, now)).toEqual({ ok: true, eventTime: now - 3600 });
    expect(resolveEventTime(now - MAX_EVENT_AGE_SECONDS - 1, now).ok).toBe(false);
  });
});

describe("conversionDecision", () => {
  const unconfigured = parsePlaybook(undefined);
  it("no playbook: Purchase on paid or fulfilled, as before", () => {
    expect(conversionDecision({ status: "paid", alreadySent: false, playbook: unconfigured.playbook, playbookConfigured: false })).toEqual({
      send: true,
      metaEvent: "Purchase",
      tiktokEvent: "CompletePayment",
    });
  });
  it("never on created, refunded or cancelled, and at most once", () => {
    for (const status of ["created", "refunded", "cancelled"] as const) {
      expect(conversionDecision({ status, alreadySent: false, playbook: unconfigured.playbook, playbookConfigured: false }).send).toBe(false);
    }
    expect(conversionDecision({ status: "fulfilled", alreadySent: true, playbook: unconfigured.playbook, playbookConfigured: false }).send).toBe(false);
  });
  it("uses the playbook's win event when wins come from the orders webhook", () => {
    const signup = { ...playbookFromPreset("education", "GH"), winSource: "orders_webhook" as const };
    expect(conversionDecision({ status: "paid", alreadySent: false, playbook: signup, playbookConfigured: true })).toEqual({
      send: true,
      metaEvent: "CompleteRegistration",
      tiktokEvent: "CompleteRegistration",
    });
    const tickets = playbookFromPreset("events", "NG");
    expect(conversionDecision({ status: "paid", alreadySent: false, playbook: { ...tickets, winSource: "both" }, playbookConfigured: true })).toMatchObject({ send: true, metaEvent: "Purchase" });
  });
  it("does not send when the playbook counts wins from the pixel or nowhere", () => {
    const pb = playbookFromPreset("leads", "NG"); // winSource pixel
    expect(conversionDecision({ status: "paid", alreadySent: false, playbook: pb, playbookConfigured: true }).send).toBe(false);
    expect(conversionDecision({ status: "paid", alreadySent: false, playbook: { ...pb, winSource: "none" }, playbookConfigured: true }).send).toBe(false);
  });
});

describe("metaActionSource", () => {
  it("maps channels and avoids website without a user agent", () => {
    expect(metaActionSource("web", true)).toBe("website");
    expect(metaActionSource("web", false)).toBe("system_generated");
    expect(metaActionSource("whatsapp", false)).toBe("chat");
    expect(metaActionSource("dm", true)).toBe("chat");
    expect(metaActionSource("phone", false)).toBe("phone_call");
  });
});

describe("customer hashing", () => {
  it("email: trimmed and lowercased before SHA-256", () => {
    expect(metaHashedEmail(" Ada@Example.com ")).toBe(sha("ada@example.com"));
    expect(metaHashedEmail("not-an-email")).toBeUndefined();
  });
  it("phone: digits only with country code", () => {
    expect(normalizePhoneDigits("+234 803 000 0000")).toBe("2348030000000");
    expect(normalizePhoneDigits("00234-803-000-0000")).toBe("2348030000000");
    expect(normalizePhoneDigits("08030000000", "NG")).toBe("2348030000000");
    expect(normalizePhoneDigits("0244000000", "GH")).toBe("233244000000");
    expect(normalizePhoneDigits("08030000000", "ZZ")).toBeNull();
    expect(metaHashedPhone("0803 000 0000", "NG")).toBe(sha("2348030000000"));
  });
  it("TikTok phone is hashed in E.164", () => {
    expect(tiktokHashedPhone("+2348030000000")).toBe(sha("+2348030000000"));
  });
});
