"use server";

// Actions behind the Ads page: change live ads, save the business profile,
// launch a new ad, and the two AI helpers.
//
// Every action that touches a live ad account:
//   1. needs a signed-in owner or admin of the current tenant,
//   2. loads the ad account by id AND tenant (tenant isolation),
//   3. checks the target object belongs to that account,
//   4. calls the platform, then updates the local row, then writes
//      ad_change_log (also on failure).
// Nothing here throws to the client: failures come back as { success:false }.

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireUser, getCurrentTenant } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConnectionById } from "@/lib/composio/resolve-alias";
import { decryptToken } from "@/lib/integrations/platform-crypto";
import {
  BudgetMismatchError,
  getMetaAccountReadiness,
  getMetaAdPreview,
  getMetaMinDailyBudget,
  getMetaPageAdAccess,
  getMetaPageName,
  listMetaPages,
  setMetaObjectStatus,
  updateMetaCampaignBudget,
  verifyMetaCampaignBudget,
} from "@/lib/composio/ads-executors";
import { pauseTikTokCampaign, resumeTikTokCampaign, setTikTokAdGroupStatus } from "@/lib/integrations/tiktok-ads";
import { canChangeLiveAds, checkBudgetChange } from "@/lib/ads/control-guards";
import { adsProfileSchema, parseAdsProfile, type AdsProfile } from "@/lib/ads/profile";
import { launchInputSchema, type LaunchGoal, type LaunchInput } from "@/lib/ads/launch-plan";
import { runAdLaunch, type LaunchSteps } from "@/lib/ads/launch-runner";
import { createR2PresignedPut, r2PublicUrl } from "@/lib/storage/r2";
import { summarizeAds, writeAdCopy, type AdCopyOption, type AdsSummary } from "@/lib/ai/ads-coach";
import { getAdsDashboard } from "@/lib/services/ads-dashboard";
import { count, money, pct, resultLabelFor } from "@/lib/ads/metrics";
import { pageRoleFix } from "@/lib/ads/launch-errors";
import { countryName } from "@/lib/ads/market";
import { playbookFromPreset, playbookSchema, PRESETS, type Playbook, type PresetId } from "@/lib/ads/playbook";
import { playbookFromSettings } from "@/lib/services/ads-playbook";
import { listAdAccountsForTenant, markAdAccountSynced, markAdAccountSyncError } from "@/lib/services/ad-accounts";
import { syncAccountInsights } from "@/lib/services/ads-insights-sync";
import { resolveInsightsWindow } from "@/lib/ads/insights-window";
import { isProviderBlockedToday, noteProviderError } from "@/lib/providers/provider-blocks";

type Result<T = object> = ({ success: true } & T) | { success: false; error: string };
type Level = "campaign" | "adset" | "ad";

const PATH = "/ads-tracker";

async function gate(): Promise<Result<{ userId: string; tenantSlug: string; tenantName: string }>> {
  const user = await requireUser();
  const tenant = await getCurrentTenant();
  if (!tenant) return { success: false, error: "No workspace selected" };
  const role = canChangeLiveAds(tenant.role);
  if (!role.ok) return { success: false, error: role.error };
  return { success: true, userId: user.id, tenantSlug: tenant.slug, tenantName: tenant.name };
}

interface AccountRow {
  id: string;
  platform: "meta" | "tiktok";
  external_account_id: string;
  connected_account_id: string | null;
  tiktok_connection_id: string | null;
  meta_pixel_id: string | null;
  currency: string | null;
}

async function loadAccount(tenantSlug: string, adAccountId: string): Promise<AccountRow | null> {
  const { data } = await createAdminClient()
    .from("ad_accounts")
    .select("id, platform, external_account_id, connected_account_id, tiktok_connection_id, meta_pixel_id, currency")
    .eq("id", adAccountId)
    .eq("tenant_slug", tenantSlug)
    .maybeSingle();
  return (data as AccountRow | null) ?? null;
}

/** The local row for the target, proving it belongs to this account and tenant. */
async function loadTarget(tenantSlug: string, adAccountId: string, level: Level, externalId: string) {
  const admin = createAdminClient();
  if (level === "campaign") {
    const { data } = await admin
      .from("ad_campaigns")
      .select("id, status, budget_mode, budget_amount, name")
      .eq("tenant_slug", tenantSlug)
      .eq("ad_account_id", adAccountId)
      .eq("external_id", externalId)
      .maybeSingle();
    return data ? { table: "ad_campaigns" as const, ...data } : null;
  }
  if (level === "adset") {
    const { data } = await admin
      .from("ad_sets")
      .select("id, status, name, ad_campaigns!inner(ad_account_id)")
      .eq("tenant_slug", tenantSlug)
      .eq("external_id", externalId)
      .eq("ad_campaigns.ad_account_id", adAccountId)
      .maybeSingle();
    return data ? { table: "ad_sets" as const, id: data.id, status: data.status, name: data.name, budget_mode: null, budget_amount: null } : null;
  }
  const { data } = await admin
    .from("ads")
    .select("id, status, name, ad_sets!inner(ad_campaigns!inner(ad_account_id))")
    .eq("tenant_slug", tenantSlug)
    .eq("external_id", externalId)
    .eq("ad_sets.ad_campaigns.ad_account_id", adAccountId)
    .maybeSingle();
  return data ? { table: "ads" as const, id: data.id, status: data.status, name: data.name, budget_mode: null, budget_amount: null } : null;
}

