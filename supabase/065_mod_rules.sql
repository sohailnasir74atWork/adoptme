-- =====================================================================
-- 065 — Mod Rules, "Report this mod", rules acceptance, mod concerns
--       (adoptme, kvtbtzhtcaanhjblyick), 2026-11-29
--
-- On top of 063b_mod_feedback.sql + 064_mod_feedback_v2.sql (applied).
--
--   report    "Report this mod" on a mod's page: 1+ rule-matching reasons
--             (unfair, rude, argued_public, abuse = misused powers,
--             private_info) + optional comment (<= 500). Stored in
--             mod_feedback as kind 'private', stars null, report = true,
--             always in the admin's Reports queue. One per player per mod
--             per 30 days (sending again replaces it). Same guard, appeal
--             and blanket marks as star ratings.
--   rules     MODs / JMDs accept the "Rules for mods" once per rules version
--             (2 = the owner's 8-rule set of 2026-11-29; the text is in the app)
--             (mod_rules_accepts). The app caches it, so this is at most one
--             read per session and none once accepted.
--   concerns  "Raise a concern" in Mod Tools: a MOD / JMD writes privately
--             to the admins (<= 1000 chars), optionally about another mod.
--             Admin-only table; 5 a day per mod.
--   fixes     MODs / JMDs can no longer send thank-you notes, star ratings
--             or reports about mods through the player form
--             (reason 'staff_author'; mod-to-mod issues go through concerns).
--             1-2 star ratings need at least one tag (reason 'need_tag').
--             Blanket now counts ratings and reports together.
--
-- Only adds: one column with a default, two tables, new functions, and
-- create-or-replace of 064 functions with the same signatures (grants stay).
-- Existing tags keep working. Run twice safely.
--
-- Cost: no realtime, no listeners, no cron. Writes only on tap; reads only
-- when a screen opens; admin lists are paged (20).
--
-- Apply (owner only): ./scripts/mod-feedback/apply065.sh
-- Test:               node scripts/mod-feedback/test065.mjs
-- =====================================================================

-- ---------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------

alter table public.mod_feedback add column if not exists report boolean not null default false;

create index if not exists mod_feedback_report_author
  on public.mod_feedback (author_uid, mod_uid, created_at desc) where kind = 'private' and report;

create table if not exists public.mod_rules_accepts (
  uid            text not null,
  rules_version  int  not null,
  accepted_at    timestamptz not null default now(),
  primary key (uid, rules_version)
);

create table if not exists public.mod_concerns (
  id          bigserial primary key,
  author_uid  text not null,
  about_uid   text,
  body        text not null check (length(body) between 1 and 1000),
  status      text not null default 'open' check (status in ('open', 'done')),
  created_at  timestamptz not null default now(),
  done_by     text,
  done_at     timestamptz
);
create index if not exists mod_concerns_author on public.mod_concerns (author_uid, created_at desc);
create index if not exists mod_concerns_open   on public.mod_concerns (id desc) where status = 'open';

alter table public.mod_rules_accepts enable row level security;
alter table public.mod_concerns      enable row level security;
revoke all on table public.mod_rules_accepts from anon, authenticated;
revoke all on table public.mod_concerns      from anon, authenticated;
revoke all on sequence public.mod_concerns_id_seq from anon, authenticated;

-- ---------------------------------------------------------------------
-- Rules (064's plus report tags, rules version, concern limits)
-- ---------------------------------------------------------------------

-- Kept in step with Code/Helper/modFeedback.js and Code/Helper/modRules.js
-- (__tests__/modFeedback.test.js and modRules.test.js read this).
create or replace function public._mfb_rules()
returns jsonb language sql immutable as $$
  select '{
    "publicTags":   ["kind", "fair", "clear", "helpful", "fast"],
    "privateTags":  ["fair", "kind", "clear", "too_strict", "rude", "abuse", "unfair", "argued_public", "private_info"],
    "negativeTags": ["too_strict", "rude", "abuse", "unfair", "argued_public", "private_info"],
    "reportTags":   ["unfair", "rude", "argued_public", "abuse", "private_info"],
    "publicMin": 10, "publicMax": 200, "privateMin": 10, "privateMax": 500,
    "maxTags": 3, "minDays": 7, "revengeDays": 30, "holdFlags": 3,
    "publicPerDay": 5, "privatePerDay": 3, "flagsPerDay": 20,
    "thankDays": 30, "rateDays": 30, "ratingsPerDay": 10,
    "blanketMods": 4, "blanketHours": 24, "summaryMin": 5,
    "tagStarsMax": 2, "reportDays": 30, "reportsPerDay": 3,
    "rulesVersion": 2, "concernMin": 10, "concernMax": 1000, "concernsPerDay": 5
  }'::jsonb;
$$;
revoke all on function public._mfb_rules() from public, anon, authenticated;

-- Blanket: the writer sent private feedback (ratings or reports) about
-- blanketMods+ different mods within blanketHours. Marks every such row in
-- the window. Returns whether it fired.
create or replace function public._mfb_mark_blanket(p_uid text)
returns boolean language plpgsql volatile set search_path = public as $$
begin
  if (select count(distinct mod_uid) from public.mod_feedback
       where author_uid = p_uid and kind = 'private' and (stars is not null or report)
         and created_at > now() - make_interval(hours => public._mfb_int('blanketHours')))
     < public._mfb_int('blanketMods') then
    return false;
  end if;
  update public.mod_feedback
     set blanket = true
   where author_uid = p_uid and kind = 'private' and (stars is not null or report) and not blanket
     and created_at > now() - make_interval(hours => public._mfb_int('blanketHours'));
  return true;
end
$$;
revoke all on function public._mfb_mark_blanket(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Players: notes, ratings (064 + staff_author / need_tag), reports (new)
-- ---------------------------------------------------------------------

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
  -- 065: mods write about mods through Raise a concern, not the player form.
  if public._mfb_is_staff(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'staff_author');
  end if;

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
  -- 065: a low rating says what went wrong.
  if p_stars <= public._mfb_int('tagStarsMax') and cardinality(v_tags) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'need_tag');
  end if;
  if v_body is not null and length(v_body) > public._mfb_int('privateMax') then
    return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('privateMax'));
  end if;

  v_guard := public._mfb_guard(p_mod, v_uid, p_device);
  if v_guard is not null then return v_guard; end if;
  if public._mfb_is_staff(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'staff_author');
  end if;

  v_appeal := public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null;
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

  return jsonb_build_object('ok', true, 'appeal', v_appeal, 'blanket', public._mfb_mark_blanket(v_uid));
