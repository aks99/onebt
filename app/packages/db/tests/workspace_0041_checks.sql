-- Migration 0041, the database part of the five-stage workspace and the six speaker brand features, with the access rule
-- of 0042 (who the brand tools are for). Run after every migration, and after
-- rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

-- Users: 1 paid (owns the seeded rows), 2 paid (the other member), 3 free, 4 lapsed plan, 5 paused, 6 removed, 7 admin,
-- 8 paid with an empty talk, 9 paid (own writes), 10 paid (limits and pruning), 11 free plan inside its trial,
-- 12 paid plan that is paused, 13 lapsed plan with an access extension, 14 the same with no end date on a free plan,
-- 15 an extension that has run out, 16 paused plan with an extension, 17 lapsed plan with a pause date left behind and an
-- extension, 18 paused account and 19 removed account, each with an extension, 20 trial with an extension.
create or replace function tests.u41(n int) returns uuid language sql as $$ select ('a0410000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create or replace function tests.t41(n int) returns uuid language sql as $$ select ('a0411000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into auth.users (id, email) select tests.u41(n), 'a41-' || n || '@test.local' from generate_series(1, 20) n;
insert into public.talks (id, user_id, title, stage) select tests.t41(n), tests.u41(n), 'A41 talk ' || n, 'apply' from generate_series(1, 20) n;
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() + interval '90 days'
  where user_id in (select tests.u41(n) from unnest(array[1, 2, 5, 6, 8, 9, 10, 12]) n);
update public.memberships set trial_ends_at = now() - interval '1 day' where user_id = tests.u41(3);
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() - interval '2 days' where user_id = tests.u41(4);
update public.user_roles set role = 'admin' where user_id = tests.u41(7);
update public.memberships set plan = 'spark', trial_ends_at = now() + interval '3 days' where user_id = tests.u41(11);
update public.memberships set paused_until = now() + interval '30 days' where user_id = tests.u41(12);
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() - interval '2 days',
  extension_active = true, extension_until = now() + interval '30 days' where user_id in (select tests.u41(n) from unnest(array[13, 17, 18, 19]) n);
update public.memberships set trial_ends_at = now() - interval '1 day', extension_active = true, extension_until = null where user_id = tests.u41(14);
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() - interval '2 days',
  extension_active = true, extension_until = now() - interval '1 minute' where user_id = tests.u41(15);
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() + interval '90 days',
  paused_until = now() + interval '30 days', extension_active = true, extension_until = now() + interval '30 days' where user_id = tests.u41(16);
update public.memberships set paused_until = now() + interval '30 days' where user_id = tests.u41(17);
update public.memberships set plan = 'spark', trial_ends_at = now() + interval '3 days', extension_active = true, extension_until = now() + interval '30 days' where user_id = tests.u41(20);
update public.user_roles set access = 'paused' where user_id = tests.u41(18);
update public.user_roles set access = 'removed' where user_id = tests.u41(19);

create or replace function tests.err41(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return null; exception when others then return sqlerrm; end $$;
create or replace function tests.rows41(p_sql text) returns int language plpgsql as $$
declare n int; begin execute p_sql; get diagnostics n = row_count; return n; exception when others then return -1; end $$;
create or replace function tests.cnt41(p_tbl text, p_talk uuid) returns int language plpgsql as $$
declare n int; begin execute format('select count(*) from public.%I where talk_id = %L', p_tbl, p_talk) into n; return n; exception when others then return -1; end $$;
-- One valid row for each table. n picks the key where a talk can hold several rows.
create or replace function tests.ins41(p_tbl text, p_user uuid, p_talk uuid, n int default 1) returns text language sql as $$
  select case p_tbl
    when 'talk_sentences' then format('insert into public.talk_sentences (talk_id, user_id, key) values (%L, %L, %L)', p_talk, p_user, (array['promise','divergent','party','thesis','hook','bio'])[n])
    when 'audience_avatars' then format('insert into public.audience_avatars (talk_id, user_id) values (%L, %L)', p_talk, p_user)
    when 'whats_new_items' then format('insert into public.whats_new_items (talk_id, user_id, body) values (%L, %L, %L)', p_talk, p_user, 'news ' || n)
    when 'readiness_scorecards' then format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%L, %L, %L, 50, %L, %L, %L)', p_talk, p_user, 'rules', 'hook_clarity', jsonb_build_array(1,2,3,4,5,6,7,8), 'h' || n)
    when 'visibility_checks' then format('insert into public.visibility_checks (talk_id, user_id) values (%L, %L)', p_talk, p_user)
    when 'stage_plans' then format('insert into public.stage_plans (talk_id, user_id, status, anchor_dimension, anchor_source, weeks) values (%L, %L, %L, %L, %L, %L)', p_talk, p_user, case when n = 1 then 'active' else 'archived' end, 'hook_clarity', 'member', jsonb_build_array(1,2,3,4))
    when 'workspace_checklists' then format('insert into public.workspace_checklists (talk_id, user_id, key) values (%L, %L, %L)', p_talk, p_user, 'before_pitch')
    when 'field_versions' then format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%L, %L, %L, %L, %L)', p_talk, p_user, 'sentence.hook', 'v' || n, 'member')
    when 'workspace_step_marks' then format('insert into public.workspace_step_marks (talk_id, user_id, step_key) values (%L, %L, %L)', p_talk, p_user, 'events')
  end $$;
create or replace function tests.upd41(p_tbl text) returns text language sql as $$
  select case p_tbl
    when 'talk_sentences' then 'sentence = ''changed'''
    when 'audience_avatars' then 'notes = ''changed'''
    when 'whats_new_items' then 'body = ''changed'''
    when 'visibility_checks' then 'score = 5'
    when 'stage_plans' then 'where_start = ''changed'''
    when 'workspace_checklists' then 'runs = 1'
    when 'workspace_step_marks' then 'skipped_at = now()'
  end $$;

-- ---------------------------------------------------------------------------------------------------
-- Seed, as the table owner: rows for users 1 and 3 to 6 in every table.
-- ---------------------------------------------------------------------------------------------------
do $$
declare t text; u int;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
    foreach u in array array[1, 3, 4, 5, 6] loop
      execute tests.ins41(t, tests.u41(u), tests.t41(u), 1);
    end loop;
  end loop;
  -- user 1: the facts
  update public.talk_sentences set complete = true where talk_id = tests.t41(1);
  insert into public.talk_sentences (talk_id, user_id, key) values (tests.t41(1), tests.u41(1), 'hook');
  update public.audience_avatars set profile = '{"who": "organizer"}' where talk_id = tests.t41(1);
  update public.visibility_checks set score = 77 where talk_id = tests.t41(1);
  insert into public.story_bank (talk_id, user_id, title, moment, story_type) values
    (tests.t41(1), tests.u41(1), 'Title', 'A moment', 'origin'), (tests.t41(1), tests.u41(1), 'Title two', 'Another', 'origin'),
    (tests.t41(1), tests.u41(1), 'Title', '', 'proof'), (tests.t41(1), tests.u41(1), 'Plain', 'Plain', null);
