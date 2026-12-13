// Meta Ads via Composio's `metaads` toolkit. Tool slugs verified against
// Composio's live toolkit reference (docs.composio.dev/toolkits/metaads) —
// not guessed from naming convention. Two structural gaps in Composio's
// tool set, worked around below:
//   - No dedicated "list campaigns" tool exists. Campaigns are derived by
//     pulling ad sets (which carry `campaign_id`) and de-duping, then
//     fetching each campaign's own fields via the generic GET_OBJECT tool.
//   - No dedicated "pause an ad/ad set" tool exists at that granularity —
//     only campaign-level status via UPDATE_CAMPAIGN. Ad-set/ad-level
//     pause (used by the budget rules engine) goes through GET_OBJECT's
//     write path if Composio exposes one at runtime; until verified this
//     throws a clear NotImplementedError rather than silently no-op'ing.

import { createComposioClient } from "@/lib/composio/client";
import { minDailyBudgetMajor } from "@/lib/ads/market";
import { type ResolvedConnection, userIdFor } from "@/lib/composio/resolve-alias";
import type {
  AdInsightsLevel,
  AdObjectStatus,
  NormalizedAd,
  NormalizedAdSet,
  NormalizedCampaign,
  NormalizedCreative,
  NormalizedInsightRow,
} from "@/lib/types/ads-platform";

interface ExecuteResult {
  successful: boolean;
  data: unknown;
  error?: string | null;
}

async function exec(
  slug: string,
  conn: ResolvedConnection,
  args: Record<string, unknown>
): Promise<unknown> {
  const composio = createComposioClient();
  const result = (await composio.tools.execute(slug, {
    userId: userIdFor(conn),
    arguments: args,
  })) as ExecuteResult;
  if (!result.successful) {
    throw new Error(`Composio tool ${slug} failed: ${result.error ?? "unknown error"}`);
  }
  return result.data;
}

// ─── Ad accounts ────────────────────────────────────────────────────

export interface MetaAdAccount {
  id: string; // 'act_123456789'
  name: string | null;
  currency: string | null;
  timezoneName: string | null;
}

export async function listMetaAdAccounts(
  conn: ResolvedConnection
): Promise<MetaAdAccount[]> {
  const data = (await exec("METAADS_GET_AD_ACCOUNTS", conn, {
    fields: "id,name,currency,timezone_name",
  })) as { data?: Array<{ id: string; name?: string; currency?: string; timezone_name?: string }> };
  return (data.data ?? []).map((a) => ({
    id: a.id,
    name: a.name ?? null,
    currency: a.currency ?? null,
    timezoneName: a.timezone_name ?? null,
  }));
}

// ─── Structure sync ─────────────────────────────────────────────────

const STATUS_MAP: Record<string, AdObjectStatus> = {
  ACTIVE: "active",
  PAUSED: "paused",
  DELETED: "deleted",
  ARCHIVED: "archived",
};

function mapStatus(raw: string | undefined): AdObjectStatus {
  return STATUS_MAP[raw ?? ""] ?? "paused";
}

interface RawAdSet {
  id: string;
  name: string;
  campaign_id: string;
  status?: string;
  effective_status?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  optimization_goal?: string;
  billing_event?: string;
  targeting?: Record<string, unknown>;
}

/** Ad sets for an account, with `campaign_id` requested so the caller can
 *  derive the campaign list without a dedicated list-campaigns tool. */
