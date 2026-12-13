// The ads playbook: what each tenant's ads are for and how Pulse runs them.
// Stored at tenants.settings.ads.playbook (JSONB, merged on save), next to
// the business numbers in profile.ts. Pure: no I/O, unit tested in
// tests/unit/ads-playbook.test.ts.
//
// Nothing in the Ads module may branch on a tenant's name. Anything that
// differs between businesses (country, currency, what a "win" is, which
// goals New ad offers, wording, guardrail thresholds) is read from here.
// Presets are starting data a tenant picks once and then edits; they are
// not code paths.

import { z } from "zod";
import { LAUNCH_GOALS, type LaunchGoal } from "@/lib/ads/launch-plan";

/** What one result is for this business. Drives wording and the Meta event. */
export const WIN_KINDS = ["purchase", "ticket", "signup", "lead", "chat"] as const;
export type WinKind = (typeof WIN_KINDS)[number];

/** Meta standard event (Pixel and Conversions API) and the ad set promoted_object custom_event_type for each win. */
export const WIN_META_EVENT: Record<WinKind, { pixelEvent: string; customEventType: string }> = {
  purchase: { pixelEvent: "Purchase", customEventType: "PURCHASE" },
  ticket: { pixelEvent: "Purchase", customEventType: "PURCHASE" },
  signup: { pixelEvent: "CompleteRegistration", customEventType: "COMPLETE_REGISTRATION" },
  lead: { pixelEvent: "Lead", customEventType: "LEAD" },
  chat: { pixelEvent: "Contact", customEventType: "CONTACT" },
};

export const PRESETS = ["delivery", "events", "education", "leads", "custom"] as const;
export type PresetId = (typeof PRESETS)[number];

const goalLabelSchema = z.object({ label: z.string().trim().min(1).max(40), line: z.string().trim().min(1).max(140) });

export const playbookSchema = z.object({
  preset: z.enum(PRESETS),
  /** ISO 3166-1 alpha-2. Places search, "whole country" targeting and the competitor ad library use it. */
  country: z.string().regex(/^[A-Z]{2}$/),
  /** null = read from the connected ad account (Meta returns currency and timezone_name). */
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  timezone: z.string().min(3).max(60).nullable(),
  win: z.object({
    kind: z.enum(WIN_KINDS),
    /** Wording: "order", "ticket", "signup"... singular and plural. */
    singular: z.string().trim().min(1).max(30),
    plural: z.string().trim().min(1).max(30),
  }),
  goals: z.object({
    enabled: z.array(z.enum(LAUNCH_GOALS)).min(1),
    default: z.enum(LAUNCH_GOALS),
    /** Per-tenant wording for the goal cards; missing keys use the built-in text. */
    labels: z.partialRecord(z.enum(LAUNCH_GOALS), goalLabelSchema),
  }),
  /** Where wins are counted: Pulse's orders webhook, the Meta pixel, or both. */
  winSource: z.enum(["orders_webhook", "pixel", "both", "none"]),
  examples: z.object({
    brief: z.string().trim().max(200),
    places: z.string().trim().max(120),
  }),
  guardrails: z.object({
    /** Pause when cost per win runs above this multiple of the target... */
    maxCostMultiple: z.number().min(1).max(10),
    /** ...or when this multiple of the target is spent with no win at all. */
    noWinSpendMultiple: z.number().min(1).max(20),
    /** How long a new launch is watched closely. */
    watchHours: z.number().int().min(24).max(336),
    /**
     * Opt in to Pulse pausing a campaign that breaks the cost or no-win limit.
     * Missing or false = alert only. Read it with autoPauseEnabled().
     */
    autoPause: z.boolean().optional(),
  }),
});

export type Playbook = z.infer<typeof playbookSchema>;

const BASE_GUARDRAILS: Playbook["guardrails"] = { maxCostMultiple: 2, noWinSpendMultiple: 3, watchHours: 72 };

export const PRESET_INFO: Record<PresetId, { label: string; line: string }> = {
  delivery: { label: "Delivery and ordering", line: "People order online or on WhatsApp and you deliver." },
  events: { label: "Events and ticketing", line: "People buy tickets for dated events." },
  education: { label: "Education and app signups", line: "People sign up for a course, an app or a waitlist." },
  leads: { label: "Leads and B2B", line: "People leave their details and your team follows up." },
  custom: { label: "Something else", line: "Start plain and set each part yourself." },
};

