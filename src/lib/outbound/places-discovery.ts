// The plain weekly Google Maps search (tenants listed in
// PLACES_DISCOVERY_TENANTS with no finder settings) and the shared
// save-and-score step the nightly finder (finder.ts) also uses. Scores
// places and saves the good ones as qualified prospects. Research only:
// nothing is sent. The type and area lists below are only the weekly
// search's defaults; a tenant's finder settings replace them.

import type { SupabaseClient } from "@supabase/supabase-js";
import { searchPlaces, type Place } from "@/lib/scrape/serper-places";
import { upsertProspect } from "@/lib/services/outbound";

/** The weekly search's default place types and areas. Queries rotate so each run searches a new slice. */
export const DEFAULT_PLACE_TYPES = ["lounge", "bar", "night club", "cocktail bar", "hotel", "restaurant", "event planner", "wine shop"];
export const DEFAULT_AREAS = [
  "Lekki Lagos",
  "Victoria Island Lagos",
  "Ikoyi Lagos",
  "Ikeja Lagos",
  "Surulere Lagos",
  "Yaba Lagos",
  "Ajah Lagos",
  "Wuse Abuja",
  "Maitama Abuja",
  "Garki Abuja",
  "Gwarinpa Abuja",
  "Calabar",
];

/** All queries, in a fixed order. */
export function allQueries(types = DEFAULT_PLACE_TYPES, areas = DEFAULT_AREAS): string[] {
  return areas.flatMap((a) => types.map((t) => `${t} in ${a}`));
}

/** This run's slice: `count` queries starting where the last run stopped (by week number). */
export function queriesForRun(now: Date, count: number, queries = allQueries()): string[] {
  const week = Math.floor(now.getTime() / (7 * 86_400_000));
  const start = (week * count) % queries.length;
  return Array.from({ length: Math.min(count, queries.length) }, (_, i) => queries[(start + i) % queries.length]);
}

const FIT = /lounge|bar|pub|club|night|cocktail|wine|liquor|hotel|suite|resort|restaurant|grill|event|planner|cater/i;

const GENERIC_WORDS = new Set(["service", "services", "company", "agency", "office", "store", "shop", "center", "centre", "business"]);

/**
 * A fit test from a tenant's own segment words: each word of 4+ letters,
 * minus generic ones, trimmed to its stem ("event planner" matches
 * "Event Planning Service"). Null when there is nothing to match on.
 */
export function fitFromTerms(terms: string[]): RegExp | null {
  const words = [...new Set(terms.flatMap((t) => t.toLowerCase().split(/[^a-z0-9]+/)))].filter((w) => w.length >= 4 && !GENERIC_WORDS.has(w));
  if (!words.length) return null;
  return new RegExp(words.map((w) => w.slice(0, Math.max(4, w.length - 2))).join("|"), "i");
}

/** 0 to 100: a good-fit business we can call. Needs a phone to qualify. `fit` defaults to the weekly search's list. */
export function scorePlace(p: Place, fit: RegExp = FIT): { score: number; reason: string } {
  const why: string[] = [];
  let score = 0;
  const add = (points: number, note: string) => {
    score += points;
    why.push(note);
  };
  if (fit.test(`${p.category ?? ""} ${p.title}`)) add(40, p.category || "fits");
  if (p.phoneNumber) add(25, "has a phone");
  if ((p.rating ?? 0) >= 4) add(15, `rated ${p.rating}`);
  if ((p.ratingCount ?? 0) >= 200) add(15, `${p.ratingCount} reviews`);
  else if ((p.ratingCount ?? 0) >= 50) add(10, `${p.ratingCount} reviews`);
  if (p.website) add(5, "has a website");
  return { score: Math.min(100, score), reason: why.join(", ") };
}

/** City from a Google Maps address ("... , Lekki, Lagos 106104, Nigeria" → "Lagos"). */
export function cityOf(address?: string): string | null {
  if (!address) return null;
  for (const c of ["Lagos", "Abuja", "Calabar", "Port Harcourt", "Ibadan"]) if (address.includes(c)) return c;
  return null;
}

export interface PlacesRunResult {
  queries: number;
  found: number;
  saved: number;
  qualified: number;
  errors: string[];
}

/** Runs this week's slice of searches for a tenant and saves the results as prospects. */
export async function runPlacesDiscovery(admin: SupabaseClient, tenantSlug: string, now = new Date(), maxQueries = 24): Promise<PlacesRunResult> {
  const out: PlacesRunResult = { queries: 0, found: 0, saved: 0, qualified: 0, errors: [] };
  const seen = new Set<string>();
  for (const q of queriesForRun(now, maxQueries)) {
    out.queries++;
    let places: Place[] = [];
    try {
      places = await searchPlaces(q);
    } catch (err) {
      out.errors.push(`${q}: ${(err as Error).message}`);
      continue;
    }
    for (const p of places) {
      const key = p.cid || p.placeId || `${p.title}|${p.address}`;
      if (!p.title || seen.has(key)) continue;
      seen.add(key);
      out.found++;
      const saved = await savePlaceAsProspect(admin, tenantSlug, p, q);
      if (!saved) continue;
      out.saved++;
      if (saved.qualified) out.qualified++;
    }
  }
  return out;
}

/**
 * Saves one Google Maps place as a prospect, scores it and moves it to
 * "qualified" when it is a callable good fit. Returns null when the ledger
 * already holds it. Shared by the weekly search and the finder.
 */
export async function savePlaceAsProspect(
  admin: SupabaseClient,
  tenantSlug: string,
  p: Place,
  query: string,
  extraSignal: Record<string, unknown> = {},
  where: { country?: string; city?: string | null; fit?: RegExp | null } = {},
): Promise<{ prospectId: string; qualified: boolean } | null> {
  const { score, reason } = scorePlace(p, where.fit ?? FIT);
  const res = await upsertProspect(admin, tenantSlug, {
    platform: "other",
    handle: `gmaps-${(p.cid || p.placeId || p.title).toString().toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 80)}`,
    displayName: p.title,
    companyName: p.title,
    phone: p.phoneNumber ?? null,
    website: p.website ?? null,
    city: cityOf(p.address) ?? where.city ?? null,
    country: where.country ?? "NG",
    signalSummary: `Google Maps: ${p.category ?? "business"}, ${p.address ?? ""}`.slice(0, 300),
    signalData: { source: "google_maps", query, rating: p.rating ?? null, ratingCount: p.ratingCount ?? null, address: p.address ?? null, ...extraSignal },
    evidenceUrl: p.cid ? `https://maps.google.com/?cid=${p.cid}` : null,
  });
  if (!res?.prospect || res.skipped) return null;
  const qualified = score >= 60 && !!p.phoneNumber;
  // Score and category only move a prospect forward; a person's later status is kept.
  await admin
    .from("prospects")
    .update({
      qualification_score: score,
      qualification_reason: `Google Maps lead: ${reason}.`,
      category: p.category ?? null,
      ...(qualified ? { status: "qualified" } : {}),
    })
    .eq("id", res.prospect.id)
    .in("status", ["new", "qualifying", "qualified"]);
  return { prospectId: String(res.prospect.id), qualified };
}
