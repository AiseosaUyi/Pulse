// The finder's nightly run for one tenant: tonight's slice of Google Maps
// searches (finder-targets.ts, built from the tenant's settings.finder),
// each result with a phone kept in finder_places (migration 122) tagged
// customer or partner, segment, city and kind. The tenant's own systems read
// them through GET /api/v1/finds (scope sales:read). Customer finds are also
// saved as prospects here (the same path the weekly search used), so Pulse's
// own outbound tools keep seeing them. Research only: nothing is sent.

import type { SupabaseClient } from "@supabase/supabase-js";
import { searchPlaces, type Place } from "@/lib/scrape/serper-places";
import { fitFromTerms, savePlaceAsProspect } from "@/lib/outbound/places-discovery";
import {
  buildFinderQueries,
  estimatedQueryCost,
  finderQueriesForNight,
  partnerCitiesFrom,
  queriesPerNight,
  toFind,
  weeklyQueryBudget,
  type FinderFind,
} from "@/lib/outbound/finder-targets";
import type { FinderConfig } from "@/lib/tenant-config/research-config";

export interface FinderCall {
  query: string;
  target: string;
  results: number;
  kept: number;
  estCostUsd: number;
  error?: string;
}

export interface FinderRunResult {
  queries: number;
  found: number;
  kept: number;
  newFinds: number;
  customers: number;
  partners: number;
  estCostUsd: number;
  estCostNgn: number;
  cities: string[];
  calls: FinderCall[];
  errors: string[];
}

/**
 * The tenant's partner cities: its city source (citySourceUrl, https only)
 * when set and readable, else its partnerCities setting.
 */
