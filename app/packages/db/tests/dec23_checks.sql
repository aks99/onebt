-- Run after migrations 0001-0022 in local Supabase/Postgres.
begin;
do $$ begin
 if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='reviews' and column_name='submission_text') then raise exception 'review columns missing'; end if;
 if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='reviews' and column_name='submitted_at') then raise exception 'review submitted_at missing'; end if;
 if not exists(select 1 from information_schema.tables where table_schema='public' and table_name='organizer_claims') then raise exception 'organizer_claims missing'; end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='reviews' and policyname='reviews_owner_select') then raise exception 'review owner policy missing'; end if;
 if not exists(select 1 from pg_policies where schemaname='public' and tablename='organizer_claims' and policyname='organizer_claims_curator_select') then raise exception 'claim curator policy missing'; end if;
 if exists(select 1 from pg_policies where schemaname='public' and tablename='organizer_claims' and roles @> array['anon']::name[]) then raise exception 'anon claim policy exists'; end if;
end $$;
-- Role-sensitive behavior is exercised by the local RLS harness identities when configured.
-- The function retains the 20 member per cohort HAVING clause and gates only non-admin calls.
do $$ declare def text; begin select pg_get_functiondef('public.cohort_stats_summary()'::regprocedure) into def; if position('>=100' in replace(def,' ',''))=0 then raise exception '100 member gate missing'; end if; if position('>=20' in replace(def,' ',''))=0 then raise exception '20 member floor missing'; end if; if position('public.is_admin()' in def)=0 then raise exception 'admin bypass missing'; end if; end $$;
rollback;