async function logChange(row: {
  tenantSlug: string;
  adAccountId: string;
  level: Level;
  externalId: string;
  changeType: "status" | "budget";
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  userId: string;
  source: "user" | "insight";
  ok: boolean;
  error?: string;
}) {
  // Best effort: a missing log table (migration not run yet) must not undo a change that already happened.
  await createAdminClient()
    .from("ad_change_log")
    .insert({
      tenant_slug: row.tenantSlug,
      ad_account_id: row.adAccountId,
      level: row.level,
      external_id: row.externalId,
      change_type: row.changeType,
      before: row.before,
      after: row.after,
      source: row.source,
      actor_user_id: row.userId,
      ok: row.ok,
      error: row.error ?? null,
    })
    .then(
      () => undefined,
      () => undefined
    );
}

function platformError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/permission|not authorized|access/i.test(msg)) return "Meta refused the change. Reconnect your ad account with an admin login.";
  return msg.replace(/^Composio tool \S+ failed: /, "Meta said: ").slice(0, 240);
}

async function tiktokToken(account: AccountRow): Promise<string> {
  const { data } = await createAdminClient()
    .from("tiktok_ads_connections")
    .select("access_token_enc, status")
    .eq("id", account.tiktok_connection_id ?? "")
    .maybeSingle();
  if (!data || data.status !== "active") throw new Error("TikTok connection is no longer active");
  return decryptToken(data.access_token_enc);
}

// ─── Status ──────────────────────────────────────────────────────────

type Gate = Extract<Awaited<ReturnType<typeof gate>>, { success: true }>;
type Account = NonNullable<Awaited<ReturnType<typeof loadAccount>>>;

/** Change one object's status on the platform, mirror it locally and log it. */
async function applyStatus(
  g: Gate,
  account: Account,
  level: Level,
  externalId: string,
  status: "active" | "paused",
  source: "user" | "insight"
): Promise<Result<{ status: "active" | "paused" }>> {
  const target = await loadTarget(g.tenantSlug, account.id, level, externalId);
  if (!target) return { success: false, error: "That campaign is not on this account. Refresh and try again." };

  const base = {
    tenantSlug: g.tenantSlug,
    adAccountId: account.id,
    level,
    externalId,
    changeType: "status" as const,
    before: { status: target.status },
    after: { status },
    userId: g.userId,
    source,
  };

  try {
    if (account.platform === "meta") {
      const conn = await resolveConnectionById(account.connected_account_id ?? "");
      if (!conn) return { success: false, error: "The Meta connection is no longer active. Reconnect it in Settings." };
      await setMetaObjectStatus(conn, externalId, status === "active" ? "ACTIVE" : "PAUSED");
    } else {
      const token = await tiktokToken(account);
      if (level === "campaign") {
        if (status === "active") await resumeTikTokCampaign(token, account.external_account_id, externalId);
        else await pauseTikTokCampaign(token, account.external_account_id, externalId);
      } else if (level === "adset") {
        await setTikTokAdGroupStatus(token, account.external_account_id, [externalId], status === "active" ? "ENABLE" : "DISABLE");
      } else {
        return { success: false, error: "Pausing single TikTok ads isn't supported yet. Pause the ad group instead." };
      }
    }
  } catch (err) {
    const error = platformError(err);
    await logChange({ ...base, ok: false, error });
    return { success: false, error };
  }

  await createAdminClient()
    .from(target.table)
    .update({ status, effective_status: status === "active" ? "ACTIVE" : "PAUSED", updated_at: new Date().toISOString() })
    .eq("id", target.id);
  await logChange({ ...base, ok: true });
  return { success: true, status };
}

export async function setAdObjectStatus(input: {
  adAccountId: string;
  level: Level;
  externalId: string;
  status: "active" | "paused";
  source?: "user" | "insight";
}): Promise<Result<{ status: "active" | "paused" }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, input.adAccountId);
  if (!account) return { success: false, error: "Ad account not found" };
  const res = await applyStatus(g, account, input.level, input.externalId, input.status, input.source ?? "user");
  if (res.success) revalidatePath(PATH);
  return res;
}

