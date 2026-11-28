-- =====================================================================
-- 063b — ALREADY APPLIED to adoptme-chat (kvtbtzhtcaanhjblyick) in 2026-11
-- under the name 063_mod_feedback.sql. Renamed 063b on 2026-11-28 because
-- the repo already has 063_safe_chat_under_9.sql. Content unchanged; do NOT
-- edit it. Changes go in 064_mod_feedback_v2.sql (and later files).
-- =====================================================================
-- 063 — Mod feedback notes (adoptme, kvtbtzhtcaanhjblyick), 2026-11-01
--
-- Replaces the public thumbs up/down and "% positive" on the Moderators
-- screen (RTDB mod_votes_*, functions/modVoteTally.js) with written,
-- anonymous feedback. A MOD suggested it on 2026-10-30: a percentage
-- punishes mods for enforcing rules, while notes let players say how a
-- mod treats people and the admin keeps the final say.
--
-- Two kinds of note about a MOD or JMD:
--   public   Anyone can read it; it never shows who wrote it. 1-3 tags
--            (five compliments, two "could improve") plus text. One per
--            player per mod: writing again edits it.
--   private  A report only admins read (abuse of power, unfair, rude ...).
--
-- The author is stored and only admins see it, so trolling can be traced.
-- The players' screen says so.
--
-- Guards (all here; the phone only calls these functions):
--   - signed in, account 7+ days old, not banned, not about yourself (or
--     from the mod's own phone), and the target is a MOD/JMD right now
--   - one public note per phone per mod, so alt accounts can't pile on
--   - limits: 5 new public notes, 3 private reports (1 per mod), 20 flags
--     per day
--   - revenge check: a public note from a player this mod muted, struck or
--     banned in the last 30 days waits for an admin ('held'). Admins see
--     that action next to every note and report.
--   - flags: 3 flags from non-staff players hold a note for an admin.
--     Staff flags are kept but don't count, so staff can't close ranks.
--   - the mod can dispute a note about them, with a reason. It goes to the
--     admin and stays up until the admin decides; mods can't remove notes
--     about themselves.
--
-- Cost: no realtime and no Firebase. The Moderators screen makes one call
-- (mod_feedback_summary), served from a small per-mod stats row that a
-- trigger keeps current and the phone caches for 10 min. A mod's page
-- reads 20 notes at a time. Writes are rare.
-- =====================================================================

create table if not exists public.mod_feedback (
  id              bigserial primary key,
  mod_uid         text not null,
  author_uid      text not null,
  author_device   text,
  kind            text not null check (kind in ('public', 'private')),
  tags            text[] not null default '{}',
  body            text not null check (length(body) between 1 and 600),
  status          text not null,
  hold_reason     text check (hold_reason is null or hold_reason in ('sanctioned', 'flags')),
  flag_count      int  not null default 0,          -- flags since the last admin review that count
  dispute_reason  text check (dispute_reason is null or length(dispute_reason) <= 300),
  disputed_at     timestamptz,
  needs_review    boolean not null default false,   -- in the admin queue
  reviewed_by     text,
  reviewed_at     timestamptz,
  review_note     text check (review_note is null or length(review_note) <= 300),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((kind = 'public'  and status in ('visible', 'held', 'removed'))
      or (kind = 'private' and status in ('open', 'closed')))
);
-- One public note per player per mod (writing again edits it).
create unique index if not exists mod_feedback_one_public
  on public.mod_feedback (author_uid, mod_uid) where kind = 'public';
create index if not exists mod_feedback_mod_visible
  on public.mod_feedback (mod_uid, id desc) where kind = 'public' and status = 'visible';
create index if not exists mod_feedback_author
  on public.mod_feedback (author_uid, created_at desc);
create index if not exists mod_feedback_device
  on public.mod_feedback (mod_uid, author_device) where kind = 'public';
create index if not exists mod_feedback_queue
  on public.mod_feedback (id desc) where needs_review;
create index if not exists mod_feedback_mod_private
  on public.mod_feedback (mod_uid, created_at desc) where kind = 'private';

create table if not exists public.mod_feedback_flags (
  feedback_id  bigint not null references public.mod_feedback (id) on delete cascade,
  uid          text not null,
  reason       text not null check (reason in ('untrue', 'abusive', 'personal', 'spam')),
  counts       boolean not null,                    -- false: staff or admin flag
  created_at   timestamptz not null default now(),
  primary key (feedback_id, uid)
);
create index if not exists mod_feedback_flags_uid on public.mod_feedback_flags (uid, created_at desc);

-- Read model for the Moderators screen: visible public notes per mod and
-- how often each tag was picked. Written only by the trigger below.
create table if not exists public.mod_feedback_stats (
  mod_uid     text primary key,
  notes       int not null default 0,
  tags        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now()
);

alter table public.mod_feedback       enable row level security;
alter table public.mod_feedback_flags enable row level security;
alter table public.mod_feedback_stats enable row level security;
revoke all on table public.mod_feedback       from anon, authenticated;
revoke all on table public.mod_feedback_flags from anon, authenticated;
revoke all on table public.mod_feedback_stats from anon, authenticated;
revoke all on sequence public.mod_feedback_id_seq from anon, authenticated;

-- ---------------------------------------------------------------------
-- helpers
-- ---------------------------------------------------------------------

-- Kept in step with PUBLIC_TAGS / PRIVATE_TAGS in Code/Helper/modFeedback.js.
create or replace function public._mfb_rules()
returns jsonb language sql immutable as $$
  select '{
    "publicTags":  ["kind", "fair", "clear", "helpful", "fast", "too_strict", "too_lenient"],
    "privateTags": ["abuse", "unfair", "rude", "ignores", "scam", "other"],
    "publicMin": 10, "publicMax": 300, "privateMin": 10, "privateMax": 500,
    "maxTags": 3, "minDays": 7, "revengeDays": 30, "holdFlags": 3,
    "publicPerDay": 5, "privatePerDay": 3, "flagsPerDay": 20
  }'::jsonb;
