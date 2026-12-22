-- Phase 2A RLS and cohort regression checks for local Supabase test harness.
begin;
do $$ declare t text; begin foreach t in array array['quote_kits','pitch_articles','slides_checklists'] loop
 if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_select') then raise exception 'missing owner select policy on %',t; end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_insert') then raise exception 'missing owner insert policy on %',t; end if;
end loop;
if (select count(*) from pg_policies where schemaname='public' and tablename='talk_stats' and policyname like 'talk_stats_owner_%') < 4 then raise exception 'talk_stats owner CRUD policies missing'; end if; end $$;
do $$ begin if exists(select 1 from public.cohort_stats_summary() where member_count < 20) then raise exception 'small cohort leaked'; end if; end $$;
rollback;
