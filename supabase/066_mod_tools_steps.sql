-- =====================================================================
-- 066 — Mod tools follow the "Rules for mods" (adoptme, kvtbtzhtcaanhjblyick),
--       2026-11-29
--
-- On top of 029 / 030 / 046 (mod_actions) and 065 (Mod Rules). Rules for
-- mods: warn first, always give a reason, go step by step (warning →
-- strike → short mute → longer mute), a permanent ban only with proof and
-- an admin's OK.
--
--   mod_actions   + action 'warn' (a warning the player sees once),
--                 'delete' (chat message deletes, item_count = how many),
--                 'ban_request' (a mod asked an admin for a permanent ban);
--                 + source 'ban_request' (an admin approved a request).
--                 target_email may be null for 'delete' only (a chat row
--                 carries the sender's uid, not their email).
--   mod_steps_for_user   warnings in the last 30 days / 24 hours and the
--                 latest one, for the "next step" shown in Mod Tools.
--   ban_requests  MOD / JMD → admin: target, reason, 1-3 screenshots,
--                 pending / approved / rejected. RLS: staff insert as
--                 themselves, the actor reads their own, admins read and
--                 decide. RPCs do the same with the checks spelled out.
--   mod_leaderboard   + warn / delete / ban_request counts and "no reason"
--                 (warn / mute / strike / ban rows with no reason).
--
-- The enforcement records stay in RTDB (banned_users_by_email); their new
-- write rules are in database.rules.json (deploy only after mods update).
--
-- Cost: no realtime, no cron. Writes on tap; reads when a staff screen
-- opens; lists paged (20).
--
-- Apply (owner only): ./scripts/mod-tools/apply066.sh
-- Test:               node scripts/mod-tools/test066.mjs
-- =====================================================================

-- ---------------------------------------------------------------------
-- mod_actions: new actions and source, item_count
-- ---------------------------------------------------------------------

alter table public.mod_actions add column if not exists item_count int
  check (item_count is null or item_count between 0 and 10000);

alter table public.mod_actions drop constraint if exists mod_actions_action_check;
alter table public.mod_actions add constraint mod_actions_action_check
  check (action in ('mute', 'strike', 'ban', 'unban', 'warn', 'delete', 'ban_request'));

alter table public.mod_actions drop constraint if exists mod_actions_source_check;
alter table public.mod_actions add constraint mod_actions_source_check
  check (source in ('admin_dashboard', 'group_chat', 'report', 'auto', 'unknown', 'ban_request'));

alter table public.mod_actions alter column target_email drop not null;
alter table public.mod_actions drop constraint if exists mod_actions_email_unless_delete;
alter table public.mod_actions add constraint mod_actions_email_unless_delete
  check (target_email is not null or (action = 'delete' and target_uid is not null));

-- ---------------------------------------------------------------------
-- Steps: what has already been done to this player
-- ---------------------------------------------------------------------

create or replace function public.mod_steps_for_user(p_email text default null, p_uid text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_email text := lower(nullif(trim(p_email), ''));
  v_uid   text := nullif(trim(p_uid), '');
  v_last  record;
begin
  if not public.is_mod_staff() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if v_email is null and v_uid is null then
    raise exception 'email or uid required' using errcode = '22023';
  end if;

  select created_at, reason, actor_name into v_last
    from public.mod_actions
   where action = 'warn'
     and ((v_email is not null and target_email = v_email) or (v_uid is not null and target_uid = v_uid))
   order by created_at desc
   limit 1;

  return jsonb_build_object(
    'warn30', (select count(*) from public.mod_actions
                where action = 'warn' and created_at > now() - interval '30 days'
                  and ((v_email is not null and target_email = v_email) or (v_uid is not null and target_uid = v_uid))),
    'warn24h', (select count(*) from public.mod_actions
                 where action = 'warn' and created_at > now() - interval '24 hours'
                   and ((v_email is not null and target_email = v_email) or (v_uid is not null and target_uid = v_uid))),
    'mute30', (select count(*) from public.mod_actions
                where action = 'mute' and created_at > now() - interval '30 days'
                  and ((v_email is not null and target_email = v_email) or (v_uid is not null and target_uid = v_uid))),
    'lastWarnAt', v_last.created_at,
    'lastWarnReason', v_last.reason,
    'lastWarnBy', v_last.actor_name,
    'pendingBanRequest', exists (select 1 from public.ban_requests b
                                  where b.status = 'pending'
                                    and ((v_email is not null and b.target_email = v_email)
                                      or (v_uid is not null and b.target_uid = v_uid)))
  );
end
$$;

-- ---------------------------------------------------------------------
-- Ban requests
-- ---------------------------------------------------------------------

create table if not exists public.ban_requests (
  id             bigserial primary key,
  target_email   text not null,
  target_uid     text,
  target_name    text,
  reason         text not null check (length(reason) between 5 and 500),
  evidence_urls  text[] not null check (cardinality(evidence_urls) between 1 and 3),
  actor_uid      text not null,
  actor_name     text,
  actor_role     text check (actor_role is null or actor_role in ('admin', 'moderator', 'baby_mod')),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by     text,
  decided_at     timestamptz,
  decision_note  text check (decision_note is null or length(decision_note) <= 300),
  created_at     timestamptz not null default now()
);
create index if not exists ban_requests_pending on public.ban_requests (id desc) where status = 'pending';
create index if not exists ban_requests_actor   on public.ban_requests (actor_uid, created_at desc);
create index if not exists ban_requests_target  on public.ban_requests (target_email, created_at desc);

-- RLS policies run as the caller, and 038's _staff_is_admin() is not
-- executable by clients, so the policies use this definer wrapper.
create or replace function public.ban_requests_is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select public._staff_is_admin();
$$;
revoke all on function public.ban_requests_is_admin() from public, anon;
grant execute on function public.ban_requests_is_admin() to authenticated;

alter table public.ban_requests enable row level security;
revoke all on table public.ban_requests from anon, authenticated;
grant select, insert, update on table public.ban_requests to authenticated;
grant usage on sequence public.ban_requests_id_seq to authenticated;

drop policy if exists "ban_requests insert by staff as self" on public.ban_requests;
create policy "ban_requests insert by staff as self"
  on public.ban_requests for insert to authenticated
  with check (public.is_mod_staff() and actor_uid = public.firebase_uid()
              and status = 'pending' and decided_by is null and decided_at is null);

drop policy if exists "ban_requests read own or admin" on public.ban_requests;
create policy "ban_requests read own or admin"
  on public.ban_requests for select to authenticated
  using (actor_uid = public.firebase_uid() or public.ban_requests_is_admin());

drop policy if exists "ban_requests decide by admin" on public.ban_requests;
create policy "ban_requests decide by admin"
  on public.ban_requests for update to authenticated
  using (public.ban_requests_is_admin())
  with check (public.ban_requests_is_admin());

-- A MOD / JMD asks for a permanent ban. One pending request per player;
-- 10 a day per mod. Logged in mod_actions as 'ban_request'.
create or replace function public.ban_request_create(
  p_target_email text, p_target_uid text, p_target_name text, p_reason text, p_evidence text[],
  p_actor_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid    text := public.firebase_uid();
  v_email  text := lower(nullif(trim(replace(coalesce(p_target_email, ''), '(dot)', '.')), ''));
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_ev     text[] := array(select u from unnest(coalesce(p_evidence, '{}'::text[])) u
                              where u is not null and u ~ '^https://' and length(u) <= 500);
  v_role   text;
  v_id     bigint;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not public.is_mod_staff() then
    return jsonb_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if v_email is null then
    return jsonb_build_object('ok', false, 'reason', 'no_target');
  end if;
  if v_reason is null or length(v_reason) < 5 then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  if length(v_reason) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'too_long');
  end if;
  if cardinality(v_ev) not between 1 and 3 then
    return jsonb_build_object('ok', false, 'reason', 'need_evidence');
  end if;
  if p_target_uid is not null and p_target_uid = v_uid then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;

  perform pg_advisory_xact_lock(hashtext('ban-request:' || v_email));
  if exists (select 1 from public.ban_requests where target_email = v_email and status = 'pending') then
    return jsonb_build_object('ok', false, 'reason', 'already_pending');
  end if;
  if (select count(*) from public.ban_requests
       where actor_uid = v_uid and created_at > now() - interval '1 day') >= 10 then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  v_role := (select case when r.is_admin then 'admin' when r.is_moderator then 'moderator'
                         when r.is_baby_mod then 'baby_mod' end
               from public.user_roles r where r.uid = v_uid);

  insert into public.ban_requests (target_email, target_uid, target_name, reason, evidence_urls,
                                   actor_uid, actor_name, actor_role)
  values (v_email, nullif(p_target_uid, ''), left(p_target_name, 100), v_reason, v_ev,
          v_uid, left(p_actor_name, 100), v_role)
  returning id into v_id;

  insert into public.mod_actions (action, target_email, target_uid, target_name, reason, actor_uid,
                                  actor_name, actor_role, source, evidence_urls)
  values ('ban_request', v_email, nullif(p_target_uid, ''), left(p_target_name, 100), v_reason, v_uid,
          left(p_actor_name, 100), v_role, 'unknown', v_ev);

  return jsonb_build_object('ok', true, 'id', v_id);
end
$$;

-- Admins: pending first (oldest pending on top is not wanted: newest first
-- inside each group), 20 at a time. p_view 'pending' | 'decided' | 'all'.
create or replace function public.ban_requests_admin_list(
  p_view text default 'pending', p_before bigint default null, p_limit int default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_items jsonb;
  v_count int;
  v_last  bigint;
begin
  if not public._staff_is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_view is null or p_view not in ('pending', 'decided', 'all') then
    raise exception 'bad view' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'targetEmail', b.target_email,
           'targetUid', b.target_uid,
           'targetName', coalesce(nullif(ti.display_name, ''), b.target_name),
           'reason', b.reason,
           'evidenceUrls', to_jsonb(b.evidence_urls),
           'actorUid', b.actor_uid,
           'actorName', coalesce(nullif(ai.display_name, ''), b.actor_name),
           'actorRole', b.actor_role,
           'status', b.status,
           'decidedBy', b.decided_by,
           'decidedAt', b.decided_at,
           'decisionNote', b.decision_note,
           'at', b.created_at
         ) order by (b.status <> 'pending'), b.id desc), '[]'::jsonb),
         count(*),
         min(b.id)
    into v_items, v_count, v_last
    from (select * from public.ban_requests q
           where (p_before is null or q.id < p_before)
             and case p_view when 'pending' then q.status = 'pending'
                             when 'decided' then q.status <> 'pending'
                             else true end
           order by q.id desc
           limit v_limit) b
    left join public.user_identity_base ti on ti.uid = b.target_uid
    left join public.user_identity_base ai on ai.uid = b.actor_uid;

  return jsonb_build_object(
    'items', v_items,
    'next', case when v_count = v_limit then v_last end,
    'pending', (select count(*) from public.ban_requests where status = 'pending'));