$$;

create or replace function public._mfb_int(p_key text)
returns int language sql immutable as $$
  select (public._mfb_rules() ->> p_key)::int;
$$;

create or replace function public._mfb_is_staff(p_uid text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.user_roles
                  where uid = p_uid and (is_moderator or is_baby_mod));
$$;

-- This mod's latest mute / strike / ban on this player in the last p_days,
-- or null. mod_actions keys bans by email and often has no uid.
create or replace function public._mfb_sanction(p_mod text, p_author text, p_days int)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('action', a.action, 'reason', a.reason, 'at', a.created_at)
    from public.mod_actions a
   where a.actor_uid = p_mod
     and a.action in ('mute', 'strike', 'ban')
     and a.created_at >= now() - make_interval(days => p_days)
     and (a.target_uid = p_author or a.target_email = public._staff_email(p_author))
   order by a.created_at desc
   limit 1;
$$;

create or replace function public._mfb_restat(p_mod text)
returns void language sql volatile set search_path = public as $$
  insert into public.mod_feedback_stats (mod_uid, notes, tags, updated_at)
  select p_mod,
         (select count(*) from public.mod_feedback
           where mod_uid = p_mod and kind = 'public' and status = 'visible'),
         coalesce((select jsonb_object_agg(tag, n) from (
                     select unnest(tags) as tag, count(*) as n
                       from public.mod_feedback
                      where mod_uid = p_mod and kind = 'public' and status = 'visible'
                      group by 1) t), '{}'::jsonb),
         now()
  on conflict (mod_uid) do update
     set notes = excluded.notes, tags = excluded.tags, updated_at = excluded.updated_at;
$$;

create or replace function public._mfb_after_change()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if old.kind = 'public' then perform public._mfb_restat(old.mod_uid); end if;
    return null;
  end if;
  if new.kind <> 'public' then return null; end if;
  -- Flags, disputes and review stamps don't change what the screen shows.
  if tg_op = 'UPDATE' and old.status = new.status and old.tags = new.tags then
    return null;
  end if;
  perform public._mfb_restat(new.mod_uid);
  return null;
end
$$;