end $$;
update public.user_roles set access = 'paused' where user_id = tests.u41(5);
update public.user_roles set access = 'removed' where user_id = tests.u41(6);

select tests.check('A41 shape: RLS is enabled and forced on all nine tables',
  (select count(*) = 9 and bool_and(relrowsecurity and relforcerowsecurity) from pg_class where relnamespace = 'public'::regnamespace
    and relname in ('talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks')));
select tests.check('A41 shape: anon holds no privilege on any of the nine tables',
  not exists (select 1 from unnest(array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks']) t,
    unnest(array['select','insert','update','delete','truncate','references','trigger']) p where has_table_privilege('anon', 'public.' || t, p)));
select tests.check('A41 shape: history tables carry no update privilege for members',
  not has_table_privilege('authenticated', 'public.readiness_scorecards', 'update') and not has_table_privilege('authenticated', 'public.field_versions', 'update')
  and has_table_privilege('authenticated', 'public.talk_sentences', 'update'));
select tests.check('A41 shape: the two trigger functions cannot be called by public, anon or members',
  not exists (select 1 from unnest(array['public.enforce_workspace_row_limit()', 'public.prune_field_versions()']) f
    where has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute')
      or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = f::regprocedure and a.grantee = 0 and a.privilege_type = 'EXECUTE')));
select tests.check('A41 shape: workspace_facts is for signed-in members, not anon',
  has_function_privilege('authenticated', 'public.workspace_facts(uuid)', 'execute') and not has_function_privilege('anon', 'public.workspace_facts(uuid)', 'execute')
  and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = 'public.workspace_facts(uuid)'::regprocedure and a.grantee = 0));
select tests.check('A41 shape: the workspace_v2 flag exists and is on', (select enabled from public.feature_flags where key = 'workspace_v2'));

-- ---------------------------------------------------------------------------------------------------
-- Ownership: member B (2) against member A (1), and the mixed user_id / talk_id case
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u41(2));
set local role authenticated;
do $$
declare t text; ua uuid := tests.u41(1); ub uuid := tests.u41(2); ta uuid := tests.t41(1); tb uuid := tests.t41(2); e text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
    perform tests.check('A41 owner ' || t || ': B reads none of A''s rows', tests.cnt41(t, ta) = 0);
    perform tests.check('A41 owner ' || t || ': B cannot insert A''s user id on A''s talk', tests.err41(tests.ins41(t, ua, ta, 2)) is not null);
    perform tests.check('A41 owner ' || t || ': nor its own user id on A''s talk', tests.err41(tests.ins41(t, ub, ta, 2)) is not null);
    perform tests.check('A41 owner ' || t || ': nor A''s user id on its own talk (mixed)', tests.err41(tests.ins41(t, ua, tb, 2)) is not null);
    perform tests.check('A41 owner ' || t || ': B cannot delete A''s rows', tests.rows41(format('delete from public.%I where talk_id = %L', t, ta)) = 0);
    if tests.upd41(t) is not null then
      perform tests.check('A41 owner ' || t || ': B cannot update A''s rows', tests.rows41(format('update public.%I set %s where talk_id = %L', t, tests.upd41(t), ta)) <= 0);
    end if;
  end loop;
end $$;
reset role;
select tests.check('A41 owner: after B''s attempts A''s rows are all still there and unchanged',
  (select count(*) = 9 from (select 1 from public.talk_sentences where talk_id = tests.t41(1) and sentence = '' and key = 'promise'
    union all select 1 from public.audience_avatars where talk_id = tests.t41(1) and notes = ''
    union all select 1 from public.whats_new_items where talk_id = tests.t41(1) and body = 'news 1'
    union all select 1 from public.readiness_scorecards where talk_id = tests.t41(1)
    union all select 1 from public.visibility_checks where talk_id = tests.t41(1) and score = 77
    union all select 1 from public.stage_plans where talk_id = tests.t41(1) and where_start = ''
    union all select 1 from public.workspace_checklists where talk_id = tests.t41(1) and runs = 0
    union all select 1 from public.field_versions where talk_id = tests.t41(1)
    union all select 1 from public.workspace_step_marks where talk_id = tests.t41(1)) x));
select tests.logout();

-- The same mixed case the other way round, and moving a row to someone else's talk.
select tests.login(tests.u41(1));
set local role authenticated;
do $$
declare t text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
    perform tests.check('A41 owner ' || t || ': A cannot write B''s user id on A''s own talk', tests.err41(tests.ins41(t, tests.u41(2), tests.t41(1), 3)) is not null);
    perform tests.check('A41 owner ' || t || ': A reads its own rows', tests.cnt41(t, tests.t41(1)) >= 1);
    if tests.upd41(t) is not null then
      perform tests.check('A41 owner ' || t || ': A cannot move a row onto B''s talk', tests.err41(format('update public.%I set talk_id = %L where talk_id = %L', t, tests.t41(2), tests.t41(1))) is not null);
    end if;
  end loop;
end $$;
reset role;
select tests.logout();

-- An admin reads every row.
select tests.login(tests.u41(7));
set local role authenticated;
select tests.check('A41 admin: sees the sentences, avatars and checks of another member',
  (select count(*) from public.talk_sentences where talk_id = tests.t41(1)) = 2 and (select count(*) from public.audience_avatars where talk_id = tests.t41(1)) = 1
  and (select count(*) from public.workspace_step_marks where talk_id = tests.t41(1)) = 1 and (select count(*) from public.field_versions where talk_id = tests.t41(1)) = 1);
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- Paused and removed accounts: nothing readable, nothing writable
-- ---------------------------------------------------------------------------------------------------
do $$
declare t text; u int;
begin
  foreach u in array array[5, 6] loop
    perform tests.login(tests.u41(u));
    set local role authenticated;
    foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
      perform tests.check('A41 ' || case u when 5 then 'paused ' else 'removed ' end || t || ': reads nothing', tests.cnt41(t, tests.t41(u)) = 0);
      perform tests.check('A41 ' || case u when 5 then 'paused ' else 'removed ' end || t || ': cannot insert', tests.err41(tests.ins41(t, tests.u41(u), tests.t41(u), 2)) is not null);
      perform tests.check('A41 ' || case u when 5 then 'paused ' else 'removed ' end || t || ': cannot delete', tests.rows41(format('delete from public.%I where talk_id = %L', t, tests.t41(u))) = 0);
      if tests.upd41(t) is not null then
        perform tests.check('A41 ' || case u when 5 then 'paused ' else 'removed ' end || t || ': cannot update', tests.rows41(format('update public.%I set %s where talk_id = %L', t, tests.upd41(t), tests.t41(u))) <= 0);
      end if;
    end loop;
    reset role;
    perform tests.logout();
  end loop;
