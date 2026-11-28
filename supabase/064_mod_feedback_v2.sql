-- =====================================================================
-- 064 — Fair mod feedback v2 (adoptme, kvtbtzhtcaanhjblyick), 2026-11-28
--
-- On top of 063b_mod_feedback.sql (already applied). Spec:
-- Ops/features/mod-feedback-spec-2026-11-28.md. The thumbs data showed
-- mostly blanket votes, so:
--
--   public   Positive only and admin-approved. A "thank" (one tap, one per
--            player per mod per 30 days) and thank-you notes: 1-3 positive
--            tags + optional 10-200 characters. Every new or edited note is
--            held until an admin approves it.
--   private  1-5 stars + optional tags (good or bad) + optional comment
--            (<= 500). Admins only. One per player per mod per 30 days;
--            sending again inside the window replaces it.
--              appeal   this mod muted / struck / banned the writer in the
--                       last 30 days (063b's _mfb_sanction)
--              blanket  the writer rated 4+ different mods within 24 h
--            Both are marked for admins and left out of the mod's summary.
--   the mod  Sees only "★4.6 from 7 players · top: Kind, Fair" for this
--            calendar month (UTC), and only with >= 5 fair ratings.
--
-- Only adds: new columns with defaults, a thanks table, new functions, and
-- create-or-replace of 063b functions with the same signatures (grants stay).
-- 063b's "Tell an admin" private reports are replaced by star ratings in
-- the same table (kind 'private', stars set); there were none live.
-- Unreviewed visible notes (063b put notes up straight away) go back to the
-- admin queue once. Run twice safely.
--
-- Cost: no realtime. The Moderators screen still makes one call
-- (mod_feedback_summary, now with thanks), cached 10 min on the phone.
-- A mod's page is one mod_feedback_list call. Everything else is on tap.
--
-- Apply (owner only): ./scripts/mod-feedback/apply064.sh
-- Test:               node scripts/mod-feedback/test064.mjs
-- =====================================================================

-- ---------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------

alter table public.mod_feedback add column if not exists stars   smallint check (stars is null or stars between 1 and 5);
alter table public.mod_feedback add column if not exists appeal  boolean not null default false;
alter table public.mod_feedback add column if not exists blanket boolean not null default false;
-- Thank-you notes and ratings may have no text.
alter table public.mod_feedback alter column body drop not null;
-- 'pending': waiting for the admin's first look (every public note now).
alter table public.mod_feedback drop constraint if exists mod_feedback_hold_reason_check;
alter table public.mod_feedback add constraint mod_feedback_hold_reason_check
  check (hold_reason is null or hold_reason in ('pending', 'sanctioned', 'flags'));

-- Ratings: latest per writer per mod, and per mod for the month summary.
create index if not exists mod_feedback_rating_author
  on public.mod_feedback (author_uid, mod_uid, created_at desc) where kind = 'private';

create table if not exists public.mod_feedback_thanks (
  id             bigserial primary key,
  mod_uid        text not null,
  author_uid     text not null,
  author_device  text,
  created_at     timestamptz not null default now()
);
create index if not exists mod_feedback_thanks_author
  on public.mod_feedback_thanks (author_uid, mod_uid, created_at desc);
create index if not exists mod_feedback_thanks_mod
  on public.mod_feedback_thanks (mod_uid, created_at desc);

alter table public.mod_feedback_stats add column if not exists thanks int not null default 0;

alter table public.mod_feedback_thanks enable row level security;
revoke all on table public.mod_feedback_thanks from anon, authenticated;
revoke all on sequence public.mod_feedback_thanks_id_seq from anon, authenticated;

-- ---------------------------------------------------------------------
-- Rules and helpers
-- ---------------------------------------------------------------------

-- Kept in step with Code/Helper/modFeedback.js (__tests__/modFeedback.test.js
-- reads this). publicTags: thank-you notes (positive only). privateTags:
-- star ratings; negativeTags send a rating to the admin's Reports queue.
create or replace function public._mfb_rules()
returns jsonb language sql immutable as $$
  select '{
    "publicTags":   ["kind", "fair", "clear", "helpful", "fast"],
    "privateTags":  ["fair", "kind", "clear", "too_strict", "rude", "abuse", "unfair"],
    "negativeTags": ["too_strict", "rude", "abuse", "unfair"],
    "publicMin": 10, "publicMax": 200, "privateMin": 10, "privateMax": 500,
    "maxTags": 3, "minDays": 7, "revengeDays": 30, "holdFlags": 3,
    "publicPerDay": 5, "privatePerDay": 3, "flagsPerDay": 20,
    "thankDays": 30, "rateDays": 30, "ratingsPerDay": 10,
    "blanketMods": 4, "blanketHours": 24, "summaryMin": 5
  }'::jsonb;