drop trigger if exists mod_feedback_restat on public.mod_feedback;
create trigger mod_feedback_restat
  after insert or update or delete on public.mod_feedback
  for each row execute function public._mfb_after_change();

revoke all on function public._mfb_rules()                     from public, anon, authenticated;
revoke all on function public._mfb_int(text)                   from public, anon, authenticated;
revoke all on function public._mfb_is_staff(text)              from public, anon, authenticated;
revoke all on function public._mfb_sanction(text, text, int)   from public, anon, authenticated;
revoke all on function public._mfb_restat(text)                from public, anon, authenticated;
revoke all on function public._mfb_after_change()              from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Players
-- ---------------------------------------------------------------------

-- Moderators screen: { modUid: { notes, tags: { tag: count } } } for every
-- mod with at least one visible note.
create or replace function public.mod_feedback_summary()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(mod_uid, jsonb_build_object('notes', notes, 'tags', tags)), '{}'::jsonb)
    from public.mod_feedback_stats
   where notes > 0;
$$;

-- One mod's page: 20 visible public notes at a time (newest first), plus
-- the caller's own note whatever its status, and the mod's tag counts.
-- The mod reading their own page also sees which notes they disputed.
create or replace function public.mod_feedback_list(p_mod text, p_before bigint default null, p_limit int default 20)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid   text := public.firebase_uid();
  v_self  boolean := v_uid is not null and v_uid = p_mod;
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_items jsonb;
  v_count int;
  v_last  bigint;
  v_mine  jsonb;
  v_stats jsonb;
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
  end if;

  select jsonb_build_object('notes', notes, 'tags', tags) into v_stats
    from public.mod_feedback_stats where mod_uid = p_mod;

  return jsonb_build_object(
    'items', v_items,
    'next', case when v_count = v_limit then v_last end,
    'mine', v_mine,
    'stats', coalesce(v_stats, '{"notes": 0, "tags": {}}'::jsonb),
    'isSelf', v_self
  );
end
$$;