export async function listMetaAdSets(
  conn: ResolvedConnection,
  adAccountId: string
): Promise<{ adSets: NormalizedAdSet[]; campaignIds: string[] }> {
  const data = (await exec("METAADS_READ_ADSETS", conn, {
    ad_account_id: adAccountId,
    fields: [
      "id",
      "name",
      "campaign_id",
      "status",
      "effective_status",
      "daily_budget",
      "lifetime_budget",
      "optimization_goal",
      "billing_event",
      "targeting",
    ],
    limit: 500,
  })) as { data?: RawAdSet[] };

  const rows = data.data ?? [];
  const adSets: NormalizedAdSet[] = rows.map((r) => ({
    externalId: r.id,
    campaignExternalId: r.campaign_id,
    name: r.name,
    status: mapStatus(r.status),
    effectiveStatus: r.effective_status ?? null,
    budgetMode: r.daily_budget ? "daily" : r.lifetime_budget ? "lifetime" : null,
    budgetAmount: r.daily_budget
      ? Number(r.daily_budget) / 100 // Meta returns budgets in minor units (cents)
      : r.lifetime_budget
        ? Number(r.lifetime_budget) / 100
        : null,
    optimizationGoal: r.optimization_goal ?? null,
    billingEvent: r.billing_event ?? null,
    targeting: r.targeting ?? {},
    raw: r as unknown as Record<string, unknown>,
  }));

  const campaignIds = [...new Set(adSets.map((a) => a.campaignExternalId))];
  return { adSets, campaignIds };
}

interface RawCampaignObject {
  id: string;
  name: string;
  objective?: string;
  status?: string;
  effective_status?: string;
  daily_budget?: string;
  lifetime_budget?: string;
  bid_strategy?: string;
  start_time?: string;
  stop_time?: string;
}

/** Fetches full campaign fields by id via the generic object-fetch tool —
 *  the only way to get campaign-level data given Composio's tool gap. */
export async function getMetaCampaign(
  conn: ResolvedConnection,
  campaignId: string
): Promise<NormalizedCampaign> {
  const data = (await exec("METAADS_GET_OBJECT", conn, {
    object_id: campaignId,
    fields:
      "id,name,objective,status,effective_status,daily_budget,lifetime_budget,bid_strategy,start_time,stop_time",
  })) as RawCampaignObject;

  return {
    externalId: data.id,
    name: data.name,
    objective: data.objective ?? null,
    status: mapStatus(data.status),
    effectiveStatus: data.effective_status ?? null,
    budgetMode: data.daily_budget ? "daily" : data.lifetime_budget ? "lifetime" : "adset_managed",
    budgetAmount: data.daily_budget
      ? Number(data.daily_budget) / 100
      : data.lifetime_budget
        ? Number(data.lifetime_budget) / 100
        : null,
    bidStrategy: data.bid_strategy ?? null,
    startTime: data.start_time ?? null,
    endTime: data.stop_time ?? null,
    raw: data as unknown as Record<string, unknown>,
  };
}

export async function listMetaCampaigns(
  conn: ResolvedConnection,
  adAccountId: string
): Promise<{ campaigns: NormalizedCampaign[]; adSets: NormalizedAdSet[] }> {
  const { adSets, campaignIds } = await listMetaAdSets(conn, adAccountId);
  const campaigns = await Promise.all(campaignIds.map((id) => getMetaCampaign(conn, id)));
  return { campaigns, adSets };
}

interface RawAd {
  id: string;
  name: string;
  adset_id: string;
  status?: string;
  effective_status?: string;
  creative?: { id: string };
}

export async function listMetaAds(
  conn: ResolvedConnection,
  adAccountId: string
): Promise<NormalizedAd[]> {
  const data = (await exec("METAADS_LIST_ADS", conn, {
    ad_account_id: adAccountId,
    fields: "id,name,adset_id,status,effective_status,creative{id}",
  })) as { data?: RawAd[] };

  return (data.data ?? []).map((r) => ({
    externalId: r.id,
    adSetExternalId: r.adset_id,
    name: r.name,
    status: mapStatus(r.status),
    effectiveStatus: r.effective_status ?? null,
    creativeExternalId: r.creative?.id ?? null,
    raw: r as unknown as Record<string, unknown>,
  }));
}

interface RawCreative {
  id: string;
  name?: string;
  object_story_spec?: {
    link_data?: { message?: string; name?: string; call_to_action?: { type?: string }; link?: string; image_hash?: string };
    video_data?: { message?: string; title?: string; call_to_action?: { type?: string }; video_id?: string; image_url?: string };
    page_id?: string;
  };
  image_url?: string;
  video_id?: string;
  // Ads made from an existing post (UGC, boosted posts) or with several
  // texts keep their copy here, not in object_story_spec.
  body?: string;
  title?: string;
  thumbnail_url?: string;
  call_to_action_type?: string;
  effective_object_story_id?: string;
  asset_feed_spec?: { bodies?: Array<{ text?: string }>; titles?: Array<{ text?: string }> };
}

