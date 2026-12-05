// Which social accounts a workspace can publish to right now, checked the
// same way the publish webhook (api/webhooks/qstash-publish) picks a
// provider: YouTube direct OAuth, an active Composio connection for
// Instagram / LinkedIn / TikTok, then a platform_connections row (SocialAPI
// mapping or a direct OAuth token). Never returns tokens.

import type { createAdminClient } from "@/lib/supabase/admin";

export const READINESS_PLATFORMS = ["instagram", "facebook", "linkedin", "tiktok", "youtube"] as const;
export type ReadinessPlatform = (typeof READINESS_PLATFORMS)[number];

const COMPOSIO_TOOLKITS = new Set<string>(["instagram", "linkedin", "tiktok"]);

export interface PlatformReadiness {
  connected: boolean;
  via: "composio" | "socialapi" | "direct" | null;
  handle: string | null;
}

type Db = ReturnType<typeof createAdminClient>;

export async function getPublishReadiness(
  admin: Db,
  tenantSlug: string,
  platforms: readonly string[] = READINESS_PLATFORMS
): Promise<Record<string, PlatformReadiness>> {
  const [composio, direct] = await Promise.all([
    admin
      .from("connected_accounts")
      .select("toolkit, user_handle, connected_at")
      .eq("tenant_slug", tenantSlug)
      .eq("status", "active")
      .order("connected_at", { ascending: false }),
    admin
      .from("platform_connections")
      .select("platform, platform_handle, access_token_enc")
      .eq("tenant_slug", tenantSlug),
  ]);

  const out: Record<string, PlatformReadiness> = {};
  for (const platform of platforms) {
    const c = COMPOSIO_TOOLKITS.has(platform)
      ? (composio.data ?? []).find((r: { toolkit: string }) => r.toolkit === platform)
      : undefined;
    if (c) {
      out[platform] = { connected: true, via: "composio", handle: (c as { user_handle: string | null }).user_handle ?? null };
      continue;
    }
    const d = (direct.data ?? []).find((r: { platform: string }) => r.platform === platform) as
      | { platform_handle: string | null; access_token_enc: string | null }
      | undefined;
    if (d) {
      out[platform] = {
        connected: true,
        via: d.access_token_enc === "socialapi-managed" ? "socialapi" : "direct",
        handle: d.platform_handle ?? null,
      };
      continue;
    }
    out[platform] = { connected: false, via: null, handle: null };
  }
  return out;
}

export async function isPlatformConnected(admin: Db, tenantSlug: string, platform: string): Promise<boolean> {
  const r = await getPublishReadiness(admin, tenantSlug, [platform]);
  return Boolean(r[platform]?.connected);
}
