import { describe, it, expect } from "vitest";
import {
  detectProviderBlock,
  isProviderBlockedToday,
  noteProviderError,
  utcDay,
} from "@/lib/providers/provider-blocks";

describe("detectProviderBlock", () => {
  it("spots the Apify unpaid invoice error", () => {
    const msg =
      'TikTok scrape failed: Apify clockworks~tiktok-hashtag-scraper returned 403: {"error":{"type":"actor-disabled","message":"You have outstanding invoices. Please pay them to continue."}}';
    expect(detectProviderBlock("apify", msg)).toContain("outstanding invoices");
  });

  it("spots Serper running out of credits", () => {
    expect(detectProviderBlock("serper", "Serper returned HTTP 400: Not enough credits")).not.toBeNull();
    expect(detectProviderBlock("serper", "Serper monthly quota exhausted (upgrade or wait)")).not.toBeNull();
  });

  it("spots Composio quota errors", () => {
    expect(detectProviderBlock("composio", "Composio tool METAADS_GET_INSIGHTS failed: Monthly quota exceeded for your plan")).not.toBeNull();
  });

  it("ignores ordinary, transient errors", () => {
    expect(detectProviderBlock("serper", "Serper timed out after 15000ms")).toBeNull();
    expect(detectProviderBlock("serper", "Serper plan doesn't allow site: operator queries")).toBeNull();
    expect(detectProviderBlock("apify", "Apify actor returned 500: internal error")).toBeNull();
    expect(detectProviderBlock("composio", "Meta connection is no longer active")).toBeNull();
    expect(detectProviderBlock("apify", undefined)).toBeNull();
  });
});

/** Records upserts; serves an optional stored block. */
function fakeAdmin(stored: { reason: string } | null) {
  const upserts: Array<{ row: Record<string, unknown>; opts: Record<string, unknown> }> = [];
  const filters: Array<[string, unknown]> = [];
  const client = {
    from(table: string) {
      expect(table).toBe("provider_blocks");
      const b: Record<string, unknown> = {};
      b.upsert = async (row: Record<string, unknown>, opts: Record<string, unknown>) => {
        upserts.push({ row, opts });
        return { error: null };
      };
      b.select = () => b;
      b.eq = (c: string, v: unknown) => (filters.push([c, v]), b);
      b.maybeSingle = async () => ({ data: stored, error: null });
      return b;
    },
  };
  return { client: client as never, upserts, filters };
}

describe("recording and reading", () => {
  const now = new Date("2026-12-10T08:00:00Z");

  it("records one row per provider per day (duplicates ignored)", async () => {
    const { client, upserts } = fakeAdmin(null);
    const reason = await noteProviderError(client, "apify", "You have outstanding invoices", now);
    expect(reason).not.toBeNull();
    expect(upserts).toHaveLength(1);
    expect(upserts[0].row).toMatchObject({ provider: "apify", day: "2026-12-10" });
    expect(upserts[0].opts).toMatchObject({ onConflict: "provider,day", ignoreDuplicates: true });
  });

  it("does not record ordinary errors", async () => {
    const { client, upserts } = fakeAdmin(null);
    expect(await noteProviderError(client, "serper", "timeout", now)).toBeNull();
    expect(upserts).toHaveLength(0);
  });

  it("reads today's block for the provider", async () => {
    const { client, filters } = fakeAdmin({ reason: "Not enough credits" });
    expect(await isProviderBlockedToday(client, "serper", now)).toBe("Not enough credits");
    expect(filters).toEqual([["provider", "serper"], ["day", utcDay(now)]]);
    expect(await isProviderBlockedToday(fakeAdmin(null).client, "serper", now)).toBeNull();
  });

  it("fails open when the table is missing", async () => {
    const broken = { from: () => { throw new Error("relation provider_blocks does not exist"); } } as never;
    expect(await isProviderBlockedToday(broken, "apify", now)).toBeNull();
  });
});
