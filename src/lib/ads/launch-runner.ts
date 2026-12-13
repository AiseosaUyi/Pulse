// Creates a new Meta ad from an `ad_launches` row, one checkpointed step at a
// time (same pattern as src/lib/seo/publish-runner.ts): every platform id is
// saved the moment it exists, so a retry resumes from the first missing step
// instead of creating a second campaign. Everything is created PAUSED.
// Turning it on is a separate, explicit action.

import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConnectionById } from "@/lib/composio/resolve-alias";
import {
  createMetaAd,
  createMetaAdCreative,
  createMetaAdSet,
  createMetaCampaign,
  verifyMetaCampaignBudget,
  searchMetaGeo,
} from "@/lib/composio/ads-executors";
import { buildLaunchPlan, geoTargeting, type LaunchInput } from "@/lib/ads/launch-plan";

export interface LaunchSteps {
  geo?: Array<{ key: string; type: string; name: string }>;
  campaignId?: string;
  adSetId?: string;
  creativeId?: string;
  adId?: string;
}

export type LaunchResult = { ok: true; steps: LaunchSteps } | { ok: false; error: string; steps: LaunchSteps };

function friendly(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/Permissions error|not authorized|\(#200\)|code: 200/i.test(msg))
    return `Meta refused for permissions: the connected Meta login can read this ad account but not create ads on it. Reconnect Meta with ads management permission, as an admin or advertiser on the account. (${msg.replace(/^Composio tool \S+ failed: /, "")})`;
  if (/whatsapp/i.test(msg)) return "Meta refused the WhatsApp setup. Link a WhatsApp number to the Facebook Page first.";
  if (/Meta saved a budget/.test(msg)) return `${msg}. The campaign is paused and nothing was spent. Tell the Pulse team so they can fix the budget format.`;
  if (/pixel/i.test(msg)) return "Meta refused the pixel. Check the pixel id in Setup.";
  return msg.replace(/^Composio tool \S+ failed: /, "Meta said: ").slice(0, 300);
}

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
    .select("id, platform, external_account_id, connected_account_id, meta_pixel_id")
    .eq("id", launch.ad_account_id)
    .eq("tenant_slug", tenantSlug)
    .single();
  if (!account || account.platform !== "meta") {
    await save({ status: "failed", error: "Launching is available for Meta accounts only" });
    return { ok: false, error: "Launching is available for Meta accounts only", steps };
  }

  await save({ status: "running", error: null });

  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) throw new Error("The Meta connection is no longer active. Reconnect it in Settings.");
    const plan = buildLaunchPlan(input, { pixelId: account.meta_pixel_id ?? null });

    // 1. Places. Resolved before anything is created, so a bad city never
    //    leaves a half-built campaign behind.
    if (!steps.geo) {
      const found: NonNullable<LaunchSteps["geo"]> = [];
      for (const city of input.cities) {
        const hits = await searchMetaGeo(conn, city);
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
        destinationType: plan.adSet.destinationType,
        promotedObject: plan.adSet.promotedObject,
        targeting: { ...plan.adSet.targetingBase, geo_locations: geoTargeting(steps.geo) },
        endTime: plan.adSet.endTime,
      });
      await save({});
    }

    if (!steps.creativeId) {
      steps.creativeId = await createMetaAdCreative(conn, {
        accountId: account.external_account_id,
        pageId: input.pageId,
        imageUrl: input.imageUrl,
        ...plan.creative,
      });
      await save({});
    }

    if (!steps.adId) {
      steps.adId = await createMetaAd(conn, {
        accountId: account.external_account_id,
        adSetId: steps.adSetId,
        creativeId: steps.creativeId,
        name: plan.adName,
      });
      await save({});
    }

    await save({ status: "created", error: null });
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
    const error = friendly(err);
    await save({ status: "failed", error });
    return { ok: false, error, steps };
  }
}
