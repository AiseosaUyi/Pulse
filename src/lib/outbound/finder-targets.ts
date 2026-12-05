// The finder: who the nightly Google Maps search looks for, and in which
// order, for any tenant. What to search comes from the tenant's settings
// (settings.finder, see src/lib/tenant-config/research-config.ts): customer
// segments searched in customer areas, partner segments searched in partner
// cities (from an optional city-source URL, else the configured list).
// Pure (no network, no database) so the rotation, filtering and cost maths
// are unit tested.
//
// Budget: each tenant sets weeklyQueryBudget; the nights share it
// (budget / 7 a night, at least 1), so a week never goes over it.
// PLACES_WEEKLY_QUERY_BUDGET is an optional platform-wide ceiling.

import type { Place } from "@/lib/scrape/serper-places";
import type { FinderConfig } from "@/lib/tenant-config/research-config";

export type FinderTarget = "customer" | "partner";

/** Partner kinds (what a partner find becomes on the tenant's side). */
export type PartnerKind = "vendor" | "distributor" | "brand" | "sponsor" | "venue" | "other";

export interface FinderQuery {
  q: string;
  target: FinderTarget;
  segment: string;
  kind: PartnerKind | null;
  city: string;
}

export interface FinderFind {
  placeKey: string;
  target: FinderTarget;
  segment: string;
  kind: PartnerKind | null;
  city: string;
  name: string;
  phone: string;
  address: string | null;
  website: string | null;
  category: string | null;
  rating: number | null;
  ratingCount: number | null;
  query: string;
}

/** Who to search for and where: one tenant's finder settings (settings.finder). */
export type FinderTargets = Pick<FinderConfig, "customerSegments" | "customerAreas" | "partnerSegments">;

const titleCase = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * City names from a tenant's city source. Accepts `{ result: [{ name }] }`,
 * `{ data: [{ name }] }`, `[{ name }]` or `["Lagos"]`; anything else gives
 * the fallback list (the tenant's partnerCities setting).
 */
export function partnerCitiesFrom(body: unknown, fallback: string[]): string[] {
  const b = body as { result?: unknown; data?: unknown } | unknown[] | null;
  const rows = Array.isArray(b) ? b : Array.isArray((b as { result?: unknown })?.result) ? (b as { result: unknown[] }).result : Array.isArray((b as { data?: unknown })?.data) ? (b as { data: unknown[] }).data : null;
  if (!rows) return fallback;
  const names = rows
    .map((r) => (typeof r === "string" ? r : r && typeof r === "object" ? (r as { name?: unknown }).name : null))
    .filter((n): n is string => typeof n === "string" && n.trim().length > 1)
    .map(titleCase);
  const unique = [...new Set(names)];
  return unique.length ? unique : fallback;
}

/** Spreads two lists through each other by their share, so every night mixes both. */
export function weave<T>(a: T[], b: T[]): T[] {
  const tagged = [
    ...a.map((v, i) => ({ v, at: (i + 0.5) / a.length, side: 0 })),
    ...b.map((v, i) => ({ v, at: (i + 0.5) / b.length, side: 1 })),
  ];
  tagged.sort((x, y) => x.at - y.at || x.side - y.side);
  return tagged.map((t) => t.v);
}

/** Every finder query, in a fixed order: customer and partner searches woven together. */
export function buildFinderQueries(targets: FinderTargets, partnerCities: string[]): FinderQuery[] {
  const customer: FinderQuery[] = targets.customerAreas.flatMap(({ area, city }) =>
    targets.customerSegments.map(({ segment, term }) => ({ q: `${term} in ${area} ${city}`, target: "customer" as const, segment, kind: null, city })),
  );
  const partner: FinderQuery[] = partnerCities.flatMap((city) =>
    targets.partnerSegments.map(({ segment, term, kind }) => ({ q: `${term} in ${city}`, target: "partner" as const, segment, kind, city })),
  );
  return weave(customer, partner);
}

/**
 * The weekly query budget: the tenant's own setting, capped by the platform
 * ceiling PLACES_WEEKLY_QUERY_BUDGET when that env var is set.
 */
export function weeklyQueryBudget(tenantBudget: number, platformCap = process.env.PLACES_WEEKLY_QUERY_BUDGET): number {
  const own = Math.max(1, Math.floor(tenantBudget) || 1);
  const cap = Math.floor(Number(platformCap));
  return Number.isFinite(cap) && cap > 0 ? Math.min(own, cap) : own;
}

/** Queries a night so that seven nights never exceed the weekly budget (at least 1). */
export function queriesPerNight(weeklyBudget: number): number {
  return Math.max(1, Math.floor(weeklyBudget / 7));
}

const DAY = 86_400_000;
const LAGOS_OFFSET = 3_600_000; // UTC+1, no daylight saving

/** Night number in Lagos time, so a run just after midnight UTC still counts as the same night. */
export function nightIndex(now: Date): number {
  return Math.floor((now.getTime() + LAGOS_OFFSET) / DAY);
}

/** Sunday in Lagos (UTC+1). */
export function isLagosSunday(now: Date): boolean {
  return new Date(now.getTime() + LAGOS_OFFSET).getUTCDay() === 0;
}

/** Tonight's slice: `count` queries starting where last night stopped, wrapping round the list. */
export function finderQueriesForNight<T>(now: Date, count: number, queries: T[]): T[] {
  if (!queries.length || count <= 0) return [];
  const n = Math.min(count, queries.length);
  const start = (nightIndex(now) * n) % queries.length;
  return Array.from({ length: n }, (_, i) => queries[(start + i) % queries.length]);
}

/** A stable id for a Google Maps place: cid, else placeId, else name and address. */
export function placeKeyOf(p: Place): string | null {
  const raw = p.cid || p.placeId || (p.title ? `${p.title}|${p.address ?? ""}` : "");
  const key = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9|]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
  return key || null;
}