end $$;
select tests.check('A41 paused and removed: their rows are untouched', (select count(*) = 2 from public.audience_avatars where talk_id in (tests.t41(5), tests.t41(6))) and (select count(*) = 2 from public.field_versions where talk_id in (tests.t41(5), tests.t41(6))));

-- anon
set local role anon;
do $$
declare t text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
    perform tests.check('A41 anon ' || t || ': cannot read', position('permission denied' in coalesce(tests.err41(format('select count(*) from public.%I', t)), '')) > 0);
    perform tests.check('A41 anon ' || t || ': cannot insert', position('permission denied' in coalesce(tests.err41(tests.ins41(t, tests.u41(1), tests.t41(1), 2)), '')) > 0);
  end loop;
end $$;
select tests.check('A41 anon: cannot run workspace_facts', position('permission denied' in coalesce(tests.err41(format('select public.workspace_facts(%L)', tests.t41(1))), '')) > 0);
reset role;

-- ---------------------------------------------------------------------------------------------------
-- Plans: a free member is refused on the member tools and allowed on the two open tables
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u41(3));
set local role authenticated;
do $$
declare t text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists'] loop
    perform tests.check('A41 free ' || t || ': insert refused by row security', position('row-level security' in coalesce(tests.err41(tests.ins41(t, tests.u41(3), tests.t41(3), 2)), '')) > 0);
  end loop;
  perform tests.check('A41 free field_versions: insert allowed', tests.err41(tests.ins41('field_versions', tests.u41(3), tests.t41(3), 2)) is null);
  perform tests.check('A41 free workspace_step_marks: update allowed', tests.rows41('update public.workspace_step_marks set skipped_at = now() where talk_id = ''' || tests.t41(3) || '''') = 1);
  perform tests.check('A41 free workspace_step_marks: a new mark is allowed', tests.err41(format('insert into public.workspace_step_marks (talk_id, user_id, step_key) values (%L, %L, %L)', tests.t41(3), tests.u41(3), 'avatar')) is null);
end $$;
reset role;
select tests.logout();

-- Owner decisions 4A and 2A: a paid plan that is not paused, or an active access extension once there is no paid plan.
-- A free plan inside its trial has member access everywhere else and is refused here; so are a paused plan (with or
-- without an extension), an extension that has run out, and a paused or removed account. Staff keep access.
do $$
declare t text; r record; saved int;
begin
  for r in select * from (values
    (11, 'trial', true), (12, 'paused plan', false), (15, 'expired extension', false), (16, 'paused plan with an extension', true),
    (5, 'paused account', false), (6, 'removed account', false), (18, 'paused account with an extension', false), (19, 'removed account with an extension', false)
  ) as x(u, who, member_access) loop
    perform tests.login(tests.u41(r.u));
    set local role authenticated;
    perform tests.check('A41 ' || r.who || ': has_paid_member_access and paid_member_can_write say no', not public.has_paid_member_access(tests.u41(r.u)) and not public.paid_member_can_write());
    perform tests.check('A41 ' || r.who || ': while has_member_access says ' || case when r.member_access then 'yes' else 'no' end, public.has_member_access(tests.u41(r.u)) = r.member_access);
    foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists'] loop
      perform tests.check('A41 ' || r.who || ' ' || t || ': insert refused by row security', position('row-level security' in coalesce(tests.err41(tests.ins41(t, tests.u41(r.u), tests.t41(r.u), 2)), '')) > 0);
    end loop;
    saved := (tests.err41(tests.ins41('field_versions', tests.u41(r.u), tests.t41(r.u), 2)) is null)::int
      + (tests.err41(format('insert into public.workspace_step_marks (talk_id, user_id, step_key) values (%L, %L, %L)', tests.t41(r.u), tests.u41(r.u), 'avatar')) is null)::int;
    perform tests.check('A41 ' || r.who || case when r.who like '% account%' then ': the two open tables are closed to it' else ': the two open tables still take a row' end,
      saved = case when r.who like '% account%' then 0 else 2 end);
    reset role;
    perform tests.logout();
  end loop;

  for r in select * from (values
    (13, 'extension only'), (14, 'open-ended extension on the free plan'), (17, 'extension with a pause date left from an ended plan'), (20, 'trial with an extension')
  ) as x(u, who) loop
    perform tests.login(tests.u41(r.u));
    set local role authenticated;
    perform tests.check('A41 ' || r.who || ': has_paid_member_access and paid_member_can_write say yes, with no paid plan',
      public.has_paid_member_access(tests.u41(r.u)) and public.paid_member_can_write() and not public.has_paid_plan(tests.u41(r.u)));
    foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists'] loop
      perform tests.check('A41 ' || r.who || ' ' || t || ': insert allowed', tests.err41(tests.ins41(t, tests.u41(r.u), tests.t41(r.u), 1)) is null);
      if tests.upd41(t) is not null then
        perform tests.check('A41 ' || r.who || ' ' || t || ': update allowed', tests.rows41(format('update public.%I set %s where talk_id = %L', t, tests.upd41(t), tests.t41(r.u))) = 1);
      end if;
      perform tests.check('A41 ' || r.who || ' ' || t || ': another member''s talk is still refused', tests.err41(tests.ins41(t, tests.u41(r.u), tests.t41(2), 2)) is not null);
    end loop;
    perform tests.check('A41 ' || r.who || ': the two open tables take a row',
      tests.err41(tests.ins41('field_versions', tests.u41(r.u), tests.t41(r.u), 1)) is null and tests.err41(tests.ins41('workspace_step_marks', tests.u41(r.u), tests.t41(r.u), 1)) is null);
    reset role;
    perform tests.logout();
  end loop;
  perform tests.login(tests.u41(9));
  set local role authenticated;
  perform tests.check('A41 paid: has_paid_member_access and paid_member_can_write say yes', public.has_paid_member_access(tests.u41(9)) and public.paid_member_can_write());
  perform tests.check('A41 paid: cannot ask about another member', not public.has_paid_member_access(tests.u41(10)));
  reset role;
  perform tests.logout();
  perform tests.login(tests.u41(7));
  set local role authenticated;
  perform tests.check('A41 staff: an admin on the free plan can use the tools', public.has_paid_member_access(tests.u41(7)) and tests.err41(tests.ins41('talk_sentences', tests.u41(7), tests.t41(7), 1)) is null);
  reset role;
  perform tests.logout();
end $$;
-- The day the extension runs out, what was saved can still be read but no longer changed.
update public.memberships set extension_until = now() - interval '1 minute' where user_id = tests.u41(13);
select tests.login(tests.u41(13));
set local role authenticated;
select tests.check('A41 extension that has just run out: the saved row is readable, an update is refused',
  not public.has_paid_member_access(tests.u41(13)) and tests.cnt41('talk_sentences', tests.t41(13)) = 1
  and position('row-level security' in coalesce(tests.err41(format('update public.talk_sentences set sentence = ''x'' where talk_id = %L', tests.t41(13))), '')) > 0);
reset role;
select tests.logout();
-- A member whose rows were saved on a paid plan and who is now on a trial cannot change them either.
insert into public.talk_sentences (talk_id, user_id, key) values (tests.t41(11), tests.u41(11), 'promise');
select tests.login(tests.u41(11));
set local role authenticated;
select tests.check('A41 trial: update refused by row security, read and delete allowed',
  position('row-level security' in coalesce(tests.err41(format('update public.talk_sentences set sentence = ''x'' where talk_id = %L', tests.t41(11))), '')) > 0
  and tests.cnt41('talk_sentences', tests.t41(11)) = 1 and tests.rows41(format('delete from public.talk_sentences where talk_id = %L', tests.t41(11))) = 1);
reset role;
select tests.logout();
select tests.check('A41 shape: anon cannot ask about paid access',
  not has_function_privilege('anon', 'public.has_paid_member_access(uuid)', 'execute') and not has_function_privilege('anon', 'public.paid_member_can_write()', 'execute'));

-- A lapsed member (user 4) keeps what they saved: read and delete, but not insert or update.
select tests.login(tests.u41(4));
set local role authenticated;
do $$
declare t text; e text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists'] loop
    perform tests.check('A41 lapsed ' || t || ': can still read', tests.cnt41(t, tests.t41(4)) = 1);
    if tests.upd41(t) is not null then
      perform tests.check('A41 lapsed ' || t || ': update refused by row security', position('row-level security' in coalesce(tests.err41(format('update public.%I set %s where talk_id = %L', t, tests.upd41(t), tests.t41(4))), '')) > 0);
    end if;
    perform tests.check('A41 lapsed ' || t || ': can delete', tests.rows41(format('delete from public.%I where talk_id = %L', t, tests.t41(4))) = 1);
    perform tests.check('A41 lapsed ' || t || ': insert refused by row security', position('row-level security' in coalesce(tests.err41(tests.ins41(t, tests.u41(4), tests.t41(4), 1)), '')) > 0);
  end loop;
  -- the two open tables stay open to any active account
  perform tests.check('A41 lapsed field_versions: can read, add and delete', tests.cnt41('field_versions', tests.t41(4)) = 1 and tests.err41(tests.ins41('field_versions', tests.u41(4), tests.t41(4), 2)) is null
    and tests.rows41(format('delete from public.field_versions where talk_id = %L', tests.t41(4))) = 2);
  perform tests.check('A41 lapsed workspace_step_marks: can read, update and delete', tests.cnt41('workspace_step_marks', tests.t41(4)) = 1
    and tests.rows41(format('update public.workspace_step_marks set skipped_at = now() where talk_id = %L', tests.t41(4))) = 1
    and tests.rows41(format('delete from public.workspace_step_marks where talk_id = %L', tests.t41(4))) = 1);
end $$;
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- A paying member (9) can write all nine, update, and delete; history tables refuse updates
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u41(9));
set local role authenticated;
do $$
declare t text;
begin
  foreach t in array array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'] loop
    perform tests.check('A41 member ' || t || ': insert allowed', tests.err41(tests.ins41(t, tests.u41(9), tests.t41(9), 1)) is null);
    if tests.upd41(t) is not null then
      perform tests.check('A41 member ' || t || ': update allowed', tests.rows41(format('update public.%I set %s where talk_id = %L', t, tests.upd41(t), tests.t41(9))) = 1);
    end if;
  end loop;
  perform tests.check('A41 history: a scorecard cannot be updated even by its owner', position('permission denied' in coalesce(tests.err41(format('update public.readiness_scorecards set overall = 1 where talk_id = %L', tests.t41(9))), '')) > 0);
  perform tests.check('A41 history: a field version cannot be updated even by its owner', position('permission denied' in coalesce(tests.err41(format('update public.field_versions set value = ''x'' where talk_id = %L', tests.t41(9))), '')) > 0);
  perform tests.check('A41 history: the scorecard and version are unchanged', (select overall = 50 from public.readiness_scorecards where talk_id = tests.t41(9)) and (select value = 'v1' from public.field_versions where talk_id = tests.t41(9)));
  perform tests.check('A41 stage_plans: a second active plan for one talk is refused', position('stage_plans_one_active' in coalesce(tests.err41(tests.ins41('stage_plans', tests.u41(9), tests.t41(9), 1)), '')) > 0);
  perform tests.check('A41 stage_plans: an archived one is allowed beside it', tests.err41(tests.ins41('stage_plans', tests.u41(9), tests.t41(9), 2)) is null);
  perform tests.check('A41 owner: member deletes its own rows in all nine tables',
    (select bool_and(tests.rows41(format('delete from public.%I where talk_id = %L', x.t, tests.t41(9))) >= 1) from unnest(array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks']) x(t)));
end $$;
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- Check constraints (as the table owner, so only the constraint can refuse)
-- ---------------------------------------------------------------------------------------------------
create or replace function tests.bad41(p_name text, p_sql text) returns void language plpgsql as $$
begin perform tests.check('A41 check: ' || p_name, position('violates check constraint' in coalesce(tests.err41(p_sql), '')) > 0, tests.err41(p_sql)); end $$;
do $$
declare ta text := quote_literal(tests.t41(8)); ua text := quote_literal(tests.u41(8));
  dims text := quote_literal(jsonb_build_array(1,2,3,4,5,6,7,8)); weeks text := quote_literal(jsonb_build_array(1,2,3,4));
begin
  perform tests.bad41('a sentence key outside the six', format('insert into public.talk_sentences (talk_id, user_id, key) values (%s, %s, %L)', ta, ua, 'zzz'));
  perform tests.bad41('a sentence over 1,200 characters', format('insert into public.talk_sentences (talk_id, user_id, key, sentence) values (%s, %s, %L, %L)', ta, ua, 'hook', repeat('a', 1201)));
  perform tests.bad41('a sentence mode outside the two', format('insert into public.talk_sentences (talk_id, user_id, key, mode) values (%s, %s, %L, %L)', ta, ua, 'hook', 'x'));
  perform tests.bad41('sentence parts that are not an object', format('insert into public.talk_sentences (talk_id, user_id, key, parts) values (%s, %s, %L, %L)', ta, ua, 'hook', '[]'));
  perform tests.bad41('avatar notes over 4,000 characters', format('insert into public.audience_avatars (talk_id, user_id, notes) values (%s, %s, %L)', ta, ua, repeat('a', 4001)));
  perform tests.bad41('a blank what''s-new body', format('insert into public.whats_new_items (talk_id, user_id, body) values (%s, %s, %L)', ta, ua, '   '));
  perform tests.bad41('a what''s-new kind outside the four', format('insert into public.whats_new_items (talk_id, user_id, body, kind) values (%s, %s, %L, %L)', ta, ua, 'x', 'zzz'));
  perform tests.bad41('a non-http link (ftp)', format('insert into public.whats_new_items (talk_id, user_id, body, link) values (%s, %s, %L, %L)', ta, ua, 'x', 'ftp://example.com/a'));
  perform tests.bad41('a non-http link (javascript)', format('insert into public.whats_new_items (talk_id, user_id, body, link) values (%s, %s, %L, %L)', ta, ua, 'x', 'javascript:alert(1)'));
  perform tests.bad41('a link over 500 characters', format('insert into public.whats_new_items (talk_id, user_id, body, link) values (%s, %s, %L, %L)', ta, ua, 'x', 'https://e.test/' || repeat('a', 500)));
  perform tests.check('A41 check: an https link is accepted', tests.err41(format('insert into public.whats_new_items (talk_id, user_id, body, link) values (%s, %s, %L, %L)', ta, ua, 'x', 'https://example.com/a')) is null);
  perform tests.bad41('a what''s-new status outside the four', format('insert into public.whats_new_items (talk_id, user_id, body, status) values (%s, %s, %L, %L)', ta, ua, 'x', 'zzz'));
  perform tests.bad41('a scorecard of 101', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%s, %s, %L, 101, %L, %s, %L)', ta, ua, 'rules', 'hook_clarity', dims, 'h'));
  perform tests.bad41('a scorecard of minus one', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%s, %s, %L, -1, %L, %s, %L)', ta, ua, 'rules', 'hook_clarity', dims, 'h'));
  perform tests.bad41('a scorecard with seven dimensions', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%s, %s, %L, 50, %L, %L, %L)', ta, ua, 'rules', 'hook_clarity', jsonb_build_array(1,2,3,4,5,6,7), 'h'));
  perform tests.bad41('a scorecard lowest dimension that does not exist', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%s, %s, %L, 50, %L, %s, %L)', ta, ua, 'rules', 'nope', dims, 'h'));
  perform tests.bad41('a scorecard method outside the two', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash) values (%s, %s, %L, 50, %L, %s, %L)', ta, ua, 'magic', 'hook_clarity', dims, 'h'));
  perform tests.bad41('four top fixes', format('insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash, top_fixes) values (%s, %s, %L, 50, %L, %s, %L, %L)', ta, ua, 'rules', 'hook_clarity', dims, 'h', jsonb_build_array(1,2,3,4)));
  perform tests.bad41('a visibility score of 101', format('insert into public.visibility_checks (talk_id, user_id, score) values (%s, %s, 101)', ta, ua));
  perform tests.bad41('a visibility history of 25 entries', format('insert into public.visibility_checks (talk_id, user_id, history) values (%s, %s, %L)', ta, ua, (select jsonb_agg(i) from generate_series(1, 25) i)));
  perform tests.bad41('a fifth plan week', format('insert into public.stage_plans (talk_id, user_id, anchor_dimension, anchor_source, weeks) values (%s, %s, %L, %L, %L)', ta, ua, 'hook_clarity', 'member', jsonb_build_array(1,2,3,4,5)));
  perform tests.bad41('three plan weeks', format('insert into public.stage_plans (talk_id, user_id, anchor_dimension, anchor_source, weeks) values (%s, %s, %L, %L, %L)', ta, ua, 'hook_clarity', 'member', jsonb_build_array(1,2,3)));
  perform tests.bad41('more actions done than there are', format('insert into public.stage_plans (talk_id, user_id, anchor_dimension, anchor_source, weeks, actions_done) values (%s, %s, %L, %L, %s, 13)', ta, ua, 'hook_clarity', 'member', weeks));
  perform tests.bad41('a plan anchor source outside the three', format('insert into public.stage_plans (talk_id, user_id, anchor_dimension, anchor_source, weeks) values (%s, %s, %L, %L, %s)', ta, ua, 'hook_clarity', 'zzz', weeks));
  perform tests.bad41('a plan status outside the two', format('insert into public.stage_plans (talk_id, user_id, status, anchor_dimension, anchor_source, weeks) values (%s, %s, %L, %L, %L, %s)', ta, ua, 'paused', 'hook_clarity', 'member', weeks));
  perform tests.bad41('a checklist key other than before_pitch', format('insert into public.workspace_checklists (talk_id, user_id, key) values (%s, %s, %L)', ta, ua, 'other'));
  perform tests.bad41('negative checklist runs', format('insert into public.workspace_checklists (talk_id, user_id, key, runs) values (%s, %s, %L, -1)', ta, ua, 'before_pitch'));
  perform tests.bad41('a field key with capitals', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'Sentence.Hook', 'v', 'member'));
  perform tests.bad41('a field key with no dot', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'idea', 'v', 'member'));
  perform tests.bad41('a field key with a space', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'sentence.my text', 'v', 'member'));
  perform tests.bad41('a field value over 20,000 characters', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'sentence.hook', repeat('a', 20001), 'member'));
  perform tests.bad41('a field version source outside the three', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'sentence.hook', 'v', 'robot'));
  perform tests.bad41('a field key the app does not have', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'script.section.s1', 'v', 'member'));
  perform tests.bad41('an unknown box under a known prefix', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'pitch.a1', 'v', 'member'));
  perform tests.bad41('an idea sentence with no idea', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'idea.throughline', 'v', 'member'));
  perform tests.bad41('an idea sentence whose idea is not an id', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'idea.throughline.not-an-id', 'v', 'member'));
  perform tests.bad41('a known field key with something after it', format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'sentence.hook.x', 'v', 'member'));
  perform tests.check('A41 check: an idea sentence is kept under its idea', tests.err41(format('insert into public.field_versions (talk_id, user_id, field_key, value, source) values (%s, %s, %L, %L, %L)', ta, ua, 'idea.throughline.' || tests.u41(8), 'v', 'member')) is null);
  perform tests.bad41('a step key with capitals', format('insert into public.workspace_step_marks (talk_id, user_id, step_key) values (%s, %s, %L)', ta, ua, 'Events'));
  perform tests.bad41('a story type outside the seven', format('insert into public.story_bank (talk_id, user_id, story_type) values (%s, %s, %L)', ta, ua, 'zzz'));
  perform tests.bad41('six themes on a story', format('insert into public.story_bank (talk_id, user_id, themes) values (%s, %s, %L)', ta, ua, '{a,b,c,d,e,f}'));
  perform tests.bad41('a story origin outside the three', format('insert into public.story_bank (talk_id, user_id, origin) values (%s, %s, %L)', ta, ua, 'zzz'));
  perform tests.check('A41 check: a core story with themes is accepted', tests.err41(format('insert into public.story_bank (talk_id, user_id, story_type, themes, origin) values (%s, %s, %L, %L, %L)', ta, ua, 'vision', '{a,b,c,d,e}', 'core_prompt')) is null);
  perform tests.check('A41 check: an existing story keeps the new defaults', (select story_type is null and themes = '{}' and origin = 'notes' from public.story_bank where talk_id = tests.t41(1) and title = 'Plain'));
end $$;

-- The accepted rows above were only probes; the talk must be empty again for the facts below.
delete from public.whats_new_items where talk_id = tests.t41(8);
delete from public.field_versions where talk_id = tests.t41(8);
delete from public.story_bank where talk_id = tests.t41(8);

-- ---------------------------------------------------------------------------------------------------
-- Pruning: the 21st version of one field removes the oldest, and only that field's
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u41(10));
set local role authenticated;
insert into public.field_versions (talk_id, user_id, field_key, value, source, created_at)
  select tests.t41(10), tests.u41(10), 'pitch.why_now', 's' || i, 'member', now() - make_interval(mins => 60 - i) from generate_series(1, 3) i;
insert into public.field_versions (talk_id, user_id, field_key, value, source, created_at)
  select tests.t41(10), tests.u41(10), 'sentence.hook', 'v' || i, 'member', now() - make_interval(mins => 60 - i) from generate_series(1, 20) i;
select tests.check('A41 prune: twenty versions are all kept', (select count(*) = 20 from public.field_versions where talk_id = tests.t41(10) and field_key = 'sentence.hook'));
insert into public.field_versions (talk_id, user_id, field_key, value, source, created_at) values (tests.t41(10), tests.u41(10), 'sentence.hook', 'v21', 'member', now() - interval '30 minutes');
select tests.check('A41 prune: the 21st leaves twenty, without the oldest and with the newest',
  (select count(*) = 20 and not bool_or(value = 'v1') and bool_or(value = 'v2') and bool_or(value = 'v21') from public.field_versions where talk_id = tests.t41(10) and field_key = 'sentence.hook'));
insert into public.field_versions (talk_id, user_id, field_key, value, source, created_at) values (tests.t41(10), tests.u41(10), 'sentence.hook', 'v22', 'member', now() - interval '29 minutes');
select tests.check('A41 prune: and the 22nd takes the next oldest', (select count(*) = 20 and not bool_or(value in ('v1', 'v2')) and bool_or(value = 'v3') from public.field_versions where talk_id = tests.t41(10) and field_key = 'sentence.hook'));
select tests.check('A41 prune: another field of the same talk is untouched', (select count(*) = 3 from public.field_versions where talk_id = tests.t41(10) and field_key = 'pitch.why_now'));
reset role;
select tests.check('A41 prune: another talk''s versions of the same field are untouched', (select count(*) = 1 from public.field_versions where talk_id = tests.t41(1) and field_key = 'sentence.hook'));
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- Row limits
-- ---------------------------------------------------------------------------------------------------
insert into public.whats_new_items (talk_id, user_id, body) select tests.t41(10), tests.u41(10), 'n' || i from generate_series(1, 299) i;
insert into public.readiness_scorecards (talk_id, user_id, method, overall, lowest_dimension, dimensions, evidence_hash)
  select tests.t41(10), tests.u41(10), 'rules', 50, 'hook_clarity', jsonb_build_array(1,2,3,4,5,6,7,8), 'h' || i from generate_series(1, 99) i;
insert into public.stage_plans (talk_id, user_id, status, anchor_dimension, anchor_source, weeks)
  select tests.t41(10), tests.u41(10), 'archived', 'hook_clarity', 'member', jsonb_build_array(1,2,3,4) from generate_series(1, 59) i;
select tests.login(tests.u41(10));
set local role authenticated;
select tests.check('A41 limits: the 300th item, 100th scorecard and 60th plan are accepted',
  tests.err41(tests.ins41('whats_new_items', tests.u41(10), tests.t41(10), 300)) is null and tests.err41(tests.ins41('readiness_scorecards', tests.u41(10), tests.t41(10), 100)) is null
  and tests.err41(tests.ins41('stage_plans', tests.u41(10), tests.t41(10), 2)) is null);
select tests.check('A41 limits: one more what''s-new item raises ROW_LIMIT_REACHED', position('ROW_LIMIT_REACHED' in coalesce(tests.err41(tests.ins41('whats_new_items', tests.u41(10), tests.t41(10), 301)), '')) > 0);
-- Archiving is the way back in, and coming out of the archive needs room again.
select tests.check('A41 limits: archiving one makes room for one, and only one',
  tests.rows41(format('update public.whats_new_items set status = ''archived'' where talk_id = %L and body = ''n1''', tests.t41(10))) = 1
  and tests.err41(tests.ins41('whats_new_items', tests.u41(10), tests.t41(10), 302)) is null
  and position('ROW_LIMIT_REACHED' in coalesce(tests.err41(tests.ins41('whats_new_items', tests.u41(10), tests.t41(10), 303)), '')) > 0);