$$;

-- Muted right now: the latest mute/unban is a mute still running.
-- Bans and strikes: 038's _staff_banned_now.
create or replace function public._mfb_blocked(p_uid text)
returns boolean language sql stable set search_path = public as $$
  select public._staff_banned_now(p_uid) or coalesce((
    select a.action = 'mute'
           and (a.is_permanent or coalesce(a.banned_until_ms, 0) > extract(epoch from now()) * 1000)
      from public.mod_actions a
     where a.action in ('mute', 'unban')
       and (a.target_uid = p_uid or a.target_email = public._staff_email(p_uid))
     order by a.created_at desc
     limit 1
  ), false);
$$;

-- Who may thank / rate / write about p_mod. null = allowed, else the reason.
create or replace function public._mfb_guard(p_mod text, p_uid text, p_device text)
returns jsonb language plpgsql stable set search_path = public as $$
begin
  if not public._squad_valid_device(p_device) then
    return jsonb_build_object('ok', false, 'reason', 'device');
  end if;
  if p_mod = p_uid
     or p_device = (select device from public.squad_codes where uid = p_mod) then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;
  if not public._mfb_is_staff(p_mod) then
    return jsonb_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if public._staff_account_days(p_uid) < public._mfb_int('minDays') then
    return jsonb_build_object('ok', false, 'reason', 'too_new', 'days', public._mfb_int('minDays'));
  end if;
  if public._mfb_blocked(p_uid) then
    return jsonb_build_object('ok', false, 'reason', 'banned');
  end if;
  return null;
end
$$;

create or replace function public._mfb_restat_thanks(p_mod text)
returns void language sql volatile set search_path = public as $$
  insert into public.mod_feedback_stats (mod_uid, thanks, updated_at)
  values (p_mod, (select count(*) from public.mod_feedback_thanks where mod_uid = p_mod), now())
  on conflict (mod_uid) do update set thanks = excluded.thanks, updated_at = excluded.updated_at;
$$;

create or replace function public._mfb_after_thanks()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public._mfb_restat_thanks(coalesce(new.mod_uid, old.mod_uid));
  return null;
end
$$;

drop trigger if exists mod_feedback_thanks_restat on public.mod_feedback_thanks;
create trigger mod_feedback_thanks_restat
  after insert or delete on public.mod_feedback_thanks
  for each row execute function public._mfb_after_thanks();

-- Ratings that count for the mod's summary this month: the latest per
-- player, no appeals, no blanket raters.
create or replace function public._mfb_month(p_mod text)
returns jsonb language sql stable set search_path = public as $$
  with r as (
    select distinct on (author_uid) author_uid, stars, tags
      from public.mod_feedback
     where mod_uid = p_mod and kind = 'private' and stars is not null
       and not appeal and not blanket
       and created_at >= (date_trunc('month', now() at time zone 'utc') at time zone 'utc')
     order by author_uid, created_at desc
  )
  select case when (select count(*) from r) >= public._mfb_int('summaryMin') then
    jsonb_build_object(
      'enough', true,
      'avg', (select round(avg(stars)::numeric, 1) from r),
      'count', (select count(*) from r),
      'top', (select coalesce(jsonb_agg(tag order by n desc, tag), '[]'::jsonb) from (
                select unnest(tags) as tag, count(*) as n from r group by 1 order by 2 desc, 1 limit 2) t))
  else jsonb_build_object('enough', false) end;
$$;

