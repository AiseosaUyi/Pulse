import type { CalendarStatus } from "@/lib/calendar/content-calendar";

export const STATUS_META: Record<CalendarStatus, { label: string; dot: string }> = {
  draft: { label: "Draft", dot: "bg-text-muted" },
  planned: { label: "Planned", dot: "bg-secondary-500" },
  late: { label: "Not posted yet", dot: "bg-orange-500" },
  posted: { label: "Posted", dot: "bg-success-500" },
  failed: { label: "Failed", dot: "bg-error-500" },
};

const PLATFORMS: Record<string, { name: string; color: string }> = {
  instagram: { name: "Instagram", color: "#E1306C" },
  facebook: { name: "Facebook", color: "#1877F2" },
  linkedin: { name: "LinkedIn", color: "#0A66C2" },
  tiktok: { name: "TikTok", color: "var(--foreground)" },
  youtube: { name: "YouTube", color: "#E60000" },
  x: { name: "X", color: "var(--foreground)" },
  blog: { name: "Blog", color: "#7C5CFC" },
};

export const platformName = (p: string) => PLATFORMS[p]?.name ?? p;
export const platformColor = (p: string) => PLATFORMS[p]?.color ?? "var(--foreground)";
