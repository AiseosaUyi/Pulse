// Two small AI helpers for the Ads page, both on gpt-4.1-mini:
//   - summarizeAds: a headline + 2-sentence read of the period, plus three
//     creative angles. It only restates findings the rule engine
//     (src/lib/ads/insights.ts) produced and numbers it is given.
//   - writeAdCopy: three ready-to-run ad copy options in the brand's voice.
// Every call logs to ai_call_log (success and failure).

import { generateText, Output } from "ai";
import { z } from "zod";
import { estimateCostUsd, getLightSynthesisModel, LIGHT_SYNTHESIS_MODEL_ID, logAiCall } from "@/lib/ai/gateway";
import { buildPositioningBlock, getBrandContext } from "@/lib/ai/brand-positioning";
import type { Insight } from "@/lib/ads/insights";
import { HEADLINE_MAX, PRIMARY_TEXT_VISIBLE, type LaunchGoal } from "@/lib/ads/launch-plan";

const DASHES = /[–—]/g;
const clean = (s: string) => s.replace(DASHES, ",").replace(/\s+,/g, ",").trim();

async function run<T extends z.ZodTypeAny>(
  tenantSlug: string,
  feature: string,
  schema: T,
  system: string,
  prompt: string
): Promise<z.infer<T>> {
  const started = Date.now();
  try {
    const result = await generateText({
      model: getLightSynthesisModel(),
      output: Output.object({ schema }),
      system,
      prompt,
    });
    const usage = result.usage ?? { inputTokens: 0, outputTokens: 0 };
    await logAiCall({
      tenantSlug,
      purpose: "synthesis",
      feature,
      model: LIGHT_SYNTHESIS_MODEL_ID,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costUsd: estimateCostUsd(LIGHT_SYNTHESIS_MODEL_ID, { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 }),
      durationMs: Date.now() - started,
      success: true,
    });
    return result.output as z.infer<T>;
  } catch (err) {
    await logAiCall({
      tenantSlug,
      purpose: "synthesis",
      feature,
      model: LIGHT_SYNTHESIS_MODEL_ID,
      durationMs: Date.now() - started,
      success: false,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

/** Where the business sells and what one result is, from the tenant's ads playbook. */
export interface AdsMarket {
  countryName: string;
  win: { singular: string; plural: string };
}

function style(market: AdsMarket): string {
  return [
    `Write for a busy founder in ${market.countryName} who runs their own Meta ads.`,
    `One result for this business is one ${market.win.singular}. Call results ${market.win.plural}, not sales or purchases, unless that is the same word.`,
    "Short sentences. Plain words. No jargon unless explained in the same sentence.",
    "Never use em dashes, en dashes, semicolons or exclamation marks.",
  ].join("\n");
}

// ─── Summary ─────────────────────────────────────────────────────────

export const adsSummarySchema = z.object({
  headline: z.string().describe("One line, at most 90 characters: the single most important thing about this period."),
  summary: z.string().describe("At most 2 short sentences. What happened and what to do first."),
  ideas: z
    .array(z.string())
    .describe("Exactly 3 fresh ad angles for this business, one sentence each, grounded in the brand positioning."),
});
export type AdsSummary = z.infer<typeof adsSummarySchema>;

export async function summarizeAds(input: {
  tenantSlug: string;
  tenantName: string;
  periodLabel: string;
  facts: string[];
  insights: Insight[];
  market: AdsMarket;
}): Promise<AdsSummary> {
  const { voice, positioning } = await getBrandContext(input.tenantSlug);
  const system = [
    `You are the ads coach for ${input.tenantName}.`,
    style(input.market),
    "Only use the numbers in FACTS. Never invent a number, a result or a cause.",
    "If FINDINGS is empty, say things look steady and suggest testing one new ad.",
    buildPositioningBlock(positioning),
    voice ? `Brand voice: ${JSON.stringify(voice).slice(0, 800)}` : "",
  ].join("\n\n");
  const prompt = [
    `PERIOD: ${input.periodLabel}`,
    `FACTS:\n${input.facts.map((f) => `- ${f}`).join("\n")}`,
    `FINDINGS (most important first):\n${input.insights.slice(0, 6).map((i) => `- [${i.severity}] ${i.title}. ${i.why}`).join("\n") || "(none)"}`,
  ].join("\n\n");
  const out = await run(input.tenantSlug, "ads_coach_summary", adsSummarySchema, system, prompt);
  return {
    headline: clean(out.headline).slice(0, 120),
    summary: clean(out.summary),
    ideas: out.ideas.slice(0, 3).map(clean),
  };
}

// ─── Copywriter ──────────────────────────────────────────────────────

export const adCopySchema = z.object({
  options: z
    .array(
      z.object({
        angle: z.string().describe("2 to 4 words naming the angle, e.g. 'Ready in minutes'."),
        primaryText: z.string().describe(`Main text. The first ${PRIMARY_TEXT_VISIBLE} characters must hook on their own.`),
        headline: z.string().describe(`At most ${HEADLINE_MAX} characters.`),
        description: z.string().nullable(),
      })
    )
    .describe("Exactly 3 options with clearly different angles."),
});
export type AdCopyOption = z.infer<typeof adCopySchema>["options"][number];

export async function writeAdCopy(input: {
  tenantSlug: string;
  tenantName: string;
  goal: LaunchGoal;
  brief: string;
  cities: string[];
  market: AdsMarket;
}): Promise<AdCopyOption[]> {
  const { voice, positioning } = await getBrandContext(input.tenantSlug);
  const goalLine =
    input.goal === "messages"
      ? "The ad opens a WhatsApp chat. End with a reason to message now."
      : input.goal === "sales"
        ? `The ad sends people to the website to become one ${input.market.win.singular}. Make the offer and next step clear.`
        : input.goal === "awareness"
          ? "The ad is for reach. Make the brand memorable in one line."
          : "The ad sends people to the website. Give a reason to tap.";
  const system = [
    `You write Meta (Facebook and Instagram) ads for ${input.tenantName}.`,
    style(input.market),
    "Hook in the first line: a specific moment, a number or a question. Never start with the brand name.",
    "No hashtags. At most one emoji per option. No claims the brand positioning does not support. No prices unless the brief gives them.",
    goalLine,
    input.cities.length ? `Audience is in: ${input.cities.join(", ")}, ${input.market.countryName}.` : `Audience is anywhere in ${input.market.countryName}.`,
    buildPositioningBlock(positioning),
    voice ? `Brand voice: ${JSON.stringify(voice).slice(0, 800)}` : "",
  ].join("\n\n");
  const out = await run(input.tenantSlug, "ads_copywriter", adCopySchema, system, `What this ad is about:\n${input.brief || "Our main product and why people choose us."}`);
  return out.options.slice(0, 3).map((o) => ({
    angle: clean(o.angle),
    primaryText: clean(o.primaryText),
    headline: clean(o.headline).slice(0, HEADLINE_MAX),
    description: o.description ? clean(o.description) : null,
  }));
}