export interface PausedChild {
  level: "adset" | "ad";
  externalId: string;
  name: string;
}

/** The paused ad sets of a campaign and the paused ads inside them: what has
 * to be on too for the campaign to actually run. Deleted and archived ones
 * are left out. TikTok ads are left out (they follow their ad group). */
async function loadPausedChildren(tenantSlug: string, account: Account, campaignExternalId: string): Promise<PausedChild[]> {
  const admin = createAdminClient();
  const { data: campaign } = await admin
    .from("ad_campaigns")
    .select("id")
    .eq("tenant_slug", tenantSlug)
    .eq("ad_account_id", account.id)
    .eq("external_id", campaignExternalId)
    .maybeSingle();
  if (!campaign) return [];
  const { data: sets } = await admin
    .from("ad_sets")
    .select("id, external_id, name, status")
    .eq("tenant_slug", tenantSlug)
    .eq("ad_campaign_id", campaign.id);
  const live = (sets ?? []).filter((s) => s.status !== "deleted" && s.status !== "archived");
  const out: PausedChild[] = live
    .filter((s) => s.status === "paused")
    .map((s) => ({ level: "adset" as const, externalId: String(s.external_id), name: String(s.name ?? "Ad set") }));
  if (account.platform === "meta" && live.length > 0) {
    const { data: ads } = await admin
      .from("ads")
      .select("external_id, name, status")
      .eq("tenant_slug", tenantSlug)
      .in("ad_set_id", live.map((s) => s.id));
    for (const ad of ads ?? []) {
      if (ad.status === "paused") out.push({ level: "ad", externalId: String(ad.external_id), name: String(ad.name ?? "Ad") });
    }
  }
  return out;
}

/** What else is off under a campaign, so the UI can offer to turn it on too. */
export async function getPausedChildren(input: { adAccountId: string; externalId: string }): Promise<Result<{ children: PausedChild[] }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, input.adAccountId);
  if (!account) return { success: false, error: "Ad account not found" };
  return { success: true, children: await loadPausedChildren(g.tenantSlug, account, input.externalId) };
}

/**
 * Turn on a campaign together with its paused ad sets and ads, so it
 * actually delivers. Children go first and the campaign last, so nothing
 * spends until everything that was asked for is on. Stops at the first
 * refusal and reports what did get turned on.
 */
export async function turnOnCampaignWithChildren(input: {
  adAccountId: string;
  externalId: string;
  source?: "user" | "insight";
}): Promise<Result<{ turnedOn: number }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, input.adAccountId);
  if (!account) return { success: false, error: "Ad account not found" };
  const source = input.source ?? "user";
  const children = await loadPausedChildren(g.tenantSlug, account, input.externalId);
  // Ad sets before ads: an ad under a paused ad set cannot deliver anyway.
  const ordered = [...children.filter((c) => c.level === "adset"), ...children.filter((c) => c.level === "ad")];
  let turnedOn = 0;
  for (const c of ordered) {
    const r = await applyStatus(g, account, c.level, c.externalId, "active", source);
    if (!r.success) {
      revalidatePath(PATH);
      return { success: false, error: `${c.name}: ${r.error} The campaign was left off.` };
    }
    turnedOn += 1;
  }
  const r = await applyStatus(g, account, "campaign", input.externalId, "active", source);
  revalidatePath(PATH);
  if (!r.success) return { success: false, error: r.error };
  return { success: true, turnedOn: turnedOn + 1 };
}

// ─── Budget ──────────────────────────────────────────────────────────

