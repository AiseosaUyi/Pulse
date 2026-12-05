// Sippy finder: who the nightly Google Maps search looks for, and in which
// order. Pure (no network, no database) so the rotation, filtering and cost
// maths are unit tested. Used for the sippy tenant only; other tenants keep
// the plain weekly places search in places-discovery.ts.
//
// Two kinds of target:
// - customer: businesses that buy drinks (event planners, caterers, corporate
//   offices, hotels, lounges, restaurants) in Lagos and Abuja.
// - partner: businesses Sippy could stock from or work with (liquor stores,
//   wine shops, supermarkets, drinks distributors, drinks brands, sponsors and
//   event organisers) in every city Sippy serves.
//
// Budget: the old weekly run made 24 Serper queries a week. The finder spreads
// the same weekly budget over the nights (24 / 7 = 3 a night, 21 a week), so
// the monthly query volume never goes up. Change it with
// PLACES_WEEKLY_QUERY_BUDGET.

import type { Place } from "@/lib/scrape/serper-places";

export type FinderTarget = "customer" | "partner";

/** Partner kinds, the same words as Sippy Backend's partner_account.kind. */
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

/** Customer segments and the words searched on Google Maps for each. */
export const CUSTOMER_SEGMENTS: { segment: string; term: string }[] = [
  { segment: "event_planner", term: "event planner" },
  { segment: "caterer", term: "catering service" },
  { segment: "corporate", term: "corporate office" },
  { segment: "hotel", term: "hotel" },
  { segment: "lounge", term: "lounge" },
  { segment: "restaurant", term: "restaurant" },
];

/** Customer search areas: Lagos and Abuja only. */
export const CUSTOMER_AREAS: { area: string; city: string }[] = [
  { area: "Lekki", city: "Lagos" },
  { area: "Victoria Island", city: "Lagos" },
  { area: "Ikoyi", city: "Lagos" },
  { area: "Ikeja", city: "Lagos" },
  { area: "Surulere", city: "Lagos" },
  { area: "Yaba", city: "Lagos" },
  { area: "Wuse", city: "Abuja" },
  { area: "Maitama", city: "Abuja" },
  { area: "Garki", city: "Abuja" },
  { area: "Gwarinpa", city: "Abuja" },
];

/** Partner segments, each with the partner kind it becomes in Sippy Admin. */
export const PARTNER_SEGMENTS: { segment: string; term: string; kind: PartnerKind }[] = [
  { segment: "liquor_store", term: "liquor store", kind: "vendor" },
  { segment: "wine_shop", term: "wine shop", kind: "vendor" },
  { segment: "supermarket", term: "supermarket", kind: "vendor" },
  { segment: "drinks_distributor", term: "drinks distributor", kind: "distributor" },
  { segment: "brand", term: "beverage company", kind: "brand" },
  { segment: "sponsor", term: "brand activation agency", kind: "sponsor" },
  { segment: "event_organiser", term: "event organiser", kind: "other" },
];

/**
 * Cities Sippy serves, used when Sippy's own city list cannot be read
 * (GET {SIPPY_API_URL}/api/branches). TODO: keep in step with Sippy Admin's
 * cities if the API is ever unreachable for long.
 */
export const FALLBACK_PARTNER_CITIES = ["Lagos", "Abuja", "Calabar", "Port Harcourt"];

const titleCase = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** City names from Sippy's public branch list ({ result: [{ name }] }), else the fallback list. */
export function partnerCitiesFrom(body: unknown): string[] {
  const rows = (body as { result?: unknown })?.result;
  if (!Array.isArray(rows)) return FALLBACK_PARTNER_CITIES;
  const names = rows
    .map((r) => (r && typeof r === "object" ? (r as { name?: unknown }).name : null))
    .filter((n): n is string => typeof n === "string" && n.trim().length > 1)
    .map(titleCase);
  const unique = [...new Set(names)];
  return unique.length ? unique : FALLBACK_PARTNER_CITIES;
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
export function buildFinderQueries(partnerCities: string[] = FALLBACK_PARTNER_CITIES): FinderQuery[] {
  const customer: FinderQuery[] = CUSTOMER_AREAS.flatMap(({ area, city }) =>
    CUSTOMER_SEGMENTS.map(({ segment, term }) => ({ q: `${term} in ${area} ${city}`, target: "customer" as const, segment, kind: null, city })),
  );
  const partner: FinderQuery[] = partnerCities.flatMap((city) =>
    PARTNER_SEGMENTS.map(({ segment, term, kind }) => ({ q: `${term} in ${city}`, target: "partner" as const, segment, kind, city })),
  );
  return weave(customer, partner);
}

/** The weekly query budget, from env, defaulting to the old weekly run's 24. */
export function weeklyQueryBudget(raw = process.env.PLACES_WEEKLY_QUERY_BUDGET): number {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 24;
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
export function toFind(p: Place, query: FinderQuery, knownCities: string[] = FALLBACK_PARTNER_CITIES): FinderFind | null {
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
    city: findCity(p.address, query.city, [...new Set([...knownCities, "Lagos", "Abuja"])]),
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
