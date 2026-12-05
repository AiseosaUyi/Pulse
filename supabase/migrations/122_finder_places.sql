-- 122: Sippy finder. One row per Google Maps place the nightly finder kept
-- (only places with a phone), tagged as a customer or partner target with
-- its segment, city and partner kind. Sippy Admin reads new rows through
-- GET /api/v1/finds. Additive only; safe to re-run.

create table if not exists public.finder_places (
  id            uuid primary key default gen_random_uuid(),
  tenant_slug   text not null references public.tenants(slug) on delete cascade,
  place_key     text not null,
  target        text not null check (target in ('customer', 'partner')),
  segment       text not null,
  kind          text,
  city          text,
  name          text not null,
  phone         text not null,
  address       text,
  website       text,
  category      text,
  rating        numeric,
  rating_count  int,
  query         text,
  prospect_id   uuid references public.prospects(id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);

create unique index if not exists uq_finder_places_tenant_place
  on public.finder_places (tenant_slug, place_key);

create index if not exists idx_finder_places_tenant_first_seen
  on public.finder_places (tenant_slug, first_seen_at desc);

-- Written by the cron and read by the v1 API, both with the service role.
-- Members may read their own tenant's rows.
alter table public.finder_places enable row level security;

drop policy if exists "members read finder_places" on public.finder_places;
create policy "members read finder_places" on public.finder_places
  for select using (public.is_tenant_member(tenant_slug));
