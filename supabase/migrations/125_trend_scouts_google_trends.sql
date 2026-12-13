-- 125: free daily trends from Google Trends.
--
-- The trends cron no longer scrapes Instagram/TikTok hashtags through Apify
-- (paid, and empty for most tenants). It now reads each tenant's country's
-- daily trending searches from Google Trends' public feed and keeps the ones
-- the AI rates a good fit for the brand. Those rows are platform 'web',
-- source 'google_trends'. This widens the two check constraints to allow
-- them. Nothing is dropped or rewritten; existing rows keep their values.
-- Safe to run more than once.

alter table public.trend_scouts drop constraint if exists trend_scouts_platform_check;
alter table public.trend_scouts
  add constraint trend_scouts_platform_check
  check (platform in ('instagram', 'tiktok', 'twitter', 'web'));

alter table public.trend_scouts drop constraint if exists trend_scouts_source_check;
alter table public.trend_scouts
  add constraint trend_scouts_source_check
  check (source in ('creative_center', 'hashtag_scout', 'manual', 'google_trends'));