select tests.check('A41 limits: an archived one cannot come back past the limit',
  position('ROW_LIMIT_REACHED' in coalesce(tests.err41(format('update public.whats_new_items set status = ''new'' where talk_id = %L and body = ''n1''', tests.t41(10))), '')) > 0);
select tests.check('A41 limits: a full list can still be edited, drafted and archived',
  tests.rows41(format('update public.whats_new_items set body = ''n2 edited'', status = ''drafted'' where talk_id = %L and body = ''n2''', tests.t41(10))) = 1
  and tests.rows41(format('update public.whats_new_items set status = ''archived'' where talk_id = %L and body = ''n3''', tests.t41(10))) = 1);
reset role;
select tests.logout();
-- Give the rows an order, and mark one old archived plan as the one furthest along.
update public.readiness_scorecards set created_at = now() - interval '1 day' - make_interval(mins => 200 - substr(evidence_hash, 2)::int) where talk_id = tests.t41(10);
with o as (select id, row_number() over (order by id) as i from public.stage_plans where talk_id = tests.t41(10))
  update public.stage_plans p set created_at = now() - interval '1 day' - make_interval(mins => 200 - o.i::int), where_start = 'p' || o.i, actions_done = case when o.i = 1 then 9 else 0 end from o where o.id = p.id;
