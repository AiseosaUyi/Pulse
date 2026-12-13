// Creates a new Meta ad from an `ad_launches` row, one checkpointed step at a
// time (same pattern as src/lib/seo/publish-runner.ts): every platform id is
// saved the moment it exists, so a retry resumes from the first missing step
// instead of creating a second campaign. Everything is created PAUSED.
// Turning it on is a separate, explicit action.

import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConnectionById, type ResolvedConnection } from "@/lib/composio/resolve-alias";
import {
  createMetaAd,
  createMetaAdSet,
  createMetaCampaign,
  getMetaPageName,
  verifyMetaCampaignBudget,
  searchMetaGeo,
} from "@/lib/composio/ads-executors";
import { buildLaunchPlan, geoTargeting, launchedStructure, type LaunchInput, type LaunchPlan } from "@/lib/ads/launch-plan";
import { friendlyLaunchError, isMissingPageRole } from "@/lib/ads/launch-errors";
import { resolveMarket, WIN_META_EVENT } from "@/lib/ads/playbook";
import { playbookFromSettings } from "@/lib/services/ads-playbook";
import { upsertAdSets, upsertAds, upsertCampaigns } from "@/lib/services/ads-sync";

export interface LaunchSteps {
  geo?: Array<{ key: string; type: string; name: string }>;
  campaignId?: string;
  adSetId?: string;
  creativeId?: string;
  adId?: string;
}

export type LaunchResult = { ok: true; steps: LaunchSteps } | { ok: false; error: string; steps: LaunchSteps };

export async function runAdLaunch(launchId: string, tenantSlug: string): Promise<LaunchResult> {
  const admin = createAdminClient();
  const { data: launch } = await admin.from("ad_launches").select("*").eq("id", launchId).eq("tenant_slug", tenantSlug).single();
  if (!launch) return { ok: false, error: "Launch not found", steps: {} };
  const input = launch.input as LaunchInput;
  const steps: LaunchSteps = { ...(launch.steps as LaunchSteps) };

  const save = async (patch: Partial<{ status: string; error: string | null }>) => {
    await admin
      .from("ad_launches")
      .update({ steps, updated_at: new Date().toISOString(), ...patch })
      .eq("id", launchId);
  };

  const { data: account } = await admin
    .from("ad_accounts")
    .select("id, platform, external_account_id, connected_account_id, meta_pixel_id, currency, timezone")
    .eq("id", launch.ad_account_id)
    .eq("tenant_slug", tenantSlug)
    .single();
  if (!account || account.platform !== "meta") {
    await save({ status: "failed", error: "Launching is available for Meta accounts only" });
    return { ok: false, error: "Launching is available for Meta accounts only", steps };
  }

  await save({ status: "running", error: null });

  // Country, win and timezone come from the tenant's playbook and the ad
  // account, never from code.
  const { data: tenant } = await admin.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle();
  const { playbook } = playbookFromSettings((tenant?.settings ?? {}) as Record<string, unknown>);
  const market = resolveMarket(playbook, { currency: account.currency ?? null, timezone: account.timezone ?? null });

  let conn: ResolvedConnection | null = null;
  try {
    conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) throw new Error("The Meta connection is no longer active. Reconnect it in Settings.");
    const plan = buildLaunchPlan(input, {
      pixelId: account.meta_pixel_id ?? null,
      customEventType: WIN_META_EVENT[playbook.win.kind].customEventType,
      timeZone: market.timezone,
    });

    // 1. Places. Resolved before anything is created, so a bad city never
    //    leaves a half-built campaign behind.
    if (!steps.geo) {
      const found: NonNullable<LaunchSteps["geo"]> = [];
      for (const city of input.cities) {
        const hits = await searchMetaGeo(conn, city, market.country);
        const best = hits.find((h) => h.name.toLowerCase().startsWith(city.toLowerCase())) ?? hits[0];
        if (!best) throw new Error(`Meta couldn't find "${city}". Remove it or try another spelling.`);
        found.push({ key: best.key, type: best.type, name: best.name });
      }
      steps.geo = found;
      await save({});
    }

    if (!steps.campaignId) {
      steps.campaignId = await createMetaCampaign(conn, { accountId: account.external_account_id, ...plan.campaign });
      await save({});
    }
    // The campaign is paused, but check Meta stored the budget we meant
    // before building anything under it (also on a retry).
    if (!steps.adSetId) await verifyMetaCampaignBudget(conn, steps.campaignId, plan.campaign.dailyBudgetMinor / 100);

    if (!steps.adSetId) {
      steps.adSetId = await createMetaAdSet(conn, {
        accountId: account.external_account_id,
        campaignId: steps.campaignId,
        name: plan.adSet.name,
        optimizationGoal: plan.adSet.optimizationGoal,
        promotedObject: plan.adSet.promotedObject,
        targeting: { ...plan.adSet.targetingBase, ...geoTargeting(steps.geo, market.country) },
        endTime: plan.adSet.endTime,
      });
      await save({});
    }

    if (!steps.adId) {
      steps.adId = await createMetaAd(conn, {
        accountId: account.external_account_id,
        adSetId: steps.adSetId,
        name: plan.adName,
        pageId: input.pageId,
        message: plan.creative.message,
        imageUrl: input.imageUrl,
        link: plan.creative.link,
        callToAction: plan.creative.callToAction,
      });
      await save({});
    }

    await save({ status: "created", error: null });
    await recordLaunchedStructure(tenantSlug, account.id, input, plan, steps, { ...plan.adSet.targetingBase, ...geoTargeting(steps.geo ?? [], market.country) });
    await admin.from("ad_change_log").insert({
      tenant_slug: tenantSlug,
      ad_account_id: account.id,
      level: "campaign",
      external_id: steps.campaignId,
      change_type: "launch",
      before: {},
      after: { name: input.name, goal: input.goal, dailyBudget: input.dailyBudget, ...steps },
      source: "user",
      actor_user_id: launch.created_by,
      ok: true,
    });
    return { ok: true, steps };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const pageName = conn && isMissingPageRole(msg) ? await getMetaPageName(conn, input.pageId).catch(() => null) : null;
    const error = friendlyLaunchError(err, { pageName, pageId: input.pageId });
    await save({ status: "failed", error });
    return { ok: false, error, steps };
  }
}

/**
 * Put the new campaign, ad set and ad into Pulse's tables right away so the
 * campaign list shows it before the nightly sync. Best effort: the launch
 * already worked on Meta, so a failure here is only logged.
 */
async function recordLaunchedStructure(
  tenantSlug: string,
  adAccountId: string,
  input: LaunchInput,
  plan: LaunchPlan,
  steps: LaunchSteps,
  targeting: Record<string, unknown>
): Promise<void> {
  if (!steps.campaignId) return;
  try {
    const rows = launchedStructure(input, plan, { campaignId: steps.campaignId, adSetId: steps.adSetId, adId: steps.adId }, targeting);
    const campaignIds = await upsertCampaigns(tenantSlug, adAccountId, [rows.campaign]);
    const adSetIds = rows.adSet ? await upsertAdSets(tenantSlug, campaignIds, [rows.adSet]) : new Map<string, string>();
    if (rows.ad) await upsertAds(tenantSlug, adSetIds, new Map(), [rows.ad]);
  } catch (err) {
    console.error("[ads] could not record launched campaign locally", err instanceof Error ? err.message : err);
  }
}
