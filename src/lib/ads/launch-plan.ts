// Pure: turn the "New ad" form into the Meta objects to create. No I/O, so
// it is unit tested in tests/unit/ads-launch-plan.test.ts. The runner
// (src/lib/ads/launch-runner.ts) does the platform calls.

import { z } from "zod";

export const LAUNCH_GOALS = ["traffic", "messages", "sales", "awareness"] as const;
export type LaunchGoal = (typeof LAUNCH_GOALS)[number];

// `soon`: Composio's Meta tools can't build it yet (no WhatsApp destination
// or WhatsApp button in METAADS_CREATE_AD_SET / METAADS_CREATE_AD).
export const GOAL_INFO: Record<LaunchGoal, { label: string; line: string; needsPixel: boolean; needsLink: boolean; soon?: boolean }> = {
  traffic: { label: "Site visits", line: "Send people to your website or menu.", needsPixel: false, needsLink: true },
  messages: { label: "WhatsApp chats", line: "Start chats on WhatsApp. Best when people order by message.", needsPixel: false, needsLink: false, soon: true },
  sales: { label: "Sales", line: "Find people likely to buy on your site. Needs the Meta pixel.", needsPixel: true, needsLink: true },
  awareness: { label: "Get seen", line: "Show your brand to as many local people as possible.", needsPixel: false, needsLink: true },
};

// The buttons Composio's METAADS_CREATE_AD accepts (its call_to_action enum).
export const CTA_OPTIONS = ["SHOP_NOW", "LEARN_MORE", "GET_OFFER", "CONTACT_US", "SIGN_UP", "BOOK_NOW"] as const;
export type CtaOption = (typeof CTA_OPTIONS)[number];
export const CTA_LABEL: Record<CtaOption, string> = {
  SHOP_NOW: "Shop now",
  LEARN_MORE: "Learn more",
  GET_OFFER: "Get offer",
  CONTACT_US: "Contact us",
  SIGN_UP: "Sign up",
  BOOK_NOW: "Book now",
};
/** Older saved launches used buttons Composio doesn't take. */
export function normalizeCta(cta: string): CtaOption {
  if (cta === "ORDER_NOW") return "SHOP_NOW";
  if (cta === "BOOK_TRAVEL") return "BOOK_NOW";
  return (CTA_OPTIONS as readonly string[]).includes(cta) ? (cta as CtaOption) : "SHOP_NOW";
}

/** Meta refused ₦1,000 a day on Sippy Life (subcode 3858558) and took ₦3,000. */
export const MIN_DAILY_BUDGET = 3000;

// Meta shows roughly this much before "See more" / truncation.
export const PRIMARY_TEXT_VISIBLE = 125;
export const HEADLINE_MAX = 40;

export const launchInputSchema = z
  .object({
    adAccountId: z.string().uuid(),
    goal: z.enum(LAUNCH_GOALS),
    name: z.string().trim().min(1).max(120),
    primaryText: z.string().trim().min(1, "Write the main text").max(2000),
    // Shown in the preview only: Composio's METAADS_CREATE_AD has no headline
    // field, so Meta shows the link's page title.
    headline: z.string().trim().max(HEADLINE_MAX * 2),
    description: z.string().trim().max(120).nullable(),
    cta: z.enum(CTA_OPTIONS),
    link: z.string().trim().url("Enter a full link starting with https://").max(1000).nullable(),
    imageUrl: z.string().url(),
    pageId: z.string().trim().regex(/^\d+$/, "Pick a Facebook Page"),
    cities: z.array(z.string().trim().min(1)).max(10),
    ageMin: z.number().int().min(18).max(65),
    ageMax: z.number().int().min(18).max(65),
    dailyBudget: z.number().min(MIN_DAILY_BUDGET, `Meta needs at least ₦${MIN_DAILY_BUDGET.toLocaleString()} a day`).max(50_000_000),
    endDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
  })
  .refine((v) => v.ageMin <= v.ageMax, { message: "Minimum age must be below maximum age", path: ["ageMin"] })
  .refine((v) => !GOAL_INFO[v.goal].soon, { message: "WhatsApp ads can't be made from Pulse yet. Pick Site visits.", path: ["goal"] })
  .refine((v) => v.goal === "messages" || !!v.link, { message: "Add the link people should land on", path: ["link"] });

