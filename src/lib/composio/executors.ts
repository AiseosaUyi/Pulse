import { createComposioClient } from "@/lib/composio/client";
import {
  type ResolvedConnection,
  userIdFor,
} from "@/lib/composio/resolve-alias";

// Thin typed wrappers around composio.tools.execute() for the specific
// tool slugs Pulse uses. Each function takes a resolved connection (so the
// caller has already gone through resolveActiveConnection) and returns
// shaped data instead of the raw Composio envelope.
//
// The execute response shape: { successful: boolean, data: unknown, error: string|null }
// We treat `successful=false` as a thrown error so callers can use plain
// try/catch instead of branching on the envelope.

interface ExecuteResult {
  successful: boolean;
  data: unknown;
  error?: string | null;
}

async function exec(
  slug: string,
  conn: ResolvedConnection,
  args: Record<string, unknown>
): Promise<unknown> {
  const composio = createComposioClient();
  const result = (await composio.tools.execute(slug, {
    userId: userIdFor(conn),
    arguments: args,
  })) as ExecuteResult;

  if (!result.successful) {
    throw new Error(
      `Composio tool ${slug} failed: ${result.error ?? "unknown error"}`
    );
  }
  return result.data;
}

// ───────────────────────────── Instagram ─────────────────────────────

export interface IgComment {
  id: string;
  text: string;
  username: string | null;
  timestamp: string;
  parentId: string | null;
  mediaId: string;
}

export async function getInstagramRecentMedia(
  conn: ResolvedConnection,
  limit = 25
): Promise<Array<{ id: string; permalink?: string; timestamp?: string }>> {
  const data = (await exec("INSTAGRAM_GET_IG_USER_MEDIA", conn, {
    limit,
  })) as { data?: Array<{ id: string; permalink?: string; timestamp?: string }> };
  return data.data ?? [];
}

export async function getInstagramMediaComments(
  conn: ResolvedConnection,
  mediaId: string
): Promise<IgComment[]> {
  const data = (await exec("INSTAGRAM_GET_IG_MEDIA_COMMENTS", conn, {
    ig_media_id: mediaId,
  })) as {
    data?: Array<{
      id: string;
      text?: string;
      username?: string;
      timestamp?: string;
      parent_id?: string;
    }>;
  };
  return (data.data ?? []).map((c) => ({
    id: c.id,
    text: c.text ?? "",
    username: c.username ?? null,
    timestamp: c.timestamp ?? new Date().toISOString(),
    parentId: c.parent_id ?? null,
    mediaId,
  }));
}

export async function replyToInstagramComment(
  conn: ResolvedConnection,
  commentId: string,
  message: string
): Promise<{ id: string }> {
  const data = (await exec("INSTAGRAM_POST_IG_COMMENT_REPLIES", conn, {
    ig_comment_id: commentId,
    message,
    graph_api_version: "v21.0",
  })) as { data?: { id?: string } };
  return { id: data.data?.id ?? "" };
}

export async function deleteInstagramComment(
  conn: ResolvedConnection,
  commentId: string
): Promise<void> {
  await exec("INSTAGRAM_DELETE_COMMENT", conn, { ig_comment_id: commentId });
}

export interface IgConversation {
  id: string;
  participantHandle: string | null;
  participantId: string | null;
  updatedAt: string;
}

export async function listInstagramConversations(
  conn: ResolvedConnection
): Promise<IgConversation[]> {
  const data = (await exec("INSTAGRAM_LIST_ALL_CONVERSATIONS", conn, {})) as {
    data?: Array<{
      id: string;
      participants?: { data?: Array<{ id: string; username?: string }> };
      updated_time?: string;
    }>;
  };
  return (data.data ?? []).map((c) => {
    const other = c.participants?.data?.[0];
    return {
      id: c.id,
      participantHandle: other?.username ?? null,
      participantId: other?.id ?? null,
      updatedAt: c.updated_time ?? new Date().toISOString(),
    };
  });
}

export interface IgMessage {
  id: string;
  fromId: string;
  fromHandle: string | null;
  message: string;
  createdAt: string;
}

export async function listInstagramMessages(
  conn: ResolvedConnection,
  conversationId: string
): Promise<IgMessage[]> {
  const data = (await exec("INSTAGRAM_LIST_ALL_MESSAGES", conn, {
    conversation_id: conversationId,
  })) as {
    data?: Array<{
      id: string;
      from?: { id: string; username?: string };
      message?: string;
      created_time?: string;
    }>;
  };
  return (data.data ?? []).map((m) => ({
    id: m.id,
    fromId: m.from?.id ?? "",
    fromHandle: m.from?.username ?? null,
    message: m.message ?? "",
    createdAt: m.created_time ?? new Date().toISOString(),
  }));
}

export async function sendInstagramDM(
  conn: ResolvedConnection,
  recipientId: string,
  message: string
): Promise<{ messageId: string }> {
  const data = (await exec("INSTAGRAM_SEND_TEXT_MESSAGE", conn, {
    recipient_id: recipientId,
    text: message,
  })) as { data?: { message_id?: string } };
  return { messageId: data.data?.message_id ?? "" };
}

export async function markInstagramConversationSeen(
  conn: ResolvedConnection,
  recipientId: string
): Promise<void> {
  await exec("INSTAGRAM_MARK_SEEN", conn, { recipient_id: recipientId });
}

export async function getInstagramUserInfo(
  conn: ResolvedConnection
): Promise<{ id: string; username: string; name?: string }> {
  const data = (await exec("INSTAGRAM_GET_USER_INFO", conn, {})) as {
    data?: { id?: string; username?: string; name?: string };
  };
  return {
    id: data.data?.id ?? "",
    username: data.data?.username ?? "",
    name: data.data?.name,
  };
}

// ───────────────────────────── LinkedIn ──────────────────────────────

export async function commentOnLinkedInPost(
  conn: ResolvedConnection,
  postUrn: string,
  message: string
): Promise<{ commentUrn: string }> {
  const data = (await exec("LINKEDIN_CREATE_COMMENT_ON_POST", conn, {
    post_urn: postUrn,
    message,
  })) as { data?: { id?: string } };
  return { commentUrn: data.data?.id ?? "" };
}

export async function getLinkedInProfile(
  conn: ResolvedConnection
): Promise<{ id: string; localizedFirstName?: string; localizedLastName?: string }> {
  const data = (await exec("LINKEDIN_GET_MY_INFO", conn, {})) as {
    data?: {
      id?: string;
      localizedFirstName?: string;
      localizedLastName?: string;
    };
  };
  return {
    id: data.data?.id ?? "",
    localizedFirstName: data.data?.localizedFirstName,
    localizedLastName: data.data?.localizedLastName,
  };
}

// ────────────────────────────── TikTok ───────────────────────────────

export async function getTikTokUserBasicInfo(
  conn: ResolvedConnection
): Promise<{
  openId: string;
  displayName?: string;
  username?: string;
  followerCount?: number;
}> {
  const data = (await exec("TIKTOK_GET_USER_BASIC_INFO", conn, {})) as {
    data?: {
      open_id?: string;
      display_name?: string;
      username?: string;
      follower_count?: number;
    };
  };
  return {
    openId: data.data?.open_id ?? "",
    displayName: data.data?.display_name,
    username: data.data?.username,
    followerCount: data.data?.follower_count,
  };
}
