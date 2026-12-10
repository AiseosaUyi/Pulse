// Every 6 hours (was hourly; hourly used about 6,500 of Composio's 10,000
// free calls a month): pulls daily performance rows for every active ad account
// across all three levels (campaign/adset/ad) and upserts into
// ad_insights_daily. Runs a rolling 3-day window every time (not just
// "today") because Meta/TikTok both revise attribution for 24-72h after a
// click — re-pulling recent days catches those revisions instead of
// freezing a post's numbers the moment it's first synced.
// One-off backfill: ?since=YYYY-MM-DD[&until=YYYY-MM-DD][&account=<ad_accounts.id>]
// pulls that range instead, in chunks of at most 30 days.

import { createAdminClient } from "@/lib/supabase/admin";
import { listActiveAdAccounts, markAdAccountSynced, markAdAccountSyncError } from "@/lib/services/ad-accounts";
import { upsertInsightRows } from "@/lib/services/ads-sync";
import { resolveConnectionById } from "@/lib/composio/resolve-alias";
import { getMetaInsights } from "@/lib/composio/ads-executors";
import { decryptToken } from "@/lib/integrations/platform-crypto";
import { getTikTokInsights } from "@/lib/integrations/tiktok-ads";
import type { AdInsightsLevel } from "@/lib/types/ads-platform";
import { resolveInsightsWindow } from "@/lib/ads/insights-window";
import { isProviderBlockedToday, noteProviderError } from "@/lib/providers/provider-blocks";

export const maxDuration = 300;

const LEVELS: AdInsightsLevel[] = ["campaign", "adset", "ad"];
async function syncMetaInsights(
  tenantSlug: string,
  adAccountId: string,
  externalAccountId: string,
  connectedAccountId: string | null,
  since: string,
  until: string,
  currency: string
): Promise<void> {
  if (!connectedAccountId) throw new Error("Meta ad account has no connected_account_id");
  const conn = await resolveConnectionById(connectedAccountId);
  if (!conn) throw new Error("Meta connection is no longer active");

  for (const level of LEVELS) {
    const rows = await getMetaInsights(conn, externalAccountId, level, since, until, currency);
    await upsertInsightRows(tenantSlug, adAccountId, rows);
  }
}

async function syncTikTokInsights(
  tenantSlug: string,
  adAccountId: string,
  externalAccountId: string,
  tiktokConnectionId: string | null,
  since: string,
  until: string,
  currency: string
): Promise<void> {
  if (!tiktokConnectionId) throw new Error("TikTok ad account has no tiktok_connection_id");
  const admin = createAdminClient();
  const { data: connRow } = await admin
    .from("tiktok_ads_connections")
    .select("access_token_enc, status")
    .eq("id", tiktokConnectionId)
    .maybeSingle();
  if (!connRow || connRow.status !== "active") throw new Error("TikTok connection is no longer active");
  const accessToken = decryptToken(connRow.access_token_enc);

  for (const level of LEVELS) {
    const rows = await getTikTokInsights(accessToken, externalAccountId, level, since, until, currency);
    await upsertInsightRows(tenantSlug, adAccountId, rows);
  }
}

export async function GET(request: Request): Promise<Response> {
  const auth = request.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const window = resolveInsightsWindow({ since: params.get("since"), until: params.get("until") }, new Date());
  if (!window.ok) return Response.json({ error: window.error }, { status: 400 });
  const { since, until, chunks } = window;

  const onlyAccount = params.get("account");
  const accounts = (await listActiveAdAccounts()).filter((a) => !onlyAccount || a.id === onlyAccount);
  let synced = 0;
  let errors = 0;
  let skipped = 0;

  // Composio answered with a quota/billing error earlier today: leave Meta
  // accounts alone until tomorrow (TikTok is direct and unaffected).
  const blockAdmin = createAdminClient();
  let composioBlocked = await isProviderBlockedToday(blockAdmin, "composio");

  for (const acc of accounts) {
    if (acc.platform === "meta" && composioBlocked) {
      skipped++;
      continue;
    }
    try {
      if (acc.platform === "meta") {
        const admin = createAdminClient();
        const { data } = await admin.from("ad_accounts").select("connected_account_id").eq("id", acc.id).single();
        for (const c of chunks) {
          await syncMetaInsights(acc.tenantSlug, acc.id, acc.externalAccountId, data?.connected_account_id ?? null, c.since, c.until, acc.currency);
        }
      } else {
        const admin = createAdminClient();
        const { data } = await admin.from("ad_accounts").select("tiktok_connection_id").eq("id", acc.id).single();
        for (const c of chunks) {
          await syncTikTokInsights(acc.tenantSlug, acc.id, acc.externalAccountId, data?.tiktok_connection_id ?? null, c.since, c.until, acc.currency);
        }
      }
      await markAdAccountSynced(acc.id, "insights");
      synced++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[sync-ad-insights] failed for account", acc.id, msg);
      if (acc.platform === "meta") {
        const reason = await noteProviderError(blockAdmin, "composio", msg);
        if (reason) composioBlocked = reason;
      }
      await markAdAccountSyncError(acc.id, msg);
      errors++;
    }
  }

  return Response.json({
    synced,
    errors,
    skipped,
    composioBlocked: composioBlocked ?? null,
    total: accounts.length,
    since,
    until,
    chunks: chunks.length,
  });
}