end
$$;

-- Approve / reject a pending request. Approve is called by the app AFTER
-- it has written the permanent ban (the existing admin ban path, logged
-- with source 'ban_request'); this only records the decision.
create or replace function public.ban_request_decide(p_id bigint, p_decision text, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  if not public._staff_is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    return jsonb_build_object('ok', false, 'reason', 'bad_decision');
  end if;
  update public.ban_requests
     set status = p_decision, decided_by = public.firebase_uid(), decided_at = now(),
         decision_note = nullif(left(btrim(coalesce(p_note, '')), 300), '')
   where id = p_id and status = 'pending';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  return jsonb_build_object('ok', true);
end
$$;

-- The acting mod's own requests (newest 20), so Mod Tools can say
-- "waiting for an admin" / "approved" / "rejected: <note>".
create or replace function public.ban_requests_mine()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id, 'targetEmail', b.target_email, 'targetUid', b.target_uid, 'targetName', b.target_name,
           'status', b.status, 'decisionNote', b.decision_note, 'at', b.created_at, 'decidedAt', b.decided_at)
           order by b.id desc), '[]'::jsonb)
    from (select * from public.ban_requests
           where actor_uid = public.firebase_uid()
           order by id desc limit 20) b;
$$;

-- ---------------------------------------------------------------------
-- Mod Log "By moderator": more columns (return type changes → drop first;
-- old app builds read only the columns they know)
-- ---------------------------------------------------------------------

