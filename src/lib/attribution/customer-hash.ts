// Customer identifiers for server-side conversion events, normalised and
// SHA-256 hashed the way Meta (Conversions API) and TikTok (Events API)
// require. Pure: no I/O. Raw values never leave this process unhashed and
// are never stored. Tested in tests/unit/order-webhook.test.ts.
//
// Meta: email trimmed and lowercased; phone digits only, with the country
// code, no "+" or leading zeros. TikTok: email the same; phone in E.164
// ("+" and the country code) before hashing.

import { createHash } from "node:crypto";

/** Calling codes for turning a local number ("0803...") into an international one. */
const CALLING_CODES: Record<string, string> = {
  NG: "234",
  GH: "233",
  KE: "254",
  ZA: "27",
  UG: "256",
  TZ: "255",
  RW: "250",
  CM: "237",
  CI: "225",
  SN: "221",
  EG: "20",
  MA: "212",
  GB: "44",
  US: "1",
  CA: "1",
  AE: "971",
  IN: "91",
};

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return v.includes("@") && v.length >= 3 ? v : null;
}

/**
 * Digits only, with the country code. "+234 803 000 0000", "00234803..." and
 * (with country NG) "0803..." all become "2348030000000". Returns null when
 * nothing usable is left.
 */
export function normalizePhoneDigits(raw: string | null | undefined, country?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  let digits = trimmed.replace(/[^0-9]/g, "");
  if (!digits) return null;
  if (trimmed.startsWith("+")) return digits.length >= 7 ? digits : null;
  if (digits.startsWith("00")) digits = digits.slice(2);
  else if (digits.startsWith("0")) {
    const code = country ? CALLING_CODES[country.toUpperCase()] : undefined;
    if (!code) return null; // a local number we cannot place: better unsent than wrong
    digits = code + digits.replace(/^0+/, "");
  }
  return digits.length >= 7 ? digits : null;
}

export function metaHashedEmail(raw: string | null | undefined): string | undefined {
  const v = normalizeEmail(raw);
  return v ? sha256Hex(v) : undefined;
}

export function metaHashedPhone(raw: string | null | undefined, country?: string | null): string | undefined {
  const v = normalizePhoneDigits(raw, country);
  return v ? sha256Hex(v) : undefined;
}

export function tiktokHashedPhone(raw: string | null | undefined, country?: string | null): string | undefined {
  const v = normalizePhoneDigits(raw, country);
  return v ? sha256Hex(`+${v}`) : undefined;
}