-- Write (or edit) a public note, or send a private report.
-- Returns {ok, status} or {ok: false, reason}.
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
  v_old    public.mod_feedback;
  v_hold   boolean;
  v_status text;
  v_id     bigint;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('public', 'private') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;

  v_tags := array(select distinct t from unnest(coalesce(p_tags, '{}'::text[])) t where t is not null order by t);
  v_body := regexp_replace(btrim(coalesce(p_body, '')), '\n{3,}', E'\n\n', 'g');

  if p_kind = 'public' then
    if cardinality(v_tags) not between 1 and public._mfb_int('maxTags')
       or exists (select 1 from unnest(v_tags) t
                   where not (v_rules -> 'publicTags') ? t) then
      return jsonb_build_object('ok', false, 'reason', 'bad_tags');
    end if;
    if length(v_body) < public._mfb_int('publicMin') then
      return jsonb_build_object('ok', false, 'reason', 'too_short', 'min', public._mfb_int('publicMin'));
    end if;
    if length(v_body) > public._mfb_int('publicMax') then
      return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('publicMax'));
    end if;
  else
    if cardinality(v_tags) <> 1 or not (v_rules -> 'privateTags') ? v_tags[1] then
      return jsonb_build_object('ok', false, 'reason', 'bad_tags');
    end if;
    if length(v_body) < public._mfb_int('privateMin') then
      return jsonb_build_object('ok', false, 'reason', 'too_short', 'min', public._mfb_int('privateMin'));
    end if;
    if length(v_body) > public._mfb_int('privateMax') then
      return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('privateMax'));
    end if;
  end if;

  if not public._squad_valid_device(p_device) then
    return jsonb_build_object('ok', false, 'reason', 'device');
  end if;
  if p_mod = v_uid
     or p_device = (select device from public.squad_codes where uid = p_mod) then
    return jsonb_build_object('ok', false, 'reason', 'self');
  end if;
  if not public._mfb_is_staff(p_mod) then
    return jsonb_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if public._staff_account_days(v_uid) < public._mfb_int('minDays') then
    return jsonb_build_object('ok', false, 'reason', 'too_new', 'days', public._mfb_int('minDays'));
  end if;
  if public._staff_banned_now(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'banned');
  end if;

  -- Private report: straight to the admin inbox.
  if p_kind = 'private' then
    if (select count(*) from public.mod_feedback
         where author_uid = v_uid and kind = 'private'
           and created_at > now() - interval '1 day') >= public._mfb_int('privatePerDay') then
      return jsonb_build_object('ok', false, 'reason', 'limit');
    end if;
    if exists (select 1 from public.mod_feedback
                where author_uid = v_uid and mod_uid = p_mod and kind = 'private'
                  and created_at > now() - interval '1 day') then
      return jsonb_build_object('ok', false, 'reason', 'limit_mod');
    end if;
    insert into public.mod_feedback (mod_uid, author_uid, author_device, kind, tags, body, status, needs_review)
    values (p_mod, v_uid, p_device, 'private', v_tags, v_body, 'open', true);
    return jsonb_build_object('ok', true, 'status', 'open');
  end if;

  -- Public note: new, or an edit of the one this player already wrote.
  v_hold := public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null;

  select * into v_old from public.mod_feedback
   where author_uid = v_uid and mod_uid = p_mod and kind = 'public'
   for update;

  if found then
    if v_old.status = 'removed' then
      return jsonb_build_object('ok', false, 'reason', 'removed');
    end if;
    v_status := case when v_old.status = 'held' or v_hold then 'held' else 'visible' end;
    update public.mod_feedback
       set tags = v_tags, body = v_body, author_device = p_device, updated_at = now(),
           status = v_status,
           hold_reason = case when v_old.status = 'held' then v_old.hold_reason
                              when v_hold then 'sanctioned' end,
           needs_review = needs_review or v_status = 'held'
     where id = v_old.id;
    return jsonb_build_object('ok', true, 'status', v_status, 'edited', true);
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

  v_status := case when v_hold then 'held' else 'visible' end;
  begin
    insert into public.mod_feedback (mod_uid, author_uid, author_device, kind, tags, body,
                                     status, hold_reason, needs_review)
    values (p_mod, v_uid, p_device, 'public', v_tags, v_body,
            v_status, case when v_hold then 'sanctioned' end, v_hold)
    returning id into v_id;
  exception when unique_violation then
    -- The same player sending twice at once; the first one won.
    return jsonb_build_object('ok', false, 'reason', 'retry');
  end;
  return jsonb_build_object('ok', true, 'status', v_status);
end
$$;

