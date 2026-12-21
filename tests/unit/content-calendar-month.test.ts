import { describe, it, expect } from "vitest";
import {
  blogToItem,
  dayIn,
  errorText,
  monthGrid,
  parseMonth,
  safeHttpUrl,
  safeTimeZone,
  shiftMonth,
  socialToItem,
  type BlogRow,
  type SocialRow,
} from "@/lib/calendar/content-calendar";

const timeZone = "Africa/Lagos";
const now = new Date("2026-12-21T12:00:00Z");

const social = (over: Partial<SocialRow> = {}): SocialRow => ({
  id: "s1",
  platform: "instagram",
  content: "\nFirst line\nSecond line",
  scheduled_for: "2026-12-22T11:00:00Z",
  status: "scheduled",
  platform_post_url: null,
  error_message: null,
  ...over,
});
const blog = (over: Partial<BlogRow> = {}): BlogRow => ({
  id: "b1",
  title: "How many drinks",
  slug: "how-many",
  meta_description: null,
  status: "draft",
  created_at: "2026-12-10T09:00:00Z",
  updated_at: "2026-12-12T09:00:00Z",
  scheduled_at: null,
  published_at: null,
  published_date: null,
  last_error: null,
  contentful_entry_id: null,
  ...over,
});

describe("month grid", () => {
  it("starts on Monday and covers whole weeks", () => {
    const days = monthGrid("2026-12");
    expect(days[0]).toBe("2026-11-30");
    expect(days[days.length - 1]).toBe("2027-01-03");
    expect(days).toHaveLength(35);
  });
  it("needs only four weeks for a February that starts on Monday", () => {
    expect(monthGrid("2027-02")).toHaveLength(28);
  });
  it("moves across years", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });
  it("ignores a bad month in the address", () => {
    expect(parseMonth("2026-13", "2026-12-21")).toBe("2026-12");
    expect(parseMonth(["2026-11"], "2026-12-21")).toBe("2026-11");
    expect(parseMonth(undefined, "2026-12-21")).toBe("2026-12");
  });
});

describe("days are in the tenant's time zone", () => {
  it("puts 11:30 PM UTC on the next Lagos day", () => {
    expect(dayIn("2026-12-21T23:30:00Z", timeZone)).toBe("2026-12-22");
  });
  it("falls back for a bad zone", () => {
    expect(safeTimeZone("Not/AZone")).toBe("Africa/Lagos");
    expect(safeTimeZone("America/New_York")).toBe("America/New_York");
  });
});

describe("social posts", () => {
  it("shows the first caption line and the local time", () => {
    const i = socialToItem(social(), { timeZone, now });
    expect(i).toMatchObject({ title: "First line", day: "2026-12-22", time: "12:00 PM", status: "planned" });
  });
  it("is late once its time passes, unless posted", () => {
    const past = { scheduled_for: "2026-12-21T11:00:00Z" };
    expect(socialToItem(social(past), { timeZone, now }).status).toBe("late");
    expect(socialToItem(social({ ...past, status: "published" }), { timeZone, now }).status).toBe("posted");
  });
  it("keeps a draft a draft and shows why a post failed", () => {
    expect(socialToItem(social({ status: "draft" }), { timeZone, now }).status).toBe("draft");
    expect(socialToItem(social({ status: "failed", error_message: "x" }), { timeZone, now }).error).toBe("x");
  });
});

describe("blog posts", () => {
  const opts = { timeZone, now, liveUrl: "https://sippy.life/blog/how-many" };
  it("places a published post on its publish day with its link", () => {
    const i = blogToItem(blog({ status: "published", published_at: "2026-12-20T10:00:00Z" }), opts);
    expect(i).toMatchObject({ day: "2026-12-20", status: "posted", liveUrl: opts.liveUrl });
  });
  it("places a draft on the day it arrived, with no live link", () => {
    expect(blogToItem(blog(), opts)).toMatchObject({ day: "2026-12-10", status: "draft", liveUrl: null });
  });
  it("shows a failed publish with its reason", () => {
    const i = blogToItem(blog({ status: "publish_failed", last_error: { message: "Missing cover" } }), opts);
    expect(i).toMatchObject({ status: "failed", error: "Missing cover", liveUrl: null });
  });
  it("keeps the live link when only a later update failed", () => {
    const i = blogToItem(blog({ status: "publish_failed", contentful_entry_id: "abc" }), opts);
    expect(i).toMatchObject({ status: "failed", liveUrl: opts.liveUrl });
  });
});

describe("links and errors", () => {
  it("only accepts web links", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("instagram.com/p/1")).toBeNull();
    expect(safeHttpUrl(" https://www.instagram.com/p/1 ")).toBe("https://www.instagram.com/p/1");
  });
  it("reads error text from any shape", () => {
    expect(errorText({ error: "a" })).toBe("a");
    expect(errorText({ code: 1 })).toBeNull();
  });
});
