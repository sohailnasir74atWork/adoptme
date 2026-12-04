-- 067_safe_chat_back_to_13.sql
--
-- Safe chat applies to players UNDER 13 again (063 had lowered it to 9 on
-- 2026-11-27). Owner request 2026-12-02: "update it's at 13" — staff found a
-- 10-year-old who had lost safe chat.
--
-- Only the age changes. safe_chat_required() and safe_chat_mode() (063) call
-- safe_chat_age_limit(), so the trigger and every app build follow at once.
--
-- Apply: npx supabase@2.120.0 db query --linked -f supabase/067_safe_chat_back_to_13.sql

begin;

create or replace function public.safe_chat_age_limit()
returns integer
language sql
immutable
as $$ select 13 $$;

commit;