-- Flag a public note (any player), or dispute it (the mod it is about).
-- A dispute needs a reason and leaves the note up until an admin decides.
create or replace function public.mod_feedback_flag(p_id bigint, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid    text := public.firebase_uid();
  f        public.mod_feedback;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_counts boolean;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;

  select * into f from public.mod_feedback
   where id = p_id and kind = 'public' and status = 'visible'
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if f.author_uid = v_uid then
    return jsonb_build_object('ok', false, 'reason', 'own');
  end if;

  if f.mod_uid = v_uid then
    if length(v_reason) not between 5 and 300 then
      return jsonb_build_object('ok', false, 'reason', 'bad_reason');
    end if;
    update public.mod_feedback
       set dispute_reason = v_reason, disputed_at = now(), needs_review = true
     where id = f.id;
    return jsonb_build_object('ok', true, 'disputed', true);
  end if;

  if v_reason not in ('untrue', 'abusive', 'personal', 'spam') then
    return jsonb_build_object('ok', false, 'reason', 'bad_reason');
  end if;
  if public._staff_account_days(v_uid) < public._mfb_int('minDays') then
    return jsonb_build_object('ok', false, 'reason', 'too_new', 'days', public._mfb_int('minDays'));
  end if;
  if public._staff_banned_now(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'banned');
  end if;
  if (select count(*) from public.mod_feedback_flags
       where uid = v_uid and created_at > now() - interval '1 day') >= public._mfb_int('flagsPerDay') then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  v_counts := not (public._mfb_is_staff(v_uid) or public._staff_is_admin());
  insert into public.mod_feedback_flags (feedback_id, uid, reason, counts)
  values (f.id, v_uid, v_reason, v_counts)
  on conflict (feedback_id, uid) do nothing;
  if not found then
    return jsonb_build_object('ok', true, 'already', true);
  end if;

  update public.mod_feedback
     set needs_review = true,
         flag_count   = flag_count + case when v_counts then 1 else 0 end,
         status       = case when v_counts and flag_count + 1 >= public._mfb_int('holdFlags')
                             then 'held' else status end,
         hold_reason  = case when v_counts and flag_count + 1 >= public._mfb_int('holdFlags')
                             then 'flags' else hold_reason end
   where id = f.id;
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------
-- Admins (Admin Dashboard → Mod Feedback)
-- ---------------------------------------------------------------------

-- Queue sizes plus one row per sitting MOD/JMD: public notes and tags, held
-- notes, open reports and reports in the last 30 days. This is the private
-- scorecard; players never see the report numbers.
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

  select coalesce(jsonb_agg(row_to_json(m)::jsonb order by m."reports30" desc, m."openReports" desc, m.notes desc), '[]'::jsonb)
    into v_mods
    from (
      select r.uid,
             i.display_name as name,
             case when r.is_moderator then 'mod' else 'jmd' end as role,
             coalesce(s.notes, 0) as notes,
             coalesce(s.tags, '{}'::jsonb) as tags,
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'public' and f.status = 'held') as held,
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'private' and f.status = 'open') as "openReports",
             (select count(*) from public.mod_feedback f
               where f.mod_uid = r.uid and f.kind = 'private'
                 and f.created_at > now() - interval '30 days') as "reports30"
        from public.user_roles r
        left join public.user_identity_base i on i.uid = r.uid
        left join public.mod_feedback_stats s on s.mod_uid = r.uid
       where (r.is_moderator or r.is_baby_mod) and not r.is_admin
    ) m;

  return jsonb_build_object(
    'reports', (select count(*) from public.mod_feedback where needs_review and kind = 'private'),
    'review',  (select count(*) from public.mod_feedback where needs_review and kind = 'public'),
    'mods', v_mods
  );
end
$$;

-- p_view: 'reports' (open private reports), 'review' (held, flagged or
-- disputed public notes), 'done' (handled by an admin), 'all' (everything,
-- newest first; use with p_mod). p_mod narrows any view to one mod.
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

-- 'approve' keeps (or puts back) a public note and clears its flags;
-- 'remove' takes it down for good (the author can't post another about
-- that mod); 'close' files a private report. p_note is kept for the record.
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

revoke all on function public.mod_feedback_summary()                                from public;
revoke all on function public.mod_feedback_list(text, bigint, int)                  from public;
-- Supabase grants new functions to anon by default; writes and admin calls
-- need a signed-in player (they also check inside).
revoke all on function public.mod_feedback_submit(text, text, text[], text, text)   from public, anon;
revoke all on function public.mod_feedback_flag(bigint, text)                       from public, anon;
revoke all on function public.mod_feedback_admin_overview()                         from public, anon;
revoke all on function public.mod_feedback_admin_queue(text, text, bigint, int)     from public, anon;
revoke all on function public.mod_feedback_admin_act(bigint, text, text)            from public, anon;

grant execute on function public.mod_feedback_summary()                              to anon, authenticated;
grant execute on function public.mod_feedback_list(text, bigint, int)                to anon, authenticated;
grant execute on function public.mod_feedback_submit(text, text, text[], text, text) to authenticated;
grant execute on function public.mod_feedback_flag(bigint, text)                     to authenticated;
grant execute on function public.mod_feedback_admin_overview()                       to authenticated;
grant execute on function public.mod_feedback_admin_queue(text, text, bigint, int)   to authenticated;
grant execute on function public.mod_feedback_admin_act(bigint, text, text)          to authenticated;

-- Handled reports and removed notes are kept 180 days, then deleted
-- (their flags go with them).
select cron.schedule(
  'mod-feedback-retention',
  '47 4 * * *',
  $$ delete from public.mod_feedback
      where status in ('closed', 'removed') and reviewed_at < now() - interval '180 days'; $$
)
where not exists (select 1 from cron.job where jobname = 'mod-feedback-retention');