export async function listMetaAdCreatives(
  conn: ResolvedConnection,
  adAccountId: string
): Promise<NormalizedCreative[]> {
  const data = (await exec("METAADS_LIST_AD_CREATIVES", conn, {
    ad_account_id: adAccountId,
    fields: "id,name,object_story_spec,image_url,video_id,body,title,thumbnail_url,call_to_action_type,effective_object_story_id,asset_feed_spec",
  })) as { data?: RawCreative[] };

  return (data.data ?? []).map((r) => {
    const link = r.object_story_spec?.link_data;
    const video = r.object_story_spec?.video_data;
    return {
      externalId: r.id,
      name: r.name ?? null,
      headline: link?.name ?? video?.title ?? r.title ?? r.asset_feed_spec?.titles?.[0]?.text ?? null,
      body: link?.message ?? video?.message ?? r.body ?? r.asset_feed_spec?.bodies?.[0]?.text ?? null,
      cta: link?.call_to_action?.type ?? video?.call_to_action?.type ?? r.call_to_action_type ?? null,
      imageUrl: r.image_url ?? video?.image_url ?? r.thumbnail_url ?? null,
      videoUrl: r.video_id ?? video?.video_id ?? null,
      landingUrl: link?.link ?? null,
      raw: r as unknown as Record<string, unknown>,
    };
  });
}

// ─── Insights ───────────────────────────────────────────────────────

const INSIGHT_FIELDS = [
  "campaign_id",
  "adset_id",
  "ad_id",
  "spend",
  "impressions",
  "reach",
  "frequency",
  "clicks",
  "inline_link_clicks",
  "ctr",
  "cpc",
  "cpm",
  "actions",
  "action_values",
  "purchase_roas",
];

interface RawInsightRow {
  date_start: string;
  campaign_id?: string;
  adset_id?: string;
  ad_id?: string;
  spend?: string;
  impressions?: string;
  reach?: string;
  frequency?: string;
  clicks?: string;
  inline_link_clicks?: string;
  ctr?: string;
  cpc?: string;
  cpm?: string;
  actions?: Array<{ action_type: string; value: string }>;
  action_values?: Array<{ action_type: string; value: string }>;
  purchase_roas?: Array<{ action_type: string; value: string }>;
}

const CONVERSION_ACTION_TYPES = new Set([
  "purchase",
  "offsite_conversion.fb_pixel_purchase",
  "onsite_web_purchase",
]);

function sumConversions(actions: RawInsightRow["actions"]): number {
  if (!actions) return 0;
  return actions
    .filter((a) => CONVERSION_ACTION_TYPES.has(a.action_type))
    .reduce((sum, a) => sum + Number(a.value || 0), 0);
}

function sumConversionValue(actionValues: RawInsightRow["action_values"]): number {
  if (!actionValues) return 0;
  return actionValues
    .filter((a) => CONVERSION_ACTION_TYPES.has(a.action_type))
    .reduce((sum, a) => sum + Number(a.value || 0), 0);
}

function pickRoas(purchaseRoas: RawInsightRow["purchase_roas"]): number | null {
  const row = purchaseRoas?.find((r) => CONVERSION_ACTION_TYPES.has(r.action_type)) ?? purchaseRoas?.[0];
  return row ? Number(row.value) : null;
}

/** Pulls daily insight rows for one ad account at the given level, for the
 *  given date range (YYYY-MM-DD, inclusive). `time_increment: 1` is what
 *  makes Meta return one row per day rather than one aggregate row — this
 *  is what the sync cron needs for `ad_insights_daily`. */
