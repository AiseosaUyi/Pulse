// QStash publish webhook. Dispatches a scheduled post to the provider the
// workspace actually connected, in this order:
//   YouTube                         -> direct OAuth
//   Composio connection (IG/LI/TT)  -> Composio
//   platform_connections row:
//     access_token_enc = 'socialapi-managed' -> SocialAPI.ai
//     LinkedIn with a real OAuth token        -> LinkedIn API directly
// ALL DB reads/writes use createAdminClient(): auth.uid() is null in QStash.

import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyQStashSignature } from "@/lib/qstash";
import { publishPost } from "@/lib/integrations/socialapi";
import { publishToYouTube } from "@/lib/publishers/youtube";
import { publishToLinkedIn } from "@/lib/publishers/linkedin";
import { resolveActiveConnection } from "@/lib/composio/resolve-alias";
import {
  publishLinkedInTextPost,
  publishInstagramSinglePost,
  publishTikTokVideo,
} from "@/lib/composio/executors";
import type { Toolkit } from "@/lib/composio/client";
import { mediaPathToUrl } from "@/lib/storage/remote-media";

type Admin = ReturnType<typeof createAdminClient>;

interface PublishOutcome {
  postId: string;
  postUrl: string | null;
  sourceApiPostId?: string;
}

const COMPOSIO_PLATFORMS: Toolkit[] = ["instagram", "linkedin", "tiktok"];

async function publishViaConnectedProvider(
  admin: Admin,
  tenantSlug: string,
  platform: string,
  content: string,
  mediaUrl: string | null
): Promise<PublishOutcome> {
  if (platform === "youtube") {
    return publishToYouTube(tenantSlug, content);
  }

  // 1. Composio, when this workspace has an active connection for it.
  if (COMPOSIO_PLATFORMS.includes(platform as Toolkit)) {
    const conn = await resolveActiveConnection(tenantSlug, platform as Toolkit);
    if (conn) {
      if (platform === "linkedin") {
        const out = await publishLinkedInTextPost(conn, content);
        return { postId: out.postUrn, postUrl: null };
      }
      if (!mediaUrl) {
        throw new Error(`${platform} posts need an image or video attached`);
      }
      if (platform === "instagram") {
        const out = await publishInstagramSinglePost(conn, {
          mediaUrl,
          caption: content || undefined,
          mediaType: "image",
        });
        return { postId: out.mediaId, postUrl: null };
      }
      const out = await publishTikTokVideo(conn, {
        videoUrl: mediaUrl,
        caption: content || undefined,
      });
      return { postId: out.publishId, postUrl: null };
    }
  }

  // 2. platform_connections: SocialAPI.ai mapping or a direct OAuth token.
  //    Both live in the same (tenant_slug, platform) row, so look at which
  //    kind it is instead of assuming SocialAPI.
  const { data: row } = await admin
    .from("platform_connections")
    .select("platform_user_id, access_token_enc")
    .eq("tenant_slug", tenantSlug)
    .eq("platform", platform)
    .maybeSingle();

  if (!row) {
    throw new Error(
      `No ${platform} account is connected for this workspace. Connect one in Settings → Social Publishing.`
    );
  }

  if (row.access_token_enc === "socialapi-managed") {
    if (!row.platform_user_id) throw new Error(`${platform} SocialAPI account id is missing`);
    const result = await publishPost({ accountIds: [row.platform_user_id], text: content });
    const target = result.targets?.[0];
    return {
      postId: target?.post_id ?? result.id,
      postUrl: target?.url ?? null,
      sourceApiPostId: result.id,
    };
  }

  if (platform === "linkedin") {
    return publishToLinkedIn(tenantSlug, content);
  }

  throw new Error(`Publishing to ${platform} through a direct sign-in isn't supported yet`);
}

interface QStashPayload {
  scheduledPostId: string;
  tenantSlug: string;
  platform: string;
}

export async function POST(req: Request): Promise<Response> {
  const body = await req.text();
  const sig = req.headers.get("upstash-signature") ?? "";
  const valid = await verifyQStashSignature(body, sig);
  if (!valid) return NextResponse.json({ error: "Invalid signature" }, { status: 401 });

  const payload = JSON.parse(body) as QStashPayload;
  const { scheduledPostId, tenantSlug, platform } = payload;
  const admin = createAdminClient();

  const { data: post } = await admin
    .from("scheduled_posts")
    .select("*")
    .eq("id", scheduledPostId)
    .single();

  // The payload is signed, but still trust the row over the payload for
  // which workspace and platform this post belongs to.
  if (!post || post.tenant_slug !== tenantSlug || post.platform !== platform) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }
  // Allow retry if stuck in 'publishing' with no posted_at (mid-flight crash).
  // Skip if already published or explicitly failed.
  if (post.status === "published" || post.status === "failed") return NextResponse.json({ ok: true });
  if (post.status !== "scheduled" && !(post.status === "publishing" && !post.posted_at)) {
    return NextResponse.json({ ok: true });
  }

  await admin
    .from("scheduled_posts")
    .update({ status: "publishing" })
    .eq("id", scheduledPostId);

  try {
    const mediaPaths = (post.media_paths as string[] | null) ?? [];
    const { postId, postUrl, sourceApiPostId } = await publishViaConnectedProvider(
      admin,
      tenantSlug,
      platform,
      post.content,
      // media_paths holds R2 keys (or plain https URLs); resolve the first.
      mediaPaths.map(mediaPathToUrl).find((u): u is string => Boolean(u)) ?? null
    );
    if (sourceApiPostId) {
      // SocialAPI post id, kept separately so the metrics cron can call /posts/{id}/metrics
      await admin
        .from("scheduled_posts")
        .update({ source_api_post_id: sourceApiPostId })
        .eq("id", scheduledPostId);
    }

    await admin
      .from("scheduled_posts")
      .update({
        status: "published",
        posted_at: new Date().toISOString(),
        platform_post_id: postId,
        platform_post_url: postUrl,
      })
      .eq("id", scheduledPostId);

    return NextResponse.json({ ok: true, postId });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[qstash-publish] failed", { scheduledPostId, tenantSlug, platform, msg });
    await admin
      .from("scheduled_posts")
      .update({ status: "failed", error_message: msg })
      .eq("id", scheduledPostId);
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
