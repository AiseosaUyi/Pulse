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
import { syncAccountInsights } from "@/lib/services/ads-insights-sync";
import { resolveInsightsWindow } from "@/lib/ads/insights-window";
import { isProviderBlockedToday, noteProviderError } from "@/lib/providers/provider-blocks";

export const maxDuration = 300;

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
      await syncAccountInsights(acc, chunks);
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
