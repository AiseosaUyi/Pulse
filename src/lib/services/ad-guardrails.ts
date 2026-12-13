// Playbook guardrails, the I/O side. Runs inside the evaluate-ad-budget-rules
// cron (every 30 minutes). For each tenant with an active Meta ad account:
//   1. break-even check on every active campaign (alert; pause only when the
//      playbook opted in with guardrails.autoPause),
//   2. launch watch on campaigns Pulse launched (ad_launches status created)
//      during playbook.guardrails.watchHours (alert only).
// Decisions are pure (src/lib/ads/guardrails.ts). Nothing here branches on a
// tenant: thresholds, wording and where wins come from are the playbook's.
//
// Alerts reuse ad_alerts with alert_type 'cpa_anomaly' and
// raw.guardrail = the check that fired. Pauses are logged to ad_change_log
// with source 'rule' and after.guardrail set (the table's source check has no
// 'guardrail' value, and adding one would need a migration).

import { createAdminClient } from "@/lib/supabase/admin";
import { resolveConnectionById } from "@/lib/composio/resolve-alias";
import { setMetaObjectStatus } from "@/lib/composio/ads-executors";
import { createAdAlert } from "@/lib/services/ad-alerts";
import { businessNumbers, parseAdsProfile } from "@/lib/ads/profile";
import { parsePlaybook } from "@/lib/ads/playbook";
import { utmKeyForCampaign, REVENUE_ORDER_STATUSES } from "@/lib/attribution/ads";
import type { InsightRow, RawAction } from "@/lib/ads/metrics";
import {
  GUARDRAIL_WINDOW_DAYS,
  accountMedianCpc,
  breakEvenDecision,
  guardrailMessage,
  judgedOnWins,
  launchWatchDecision,
  metaReportedWins,
  pickWins,
  shouldAutoPause,
} from "@/lib/ads/guardrails";

const DAY_MS = 86_400_000;
const MEDIAN_WINDOW_DAYS = 30;
/** The same break-even alert is not raised again for a campaign within this many hours. */
const REALERT_HOURS = 24;

export interface GuardrailRunSummary {
  tenants: number;
  campaignsChecked: number;
  launchesWatched: number;
  alerts: number;
  paused: number;
  errors: number;
}

interface AccountRow {
  id: string;
  tenant_slug: string;
  connected_account_id: string | null;
  currency: string | null;
}

interface CampaignRow {
  id: string;
  ad_account_id: string;
  external_id: string;
  name: string;
  objective: string | null;
  status: string;
  utm_campaign_override: string | null;
}

interface DbInsight {
  ad_account_id: string;
  external_id: string;
  date: string;
  spend: number | string | null;
  impressions: number | string | null;
  reach: number | string | null;
  frequency: number | string | null;
  clicks: number | string | null;
  link_clicks: number | string | null;
  conversions: number | string | null;
  conversion_value: number | string | null;
  actions: unknown;
}

const n = (v: unknown) => {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
};

function toRow(r: DbInsight): InsightRow {
  const actions: RawAction[] = [];
  if (Array.isArray(r.actions)) {
    for (const a of r.actions) {
      const t = a && typeof a === "object" ? (a as { action_type?: unknown }).action_type : null;
      if (typeof t === "string") actions.push({ actionType: t, value: n((a as { value?: unknown }).value) });
    }
  }
  return {
    date: r.date,
    spend: n(r.spend),
    impressions: n(r.impressions),
    reach: r.reach == null ? null : n(r.reach),
    frequency: r.frequency == null ? null : n(r.frequency),
    clicks: n(r.clicks),
    linkClicks: r.link_clicks == null ? null : n(r.link_clicks),
    conversions: n(r.conversions),
    conversionValue: n(r.conversion_value),
    actions,
  };
}

const dateKey = (d: Date) => d.toISOString().slice(0, 10);

