// Pure market helpers for the Ads module: country names, the fallback country
// for a tenant with no playbook yet, Meta's minimum daily budget, and time
// zone offsets. No I/O. Tested in tests/unit/ads-market.test.ts.
//
// Nothing here knows about a particular tenant. Every value comes from the
// tenant's playbook (src/lib/ads/playbook.ts), its settings, or what Meta
// returns for the connected ad account.

// No imports from playbook.ts: launch-plan.ts uses this file and playbook.ts
// imports launch-plan.ts, so an import here would make a cycle.

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

/** "NG" -> "Nigeria". Unknown codes come back as given. */
export function countryName(code: string): string {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return code;
  try {
    const name = regionNames?.of(c);
    return name && name !== c ? name : c;
  } catch {
    return c;
  }
}

let byName: Map<string, string> | null = null;

/** "Nigeria" -> "NG". Case-insensitive. Null when no country has that name. */
export function countryCodeFromName(name: string): string | null {
  const key = name.trim().toLowerCase();
  if (!key) return null;
  if (/^[a-z]{2}$/.test(key)) {
    const code = key.toUpperCase();
    return countryName(code) !== code ? code : null;
  }
  if (!byName) {
    byName = new Map();
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const n = countryName(code);
        if (n !== code) byName.set(n.toLowerCase(), code);
      }
    }
  }
  return byName.get(key) ?? null;
}

/**
 * The country to use before a tenant has saved a playbook: the research
 * finder's country if one was saved, else the first service-area country in
 * outbound filters, else `fallback` (pass DEFAULT_COUNTRY from playbook.ts).
 */
export function fallbackCountryFromSettings(settings: Record<string, unknown> | null | undefined, fallback: string): string {
  const s = settings ?? {};
  const finder = s.finder as { country?: unknown } | undefined;
  if (typeof finder?.country === "string" && /^[A-Za-z]{2}$/.test(finder.country.trim())) return finder.country.trim().toUpperCase();
  const outbound = (s.outbound_filters ?? s.outboundFilters) as { geoScope?: unknown } | undefined;
  if (Array.isArray(outbound?.geoScope)) {
    for (const g of outbound.geoScope) {
      const name = g && typeof g === "object" ? (g as { country?: unknown }).country : null;
      const code = typeof name === "string" ? countryCodeFromName(name) : null;
      if (code) return code;
    }
  }
  return fallback;
}

// Meta stores amounts in the currency's minor unit, except these currencies,
// where the offset is 1 (Meta "Currencies" reference).
const OFFSET_ONE = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);

/** How many minor units Meta counts per main unit for this currency. */
export function metaCurrencyOffset(currency: string | null | undefined): number {
  return currency && OFFSET_ONE.has(currency.toUpperCase()) ? 1 : 100;
}

/** Meta's `min_daily_budget` (minor units, often a string) to main units. Null when missing or junk. */
export function minDailyBudgetMajor(raw: unknown, currency: string | null | undefined): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.ceil(n / metaCurrencyOffset(currency));
}

/** Round a budget to a clean amount for its size: 3,600 -> 3,500, 36 -> 35. */
export function cleanAmount(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  const unit = Math.max(1, 5 * 10 ** (Math.floor(Math.log10(v)) - 1));
  return Math.max(unit, Math.round(v / unit) * unit);
}

/** "+0100" style UTC offset of `timeZone` on that date. Unknown zones give "+0000". */
export function utcOffsetFor(date: string, timeZone: string | null | undefined): string {
  if (!timeZone) return "+0000";
  try {
    const d = new Date(`${date}T12:00:00Z`);
    const part = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "";
    const m = /GMT([+-])(\d{1,2}):?(\d{2})?/.exec(part);
    if (!m) return "+0000";
    return `${m[1]}${m[2].padStart(2, "0")}${m[3] ?? "00"}`;
  } catch {
    return "+0000";
  }
}
