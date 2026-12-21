"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import type { ContentCalendar } from "@/lib/services/month-calendar";
import {
  dayLabel,
  monthGrid,
  shiftMonth,
  type CalendarItem,
} from "@/lib/calendar/content-calendar";
import { CalendarItemDialog } from "./CalendarItemDialog";
import { STATUS_META, platformColor, platformName } from "./calendar-meta";

const MAX_PER_DAY = 3;
const navButton =
  "flex size-9 items-center justify-center rounded-lg border border-border text-text-muted hover:text-foreground hover:bg-card-hover transition-colors";

export function CalendarView({
  calendar,
  tenantSlug,
}: {
  calendar: ContentCalendar;
  tenantSlug: string;
}) {
  const { month, today, items, failed } = calendar;
  const [open, setOpen] = useState<CalendarItem | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const byDay = new Map<string, CalendarItem[]>();
  for (const item of items) byDay.set(item.day, [...(byDay.get(item.day) ?? []), item]);
  const days = monthGrid(month);
  // The phone list shows this month only, and only days with something on them.
  const listed = days.filter((d) => d.startsWith(month) && byDay.has(d));

  return (
    <div className="bg-card rounded-2xl border border-border p-4 md:p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-base font-semibold text-foreground">
          {dayLabel(`${month}-01`, { month: "long", year: "numeric" })}
        </h2>
        <div className="flex items-center gap-1">
          <Link href={`/ai-content?month=${shiftMonth(month, -1)}`} className={navButton} aria-label="Previous month">
            <ChevronLeft size={16} />
          </Link>
          <Link
            href="/ai-content"
            className="flex h-9 items-center px-3 rounded-lg border border-border text-xs text-text-muted hover:text-foreground hover:bg-card-hover transition-colors"
          >
            Today
          </Link>
          <Link href={`/ai-content?month=${shiftMonth(month, 1)}`} className={navButton} aria-label="Next month">
            <ChevronRight size={16} />
          </Link>
        </div>
      </div>

      {failed && (
        <p role="alert" className="mb-4 rounded-lg bg-error-500/10 px-3 py-2 text-sm text-error-500">
          Some posts could not be loaded. Refresh the page to try again.
        </p>
      )}

      {/* Month grid */}
      <div className="hidden md:block">
        <div className="grid grid-cols-7 pb-2">
          {days.slice(0, 7).map((d) => (
            <p key={d} className="px-2 text-xs text-text-muted">
              {dayLabel(d, { weekday: "short" })}
            </p>
          ))}
        </div>
        <div className="grid grid-cols-7 border-l border-t border-border/60">
          {days.map((day) => {
            const all = byDay.get(day) ?? [];
            const shown = expanded === day ? all : all.slice(0, MAX_PER_DAY);
            const inMonth = day.startsWith(month);
            return (
              <div
                key={day}
                className={`group min-h-28 min-w-0 border-r border-b border-border/60 p-1.5 flex flex-col gap-1 ${
                  inMonth ? "" : "bg-background/60"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`flex size-6 items-center justify-center rounded-full text-xs ${
                      day === today
                        ? "bg-primary-500 text-white font-semibold"
                        : inMonth
                          ? "text-foreground"
                          : "text-text-muted"
                    }`}
                  >
                    {Number(day.slice(8))}
                  </span>
                  {day >= today && (
                    <Link
                      href={`/composer?date=${day}`}
                      aria-label={`Write a post for ${dayLabel(day, { month: "long", day: "numeric" })}`}
                      className="flex size-6 items-center justify-center rounded text-text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-primary-500"
                    >
                      <Plus size={14} />
                    </Link>
                  )}
                </div>
                {shown.map((item) => (
                  <ItemButton key={`${item.kind}-${item.id}`} item={item} onOpen={setOpen} />
                ))}
                {all.length > MAX_PER_DAY && (
                  <button
                    type="button"
                    onClick={() => setExpanded(expanded === day ? null : day)}
                    className="px-1.5 text-left text-xs text-text-muted hover:text-foreground"
                  >
                    {expanded === day ? "Show less" : `+${all.length - MAX_PER_DAY} more`}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Phone: a plain list of the days that have posts */}
      <div className="md:hidden space-y-4">
        {listed.length === 0 && !failed && (
          <p className="py-8 text-center text-sm text-text-muted">Nothing on the calendar this month.</p>
        )}
        {listed.map((day) => (
          <div key={day}>
            <p className={`mb-1.5 text-xs ${day === today ? "font-semibold text-primary-500" : "text-text-muted"}`}>
              {day === today ? "Today" : dayLabel(day, { weekday: "short", month: "short", day: "numeric" })}
            </p>
            <div className="space-y-1.5">
              {byDay.get(day)!.map((item) => (
                <ItemButton key={`${item.kind}-${item.id}`} item={item} onOpen={setOpen} large />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-4 mt-4 flex-wrap">
        {(["draft", "planned", "late", "posted", "failed"] as const).map((s) => (
          <span key={s} className="flex items-center gap-1.5 text-xs text-text-muted">
            <span className={`size-2 rounded-full ${STATUS_META[s].dot}`} />
            {STATUS_META[s].label}
          </span>
        ))}
      </div>

      {open && (
        <CalendarItemDialog item={open} tenantSlug={tenantSlug} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function ItemButton({
  item,
  onOpen,
  large = false,
}: {
  item: CalendarItem;
  onOpen: (item: CalendarItem) => void;
  large?: boolean;
}) {
  const color = platformColor(item.platform);
  const status = STATUS_META[item.status];
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      title={`${platformName(item.platform)}: ${item.title} (${status.label})`}
      className={`flex w-full min-w-0 items-center gap-1.5 rounded-md text-left text-foreground hover:brightness-95 ${
        large ? "min-h-11 px-3 py-2 text-sm" : "px-1.5 py-1 text-xs"
      }`}
      style={{ backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)` }}
    >
      <span className={`size-2 shrink-0 rounded-full ${status.dot}`} aria-hidden />
      <span className="shrink-0 font-medium" style={{ color }}>
        {platformName(item.platform)}
      </span>
      <span className="truncate">{item.title}</span>
      <span className="sr-only">{status.label}</span>
    </button>
  );
}
