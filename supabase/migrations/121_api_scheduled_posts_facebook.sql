-- Migration 121: approved social posts from Sippy Admin into the publish queue
--
-- 1. scheduled_posts.platform and platform_connections.platform also accept
--    'facebook'. SocialAPI.ai already publishes to Facebook (SocialPlatform
--    includes it); only these two CHECKs stopped a Facebook account being
--    linked or a Facebook post being queued. The constraints are recreated
--    wider, so every existing row still passes. No data changes.
-- 2. scheduled_posts.source also accepts 'api' (POST /api/v1/scheduled-posts).
-- 3. scheduled_posts.external_ref: the caller's id for the post (Sippy Admin
--    sends "sippy-admin:<proposal id>"), unique per tenant, so a retried
--    approval never queues the same post twice.
-- 4. scheduled_posts.note: what picture or video to attach, shown to the
--    person who finishes the post in Pulse. Never published.
--
-- Add only: new nullable columns, wider checks, one partial unique index.

alter table scheduled_posts drop constraint if exists scheduled_posts_platform_check;
alter table scheduled_posts add constraint scheduled_posts_platform_check
  check (platform in ('x', 'linkedin', 'instagram', 'tiktok', 'youtube', 'facebook'));

alter table platform_connections drop constraint if exists platform_connections_platform_check;
alter table platform_connections add constraint platform_connections_platform_check
  check (platform in ('x', 'linkedin', 'instagram', 'tiktok', 'youtube', 'facebook'));

alter table scheduled_posts drop constraint if exists scheduled_posts_source_check;
alter table scheduled_posts add constraint scheduled_posts_source_check
  check (source in ('composer', 'engage', 'ai-content', 'api'));

alter table scheduled_posts add column if not exists external_ref text;
alter table scheduled_posts add column if not exists note text;

create unique index if not exists uq_scheduled_posts_tenant_external_ref
  on scheduled_posts(tenant_slug, external_ref)
  where external_ref is not null;
