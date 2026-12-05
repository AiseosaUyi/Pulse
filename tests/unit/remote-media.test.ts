import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/storage/r2", () => ({
  isR2Configured: vi.fn(() => true),
  r2PublicUrl: vi.fn((key: string) => `https://media.example.com/${key}`),
  uploadToR2: vi.fn(),
  deleteFromR2: vi.fn(),
}));

import {
  fetchPublicImage,
  importPostMedia,
  isAcceptableMediaUrl,
  isPrivateAddress,
  mediaPathToUrl,
  RemoteMediaError,
} from "@/lib/storage/remote-media";

const publicResolve = async () => ["93.184.216.34"];
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function imageResponse(type = "image/png", body: Buffer = png, status = 200, extra: Record<string, string> = {}) {
  return new Response(new Uint8Array(body), { status, headers: { "content-type": type, ...extra } });
}

describe("isAcceptableMediaUrl", () => {
  it("accepts a public https URL", () => {
    expect(isAcceptableMediaUrl("https://cdn.example.com/a.jpg")).toBe(true);
  });
  it.each([
    "http://cdn.example.com/a.jpg",
    "https://localhost/a.jpg",
    "https://127.0.0.1/a.jpg",
    "https://10.1.2.3/a.jpg",
    "https://169.254.169.254/latest",
    "https://[::1]/a.jpg",
    "https://user:pw@cdn.example.com/a.jpg",
    "https://cdn.example.com:8443/a.jpg",
    "not a url",
  ])("rejects %s", (u) => {
    expect(isAcceptableMediaUrl(u)).toBe(false);
  });
});

describe("isPrivateAddress", () => {
  it("flags private, loopback, metadata and mapped addresses", () => {
    for (const ip of ["10.0.0.1", "172.20.1.1", "192.168.1.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) {
      expect(isPrivateAddress(ip)).toBe(true);
    }
  });
  it("passes public addresses", () => {
    expect(isPrivateAddress("93.184.216.34")).toBe(false);
    expect(isPrivateAddress("2606:4700::1111")).toBe(false);
  });
});

describe("fetchPublicImage", () => {
  it("returns the image bytes and extension", async () => {
    const fetchImpl = vi.fn(async () => imageResponse("image/jpeg"));
    const out = await fetchPublicImage("https://cdn.example.com/a.jpg", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out.extension).toBe("jpg");
    expect(out.mime).toBe("image/jpeg");
    expect(out.bytes.length).toBe(png.length);
  });

  it("blocks a host that resolves to a private address", async () => {
    const fetchImpl = vi.fn();
    await expect(
      fetchPublicImage("https://evil.example.com/a.png", { resolve: async () => ["10.0.0.5"], fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toMatchObject({ reason: "blocked" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("checks every redirect hop", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302, headers: { location: "https://169.254.169.254/latest" } }));
    await expect(
      fetchPublicImage("https://cdn.example.com/a.png", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toMatchObject({ reason: "blocked" });
  });

  it("follows a safe redirect", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/b.png" } }))
      .mockResolvedValueOnce(imageResponse());
    const out = await fetchPublicImage("https://cdn.example.com/a.png", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out.extension).toBe("png");
    expect(String(fetchImpl.mock.calls[1][0])).toBe("https://cdn.example.com/b.png");
  });

  it("rejects non-images", async () => {
    const fetchImpl = vi.fn(async () => imageResponse("text/html"));
    await expect(
      fetchPublicImage("https://cdn.example.com/a", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toMatchObject({ reason: "not_image" });
  });

  it("rejects images over 8 MB", async () => {
    const fetchImpl = vi.fn(async () => imageResponse("image/png", png, 200, { "content-length": String(9 * 1024 * 1024) }));
    await expect(
      fetchPublicImage("https://cdn.example.com/a.png", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toMatchObject({ reason: "too_large" });
  });

  it("reports HTTP errors as fetch_failed", async () => {
    const fetchImpl = vi.fn(async () => imageResponse("image/png", png, 404));
    await expect(
      fetchPublicImage("https://cdn.example.com/a.png", { resolve: publicResolve, fetchImpl: fetchImpl as unknown as typeof fetch })
    ).rejects.toBeInstanceOf(RemoteMediaError);
  });
});

describe("importPostMedia", () => {
  it("copies each image into storage and returns the R2 keys", async () => {
    const fetchImpl = vi.fn(async () => imageResponse());
    const upload = vi.fn(async (tenant: string) => ({
      storagePath: `assets/${tenant}/202612/abc.png`,
      publicUrl: "",
      mime: "image/png",
      sizeBytes: 1,
      sha256: "abc",
    }));
    const out = await importPostMedia("acme", ["https://cdn.example.com/a.png"], {
      resolve: publicResolve,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      upload,
      r2: true,
    });
    expect(out).toEqual(["assets/acme/202612/abc.png"]);
    expect(upload).toHaveBeenCalledWith("acme", expect.objectContaining({ extension: "png" }));
  });

  it("keeps the checked https URL when R2 is not configured", async () => {
    const out = await importPostMedia("acme", ["https://cdn.example.com/a.png"], { resolve: publicResolve, r2: false });
    expect(out).toEqual(["https://cdn.example.com/a.png"]);
  });

  it("reports a failed upload", async () => {
    const fetchImpl = vi.fn(async () => imageResponse());
    const upload = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(
      importPostMedia("acme", ["https://cdn.example.com/a.png"], {
        resolve: publicResolve,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        upload,
        r2: true,
      })
    ).rejects.toMatchObject({ reason: "upload_failed" });
  });
});

describe("mediaPathToUrl", () => {
  it("resolves R2 keys and passes https URLs through", () => {
    expect(mediaPathToUrl("assets/acme/202612/abc.png")).toBe("https://media.example.com/assets/acme/202612/abc.png");
    expect(mediaPathToUrl("https://cdn.example.com/a.png")).toBe("https://cdn.example.com/a.png");
    expect(mediaPathToUrl("")).toBeNull();
  });
});
