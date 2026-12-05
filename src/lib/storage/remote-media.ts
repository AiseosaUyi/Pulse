// Media attached to a scheduled post from outside Pulse (POST
// /api/v1/scheduled-posts `mediaUrls`). Same storage model as the rest of
// the publish queue: scheduled_posts.media_paths holds R2 keys
// (assets/{tenant}/{yyyymm}/{sha256}.{ext}, written by uploadAsset) that
// resolve to public URLs via r2PublicUrl. A plain https URL is also
// accepted in media_paths (used when R2 is not configured on a
// deployment), and every reader goes through mediaPathToUrl so both work.
//
// Unlike the vault extractor (save-asset.ts), callers here can point at
// any public host, so there is no CDN allowlist. Instead every hop is
// checked: https only, no credentials, and the host must resolve to a
// public address (no loopback, private, link-local or metadata ranges).

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { isR2Configured, r2PublicUrl } from "@/lib/storage/r2";
import { SaveAssetError, uploadAsset, type FetchedAsset } from "@/lib/storage/save-asset";

export const MAX_POST_MEDIA = 10; // Instagram's carousel ceiling
export const MAX_POST_IMAGE_BYTES = 8 * 1024 * 1024; // Instagram's image limit
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 20_000;

const IMAGE_TYPES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export class RemoteMediaError extends Error {
  constructor(
    message: string,
    public reason: "blocked" | "not_image" | "too_large" | "fetch_failed" | "upload_failed"
  ) {
    super(message);
    this.name = "RemoteMediaError";
  }
}

function ipv4Private(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** True for any address a server-side fetch must never reach. */
export function isPrivateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) return ipv4Private(ip);
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return ipv4Private(mapped[1]);
    return (
      s === "::" ||
      s === "::1" ||
      /^f[cd][0-9a-f]{2}:/.test(s) ||
      /^fe[89ab][0-9a-f]:/.test(s) ||
      s.startsWith("ff")
    );
  }
  return true;
}

/** Synchronous shape check, safe to run inside request validation. */
export function isAcceptableMediaUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    return false;
  }
  if (isIP(host) && isPrivateAddress(host)) return false;
  return true;
}

type Resolver = (host: string) => Promise<string[]>;

const defaultResolver: Resolver = async (host) => {
  const res = await lookup(host, { all: true });
  return res.map((r) => r.address);
};

async function assertPublicUrl(raw: string, resolve: Resolver): Promise<URL> {
  if (!isAcceptableMediaUrl(raw)) {
    throw new RemoteMediaError("Media URL must be a public https URL", "blocked");
  }
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => [] as string[]);
  if (!addresses.length) throw new RemoteMediaError(`Could not resolve ${host}`, "fetch_failed");
  if (addresses.some(isPrivateAddress)) {
    throw new RemoteMediaError(`Media host ${host} is not a public address`, "blocked");
  }
  return url;
}

/** Downloads one image, checking every redirect hop, the type and the size. */
export async function fetchPublicImage(
  raw: string,
  opts: { resolve?: Resolver; fetchImpl?: typeof fetch } = {}
): Promise<FetchedAsset> {
  const resolve = opts.resolve ?? defaultResolver;
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    let current = raw;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = await assertPublicUrl(current, resolve);
      const res = await doFetch(url, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "Pulse/1.0 (media import)", Accept: "image/*" },
      });
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        if (!next) throw new RemoteMediaError("Redirect without a location", "fetch_failed");
        current = new URL(next, url).toString();
        continue;
      }
      if (!res.ok) throw new RemoteMediaError(`Media fetch failed: HTTP ${res.status}`, "fetch_failed");

      const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      const extension = IMAGE_TYPES[mime];
      if (!extension) {
        throw new RemoteMediaError(`Media must be a JPEG, PNG or WebP image (got ${mime || "unknown"})`, "not_image");
      }
      const cl = Number(res.headers.get("content-length") ?? 0);
      if (cl > MAX_POST_IMAGE_BYTES) throw new RemoteMediaError("Image is larger than 8 MB", "too_large");
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > MAX_POST_IMAGE_BYTES) throw new RemoteMediaError("Image is larger than 8 MB", "too_large");
      if (!bytes.length) throw new RemoteMediaError("Image is empty", "fetch_failed");

      return {
        bytes,
        mime: mime === "image/jpg" ? "image/jpeg" : mime,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        extension,
      };
    }
    throw new RemoteMediaError("Too many redirects", "fetch_failed");
  } catch (err) {
    if (err instanceof RemoteMediaError) throw err;
    const msg = err instanceof Error && err.name === "AbortError" ? "Media fetch timed out" : String(err instanceof Error ? err.message : err);
    throw new RemoteMediaError(msg, "fetch_failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turns caller-supplied image URLs into scheduled_posts.media_paths entries.
 * With R2 configured each image is copied into Pulse storage (so the post
 * does not depend on the caller's host staying up) and the R2 key is stored.
 * Without R2 the checked https URL itself is stored.
 */
export async function importPostMedia(
  tenantSlug: string,
  urls: string[],
  opts: { resolve?: Resolver; fetchImpl?: typeof fetch; upload?: typeof uploadAsset; r2?: boolean } = {}
): Promise<string[]> {
  const useR2 = opts.r2 ?? isR2Configured();
  const upload = opts.upload ?? uploadAsset;
  const out: string[] = [];
  for (const u of urls.slice(0, MAX_POST_MEDIA)) {
    if (!useR2) {
      await assertPublicUrl(u, opts.resolve ?? defaultResolver);
      out.push(u);
      continue;
    }
    const asset = await fetchPublicImage(u, opts);
    try {
      const saved = await upload(tenantSlug, asset);
      out.push(saved.storagePath);
    } catch (err) {
      const msg = err instanceof SaveAssetError || err instanceof Error ? err.message : String(err);
      throw new RemoteMediaError(msg, "upload_failed");
    }
  }
  return out;
}

/** media_paths entry -> URL a platform (or a browser) can fetch. */
export function mediaPathToUrl(path: string): string | null {
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  try {
    return r2PublicUrl(path);
  } catch {
    return null;
  }
}