revoke all on function public._mfb_blocked(text)               from public, anon, authenticated;
revoke all on function public._mfb_guard(text, text, text)      from public, anon, authenticated;
revoke all on function public._mfb_restat_thanks(text)          from public, anon, authenticated;
revoke all on function public._mfb_after_thanks()               from public, anon, authenticated;
revoke all on function public._mfb_month(text)                  from public, anon, authenticated;
revoke all on function public._mfb_rules()                      from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Players
-- ---------------------------------------------------------------------

-- Moderators screen: { modUid: { notes, tags, thanks } } for every mod with
-- an approved note or a thank.
create or replace function public.mod_feedback_summary()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(mod_uid, jsonb_build_object('notes', notes, 'tags', tags, 'thanks', thanks)), '{}'::jsonb)
    from public.mod_feedback_stats
   where notes > 0 or thanks > 0;
$$;

-- One mod's page: 20 approved notes at a time (newest first) and the stats.
-- Signed in, page 1 also has: the caller's own note (any status), when
-- their thank runs out, their rating in the current 30-day window, whether
-- this mod acted on them recently (appeal), and for the mod themself the
-- month summary.
create or replace function public.mod_feedback_list(p_mod text, p_before bigint default null, p_limit int default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid    text := public.firebase_uid();
  v_self   boolean := v_uid is not null and v_uid = p_mod;
  v_limit  int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_items  jsonb;
  v_count  int;
  v_last   bigint;
  v_mine   jsonb;
  v_stats  jsonb;
  v_thank  timestamptz;
  v_rating jsonb;
  v_appeal boolean := false;
  v_month  jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.id,
           'tags', to_jsonb(f.tags),
           'body', f.body,
           'at', f.created_at,
           'edited', f.updated_at > f.created_at + interval '1 minute',
           'mine', v_uid is not null and f.author_uid = v_uid,
           'flagged', v_uid is not null and exists (
              select 1 from public.mod_feedback_flags g where g.feedback_id = f.id and g.uid = v_uid),
           'disputed', v_self and f.disputed_at is not null
         ) order by f.id desc), '[]'::jsonb),
         count(*),
         min(f.id)
    into v_items, v_count, v_last
    from (select * from public.mod_feedback
           where mod_uid = p_mod and kind = 'public' and status = 'visible'
             and (p_before is null or id < p_before)
           order by id desc
           limit v_limit) f;

  if v_uid is not null and p_before is null then
    select jsonb_build_object('id', id, 'tags', to_jsonb(tags), 'body', body, 'status', status, 'at', created_at)
      into v_mine
      from public.mod_feedback
     where author_uid = v_uid and mod_uid = p_mod and kind = 'public';

    select max(created_at) into v_thank
      from public.mod_feedback_thanks
     where author_uid = v_uid and mod_uid = p_mod
       and created_at > now() - make_interval(days => public._mfb_int('thankDays'));

    select jsonb_build_object('id', id, 'stars', stars, 'tags', to_jsonb(tags), 'body', body, 'at', created_at,
                              'until', created_at + make_interval(days => public._mfb_int('rateDays')))
      into v_rating
      from public.mod_feedback
     where author_uid = v_uid and mod_uid = p_mod and kind = 'private' and stars is not null
       and created_at > now() - make_interval(days => public._mfb_int('rateDays'))
     order by created_at desc
     limit 1;

    if not v_self then
      v_appeal := public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null;
    else
      v_month := public._mfb_month(v_uid);
    end if;
  end if;

  select jsonb_build_object('notes', notes, 'tags', tags, 'thanks', thanks) into v_stats
    from public.mod_feedback_stats where mod_uid = p_mod;

  return jsonb_build_object(
    'items', v_items,
    'next', case when v_count = v_limit then v_last end,
    'mine', v_mine,
    'stats', coalesce(v_stats, '{"notes": 0, "tags": {}, "thanks": 0}'::jsonb),
    'isSelf', v_self,
    'thankedUntil', v_thank + make_interval(days => public._mfb_int('thankDays')),
    'myRating', v_rating,
    'appeal', v_appeal,
    'month', v_month
  );