export async function changeCampaignBudget(input: {
  adAccountId: string;
  externalId: string;
  newAmount: number;
  source?: "user" | "insight";
}): Promise<Result<{ before: number; after: number }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, input.adAccountId);
  if (!account) return { success: false, error: "Ad account not found" };
  const target = await loadTarget(g.tenantSlug, account.id, "campaign", input.externalId);
  if (!target) return { success: false, error: "That campaign is not on this account. Refresh and try again." };

  const current = target.budget_amount == null ? null : Number(target.budget_amount);
  if (account.platform !== "meta") return { success: false, error: "Change TikTok budgets in TikTok Ads Manager for now." };
  // Meta's own minimum for this account. Unknown never blocks: Meta's refusal is mapped instead.
  let minDaily: number | null = null;
  if (target.budget_mode === "daily") {
    const minConn = await resolveConnectionById(account.connected_account_id ?? "").catch(() => null);
    if (minConn) minDaily = await getMetaMinDailyBudget(minConn, account.external_account_id);
  }
  const check = checkBudgetChange({ budgetMode: target.budget_mode, current, next: input.newAmount, currency: account.currency ?? undefined, minDaily });
  if (!check.ok) return { success: false, error: check.error };

  const newAmount = Math.round(input.newAmount);
  const base = {
    tenantSlug: g.tenantSlug,
    adAccountId: account.id,
    level: "campaign" as const,
    externalId: input.externalId,
    changeType: "budget" as const,
    before: { budget: current, mode: target.budget_mode },
    after: { budget: newAmount, mode: target.budget_mode },
    userId: g.userId,
    source: input.source ?? "user",
  };

  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) return { success: false, error: "The Meta connection is no longer active. Reconnect it in Settings." };
    const mode = target.budget_mode === "daily" ? "daily" : "lifetime";
    await updateMetaCampaignBudget(conn, input.externalId, mode, newAmount);
    try {
      await verifyMetaCampaignBudget(conn, input.externalId, newAmount);
    } catch (check) {
      if (!(check instanceof BudgetMismatchError) || current == null) throw check;
      // Meta stored the wrong amount: put the old budget back, and if that
      // does not stick either, pause so nothing overspends.
      let restored = false;
      try {
        await updateMetaCampaignBudget(conn, input.externalId, mode, current);
        await verifyMetaCampaignBudget(conn, input.externalId, current);
        restored = true;
      } catch {
        await setMetaObjectStatus(conn, input.externalId, "PAUSED").catch(() => undefined);
      }
      throw new Error(
        restored
          ? `Meta saved a different amount than asked, so Pulse put the budget back to ${current}. Change it in Ads Manager for now.`
          : "Meta saved a different budget than asked and it could not be put back, so Pulse paused the campaign. Check it in Ads Manager."
      );
    }
  } catch (err) {
    const error = platformError(err);
    await logChange({ ...base, ok: false, error });
    return { success: false, error };
  }

  await createAdminClient()
    .from("ad_campaigns")
    .update({ budget_amount: newAmount, updated_at: new Date().toISOString() })
    .eq("id", target.id);
  await logChange({ ...base, ok: true });
  revalidatePath(PATH);
  return { success: true, before: current ?? 0, after: newAmount };
}

// ─── Business profile ────────────────────────────────────────────────

export async function saveAdsProfile(input: Partial<AdsProfile>): Promise<Result> {
  const g = await gate();
  if (!g.success) return g;
  const admin = createAdminClient();
  const { data: tenant } = await admin.from("tenants").select("settings").eq("slug", g.tenantSlug).single();
  const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
  const merged = { ...parseAdsProfile(settings.ads), ...input };
  const parsed = adsProfileSchema.safeParse(merged);
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check the values and try again" };
  // Merge so other keys under settings.ads (e.g. the coach cache) survive.
  const nextAds = { ...((settings.ads as Record<string, unknown>) ?? {}), ...parsed.data };
  const { error } = await admin
    .from("tenants")
    .update({ settings: { ...settings, ads: nextAds } })
    .eq("slug", g.tenantSlug);
  if (error) return { success: false, error: error.message };
  revalidatePath(PATH);
  return { success: true };
}

// ─── Playbook ────────────────────────────────────────────────────────

/**
 * Save what this tenant's ads are for (settings.ads.playbook). Pass `preset`
 * alone to start from a preset in the tenant's country; any other fields are
 * merged over what is stored, then the whole playbook is validated.
 */
export async function savePlaybookAction(input: Partial<Playbook> & { preset?: PresetId; fromPreset?: boolean }): Promise<Result<{ playbook: Playbook }>> {
  const g = await gate();
  if (!g.success) return g;
  const admin = createAdminClient();
  const { data: tenant } = await admin.from("tenants").select("settings").eq("slug", g.tenantSlug).single();
  const settings = (tenant?.settings ?? {}) as Record<string, unknown>;
  const ads = (settings.ads as Record<string, unknown>) ?? {};
  const current = playbookFromSettings(settings).playbook;
  const { fromPreset, ...patch } = input;
  let base: Playbook = current;
  if (fromPreset) {
    if (!input.preset || !(PRESETS as readonly string[]).includes(input.preset)) return { success: false, error: "Pick one of the options" };
    base = playbookFromPreset(input.preset, input.country ?? current.country);
  }
  const merged = {
    ...base,
    ...(fromPreset ? {} : patch),
    win: { ...base.win, ...(fromPreset ? {} : (patch.win ?? {})) },
    goals: { ...base.goals, ...(fromPreset ? {} : (patch.goals ?? {})) },
    examples: { ...base.examples, ...(fromPreset ? {} : (patch.examples ?? {})) },
    guardrails: { ...base.guardrails, ...(fromPreset ? {} : (patch.guardrails ?? {})) },
  };
  if (typeof merged.country === "string") merged.country = merged.country.trim().toUpperCase();
  if (!merged.goals.enabled.includes(merged.goals.default)) merged.goals = { ...merged.goals, default: merged.goals.enabled[0] };
  const parsed = playbookSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { success: false, error: issue ? `${issue.path.join(" ")}: ${issue.message}` : "Check the values and try again" };
  }
  // Merge so other keys under settings.ads (profile, coach cache) survive.
  const prevPlaybook = (ads.playbook as Record<string, unknown> | undefined) ?? {};
  const nextAds = { ...ads, playbook: { ...prevPlaybook, ...parsed.data } };
  const { error } = await admin
    .from("tenants")
    .update({ settings: { ...settings, ads: nextAds } })
    .eq("slug", g.tenantSlug);
  if (error) return { success: false, error: error.message };
  revalidatePath(PATH);
  return { success: true, playbook: parsed.data };
}

