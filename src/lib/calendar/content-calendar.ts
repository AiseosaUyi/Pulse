// Pure helpers behind the /ai-content month calendar. Social posts
// (scheduled_posts) and blog posts (blog_posts) become one list of items,
// each placed on a day in the tenant's own time zone. No I/O, no server
// imports, so client components and unit tests can use it directly.

export type CalendarStatus = "draft" | "planned" | "late" | "posted" | "failed";

export interface CalendarItem {
  id: string;
  kind: "social" | "blog";
  /** "instagram", "facebook"... or "blog". */
  platform: string;
  /** One line for the day cell. */
  title: string;
  /** Full caption (social) or summary (blog). */
  body: string;
  /** YYYY-MM-DD in the tenant's time zone. */
  day: string;
  /** "12:00 PM", or null when only the day means anything. */
  time: string | null;
  status: CalendarStatus;
  /** Why it failed, when known. */
  error: string | null;
  mediaUrls: string[];
  /** The public post or article. */
  liveUrl: string | null;
  /** Where to edit it inside Pulse. */
  editHref: string | null;
}

export interface SocialRow {
  id: string;
  platform: string;
  content: string | null;
  scheduled_for: string;
  status: string;
  platform_post_url: string | null;
  error_message: string | null;
}

export interface BlogRow {
  id: string;
  title: string;
  slug: string | null;
  meta_description: string | null;
  status: string;
  created_at: string;
  updated_at: string;
  scheduled_at: string | null;
  published_at: string | null;
  published_date: string | null;
  last_error: unknown;
  /** Set once an article has reached the site, even if a later update failed. */
  contentful_entry_id: string | null;
}

const FALLBACK_ZONE = "Africa/Lagos";

/** A time zone Intl accepts; anything else falls back to Lagos. */
export function safeTimeZone(tz: string | null | undefined): string {
  if (!tz) return FALLBACK_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return FALLBACK_ZONE;
  }
}

export function dayIn(iso: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function timeIn(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" })
    .format(new Date(iso))
    .replace(/\s/g, " ");
}

/** Only web links become clickable: rows can be written through the API. */
export function safeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function errorText(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === "string") return raw.slice(0, 400);
  if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    for (const key of ["message", "error", "detail"]) {
      if (typeof o[key] === "string") return (o[key] as string).slice(0, 400);
    }
  }
  return null;
}

export function socialToItem(
  row: SocialRow,
  opts: { timeZone: string; now: Date; mediaUrls?: string[] }
): CalendarItem {
  const status: CalendarStatus =
    row.status === "published"
      ? "posted"
      : row.status === "failed"
        ? "failed"
        : row.status === "draft"
          ? "draft"
          : new Date(row.scheduled_for) < opts.now
            ? "late"
            : "planned";
  const body = row.content ?? "";
  return {
    id: row.id,
    kind: "social",
    platform: row.platform,
    title: body.split("\n").find((l) => l.trim())?.trim() || "No caption yet",
    body,
    day: dayIn(row.scheduled_for, opts.timeZone),
    time: timeIn(row.scheduled_for, opts.timeZone),
    status,
    error: status === "failed" ? errorText(row.error_message) : null,
    mediaUrls: opts.mediaUrls ?? [],
    liveUrl: safeHttpUrl(row.platform_post_url),
    editHref: null,
  };
}

/** Published posts sit on the day they went live, scheduled ones on their
 *  slot, and unfinished ones on the day the draft arrived. */
export function blogToItem(
  row: BlogRow,
  opts: { timeZone: string; now: Date; liveUrl: string | null }
): CalendarItem {
  let at = row.created_at;
  let status: CalendarStatus = "draft";
  let time: string | null = null;
  if (row.status === "published") {
    at = row.published_at ?? row.published_date ?? row.updated_at;
    status = "posted";
  } else if (row.status === "publish_failed") {
    status = "failed";
  } else if (row.scheduled_at && (row.status === "scheduled" || row.status === "publishing")) {
    at = row.scheduled_at;
    status = new Date(at) < opts.now ? "late" : "planned";
    time = timeIn(at, opts.timeZone);
  }
  return {
    id: row.id,
    kind: "blog",
    platform: "blog",
    title: row.title,
    body: row.meta_description ?? "",
    day: dayIn(at, opts.timeZone),
    time,
    status,
    error: status === "failed" ? errorText(row.last_error) : null,
    mediaUrls: [],
    liveUrl: status === "posted" || (status === "failed" && row.contentful_entry_id) ? opts.liveUrl : null,
    editHref: `/seo-tracker/blog-writer/${row.id}`,
  };
}

/** "2026-12" from ?month=, or the current month for anything else. */
export function parseMonth(raw: string | string[] | undefined, today: string): string {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v) ? v : today.slice(0, 7);
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** Every day shown for a month: whole weeks, Monday first. */
export function monthGrid(month: string): string[] {
  const [y, m] = month.split("-").map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = Math.ceil((lead + length) / 7) * 7;
  return Array.from({ length: cells }, (_, i) =>
    new Date(Date.UTC(y, m - 1, 1 - lead + i)).toISOString().slice(0, 10)
  );
}

export function dayLabel(day: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(
    new Date(`${day}T00:00:00Z`)
  );
}
