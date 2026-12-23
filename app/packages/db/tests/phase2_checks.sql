\set ON_ERROR_STOP on
-- Phase 2A RLS, policy, ui_mode, and cohort privacy floor (>= 20 members) checks.
begin;

-- 1. Verify RLS policies on new Phase 2 tables and talk_stats CRUD
do $$
declare t text;
begin
  foreach t in array array['quote_kits','pitch_articles','slides_checklists'] loop
    if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_select') then
      raise exception 'missing owner select policy on %', t;
    end if;
    if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_insert') then
      raise exception 'missing owner insert policy on %', t;
    end if;
    if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_update') then
      raise exception 'missing owner update policy on %', t;
    end if;
    if not exists(select 1 from pg_policies where schemaname='public' and tablename=t and policyname=t||'_owner_delete') then
      raise exception 'missing owner delete policy on %', t;
    end if;
  end loop;
  if (select count(*) from pg_policies where schemaname='public' and tablename='talk_stats' and policyname like 'talk_stats_owner%') < 4 then
    raise exception 'talk_stats owner CRUD policies missing';
  end if;
end $$;

-- Run the cohort assertion with an admin identity; the >=100 non-admin gate is tested separately.
insert into auth.users(id,email) values ('e2a00000-0000-0000-0000-000000000003','phase2-admin@test.local') on conflict (id) do nothing;
update public.user_roles set role='admin',access='active' where user_id='e2a00000-0000-0000-0000-000000000003';
select set_config('request.jwt.claims','{"sub":"e2a00000-0000-0000-0000-000000000003","role":"authenticated"}',true);

-- 2. Behavioral test: cohort_stats_summary() strictly excludes cohorts < 20 and includes cohorts >= 20,
--    and profiles.ui_mode enforces ('guided','expert').
do $$
declare
  i int;
  uid uuid;
  tid uuid;
  ev_id uuid;
  gb_cnt int;
  us_cnt int;
begin
  insert into public.events(name, country_code, city, event_date, curator_verified)
  values ('TEDxPhase2CohortCheck', 'US', 'Austin', current_date + 60, true) returning id into ev_id;

  for i in 1..19 loop
    uid := gen_random_uuid();
    insert into auth.users(id, email) values (uid, 'p2gb'||i||'@test.local');
    update public.profiles set country_code = 'GB' where user_id = uid;
    insert into public.talks(user_id, title) values (uid, 'GB Talk '||i) returning id into tid;
    insert into public.applications(user_id, talk_id, event_id, status) values (uid, tid, ev_id, 'planned');
  end loop;

  for i in 1..20 loop
    uid := gen_random_uuid();
    insert into auth.users(id, email) values (uid, 'p2us'||i||'@test.local');
    update public.profiles set country_code = 'US' where user_id = uid;
    insert into public.talks(user_id, title) values (uid, 'US Talk '||i) returning id into tid;
    insert into public.applications(user_id, talk_id, event_id, status)
    values (uid, tid, ev_id, (case when i <= 4 then 'accepted' else 'planned' end)::public.pipeline_status);
  end loop;

  if exists(select 1 from public.cohort_stats_summary() where member_count < 20) then
    raise exception 'small cohort leaked';
  end if;
  select count(*) into gb_cnt from public.cohort_stats_summary() where cohort_key = 'GB';
  select count(*) into us_cnt from public.cohort_stats_summary() where cohort_key = 'US' and member_count = 20 and accepted_count = 4;
  if gb_cnt <> 0 then raise exception 'GB cohort (19 members) leaked'; end if;
  if us_cnt <> 1 then raise exception 'US cohort (20 members) missing or wrong counts'; end if;

  begin
    update public.profiles set ui_mode = 'invalid_mode' where user_id = uid;
    raise exception 'invalid ui_mode was accepted';
  exception when check_violation then
    null;
  end;
  raise notice 'PASS: Phase 2A RLS policies, cohort privacy floor (<20 suppressed, >=20 returned), and ui_mode check verified';
end $$;

rollback;
