import { describe, it, expect } from "vitest";
import { getPublishReadiness } from "@/lib/services/publish-readiness";
import type { createAdminClient } from "@/lib/supabase/admin";

type Rows = Record<string, unknown[]>;

function fakeAdmin(rows: Rows) {
  const from = (table: string) => {
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    Object.assign(chain, {
      select: self,
      eq: self,
      order: self,
      then: (resolve: (v: unknown) => unknown) => resolve({ data: rows[table] ?? [], error: null }),
    });
    return chain;
  };
  return { from } as unknown as ReturnType<typeof createAdminClient>;
}

describe("getPublishReadiness", () => {
  it("reports nothing connected for an empty workspace", async () => {
    const r = await getPublishReadiness(fakeAdmin({}), "sippy");
    expect(r.instagram).toEqual({ connected: false, via: null, handle: null });
    expect(r.facebook.connected).toBe(false);
  });

  it("counts an active Composio Instagram connection", async () => {
    const r = await getPublishReadiness(fakeAdmin({ connected_accounts: [{ toolkit: "instagram", user_handle: "sippy.life" }] }), "sippy");
    expect(r.instagram).toEqual({ connected: true, via: "composio", handle: "sippy.life" });
  });

  it("counts SocialAPI and direct platform_connections rows", async () => {
    const r = await getPublishReadiness(
      fakeAdmin({
        platform_connections: [
          { platform: "facebook", platform_handle: "Sippy", access_token_enc: "socialapi-managed" },
          { platform: "youtube", platform_handle: null, access_token_enc: "enc:abc" },
        ],
      }),
      "sippy"
    );
    expect(r.facebook).toEqual({ connected: true, via: "socialapi", handle: "Sippy" });
    expect(r.youtube.via).toBe("direct");
  });

  it("never treats a Composio toolkit row as Facebook", async () => {
    const r = await getPublishReadiness(fakeAdmin({ connected_accounts: [{ toolkit: "facebook", user_handle: "x" }] }), "sippy");
    expect(r.facebook.connected).toBe(false);
  });
});
