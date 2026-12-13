// Pure: turn the "New ad" form into the Meta objects to create. No I/O, so
// it is unit tested in tests/unit/ads-launch-plan.test.ts. The runner
// (src/lib/ads/launch-runner.ts) does the platform calls.

import { z } from "zod";
import { cleanAmount, utcOffsetFor } from "@/lib/ads/market";
import type { NormalizedAd, NormalizedAdSet, NormalizedCampaign } from "@/lib/types/ads-platform";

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

// No fixed minimum daily budget: Meta sets one per ad account and currency.
// The readiness check reads it (`min_daily_budget`) and the wizard and the
// budget editor use it; when it is unknown, Meta's own refusal (subcode
// 3858558) is mapped to plain words by launch-errors.ts.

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
    dailyBudget: z.number().positive("Enter a daily budget").max(50_000_000_000),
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

export function buildLaunchPlan(
  input: LaunchInput,
  ctx: {
    pixelId: string | null;
    currencyMinorFactor?: number;
    /** promoted_object.custom_event_type for Sales ads: WIN_META_EVENT[playbook.win.kind].customEventType. */
    customEventType?: string;
    /** The ad account's IANA timezone, for the end date. */
    timeZone?: string | null;
  }
): LaunchPlan {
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
      // taps that never load the page (seen in production: 20% CTR, 24% page loads).
      publisher_platforms: ["facebook", "instagram"],
    },
  };
  if (input.goal === "sales") adSet.promotedObject = { pixel_id: ctx.pixelId, custom_event_type: ctx.customEventType ?? "PURCHASE" };
  if (input.endDate) adSet.endTime = `${input.endDate}T23:59:00${utcOffsetFor(input.endDate, ctx.timeZone)}`;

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
export function geoTargeting(places: Array<{ key: string; type: string }>, countryCode: string): Record<string, unknown> {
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

/**
 * A sensible starting daily budget: enough for about 2 results a day at the
 * target, else a thirtieth of the monthly budget, never below Meta's minimum
 * for the account when known. Null when there is nothing to go on.
 */
export function suggestedDailyBudget(targetCost: number | null, minDaily: number | null = null, monthlyBudget: number | null = null): number | null {
  const base = targetCost ? targetCost * 2 : monthlyBudget ? monthlyBudget / 30 : minDaily ? minDaily * 2 : null;
  if (!base) return null;
  const v = cleanAmount(base);
  return minDaily && v < minDaily ? Math.ceil(minDaily) : v;
}

/** Plain-words problem with a daily budget, or null when it is fine. Unknown minimum never blocks. */
export function dailyBudgetProblem(amount: number, minDaily: number | null, fmt: (n: number) => string): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return "Enter a daily budget above zero.";
  if (minDaily && amount < minDaily) return `Meta needs at least ${fmt(minDaily)} a day on this ad account.`;
  return null;
}

/**
 * The rows a launch just created, in the sync's shapes, so the campaign shows
 * in Pulse right away instead of after the nightly structure sync. The sync
 * overwrites them with Meta's own values later.
 */
export function launchedStructure(
  input: Pick<LaunchInput, "name" | "dailyBudget">,
  plan: LaunchPlan,
  steps: { campaignId: string; adSetId?: string; adId?: string },
  targeting: Record<string, unknown>
): { campaign: NormalizedCampaign; adSet: NormalizedAdSet | null; ad: NormalizedAd | null } {
  const campaign: NormalizedCampaign = {
    externalId: steps.campaignId,
    name: plan.campaign.name,
    objective: plan.campaign.objective,
    status: "paused",
    effectiveStatus: "PAUSED",
    budgetMode: "daily",
    budgetAmount: input.dailyBudget,
    bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    startTime: null,
    endTime: plan.adSet.endTime ?? null,
    raw: { source: "pulse_launch" },
  };
  const adSet: NormalizedAdSet | null = steps.adSetId
    ? {
        externalId: steps.adSetId,
        campaignExternalId: steps.campaignId,
        name: plan.adSet.name,
        status: "paused",
        effectiveStatus: "PAUSED",
        budgetMode: null,
        budgetAmount: null,
        optimizationGoal: plan.adSet.optimizationGoal,
        billingEvent: "IMPRESSIONS",
        targeting,
        raw: { source: "pulse_launch", ...(plan.adSet.promotedObject ? { promoted_object: plan.adSet.promotedObject } : {}) },
      }
    : null;
  const ad: NormalizedAd | null =
    steps.adSetId && steps.adId
      ? { externalId: steps.adId, adSetExternalId: steps.adSetId, name: plan.adName, status: "paused", effectiveStatus: "PAUSED", creativeExternalId: null, raw: { source: "pulse_launch" } }
      : null;
  return { campaign, adSet, ad };
}
