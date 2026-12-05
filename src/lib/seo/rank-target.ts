// Which domain a tracked keyword's URL belongs to, for the rank check.
// Keywords may store a full URL ("https://www.gruve.events/categories/crypto")
// or a path on the tenant's own site ("/lagos", "/"). A path resolves to the
// tenant's domain (settings.domain, edited at Settings, Integrations, Site
// domains). Before this, a path became the "domain" "/lagos", so no search
// result ever matched and every such keyword stayed at no position.
// Pure, so it is unit tested.

/** Bare host without www, or null when it cannot be worked out. */
export function hostOf(url: string): string | null {
  const raw = url.trim();
  if (!raw) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.replace(/^www\./, "").toLowerCase();
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

/** The domain to look for in search results for this keyword, or null to skip it. */
export function rankTargetDomain(keywordUrl: string | null | undefined, tenantDomain: string | null | undefined): string | null {
  const url = (keywordUrl ?? "").trim();
  if (!url) return null;
  if (url.startsWith("/")) return tenantDomain ? hostOf(tenantDomain) : null;
  return hostOf(url);
}

/** True when a search result's domain is the target or one of its subdomains. */
export function resultMatchesDomain(resultDomain: string, target: string): boolean {
  const d = resultDomain.toLowerCase().replace(/^www\./, "");
  return d === target || d.endsWith(`.${target}`);
}