export async function getMetaInsights(
  conn: ResolvedConnection,
  adAccountId: string,
  level: AdInsightsLevel,
  since: string,
  until: string,
  currency: string
): Promise<NormalizedInsightRow[]> {
  const data = (await exec("METAADS_GET_INSIGHTS", conn, {
    object_id: adAccountId,
    level,
    fields: INSIGHT_FIELDS,
    time_range: { since, until },
    time_increment: 1,
    limit: 500,
  })) as { data?: RawInsightRow[] };

  const idField = level === "campaign" ? "campaign_id" : level === "adset" ? "adset_id" : "ad_id";

  return (data.data ?? []).map((r) => {
    const externalId = (r as unknown as Record<string, string>)[idField] ?? "";
    const clicks = Number(r.clicks ?? 0);
    const linkClicks = r.inline_link_clicks != null ? Number(r.inline_link_clicks) : null;
    return {
      level,
      externalId,
      date: r.date_start,
      spend: Number(r.spend ?? 0),
      impressions: Number(r.impressions ?? 0),
      reach: r.reach != null ? Number(r.reach) : null,
      frequency: r.frequency != null ? Number(r.frequency) : null,
      clicks,
      linkClicks,
      ctr: r.ctr != null ? Number(r.ctr) : null,
      cpc: r.cpc != null ? Number(r.cpc) : null,
      cpm: r.cpm != null ? Number(r.cpm) : null,
      conversions: sumConversions(r.actions),
      conversionValue: sumConversionValue(r.action_values),
      platformRoas: pickRoas(r.purchase_roas),
      currency,
      raw: r as unknown as Record<string, unknown>,
    };
  });
}

// ─── Write path (budget rules engine) ──────────────────────────────

export class MetaAdsNotSupportedError extends Error {
  constructor(action: string) {
    super(
      `${action} has no dedicated Composio tool for metaads at ad-set/ad granularity. ` +
        `Only campaign-level status changes are supported via METAADS_UPDATE_CAMPAIGN. ` +
        `Verify against composio.tools.get('metaads') before relying on ad-set/ad-level automation.`
    );
    this.name = "MetaAdsNotSupportedError";
  }
}

export async function pauseMetaCampaign(
  conn: ResolvedConnection,
  campaignId: string
): Promise<void> {
  await exec("METAADS_UPDATE_CAMPAIGN", conn, {
    campaign_id: campaignId,
    status: "PAUSED",
  });
}

/**
 * Composio's metaads write tools take budgets in the account currency's
 * main unit (naira, not kobo) and convert to Meta's minor units
 * themselves: a create with daily_budget 100000 reached Meta as
 * 10000000 (Composio log, 13 Dec 2026). Reads come back raw, in minor
 * units. So: write major, read minor / 100, and verify every write.
 */
export async function updateMetaCampaignBudget(
  conn: ResolvedConnection,
  campaignId: string,
  budgetMode: "daily" | "lifetime",
  newBudgetMajor: number
): Promise<void> {
  await exec("METAADS_UPDATE_CAMPAIGN", conn, {
    campaign_id: campaignId,
    ...(budgetMode === "daily" ? { daily_budget: newBudgetMajor } : { lifetime_budget: newBudgetMajor }),
  });
}

/**
 * Reads the campaign back from Meta and checks the budget it stored.
 * Composio's docs say "account currency" while Meta's API (and Composio's
 * own read path above) use minor units, so every budget write is checked:
 * a 100x mistake on a live campaign would spend real money.
 */
export async function verifyMetaCampaignBudget(conn: ResolvedConnection, campaignId: string, expectedMajor: number): Promise<void> {
  const c = await getMetaCampaign(conn, campaignId);
  const got = c.budgetAmount;
  if (got == null || Math.abs(got - expectedMajor) > Math.max(1, expectedMajor * 0.01)) {
    throw new BudgetMismatchError(expectedMajor, got);
  }
}

export class BudgetMismatchError extends Error {
  constructor(
    public expected: number,
    public got: number | null
  ) {
    super(`Meta saved a budget of ${got ?? "nothing"} instead of ${expected}`);
    this.name = "BudgetMismatchError";
  }
}

// ─── Control + launch (Ads page) ────────────────────────────────────
// Composio's metaads toolkit (docs.composio.dev/toolkits/metaads) has
// SET_AD_OBJECT_STATUS for campaign, ad set and ad, and CREATE_* tools for
// the launch path. Ad-set budgets have no update tool, which is why Pulse
// creates new campaigns with a campaign-level budget.