/** City from the address when it names one we know, else the city searched. */
export function findCity(address: string | undefined, searched: string, known: string[]): string {
  if (address) for (const c of known) if (address.toLowerCase().includes(c.toLowerCase())) return c;
  return searched;
}

/** A Maps result worth keeping: it needs a name and a phone number. */
export function toFind(p: Place, query: FinderQuery, knownCities: string[]): FinderFind | null {
  const name = (p.title ?? "").trim();
  const phone = (p.phoneNumber ?? "").trim();
  if (!name || !/\d{6,}/.test(phone.replace(/\D/g, ""))) return null;
  const placeKey = placeKeyOf(p);
  if (!placeKey) return null;
  return {
    placeKey,
    target: query.target,
    segment: query.segment,
    kind: query.kind,
    city: findCity(p.address, query.city, knownCities),
    name: name.slice(0, 200),
    phone: phone.slice(0, 40),
    address: p.address?.slice(0, 500) ?? null,
    website: p.website?.slice(0, 300) ?? null,
    category: p.category?.slice(0, 120) ?? null,
    rating: typeof p.rating === "number" ? p.rating : null,
    ratingCount: typeof p.ratingCount === "number" ? p.ratingCount : null,
    query: query.q,
  };
}

/**
 * Estimated cost of one Serper places query. Serper bills one credit per
 * places query; the default is the pay-as-you-go price of US$1 per 1,000
 * credits. Override with SERPER_COST_PER_QUERY_USD and USD_NGN_RATE.
 */
export function estimatedQueryCost(env: Record<string, string | undefined> = process.env): { usd: number; ngn: number } {
  const usdRaw = Number(env.SERPER_COST_PER_QUERY_USD);
  const rateRaw = Number(env.USD_NGN_RATE);
  const usd = Number.isFinite(usdRaw) && usdRaw >= 0 && env.SERPER_COST_PER_QUERY_USD ? usdRaw : 0.001;
  const rate = Number.isFinite(rateRaw) && rateRaw > 0 ? rateRaw : 1600;
  return { usd, ngn: Math.round(usd * rate * 100) / 100 };
}
