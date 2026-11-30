// Serper.dev Google Maps "places" search: businesses with phone numbers,
// addresses, categories and ratings. Same key as serper-serp.ts
// (SERPER_API_KEY); one credit per query.

const ENDPOINT = "https://google.serper.dev/places";

export interface Place {
  title: string;
  address?: string;
  phoneNumber?: string;
  website?: string;
  rating?: number;
  ratingCount?: number;
  category?: string;
  cid?: string;
  placeId?: string;
}

export function isSerperPlacesConfigured(): boolean {
  return !!process.env.SERPER_API_KEY;
}

/** One Google Maps search, Nigeria. Throws on a non-2xx answer. */
export async function searchPlaces(query: string): Promise<Place[]> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "X-API-KEY": process.env.SERPER_API_KEY ?? "", "Content-Type": "application/json" },
    body: JSON.stringify({ q: query, gl: "ng", hl: "en" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Serper places ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { places?: Place[] };
  return Array.isArray(body.places) ? body.places : [];
}