-- Someone else's insert must not remove anything here, whatever its conflict clause.
select tests.login(tests.u41(9));
set local role authenticated;
select tests.check('A41 limits: another member cannot push this member''s oldest rows out',
  tests.err41(tests.ins41('readiness_scorecards', tests.u41(9), tests.t41(10), 1) || ' on conflict do nothing') is not null
  and tests.err41(tests.ins41('stage_plans', tests.u41(9), tests.t41(10), 2) || ' on conflict do nothing') is not null);
reset role;
select tests.logout();
select tests.check('A41 limits: so the 100 scorecards and 60 plans are still there', tests.cnt41('readiness_scorecards', tests.t41(10)) = 100 and tests.cnt41('stage_plans', tests.t41(10)) = 60);
select tests.login(tests.u41(10));
set local role authenticated;
select tests.check('A41 limits: one more scorecard is saved', tests.err41(tests.ins41('readiness_scorecards', tests.u41(10), tests.t41(10), 101)) is null);
select tests.check('A41 limits: and only the oldest scorecard made way for it',
  (select count(*) = 100 and not bool_or(evidence_hash = 'h1') and bool_or(evidence_hash = 'h2') and bool_or(evidence_hash = 'h101') from public.readiness_scorecards where talk_id = tests.t41(10)));
