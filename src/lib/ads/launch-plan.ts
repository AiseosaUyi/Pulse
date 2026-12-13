// Pure: turn the "New ad" form into the Meta objects to create. No I/O, so
// it is unit tested in tests/unit/ads-launch-plan.test.ts. The runner
// (src/lib/ads/launch-runner.ts) does the platform calls.

import { z } from "zod";

export const LAUNCH_GOALS = ["traffic", "messages", "sales", "awareness"] as const;
export type LaunchGoal = (typeof LAUNCH_GOALS)[number];

export const GOAL_INFO: Record<LaunchGoal, { label: string; line: string; needsPixel: boolean; needsLink: boolean }> = {
  traffic: { label: "Site visits", line: "Send people to your website or menu.", needsPixel: false, needsLink: true },
  messages: { label: "WhatsApp chats", line: "Start chats on WhatsApp. Best when people order by message.", needsPixel: false, needsLink: false },
  sales: { label: "Sales", line: "Find people likely to buy on your site. Needs the Meta pixel.", needsPixel: true, needsLink: true },
  awareness: { label: "Get seen", line: "Show your brand to as many local people as possible.", needsPixel: false, needsLink: true },
};

export const CTA_OPTIONS = ["ORDER_NOW", "SHOP_NOW", "LEARN_MORE", "SIGN_UP", "CONTACT_US", "GET_OFFER", "BOOK_TRAVEL"] as const;
export const CTA_LABEL: Record<(typeof CTA_OPTIONS)[number], string> = {
  ORDER_NOW: "Order now",
  SHOP_NOW: "Shop now",
  LEARN_MORE: "Learn more",
  SIGN_UP: "Sign up",
  CONTACT_US: "Contact us",
  GET_OFFER: "Get offer",
  BOOK_TRAVEL: "Book now",
};

// Meta shows roughly this much before "See more" / truncation.
export const PRIMARY_TEXT_VISIBLE = 125;
export const HEADLINE_MAX = 40;

export const launchInputSchema = z
  .object({
    adAccountId: z.string().uuid(),
    goal: z.enum(LAUNCH_GOALS),
    name: z.string().trim().min(1).max(120),
    primaryText: z.string().trim().min(1, "Write the main text").max(2000),
    headline: z.string().trim().min(1, "Add a headline").max(HEADLINE_MAX * 2),
    description: z.string().trim().max(120).nullable(),
    cta: z.enum(CTA_OPTIONS),
    link: z.string().trim().url("Enter a full link starting with https://").max(1000).nullable(),
    imageUrl: z.string().url(),
    pageId: z.string().trim().regex(/^\d+$/, "Pick a Facebook Page"),
    cities: z.array(z.string().trim().min(1)).max(10),
    ageMin: z.number().int().min(18).max(65),
    ageMax: z.number().int().min(18).max(65),
    dailyBudget: z.number().min(1000, "Meta needs at least ₦1,000 a day").max(50_000_000),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
  })
  .refine((v) => v.ageMin <= v.ageMax, { message: "Minimum age must be below maximum age", path: ["ageMin"] })
  .refine((v) => v.goal === "messages" || !!v.link, { message: "Add the link people should land on", path: ["link"] });

export type LaunchInput = z.infer<typeof launchInputSchema>;

export interface LaunchPlan {
  campaign: { name: string; objective: string; dailyBudgetMinor: number };
  adSet: {
    name: string;
    optimizationGoal: string;
    destinationType?: string;
    promotedObject?: Record<string, unknown>;
    targetingBase: Record<string, unknown>;
    endTime?: string;
  };
  creative: {
    name: string;
    link: string;
    message: string;
    headline: string;
    description?: string;
    callToAction: { type: string; value: Record<string, unknown> };
  };
  adName: string;
}

export function buildLaunchPlan(input: LaunchInput, ctx: { pixelId: string | null; currencyMinorFactor?: number }): LaunchPlan {
  if (input.goal === "sales" && !ctx.pixelId) throw new Error("Sales ads need the Meta pixel. Set up tracking first or pick Site visits.");
  const factor = ctx.currencyMinorFactor ?? 100;
  const stamp = input.name;

  const objective =
    input.goal === "traffic" ? "OUTCOME_TRAFFIC" : input.goal === "messages" ? "OUTCOME_ENGAGEMENT" : input.goal === "sales" ? "OUTCOME_SALES" : "OUTCOME_AWARENESS";

  const adSet: LaunchPlan["adSet"] = {
    name: `${stamp} · ad set`,
    optimizationGoal:
      input.goal === "traffic" ? "LANDING_PAGE_VIEWS" : input.goal === "messages" ? "CONVERSATIONS" : input.goal === "sales" ? "OFFSITE_CONVERSIONS" : "REACH",
    targetingBase: {
      age_min: input.ageMin,
      age_max: input.ageMax,
      targeting_automation: { advantage_audience: 1 },
      // Facebook and Instagram only. Audience Network brings cheap accidental
      // taps that never load the page (seen on Sippy: 20% CTR, 24% page loads).
      publisher_platforms: ["facebook", "instagram"],
    },
  };
  if (input.goal === "traffic" || input.goal === "sales") adSet.destinationType = "WEBSITE";
  if (input.goal === "messages") {
    adSet.destinationType = "WHATSAPP";
    adSet.promotedObject = { page_id: input.pageId };
  }
  if (input.goal === "sales") adSet.promotedObject = { pixel_id: ctx.pixelId, custom_event_type: "PURCHASE" };
  if (input.endDate) adSet.endTime = `${input.endDate}T23:59:00+0100`;

  const link = input.goal === "messages" ? "https://api.whatsapp.com/send" : (input.link as string);
  const callToAction =
    input.goal === "messages"
      ? { type: "WHATSAPP_MESSAGE", value: { app_destination: "WHATSAPP" } }
      : { type: input.cta, value: { link } };

  return {
    campaign: { name: stamp, objective, dailyBudgetMinor: Math.round(input.dailyBudget * factor) },
    adSet,
    creative: {
      name: `${stamp} · creative`,
      link,
      message: input.primaryText,
      headline: input.headline,
      ...(input.description ? { description: input.description } : {}),
      callToAction,
    },
    adName: `${stamp} · ad`,
  };
}

/** Meta geo targeting from looked-up places. Empty list = the whole country. */
export function geoTargeting(places: Array<{ key: string; type: string }>, countryCode = "NG"): Record<string, unknown> {
  if (places.length === 0) return { countries: [countryCode] };
  const regions = places.filter((p) => p.type === "region").map((p) => ({ key: p.key }));
  const cities = places.filter((p) => p.type === "city").map((p) => ({ key: p.key, radius: 25, distance_unit: "kilometer" }));
  return { ...(regions.length ? { regions } : {}), ...(cities.length ? { cities } : {}) };
}

/** A sensible starting daily budget: enough for about 2 results a day at the target, at least ₦2,000. */
export function suggestedDailyBudget(targetCost: number | null): number {
  if (!targetCost) return 3000;
  const v = Math.max(2000, targetCost * 2);
  return Math.round(v / 500) * 500;
}