end
$$;

-- A mod's own month summary (for the Moderators screen card). Only ever
-- about the caller.
create or replace function public.mod_feedback_my_month()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text := public.firebase_uid();
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not public._mfb_is_staff(v_uid) then
    return jsonb_build_object('enough', false, 'staff', false);
  end if;
  return public._mfb_month(v_uid) || jsonb_build_object('staff', true);
end
$$;

-- One tap. Returns {ok, thanks, until} or {ok, already, until} or {ok: false, reason}.
create or replace function public.mod_feedback_thank(p_mod text, p_device text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid   text := public.firebase_uid();
  v_guard jsonb;
  v_last  timestamptz;
  v_days  interval := make_interval(days => public._mfb_int('thankDays'));
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  v_guard := public._mfb_guard(p_mod, v_uid, p_device);
  if v_guard is not null then return v_guard; end if;

  perform pg_advisory_xact_lock(hashtext('mfb-thank:' || v_uid || ':' || p_mod));
  select max(created_at) into v_last from public.mod_feedback_thanks
   where author_uid = v_uid and mod_uid = p_mod and created_at > now() - v_days;
  if v_last is not null then
    return jsonb_build_object('ok', true, 'already', true, 'until', v_last + v_days);
  end if;

  insert into public.mod_feedback_thanks (mod_uid, author_uid, author_device) values (p_mod, v_uid, p_device);
  return jsonb_build_object('ok', true, 'until', now() + v_days,
    'thanks', (select thanks from public.mod_feedback_stats where mod_uid = p_mod));
end
$$;

-- Write (or edit) a thank-you note. Every new or edited note waits for an
-- admin ('held'). Positive tags only; text optional (10-200 when given).
-- 'private' is no longer accepted here: use mod_feedback_rate.
create or replace function public.mod_feedback_submit(
  p_mod text, p_kind text, p_tags text[], p_body text, p_device text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid    text := public.firebase_uid();
  v_rules  jsonb := public._mfb_rules();
  v_tags   text[];
  v_body   text;
  v_guard  jsonb;
  v_old    public.mod_feedback;
  v_hold   text;
  v_id     bigint;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_kind is distinct from 'public' then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;

  v_tags := array(select distinct t from unnest(coalesce(p_tags, '{}'::text[])) t where t is not null order by t);
  v_body := nullif(regexp_replace(btrim(coalesce(p_body, '')), '\n{3,}', E'\n\n', 'g'), '');

  if cardinality(v_tags) not between 1 and public._mfb_int('maxTags')
     or exists (select 1 from unnest(v_tags) t where not (v_rules -> 'publicTags') ? t) then
    return jsonb_build_object('ok', false, 'reason', 'bad_tags');
  end if;
  if v_body is not null and length(v_body) < public._mfb_int('publicMin') then
    return jsonb_build_object('ok', false, 'reason', 'too_short', 'min', public._mfb_int('publicMin'));
  end if;
  if v_body is not null and length(v_body) > public._mfb_int('publicMax') then
    return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('publicMax'));
  end if;

  v_guard := public._mfb_guard(p_mod, v_uid, p_device);
  if v_guard is not null then return v_guard; end if;

  v_hold := case when public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null
                 then 'sanctioned' else 'pending' end;

  select * into v_old from public.mod_feedback
   where author_uid = v_uid and mod_uid = p_mod and kind = 'public'
   for update;

  if found then
    if v_old.status = 'removed' then
      return jsonb_build_object('ok', false, 'reason', 'removed');
    end if;
    update public.mod_feedback
       set tags = v_tags, body = v_body, author_device = p_device, updated_at = now(),
           status = 'held', hold_reason = v_hold, needs_review = true
     where id = v_old.id;
    return jsonb_build_object('ok', true, 'status', 'held', 'edited', true);
  end if;

  if exists (select 1 from public.mod_feedback
              where mod_uid = p_mod and kind = 'public'
                and author_device = p_device and author_uid <> v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'device_used');
  end if;
  if (select count(*) from public.mod_feedback
       where author_uid = v_uid and kind = 'public'
         and created_at > now() - interval '1 day') >= public._mfb_int('publicPerDay') then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  begin
    insert into public.mod_feedback (mod_uid, author_uid, author_device, kind, tags, body,
                                     status, hold_reason, needs_review)
    values (p_mod, v_uid, p_device, 'public', v_tags, v_body, 'held', v_hold, true)
    returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'retry');
  end;
  return jsonb_build_object('ok', true, 'status', 'held');