export async function listAdPagesAction(adAccountId: string): Promise<Result<{ pages: Array<{ id: string; name: string }> }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, adAccountId);
  if (!account || account.platform !== "meta") return { success: false, error: "Pick a Meta ad account first" };
  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) return { success: false, error: "The Meta connection is no longer active" };
    let pages: Array<{ id: string; name: string }> = [];
    try {
      pages = await listMetaPages(conn, account.external_account_id);
    } catch {
      pages = [];
    }
    // Meta often lists no promotable Pages for a login that can still run ads
    // from one. The Pages your past ads ran from are the next best answer.
    if (pages.length === 0) {
      const { data } = await createAdminClient()
        .from("ad_creatives")
        .select("raw")
        .eq("tenant_slug", g.tenantSlug)
        .limit(200);
      const counts = new Map<string, number>();
      for (const row of (data ?? []) as Array<{ raw: Record<string, unknown> | null }>) {
        const id = pastPageId(row.raw);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const ids = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 5);
      pages = await Promise.all(ids.map(async (id) => ({ id, name: `${(await getMetaPageName(conn, id)) ?? `Page ${id}`} · used in ${counts.get(id)} past ads` })));
    }
    return { success: true, pages };
  } catch (err) {
    return { success: false, error: platformError(err) };
  }
}

function pastPageId(raw: Record<string, unknown> | null): string | null {
  if (!raw) return null;
  const direct = raw.page_id ?? raw.actor_id;
  if (typeof direct === "string" || typeof direct === "number") return String(direct);
  const spec = raw.object_story_spec as { page_id?: string | number } | undefined;
  if (spec?.page_id != null) return String(spec.page_id);
  // "<pageId>_<postId>" for ads made from an existing post.
  const story = raw.effective_object_story_id;
  if (typeof story === "string" && story.includes("_")) return story.split("_")[0];
  return null;
}

export interface LaunchReadiness {
  ready: boolean;
  /** Plain-language reasons a launch would fail, each with how to fix it. */
  blockers: Array<{ title: string; fix: string; href?: string }>;
  /** Meta's minimum daily budget for the account, main units. Null = unknown, never blocks. */
  minDailyBudget?: number | null;
  currency?: string | null;
}

/**
 * Asks Meta, before the founder fills in four steps, whether this login can
 * create ads on the account at all. Unknown answers never block.
 */