export async function loadPartnerCities(cfg: Pick<FinderConfig, "citySourceUrl" | "partnerCities">, fetcher: typeof fetch = fetch): Promise<string[]> {
  const fallback = cfg.partnerCities;
  if (!cfg.citySourceUrl || !cfg.citySourceUrl.startsWith("https://")) return fallback;
  try {
    const res = await fetcher(cfg.citySourceUrl, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    if (!res.ok) return fallback;
    return partnerCitiesFrom(await res.json(), fallback);
  } catch {
    return fallback;
  }
}

function findRow(tenantSlug: string, f: FinderFind, prospectId: string | null, nowIso: string) {
  return {
    tenant_slug: tenantSlug,
    place_key: f.placeKey,
    target: f.target,
    segment: f.segment,
    kind: f.kind,
    city: f.city,
    name: f.name,
    phone: f.phone,
    address: f.address,
    website: f.website,
    category: f.category,
    rating: f.rating,
    rating_count: f.ratingCount,
    query: f.query,
    prospect_id: prospectId,
    last_seen_at: nowIso,
  };
}

/** Stores a find once per place; a place seen again only gets its last_seen_at moved. Returns true when new. */
async function storeFind(admin: SupabaseClient, tenantSlug: string, f: FinderFind, prospectId: string | null, now: Date): Promise<boolean> {
  const nowIso = now.toISOString();
  const { data: existing, error: readErr } = await admin
    .from("finder_places")
    .select("id")
    .eq("tenant_slug", tenantSlug)
    .eq("place_key", f.placeKey)
    .maybeSingle();
  if (readErr) throw new Error(`finder_places read: ${readErr.message}`);
  if (existing) {
    await admin.from("finder_places").update({ last_seen_at: nowIso }).eq("id", existing.id);
    return false;
  }
  const { error } = await admin.from("finder_places").insert(findRow(tenantSlug, f, prospectId, nowIso));
  if (error) {
    // Two queries can return the same place in one night: the unique index keeps one.
    if (/duplicate key/i.test(error.message)) return false;
    throw new Error(`finder_places insert: ${error.message}`);
  }
  return true;
}

/** Tonight's searches for one tenant, inside its own weekly query budget. */
export async function runFinder(
  admin: SupabaseClient,
  tenantSlug: string,
  cfg: FinderConfig,
  now = new Date(),
  deps: { search?: (q: string) => Promise<Place[]>; cities?: string[] } = {},
): Promise<FinderRunResult> {
  const search = deps.search ?? searchPlaces;
  const cities = deps.cities ?? (await loadPartnerCities(cfg));
  const knownCities = [...new Set([...cities, ...cfg.customerAreas.map((a) => a.city)])];
  const fit = fitFromTerms(cfg.customerSegments.map((c) => c.term));
  const cost = estimatedQueryCost();
  const count = queriesPerNight(weeklyQueryBudget(cfg.weeklyQueryBudget));
  const out: FinderRunResult = {
    queries: 0, found: 0, kept: 0, newFinds: 0, customers: 0, partners: 0,
    estCostUsd: 0, estCostNgn: 0, cities, calls: [], errors: [],
  };
  const seen = new Set<string>();

  for (const q of finderQueriesForNight(now, count, buildFinderQueries(cfg, cities))) {
    out.queries++;
    out.estCostUsd += cost.usd;
    out.estCostNgn += cost.ngn;
    const call: FinderCall = { query: q.q, target: q.target, results: 0, kept: 0, estCostUsd: cost.usd };
    out.calls.push(call);
    let places: Place[] = [];
    try {
      places = await search(q.q);
    } catch (err) {
      call.error = (err as Error).message.slice(0, 200);
      out.errors.push(`${q.q}: ${call.error}`);
      console.warn(`[finder] serper places "${q.q}" failed, est cost US$${cost.usd.toFixed(4)} (about NGN ${cost.ngn})`);
      continue;
    }
    call.results = places.length;
    for (const p of places) {
      const f = toFind(p, q, knownCities);
      if (!f || seen.has(f.placeKey)) continue;
      seen.add(f.placeKey);
      out.found++;
      try {
        let prospectId: string | null = null;
        if (f.target === "customer") {
          const saved = await savePlaceAsProspect(admin, tenantSlug, p, q.q, { finder: { target: f.target, segment: f.segment, city: f.city } }, { country: cfg.country, city: f.city, fit });
          // The ledger holds it (already contacted or dropped): leave it out.
          if (!saved) continue;
          prospectId = saved.prospectId;
        }
        call.kept++;
        out.kept++;
        if (f.target === "customer") out.customers++;
        else out.partners++;
        if (await storeFind(admin, tenantSlug, f, prospectId, now)) out.newFinds++;
      } catch (err) {
        out.errors.push(`${f.name}: ${(err as Error).message.slice(0, 200)}`);
      }
    }
    console.info(
      `[finder] serper places "${q.q}" (${q.target}, ${q.segment}): ${call.results} results, ${call.kept} kept with a phone, est cost US$${cost.usd.toFixed(4)} (about NGN ${cost.ngn})`,
    );
  }
  out.estCostUsd = Math.round(out.estCostUsd * 10_000) / 10_000;
  out.estCostNgn = Math.round(out.estCostNgn * 100) / 100;
  return out;
}

/** A finds row as the v1 API returns it. */
export interface FinderPlaceDto {
  id: string;
  placeKey: string;
  target: "customer" | "partner";
  segment: string;
  kind: string | null;
  city: string | null;
  name: string;
  phone: string;
  address: string | null;
  website: string | null;
  category: string | null;
  rating: number | null;
  ratingCount: number | null;
  prospectId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export function toFinderPlaceDto(r: Record<string, unknown>): FinderPlaceDto {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
  return {
    id: String(r.id),
    placeKey: String(r.place_key),
    target: r.target === "partner" ? "partner" : "customer",
    segment: String(r.segment ?? ""),
    kind: (r.kind as string | null) ?? null,
    city: (r.city as string | null) ?? null,
    name: String(r.name ?? ""),
    phone: String(r.phone ?? ""),
    address: (r.address as string | null) ?? null,
    website: (r.website as string | null) ?? null,
    category: (r.category as string | null) ?? null,
    rating: num(r.rating),
    ratingCount: num(r.rating_count),
    prospectId: (r.prospect_id as string | null) ?? null,
    firstSeenAt: String(r.first_seen_at),
    lastSeenAt: String(r.last_seen_at),
  };
}

/** Finds for the v1 API, newest first, first seen on or after `since`. */
export async function listFinds(
  admin: SupabaseClient,
  tenantSlug: string,
  opts: { since: Date; target?: "customer" | "partner"; limit: number; offset: number },
): Promise<{ data: FinderPlaceDto[]; total: number }> {
  let query = admin
    .from("finder_places")
    .select("*", { count: "exact" })
    .eq("tenant_slug", tenantSlug)
    .gte("first_seen_at", opts.since.toISOString())
    .order("first_seen_at", { ascending: false })
    .order("id", { ascending: true })
    .range(opts.offset, opts.offset + opts.limit - 1);
  if (opts.target) query = query.eq("target", opts.target);
  const { data, count, error } = await query;
  if (error) throw new Error(error.message);
  return { data: (data ?? []).map((r) => toFinderPlaceDto(r as Record<string, unknown>)), total: count ?? 0 };
}
