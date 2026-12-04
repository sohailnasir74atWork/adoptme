-- =====================================================================
-- 070 — daily moderator report: trusted + fuller moderation log
-- (2026-12-03, owner request "keep an eye on these moderators")
--
-- 1. mod_actions.source also accepts 'review' and 'status': staff removing
--    a trader review or someone's status is logged as action 'delete' from
--    the next app build (Helper/modSteps.js logDelete). Until this is
--    applied those inserts fail silently (logging is fire-and-forget).
-- 2. public.mod_actions_server: a copy of every ban/strike/mute/unban,
--    written ONLY by the Cloud Function logBanChangeToModActions (service
--    role) with the writer's uid from the RTDB auth context, so the daily
--    report has a log a phone cannot skip or forge. Its own table so the
--    in-app Mod Log (mod_leaderboard etc. on mod_actions) does not double.
--    RLS on, no policies, no grants: clients cannot read or write it.
--    Not in the realtime publication. Tens of rows a day; 400-day retention
--    rides the existing weekly retention cron.
--
-- Additive only. Apply on owner OK (SQL editor or the usual apply script).
-- =====================================================================

alter table public.mod_actions drop constraint if exists mod_actions_source_check;
alter table public.mod_actions add constraint mod_actions_source_check
  check (source in ('admin_dashboard', 'group_chat', 'report', 'auto', 'unknown', 'ban_request',
                    'review', 'status'));

create table if not exists public.mod_actions_server (
  id                uuid primary key default gen_random_uuid(),
  target_uid        text,
  target_email      text,
  target_name       text,
  action            text not null check (action in ('mute', 'strike', 'ban', 'unban')),
  reason            text,
  strike_count      int,
  duration_minutes  int,
  banned_until_ms   bigint,
  is_permanent      boolean not null default false,
  actor_uid         text,                 -- null = Admin SDK or signed-out writer
  actor_name        text,
  actor_role        text,                 -- admin | moderator | baby_mod | system | null (not staff)
  created_at        timestamptz not null default now()
);

create index if not exists idx_mod_actions_server_created
  on public.mod_actions_server (created_at desc);

alter table public.mod_actions_server enable row level security;
revoke all on table public.mod_actions_server from anon, authenticated;

create or replace function public.retention_mod_actions()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
  v_more    integer;
begin
  delete from public.mod_actions
   where created_at < now() - interval '400 days';
  get diagnostics v_deleted = row_count;
  delete from public.mod_actions_server
   where created_at < now() - interval '400 days';
  get diagnostics v_more = row_count;
  return v_deleted + v_more;
end $$;

revoke all on function public.retention_mod_actions() from public;
