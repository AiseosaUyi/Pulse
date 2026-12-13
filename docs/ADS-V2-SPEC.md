# Ads page v2: spec

Route: `/ads-tracker` (`src/app/(app)/(growth)/ads-tracker/`). Branch: `feat/ads-v2`.
Goal: the page a Meta media buyer opens every morning. It tells you what changed, why,
and what to do, and lets you do it in one click, without opening Ads Manager.
Score target: 9/10 on functionality, running ads, and clarity.

## Principles

1. **One question per section.** How am I doing? What should I do? Which campaign? How do I launch?
2. **One period control drives every number** (`?period=YYYY-MM | last7 | last30`, default `last7`).
3. **Every number has a meaning.** A tile shows the value, the change against the previous period, and an info tooltip saying what it is and what good looks like.
4. **Never show a fake zero.** Unknown is "Not tracked" with a fix link, never `0x`.
5. **Advice is computed, not guessed.** Insights come from deterministic rules over real data (testable). The AI only writes the 2-sentence summary and copy, and is grounded in those rule outputs plus the startup profile.
6. **Every spend change is safe:** owner/admin only, a confirm dialog showing old → new, an audit log row, and new ads created PAUSED.
7. **UI copy:** short sentences, no em/en dashes, no jargon without a tooltip.

## Startup profile (what "understands your startup" means)

Stored in `tenants.settings.ads` (JSONB, merge on save, same pattern as `cadence`). No migration.

```ts
interface AdsProfile {
  targetCostPerResult: number | null; // naira. Main yardstick for every insight
  monthlyBudget: number | null;       // for pacing
  marginPct: number | null;           // gross margin %, gives break-even ROAS = 100 / marginPct
  cities: string[];                   // default audience, e.g. ["Lagos","Abuja","Calabar"]
  defaultPageId: string | null;       // Facebook Page used for new ads
  defaultLandingUrl: string | null;
}
```
Derived and shown read-only: average order value (last 90 days of `orders`), break-even ROAS,
and the max affordable cost per sale (AOV × margin).
If `targetCostPerResult` is empty, fall back to AOV × margin; otherwise insights that need it are skipped and a setup task appears.

## Data layer (pure + service)

`src/lib/ads/metrics.ts` (pure, unit tested):
- `computeMetrics(rows)` → spend, impressions, reach, frequency (impressions/reach), linkClicks,
  linkCtr (linkClicks/impressions), cpc (spend/linkClicks), cpm, results, costPerResult, platformRoas.
- `compare(current, previous)` → % deltas. A delta is `null` when the previous value is 0.
- `periodRange(period, tz="Africa/Lagos")` → {from, to, prevFrom, prevTo}.

`src/lib/ads/insights.ts` (pure, unit tested). `buildInsights(input) → Insight[]`, sorted by severity then by money at stake.
```ts
interface Insight {
  id: string;               // stable, e.g. "no_tracking", "fatigue:<adId>"
  severity: "urgent" | "warn" | "tip";
  title: string;            // ≤ 60 chars, plain words
  why: string;              // one sentence with the real numbers
  moneyAtStake: number;     // naira per week, for sorting
  action: { kind: "pause" | "budget" | "setup_tracking" | "match_utm" | "new_creative" | "critic" | "open_settings" | "consolidate" | "none";
            label: string; target?: { level: "campaign"|"adset"|"ad"; externalId: string; adAccountId: string }; budgetPct?: number };
}
```
Rules (thresholds are constants at the top of the file):

| id | Fires when | Action |
|---|---|---|
| no_tracking | Sales/leads objective, spend > 0, results = 0 over the period, and no pixel id on the account | setup_tracking |
| bleeding | campaign/adset spend ≥ 2× target CPR with 0 results, 3+ days | pause |
| expensive | costPerResult > 1.5× target over 7 days, ≥ 3 results | budget -20% |
| winner | costPerResult < 0.7× target, frequency < 2.5, ≥ 5 results | budget +20% (scale in ≤ 20% steps; say why) |
| fatigue | ad frequency > 3 and link CTR down ≥ 25% vs previous period, or a Meta `creative_fatigue` alert | new_creative |
| weak_hook | link CTR < 0.8% with ≥ 2,000 impressions | critic |
| cpm_spike | CPM up ≥ 30% vs previous period | tip: widen audience / Advantage+ |
| learning_limited | ad set with < 50 results in the last 7 days and > 1 active ad set in the campaign | consolidate (tip) |
| tiny_budget | daily budget < 2× target CPR | budget raise (tip) |
| pacing | month-to-date spend projected > 110% or < 70% of monthlyBudget | open_settings / tip |
| unmatched | campaign with spend and no UTM match | match_utm |
| click_metric | all clicks ≥ 3× link clicks | tip: "Judge by link clicks, not all clicks" |
| profile_missing | targetCostPerResult and AOV both unknown | open_settings |

