-- 123 cost and quality guards (10 Dec 2026). Additive only: new table, new
-- nullable/defaulted columns, new indexes, and new keys inside
-- tenants.settings that are written only when absent. Nothing is dropped,
-- deleted or overwritten.

-- 1. Provider blocks. One row per provider per UTC day, written the first
--    time a provider answers with a billing, quota or blocked error (Apify
--    "outstanding invoices", Serper out of credits, Composio over quota).
--    Crons read it to skip that provider for the rest of the day; Needs You
--    and System health read it to tell the owner. Global (provider keys are
--    shared by every tenant). Service role only: RLS on, no policies.
create table if not exists provider_blocks (
  provider text not null,
  day date not null,
  reason text not null,
  first_seen_at timestamptz not null default now(),
  primary key (provider, day)
);
alter table provider_blocks enable row level security;

-- 2. Trend quality. The real post date (decoded from the platform id when
--    the scraper gives none) and a canonical URL for dedupe.
alter table trend_scouts add column if not exists published_at timestamptz;
alter table trend_scouts add column if not exists canonical_url text;
create index if not exists idx_trend_scouts_tenant_canonical
  on trend_scouts (tenant_slug, canonical_url);

-- 3. Competitors: deactivate instead of delete, plus free-text notes for
--    pulse_upsert_competitor.
alter table competitors add column if not exists active boolean not null default true;
alter table competitors add column if not exists notes text;

-- 4. Sippy settings, written only when the key is not there yet.
--    a) Trend relevance keywords: trends must mention one of these.
update tenants
set settings = jsonb_set(
  coalesce(settings, '{}'::jsonb),
  '{trends}',
  coalesce(settings -> 'trends', '{}'::jsonb) || jsonb_build_object(
    'mustMatchAny',
    jsonb_build_array(
      'drink', 'drinks', 'beer', 'wine', 'whisky', 'whiskey', 'vodka', 'gin',
      'champagne', 'cocktail', 'party', 'lounge', 'bar', 'club', 'owambe',
      'detty december', 'christmas', 'new year', 'wedding', 'event'
    )
  )
)
where slug = 'sippy'
  and (settings -> 'trends' -> 'mustMatchAny') is null;

--    b) Nightly prospect discovery off for Sippy (its searches use the
--       site: operator, which Serper's free plan rejects, so 19 searches a
--       day inserted nothing). Turn back on with the snippet below.
update tenants
set settings = jsonb_set(
  coalesce(settings, '{}'::jsonb),
  '{prospectDiscovery}',
  coalesce(settings -> 'prospectDiscovery', '{}'::jsonb) || '{"enabled": false}'::jsonb
)
where slug = 'sippy'
  and (settings -> 'prospectDiscovery' -> 'enabled') is null;

-- Per-tenant switches (run by hand in the SQL editor when needed):
--   Nightly prospect discovery back on:
--     update tenants set settings = jsonb_set(settings, '{prospectDiscovery,enabled}', 'true') where slug = '<slug>';
--   Event platform scraper off (scrape-event-platforms cron):
--     update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{eventScraper}', coalesce(settings -> 'eventScraper', '{}'::jsonb) || '{"enabled": false}'::jsonb) where slug = '<slug>';
--   Trend keywords for another tenant:
--     update tenants set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{trends}', coalesce(settings -> 'trends', '{}'::jsonb) || '{"mustMatchAny": ["word", "another"]}'::jsonb) where slug = '<slug>';
