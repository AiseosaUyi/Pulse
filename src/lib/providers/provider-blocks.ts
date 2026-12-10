// Provider blocks: when a paid provider answers with a billing, quota or
// blocked error (Apify "outstanding invoices", Serper out of credits,
// Composio over its monthly quota), record it once per UTC day in
// provider_blocks (mig 123). Crons call isProviderBlockedToday() first and
// skip that provider for the rest of the day instead of failing every run;
// Needs You (setup-status.ts) and System health read the same rows so the
// owner hears about it.
//
// Everything here fails open: if the table is missing or a query errors,
// nothing is recorded and nothing is skipped.

import type { SupabaseClient } from "@supabase/supabase-js";

export type BlockableProvider = "apify" | "serper" | "composio";

export const PROVIDER_LABELS: Record<BlockableProvider, string> = {
  apify: "Apify",
  serper: "Serper",
  composio: "Composio",
};

/** What the owner should do, per provider. */
export const PROVIDER_FIX_HINTS: Record<BlockableProvider, string> = {
  apify: "Pay the open Apify invoice (console.apify.com, Billing). Trend scouting and Apify scrapers stop until then.",
  serper: "Top up Serper credits (serper.dev, Billing). Web search for competitor watch, discovery and rank checks stops until then.",
  composio: "Composio's monthly call quota is used up. Upgrade the plan or wait for the monthly reset. Ad insight syncs stop until then.",
};

const PATTERNS: Record<BlockableProvider, RegExp> = {
  apify:
    /outstanding invoice|unpaid invoice|payment required|insufficient (credit|fund)|platform usage (limit|exceeded)|monthly usage (hard )?limit|usage limit|account (is )?(suspended|blocked|disabled)|\b402\b/i,
  serper:
    /not enough credits|out of credits|credits? (exhausted|exceeded|used up|run out)|quota exhausted|monthly quota|payment required|\b402\b/i,
  composio:
    /quota|usage limit|(monthly|plan) limit|limit (exceeded|reached)|payment required|upgrade (your )?plan|insufficient credits|\b402\b/i,
};

/** A short reason when `message` is a billing/quota/blocked error, else null. Pure. */
export function detectProviderBlock(provider: BlockableProvider, message: string | null | undefined): string | null {
  if (!message) return null;
  if (!PATTERNS[provider].test(message)) return null;
  return message.replace(/\s+/g, " ").trim().slice(0, 300);
}

/** "2026-12-10" in UTC. */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Record a block for today. Writes at most one row per provider per day. */
export async function recordProviderBlock(
  admin: SupabaseClient,
  provider: BlockableProvider,
  reason: string,
  now: Date = new Date()
): Promise<void> {
  try {
    await admin
      .from("provider_blocks")
      .upsert(
        { provider, day: utcDay(now), reason: reason.slice(0, 300) },
        { onConflict: "provider,day", ignoreDuplicates: true }
      );
  } catch {
    // fail open
  }
}

/** Today's block reason for `provider`, or null. */
export async function isProviderBlockedToday(
  admin: SupabaseClient,
  provider: BlockableProvider,
  now: Date = new Date()
): Promise<string | null> {
  try {
    const { data, error } = await admin
      .from("provider_blocks")
      .select("reason")
      .eq("provider", provider)
      .eq("day", utcDay(now))
      .maybeSingle();
    if (error || !data) return null;
    return (data.reason as string) ?? "blocked";
  } catch {
    return null;
  }
}

/** If `message` is a block error, record it and return the reason. */
export async function noteProviderError(
  admin: SupabaseClient,
  provider: BlockableProvider,
  message: string | null | undefined,
  now: Date = new Date()
): Promise<string | null> {
  const reason = detectProviderBlock(provider, message);
  if (reason) await recordProviderBlock(admin, provider, reason, now);
  return reason;
}

export interface ProviderBlockRow {
  provider: BlockableProvider;
  day: string;
  reason: string;
  firstSeenAt: string;
}

/** Blocks from the last `days` days, newest first. */
export async function listRecentProviderBlocks(
  admin: SupabaseClient,
  days = 7,
  now: Date = new Date()
): Promise<ProviderBlockRow[]> {
  try {
    const since = utcDay(new Date(now.getTime() - (days - 1) * 86_400_000));
    const { data, error } = await admin
      .from("provider_blocks")
      .select("provider, day, reason, first_seen_at")
      .gte("day", since)
      .order("day", { ascending: false });
    if (error || !data) return [];
    return data.map((r) => ({
      provider: r.provider as BlockableProvider,
      day: r.day as string,
      reason: r.reason as string,
      firstSeenAt: r.first_seen_at as string,
    }));
  } catch {
    return [];
  }
}