`src/lib/services/ads-dashboard.ts`: `getAdsDashboard(tenantSlug, period)` returns
`{ period, kpis, kpisPrev, campaigns: CampaignRow[] (with nested adSets[] and ads[] incl. creative thumb/headline), dailySeries, monthly, insights, profile, setup: SetupItem[], accounts, alerts }`.
One call with parallel queries (`ad_insights_daily` at all three levels, `ad_campaigns`, `ad_sets`, `ads`, `ad_creatives`, `ad_alerts`, `ad_accounts`, blended ROAS from `src/lib/attribution/ads.ts`, profile, AOV from `orders`). Reuse `src/lib/ads/monthly-spend.ts` for months.

AI summary: `src/lib/ai/ads-coach.ts` (gpt-4.1-mini via `getModel("scoring")`, `logAiCall`, Zod with `.nullable()` not `.optional()`).
Input: KPIs + deltas + the top 5 insights + brand positioning + profile. Output: `{ headline (≤ 90 chars), summary (≤ 2 sentences), ideas: string[3] (creative angles grounded in positioning) }`.
Cache one result per tenant, period and day in `tenants.settings.adsCoachCache`. Never invents numbers: the prompt passes only the numbers it may quote.

## Write path (spend-changing, careful)

Migration `124_ads_control_and_launch.sql` (safe to re-run):
- `ad_change_log(id, tenant_slug fk, ad_account_id fk, level, external_id, change_type ('status'|'budget'|'launch'), before jsonb, after jsonb, source ('user'|'rule'|'insight'), actor_user_id, ok bool, error text, created_at)`. RLS: members select, inserts via the service role only.
- `ad_launches(id, tenant_slug, ad_account_id, created_by, input jsonb, status ('pending'|'running'|'created'|'failed'), steps jsonb (campaignId, adSetId, imageHash, creativeId, adId), error, created_at, updated_at)`. RLS: members select.

Executors (`src/lib/composio/ads-executors.ts`, add):
- `setMetaObjectStatus(conn, objectId, "ACTIVE"|"PAUSED")` → `METAADS_SET_AD_OBJECT_STATUS`.
- `createMetaCampaign`, `createMetaAdSet`, `uploadMetaAdImage`, `createMetaAdCreative`, `createMetaAd`, `listMetaPromotablePages`, `estimateMetaReach` → `METAADS_CREATE_CAMPAIGN`, `_CREATE_AD_SET`, `_UPLOAD_AD_IMAGE`, `_CREATE_AD_CREATIVE`, `_CREATE_AD`, `_LIST_PROMOTABLE_PAGES`, `_ESTIMATE_TARGETING_REACH`.
  Read each tool's real input schema with `composio.tools.getRawComposioTools({ tools: [slug] })` before coding the payload. Do not guess the nesting of `creative.object_story_spec.link_data`.
- Ad-set budget: Composio has no tool, so only campaign budgets are editable. When `budget_mode = 'adset_managed'` the UI says "Budget is set per ad set. Change it in Ads Manager." with a deep link.

Server actions (`src/lib/actions/ads-control.ts`):
- `setAdObjectStatus({adAccountId, level, externalId, status})`
- `changeCampaignBudget({adAccountId, externalId, newAmount})`: a change of more than 50% in one step is refused, with the message "Change budgets in steps of 50% or less so Meta does not restart learning."
- Every action: `requireUser` plus the owner/admin role, the account must belong to the tenant, call the platform (Meta via Composio; TikTok via the existing `pauseTikTokCampaign` / budget functions, plus a resume added the same way), update the local row optimistically, write `ad_change_log`, then `revalidatePath`.

Launch (`src/lib/ads/launch-runner.ts`, the checkpoint pattern like `src/lib/seo/publish-runner.ts`):
steps upload image → campaign (PAUSED) → ad set (PAUSED) → creative → ad (PAUSED). Each id is saved to `ad_launches.steps` as soon as it exists; retry resumes from the first missing step.
Nothing is ever created ACTIVE. The final screen has "Preview" (`METAADS_GET_AD_PREVIEW`), "Turn on" (calls `setAdObjectStatus` on the campaign, ad set and ad) and "Open in Ads Manager".
Images: browser → signed upload URL (R2, existing pattern in `src/lib/actions/video-generate.ts`) → server passes the file to `METAADS_UPLOAD_AD_IMAGE`.

