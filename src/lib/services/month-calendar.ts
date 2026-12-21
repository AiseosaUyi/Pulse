import { createClient } from "@/lib/supabase/server";
import { mediaPathToUrl } from "@/lib/storage/remote-media";
import { getTenantSeoConfig } from "@/lib/seo/tenant-seo-config";
import { buildBlogUrls } from "@/lib/seo/blog-urls";
import {
  blogToItem,
  dayIn,
  monthGrid,
  parseMonth,
  safeHttpUrl,
  safeTimeZone,
  socialToItem,
  type BlogRow,
  type CalendarItem,
  type SocialRow,
} from "@/lib/calendar/content-calendar";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ContentCalendar {
  month: string;
  today: string;
  items: CalendarItem[];
  /** True when posts could not be read, so an empty month is not mistaken for "nothing planned". */
  failed: boolean;
}

/** Social and blog posts for one month, on days in the tenant's time zone. */
export async function getContentCalendar(
  tenantSlug: string,
  rawMonth: string | string[] | undefined
): Promise<ContentCalendar> {
  const supabase = await createClient();
  const { data: tenant } = await supabase
    .from("tenants")
    .select("timezone")
    .eq("slug", tenantSlug)
    .maybeSingle();
  const timeZone = safeTimeZone(tenant?.timezone);
  const now = new Date();
  const today = dayIn(now, timeZone);
  const month = parseMonth(rawMonth, today);
  const days = monthGrid(month);
  const first = days[0];
  const last = days[days.length - 1];
  // A day wider each side: the grid is in local days, the rows are in UTC.
  const from = new Date(Date.parse(`${first}T00:00:00Z`) - DAY_MS).toISOString();
  const to = new Date(Date.parse(`${last}T00:00:00Z`) + 2 * DAY_MS).toISOString();

  const [social, blog, seo] = await Promise.all([
    supabase
      .from("scheduled_posts")
      .select("id, platform, content, media_paths, scheduled_for, status, platform_post_url, error_message")
      .eq("tenant_slug", tenantSlug)
      .gte("scheduled_for", from)
      .lte("scheduled_for", to)
      .order("scheduled_for", { ascending: true })
      .limit(500),
    supabase
      .from("blog_posts")
      .select("id, title, slug, meta_description, status, created_at, updated_at, scheduled_at, published_at, published_date, last_error, contentful_entry_id")
      .eq("tenant_slug", tenantSlug)
      .neq("status", "archived")
      .order("created_at", { ascending: false })
      .limit(1000),
    getTenantSeoConfig(tenantSlug),
  ]);
  if (social.error) console.error("[calendar] social posts:", social.error.message);
  if (blog.error) console.error("[calendar] blog posts:", blog.error.message);

  const items = [
    ...((social.data ?? []) as (SocialRow & { media_paths: string[] | null })[]).map((row) =>
      socialToItem(row, {
        timeZone,
        now,
        mediaUrls: (row.media_paths ?? [])
          .map((p) => safeHttpUrl(mediaPathToUrl(p)))
          .filter((u): u is string => Boolean(u)),
      })
    ),
    ...((blog.data ?? []) as BlogRow[]).map((row) =>
      blogToItem(row, { timeZone, now, liveUrl: buildBlogUrls(row.slug, seo).liveUrl })
    ),
  ].filter((i) => i.day >= first && i.day <= last);

  return { month, today, items, failed: Boolean(social.error || blog.error) };
}
