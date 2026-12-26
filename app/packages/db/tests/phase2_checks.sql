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

-- 3. Migration 0027: a member can insert outcomes and clip plans (the row-limit trigger used to fail on
--    both), and holds table privileges on the three 0020 tables.
do $$
declare uid uuid := gen_random_uuid(); tid uuid; t text;
begin
  insert into auth.users(id, email) values (uid, 'p2-0027@test.local');
  insert into public.talks(user_id, title) values (uid, 'Outcome talk') returning id into tid;
  perform set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.outcomes(user_id, talk_id, kind, note, consent_to_share, occurred_at) values (uid, tid, 'inquiry', 'A host wrote to me', false, current_date);
  insert into public.clip_plans(user_id, talk_id, clips) values (uid, tid, '[]'::jsonb);
  insert into public.talk_stats(talk_id, on_date, views) values (tid, current_date, 10);
  insert into public.pitch_articles(user_id, talk_id, article_title) values (uid, tid, 'Title');
  insert into public.quote_kits(user_id, talk_id) values (uid, tid);
  insert into public.slides_checklists(user_id, talk_id) values (uid, tid);
  if (select count(*) from public.outcomes where user_id = uid) <> 1 then raise exception 'member cannot read back their outcome'; end if;
  reset role;
  foreach t in array array['quote_kits','pitch_articles','slides_checklists'] loop
    if not has_table_privilege('authenticated', 'public.'||t, 'select, insert, update, delete') then raise exception 'authenticated lacks privileges on %', t; end if;
    if has_table_privilege('anon', 'public.'||t, 'select') then raise exception 'anon can read %', t; end if;
  end loop;
  raise notice 'PASS: 0027 outcomes and clip plans insert; Phase 2 table grants present';
end $$;

-- 4. Migration 0028: the server role reaches every table and view in public, including those created after 0007.
do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','p') loop
    if not has_table_privilege('service_role', 'public.'||quote_ident(t.relname), 'select') then raise exception 'service_role cannot read %', t.relname; end if;
  end loop;
  if not has_table_privilege('service_role', 'public.import_diffs', 'insert') then raise exception 'service_role cannot write import_diffs'; end if;
  if has_table_privilege('anon', 'public.import_diffs', 'select') then raise exception 'anon can read import_diffs'; end if;
  raise notice 'PASS: 0028 service_role grants cover every public table and view';
end $$;

rollback;
