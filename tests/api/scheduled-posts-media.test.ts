import { describe, it, expect, vi, beforeEach } from "vitest";
import * as contextLib from "@/lib/api/context";
import * as mediaLib from "@/lib/storage/remote-media";
import * as qstash from "@/lib/qstash";
import { createAdminClient } from "@/lib/supabase/admin";

vi.mock("@/lib/api/context", () => ({ requireApiContext: vi.fn(), getClientIp: vi.fn() }));
vi.mock("@/lib/storage/r2", () => ({
  isR2Configured: vi.fn(() => true),
  r2PublicUrl: vi.fn((key: string) => `https://media.example.com/${key}`),
  uploadToR2: vi.fn(),
  deleteFromR2: vi.fn(),
}));
vi.mock("@/lib/storage/remote-media", async (orig) => {
  const actual = await orig<typeof import("@/lib/storage/remote-media")>();
  return { ...actual, importPostMedia: vi.fn() };
});
vi.mock("@/lib/qstash", () => ({
  enqueueAt: vi.fn(async () => "msg-1"),
  isQStashConfigured: vi.fn(() => true),
  QSTASH_MAX_DELAY_DAYS: 7,
}));
vi.mock("@/lib/integrations/platform-oauth", () => ({ appUrl: (p: string) => `https://pulse.test${p}` }));

import { GET, POST } from "@/app/api/v1/scheduled-posts/route";

const KEY = "assets/test-tenant/202612/abc.png";

// Minimal chainable Supabase stub: records inserts, returns canned rows.
function makeAdmin(opts: { connected: boolean; existing?: unknown; rows?: unknown[] }) {
  const inserts: Record<string, unknown>[] = [];
  const from = vi.fn((table: string) => {
    let inserted: Record<string, unknown> | null = null;
    const chain: Record<string, unknown> = {};
    const self = () => chain;
    Object.assign(chain, {
      select: vi.fn(self),
      eq: vi.fn(self),
      in: vi.fn(async () => ({ data: opts.rows ?? [], error: null })),
      update: vi.fn(self),
      insert: vi.fn((row: Record<string, unknown>) => {
        inserted = row;
        inserts.push(row);
        return chain;
      }),
      order: vi.fn(self),
      // Awaited list reads (publish-readiness): a socialapi row per platform
      // when connected, no Composio rows.
      then: (resolve: (v: unknown) => unknown) =>
        resolve({
          data:
            table === "platform_connections" && opts.connected
              ? ["instagram", "facebook", "linkedin", "tiktok", "youtube"].map((platform) => ({ platform, platform_handle: null, access_token_enc: "socialapi-managed" }))
              : [],
          error: null,
        }),
      maybeSingle: vi.fn(async () => {
        if (table === "platform_connections") return { data: opts.connected ? { id: "c1" } : null };
        return { data: opts.existing ?? null };
      }),
      single: vi.fn(async () => ({
        data: {
          id: "11111111-1111-1111-1111-111111111111",
          platform: inserted?.platform,
          status: inserted?.status,
          scheduled_for: inserted?.scheduled_for,
          posted_at: null,
          platform_post_url: null,
          error_message: null,
          external_ref: inserted?.external_ref ?? null,
          media_paths: inserted?.media_paths ?? [],
        },
        error: null,
      })),
    });
    return chain;
  });
  return { admin: { from } as unknown as ReturnType<typeof createAdminClient>, inserts };
}

function useAdmin(admin: ReturnType<typeof createAdminClient>) {
  vi.mocked(contextLib.requireApiContext).mockResolvedValue({
    ok: true,
    context: { tenantSlug: "test-tenant", tokenId: "t", scopes: ["publish:write", "publish:read"], createdBy: "u1", admin },
  } as Awaited<ReturnType<typeof contextLib.requireApiContext>>);
}

function post(body: unknown) {
  return POST(new Request("https://pulse.test/api/v1/scheduled-posts", { method: "POST", body: JSON.stringify(body) }));
}

const future = new Date(Date.now() + 3600_000).toISOString();