## Page layout (top to bottom)

```
Ads                                    [Sippy Life ▾] [Last 7 days ▾] [+ New ad]
───────────────────────────────────────────────────────────────────────────
Finish setup (only if items missing; max 3, each one button)          [hide]
  ● Track sales from ads      Meta can't see orders. Results show 0.  [Set up]
  ● Set your target cost      Needed to judge good vs bad.            [Set]
───────────────────────────────────────────────────────────────────────────
Today's moves                                       AI summary headline
  "Spend up 12%, but no tracked sales yet. Fix tracking before scaling."
  [urgent] UGC campaign spent ₦9,000 with no results in 3 days   [Pause]
  [warn]   Ad "Stop scrolling" shown 3.4× per person, CTR -31%   [New creative]
  [tip]    Link CTR 0.6%: the hook is weak                        [Get rewrite]
  Show 4 more
───────────────────────────────────────────────────────────────────────────
Spend ₦27k ▲12% | Results 0 | Cost/result Not tracked | Link CTR 1.2% ▼ | Return Not tracked
(each tile ⓘ: what it is · what good looks like for you, e.g. "Under ₦1,500, your target")
───────────────────────────────────────────────────────────────────────────
[Daily | Monthly] chart: spend bars + results line for the period; monthly = 12 bars
───────────────────────────────────────────────────────────────────────────
Campaigns                               [Active ▾]  Show 8 with no spend
 ● ◉on  Sippy | Sales | UGC   ₦2,000/day ✎  ₦27,205  0 results  —  1.2%  2.1×  ▸
    ▸ expands: ad sets → ads (thumbnail, headline, freq, CTR, fatigue badge, on/off)
 health dot = worst insight on that row (hover shows why)
───────────────────────────────────────────────────────────────────────────
Tabs: Creatives | Guardrails | Competitors | Critic | Setup
 Creatives: grid of ads, best cost/result first, fatigue badges, "Make a variant"
 Guardrails: 2 presets one click ("Pause anything spending 2× target with no results
             for 3 days", "Alert me when frequency passes 3") + existing custom rules
 Competitors: existing section (setup notice lives here, not on the main page)
 Critic: existing AdCritiquePanel; "Use this" sends the rewrite to New ad
 Setup: startup profile form, pixel/CAPI status, UTM matching list, default page,
        change history (ad_change_log), manual campaign tracker (legacy, collapsed)
```

New ad wizard (Dialog, 3 steps plus review, about 60 seconds):
1. **Goal**: Sales · Leads · Traffic · Awareness, each with one plain line. Recommend Traffic when tracking isn't set up and Sales when it is (with the reason shown).
2. **Ad**: image upload, primary text, headline, CTA, link. "Write it for me" (brand voice, 3 options). The critic score is shown inline. Meta limits are shown live (primary text ~125 chars visible, headline 40).
3. **Who & budget**: cities (profile defaults), age range, Advantage+ audience on by default, daily budget with a suggestion (≥ 2× target cost per result), estimated reach, and an end date (optional).
4. **Review**: summary, then "Create paused". Then the preview, "Turn on" and the Ads Manager link.

Empty state (no account): one card, "Connect Meta to see spend, get daily moves and launch ads from here", plus the Critic tab still usable.
Mobile: KPI tiles 2-up, the table becomes cards, the wizard goes full-screen.

## Build order (Arcwork tasks)

1. Pure metrics + insights engine + unit tests (`src/lib/ads/metrics.ts`, `insights.ts`, `tests/unit/ads-insights.test.ts`).
2. Migration 124 + executors + `ads-control.ts` actions + tests of the guards.
3. `ads-dashboard.ts` service + startup profile read/write action + AOV.
4. AI coach (`ads-coach.ts`) + cache.
5. Page shell: header, period picker, setup strip, Today's moves, KPI tiles.
6. Campaigns table with expand, status toggle, budget edit (confirm dialog).
7. Chart + tabs (Creatives, Guardrails presets, Competitors, Critic, Setup).
8. Launch runner + New ad wizard.
9. MCP/REST twins: `pulse_ads_insights`, `pulse_set_ad_status`, `pulse_change_campaign_budget` (scope `publish:write`), documented in `docs/API-V1.md`. The launch stays UI-only.