export async function getLaunchReadinessAction(adAccountId: string): Promise<Result<{ readiness: LaunchReadiness }>> {
  const g = await gate();
  if (!g.success) return g;
  const account = await loadAccount(g.tenantSlug, adAccountId);
  if (!account || account.platform !== "meta") return { success: false, error: "Pick a Meta ad account first" };
  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) {
      return { success: true, readiness: { ready: false, blockers: [{ title: "The Meta connection is no longer active", fix: "Reconnect Meta Ads in Settings, Integrations.", href: "/settings/integrations" }] } };
    }
    const { data: t } = await createAdminClient().from("tenants").select("settings").eq("slug", g.tenantSlug).maybeSingle();
    const pageId = parseAdsProfile(((t?.settings ?? {}) as Record<string, unknown>).ads).defaultPageId;
    const [r, page] = await Promise.all([
      getMetaAccountReadiness(conn, account.external_account_id),
      pageId ? getMetaPageAdAccess(conn, pageId) : Promise.resolve({ access: "unknown" as const, name: null }),
    ]);
    const act = account.external_account_id.replace(/^act_/, "");
    const blockers: LaunchReadiness["blockers"] = [];
    if (r.permissionDenied || (r.tasks.length > 0 && !r.canCreate)) {
      blockers.push({
        title: "Your Meta login can only view this ad account",
        fix: "In Meta Business settings, open Ad accounts, pick this account, then People. Give yourself Full control (or Manage campaigns). If you can't change it, ask whoever has full control there.",
        href: `https://business.facebook.com/latest/settings/ad_accounts?selected_asset_id=${act}&selected_asset_type=ad-account`,
      });
    }
    if (r.accountStatus != null && r.accountStatus !== 1) {
      blockers.push({
        title: "Meta has this ad account on hold",
        fix: "Open Account quality in Meta to see why and request a review. Unpaid bills are the most common reason.",
        href: "https://www.facebook.com/business-support-home",
      });
    }
    if (r.prepaidEmpty) {
      blockers.push({
        title: "This ad account's prepaid balance is 0",
        fix: "It runs on a prepaid balance. Add funds in Meta Billing and payments (even a little covers a test), or add a card. Meta refuses new campaigns until there is money to spend.",
        href: `https://business.facebook.com/billing_hub/payment_settings?asset_id=${act}`,
      });
    }
    if (r.hasPaymentMethod === false) {
      blockers.push({
        title: "No payment method on this ad account",
        fix: "Add a card in Meta Billing and payments. Meta refuses new campaigns on an account it can't charge.",
        href: `https://business.facebook.com/billing_hub/payment_settings?asset_id=${act}`,
      });
    }
    if (pageId && page.access === "no") {
      blockers.push({
        title: "Your Meta login can't run ads for this Facebook Page",
        fix: pageRoleFix(page.name ? `${page.name} (${pageId})` : pageId),
        href: `https://business.facebook.com/latest/settings/pages?selected_asset_id=${pageId}&selected_asset_type=page`,
      });
    }
    return {
      success: true,
      readiness: { ready: blockers.length === 0, blockers, minDailyBudget: r.minDailyBudget, currency: r.currency ?? account.currency },
    };
  } catch {
    // A failed check should never stop a launch that might work.
    return { success: true, readiness: { ready: true, blockers: [] } };
  }
}

// ─── Launch ──────────────────────────────────────────────────────────

const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export async function createAdImageUpload(input: { contentType: string; size: number }): Promise<Result<{ key: string; url: string }>> {
  const g = await gate();
  if (!g.success) return g;
  const ext = IMAGE_TYPES[input.contentType];
  if (!ext) return { success: false, error: "Use a JPG, PNG or WebP image" };
  if (input.size > 30 * 1024 * 1024) return { success: false, error: "Images must be under 30 MB" };
  const key = `ads/${g.tenantSlug}/${new Date().toISOString().slice(0, 7).replace("-", "")}/${randomUUID()}.${ext}`;
  try {
    return { success: true, key, url: await createR2PresignedPut(key, input.contentType) };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : "Could not start the upload" };
  }
}

export async function launchAdAction(
  raw: Omit<LaunchInput, "imageUrl"> & { imageKey: string; launchId?: string | null }
): Promise<Result<{ launchId: string; steps: LaunchSteps }> | { success: false; error: string; launchId?: string }> {
  const g = await gate();
  if (!g.success) return g;
  if (!raw.imageKey.startsWith(`ads/${g.tenantSlug}/`)) return { success: false, error: "Upload the image again" };
  const parsed = launchInputSchema.safeParse({ ...raw, imageUrl: r2PublicUrl(raw.imageKey) });
  if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check the form" };
  const account = await loadAccount(g.tenantSlug, parsed.data.adAccountId);
  if (!account) return { success: false, error: "Ad account not found" };
  if (account.platform !== "meta") return { success: false, error: "Launching is available for Meta accounts only" };
  if (parsed.data.goal === "sales" && !account.meta_pixel_id) return { success: false, error: "Sales ads need the Meta pixel. Pick Site visits or set up tracking first." };

  const admin = createAdminClient();
  let launchId = raw.launchId ?? null;
  if (launchId) {
    // Retry: only a failed launch of this tenant can resume. It resumes with
    // the form as it is now, so a fix made after the error is used. Once the
    // campaign exists, its name and budget stay as Meta has them.
    const { data } = await admin.from("ad_launches").select("id, status, input, steps").eq("id", launchId).eq("tenant_slug", g.tenantSlug).maybeSingle();
    if (!data || data.status === "created") launchId = null;
    else {
      const prev = data.input as LaunchInput;
      const made = !!(data.steps as { campaignId?: string } | null)?.campaignId;
      const input = made ? { ...parsed.data, name: prev.name, dailyBudget: prev.dailyBudget } : parsed.data;
      await admin.from("ad_launches").update({ input, ...(made ? {} : { steps: {} }) }).eq("id", launchId);
    }
  }
  if (!launchId) {
    const { data, error } = await admin
      .from("ad_launches")
      .insert({ tenant_slug: g.tenantSlug, ad_account_id: account.id, created_by: g.userId, input: parsed.data, status: "pending" })
      .select("id")
      .single();
    if (error || !data) return { success: false, error: error?.message.includes("ad_launches") ? "Launching needs database update 124. Ask the owner to run it." : (error?.message ?? "Could not start") };
    launchId = data.id as string;
  }

  const res = await runAdLaunch(launchId, g.tenantSlug);
  revalidatePath(PATH);
  return res.ok ? { success: true, launchId, steps: res.steps } : { success: false, error: res.error, launchId };
}

