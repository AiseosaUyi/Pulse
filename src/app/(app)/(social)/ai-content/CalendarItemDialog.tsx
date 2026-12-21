"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter, useDialogs } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/Toaster";
import { deleteScheduledPost, markScheduledPostPosted } from "@/lib/actions/scheduled-posts";
import { dayLabel, type CalendarItem } from "@/lib/calendar/content-calendar";
import { STATUS_META, platformName } from "./calendar-meta";

export function CalendarItemDialog({
  item,
  tenantSlug,
  onClose,
}: {
  item: CalendarItem;
  tenantSlug: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const dialogs = useDialogs();
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const social = item.kind === "social";
  const posted = item.status === "posted";
  const status = STATUS_META[item.status];
  const when = `${dayLabel(item.day, { weekday: "long", month: "long", day: "numeric" })}${
    item.time ? `, ${item.time}` : ""
  }`;

  const run = (
    action: () => Promise<{ success: true } | { success: false; error: string }>,
    done: string
  ) => {
    setError(null);
    startTransition(async () => {
      const res = await action().catch(() => ({
        success: false as const,
        error: "That did not go through. Check your connection and try again.",
      }));
      if (!res.success) {
        setError(res.error);
        return;
      }
      toast.success(done);
      onClose();
      router.refresh();
    });
  };

  const copyCaption = async () => {
    try {
      await navigator.clipboard.writeText(item.body);
      toast.success("Caption copied");
    } catch {
      setError("Your browser blocked copying. Select the caption and copy it by hand.");
    }
  };

  const remove = async () => {
    const ok = await dialogs.confirm({
      title: "Remove this post from the calendar?",
      subtitle: "The caption and picture leave the calendar. This cannot be undone.",
      tone: "destructive",
      confirmLabel: "Remove",
    });
    if (ok) run(() => deleteScheduledPost(tenantSlug, item.id), "Removed from the calendar");
  };

  return (
    <Dialog open onClose={onClose} locked={isPending} size="lg">
      <div className="flex items-start justify-between gap-3 p-5 md:px-6">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold leading-tight text-foreground">
            {social ? `${platformName(item.platform)} post` : item.title}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-text-secondary">
            <span className="inline-flex items-center gap-1.5">
              <span className={`size-2 rounded-full ${status.dot}`} />
              {status.label}
            </span>
            <span>{!social && !posted && !item.time ? `Draft from ${when}` : when}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={isPending}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg text-text-muted hover:text-foreground"
          aria-label="Close"
        >
          <X size={18} />
        </button>
      </div>

      <div className="space-y-4 overflow-y-auto px-5 pb-4 md:px-6">
        {item.mediaUrls.length > 0 && (
          <div className="flex gap-3 overflow-x-auto">
            {item.mediaUrls.map((url, i) => (
              <figure key={url} className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={url}
                  alt={`Picture ${i + 1} for this post`}
                  className="max-h-64 rounded-xl border border-border object-contain"
                />
                <figcaption className="mt-1.5">
                  <button
                    type="button"
                    onClick={() => downloadPicture(url, `${item.platform}-${item.day}-${i + 1}`)}
                    className="text-sm text-primary-500 hover:underline"
                  >
                    Download picture
                  </button>
                </figcaption>
              </figure>
            ))}
          </div>
        )}

        {item.body && (
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">{item.body}</p>
        )}

        {item.error && (
          <p className="rounded-lg bg-error-500/10 px-3 py-2 text-sm text-error-500">{item.error}</p>
        )}

        {!social && !posted && (
          <p className="text-sm text-text-secondary">
            {item.status === "failed"
              ? item.liveUrl
                ? "The last update did not go through. An earlier version may still be live."
                : "Publishing did not go through. Open it to fix it and try again."
              : "Not on the blog yet. Open it to read, edit and publish."}
          </p>
        )}

        {social && !posted && (
          <div>
            <Label htmlFor="posted-link">Link to the live post (optional)</Label>
            <Input
              id="posted-link"
              type="url"
              inputMode="url"
              placeholder="https://"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              disabled={isPending}
            />
          </div>
        )}

        {error && (
          <p role="alert" className="text-sm text-error-500">
            {error}
          </p>
        )}
      </div>

      <DialogFooter>
        {social && !posted && (
          <Button variant="ghost" size="sm" className="mr-auto text-error-500" onClick={remove} disabled={isPending}>
            Remove
          </Button>
        )}
        {item.liveUrl && (
          <Button variant="outline" size="sm" asChild>
            <a href={item.liveUrl} target="_blank" rel="noopener noreferrer">
              View live
            </a>
          </Button>
        )}
        {social && item.body && (
          <Button variant="outline" size="sm" onClick={copyCaption}>
            Copy caption
          </Button>
        )}
        {social && !posted && (
          <Button
            size="sm"
            onClick={() => run(() => markScheduledPostPosted(tenantSlug, item.id, link), "Marked as posted")}
            disabled={isPending}
          >
            {isPending ? "Saving..." : "Mark as posted"}
          </Button>
        )}
        {item.editHref && (
          <Button size="sm" asChild>
            <Link href={item.editHref}>{posted ? "Edit" : "Open to publish"}</Link>
          </Button>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/** A cross-site `download` attribute is ignored, so fetch the file first and
 *  open it in a new tab when the picture host does not allow that. */
async function downloadPicture(url: string, name: string) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${name}.${blob.type.split("/")[1]?.replace("jpeg", "jpg") || "jpg"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  } catch {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
