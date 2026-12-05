-- Sippy's research settings and competitor set, as tenant data (no code
-- names a tenant). The owner pastes this into the Supabase SQL Editor once,
-- after the feat/sippy-ready code is deployed. Safe to run twice.
--
-- Add-only:
--   * settings.finder / competitorWatch / seoRankCheck / domain are set only
--     when the key is missing (existing values win, see the || order).
--   * competitors are inserted only when the tenant has none with that name.
--   * nothing is deleted or overwritten.
--
-- Change any value later with PATCH /api/v1/config (admin token).

-- 1. Settings (only keys that are missing).
update tenants
set settings = jsonb_build_object(
  'domain', 'sippy.life',
  'finder', jsonb_build_object(
    'enabled', true,
    'weeklyQueryBudget', 24,
    'country', 'NG',
    'customerSegments', jsonb_build_array(
      jsonb_build_object('segment', 'event_planner', 'term', 'event planner'),
      jsonb_build_object('segment', 'caterer', 'term', 'catering service'),
      jsonb_build_object('segment', 'corporate', 'term', 'corporate office'),
      jsonb_build_object('segment', 'hotel', 'term', 'hotel'),
      jsonb_build_object('segment', 'lounge', 'term', 'lounge'),
      jsonb_build_object('segment', 'restaurant', 'term', 'restaurant')
    ),
    'customerAreas', jsonb_build_array(
      jsonb_build_object('area', 'Lekki', 'city', 'Lagos'),
      jsonb_build_object('area', 'Victoria Island', 'city', 'Lagos'),
      jsonb_build_object('area', 'Ikoyi', 'city', 'Lagos'),
      jsonb_build_object('area', 'Ikeja', 'city', 'Lagos'),
      jsonb_build_object('area', 'Surulere', 'city', 'Lagos'),
      jsonb_build_object('area', 'Yaba', 'city', 'Lagos'),
      jsonb_build_object('area', 'Wuse', 'city', 'Abuja'),
      jsonb_build_object('area', 'Maitama', 'city', 'Abuja'),
      jsonb_build_object('area', 'Garki', 'city', 'Abuja'),
      jsonb_build_object('area', 'Gwarinpa', 'city', 'Abuja')
    ),
    'partnerSegments', jsonb_build_array(
      jsonb_build_object('segment', 'liquor_store', 'term', 'liquor store', 'kind', 'vendor'),
      jsonb_build_object('segment', 'wine_shop', 'term', 'wine shop', 'kind', 'vendor'),
      jsonb_build_object('segment', 'supermarket', 'term', 'supermarket', 'kind', 'vendor'),
      jsonb_build_object('segment', 'drinks_distributor', 'term', 'drinks distributor', 'kind', 'distributor'),
      jsonb_build_object('segment', 'brand', 'term', 'beverage company', 'kind', 'brand'),
      jsonb_build_object('segment', 'sponsor', 'term', 'brand activation agency', 'kind', 'sponsor'),
      jsonb_build_object('segment', 'event_organiser', 'term', 'event organiser', 'kind', 'other')
    ),
    'partnerCities', jsonb_build_array('Lagos', 'Abuja', 'Calabar', 'Port Harcourt'),
    'citySourceUrl', 'https://api.sippy.life/api/branches'
  ),
  'competitorWatch', jsonb_build_object(
    'enabled', true,
    'weeklyQueryBudget', 16,
    'region', 'ng',
    'newsTerms', jsonb_build_array('Nigeria'),
    'trackFollowers', true,
    'trackMentions', true
  ),
  'seoRankCheck', jsonb_build_object('dailyQueryBudget', 15)
) || coalesce(settings, '{}'::jsonb)
where slug = 'sippy';

-- 1b. Site domain when it is missing or blank (the rank check resolves
--     keyword paths like "/lagos" against it).
update tenants
set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{domain}', '"sippy.life"'::jsonb, true)
where slug = 'sippy' and coalesce(settings->>'domain', '') = '';

-- 2. Competitors: real Nigerian drinks sellers found by web search on
--    2026-12-05. Instagram handles are left empty on purpose: the weekly
--    competitor watch finds each profile and fills in handle and followers.
insert into competitors (tenant_id, name, website, type, threat_level, strengths, weaknesses, platforms)
select 'sippy', v.name, v.website, v.type, v.threat, v.strengths, '{}'::text[], '[]'::jsonb
from (values
  ('Lickquor', 'lickquor.com', 'direct', 'high', array['On-demand delivery, 30 minute promise', '24/7 service']::text[]),
  ('Wigmore Trading', 'wigmoretrading.com', 'direct', 'medium', array['Bulk drinks for event planners, retailers and hospitality', 'Free bulk delivery in Lagos']::text[]),
  ('Spirits NG', 'spirits.ng', 'direct', 'low', array['Online wines and spirits shop', 'Port Harcourt base']::text[]),
  ('Jumia', 'jumia.com.ng', 'adjacent', 'medium', array['Large marketplace with a drinks category', 'Nationwide delivery']::text[])
) as v(name, website, type, threat, strengths)
where exists (select 1 from tenants where slug = 'sippy')
  and not exists (
    select 1 from competitors c where c.tenant_id = 'sippy' and lower(c.name) = lower(v.name)
  );

-- 3. Check.
select settings->'finder'->>'enabled' as finder_on,
       settings->'competitorWatch'->>'enabled' as watch_on,
       settings->>'domain' as domain
from tenants where slug = 'sippy';
select name, website, type, threat_level from competitors where tenant_id = 'sippy' order by created_at;