end
$$;

-- Report this mod: 1+ report reasons, optional comment. Admins only; always
-- in Reports. One per player per mod per 30 days (sending again replaces
-- it and puts it back in the queue). Returns {ok, appeal, blanket, edited?}.
create or replace function public.mod_feedback_report(
  p_mod text, p_tags text[], p_body text, p_device text)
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
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;

  v_tags := array(select distinct t from unnest(coalesce(p_tags, '{}'::text[])) t where t is not null order by t);
  v_body := nullif(regexp_replace(btrim(coalesce(p_body, '')), '\n{3,}', E'\n\n', 'g'), '');
  if cardinality(v_tags) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'need_tag');
  end if;
  if exists (select 1 from unnest(v_tags) t where not (v_rules -> 'reportTags') ? t) then
    return jsonb_build_object('ok', false, 'reason', 'bad_tags');
  end if;
  if v_body is not null and length(v_body) > public._mfb_int('privateMax') then
    return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('privateMax'));
  end if;

  v_guard := public._mfb_guard(p_mod, v_uid, p_device);
  if v_guard is not null then return v_guard; end if;
  if public._mfb_is_staff(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'staff_author');
  end if;

  v_appeal := public._mfb_sanction(p_mod, v_uid, public._mfb_int('revengeDays')) is not null;

  perform pg_advisory_xact_lock(hashtext('mfb-report:' || v_uid || ':' || p_mod));
  select * into v_old from public.mod_feedback
   where author_uid = v_uid and mod_uid = p_mod and kind = 'private' and report
     and created_at > now() - make_interval(days => public._mfb_int('reportDays'))
   order by created_at desc
   limit 1
   for update;

  if found then
    update public.mod_feedback
       set tags = v_tags, body = v_body, author_device = p_device, updated_at = now(),
           appeal = v_old.appeal or v_appeal, needs_review = true, status = 'open',
           reviewed_by = null, reviewed_at = null, review_note = null
     where id = v_old.id;
    return jsonb_build_object('ok', true, 'edited', true, 'appeal', v_old.appeal or v_appeal);
  end if;

  if (select count(*) from public.mod_feedback
       where author_uid = v_uid and kind = 'private' and report
         and created_at > now() - interval '1 day') >= public._mfb_int('reportsPerDay') then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  insert into public.mod_feedback (mod_uid, author_uid, author_device, kind, tags, body,
                                   report, appeal, status, needs_review)
  values (p_mod, v_uid, p_device, 'private', v_tags, v_body, true, v_appeal, 'open', true);

  return jsonb_build_object('ok', true, 'appeal', v_appeal, 'blanket', public._mfb_mark_blanket(v_uid));