select tests.check('A41 limits: one more plan is started', tests.err41(tests.ins41('stage_plans', tests.u41(10), tests.t41(10), 1)) is null);
select tests.check('A41 limits: the oldest archived plan made way, the one furthest along stayed',
  (select count(*) = 60 and bool_or(where_start = 'p1') and not bool_or(where_start = 'p2') and bool_or(where_start = 'p3') and count(*) filter (where status = 'active') = 1 from public.stage_plans where talk_id = tests.t41(10)));
select tests.check('A41 limits: another plan can follow at the limit', tests.err41(tests.ins41('stage_plans', tests.u41(10), tests.t41(10), 2)) is null);
select tests.check('A41 limits: and the active plan is never the one removed', (select count(*) = 1 from public.stage_plans where talk_id = tests.t41(10) and status = 'active'));
reset role;
select tests.logout();

-- The archive has an end too: the newest 1,000 stay.
insert into public.whats_new_items (talk_id, user_id, body, status, created_at) select tests.t41(8), tests.u41(8), 'a' || i, 'archived', now() - interval '1 day' - make_interval(mins => 2000 - i) from generate_series(1, 1000) i;
select tests.check('A41 limits: a new item beside 1,000 archived ones is accepted', tests.err41(tests.ins41('whats_new_items', tests.u41(8), tests.t41(8), 1)) is null);
select tests.check('A41 limits: and removes only the oldest archived one',
  (select count(*) filter (where status = 'archived') = 999 and count(*) filter (where status = 'new') = 1 and not bool_or(body = 'a1') and bool_or(body = 'a2') from public.whats_new_items where talk_id = tests.t41(8)));