end
$$;

-- Private rating: 1-5 stars, optional tags, optional comment. Admins only.
-- One per player per mod per 30 days; inside the window it replaces the
-- last one. Returns {ok, appeal, edited?} or {ok: false, reason}.
create or replace function public.mod_feedback_rate(
  p_mod text, p_stars int, p_tags text[], p_body text, p_device text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid     text := public.firebase_uid();
  v_rules   jsonb := public._mfb_rules();
  v_tags    text[];
  v_body    text;
  v_guard   jsonb;
  v_old     public.mod_feedback;
  v_appeal  boolean;
  v_review  boolean;
  v_id      bigint;
  v_blanket boolean := false;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_stars is null or p_stars not between 1 and 5 then
    return jsonb_build_object('ok', false, 'reason', 'bad_stars');
  end if;

  v_tags := array(select distinct t from unnest(coalesce(p_tags, '{}'::text[])) t where t is not null order by t);
  v_body := nullif(regexp_replace(btrim(coalesce(p_body, '')), '\n{3,}', E'\n\n', 'g'), '');
  if exists (select 1 from unnest(v_tags) t where not (v_rules -> 'privateTags') ? t) then
    return jsonb_build_object('ok', false, 'reason', 'bad_tags');
  end if;
  if v_body is not null and length(v_body) > public._mfb_int('privateMax') then
    return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('privateMax'));
  end if;

  v_guard := public._mfb_guard(p_mod, v_uid, p_device);
  if v_guard is not null then return v_guard; end if;

  v_appeal := public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null;
  -- Into the admin's Reports queue: anything an admin should read.
  v_review := v_body is not null or p_stars <= 2 or v_appeal
              or exists (select 1 from unnest(v_tags) t where (v_rules -> 'negativeTags') ? t);

  perform pg_advisory_xact_lock(hashtext('mfb-rate:' || v_uid || ':' || p_mod));
  select * into v_old from public.mod_feedback
   where author_uid = v_uid and mod_uid = p_mod and kind = 'private' and stars is not null
     and created_at > now() - make_interval(days => public._mfb_int('rateDays'))
   order by created_at desc
   limit 1
   for update;

  if found then
    update public.mod_feedback
       set stars = p_stars, tags = v_tags, body = v_body, author_device = p_device, updated_at = now(),
           appeal = v_old.appeal or v_appeal,
           needs_review = v_review,
           status = case when v_review then 'open' else 'closed' end
     where id = v_old.id;
    return jsonb_build_object('ok', true, 'edited', true, 'appeal', v_old.appeal or v_appeal);
  end if;

  if (select count(*) from public.mod_feedback
       where author_uid = v_uid and kind = 'private' and stars is not null
         and created_at > now() - interval '1 day') >= public._mfb_int('ratingsPerDay') then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  insert into public.mod_feedback (mod_uid, author_uid, author_device, kind, tags, body,
                                   stars, appeal, status, needs_review)
  values (p_mod, v_uid, p_device, 'private', v_tags, v_body,
          p_stars, v_appeal, case when v_review then 'open' else 'closed' end, v_review)
  returning id into v_id;

  -- Blanket: 4+ different mods rated within 24 h. Marks this rating and the
  -- others in that window (every such window ends with an insert, so
  -- checking here catches all of them).
  if (select count(distinct mod_uid) from public.mod_feedback
       where author_uid = v_uid and kind = 'private' and stars is not null
         and created_at > now() - make_interval(hours => public._mfb_int('blanketHours')))
     >= public._mfb_int('blanketMods') then
    update public.mod_feedback
       set blanket = true
     where author_uid = v_uid and kind = 'private' and stars is not null and not blanket
       and created_at > now() - make_interval(hours => public._mfb_int('blanketHours'));
    v_blanket := true;
  end if;

  return jsonb_build_object('ok', true, 'appeal', v_appeal, 'blanket', v_blanket);
