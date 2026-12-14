// Pulls Meta / TikTok insights for one ad account into ad_insights_daily.
// Shared by the sync-ad-insights cron and the "Retry" button on the Ads page.

import { createAdminClient } from "@/lib/supabase/admin";
import { upsertInsightRows } from "@/lib/services/ads-sync";
import { resolveConnectionById } from "@/lib/composio/resolve-alias";
import { getMetaInsights } from "@/lib/composio/ads-executors";
import { decryptToken } from "@/lib/integrations/platform-crypto";
import { getTikTokInsights } from "@/lib/integrations/tiktok-ads";
import type { AdInsightsLevel, AdAccountRecord } from "@/lib/types/ads-platform";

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

/** Sync every chunk of the window for one account. Throws on the first failure. */
export async function syncAccountInsights(
  acc: Pick<AdAccountRecord, "id" | "tenantSlug" | "platform" | "externalAccountId" | "currency">,
  chunks: Array<{ since: string; until: string }>
): Promise<void> {
  const admin = createAdminClient();
  if (acc.platform === "meta") {
    const { data } = await admin.from("ad_accounts").select("connected_account_id").eq("id", acc.id).single();
    for (const c of chunks) {
      await syncMetaInsights(acc.tenantSlug, acc.id, acc.externalAccountId, data?.connected_account_id ?? null, c.since, c.until, acc.currency);
    }
  } else {
    const { data } = await admin.from("ad_accounts").select("tiktok_connection_id").eq("id", acc.id).single();
    for (const c of chunks) {
      await syncTikTokInsights(acc.tenantSlug, acc.id, acc.externalAccountId, data?.tiktok_connection_id ?? null, c.since, c.until, acc.currency);
    }
  }
}