async function recentAlertExists(
  adAccountId: string,
  externalId: string,
  match: Record<string, unknown>,
  sinceIso: string | null
): Promise<boolean> {
  let q = createAdminClient()
    .from("ad_alerts")
    .select("id")
    .eq("ad_account_id", adAccountId)
    .eq("external_id", externalId)
    .eq("alert_type", "cpa_anomaly")
    .contains("raw", match)
    .limit(1);
  if (sinceIso) q = q.gte("created_at", sinceIso);
  const { data } = await q;
  return (data ?? []).length > 0;
}

async function pauseCampaign(account: AccountRow, campaign: CampaignRow, guardrail: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  const admin = createAdminClient();
  let error: string | undefined;
  try {
    const conn = await resolveConnectionById(account.connected_account_id ?? "");
    if (!conn) throw new Error("The Meta connection is no longer active");
    await setMetaObjectStatus(conn, campaign.external_id, "PAUSED");
    await admin
      .from("ad_campaigns")
      .update({ status: "paused", effective_status: "PAUSED", updated_at: new Date().toISOString() })
      .eq("id", campaign.id);
  } catch (err) {
    error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  }
  await admin
    .from("ad_change_log")
    .insert({
      tenant_slug: account.tenant_slug,
      ad_account_id: account.id,
      level: "campaign",
      external_id: campaign.external_id,
      change_type: "status",
      before: { status: campaign.status },
      after: { status: "paused", guardrail, reason },
      source: "rule",
      actor_user_id: null,
      ok: !error,
      error: error ?? null,
    })
    .then(
      () => undefined,
      () => undefined
    );
  return error ? { ok: false, error } : { ok: true };
}