delete from public.whats_new_items where talk_id = tests.t41(8);

-- Previous versions: 1,000 over all boxes of a talk, however many ideas it has.
select tests.login(tests.u41(9));
set local role authenticated;
insert into public.field_versions (talk_id, user_id, field_key, value, source, created_at)
  select tests.t41(9), tests.u41(9), 'idea.throughline.' || ('00000000-0000-0000-0000-' || lpad(i::text, 12, '0')), 'i' || i, 'member', now() - interval '1 day' - make_interval(mins => 2000 - i) from generate_series(1, 1200) i;
select tests.check('A41 limits: field_versions keeps the newest 1,000 of a talk',
  (select count(*) = 1000 and not bool_or(value = 'i200') and bool_or(value = 'i201') and bool_or(value = 'i1200') from public.field_versions where talk_id = tests.t41(9)));
select tests.check('A41 limits: and a new version is still recorded', tests.err41(tests.ins41('field_versions', tests.u41(9), tests.t41(9), 1)) is null);
select tests.check('A41 limits: in the place of the oldest one',
  (select count(*) = 1000 and bool_or(value = 'v1') and not bool_or(value = 'i201') from public.field_versions where talk_id = tests.t41(9)));
delete from public.field_versions where talk_id = tests.t41(9);
-- Step marks: 40 a talk.
insert into public.workspace_step_marks (talk_id, user_id, step_key) select tests.t41(9), tests.u41(9), 'step_' || i from generate_series(1, 40) i;
select tests.check('A41 limits: the 41st step mark raises ROW_LIMIT_REACHED', position('ROW_LIMIT_REACHED' in coalesce(tests.err41(tests.ins41('workspace_step_marks', tests.u41(9), tests.t41(9), 1)), '')) > 0);
select tests.check('A41 limits: marking a step again still works at the limit', tests.rows41(format('insert into public.workspace_step_marks (talk_id, user_id, step_key) values (%L, %L, ''step_1'') on conflict (talk_id, step_key) do update set skipped_at = now()', tests.t41(9), tests.u41(9))) = 1);
delete from public.workspace_step_marks where talk_id = tests.t41(9);
reset role;
select tests.logout();
select tests.check('A41 limits: the limit is per talk, another talk can still add', tests.err41(tests.ins41('whats_new_items', tests.u41(9), tests.t41(9), 1)) is null);