end
$$;

-- ---------------------------------------------------------------------
-- Admins (Admin Dashboard → Mod Feedback)
-- ---------------------------------------------------------------------

-- Queue sizes plus one row per sitting MOD/JMD. 30-day numbers; avgStars30,
-- ratings30 and ratingTags30 leave out appeals and blanket raters (the same
-- rule as the mod's own summary); appeal30 / blanket30 count those.
create or replace function public.mod_feedback_admin_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_mods jsonb;
begin
  if not public._staff_is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(row_to_json(m)::jsonb
           order by m."openReports" desc, m."avgStars30" asc nulls last, m.name), '[]'::jsonb)
    into v_mods
    from (
      select r.uid,
             i.display_name as name,
             case when r.is_moderator then 'mod' else 'jmd' end as role,
             coalesce(s.notes, 0) as notes,
             coalesce(s.tags, '{}'::jsonb) as tags,
             coalesce(s.thanks, 0) as thanks,
             (select count(*) from public.mod_feedback_thanks t
               where t.mod_uid = r.uid and t.created_at > now() - interval '30 days') as "thanks30",
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'public' and f.status = 'held') as held,
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'private' and f.status = 'open') as "openReports",
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'private'
                 and f.created_at > now() - interval '30 days') as "reports30",
             x.ratings30 as "ratings30",
             x.avg30 as "avgStars30",
             x.appeal30 as "appeal30",
             x.blanket30 as "blanket30",
             (select coalesce(jsonb_object_agg(tag, n), '{}'::jsonb) from (
                select unnest(f.tags) as tag, count(*) as n from public.mod_feedback f
                 where f.mod_uid = r.uid and f.kind = 'private' and f.stars is not null
                   and not f.appeal and not f.blanket
                   and f.created_at > now() - interval '30 days'
                 group by 1) tg) as "ratingTags30"
        from public.user_roles r
        left join public.user_identity_base i on i.uid = r.uid
        left join public.mod_feedback_stats s on s.mod_uid = r.uid
        cross join lateral (
          select count(*) filter (where not f.appeal and not f.blanket) as ratings30,
                 round(avg(f.stars) filter (where not f.appeal and not f.blanket)::numeric, 1) as avg30,
                 count(*) filter (where f.appeal) as appeal30,
                 count(*) filter (where f.blanket) as blanket30
            from public.mod_feedback f
           where f.mod_uid = r.uid and f.kind = 'private' and f.stars is not null
             and f.created_at > now() - interval '30 days'
        ) x
       where (r.is_moderator or r.is_baby_mod) and not r.is_admin
    ) m;

  return jsonb_build_object(
    'reports', (select count(*) from public.mod_feedback where needs_review and kind = 'private'),
    'review',  (select count(*) from public.mod_feedback where needs_review and kind = 'public'),
    'mods', v_mods
  );
end
$$;

