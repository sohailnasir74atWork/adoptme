-- 068_keep_staff_group_history.sql
--
-- The daily cleanup (pg_cron job 5, retention_group_messages, 05:30 UTC)
-- keeps only the newest 300 messages per group. The two staff groups pass
-- 300 in well under a day, so night-time staff chat was lost before anyone
-- could read it. Owner request 2026-12-02: don't clean the MODs/JMDs groups.
--
-- Exempt groups:
--   group_1790780757781_6oj9vu8z2  "Mods chat"
--   group_1791706904208_gqa74a8hf  "Staff (MODs + JMDs)"
-- Every other group keeps the 300-message rule unchanged.
--
-- Cost: ~700 short text rows/day ≈ well under 1 MB/month; the app pages
-- group history (limit + cursor), so longer history does not slow loading.
--
-- Apply: npx supabase@2.120.0 db query --linked -f supabase/068_keep_staff_group_history.sql
-- Undo:  re-create the function without the "where group_id not in (...)" line.

begin;

create or replace function public.retention_group_messages()
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  delete from public.group_messages gm
   using (
     select id
       from (
         select id,
                row_number() over (
                  partition by group_id
                  order by created_at desc, id desc
                ) as rn
           from public.group_messages
          where group_id not in (
            'group_1790780757781_6oj9vu8z2',   -- Mods chat (staff)
            'group_1791706904208_gqa74a8hf'    -- Staff MODs + JMDs
          )
       ) ranked
      where ranked.rn > 300
   ) doomed
   where gm.id = doomed.id;
end;
$function$;

commit;