/** Pull an id out of a Composio response, whatever wrapper it comes in. */
function pickId(data: unknown): string {
  const d = data as { id?: unknown; data?: { id?: unknown }; response_data?: { id?: unknown } } | null;
  const id = d?.id ?? d?.data?.id ?? d?.response_data?.id;
  if (typeof id !== "string" && typeof id !== "number") throw new Error("Meta did not return an id");
  return String(id);
}

function actId(accountId: string): string {
  return accountId.startsWith("act_") ? accountId : `act_${accountId}`;
}

export async function setMetaObjectStatus(conn: ResolvedConnection, objectId: string, status: "ACTIVE" | "PAUSED"): Promise<void> {
  await exec("METAADS_SET_AD_OBJECT_STATUS", conn, { object_id: objectId, status });
}

export interface MetaPage {
  id: string;
  name: string;
}

type PageList = { data?: Array<{ id?: string; name?: string }> } | Array<{ id?: string; name?: string }>;
const toPages = (data: PageList): MetaPage[] =>
  (Array.isArray(data) ? data : (data.data ?? [])).filter((p) => p.id).map((p) => ({ id: String(p.id), name: p.name ?? String(p.id) }));

/** Facebook Pages this ad account can promote; falls back to the Pages the login manages. */
export async function listMetaPages(conn: ResolvedConnection, accountId: string): Promise<MetaPage[]> {
  try {
    const pages = toPages((await exec("METAADS_LIST_PROMOTABLE_PAGES", conn, { ad_account_id: actId(accountId) })) as PageList);
    if (pages.length > 0) return pages;
  } catch {
    // fall through to the login's own Pages
  }
  return toPages((await exec("METAADS_GET_PAGE_ACCOUNTS", conn, { fields: "id,name" })) as PageList);
}

export interface MetaGeo {
  key: string;
  name: string;
  type: string; // city | region | country
  countryCode: string | null;
}