/** Turn on a launched ad: campaign, ad set and ad all go ACTIVE. */
export async function turnOnLaunchAction(launchId: string): Promise<Result> {
  const g = await gate();
  if (!g.success) return g;
  const admin = createAdminClient();
  const { data: launch } = await admin.from("ad_launches").select("ad_account_id, steps, status").eq("id", launchId).eq("tenant_slug", g.tenantSlug).maybeSingle();
  if (!launch || launch.status !== "created") return { success: false, error: "This ad isn't ready yet" };
  const account = await loadAccount(g.tenantSlug, launch.ad_account_id as string);
  if (!account) return { success: false, error: "Ad account not found" };
  const steps = launch.steps as LaunchSteps;
  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) return { success: false, error: "The Meta connection is no longer active" };
    for (const id of [steps.adId, steps.adSetId, steps.campaignId]) if (id) await setMetaObjectStatus(conn, id, "ACTIVE");
  } catch (err) {
    return { success: false, error: platformError(err) };
  }
  await logChange({
    tenantSlug: g.tenantSlug,
    adAccountId: account.id,
    level: "campaign",
    externalId: steps.campaignId ?? "",
    changeType: "status",
    before: { status: "paused" },
    after: { status: "active", launchId },
    userId: g.userId,
    source: "user",
    ok: true,
  });
  revalidatePath(PATH);
  return { success: true };
}

export async function previewLaunchAction(launchId: string): Promise<Result<{ html: string | null }>> {
  const g = await gate();
  if (!g.success) return g;
  const admin = createAdminClient();
  const { data: launch } = await admin.from("ad_launches").select("ad_account_id, steps").eq("id", launchId).eq("tenant_slug", g.tenantSlug).maybeSingle();
  const adId = (launch?.steps as LaunchSteps | undefined)?.adId;
  if (!launch || !adId) return { success: false, error: "No ad to preview yet" };
  const account = await loadAccount(g.tenantSlug, launch.ad_account_id as string);
  const conn = account ? await resolveConnectionById(account.connected_account_id ?? "") : null;
  if (!conn) return { success: false, error: "The Meta connection is no longer active" };
  try {
    return { success: true, html: await getMetaAdPreview(conn, adId) };
  } catch (err) {
    return { success: false, error: platformError(err) };
  }
}

// ─── AI helpers ──────────────────────────────────────────────────────

export async function writeAdCopyAction(input: { goal: LaunchGoal; brief: string; cities: string[] }): Promise<Result<{ options: AdCopyOption[] }>> {
  const g = await gate();
  if (!g.success) return g;
  try {
    const { data: t } = await createAdminClient().from("tenants").select("settings").eq("slug", g.tenantSlug).maybeSingle();
    const { playbook } = playbookFromSettings((t?.settings ?? {}) as Record<string, unknown>);
    const options = await writeAdCopy({
      tenantSlug: g.tenantSlug,
      tenantName: g.tenantName,
      goal: input.goal,
      brief: input.brief.slice(0, 1000),
      cities: input.cities.slice(0, 10),
      market: { countryName: countryName(playbook.country), win: playbook.win },
    });
    return { success: true, options };
  } catch {
    return { success: false, error: "Couldn't write copy right now. Try again in a minute." };
  }
}

