import { describe, it, expect } from "vitest";
import {
  DEFAULT_FINDER_CONFIG,
  RANK_CHECK_MAX_QUERIES,
  finderIsRunnable,
  mergeResearchConfig,
  readCompetitorWatchConfig,
  readFinderConfig,
  readResearchConfig,
  readSeoRankCheckConfig,
  researchConfigPatchSchema,
} from "@/lib/tenant-config/research-config";
import { fitFromTerms, scorePlace } from "@/lib/outbound/places-discovery";
import { blogCreateResponse } from "@/lib/api/blog-response";
import { hostOf, rankTargetDomain, resultMatchesDomain } from "@/lib/seo/rank-target";

describe("research config defaults", () => {
  it("a tenant with no settings spends nothing new and keeps the old rank-check cap", () => {
    const cfg = readResearchConfig(null);
    expect(cfg.finder.enabled).toBe(false);
    expect(finderIsRunnable(cfg.finder)).toBe(false);
    expect(cfg.competitorWatch.enabled).toBe(false);
    expect(cfg.seoRankCheck.dailyQueryBudget).toBe(RANK_CHECK_MAX_QUERIES);
  });

  it("reads stored values over defaults and drops bad fields one by one", () => {
    const f = readFinderConfig({ finder: { enabled: true, weeklyQueryBudget: 9999, partnerCities: ["Ibadan"], partnerSegments: [{ segment: "venue", term: "event centre", kind: "venue" }] } });
    expect(f.enabled).toBe(true);
    expect(f.weeklyQueryBudget).toBe(DEFAULT_FINDER_CONFIG.weeklyQueryBudget);
    expect(f.partnerCities).toEqual(["Ibadan"]);
    expect(finderIsRunnable(f)).toBe(true);
    expect(finderIsRunnable({ ...f, enabled: false })).toBe(false);
  });

  it("rejects a non-https city source", () => {
    expect(readFinderConfig({ finder: { citySourceUrl: "http://x.test/c" } }).citySourceUrl).toBeNull();
    expect(readFinderConfig({ finder: { citySourceUrl: "https://x.test/c" } }).citySourceUrl).toBe("https://x.test/c");
  });

  it("competitor watch falls back to the tenant's SEO region", () => {
    expect(readCompetitorWatchConfig({ seo_region: "GH" }).region).toBe("gh");
    expect(readCompetitorWatchConfig({ seo_region: "GH", competitorWatch: { region: "ng" } }).region).toBe("ng");
    expect(readSeoRankCheckConfig({ seoRankCheck: { dailyQueryBudget: 10 } }).dailyQueryBudget).toBe(10);
  });

  it("merges a patch into a section without touching the rest of settings", () => {
    const before = { domain: "example.com", finder: { enabled: true, partnerCities: ["Lagos"] }, cadence: { x: 1 } };
    const patch = researchConfigPatchSchema.parse({ finder: { weeklyQueryBudget: 14 }, competitorWatch: { enabled: true } });
    const after = mergeResearchConfig(before, patch);
    expect(after.domain).toBe("example.com");
    expect(after.cadence).toEqual({ x: 1 });
    expect(after.finder).toEqual({ enabled: true, partnerCities: ["Lagos"], weeklyQueryBudget: 14 });
    expect(after.competitorWatch).toEqual({ enabled: true });
    expect(before.finder).toEqual({ enabled: true, partnerCities: ["Lagos"] });
  });

  it("rejects unknown sections and out-of-range budgets in a patch", () => {
    expect(researchConfigPatchSchema.safeParse({ somethingElse: {} }).success).toBe(false);
    expect(researchConfigPatchSchema.safeParse({ competitorWatch: { weeklyQueryBudget: 0 } }).success).toBe(false);
  });
});

describe("fit from a tenant's own segment words", () => {
  it("matches the tenant's segments, not a fixed list", () => {
    const fit = fitFromTerms(["event planner", "catering service", "hotel"])!;
    expect(fit.test("Event Planning Service")).toBe(true);
    expect(fit.test("Caterer")).toBe(false);
    expect(fit.test("Catering company")).toBe(true);
    expect(fit.test("Hair salon")).toBe(false);
    expect(scorePlace({ title: "Bola Events", category: "Event planner", phoneNumber: "0803" }, fit).score).toBe(65);
    expect(fitFromTerms(["shop"])).toBeNull();
  });
});

describe("blog create response", () => {
  it("adds id and data.id for callers reading the usual shape", () => {
    const r = blogCreateResponse({ postId: "b1", wordCount: 900 });
    expect(r.id).toBe("b1");
    expect(r.data.id).toBe("b1");
    expect(r.postId).toBe("b1");
    expect(r.wordCount).toBe(900);
  });
});

describe("rank check target domain", () => {
  it("resolves a path to the tenant's domain", () => {
    expect(rankTargetDomain("/lagos", "sippy.life")).toBe("sippy.life");
    expect(rankTargetDomain("/", "https://www.example.com")).toBe("example.com");
    expect(rankTargetDomain("/lagos", null)).toBeNull();
    expect(rankTargetDomain("/lagos", "")).toBeNull();
  });
  it("keeps full URLs as before", () => {
    expect(rankTargetDomain("https://www.gruve.events/categories/crypto", "other.com")).toBe("gruve.events");
    expect(rankTargetDomain("gruve.events/x", null)).toBe("gruve.events");
    expect(rankTargetDomain(null, "x.com")).toBeNull();
    expect(hostOf("/")).toBeNull();
  });
  it("matches the domain and its subdomains only", () => {
    expect(resultMatchesDomain("sippy.life", "sippy.life")).toBe(true);
    expect(resultMatchesDomain("www.sippy.life", "sippy.life")).toBe(true);
    expect(resultMatchesDomain("blog.sippy.life", "sippy.life")).toBe(true);
    expect(resultMatchesDomain("notsippy.life", "sippy.life")).toBe(false);
  });
});