async function runTenant(tenantSlug: string, accounts: AccountRow[], now: Date, summary: GuardrailRunSummary): Promise<void> {
  const admin = createAdminClient();
  const accountIds = accounts.map((a) => a.id);
  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const windowFrom = dateKey(new Date(now.getTime() - (GUARDRAIL_WINDOW_DAYS - 1) * DAY_MS));
  const medianFrom = dateKey(new Date(now.getTime() - MEDIAN_WINDOW_DAYS * DAY_MS));
  const windowFromIso = `${windowFrom}T00:00:00.000Z`;

  const [tenantRes, campaignsRes, insightsRes, ordersRes, aovRes, launchesRes] = await Promise.all([
    admin.from("tenants").select("settings").eq("slug", tenantSlug).maybeSingle(),
    admin
      .from("ad_campaigns")
      .select("id, ad_account_id, external_id, name, objective, status, utm_campaign_override")
      .eq("tenant_slug", tenantSlug)
      .in("ad_account_id", accountIds),
    admin
      .from("ad_insights_daily")
      .select("ad_account_id, external_id, date, spend, impressions, reach, frequency, clicks, link_clicks, conversions, conversion_value, actions:raw->actions")
      .eq("tenant_slug", tenantSlug)
      .eq("level", "campaign")
      .in("ad_account_id", accountIds)
      .gte("date", medianFrom)
      .limit(20000),
    admin
      .from("orders")
      .select("utm_campaign")
      .eq("tenant_slug", tenantSlug)
      .in("status", [...REVENUE_ORDER_STATUSES])
      .not("utm_campaign", "is", null)
      .gte("created_at", windowFromIso)
      .limit(20000),
    admin
      .from("orders")
      .select("amount")
      .eq("tenant_slug", tenantSlug)
      .in("status", [...REVENUE_ORDER_STATUSES])
      .gte("created_at", new Date(now.getTime() - 90 * DAY_MS).toISOString())
      .limit(5000),
    admin
      .from("ad_launches")
      .select("id, ad_account_id, steps, created_at")
      .eq("tenant_slug", tenantSlug)
      .eq("status", "created")
      .in("ad_account_id", accountIds)
      .gte("created_at", new Date(now.getTime() - 336 * 3_600_000).toISOString()),
  ]);

  const settings = (tenantRes.data?.settings ?? {}) as Record<string, unknown>;
  const adsSettings = settings.ads && typeof settings.ads === "object" ? (settings.ads as Record<string, unknown>) : {};
  const profile = parseAdsProfile(adsSettings);
  const { playbook } = parsePlaybook(adsSettings.playbook);
  const paid = (aovRes.data ?? []).map((o) => n(o.amount)).filter((a) => a > 0);
  const ordersAov = paid.length ? Math.round(paid.reduce((s, a) => s + a, 0) / paid.length) : null;
  const { targetCost } = businessNumbers(profile, ordersAov);

  const campaigns = (campaignsRes.data ?? []) as CampaignRow[];
  const rowsByCampaign = new Map<string, InsightRow[]>();
  for (const r of (insightsRes.data ?? []) as unknown as DbInsight[]) {
    const key = `${r.ad_account_id}:${r.external_id}`;
    const list = rowsByCampaign.get(key) ?? [];
    list.push(toRow(r));
    rowsByCampaign.set(key, list);
  }
  const ordersByUtm = new Map<string, number>();
  for (const o of ordersRes.data ?? []) {
    if (!o.utm_campaign) continue;
    const k = String(o.utm_campaign).toLowerCase();
    ordersByUtm.set(k, (ordersByUtm.get(k) ?? 0) + 1);
  }

  // ── 1. Break-even ──
  for (const c of campaigns) {
    if (c.status !== "active" || !judgedOnWins(c.objective)) continue;
    const account = accountById.get(c.ad_account_id);
    if (!account) continue;
    try {
      const rows = (rowsByCampaign.get(`${c.ad_account_id}:${c.external_id}`) ?? []).filter((r) => r.date >= windowFrom);
      const spend = rows.reduce((s, r) => s + r.spend, 0);
      if (spend <= 0) continue;
      summary.campaignsChecked++;
      const wins = pickWins(playbook.winSource, ordersByUtm.get(utmKeyForCampaign(c)) ?? 0, metaReportedWins(rows, playbook.win.kind));
      const decision = breakEvenDecision({ spend, wins, targetCost, guardrails: playbook.guardrails });
      if (decision.kind === "ok" || decision.kind === "skip") continue;

      const since = new Date(now.getTime() - REALERT_HOURS * 3_600_000).toISOString();
      if (await recentAlertExists(account.id, c.external_id, { guardrail: decision.kind }, since)) continue;

      let paused = false;
      let pauseError: string | undefined;
      if (shouldAutoPause(playbook, decision)) {
        const res = await pauseCampaign(account, c, decision.kind, decision.reason);
        paused = res.ok;
        pauseError = res.error;
        if (paused) summary.paused++;
      }
      const currency = account.currency ?? playbook.currency ?? "";
      let message = guardrailMessage(decision, { campaignName: c.name, currency, win: playbook.win, windowDays: GUARDRAIL_WINDOW_DAYS, paused });
      if (pauseError) message += ` Pulse tried to pause it and Meta refused: ${pauseError}`;
      await createAdAlert({
        tenantSlug,
        adAccountId: account.id,
        level: "campaign",
        externalId: c.external_id,
        alertType: "cpa_anomaly",
        severity: "high",
        message,
        raw: {
          guardrail: decision.kind,
          spend: Math.round(decision.spend),
          wins: decision.wins,
          cost_per_win: decision.costPerWin != null ? Math.round(decision.costPerWin) : null,
          limit: Math.round(decision.limit),
          target_cost: targetCost,
          win_source: playbook.winSource,
          window_days: GUARDRAIL_WINDOW_DAYS,
          auto_paused: paused,
        },
      });
      summary.alerts++;
    } catch (err) {
      summary.errors++;
      console.error("[ad-guardrails] break-even failed", tenantSlug, c.external_id, err instanceof Error ? err.message : err);
    }
  }

  // ── 2. Launch watch ──
  for (const launch of launchesRes.data ?? []) {
    const campaignId = (launch.steps as { campaignId?: unknown } | null)?.campaignId;
    if (typeof campaignId !== "string" || !campaignId) continue;
    const account = accountById.get(launch.ad_account_id);
    if (!account) continue;
    try {
      const hoursSinceLaunch = (now.getTime() - new Date(launch.created_at).getTime()) / 3_600_000;
      if (hoursSinceLaunch > playbook.guardrails.watchHours) continue;
      summary.launchesWatched++;
      const launchDay = String(launch.created_at).slice(0, 10);
      const rows = (rowsByCampaign.get(`${account.id}:${campaignId}`) ?? []).filter((r) => r.date >= launchDay);
      const spend = rows.reduce((s, r) => s + r.spend, 0);
      const linkClicks = rows.reduce((s, r) => s + (r.linkClicks ?? 0), 0);

      const others: Array<{ spend: number; linkClicks: number }> = [];
      for (const [key, list] of rowsByCampaign) {
        if (!key.startsWith(`${account.id}:`) || key === `${account.id}:${campaignId}`) continue;
        others.push({ spend: list.reduce((s, r) => s + r.spend, 0), linkClicks: list.reduce((s, r) => s + (r.linkClicks ?? 0), 0) });
      }
      const decision = launchWatchDecision({
        hoursSinceLaunch,
        watchHours: playbook.guardrails.watchHours,
        spend,
        linkClicks,
        accountMedianCpc: accountMedianCpc(others),
        targetCost,
      });
      if (decision.kind === "ok" || decision.kind === "skip") continue;
      if (await recentAlertExists(account.id, campaignId, { guardrail: decision.kind, launch_id: launch.id }, null)) continue;

      const name = campaigns.find((c) => c.ad_account_id === account.id && c.external_id === campaignId)?.name ?? "your new campaign";
      const currency = account.currency ?? playbook.currency ?? "";
      await createAdAlert({
        tenantSlug,
        adAccountId: account.id,
        level: "campaign",
        externalId: campaignId,
        alertType: "cpa_anomaly",
        severity: "medium",
        message: guardrailMessage(decision, { campaignName: name, currency, win: playbook.win, windowDays: GUARDRAIL_WINDOW_DAYS, paused: false }),
        raw: {
          guardrail: decision.kind,
          launch_id: launch.id,
          spend: Math.round(decision.spend),
          link_clicks: decision.linkClicks,
          cpc: decision.cpc != null ? Math.round(decision.cpc) : null,
          limit: Math.round(decision.limit),
          watch_hours: playbook.guardrails.watchHours,
        },
      });
      summary.alerts++;
    } catch (err) {
      summary.errors++;
      console.error("[ad-guardrails] launch watch failed", tenantSlug, launch.id, err instanceof Error ? err.message : err);
    }
  }
}

/** Runs both guardrails for every tenant with an active Meta ad account. Never throws. */
export async function runAdGuardrails(now: Date = new Date()): Promise<GuardrailRunSummary> {
  const summary: GuardrailRunSummary = { tenants: 0, campaignsChecked: 0, launchesWatched: 0, alerts: 0, paused: 0, errors: 0 };
  const { data, error } = await createAdminClient()
    .from("ad_accounts")
    .select("id, tenant_slug, connected_account_id, currency")
    .eq("platform", "meta")
    .eq("status", "active");
  if (error) {
    summary.errors++;
    console.error("[ad-guardrails] could not list ad accounts", error.message);
    return summary;
  }
  const byTenant = new Map<string, AccountRow[]>();
  for (const a of (data ?? []) as AccountRow[]) {
    const list = byTenant.get(a.tenant_slug) ?? [];
    list.push(a);
    byTenant.set(a.tenant_slug, list);
  }
  for (const [tenantSlug, accounts] of byTenant) {
    summary.tenants++;
    try {
      await runTenant(tenantSlug, accounts, now, summary);
    } catch (err) {
      summary.errors++;
      console.error("[ad-guardrails] tenant failed", tenantSlug, err instanceof Error ? err.message : err);
    }
  }
  return summary;
}