/** The coach's read of the period. Cached per tenant, period and day in settings.ads.coachCache. */
export async function getAdsSummaryAction(input: { period: string; accountId: string | null; refresh?: boolean }): Promise<Result<{ summary: AdsSummary }>> {
  const user = await requireUser();
  void user;
  const tenant = await getCurrentTenant();
  if (!tenant) return { success: false, error: "No workspace selected" };
  if (tenant.role === "support") return { success: false, error: "Not available for this role" };

  const admin = createAdminClient();
  const { data: t } = await admin.from("tenants").select("settings").eq("slug", tenant.slug).single();
  const settings = (t?.settings ?? {}) as Record<string, unknown>;
  const ads = (settings.ads ?? {}) as Record<string, unknown>;
  const cache = (ads.coachCache ?? {}) as { key?: string; summary?: AdsSummary };

  try {
    // Key the cache on the exact dates (in the ad account's timezone) and the
    // numbers the summary quotes, so it is rewritten as soon as a new day
    // starts or a sync brings new spend or results, and never quotes stale figures.
    const d = await getAdsDashboard(tenant.slug, { period: input.period, accountId: input.accountId });
    const cacheKey = [d.period.from, d.period.to, input.accountId ?? "all", Math.round(d.kpis.spend), d.kpis.results, d.hasPixel ? 1 : 0].join("|");
    if (!input.refresh && cache.key === cacheKey && cache.summary) return { success: true, summary: cache.summary };
    const label = resultLabelFor(d.mainResultKind, d.playbook);
    const facts = [
      `Spend ${money(d.kpis.spend, d.currency)}${d.deltas.spend != null ? ` (${d.deltas.spend > 0 ? "up" : "down"} ${pct(Math.abs(d.deltas.spend), 0)} on the previous period)` : ""}`,
      `${count(d.kpis.results)} ${label.many}${d.kpis.costPerResult != null ? ` at ${money(d.kpis.costPerResult, d.currency)} each` : ""}`,
      d.kpis.linkCtr != null ? `Link click rate ${pct(d.kpis.linkCtr, 2)}` : "",
      d.kpis.landingRate != null ? `${pct(d.kpis.landingRate, 0)} of link clicks loaded the site` : "",
      d.business.targetCost ? `Target cost per ${d.playbook.win.singular} ${money(d.business.targetCost, d.currency)}` : "No target cost set",
      `${d.campaigns.filter((c) => c.status === "active").length} active campaigns of ${d.campaigns.length}`,
      d.hasPixel ? "Meta pixel connected" : "No Meta pixel connected",
    ].filter(Boolean);
    const summary = await summarizeAds({
      tenantSlug: tenant.slug,
      tenantName: tenant.name,
      periodLabel: d.period.label,
      facts,
      insights: d.insights,
      market: { countryName: countryName(d.playbook.country), win: d.playbook.win },
    });
    await admin
      .from("tenants")
      .update({ settings: { ...settings, ads: { ...ads, coachCache: { key: cacheKey, summary } } } })
      .eq("slug", tenant.slug);
    return { success: true, summary };
  } catch {
    return { success: false, error: "The coach is busy. Your numbers and moves below are still up to date." };
  }
}

// ─── Retry sync ──────────────────────────────────────────────────────

const RETRY_GAP_MS = 15 * 60 * 1000;

/**
 * "Retry" on the Ads status line: pull the last few days of numbers now for
 * this workspace's accounts that failed or went stale. At most once per 15
 * minutes per account, and never while Composio is blocked for the day,
 * because each Meta sync spends calls from the shared monthly allowance.
 */
export async function retryAdSyncAction(): Promise<Result<{ synced: number; failed: number; skipped: number }>> {
  const g = await gate();
  if (!g.success) return g;
  const admin = createAdminClient();
  const accounts = (await listAdAccountsForTenant(g.tenantSlug)).filter((a) => a.status === "active");
  const window = resolveInsightsWindow({}, new Date());
  if (!window.ok) return { success: false, error: window.error };
  const composioBlocked = await isProviderBlockedToday(admin, "composio");
  // updated_at doubles as "last attempt": stamped below before each retry.
  const { data: stamps } = await admin.from("ad_accounts").select("id, updated_at").eq("tenant_slug", g.tenantSlug);
  const lastTry = new Map((stamps ?? []).map((r) => [r.id as string, new Date(r.updated_at as string).getTime()]));

  let synced = 0;
  let failed = 0;
  let skipped = 0;
  let lastError: string | null = null;
  for (const acc of accounts) {
    const last = Math.max(acc.lastInsightsSyncedAt ? new Date(acc.lastInsightsSyncedAt).getTime() : 0, lastTry.get(acc.id) ?? 0);
    if (Date.now() - last < RETRY_GAP_MS || (acc.platform === "meta" && composioBlocked)) {
      skipped++;
      continue;
    }
    await admin.from("ad_accounts").update({ updated_at: new Date().toISOString() }).eq("id", acc.id);
    try {
      await syncAccountInsights(acc, window.chunks);
      await markAdAccountSynced(acc.id, "insights");
      synced++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (acc.platform === "meta") await noteProviderError(admin, "composio", msg);
      await markAdAccountSyncError(acc.id, msg);
      lastError = msg;
      failed++;
    }
  }
  revalidatePath(PATH);
  if (failed > 0 && synced === 0) return { success: false, error: platformError(new Error(lastError ?? "Sync failed")) };
  if (synced === 0 && composioBlocked) return { success: false, error: "Meta syncing is paused for today because the monthly call allowance ran out. It resumes tomorrow." };
  if (synced === 0 && failed === 0) return { success: false, error: "It was tried in the last 15 minutes. Give it a few minutes and try again." };
  return { success: true, synced, failed, skipped };
}