describe("POST /api/v1/scheduled-posts mediaUrls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mediaLib.importPostMedia).mockResolvedValue([KEY]);
  });

  it("stores imported media and schedules an Instagram post through qstash-publish", async () => {
    const { admin, inserts } = makeAdmin({ connected: true });
    useAdmin(admin);
    const res = await post({ platform: "instagram", content: "Hi", schedule: true, scheduledFor: future, mediaUrls: ["https://cdn.example.com/a.png"] });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(inserts[0].media_paths).toEqual([KEY]);
    expect(inserts[0].status).toBe("scheduled");
    expect(json.data.mediaUrls).toEqual([`https://media.example.com/${KEY}`]);
    expect(mediaLib.importPostMedia).toHaveBeenCalledWith("test-tenant", ["https://cdn.example.com/a.png"]);
    expect(vi.mocked(qstash.enqueueAt).mock.calls[0][0].url).toBe("https://pulse.test/api/webhooks/qstash-publish");
  });

  it("keeps an Instagram post without media as a draft", async () => {
    const { admin, inserts } = makeAdmin({ connected: true });
    useAdmin(admin);
    const res = await post({ platform: "instagram", content: "Hi", schedule: true, scheduledFor: future });
    expect(res.status).toBe(201);
    expect(inserts[0].status).toBe("draft");
    expect(inserts[0].media_paths).toEqual([]);
    expect(mediaLib.importPostMedia).not.toHaveBeenCalled();
    expect(qstash.enqueueAt).not.toHaveBeenCalled();
  });

  it("rejects non-https and private URLs before fetching", async () => {
    const { admin } = makeAdmin({ connected: true });
    useAdmin(admin);
    for (const u of ["http://cdn.example.com/a.png", "https://127.0.0.1/a.png", "nope"]) {
      const res = await post({ platform: "instagram", content: "Hi", mediaUrls: [u] });
      expect(res.status).toBe(400);
    }
    expect(mediaLib.importPostMedia).not.toHaveBeenCalled();
  });

  it("rejects more than 10 images", async () => {
    const { admin } = makeAdmin({ connected: true });
    useAdmin(admin);
    const urls = Array.from({ length: 11 }, (_, i) => `https://cdn.example.com/${i}.png`);
    const res = await post({ platform: "instagram", content: "Hi", mediaUrls: urls });
    expect(res.status).toBe(400);
  });

  it("returns 422 when the image cannot be fetched, and creates nothing", async () => {
    const { admin, inserts } = makeAdmin({ connected: true });
    useAdmin(admin);
    vi.mocked(mediaLib.importPostMedia).mockRejectedValue(new mediaLib.RemoteMediaError("HTTP 404", "fetch_failed"));
    const res = await post({ platform: "instagram", content: "Hi", mediaUrls: ["https://cdn.example.com/a.png"] });
    expect(res.status).toBe(422);
    expect(inserts).toHaveLength(0);
  });

  it("returns 400 for a non-image", async () => {
    const { admin } = makeAdmin({ connected: true });
    useAdmin(admin);
    vi.mocked(mediaLib.importPostMedia).mockRejectedValue(new mediaLib.RemoteMediaError("not an image", "not_image"));
    const res = await post({ platform: "instagram", content: "Hi", mediaUrls: ["https://cdn.example.com/a"] });
    expect(res.status).toBe(400);
  });

  it("returns the existing row on a repeat externalRef without importing again", async () => {
    const { admin, inserts } = makeAdmin({
      connected: true,
      existing: { id: "x", platform: "instagram", status: "draft", scheduled_for: future, posted_at: null, platform_post_url: null, error_message: null, external_ref: "r1", media_paths: [KEY] },
    });
    useAdmin(admin);
    const res = await post({ platform: "instagram", content: "Hi", externalRef: "r1", mediaUrls: ["https://cdn.example.com/a.png"] });
    const json = await res.json();
    expect(json.duplicate).toBe(true);
    expect(json.data.mediaUrls).toEqual([`https://media.example.com/${KEY}`]);
    expect(inserts).toHaveLength(0);
    expect(mediaLib.importPostMedia).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/scheduled-posts", () => {
  it("returns mediaUrls for each post", async () => {
    const { admin } = makeAdmin({
      connected: true,
      rows: [{ id: "11111111-1111-1111-1111-111111111111", platform: "instagram", status: "scheduled", scheduled_for: future, posted_at: null, platform_post_url: null, error_message: null, external_ref: null, media_paths: [KEY, "https://cdn.example.com/b.png"] }],
    });
    useAdmin(admin);
    const res = await GET(new Request("https://pulse.test/api/v1/scheduled-posts?ids=11111111-1111-1111-1111-111111111111"));
    const json = await res.json();
    expect(json.data[0].mediaUrls).toEqual([`https://media.example.com/${KEY}`, "https://cdn.example.com/b.png"]);
  });
});

describe("POST /api/v1/scheduled-posts connection check", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(mediaLib.importPostMedia).mockResolvedValue([KEY]);
  });

  it("keeps a post as a draft when the platform is not connected", async () => {
    const { admin, inserts } = makeAdmin({ connected: false });
    useAdmin(admin);
    const res = await post({ platform: "instagram", content: "Hi", schedule: true, scheduledFor: future, mediaUrls: ["https://cdn.example.com/a.png"] });
    expect(res.status).toBe(201);
    expect(inserts[0].status).toBe("draft");
    expect(qstash.enqueueAt).not.toHaveBeenCalled();
  });
});