drop function if exists public.mod_leaderboard(int, int);
create function public.mod_leaderboard(
  p_days  int default 30,
  p_limit int default 50
) returns table (
  actor_uid          text,
  actor_name         text,
  actor_role         text,
  ban_count          bigint,
  strike_count       bigint,
  mute_count         bigint,
  unban_count        bigint,
  total_count        bigint,
  distinct_targets   bigint,
  last_action_at     timestamptz,
  warn_count         bigint,
  delete_count       bigint,
  ban_request_count  bigint,
  no_reason_count    bigint
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_days  int := greatest(1, least(coalesce(p_days, 30), 365));
  v_since timestamptz := now() - make_interval(days => v_days);
begin
  if not public.is_mod_staff() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  return query
    with agg as (
      select
        a.actor_uid,
        (array_agg(a.actor_name order by a.created_at desc)
           filter (where a.actor_name is not null))[1] as logged_name,
        (array_agg(a.actor_role order by a.created_at desc)
           filter (where a.actor_role is not null))[1] as role,
        count(*) filter (where a.action = 'ban')         ::bigint as bans,
        count(*) filter (where a.action = 'strike')      ::bigint as strikes,
        count(*) filter (where a.action = 'mute')        ::bigint as mutes,
        count(*) filter (where a.action = 'unban')       ::bigint as unbans,
        count(*)                                         ::bigint as total,
        count(distinct coalesce(a.target_email, a.target_uid)) ::bigint as targets,
        max(a.created_at) as last_at,
        count(*) filter (where a.action = 'warn')        ::bigint as warns,
        count(*) filter (where a.action = 'delete')      ::bigint as deletes,
        count(*) filter (where a.action = 'ban_request') ::bigint as requests,
        count(*) filter (where a.action in ('warn', 'mute', 'strike', 'ban')
                           and nullif(btrim(coalesce(a.reason, '')), '') is null) ::bigint as no_reason
        from public.mod_actions a
       where a.created_at >= v_since
         and a.actor_uid is not null
       group by a.actor_uid
    )
    select
      g.actor_uid,
      coalesce(nullif(i.display_name, ''), g.logged_name),
      g.role,
      g.bans, g.strikes, g.mutes, g.unbans, g.total, g.targets, g.last_at,
      g.warns, g.deletes, g.requests, g.no_reason
      from agg g
      left join public.user_identity_base i on i.uid = g.actor_uid
     order by g.total desc, g.last_at desc
     limit greatest(1, least(coalesce(p_limit, 50), 200));
end $$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------

revoke all on function public.mod_leaderboard(int, int)                                  from public, anon;
revoke all on function public.mod_steps_for_user(text, text)                             from public, anon;
revoke all on function public.ban_request_create(text, text, text, text, text[], text)   from public, anon;
revoke all on function public.ban_requests_admin_list(text, bigint, int)                 from public, anon;
revoke all on function public.ban_request_decide(bigint, text, text)                     from public, anon;
revoke all on function public.ban_requests_mine()                                        from public, anon;
grant execute on function public.mod_leaderboard(int, int)                                to authenticated;
grant execute on function public.mod_steps_for_user(text, text)                           to authenticated;
grant execute on function public.ban_request_create(text, text, text, text, text[], text) to authenticated;
grant execute on function public.ban_requests_admin_list(text, bigint, int)               to authenticated;
grant execute on function public.ban_request_decide(bigint, text, text)                   to authenticated;
grant execute on function public.ban_requests_mine()                                      to authenticated;