-- ---------------------------------------------------------------------------------------------------
-- workspace_facts
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u41(1));
set local role authenticated;
create temp table facts41 on commit drop as select public.workspace_facts(tests.t41(1)) as f;
grant select on facts41 to authenticated;
select tests.check('A41 facts: sentences with their completeness', (select f->'sentences' = '{"promise": true, "hook": false}'::jsonb from facts41));
select tests.check('A41 facts: core story types count only finished cards that carry a type', (select f->'core_story_types' = '["origin"]'::jsonb from facts41));
select tests.check('A41 facts: avatar, pitch pack', (select (f->>'avatar')::boolean and not (f->>'pitch_pack')::boolean from facts41));
select tests.check('A41 facts: scorecards and the latest', (select (f->>'scorecards')::int = 1 and f->'latest_scorecard'->>'overall' = '50' and f->'latest_scorecard'->>'lowest' = 'hook_clarity' from facts41));
select tests.check('A41 facts: visibility score, plan, what''s new, skipped',
  (select (f->>'visibility_score')::int = 77 and f->'plan'->>'status' = 'active' and f->'plan'->>'total' = '12' and f->'plan'->>'done' = '0'
    and (f->>'whats_new_open')::int = 1 and f->'skipped' = '["events"]'::jsonb from facts41));
select tests.logout();
select tests.login(tests.u41(2));
select tests.check('A41 facts: null for another member''s talk', public.workspace_facts(tests.t41(1)) is null);
select tests.check('A41 facts: null for a talk that does not exist', public.workspace_facts('a0411000-0000-0000-0000-0000000fffff') is null);
select tests.logout();
select tests.login(tests.u41(7));
select tests.check('A41 facts: null for an admin on a talk that is not theirs', public.workspace_facts(tests.t41(1)) is null);
select tests.logout();
select tests.login(tests.u41(8));
select tests.check('A41 facts: an empty talk gives empty facts, not null',
  (select f is not null and f->'sentences' = '{}'::jsonb and f->'core_story_types' = '[]'::jsonb and f->>'avatar' = 'false' and f->>'pitch_pack' = 'false' and (f->>'scorecards')::int = 0
    and f->'latest_scorecard' = 'null'::jsonb and f->'visibility_score' = 'null'::jsonb and f->'plan' = 'null'::jsonb and (f->>'whats_new_open')::int = 0 and f->'skipped' = '[]'::jsonb
   from (select public.workspace_facts(tests.t41(8)) as f) x));
reset role;
select tests.logout();
select tests.check('A41 facts: nobody signed in gets null', public.workspace_facts(tests.t41(1)) is null);
reset role;

-- ---------------------------------------------------------------------------------------------------
-- A second apply changes nothing, and an admin's switch stays off
-- ---------------------------------------------------------------------------------------------------
update public.feature_flags set enabled = false, note = 'Switched off by an admin' where key = 'workspace_v2';
create temp table pol41 on commit drop as select tablename, policyname, cmd, qual, with_check from pg_policies where schemaname = 'public'
  and tablename in ('talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks');
\ir ../supabase/migrations/0041_workspace_brand_features.sql
select tests.check('A41 rerun: the flag an admin switched off stays off, with its note', (select not enabled and note = 'Switched off by an admin' from public.feature_flags where key = 'workspace_v2'));
select tests.check('A41 rerun: policies are exactly as before',
  (select count(*) = (select count(*) from pol41) from pg_policies p where schemaname = 'public' and exists (select 1 from pol41 q where q.tablename = p.tablename and q.policyname = p.policyname and q.cmd = p.cmd and q.qual is not distinct from p.qual and q.with_check is not distinct from p.with_check))
  and (select count(*) = (select count(*) from pol41) from pg_policies where schemaname = 'public'
    and tablename in ('talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks')));
select tests.check('A41 rerun: one trigger of each kind per table, not two',
  (select count(*) = 9 from pg_trigger where tgname like '%\_row\_size' and tgrelid in ('public.talk_sentences'::regclass,'public.audience_avatars'::regclass,'public.whats_new_items'::regclass,'public.readiness_scorecards'::regclass,'public.visibility_checks'::regclass,'public.stage_plans'::regclass,'public.workspace_checklists'::regclass,'public.field_versions'::regclass,'public.workspace_step_marks'::regclass))
  and (select count(*) = 1 from pg_trigger where tgrelid = 'public.field_versions'::regclass and tgname = 'field_versions_prune')
  and (select count(*) = 5 from pg_trigger where tgfoid = 'public.enforce_workspace_row_limit()'::regprocedure));
select tests.check('A41 rerun: the story constraints exist once each',
  (select count(*) = 3 from pg_constraint where conrelid = 'public.story_bank'::regclass and conname in ('story_bank_story_type_check', 'story_bank_themes_check', 'story_bank_origin_check')));
select tests.check('A41 rerun: the trigger functions are still closed',
  not has_function_privilege('anon', 'public.prune_field_versions()', 'execute') and not has_function_privilege('authenticated', 'public.prune_field_versions()', 'execute')
  and not has_function_privilege('authenticated', 'public.enforce_workspace_row_limit()', 'execute'));

-- 0041 defines has_paid_member_access as it was before decision 2A, so 0042 always follows it. Twice, for the rerun.
\ir ../supabase/migrations/0042_brand_tools_access_extension.sql
\ir ../supabase/migrations/0042_brand_tools_access_extension.sql
select tests.check('A41 rerun: 0042 leaves the policies exactly as before',
  not exists ((select * from pol41 except select tablename, policyname, cmd, qual, with_check from pg_policies where schemaname = 'public')));
select tests.check('A41 rerun: 0042 keeps the function a definer with a fixed search path, closed to anon',
  (select prosecdef and provolatile = 's' and proconfig = array['search_path=public, pg_temp'] from pg_proc where oid = 'public.has_paid_member_access(uuid)'::regprocedure)
  and has_function_privilege('authenticated', 'public.has_paid_member_access(uuid)', 'execute') and has_function_privilege('service_role', 'public.has_paid_member_access(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.has_paid_member_access(uuid)', 'execute'));
select tests.login(tests.u41(14));
set local role authenticated;
select tests.check('A41 rerun: and an extension opens the tools again', public.has_paid_member_access(tests.u41(14)) and public.paid_member_can_write());
reset role;
select tests.logout();

do $$
declare bad text;
begin
  select string_agg(name || coalesce(': ' || detail, ''), E'\n') filter (where not passed) into bad from tests.results where name like 'A41%';
  if bad is not null then raise exception E'failed:\n%', bad; end if;
end $$;
select count(*) as a41_passed from tests.results where name like 'A41%' and passed;
rollback;