/** Look up a place in Meta's targeting catalogue (a city or state name -> its key), kept to the playbook's country. */
export async function searchMetaGeo(conn: ResolvedConnection, q: string, countryCode: string): Promise<MetaGeo[]> {
  const data = (await exec("METAADS_LIST_TARGETING_SEARCH", conn, {
    type: "adgeolocation",
    q,
    location_types: ["region", "city"],
    limit: 25,
  })) as { data?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
  const list = Array.isArray(data) ? data : (data.data ?? []);
  return list
    .filter((g) => g.key != null)
    .map((g) => ({
      key: String(g.key),
      name: String(g.name ?? q),
      type: String(g.type ?? "region"),
      countryCode: g.country_code ? String(g.country_code) : null,
    }))
    .filter((g) => !g.countryCode || g.countryCode === countryCode);
}

export async function createMetaCampaign(
  conn: ResolvedConnection,
  input: { accountId: string; name: string; objective: string; dailyBudgetMinor: number }
): Promise<string> {
  // Composio takes the main currency unit (see updateMetaCampaignBudget).
  const dailyBudgetMajor = Math.round(input.dailyBudgetMinor / 100);
  const data = await exec("METAADS_CREATE_CAMPAIGN", conn, {
    account_id: actId(input.accountId),
    name: input.name,
    objective: input.objective,
    status: "PAUSED",
    special_ad_categories: [],
    daily_budget: dailyBudgetMajor,
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
  });
  return pickId(data);
}

export async function createMetaAdSet(
  conn: ResolvedConnection,
  input: {
    accountId: string;
    campaignId: string;
    name: string;
    optimizationGoal: string;
    promotedObject?: Record<string, unknown>;
    targeting: Record<string, unknown>;
    startTime?: string;
    endTime?: string;
  }
): Promise<string> {
  const data = await exec("METAADS_CREATE_AD_SET", conn, {
    account_id: actId(input.accountId),
    campaign_id: input.campaignId,
    name: input.name,
    status: "PAUSED",
    billing_event: "IMPRESSIONS",
    optimization_goal: input.optimizationGoal,
    ...(input.promotedObject ? { promoted_object: input.promotedObject } : {}),
    targeting: input.targeting,
    ...(input.startTime ? { start_time: input.startTime } : {}),
    ...(input.endTime ? { end_time: input.endTime } : {}),
  });
  return pickId(data);
}

/**
 * Composio's METAADS_CREATE_AD takes the creative inline (no creative_id) in
 * its own shape: type, page_id, message, image_url, website_url,
 * call_to_action. It has no headline field.
 */
export async function createMetaAd(
  conn: ResolvedConnection,
  input: {
    accountId: string;
    adSetId: string;
    name: string;
    pageId: string;
    message: string;
    imageUrl: string;
    link: string;
    callToAction: string;
  }
): Promise<string> {
  const data = await exec("METAADS_CREATE_AD", conn, {
    ad_account_id: actId(input.accountId),
    ad_set_id: input.adSetId,
    name: input.name,
    status: "PAUSED",
    creative: {
      type: "IMAGE",
      page_id: input.pageId,
      message: input.message,
      image_url: input.imageUrl,
      website_url: input.link,
      call_to_action: input.callToAction,
    },
  });
  return pickId(data);
}

export interface MetaAccountReadiness {
  /** What this login may do on the account: MANAGE, ADVERTISE, ANALYZE... */
  tasks: string[];
  canCreate: boolean;
  /** Meta refused to show the account at all: this login can't manage it. */
  permissionDenied: boolean;
  /** 1 = active. Anything else means Meta will refuse to run ads. */
  accountStatus: number | null;
  hasPaymentMethod: boolean | null;
  /** Prepaid account whose balance is zero: Meta refuses new campaigns. */
  prepaidEmpty: boolean;
  disableReason: number | null;
  /** Meta's minimum daily budget for this account, in main units. Null when Meta did not say. */
  minDailyBudget: number | null;
  currency: string | null;
  timezone: string | null;
}

/** One cheap read that tells us whether a launch can work before we try. */
export async function getMetaAccountReadiness(conn: ResolvedConnection, accountId: string): Promise<MetaAccountReadiness> {
  // Two reads: Meta only shows payment fields to people who can manage the
  // account, so asking for them together with the role made the whole read
  // fail with (#10) Permission Denied for view-only logins.
  // min_daily_budget, currency and timezone_name are basic account fields,
  // readable without manage rights.
  let data: {
    user_tasks?: string[];
    account_status?: number | string;
    disable_reason?: number | string;
    min_daily_budget?: number | string;
    currency?: string;
    timezone_name?: string;
  };
  try {
    data = (await exec("METAADS_GET_OBJECT", conn, {
      object_id: actId(accountId),
      fields: "user_tasks,account_status,disable_reason,min_daily_budget,currency,timezone_name",
    })) as typeof data;
  } catch (err) {
    if (isMetaPermissionDenied(err)) {
      return {
        tasks: [],
        canCreate: false,
        permissionDenied: true,
        accountStatus: null,
        hasPaymentMethod: null,
        prepaidEmpty: false,
        disableReason: null,
        minDailyBudget: null,
        currency: null,
        timezone: null,
      };
    }
    throw err;
  }
  const tasks = Array.isArray(data.user_tasks) ? data.user_tasks.map(String) : [];
  let hasPaymentMethod: boolean | null = null;
  let prepaidEmpty = false;
  try {
    const f = (await exec("METAADS_GET_OBJECT", conn, {
      object_id: actId(accountId),
      fields: "funding_source,funding_source_details",
    })) as { funding_source?: string | null; funding_source_details?: FundingDetails | null };
    if ("funding_source" in f || "funding_source_details" in f) {
      hasPaymentMethod = Boolean(f.funding_source ?? f.funding_source_details?.id ?? null);
      prepaidEmpty = isPrepaidEmpty(f.funding_source_details);
    }
  } catch {
    hasPaymentMethod = null;
  }
  return {
    tasks,
    canCreate: tasks.includes("MANAGE") || tasks.includes("ADVERTISE"),
    permissionDenied: false,
    accountStatus: data.account_status != null ? Number(data.account_status) : null,
    hasPaymentMethod,
    prepaidEmpty,
    disableReason: data.disable_reason != null ? Number(data.disable_reason) : null,
    minDailyBudget: minDailyBudgetMajor(data.min_daily_budget, data.currency ?? null),
    currency: data.currency ?? null,
    timezone: data.timezone_name ?? null,
  };
}

/** Just Meta's minimum daily budget for the account, in main units. Null when unknown. */
export async function getMetaMinDailyBudget(conn: ResolvedConnection, accountId: string): Promise<number | null> {
  try {
    const d = (await exec("METAADS_GET_OBJECT", conn, { object_id: actId(accountId), fields: "min_daily_budget,currency" })) as {
      min_daily_budget?: number | string;
      currency?: string;
    };
    return minDailyBudgetMajor(d.min_daily_budget, d.currency ?? null);
  } catch {
    return null;
  }
}

/**
 * Can this login run ads for the Page? "yes" or "no" only when Meta lists the
 * Page among the login's Pages with its tasks; anything else is "unknown",
 * which never blocks (a Page reached through a business may not be listed).
 */
export function pageAdAccess(list: Array<{ id?: unknown; name?: unknown; tasks?: unknown }>, pageId: string): { access: "yes" | "no" | "unknown"; name: string | null } {
  const page = list.find((p) => String(p.id ?? "") === pageId);
  if (!page) return { access: "unknown", name: null };
  const name = typeof page.name === "string" ? page.name : null;
  if (!Array.isArray(page.tasks)) return { access: "unknown", name };
  const tasks = page.tasks.map((t) => String(t).toUpperCase());
  return { access: tasks.includes("ADVERTISE") || tasks.includes("MANAGE") ? "yes" : "no", name };
}

/** Reads the login's Pages with their tasks. Unknown on any error. */
export async function getMetaPageAdAccess(conn: ResolvedConnection, pageId: string): Promise<{ access: "yes" | "no" | "unknown"; name: string | null }> {
  try {
    const data = (await exec("METAADS_GET_PAGE_ACCOUNTS", conn, { fields: "id,name,tasks" })) as
      | { data?: Array<Record<string, unknown>> }
      | Array<Record<string, unknown>>;
    const list = Array.isArray(data) ? data : (data?.data ?? []);
    return pageAdAccess(list, pageId);
  } catch {
    return { access: "unknown", name: null };
  }
}

interface FundingDetails {
  id?: string;
  type?: number;
  display_string?: string;
}

/**
 * Meta funding type 20 is a prepaid (stored) balance; its display string reads
 * like "Available balance (NGN0.00)". Zero balance means Meta won't start ads.
 */
export function isPrepaidEmpty(d: FundingDetails | null | undefined): boolean {
  if (!d || Number(d.type) !== 20 || !d.display_string) return false;
  const m = d.display_string.match(/\(([A-Z]{3})\s*([\d.,]+)\)/);
  if (!m) return false;
  return Number(m[2].replace(/,/g, "")) === 0;
}

/** Meta's "(#10) Permission Denied" / OAuth code 10 or 200, as surfaced through Composio. */
export function isMetaPermissionDenied(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\(#(10|200)\)|permission denied/i.test(msg);
}

/** Name of a Facebook Page by id (for Pages found in past ads). */
export async function getMetaPageName(conn: ResolvedConnection, pageId: string): Promise<string | null> {
  try {
    const data = (await exec("METAADS_GET_OBJECT", conn, { object_id: pageId, fields: "name" })) as { name?: string };
    return data.name ?? null;
  } catch {
    return null;
  }
}

/** An iframe snippet Meta renders for an existing ad. */
export async function getMetaAdPreview(conn: ResolvedConnection, adId: string): Promise<string | null> {
  const data = (await exec("METAADS_GET_AD_PREVIEW", conn, { object_id: adId, ad_format: "MOBILE_FEED_STANDARD" })) as
    | { data?: Array<{ body?: string }> }
    | Array<{ body?: string }>;
  const list = Array.isArray(data) ? data : (data.data ?? []);
  return list[0]?.body ?? null;
}

// ─── Profile (used by confirmComposioConnection) ───────────────────

export async function getMetaAdsBusinessProfile(
  conn: ResolvedConnection
): Promise<{ label: string | null }> {
  const accounts = await listMetaAdAccounts(conn);
  const first = accounts[0];
  return { label: first ? first.name ?? first.id : null };
}
