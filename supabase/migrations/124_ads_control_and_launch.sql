-- 124: control live ads and launch new ones from the Ads page.
--
--   ad_change_log  every status / budget change and launch Pulse makes on a
--                  live ad account, who asked for it, before and after, and
--                  whether the platform accepted it.
--   ad_launches    one row per "New ad" launch. `steps` checkpoints each
--                  platform id as soon as it exists (campaign, ad set,
--                  creative, ad) so a failed launch resumes from the first
--                  missing step instead of creating duplicates.
--
-- Both are written only by the server (service role). Members can read
-- them; support-role members cannot. Safe to re-run.

create table if not exists ad_change_log (
  id uuid primary key default gen_random_uuid(),
  tenant_slug text not null references tenants(slug) on delete cascade,
  ad_account_id uuid not null references ad_accounts(id) on delete cascade,
  level text not null check (level in ('campaign', 'adset', 'ad')),
  external_id text not null,
  change_type text not null check (change_type in ('status', 'budget', 'launch')),
  before jsonb not null default '{}'::jsonb,
  after jsonb not null default '{}'::jsonb,
  source text not null default 'user' check (source in ('user', 'rule', 'insight')),
  actor_user_id uuid references auth.users(id) on delete set null,
  ok boolean not null default true,
  error text,
  created_at timestamptz not null default now()
);

create index if not exists idx_ad_change_log_tenant_created
  on ad_change_log (tenant_slug, created_at desc);

alter table ad_change_log enable row level security;

drop policy if exists "members read ad_change_log" on ad_change_log;
create policy "members read ad_change_log" on ad_change_log
  for select using (public.is_tenant_member(tenant_slug) and not public.is_support_member(tenant_slug));

create table if not exists ad_launches (
  id uuid primary key default gen_random_uuid(),
  tenant_slug text not null references tenants(slug) on delete cascade,
  ad_account_id uuid not null references ad_accounts(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  input jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'running', 'created', 'failed')),
  steps jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ad_launches_tenant_created
  on ad_launches (tenant_slug, created_at desc);

alter table ad_launches enable row level security;

drop policy if exists "members read ad_launches" on ad_launches;
create policy "members read ad_launches" on ad_launches
  for select using (public.is_tenant_member(tenant_slug) and not public.is_support_member(tenant_slug));
-- INSERT / UPDATE / DELETE: service role only, for both tables.