/** Starting data per preset. `country` is filled by the caller. */
export const PRESET_DEFAULTS: Record<PresetId, Omit<Playbook, "country" | "preset">> = {
  delivery: {
    currency: null,
    timezone: null,
    win: { kind: "purchase", singular: "order", plural: "orders" },
    goals: { enabled: ["traffic", "sales", "messages", "awareness"], default: "traffic", labels: {} },
    winSource: "orders_webhook",
    examples: { brief: "Fast delivery to your door this weekend", places: "Your delivery cities" },
    guardrails: BASE_GUARDRAILS,
  },
  events: {
    currency: null,
    timezone: null,
    win: { kind: "ticket", singular: "ticket", plural: "tickets" },
    goals: {
      enabled: ["traffic", "sales", "awareness"],
      default: "traffic",
      labels: { sales: { label: "Ticket sales", line: "Find people likely to buy a ticket. Needs the Meta pixel." } },
    },
    winSource: "orders_webhook",
    examples: { brief: "Tickets for Saturday's show are almost gone", places: "The event's city" },
    guardrails: BASE_GUARDRAILS,
  },
  education: {
    currency: null,
    timezone: null,
    win: { kind: "signup", singular: "signup", plural: "signups" },
    goals: {
      enabled: ["traffic", "sales", "awareness"],
      default: "traffic",
      labels: { sales: { label: "Signups", line: "Find people likely to sign up. Needs the Meta pixel." } },
    },
    winSource: "pixel",
    examples: { brief: "Study smarter for your exams with a free trial", places: "Your country" },
    guardrails: { ...BASE_GUARDRAILS, noWinSpendMultiple: 4 },
  },
  leads: {
    currency: null,
    timezone: null,
    win: { kind: "lead", singular: "lead", plural: "leads" },
    goals: {
      enabled: ["traffic", "sales", "awareness"],
      default: "traffic",
      labels: { sales: { label: "Leads", line: "Find people likely to leave their details. Needs the Meta pixel." } },
    },
    winSource: "pixel",
    examples: { brief: "Book a free demo for your team", places: "Your service area" },
    guardrails: BASE_GUARDRAILS,
  },
  custom: {
    currency: null,
    timezone: null,
    win: { kind: "purchase", singular: "result", plural: "results" },
    goals: { enabled: ["traffic", "sales", "awareness"], default: "traffic", labels: {} },
    winSource: "none",
    examples: { brief: "", places: "" },
    guardrails: BASE_GUARDRAILS,
  },
};

export function playbookFromPreset(preset: PresetId, country: string): Playbook {
  return { preset, country: country.toUpperCase(), ...structuredClone(PRESET_DEFAULTS[preset]) };
}

/** Fallback country when a tenant has not set one. Kept in one place. */
export const DEFAULT_COUNTRY = "NG";

/**
 * Read the stored playbook field by field so one bad value never hides the
 * rest. Missing playbook = the "custom" preset in `fallbackCountry`, and
 * `configured: false` so the page can ask the owner to pick a preset.
 */
export function parsePlaybook(raw: unknown, fallbackCountry: string = DEFAULT_COUNTRY): { playbook: Playbook; configured: boolean } {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const presetParsed = z.enum(PRESETS).safeParse(src?.preset);
  const countryParsed = playbookSchema.shape.country.safeParse(typeof src?.country === "string" ? src.country.toUpperCase() : src?.country);
  const base = playbookFromPreset(presetParsed.success ? presetParsed.data : "custom", countryParsed.success ? countryParsed.data : fallbackCountry);
  if (!src) return { playbook: base, configured: false };
  const out: Playbook = { ...base };
  for (const key of Object.keys(playbookSchema.shape) as Array<keyof Playbook>) {
    if (key === "preset" || key === "country" || !(key in src)) continue;
    const parsed = playbookSchema.shape[key].safeParse(src[key]);
    if (parsed.success) (out as Record<string, unknown>)[key] = parsed.data;
  }
  if (!out.goals.enabled.includes(out.goals.default)) out.goals = { ...out.goals, default: out.goals.enabled[0] };
  return { playbook: out, configured: presetParsed.success };
}

/** The goals New ad shows, with this tenant's wording. */
export function goalCards(
  playbook: Playbook,
  builtIn: Record<LaunchGoal, { label: string; line: string }>
): Array<{ goal: LaunchGoal; label: string; line: string }> {
  return playbook.goals.enabled.map((goal) => ({ goal, ...builtIn[goal], ...(playbook.goals.labels[goal] ?? {}) }));
}

/** True only when the owner turned on automatic pausing in the playbook. */
export function autoPauseEnabled(playbook: Playbook): boolean {
  return playbook.guardrails.autoPause === true;
}

/** "Cost per order", "Cost per ticket"... */
export function costPerWinLabel(playbook: Playbook): string {
  return `Cost per ${playbook.win.singular}`;
}

/**
 * Currency and timezone actually used: the playbook's when set, else the ad
 * account's (Meta returns both), else the fallbacks.
 */
export function resolveMarket(
  playbook: Playbook,
  account: { currency?: string | null; timezone?: string | null } | null
): { country: string; currency: string; timezone: string } {
  return {
    country: playbook.country,
    currency: playbook.currency ?? account?.currency ?? "USD",
    timezone: playbook.timezone ?? account?.timezone ?? "UTC",
  };
}
