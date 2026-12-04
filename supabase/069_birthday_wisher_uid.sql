-- 069_birthday_wisher_uid.sql (2026-12-03) — port of Blox supabase/066.
--
-- get_my_birthday(): each wish in `wishes` also carries the sender's `uid`
-- (birthday_wishes.from_uid), so the birthday player can open a private chat
-- with a wisher from the "Wishes for you" card (Code/Birthdays/BirthdaysScreen.jsx).
--
-- Cost: none in reads (from_uid is in the row already read; ~30 bytes per
-- wish, ≤ 50). Body = the live definition read 2026-12-03 (md5
-- 935f67946ca817a7f62a82a30b2e84e2, same as Blox's before its 066) + one key.
-- CREATE OR REPLACE keeps the grants. Older app builds ignore the extra key.
-- birthday_home (056) wraps get_my_birthday, so it carries the uid too.
--
-- Apply: npx -y supabase@2.120.0 db query --linked -f supabase/069_birthday_wisher_uid.sql

CREATE OR REPLACE FUNCTION public.get_my_birthday()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid    text := public.firebase_uid();
  v_dob    text;
  v_md     int[];
  v_minor  boolean;
  p        public.birthday_prefs;
  v_near   date;
  v_year   int;
  v_gift   int;
  v_opened boolean := false;
  v_count  int := 0;
  v_wishes jsonb := '[]'::jsonb;
  v_can_edit boolean;
begin
  if v_uid is null then
    raise exception 'sign in required' using errcode = '42501';
  end if;

  v_can_edit := not exists (select 1 from public.birthday_edits where uid = v_uid);
  select date_of_birth into v_dob from public.user_identity_base where uid = v_uid;
  v_md := public._birthday_md(v_dob);
  if v_md is null then
    return jsonb_build_object('month', null, 'day', null, 'show', false, 'asked', false, 'minor', false,
      'giftReady', false, 'giftOpened', false, 'wishCount', 0, 'wishes', '[]'::jsonb, 'canEdit', false);
  end if;

  v_minor := coalesce(public.dob_age_years(v_dob) < public.safe_chat_minor_age(), false);
  select * into p from public.birthday_prefs where uid = v_uid;

  v_near := public._birthday_near(v_md[1], v_md[2], public._birthday_today());
  if v_near is not null then
    v_year := extract(year from v_near)::int;
    v_opened := exists (select 1 from public.birthday_gifts where uid = v_uid and year = v_year);
    select count(*) into v_count from public.birthday_wishes where to_uid = v_uid and year = v_year;
    select coalesce(jsonb_agg(jsonb_build_object('uid', w.from_uid, 'name', coalesce(i.display_name, 'Player'), 'avatar', i.avatar,
                                                 'template', w.template) order by w.created_at desc), '[]'::jsonb)
      into v_wishes
      from (select * from public.birthday_wishes
             where to_uid = v_uid and year = v_year
             order by created_at desc limit 50) w
      left join public.user_identity_base i on i.uid = w.from_uid;
  end if;
  v_gift := public._birthday_gift_year(v_uid);

  return jsonb_build_object(
    'month', v_md[1], 'day', v_md[2],
    'show', coalesce(p.show_public, true) and not v_minor,            -- 050: on by default
    'asked', p.asked_at is not null,
    'minor', v_minor,
    'giftReady', v_gift is not null and not exists (select 1 from public.birthday_gifts where uid = v_uid and year = v_gift),
    'giftOpened', v_opened,
    'wishCount', v_count,
    'wishes', v_wishes,
    'canEdit', v_can_edit                                              -- 050
  );
end;
$function$
;