export type LaunchInput = z.infer<typeof launchInputSchema>;

export interface LaunchPlan {
  campaign: { name: string; objective: string; dailyBudgetMinor: number };
  adSet: {
    name: string;
    optimizationGoal: string;
    promotedObject?: Record<string, unknown>;
    targetingBase: Record<string, unknown>;
    endTime?: string;
  };
  creative: { link: string; message: string; callToAction: CtaOption };
  adName: string;
}

export function buildLaunchPlan(input: LaunchInput, ctx: { pixelId: string | null; currencyMinorFactor?: number }): LaunchPlan {
  if (input.goal === "sales" && !ctx.pixelId) throw new Error("Sales ads need the Meta pixel. Set up tracking first or pick Site visits.");
  const factor = ctx.currencyMinorFactor ?? 100;
  const stamp = input.name;

  const objective =
    input.goal === "traffic" ? "OUTCOME_TRAFFIC" : input.goal === "messages" ? "OUTCOME_ENGAGEMENT" : input.goal === "sales" ? "OUTCOME_SALES" : "OUTCOME_AWARENESS";

  // Composio's METAADS_CREATE_AD_SET takes only these goals (no
  // LANDING_PAGE_VIEWS) and no destination_type.
  const adSet: LaunchPlan["adSet"] = {
    name: `${stamp} · ad set`,
    optimizationGoal: input.goal === "traffic" ? "LINK_CLICKS" : input.goal === "sales" ? "OFFSITE_CONVERSIONS" : input.goal === "messages" ? "CONVERSATIONS" : "REACH",
    targetingBase: {
      age_min: input.ageMin,
      age_max: input.ageMax,
      // Meta allows Advantage+ audience only with the top age at 65.
      targeting_automation: { advantage_audience: input.ageMax === 65 ? 1 : 0 },
      // Facebook and Instagram only. Audience Network brings cheap accidental
      // taps that never load the page (seen on Sippy: 20% CTR, 24% page loads).
      publisher_platforms: ["facebook", "instagram"],
    },
  };
  if (input.goal === "sales") adSet.promotedObject = { pixel_id: ctx.pixelId, custom_event_type: "PURCHASE" };
  if (input.endDate) adSet.endTime = `${input.endDate}T23:59:00+0100`;

  return {
    campaign: { name: stamp, objective, dailyBudgetMinor: Math.round(input.dailyBudget * factor) },
    adSet,
    creative: { link: input.link ?? "", message: input.primaryText, callToAction: normalizeCta(input.cta) },
    adName: `${stamp} · ad`,
  };
}

/**
 * Composio's targeting places: one `location_type` and a list of ids. Empty
 * list = the whole country. Cities get a 16 mile (about 25 km) radius.
 */
export function geoTargeting(places: Array<{ key: string; type: string }>, countryCode = "NG"): Record<string, unknown> {
  if (places.length === 0) return { location_type: "countries", locations: [countryCode] };
  const types = new Set(places.map((p) => (p.type === "region" ? "regions" : "cities")));
  if (types.size > 1) throw new Error("Meta takes either cities or states in one ad, not both. Use only cities, or only states.");
  const type = [...types][0];
  return {
    location_type: type,
    locations: places.map((p) => p.key),
    ...(type === "cities" ? { location_radius: 16 } : {}),
  };
}

/** A sensible starting daily budget: enough for about 2 results a day at the target, at least the Meta minimum. */
export function suggestedDailyBudget(targetCost: number | null): number {
  if (!targetCost) return 3000;
  const v = Math.max(MIN_DAILY_BUDGET, targetCost * 2);
  return Math.round(v / 500) * 500;
}
