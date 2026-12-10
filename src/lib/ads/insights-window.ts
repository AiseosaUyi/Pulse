// Date window for the ad-insights sync. With no params it is the rolling
// 3-day window the hourly cron has always used (Meta/TikTok revise
// attribution for 24-72h). With ?since= (and optional ?until=) it becomes a
// one-off backfill, split into chunks of at most 30 days so each platform
// call stays small.

export const REVISION_WINDOW_DAYS = 3;
export const MAX_BACKFILL_DAYS = 400;
export const CHUNK_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface InsightsChunk {
  since: string;
  until: string;
}

export type InsightsWindow =
  | { ok: true; since: string; until: string; chunks: InsightsChunk[] }
  | { ok: false; error: string };

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function parseDay(value: string): Date | null {
  if (!DATE_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  // Reject dates that roll over, e.g. 2026-02-31.
  return Number.isNaN(d.getTime()) || dateStr(d) !== value ? null : d;
}

export function resolveInsightsWindow(
  params: { since?: string | null; until?: string | null },
  now: Date
): InsightsWindow {
  const today = dateStr(now);

  if (!params.since) {
    if (params.until) return { ok: false, error: "until needs since" };
    const since = dateStr(new Date(now.getTime() - REVISION_WINDOW_DAYS * DAY_MS));
    return { ok: true, since, until: today, chunks: [{ since, until: today }] };
  }

  const sinceDay = parseDay(params.since);
  if (!sinceDay) return { ok: false, error: "since must be a real date as YYYY-MM-DD" };
  const untilValue = params.until ?? today;
  const untilDay = parseDay(untilValue);
  if (!untilDay) return { ok: false, error: "until must be a real date as YYYY-MM-DD" };

  if (sinceDay > untilDay) return { ok: false, error: "since is after until" };
  if (untilValue > today) return { ok: false, error: "until is in the future" };
  const days = Math.round((untilDay.getTime() - sinceDay.getTime()) / DAY_MS) + 1;
  if (days > MAX_BACKFILL_DAYS) {
    return { ok: false, error: `range is ${days} days, the most is ${MAX_BACKFILL_DAYS}` };
  }

  const chunks: InsightsChunk[] = [];
  for (let start = sinceDay; start <= untilDay; start = new Date(start.getTime() + CHUNK_DAYS * DAY_MS)) {
    const end = new Date(Math.min(start.getTime() + (CHUNK_DAYS - 1) * DAY_MS, untilDay.getTime()));
    chunks.push({ since: dateStr(start), until: dateStr(end) });
  }
  return { ok: true, since: params.since, until: untilValue, chunks };
}
