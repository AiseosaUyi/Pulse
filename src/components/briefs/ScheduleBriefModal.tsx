"use client";

import { useState, useTransition } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/Toaster";
import { scheduleBriefPost } from "@/lib/actions/scheduled-posts";
import type { ContentBrief } from "@/lib/types/intelligence";

export function ScheduleBriefModal({
  tenantSlug,
  brief,
  onClose,
}: {
  tenantSlug: string;
  brief: ContentBrief;
  onClose: () => void;
}) {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const defaultDate = tomorrow.toISOString().slice(0, 10);

  const [date, setDate] = useState(defaultDate);
  const [time, setTime] = useState("10:00");
  const [caption, setCaption] = useState(brief.draftContent ?? "");
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    setError(null);
    const scheduledFor = new Date(`${date}T${time}:00`).toISOString();
    startTransition(async () => {
      const res = await scheduleBriefPost(tenantSlug, {
        platform: brief.platform,
        content: caption,
        scheduledFor,
        status: "scheduled",
      });
      if (!res.success) {
        setError(res.error);
        return;
      }
      toast.success("Added to the calendar");
      onClose();
    });
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-card rounded-2xl border border-border w-full max-w-lg my-8">
        <div className="flex items-center justify-between p-5 border-b border-border/30">
          <div className="min-w-0 flex-1 mr-3">
            <h2 className="text-foreground font-semibold truncate">
              Schedule: {brief.title}
            </h2>
            <p className="text-text-muted text-xs mt-0.5 capitalize">
              {brief.platform} · {brief.contentType}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-foreground"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="sp-date">Date</Label>
              <Input
                id="sp-date"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                disabled={isPending}
              />
            </div>
            <div>
              <Label htmlFor="sp-time">Time</Label>
              <Input
                id="sp-time"
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                disabled={isPending}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="sp-caption">Caption</Label>
            <Textarea
              id="sp-caption"
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              rows={6}
              disabled={isPending}
            />
          </div>
          {error && (
            <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
          )}
        </div>

        <div className="flex justify-end gap-2 p-5 border-t border-border/30">
          <Button variant="outline" onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending}>
            {isPending ? "Scheduling..." : "Schedule post"}
          </Button>
        </div>
      </div>
    </div>
  );
}
