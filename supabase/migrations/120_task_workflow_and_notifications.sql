-- Migration 120: Task workflow board, approvals, watchers, mentions and email notifications
--
-- 1. task_occurrences.work_status: where an open piece of work sits on the board
--    (todo | in_progress | in_review | changes_requested | blocked). The existing
--    `status` column still decides done / missed / excused, so streaks and
--    standups are unchanged. work_status only matters while status = 'pending'.
-- 2. tasks.needs_approval: moving such a task to Done sends it to review instead,
--    until a workspace approver approves it. Approvers live in
--    tenants.settings.taskApproverPersonIds (jsonb array of team_people ids).
-- 3. task_occurrences.approved_by / approved_at: who approved it and when.
-- 4. tasks.watcher_person_ids: people who get comment and status emails too.
-- 5. task_comments.mention_person_ids: people @mentioned in the comment.
-- 6. tasks.linked_type also accepts 'scheduled_post', so a task can sit on a post
--    in the content schedule.
-- 7. task_notifications: one row per email sent (or failed). The unique key stops
--    the daily reminder cron from emailing the same reminder twice.
--
-- Idempotent. Safe to run before the app code ships: every new column has a default
-- and the old code never reads them.

alter table task_occurrences
  add column if not exists work_status text not null default 'todo',
  add column if not exists work_status_updated_at timestamptz,
  add column if not exists approved_by uuid references auth.users(id) on delete set null,
  add column if not exists approved_at timestamptz;

alter table task_occurrences drop constraint if exists task_occurrences_work_status_check;
alter table task_occurrences
  add constraint task_occurrences_work_status_check
  check (work_status in ('todo','in_progress','in_review','changes_requested','blocked'));

create index if not exists idx_task_occurrences_work_status
  on task_occurrences (tenant_slug, work_status)
  where status = 'pending';

alter table tasks
  add column if not exists needs_approval boolean not null default false,
  add column if not exists watcher_person_ids uuid[] not null default '{}';

alter table task_comments
  add column if not exists mention_person_ids uuid[] not null default '{}';

alter table tasks drop constraint if exists tasks_linked_type_check;
alter table tasks
  add constraint tasks_linked_type_check
  check (linked_type is null or linked_type in ('prospect','event','post','campaign','scheduled_post'));

create table if not exists task_notifications (
  id bigserial primary key,
  tenant_slug text not null references tenants(slug) on delete cascade,
  task_id uuid references tasks(id) on delete cascade,
  occurrence_id uuid references task_occurrences(id) on delete cascade,
  recipient_email text not null,
  kind text not null check (kind in (
    'assigned','comment','mention','review_requested','approved',
    'changes_requested','status_changed','due_tomorrow','overdue'
  )),
  -- Reminders use a fixed key (the date) so the cron sends each one once.
  -- Instant emails use the triggering event's id or timestamp.
  dedupe_key text not null,
  sent_at timestamptz,
  error text,
  created_at timestamptz not null default now(),
  unique (tenant_slug, recipient_email, kind, dedupe_key)
);

create index if not exists idx_task_notifications_task on task_notifications(task_id, created_at desc);

alter table task_notifications enable row level security;
drop policy if exists "members read task_notifications" on task_notifications;
create policy "members read task_notifications" on task_notifications
  for select using (public.is_tenant_member(tenant_slug));
-- Writes go through the service-role client only (server actions and cron).