end
$$;

-- ---------------------------------------------------------------------
-- Mods: accept the rules once per version
-- ---------------------------------------------------------------------

-- {staff, version, accepted, acceptedAt} about the caller only.
create or replace function public.mod_rules_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid text := public.firebase_uid();
  v_ver int := public._mfb_int('rulesVersion');
  v_at  timestamptz;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  select accepted_at into v_at from public.mod_rules_accepts where uid = v_uid and rules_version = v_ver;
  return jsonb_build_object('staff', public._mfb_is_staff(v_uid), 'version', v_ver,
                            'accepted', v_at is not null, 'acceptedAt', v_at);
end
$$;

-- p_version must be the current one (an old app showing old rules is told
-- to update). Accepting twice keeps the first time.
create or replace function public.mod_rules_accept(p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid text := public.firebase_uid();
  v_ver int := public._mfb_int('rulesVersion');
  v_at  timestamptz;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not public._mfb_is_staff(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if p_version is distinct from v_ver then
    return jsonb_build_object('ok', false, 'reason', 'old_version', 'version', v_ver);
  end if;
  insert into public.mod_rules_accepts (uid, rules_version) values (v_uid, v_ver)
  on conflict (uid, rules_version) do nothing;
  select accepted_at into v_at from public.mod_rules_accepts where uid = v_uid and rules_version = v_ver;
  return jsonb_build_object('ok', true, 'version', v_ver, 'acceptedAt', v_at);
end
$$;

-- ---------------------------------------------------------------------
-- Mods: raise a concern (admins only read it)
-- ---------------------------------------------------------------------

create or replace function public.mod_concern_submit(p_body text, p_about text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid   text := public.firebase_uid();
  v_body  text := nullif(regexp_replace(btrim(coalesce(p_body, '')), '\n{3,}', E'\n\n', 'g'), '');
  v_about text := nullif(btrim(coalesce(p_about, '')), '');
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;
  if not public._mfb_is_staff(v_uid) then
    return jsonb_build_object('ok', false, 'reason', 'not_staff');
  end if;
  if v_body is null or length(v_body) < public._mfb_int('concernMin') then
    return jsonb_build_object('ok', false, 'reason', 'too_short', 'min', public._mfb_int('concernMin'));
  end if;
  if length(v_body) > public._mfb_int('concernMax') then
    return jsonb_build_object('ok', false, 'reason', 'too_long', 'max', public._mfb_int('concernMax'));
  end if;
  if v_about is not null then
    if v_about = v_uid then
      return jsonb_build_object('ok', false, 'reason', 'self');
    end if;
    if not public._mfb_is_staff(v_about) then
      return jsonb_build_object('ok', false, 'reason', 'about_not_staff');
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('mfb-concern:' || v_uid));
  if (select count(*) from public.mod_concerns
       where author_uid = v_uid and created_at > now() - interval '1 day') >= public._mfb_int('concernsPerDay') then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;

  insert into public.mod_concerns (author_uid, about_uid, body) values (v_uid, v_about, v_body);
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------
-- Admins
-- ---------------------------------------------------------------------

-- 064's queue; items now also carry `report`.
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
           'report', f.report,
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

-- Every sitting MOD/JMD (not admins) and when they accepted the current
-- rules (null = not yet). Not accepted first. A small fixed-size list.
create or replace function public.mod_rules_admin_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ver  int := public._mfb_int('rulesVersion');
  v_mods jsonb;
begin
  if not public._staff_is_admin() then
    raise exception 'admins only' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(row_to_json(m)::jsonb
           order by (m."acceptedAt" is not null), m.name nulls last, m.uid), '[]'::jsonb)
    into v_mods
    from (
      select r.uid,
             i.display_name as name,
             case when r.is_moderator then 'mod' else 'jmd' end as role,
             a.accepted_at as "acceptedAt"
        from public.user_roles r
        left join public.user_identity_base i on i.uid = r.uid
        left join public.mod_rules_accepts a on a.uid = r.uid and a.rules_version = v_ver
       where (r.is_moderator or r.is_baby_mod) and not r.is_admin
    ) m;
  return jsonb_build_object(
    'version', v_ver,
    'accepted', (select count(*) from jsonb_array_elements(v_mods) e where e ->> 'acceptedAt' is not null),
    'total', jsonb_array_length(v_mods),
    'mods', v_mods);
end
$$;

-- Concerns, newest first, 20 at a time. p_view 'open' | 'done' | 'all'.
create or replace function public.mod_concern_admin_list(
  p_view text default 'open', p_before bigint default null, p_limit int default 20)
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
  if p_view is null or p_view not in ('open', 'done', 'all') then
    raise exception 'bad view' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id,
           'authorUid', c.author_uid,
           'authorName', ai.display_name,
           'aboutUid', c.about_uid,
           'aboutName', bi.display_name,
           'body', c.body,
           'status', c.status,
           'at', c.created_at,
           'doneBy', c.done_by,
           'doneAt', c.done_at
         ) order by c.id desc), '[]'::jsonb),
         count(*),
         min(c.id)
    into v_items, v_count, v_last
    from (select * from public.mod_concerns q
           where (p_before is null or q.id < p_before)
             and (p_view = 'all' or q.status = p_view)
           order by q.id desc
           limit v_limit) c
    left join public.user_identity_base ai on ai.uid = c.author_uid
    left join public.user_identity_base bi on bi.uid = c.about_uid;

  return jsonb_build_object(
    'items', v_items,
    'next', case when v_count = v_limit then v_last end,
    'open', (select count(*) from public.mod_concerns where status = 'open'));
