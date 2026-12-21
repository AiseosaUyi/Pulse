"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { safeHttpUrl } from "@/lib/calendar/content-calendar";
import type { ScheduledPostStatus } from "@/lib/types/scheduled-posts";

type ActionResult<T = unknown> =
  | ({ success: true } & (T extends void ? unknown : T))
  | { success: false; error: string };

interface ScheduleInput {
  platform: string;
  content?: string | null;
  scheduledFor: string;
  status?: ScheduledPostStatus;
}

export async function scheduleBriefPost(
  tenantSlug: string,
  input: ScheduleInput
): Promise<ActionResult<{ id: string }>> {
  if (!input.platform || !input.scheduledFor) {
    return { success: false, error: "Platform and date are required" };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("scheduled_posts")
    .insert({
      tenant_slug: tenantSlug,
      platform: input.platform,
      content: input.content ?? "",
      scheduled_for: input.scheduledFor,
      status: input.status ?? "scheduled",
      source: "ai-content",
    })
    .select("id")
    .single();
  if (error || !data) return { success: false, error: error?.message ?? "Insert failed" };
  revalidatePath("/ai-content");
  return { success: true, id: data.id };
}

export async function updateScheduledPostStatus(
  tenantSlug: string,
  id: string,
  status: ScheduledPostStatus
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("scheduled_posts")
    .update({ status })
    .eq("id", id)
    .eq("tenant_slug", tenantSlug);
  if (error) return { success: false, error: error.message };
  revalidatePath("/ai-content");
  return { success: true };
}

/** Records that a person put the post up by hand. The link is optional. */
export async function markScheduledPostPosted(
  tenantSlug: string,
  id: string,
  rawUrl: string
): Promise<ActionResult> {
  const typed = rawUrl.trim();
  const url = safeHttpUrl(typed);
  if (typed && !url) {
    return { success: false, error: "That link does not look right. It should start with https://" };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("scheduled_posts")
    .update({
      status: "published",
      posted_at: new Date().toISOString(),
      ...(url ? { platform_post_url: url } : {}),
    })
    .eq("id", id)
    .eq("tenant_slug", tenantSlug)
    .neq("status", "published")
    .select("id");
  if (error) return { success: false, error: error.message };
  if (!data?.length) {
    return { success: false, error: "This post was already marked as posted or removed. Refresh the page." };
  }
  revalidatePath("/ai-content");
  return { success: true };
}

/** Takes a post off the calendar. A posted one stays: it is the record. */
export async function deleteScheduledPost(
  tenantSlug: string,
  id: string
): Promise<ActionResult> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("scheduled_posts")
    .delete()
    .eq("id", id)
    .eq("tenant_slug", tenantSlug)
    .neq("status", "published")
    .select("id");
  if (error) return { success: false, error: error.message };
  if (!data?.length) {
    return { success: false, error: "This post was already posted or removed. Refresh the page." };
  }
  revalidatePath("/ai-content");
  return { success: true };
}
