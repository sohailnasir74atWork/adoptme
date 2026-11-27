-- 063_safe_chat_under_9.sql
--
-- Safe chat now applies to players UNDER 9 (was under 13). Owner request
-- 2026-11-27: "make safe chat under 9 instead of 13".
--
-- safe_chat_minor_age() (028, = 13) is ALSO the birthday privacy age: 049/050
-- use it so under-13 birthdays are never public. That must stay 13, so it is
-- left alone and safe chat gets its own age, safe_chat_age_limit() = 9.
-- Only the two chat readers change:
--   * safe_chat_required(a, b) — used by the enforce_safe_chat trigger (and so
--     by every message insert, any client).
--   * safe_chat_mode(partner)  — what the app asks to draw the chat.
-- Bodies are the live ones (read 2026-11-27) with only the age call swapped.
-- create or replace keeps the existing grants.
--
-- Apply: npx supabase@2.120.0 db query --linked -f supabase/063_safe_chat_under_9.sql
-- Undo:  re-run the two functions from 031_private_identity.sql (they use
--        safe_chat_minor_age() = 13) and drop safe_chat_age_limit().

begin;

create or replace function public.safe_chat_age_limit()
returns integer
language sql
immutable
as $$ select 9 $$;

create or replace function public.safe_chat_required(p_uid_a text, p_uid_b text)
returns boolean
language sql
stable security definer
set search_path to 'public'
as $function$
  select coalesce(
    (select bool_or(public.dob_age_years(i.date_of_birth) < public.safe_chat_age_limit())
       from public.user_identity_base i
      where i.uid in (p_uid_a, p_uid_b)),
    false);
$function$;

create or replace function public.safe_chat_mode(p_partner text)
returns text
language sql
stable security definer
set search_path to 'public'
as $function$
  with a as (
    select
      coalesce((select public.dob_age_years(b.date_of_birth) < public.safe_chat_age_limit()
                  from public.user_identity_base b
                 where b.uid = public.firebase_uid()), false) as me_minor,
      coalesce((select public.dob_age_years(b.date_of_birth) < public.safe_chat_age_limit()
                  from public.user_identity_base b
                 where b.uid = p_partner), false)             as them_minor
  )
  select case
           when public.firebase_uid() is null then null
           when me_minor and them_minor       then 'both'
           when me_minor                      then 'me'
           when them_minor                    then 'them'
         end
    from a;
$function$;

commit;