end
$$;

create or replace function public.mod_concern_admin_done(p_id bigint)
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
  update public.mod_concerns
     set status = 'done', done_by = public.firebase_uid(), done_at = now()
   where id = p_id and status = 'open';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end
$$;

-- ---------------------------------------------------------------------
-- Grants (create or replace kept the old ones; new functions need theirs)
-- ---------------------------------------------------------------------

revoke all on function public.mod_feedback_report(text, text[], text, text)  from public, anon;
revoke all on function public.mod_rules_status()                             from public, anon;
revoke all on function public.mod_rules_accept(int)                          from public, anon;
revoke all on function public.mod_concern_submit(text, text)                 from public, anon;
revoke all on function public.mod_rules_admin_list()                         from public, anon;
revoke all on function public.mod_concern_admin_list(text, bigint, int)      from public, anon;
revoke all on function public.mod_concern_admin_done(bigint)                 from public, anon;
grant execute on function public.mod_feedback_report(text, text[], text, text) to authenticated;
grant execute on function public.mod_rules_status()                            to authenticated;
grant execute on function public.mod_rules_accept(int)                         to authenticated;
grant execute on function public.mod_concern_submit(text, text)                to authenticated;
grant execute on function public.mod_rules_admin_list()                        to authenticated;
grant execute on function public.mod_concern_admin_list(text, bigint, int)     to authenticated;
grant execute on function public.mod_concern_admin_done(bigint)                to authenticated;