-- Same views as 063b ('reports' = ratings to read, 'review' = every pending,
-- flagged or disputed note, 'done', 'all'); items now carry stars, appeal
-- and blanket.
create or replace function public.mod_feedback_admin_queue(
  p_view text, p_mod text default null, p_before bigint default null, p_limit int default 20)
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
  if p_view is null or p_view not in ('reports', 'review', 'done', 'all') then
    raise exception 'bad view' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', f.id,
           'kind', f.kind,
           'modUid', f.mod_uid,
           'modName', mi.display_name,
           'authorUid', f.author_uid,
           'authorName', ai.display_name,
           'tags', to_jsonb(f.tags),
           'body', f.body,
           'stars', f.stars,
           'appeal', f.appeal,
           'blanket', f.blanket,
           'status', f.status,
           'holdReason', f.hold_reason,
           'flags', (select coalesce(jsonb_object_agg(reason, n), '{}'::jsonb) from (
                       select g.reason, count(*) as n from public.mod_feedback_flags g
                        where g.feedback_id = f.id group by g.reason) x),
           'staffFlags', (select count(*) from public.mod_feedback_flags g
                           where g.feedback_id = f.id and not g.counts),
           'dispute', case when f.disputed_at is not null
                           then jsonb_build_object('reason', f.dispute_reason, 'at', f.disputed_at) end,
           'sanction', public._mfb_sanction(f.mod_uid, f.author_uid, public._mfb_int('revengeDays')),
           'needsReview', f.needs_review,
           'at', f.created_at,
           'editedAt', case when f.updated_at > f.created_at + interval '1 minute' then f.updated_at end,
           'reviewedBy', f.reviewed_by,
           'reviewedAt', f.reviewed_at,
           'reviewNote', f.review_note
         ) order by f.id desc), '[]'::jsonb),
         count(*),
         min(f.id)
    into v_items, v_count, v_last
    from (select * from public.mod_feedback q
           where (p_mod is null or q.mod_uid = p_mod)
             and (p_before is null or q.id < p_before)
             and case p_view
                   when 'reports' then q.needs_review and q.kind = 'private'
                   when 'review'  then q.needs_review and q.kind = 'public'
                   when 'done'    then q.reviewed_at is not null and not q.needs_review
                   else true
                 end
           order by q.id desc
           limit v_limit) f
    left join public.user_identity_base mi on mi.uid = f.mod_uid
    left join public.user_identity_base ai on ai.uid = f.author_uid;

  return jsonb_build_object('items', v_items, 'next', case when v_count = v_limit then v_last end);
end
$$;

-- As 063b, except 'approve' also drops any tag that is no longer a public
-- one (063b's "could improve" tags), so the public side stays positive.
create or replace function public.mod_feedback_admin_act(p_id bigint, p_action text, p_note text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  f public.mod_feedback;
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
  v_pub  jsonb := public._mfb_rules() -> 'publicTags';
begin
  if not public._staff_is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;

  select * into f from public.mod_feedback where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if f.kind = 'public' and p_action = 'approve' then
    update public.mod_feedback
       set status = 'visible', hold_reason = null, flag_count = 0, needs_review = false,
           tags = array(select t from unnest(f.tags) t where v_pub ? t order by t),
           reviewed_by = public.firebase_uid(), reviewed_at = now(), review_note = v_note
     where id = f.id;
  elsif f.kind = 'public' and p_action = 'remove' then
    update public.mod_feedback
       set status = 'removed', needs_review = false,
           reviewed_by = public.firebase_uid(), reviewed_at = now(), review_note = v_note
     where id = f.id;
  elsif f.kind = 'private' and p_action = 'close' then
    update public.mod_feedback
       set status = 'closed', needs_review = false,
           reviewed_by = public.firebase_uid(), reviewed_at = now(), review_note = v_note
     where id = f.id;
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_action');
  end if;
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------
-- Grants (create or replace kept the old ones; new functions need theirs)
-- ---------------------------------------------------------------------

revoke all on function public.mod_feedback_my_month()                              from public, anon;
revoke all on function public.mod_feedback_thank(text, text)                       from public, anon;
revoke all on function public.mod_feedback_rate(text, int, text[], text, text)     from public, anon;
grant execute on function public.mod_feedback_my_month()                           to authenticated;
grant execute on function public.mod_feedback_thank(text, text)                    to authenticated;
grant execute on function public.mod_feedback_rate(text, int, text[], text, text)  to authenticated;

-- ---------------------------------------------------------------------
-- One-time: notes 063b put up without a review go to the admin first.
-- (Once approved they have reviewed_at, so a second run leaves them.)
-- ---------------------------------------------------------------------
update public.mod_feedback
   set status = 'held', hold_reason = 'pending', needs_review = true
 where kind = 'public' and status = 'visible' and reviewed_at is null;

-- Ratings that need no admin action are kept a year, then deleted.
select cron.schedule(
  'mod-feedback-ratings-retention',
  '53 4 * * *',
  $$ delete from public.mod_feedback
      where kind = 'private' and not needs_review and created_at < now() - interval '365 days'; $$
)
where not exists (select 1 from cron.job where jobname = 'mod-feedback-ratings-retention');
