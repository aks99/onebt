-- ASTRA audit 1, Batch 1: migration 0033 (ASTRA-1, 2, 3, 4, 6, 9, 11, 12, 13, 14, 15, 16, 17, 19, 20, 21, 22, 23, 24,
-- 25, 26, 27, 30, 35) and the cross-batch contracts C1 to C18 of the fix plan.
-- Run after rls_and_gates.sql (it creates the tests schema). Everything here is rolled back.
--
-- The migration is applied a second time below, over rows shaped the way a live database can hold them (duplicate
-- parents, mismatched owners, refunds without dates, checklist items without ids). That checks its one-time repairs
-- and that it can be run again.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

-- Act as a signed-in member (authenticated role and JWT), or as the server when p_user is null.
create or replace function tests.act_as(p_user uuid) returns void
language plpgsql as $$
begin
  if p_user is null then
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
end $$;

-- 'ok:<rows>' when the statement runs, otherwise '<sqlstate> <message>'.
create or replace function tests.outcome(p_sql text) returns text
language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('a5a00000-0000-0000-0000-000000000001', 'astra-trial@test.local'),
  ('a5a00000-0000-0000-0000-000000000002', 'astra-spark@test.local'),
  ('a5a00000-0000-0000-0000-000000000003', 'astra-writer@test.local'),
  ('a5a00000-0000-0000-0000-000000000004', 'astra-paused@test.local'),
  ('a5a00000-0000-0000-0000-000000000005', 'astra-removed@test.local'),
  ('a5a00000-0000-0000-0000-000000000006', 'astra-other@test.local'),
  ('a5a00000-0000-0000-0000-000000000007', 'astra-admin@test.local'),
  ('a5a00000-0000-0000-0000-000000000011', 'astra-bill-1@test.local'),
  ('a5a00000-0000-0000-0000-000000000012', 'astra-bill-2@test.local'),
  ('a5a00000-0000-0000-0000-000000000013', 'astra-seat-a@test.local'),
  ('a5a00000-0000-0000-0000-000000000014', 'astra-seat-b@test.local'),
  ('a5a00000-0000-0000-0000-000000000015', 'astra-seat-c@test.local'),
  ('a5a00000-0000-0000-0000-000000000016', 'astra-seat-d@test.local'),
  ('a5a00000-0000-0000-0000-000000000017', 'astra-seat-e@test.local'),
  ('a5a00000-0000-0000-0000-000000000018', 'astra-invoices@test.local'),
  ('a5a00000-0000-0000-0000-000000000021', 'astra-ai-paid@test.local'),
  ('a5a00000-0000-0000-0000-000000000022', 'astra-ai-spark-pack@test.local'),
  ('a5a00000-0000-0000-0000-000000000023', 'astra-ai-spark@test.local'),
  ('a5a00000-0000-0000-0000-000000000031', 'astra-apps@test.local'),
  ('a5a00000-0000-0000-0000-000000000032', 'astra-apps-other@test.local'),
  ('a5a00000-0000-0000-0000-000000000033', 'astra-apps-drafts@test.local'),
  ('a5a00000-0000-0000-0000-000000000034', 'astra-apps-lock@test.local');

-- Everyone but the first member is past the trial.
update public.memberships set trial_ends_at = now() - interval '1 day'
where user_id::text like 'a5a00000-%' and user_id <> 'a5a00000-0000-0000-0000-000000000001';
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '30 days'
where user_id in ('a5a00000-0000-0000-0000-000000000003', 'a5a00000-0000-0000-0000-000000000004',
  'a5a00000-0000-0000-0000-000000000005', 'a5a00000-0000-0000-0000-000000000006', 'a5a00000-0000-0000-0000-000000000021',
  'a5a00000-0000-0000-0000-000000000031', 'a5a00000-0000-0000-0000-000000000032', 'a5a00000-0000-0000-0000-000000000033',
  'a5a00000-0000-0000-0000-000000000034');
update public.memberships set paused_until = now() + interval '7 days' where user_id = 'a5a00000-0000-0000-0000-000000000004';
update public.user_roles set access = 'removed' where user_id = 'a5a00000-0000-0000-0000-000000000005';
update public.user_roles set role = 'admin' where user_id = 'a5a00000-0000-0000-0000-000000000007';

-- One talk per member, numbered like the member. A is the writer (03), B is the other member (06).
insert into public.talks (id, user_id, title, slot_minutes, target_wpm)
select ('a5a10000-0000-0000-0000-0000000000' || right(u.id::text, 2))::uuid, u.id, 'Talk of ' || u.email, 10, 150
from auth.users u where u.id::text like 'a5a00000-%' and right(u.id::text, 2) in ('01', '02', '03', '04', '05', '06', '21', '22', '23', '31', '32', '33', '34');
insert into public.talks (id, user_id, title, slot_minutes, target_wpm) values
  ('a5a10000-0000-0000-0000-0000000000a3', 'a5a00000-0000-0000-0000-000000000003', 'A: no script yet', 10, 150),
  ('a5a10000-0000-0000-0000-0000000000ad', 'a5a00000-0000-0000-0000-000000000003', 'A: duplicated parents', 10, 150),
  ('a5a10000-0000-0000-0000-0000000000b3', 'a5a00000-0000-0000-0000-000000000006', 'B: no outline yet', 10, 150),
  ('a5a10000-0000-0000-0000-0000000000b4', 'a5a00000-0000-0000-0000-000000000006', 'B: holds a script of A', 10, 150);

insert into public.outlines (id, user_id, talk_id) values
  ('a5a20000-0000-0000-0000-00000000000a', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-000000000003'),
  ('a5a20000-0000-0000-0000-00000000000b', 'a5a00000-0000-0000-0000-000000000006', 'a5a10000-0000-0000-0000-000000000006');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('a5a30000-0000-0000-0000-00000000000a', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-00000000000a', 1, '{"sections":[]}', 'final'),
  ('a5a30000-0000-0000-0000-00000000000b', 'a5a00000-0000-0000-0000-000000000006', 'a5a20000-0000-0000-0000-00000000000b', 1, '{"sections":[]}', 'final');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values
  ('a5a40000-0000-0000-0000-00000000000a', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-000000000003', 'a5a30000-0000-0000-0000-00000000000a'),
  ('a5a40000-0000-0000-0000-00000000000b', 'a5a00000-0000-0000-0000-000000000006', 'a5a10000-0000-0000-0000-000000000006', 'a5a30000-0000-0000-0000-00000000000b');
insert into public.script_versions (id, user_id, script_id, version, doc) values
  ('a5a50000-0000-0000-0000-00000000000a', 'a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-00000000000a', 1,
    '{"sections":[{"id":"s1","text":"Hello there."},{"id":"s2","text":"Goodbye now."}]}'),
  ('a5a50000-0000-0000-0000-00000000000b', 'a5a00000-0000-0000-0000-000000000006', 'a5a40000-0000-0000-0000-00000000000b', 1, '{"sections":[]}');

-- ---------------------------------------------------------------------------------------------------
-- S1 before the second run: the keys work on a clean database
-- ---------------------------------------------------------------------------------------------------
select tests.check('ASTRA-1: six composite owner keys exist, each validated',
  (select count(*) = 6 and bool_and(convalidated) from pg_constraint
    where contype = 'f' and cardinality(conkey) = 2 and (conrelid::regclass::text, conname) in (
      ('outlines', 'outlines_talk_id_fkey'), ('outline_versions', 'outline_versions_outline_id_fkey'),
      ('scripts', 'scripts_talk_id_fkey'), ('scripts', 'scripts_outline_version_id_fkey'),
      ('script_versions', 'script_versions_script_id_fkey'), ('claims', 'claims_script_version_id_fkey'))));
select tests.check('ASTRA-1: the single-column keys were replaced, not doubled (PostgREST embeds stay unambiguous)',
  (select count(*) = 6 from pg_constraint where contype = 'f' and (conrelid::regclass::text, confrelid::regclass::text) in (
    ('outlines', 'talks'), ('outline_versions', 'outlines'), ('scripts', 'talks'), ('scripts', 'outline_versions'),
    ('script_versions', 'scripts'), ('claims', 'script_versions'))));
select tests.check('ASTRA-1: (id, user_id) is unique on the five parents',
  (select count(*) = 5 from pg_constraint where contype = 'u' and conname in ('talks_id_user_id_key', 'outlines_id_user_id_key',
    'outline_versions_id_user_id_key', 'scripts_id_user_id_key', 'script_versions_id_user_id_key')));
select tests.check('ASTRA-1: the audit table is closed to members',
  (select relrowsecurity from pg_class where oid = 'public.ownership_audit_0033'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'ownership_audit_0033')
  and not has_table_privilege('authenticated', 'public.ownership_audit_0033', 'select'));

select tests.expect_error('ASTRA-1: an outline version of A under B''s outline is refused',
  $q$insert into public.outline_versions (user_id, outline_id, version, doc) values ('a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-00000000000b', 7, '{"sections":[]}')$q$,
  'outline_versions_outline_id_fkey');
select tests.expect_error('ASTRA-1: a script version of A under B''s script is refused',
  $q$insert into public.script_versions (user_id, script_id, version, doc) values ('a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-00000000000b', 7, '{"sections":[]}')$q$,
  'script_versions_script_id_fkey');
select tests.expect_error('ASTRA-1: a script of A on B''s outline version is refused',
  $q$insert into public.scripts (user_id, talk_id, outline_version_id) values ('a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000a3', 'a5a30000-0000-0000-0000-00000000000b')$q$,
  'scripts_outline_version_id_fkey');
select tests.expect_error('ASTRA-1: an outline of A on B''s talk is refused',
  $q$insert into public.outlines (user_id, talk_id) values ('a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000b3')$q$,
  'outlines_talk_id_fkey');
select tests.expect_error('ASTRA-1: a claim of A on B''s script version is refused',
  $q$insert into public.claims (user_id, script_version_id, text) values ('a5a00000-0000-0000-0000-000000000003', 'a5a50000-0000-0000-0000-00000000000b', 'x')$q$,
  'claims_script_version_id_fkey');
select tests.expect_error('ASTRA-1: a script cannot be locked to another script''s version',
  $q$update public.scripts set locked_version_id = 'a5a50000-0000-0000-0000-00000000000b' where id = 'a5a40000-0000-0000-0000-00000000000a'$q$,
  'LOCKED_VERSION_MISMATCH');
select tests.check('ASTRA-1: a script can be locked to its own version',
  tests.outcome($q$update public.scripts set locked_version_id = 'a5a50000-0000-0000-0000-00000000000a' where id = 'a5a40000-0000-0000-0000-00000000000a'$q$) = 'ok:1');
update public.scripts set locked_version_id = null where id = 'a5a40000-0000-0000-0000-00000000000a';

-- ---------------------------------------------------------------------------------------------------
-- A database as 0033 can find it: put two keys and the two indexes back to their old shape and add the rows the
-- audit describes, then run the migration again.
-- ---------------------------------------------------------------------------------------------------
alter table public.outline_versions drop constraint outline_versions_outline_id_fkey;
alter table public.outline_versions add constraint outline_versions_outline_id_fkey foreign key (outline_id) references public.outlines (id) on delete cascade;
alter table public.script_versions drop constraint script_versions_script_id_fkey;
alter table public.script_versions add constraint script_versions_script_id_fkey foreign key (script_id) references public.scripts (id) on delete cascade;
drop index public.outlines_one_per_talk;
drop index public.scripts_one_per_talk;

-- ASTRA-1: versions owned by A under B's outline and script, and a script of A on B's talk.
insert into public.outline_versions (id, user_id, outline_id, version, doc) values
  ('a5a30000-0000-0000-0000-0000000000ff', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-00000000000b', 2, '{"sections":[]}');
insert into public.script_versions (id, user_id, script_id, version, doc, rubric, rubric_slot_minutes, rubric_wpm, rubric_requested_at) values
  ('a5a50000-0000-0000-0000-0000000000ff', 'a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-00000000000b', 2, '{"sections":[]}',
    (select jsonb_build_object('scores', jsonb_agg(jsonb_build_object('criterion', n, 'level', 3))) from generate_series(1, 11) n), 10, 150, now());
set local session_replication_role = replica;
insert into public.scripts (id, user_id, talk_id, outline_version_id, draft_doc, draft_id, draft_started_at, locked_version_id) values
  ('a5a40000-0000-0000-0000-0000000000ff', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000b4', 'a5a30000-0000-0000-0000-00000000000a',
    '{"sections":[{"id":"s1","text":""}]}', 'a5a60000-0000-0000-0000-0000000000ff', now(), 'a5a50000-0000-0000-0000-00000000000a');
set local session_replication_role = origin;

-- ASTRA-22: two outlines and two scripts for one talk, each outline with a final version.
insert into public.outlines (id, user_id, talk_id, created_at) values
  ('a5a20000-0000-0000-0000-0000000000d1', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad', now() - interval '3 days'),
  ('a5a20000-0000-0000-0000-0000000000d2', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad', now() - interval '2 days');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status, finalized_at) values
  ('a5a30000-0000-0000-0000-0000000000d1', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-0000000000d1', 1, '{"sections":[],"n":"d1v1"}', 'draft', null),
  ('a5a30000-0000-0000-0000-0000000000d2', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-0000000000d1', 2, '{"sections":[],"n":"d1v2"}', 'final', now() - interval '2 days'),
  ('a5a30000-0000-0000-0000-0000000000d3', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-0000000000d2', 1, '{"sections":[],"n":"d2v1"}', 'draft', null),
  ('a5a30000-0000-0000-0000-0000000000d4', 'a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-0000000000d2', 2, '{"sections":[],"n":"d2v2"}', 'final', now() - interval '1 day');
insert into public.scripts (id, user_id, talk_id, outline_version_id, created_at, draft_doc, draft_id, draft_started_at, organizer_script_deadline) values
  ('a5a40000-0000-0000-0000-0000000000d1', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad', 'a5a30000-0000-0000-0000-0000000000d2',
    now() - interval '3 days', '{"sections":[{"id":"s1","text":"unfinished"}]}', 'a5a60000-0000-0000-0000-0000000000d1', now(), current_date + 20),
  ('a5a40000-0000-0000-0000-0000000000d2', 'a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad', 'a5a30000-0000-0000-0000-0000000000d4',
    now() - interval '2 days', null, null, null, null);
insert into public.script_versions (id, user_id, script_id, version, doc) values
  ('a5a50000-0000-0000-0000-0000000000d1', 'a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-0000000000d1', 1, '{"sections":[],"n":"d1v1"}'),
  ('a5a50000-0000-0000-0000-0000000000d2', 'a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-0000000000d1', 2, '{"sections":[],"n":"d1v2"}'),
  ('a5a50000-0000-0000-0000-0000000000d3', 'a5a00000-0000-0000-0000-000000000003', 'a5a40000-0000-0000-0000-0000000000d2', 1, '{"sections":[],"n":"d2v1"}');
update public.scripts set locked_version_id = 'a5a50000-0000-0000-0000-0000000000d3', locked_at = now() where id = 'a5a40000-0000-0000-0000-0000000000d2';

-- A third outline for that talk, owned by B with a version of B's: merging it under A's outline makes a new mismatch.
set local session_replication_role = replica;
insert into public.outlines (id, user_id, talk_id, created_at) values
  ('a5a20000-0000-0000-0000-0000000000e1', 'a5a00000-0000-0000-0000-000000000006', 'a5a10000-0000-0000-0000-0000000000ad', now() - interval '1 day');
insert into public.outline_versions (id, user_id, outline_id, version, doc) values
  ('a5a30000-0000-0000-0000-0000000000e1', 'a5a00000-0000-0000-0000-000000000006', 'a5a20000-0000-0000-0000-0000000000e1', 1, '{"sections":[],"n":"e1v1"}');
set local session_replication_role = origin;

-- ASTRA-27: a refund total stored before refunds were dated, and an invoice a dispute closed as 'refunded'.
insert into public.stripe_payment_refunds (object_id, amount_cents, refunded_at, verified) values ('pi_a5_legacy', 300, now() - interval '40 days', true);
insert into public.invoices (id, user_id, amount_paid_cents, status, paid_at, disputed_cents) values
  ('in_a5_legacy', 'a5a00000-0000-0000-0000-000000000018', 500, 'refunded', now() - interval '50 days', 500);
insert into public.stripe_payment_disputes (id, invoice_id, payment_id, amount_cents, state, event_created) values
  ('dp_a5_legacy', 'in_a5_legacy', null, 500, 'lost', now() - interval '45 days');

-- ASTRA-3: a paid reservation from before applied_at existed is not waiting for its plan.
alter table public.founding_seat_reservations drop column applied_at;
insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolution, resolved_at, subscription_id) values
  ('cs_a5_old', 'a5a00000-0000-0000-0000-000000000012', 'regular', 'paid', now() - interval '1 hour', 'sub_a5_old');

-- ASTRA-19: a Ready application without a pass (what the old trigger order left behind).
set local session_replication_role = replica;
insert into public.applications (id, user_id, talk_id, event_name_manual, cycle_year, status, readiness_passed, updated_at) values
  ('a5a70000-0000-0000-0000-0000000000f1', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', 'TEDxLeftBehind', 2040, 'ready', false, now() - interval '9 days');
set local session_replication_role = origin;

-- ASTRA-35: a checklist saved before items had ids.
insert into public.launch_plans (talk_id, user_id, plan) values
  ('a5a10000-0000-0000-0000-000000000006', 'a5a00000-0000-0000-0000-000000000006',
    '[{"text":"tell the organizer","done":true},{"text":"post the link","done":false},{"id":"kept","text":"thank the team","done":false}]');

-- ASTRA-25: events imported without their organizer.
insert into public.organizers (id, name, website_domain) values
  ('a5a80000-0000-0000-0000-000000000001', 'Unique Host Org', 'https://www.uniquea5.example.org/about'),
  ('a5a80000-0000-0000-0000-000000000002', 'Shared Host Org 1', 'shareda5.example.org'),
  ('a5a80000-0000-0000-0000-000000000003', 'Shared Host Org 2', 'www.shareda5.example.org');
insert into public.events (id, name, organizer_website_url) values
  ('a5a90000-0000-0000-0000-000000000001', 'TEDxUniqueHost', 'https://uniquea5.example.org/apply?year=2040'),
  ('a5a90000-0000-0000-0000-000000000002', 'TEDxSharedHost', 'https://shareda5.example.org/'),
  ('a5a90000-0000-0000-0000-000000000003', 'TEDxNoSuchHost', 'https://nobodya5.example.org/');

set local client_min_messages = error;
\ir ../supabase/migrations/0033_astra_audit_fixes.sql
set local client_min_messages = warning;

-- ---------------------------------------------------------------------------------------------------
-- S1. Ownership and uniqueness
-- ---------------------------------------------------------------------------------------------------
select tests.check('ASTRA-1: the audit lists every mismatched row it found',
  (select count(*) = 3 from public.ownership_audit_0033 where (tbl, row_id) in (
    ('outline_versions', 'a5a30000-0000-0000-0000-0000000000ff'), ('script_versions', 'a5a50000-0000-0000-0000-0000000000ff'),
    ('scripts', 'a5a40000-0000-0000-0000-0000000000ff')) and detail not like 'locked version%')
  and exists (select 1 from public.ownership_audit_0033 where tbl = 'scripts' and row_id = 'a5a40000-0000-0000-0000-0000000000ff' and detail like 'locked version%'),
  (select string_agg(tbl || ' ' || detail, '; ') from public.ownership_audit_0033));
select tests.check('ASTRA-1: the audit also lists a mismatch the merge of duplicate outlines made',
  exists (select 1 from public.ownership_audit_0033 where tbl = 'outlines' and row_id = 'a5a20000-0000-0000-0000-0000000000e1')
  and exists (select 1 from public.ownership_audit_0033 where tbl = 'outline_versions' and row_id = 'a5a30000-0000-0000-0000-0000000000e1'
    and detail like '%outline a5a20000-0000-0000-0000-0000000000d1 owned by a5a00000-0000-0000-0000-000000000003')
  and (select outline_id = 'a5a20000-0000-0000-0000-0000000000d1' and version = 5 from public.outline_versions where id = 'a5a30000-0000-0000-0000-0000000000e1')
  and not exists (select 1 from public.outlines where id = 'a5a20000-0000-0000-0000-0000000000e1'));
select tests.check('ASTRA-1: the audit scan is not callable through the API',
  not has_function_privilege('authenticated', 'public.scan_ownership_0033()', 'execute')
  and not has_function_privilege('service_role', 'public.scan_ownership_0033()', 'execute'));
select tests.check('ASTRA-1: old mismatched rows leave the key unvalidated instead of failing the migration',
  (select count(*) = 2 and not bool_or(convalidated) from pg_constraint where cardinality(conkey) = 2
    and conname in ('outline_versions_outline_id_fkey', 'script_versions_script_id_fkey')));
select tests.expect_error('ASTRA-1: an unvalidated key still checks new rows',
  $q$insert into public.outline_versions (user_id, outline_id, version, doc) values ('a5a00000-0000-0000-0000-000000000003', 'a5a20000-0000-0000-0000-00000000000b', 8, '{"sections":[]}')$q$,
  'outline_versions_outline_id_fkey');

do $$
declare
  a uuid := 'a5a00000-0000-0000-0000-000000000003';
  b uuid := 'a5a00000-0000-0000-0000-000000000006';
  full_rubric jsonb := (select jsonb_build_object('scores', jsonb_agg(jsonb_build_object('criterion', n, 'level', 3))) from generate_series(1, 11) n);
  verdict text;
begin
  perform tests.act_as(a);
  perform tests.expect_error('ASTRA-1: finalize_outline does not follow A''s version into B''s outline',
    $q$select public.finalize_outline('a5a30000-0000-0000-0000-0000000000ff')$q$, 'NOT_FOUND');
  perform tests.expect_error('ASTRA-1: lock_script does not follow A''s version into B''s script',
    $q$select public.lock_script('a5a50000-0000-0000-0000-0000000000ff')$q$, 'NOT_FOUND');
  verdict := public.save_script_rubric('a5a50000-0000-0000-0000-0000000000ff', jsonb_set(full_rubric, '{scores,0,level}', '4'), 10, 150, now() + interval '1 minute');
  perform tests.expect_error('ASTRA-1: unlock_script ignores a script on another member''s talk',
    $q$select public.unlock_script('a5a40000-0000-0000-0000-0000000000ff', 'A reason long enough')$q$, 'NOTHING_LOCKED');
  perform tests.expect_error('ASTRA-1: save_script_section ignores a script on another member''s talk',
    $q$select public.save_script_section('a5a40000-0000-0000-0000-0000000000ff', 'a5a60000-0000-0000-0000-0000000000ff', 's1', '{"text":"written"}')$q$, 'SCRIPT_DRAFT_CHANGED');
  perform tests.expect_error('ASTRA-1: finish_script_draft ignores a script on another member''s talk',
    $q$select public.finish_script_draft('a5a40000-0000-0000-0000-0000000000ff', 'a5a60000-0000-0000-0000-0000000000ff', 0, '{"word_count":1,"est_seconds":1}')$q$, 'SCRIPT_DRAFT_CHANGED');
  perform tests.act_as(null);
  perform tests.check('ASTRA-1: save_script_rubric does not score a version in another member''s script',
    verdict = 'settings_changed' and (select rubric = full_rubric from public.script_versions where id = 'a5a50000-0000-0000-0000-0000000000ff'), verdict);
  perform tests.check('ASTRA-1: B''s outline, script and talk are untouched',
    (select status = 'final' from public.outline_versions where id = 'a5a30000-0000-0000-0000-00000000000b')
    and (select status = 'draft' from public.outline_versions where id = 'a5a30000-0000-0000-0000-0000000000ff')
    and (select locked_version_id is null from public.scripts where id = 'a5a40000-0000-0000-0000-00000000000b')
    and (select stage = 'position' from public.talks where id = 'a5a10000-0000-0000-0000-000000000006')
    and (select locked_version_id is not null and draft_doc->'sections'->0->>'text' = '' from public.scripts where id = 'a5a40000-0000-0000-0000-0000000000ff'));

  -- The same functions still work on a member's own rows.
  perform tests.act_as(a);
  perform public.finalize_outline('a5a30000-0000-0000-0000-00000000000a');
  verdict := public.save_script_rubric('a5a50000-0000-0000-0000-00000000000a', full_rubric, 10, 150, now());
  perform public.lock_script('a5a50000-0000-0000-0000-00000000000a');
  perform tests.act_as(null);
  perform tests.check('ASTRA-1: a member''s own outline and script still finalize, score and lock',
    verdict = 'saved' and (select stage = 'rehearse' from public.talks where id = 'a5a10000-0000-0000-0000-000000000003')
    and (select locked_version_id = 'a5a50000-0000-0000-0000-00000000000a' from public.scripts where id = 'a5a40000-0000-0000-0000-00000000000a'), verdict);
  perform tests.act_as(a);
  perform public.unlock_script('a5a40000-0000-0000-0000-00000000000a', 'Rewriting the close');
  perform tests.act_as(null);
  perform tests.check('ASTRA-1: a member''s own script still unlocks',
    (select locked_version_id is null from public.scripts where id = 'a5a40000-0000-0000-0000-00000000000a'));
end $$;

-- ASTRA-22 (C14)
select tests.check('ASTRA-22: duplicate outlines become one, the oldest of equals',
  (select count(*) = 1 and bool_and(id = 'a5a20000-0000-0000-0000-0000000000d1') from public.outlines where talk_id = 'a5a10000-0000-0000-0000-0000000000ad'));
select tests.check('ASTRA-22: every outline version is kept, with its own number and its text',
  (select count(*) = 4 and count(distinct version) = 4 and bool_and(outline_id = 'a5a20000-0000-0000-0000-0000000000d1')
      and bool_and(doc->>'n' = case right(id::text, 2) when 'd1' then 'd1v1' when 'd2' then 'd1v2' when 'd3' then 'd2v1' else 'd2v2' end)
    from public.outline_versions where id::text like 'a5a30000-0000-0000-0000-0000000000d_'),
  (select string_agg(right(id::text, 2) || '=' || version, ',' order by version) from public.outline_versions where id::text like 'a5a30000-0000-0000-0000-0000000000d_'));
select tests.check('ASTRA-22: one final outline version remains, the one finalized last',
  (select count(*) filter (where status = 'final') = 1 and bool_or(status = 'final' and id = 'a5a30000-0000-0000-0000-0000000000d4')
    from public.outline_versions where outline_id = 'a5a20000-0000-0000-0000-0000000000d1'));
select tests.check('ASTRA-22: duplicate scripts become one, the locked one',
  (select count(*) = 1 and bool_and(id = 'a5a40000-0000-0000-0000-0000000000d2' and locked_version_id = 'a5a50000-0000-0000-0000-0000000000d3')
    from public.scripts where talk_id = 'a5a10000-0000-0000-0000-0000000000ad'));
select tests.check('ASTRA-22: every script version is kept, with its own number',
  (select count(*) = 3 and count(distinct version) = 3 and bool_and(script_id = 'a5a40000-0000-0000-0000-0000000000d2')
    from public.script_versions where id::text like 'a5a50000-0000-0000-0000-0000000000d_'));
select tests.check('ASTRA-22: the unfinished draft and the deadline move to the kept script',
  (select draft_doc->'sections'->0->>'text' = 'unfinished' and draft_id = 'a5a60000-0000-0000-0000-0000000000d1' and organizer_script_deadline = current_date + 20
    from public.scripts where id = 'a5a40000-0000-0000-0000-0000000000d2'));
select tests.check('ASTRA-22: each merge is written to the audit log',
  (select count(*) = 2 from public.audit_log where action in ('outline.merge_duplicates', 'script.merge_duplicates')
    and details->>'talk_id' = 'a5a10000-0000-0000-0000-0000000000ad'));
select tests.check('ASTRA-22 (C14): a second outline for a talk is a unique violation on outlines_one_per_talk',
  tests.outcome($q$insert into public.outlines (user_id, talk_id) values ('a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad')$q$) like '23505 %outlines_one_per_talk%');
select tests.check('ASTRA-22 (C14): a second script for a talk is a unique violation on scripts_one_per_talk',
  tests.outcome($q$insert into public.scripts (user_id, talk_id, outline_version_id) values ('a5a00000-0000-0000-0000-000000000003', 'a5a10000-0000-0000-0000-0000000000ad', 'a5a30000-0000-0000-0000-0000000000d4')$q$) like '23505 %scripts_one_per_talk%');
select tests.check('ASTRA-22: the indexes are plain indexes, not constraints',
  (select count(*) = 2 from pg_indexes where indexname in ('outlines_one_per_talk', 'scripts_one_per_talk') and indexdef like 'CREATE UNIQUE INDEX%(talk_id)')
  and not exists (select 1 from pg_constraint where conname in ('outlines_one_per_talk', 'scripts_one_per_talk')));

-- ---------------------------------------------------------------------------------------------------
-- S2. Entitlements
-- ---------------------------------------------------------------------------------------------------
-- ASTRA-2 (C13). What the expired-Spark member saved while they had access:
insert into public.story_bank (user_id, talk_id) values ('a5a00000-0000-0000-0000-000000000002', 'a5a10000-0000-0000-0000-000000000002');
insert into public.speaker_one_sheets (talk_id, user_id) values ('a5a10000-0000-0000-0000-000000000002', 'a5a00000-0000-0000-0000-000000000002');
insert into public.clip_plans (user_id, talk_id, clips) values ('a5a00000-0000-0000-0000-000000000002', 'a5a10000-0000-0000-0000-000000000002', '[]');
insert into public.talk_stats (talk_id, on_date, views) values ('a5a10000-0000-0000-0000-000000000002', current_date - 1, 3);
insert into public.timed_runs (user_id, talk_id, duration_s) values ('a5a00000-0000-0000-0000-000000000002', 'a5a10000-0000-0000-0000-000000000002', 45);

select tests.check('ASTRA-2 (C13): member_can_write exists for signed-in members only',
  has_function_privilege('authenticated', 'public.member_can_write()', 'execute')
  and not has_function_privilege('anon', 'public.member_can_write()', 'execute'));
select tests.check('ASTRA-2: every paid table asks for membership on insert and update, and never on select or delete',
  (select count(*) = 30 and count(*) filter (where cmd = 'INSERT') = 15 from pg_policies
    where schemaname = 'public' and cmd in ('INSERT', 'UPDATE') and with_check like '%member_can_write()%'
      and tablename in ('quote_kits', 'pitch_articles', 'slides_checklists', 'story_bank', 'title_workshops', 'interview_preps',
        'organizer_research', 'speaker_one_sheets', 'stage_ladder_plans', 'clip_plans', 'press_kits', 'outcomes', 'timed_runs', 'talk_stats',
        'beats'))
  and not exists (select 1 from pg_policies where schemaname = 'public'
    and (qual like '%member_can_write%' or (cmd in ('SELECT', 'DELETE') and with_check like '%member_can_write%')))
  and not exists (select 1 from pg_policies where tablename = 'celebration_dismissals' and with_check like '%member_can_write%'));
select tests.check('ASTRA-2: the application ownership clause of 0023 is kept',
  (select count(*) = 4 from pg_policies where tablename in ('interview_preps', 'organizer_research') and cmd in ('INSERT', 'UPDATE')
    and with_check like '%application_id IS NULL%' and with_check like '%member_can_write()%'));

do $$
declare
  who record;
  write record;
  got text;
  allowed integer := 0;
  refused integer := 0;
begin
  for who in select * from (values
    ('trial', '01', true), ('expired Spark', '02', false), ('paid', '03', true), ('paused plan', '04', false), ('removed', '05', false)
  ) as m(label, n, may_write) loop
    perform tests.act_as(('a5a00000-0000-0000-0000-0000000000' || who.n)::uuid);
    for write in select * from (values
      ('story_bank', $q$insert into public.story_bank (user_id, talk_id) values (auth.uid(), %L)$q$),
      ('speaker_one_sheets', $q$insert into public.speaker_one_sheets (talk_id, user_id) values (%L, auth.uid())$q$),
      ('clip_plans', $q$insert into public.clip_plans (user_id, talk_id, clips) values (auth.uid(), %L, '[]')$q$),
      ('talk_stats', $q$insert into public.talk_stats (talk_id, on_date, views) values (%L, current_date, 5)$q$),
      ('timed_runs', $q$insert into public.timed_runs (user_id, talk_id, duration_s) values (auth.uid(), %L, 61)$q$),
      ('save_timed_run', $q$select public.save_timed_run(%L, 62)$q$)
    ) as w(target, statement) loop
      got := tests.outcome(format(write.statement, 'a5a10000-0000-0000-0000-0000000000' || who.n));
      if who.may_write and got like 'ok:%' then allowed := allowed + 1;
      elsif not who.may_write and (got like '42501 %row-level security%' or got like '42501 MEMBERSHIP_REQUIRED%') then refused := refused + 1;
      else perform tests.check('ASTRA-2: unexpected result for ' || who.label || ' writing ' || write.target, false, got);
      end if;
    end loop;
    perform tests.act_as(null);
  end loop;
  perform tests.check('ASTRA-2: trial and paid members can insert into every paid table and save a run',
    allowed = 12, allowed::text);
  perform tests.check('ASTRA-2: expired, paused and removed members are refused every one of those writes',
    refused = 18, refused::text);

  -- Updates: allowed for a member, an error (not a silent no-op) for a member whose access ended.
  perform tests.act_as('a5a00000-0000-0000-0000-000000000003');
  perform tests.check('ASTRA-2: a paid member can update their rows',
    tests.outcome($q$update public.story_bank set title = 'mine' where user_id = auth.uid()$q$) = 'ok:1'
    and tests.outcome($q$update public.speaker_one_sheets set content = '{"a":1}' where user_id = auth.uid()$q$) = 'ok:1'
    and tests.outcome($q$update public.clip_plans set clips = '[{"a":1}]' where user_id = auth.uid()$q$) = 'ok:1'
    and tests.outcome($q$update public.talk_stats set views = 6 where talk_id = 'a5a10000-0000-0000-0000-000000000003'$q$) = 'ok:1');
  perform tests.act_as('a5a00000-0000-0000-0000-000000000002');
  perform tests.check('ASTRA-2: an expired Spark member cannot update, and is told so',
    tests.outcome($q$update public.story_bank set title = 'mine' where user_id = auth.uid()$q$) like '42501 %row-level security%'
    and tests.outcome($q$update public.speaker_one_sheets set content = '{"a":1}' where user_id = auth.uid()$q$) like '42501 %row-level security%'
    and tests.outcome($q$update public.clip_plans set clips = '[{"a":1}]' where user_id = auth.uid()$q$) like '42501 %row-level security%'
    and tests.outcome($q$update public.talk_stats set views = 6 where talk_id = 'a5a10000-0000-0000-0000-000000000002'$q$) like '42501 %row-level security%'
    and tests.outcome($q$update public.timed_runs set duration_s = 50 where user_id = auth.uid()$q$) like '42501 %row-level security%');
  perform tests.check('ASTRA-2 (D5): an expired Spark member can still read what they saved',
    (select count(*) = 1 from public.story_bank) and (select count(*) = 1 from public.speaker_one_sheets) and (select count(*) = 1 from public.clip_plans)
    and (select count(*) = 1 from public.talk_stats) and (select count(*) = 1 from public.timed_runs));
  perform tests.check('ASTRA-2 (D5): an expired Spark member can still delete what they saved',
    tests.outcome('delete from public.story_bank where user_id = auth.uid()') = 'ok:1'
    and tests.outcome('delete from public.speaker_one_sheets where user_id = auth.uid()') = 'ok:1'
    and tests.outcome('delete from public.clip_plans where user_id = auth.uid()') = 'ok:1'
    and tests.outcome($q$delete from public.talk_stats where talk_id = 'a5a10000-0000-0000-0000-000000000002'$q$) = 'ok:1'
    and tests.outcome('delete from public.timed_runs where user_id = auth.uid()') = 'ok:1');
  perform tests.act_as(null);
end $$;

-- The Deliver functions run with owner rights, so they carry the membership test themselves.
insert into public.beats (id, user_id, script_version_id, "order", section_id, text, first_words) values
  ('a5aa0000-0000-0000-0000-000000000001', 'a5a00000-0000-0000-0000-000000000003', 'a5a50000-0000-0000-0000-00000000000a', 1, 's1', 'Hello there.', 'Hello there');
update public.memberships set plan = 'spark', plan_ends_at = null where user_id = 'a5a00000-0000-0000-0000-000000000003';
select tests.act_as('a5a00000-0000-0000-0000-000000000003');
select tests.expect_error('ASTRA-2: build_beat_map needs membership',
  $q$select public.build_beat_map('a5a50000-0000-0000-0000-00000000000a', '[{"order":1,"section_id":"s1","text":"Hello there. Goodbye now."}]')$q$, 'MEMBERSHIP_REQUIRED');
select tests.expect_error('ASTRA-2: update_beat needs membership',
  $q$select public.update_beat('a5aa0000-0000-0000-0000-000000000001', 'Hello', null)$q$, 'MEMBERSHIP_REQUIRED');
select tests.expect_error('ASTRA-2: record_drill_result needs membership',
  $q$select public.record_drill_result('a5aa0000-0000-0000-0000-000000000001', 'hit')$q$, 'MEMBERSHIP_REQUIRED');
select tests.check('ASTRA-2 (C13): MEMBERSHIP_REQUIRED is raised as insufficient_privilege',
  tests.outcome($q$select public.save_timed_run('a5a10000-0000-0000-0000-000000000003', 63)$q$) like '42501 MEMBERSHIP_REQUIRED%');
select tests.check('ASTRA-2: beats are closed to direct writes too',
  tests.outcome($q$update public.beats set stage_note = 'x' where id = 'a5aa0000-0000-0000-0000-000000000001'$q$) like '42501 %row-level security%');
select tests.act_as(null);
update public.memberships set plan = 'regular', plan_ends_at = now() + interval '30 days' where user_id = 'a5a00000-0000-0000-0000-000000000003';
select tests.act_as('a5a00000-0000-0000-0000-000000000003');
select tests.check('ASTRA-2: a member can still edit a beat and record a drill',
  tests.outcome($q$select public.update_beat('a5aa0000-0000-0000-0000-000000000001', 'Hello', 'pause here')$q$) like 'ok:%'
  and tests.outcome($q$select public.record_drill_result('a5aa0000-0000-0000-0000-000000000001', 'hit')$q$) like 'ok:%');
select tests.act_as(null);

-- ASTRA-13: an extension carries the member allowances for as long as it lasts.
do $$
declare
  spark uuid := 'a5a00000-0000-0000-0000-000000000002';
  period date := date_trunc('month', now() at time zone 'utc')::date;
begin
  perform public.ensure_allowance_row(spark);
  perform tests.check('ASTRA-13: an expired Spark member has no writing allowances',
    (select (tailored_applications_allowed, outlines_allowed, script_drafts_allowed, editing_passes_allowed) = (0, 0, 0, 0)
      from public.allowances where user_id = spark and period_start = period));
  perform tests.act_as('a5a00000-0000-0000-0000-000000000007');
  perform public.admin_grant_extension(spark, now() + interval '7 days');
  perform tests.act_as(null);
  perform tests.check('ASTRA-13: granting an extension gives the member allowances at once',
    (select (tailored_applications_allowed, outlines_allowed, script_drafts_allowed, editing_passes_allowed) = (15, 5, 3, 30)
      from public.allowances where user_id = spark and period_start = period));
  perform tests.check('ASTRA-13: an outline can be used under the extension',
    (public.consume_allowance(spark, 'outline')).outlines_used = 1);
  perform tests.act_as(spark);
  perform tests.check('ASTRA-13: the extension also opens the paid tables',
    tests.outcome($q$insert into public.story_bank (user_id, talk_id) values (auth.uid(), 'a5a10000-0000-0000-0000-000000000002')$q$) = 'ok:1');
  perform tests.act_as(null);
  update public.memberships set extension_until = now() - interval '1 minute' where user_id = spark;
  perform tests.expect_error('ASTRA-13: when the extension ends, the next use is refused',
    format('select public.consume_allowance(%L, %L)', spark, 'outline'), 'ALLOWANCE_EXHAUSTED');
  update public.memberships set extension_until = null where user_id = spark;
  perform tests.check('ASTRA-13: an open-ended extension counts',
    (public.consume_allowance(spark, 'outline')).outlines_used = 2);
  update public.memberships set extension_active = false where user_id = spark;
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S3. Billing
-- ---------------------------------------------------------------------------------------------------
-- ASTRA-3 (C7, C8, C9)
select tests.check('ASTRA-3: reservations paid before 0033 count as applied',
  (select applied_at = resolved_at from public.founding_seat_reservations where checkout_session_id = 'cs_a5_old'));
do $$
declare
  u uuid := 'a5a00000-0000-0000-0000-000000000011';
  u2 uuid := 'a5a00000-0000-0000-0000-000000000012';
  token text;
  verdict text;
  done boolean;
  applied timestamptz;
  ends timestamptz := now() + interval '30 days';
  snapshot jsonb;
begin
  token := public.claim_plan_checkout(u);
  perform tests.check('ASTRA-3: a first checkout is claimed and recorded',
    token like 'pending:%' and public.record_plan_checkout(u, token, 'cs_a5_a', 'regular', false, now() + interval '1 hour'));
  verdict := public.settle_plan_checkout(u, 'cs_a5_a', now(), 'regular', 'sub_a5_a');
  perform tests.check('ASTRA-3: the first payment is the plan, not applied yet',
    verdict = 'paid' and (select applied_at is null from public.founding_seat_reservations where checkout_session_id = 'cs_a5_a'), verdict);

  -- Paid, but the plan is not applied yet (the webhook is between its two steps, or failed and will be retried).
  perform tests.check('ASTRA-3 (C8): a paid, unapplied checkout blocks a new claim with ALREADY_MEMBER',
    tests.outcome(format('select public.claim_plan_checkout(%L)', u)) like '23514 ALREADY_MEMBER%');
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier) values ('pending:a5-second', u, 'regular');
  perform tests.check('ASTRA-3 (C8): it also stops a second session from being recorded',
    not public.record_plan_checkout(u, 'pending:a5-second', 'cs_a5_b', 'regular', false, now() + interval '1 hour'));
  perform tests.check('ASTRA-3: a second payment arriving in that window is a duplicate',
    public.settle_plan_checkout(u, 'cs_a5_window', now() - interval '1 minute', 'regular', 'sub_a5_window') = 'duplicate');
  update public.founding_seat_reservations set resolved_at = now() - interval '4 days' where checkout_session_id = 'cs_a5_a';
  perform tests.check('ASTRA-3: after three days an unapplied payment stops blocking',
    tests.outcome(format('select public.claim_plan_checkout(%L, %L)', u, 'pending:a5-none')) like 'ok:%');
  update public.founding_seat_reservations set resolved_at = now() - interval '1 hour' where checkout_session_id = 'cs_a5_a';

  -- The plan is applied.
  snapshot := jsonb_build_object('id', 'sub_a5_a', 'user_id', u, 'stripe_customer_id', 'cus_a5', 'status', 'active', 'plan', 'regular',
    'billing_period', 'monthly', 'founding_price', false, 'price_id', 'price_a5', 'amount_cents', 9700,
    'current_period_end', ends, 'last_event_created', now() - interval '1 hour');
  applied := public.apply_checkout_snapshot(u, 'cs_a5_a', snapshot);
  perform tests.check('ASTRA-3 (C8): applying the checkout stamps applied_at and grants the plan',
    applied = ends and public.has_paid_plan(u)
    and (select applied_at is not null from public.founding_seat_reservations where checkout_session_id = 'cs_a5_a'), applied::text);
  perform tests.check('ASTRA-3 (C8): a member with a plan cannot claim a checkout',
    tests.outcome(format('select public.claim_plan_checkout(%L)', u)) like '23514 ALREADY_MEMBER%');
  perform tests.check('ASTRA-3 (C8): or record one',
    not public.record_plan_checkout(u, 'pending:a5-second', 'cs_a5_b', 'regular', false, now() + interval '1 hour'));

  -- The audit sequence: a second session, created after the first was settled, is paid while the first subscription runs.
  update public.founding_seat_reservations set checkout_session_id = 'cs_a5_b', created_at = now() - interval '30 minutes'
    where checkout_session_id = 'pending:a5-second';
  verdict := public.settle_plan_checkout(u, 'cs_a5_b', now(), 'regular', 'sub_a5_b');
  perform tests.check('ASTRA-3 (C7): a payment beside a running subscription is a duplicate, whenever its session was made',
    verdict = 'duplicate' and public.settle_plan_checkout(u, 'cs_a5_b', now(), 'regular', 'sub_a5_b') = 'duplicate'
    and (select resolution = 'duplicate' and refund_reason is null and subscription_id = 'sub_a5_b'
      from public.founding_seat_reservations where checkout_session_id = 'cs_a5_b'), verdict);
  perform tests.check('ASTRA-3: a settled checkout keeps its verdict',
    public.settle_plan_checkout(u, 'cs_a5_a', now(), 'regular', 'sub_a5_a') = 'paid');

  -- The plan ends; buying again is an ordinary purchase.
  update public.subscriptions set status = 'canceled' where id = 'sub_a5_a';
  update public.memberships set plan = 'spark', plan_ends_at = null where user_id = u;
  token := public.claim_plan_checkout(u);
  done := public.record_plan_checkout(u, token, 'cs_a5_c', 'regular', false, now() + interval '1 hour');
  verdict := public.settle_plan_checkout(u, 'cs_a5_c', now(), 'regular', 'sub_a5_c');
  perform tests.check('ASTRA-3: once the subscription is canceled a new checkout is claimed and paid',
    token like 'pending:%' and done and verdict = 'paid', verdict);

  -- C9
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
    ('sub_a5_x', u2, 'cus_a5_2', 'active', 'regular', 'monthly', 'price_a5', 9700, now() - interval '2 days'),
    ('sub_a5_y', u2, 'cus_a5_2', 'past_due', 'regular', 'monthly', 'price_a5', 9700, now() - interval '1 day'),
    ('sub_a5_z', u2, 'cus_a5_2', 'canceled', 'regular', 'monthly', 'price_a5', 9700, now());
  perform tests.check('ASTRA-3 (C9): without an applied checkout the oldest running subscription is the plan',
    (select array_agg(s) = array['sub_a5_y'] from public.overlapping_plan_subscriptions(u2) s));
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolution, resolved_at, applied_at, subscription_id)
    values ('cs_a5_y', u2, 'regular', 'paid', now(), now(), 'sub_a5_y');
  perform tests.check('ASTRA-3 (C9): the checkout applied last names the plan; the others overlap',
    (select array_agg(s) = array['sub_a5_x'] from public.overlapping_plan_subscriptions(u2) s));
  perform tests.act_as('a5a00000-0000-0000-0000-000000000007');
  perform tests.check('ASTRA-27 (C12): admin_billing lists members charged for two plans',
    (select o->'subscriptions' = '["sub_a5_x","sub_a5_y"]' from jsonb_array_elements(public.admin_billing()->'overlapping_subscriptions') o where o->>'user_id' = u2::text));
  perform tests.act_as(null);
  done := public.mark_subscription_duplicate(u2, 'sub_a5_x', 'overlapping_plan') and public.mark_subscription_duplicate(u2, 'sub_a5_x', null);
  perform tests.check('ASTRA-3 (C9): a subscription is marked as a duplicate once, with its reason',
    done and (select count(*) = 1 and bool_and(resolution = 'duplicate' and refund_reason = 'overlapping_plan' and checkout_session_id = 'sub:sub_a5_x')
      from public.founding_seat_reservations where subscription_id = 'sub_a5_x'));
  perform tests.check('ASTRA-3 (C9): another member''s subscription is not marked',
    not public.mark_subscription_duplicate(u, 'sub_a5_y', 'overlapping_plan')
    and not public.mark_subscription_duplicate(u2, 'sub_a5_missing', 'overlapping_plan'));
  perform tests.check('ASTRA-3 (C9): a marked subscription no longer overlaps',
    not exists (select 1 from public.overlapping_plan_subscriptions(u2)));
  perform tests.act_as('a5a00000-0000-0000-0000-000000000007');
  perform tests.check('ASTRA-27 (C12): and leaves the admin list',
    not exists (select 1 from jsonb_array_elements(public.admin_billing()->'overlapping_subscriptions') o where o->>'user_id' = u2::text));
  perform tests.act_as(null);
  perform tests.check('ASTRA-3 (C9): both functions are for the server only',
    not has_function_privilege('authenticated', 'public.overlapping_plan_subscriptions(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.mark_subscription_duplicate(uuid, text, text)', 'execute')
    and has_function_privilege('service_role', 'public.overlapping_plan_subscriptions(uuid)', 'execute')
    and has_function_privilege('service_role', 'public.mark_subscription_duplicate(uuid, text, text)', 'execute'));
end $$;

-- ASTRA-4 (C7, C10)
do $$
declare
  a uuid := 'a5a00000-0000-0000-0000-000000000013';
  b uuid := 'a5a00000-0000-0000-0000-000000000014';
  c uuid := 'a5a00000-0000-0000-0000-000000000015';
  d uuid := 'a5a00000-0000-0000-0000-000000000016';
  e uuid := 'a5a00000-0000-0000-0000-000000000017';
  token text;
  pending text;
  verdict text;
  done boolean;
begin
  delete from public.founding_seat_holds;
  update public.founding_seats set total = 1, sold = 0, taken = 0 where id = true;

  perform tests.check('ASTRA-4: A holds the last seat and opens a checkout', public.claim_founding_seat(a) = 'founding');
  token := public.claim_plan_checkout(a);
  done := public.record_plan_checkout(a, token, 'cs_a5_fa', 'founding', true, now() + interval '1 hour');
  perform tests.check('ASTRA-4: A''s session is recorded with the seat',
    done and (select checkout_session_id = 'cs_a5_fa' from public.founding_seat_holds where user_id = a));
  update public.founding_seat_holds set held_at = now() - interval '2 hours' where user_id = a;
  update public.founding_seat_reservations set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where checkout_session_id = 'cs_a5_fa';
  verdict := tests.outcome(format('select public.claim_founding_seat(%L)', b));
  perform tests.check('ASTRA-4 (C10): a hold behind a real session is not freed by age',
    verdict like '23514 FOUNDING_SEATS_HELD%'
    and exists (select 1 from public.founding_seat_holds where user_id = a)
    and (select resolution is null from public.founding_seat_reservations where checkout_session_id = 'cs_a5_fa'));

  -- The app released A's hold (as it would after an operator action or a wrong answer from Stripe); B buys the seat.
  delete from public.founding_seat_holds where user_id = a;
  perform tests.check('ASTRA-4: B can now hold the seat', public.claim_founding_seat(b) = 'founding');
  token := public.claim_plan_checkout(b);
  perform public.record_plan_checkout(b, token, 'cs_a5_fb', 'founding', true, now() + interval '1 hour');
  verdict := public.settle_plan_checkout(b, 'cs_a5_fb', now(), 'founding', 'sub_a5_fb');
  perform tests.check('ASTRA-4 (C7): settling counts the seat in the same step',
    verdict = 'paid'
    and (select sold = 1 and taken = 1 from public.founding_seats)
    and (select seat_counted from public.founding_seat_reservations where checkout_session_id = 'cs_a5_fb')
    and not exists (select 1 from public.founding_seat_holds where user_id = b));
  update public.founding_seats set total = 2 where id = true;
  perform public.founding_seat_paid(b, 'cs_a5_fb');
  perform public.founding_seat_paid(b);
  perform tests.check('ASTRA-4: founding_seat_paid does not count a seat twice, with or without the session, even when a seat is free',
    (select sold = 1 from public.founding_seats));
  update public.founding_seats set total = 1 where id = true;

  verdict := public.settle_plan_checkout(a, 'cs_a5_fa', now(), 'founding', 'sub_a5_fa');
  perform tests.check('ASTRA-4 (C7): A''s late payment is over capacity, on every delivery',
    verdict = 'over_capacity' and public.settle_plan_checkout(a, 'cs_a5_fa', now(), 'founding', 'sub_a5_fa') = 'over_capacity', verdict);
  perform tests.check('ASTRA-4 (C7): it is stored as a duplicate to refund, with its reason',
    (select resolution = 'duplicate' and refund_reason = 'founding_over_capacity' and not seat_counted and subscription_id = 'sub_a5_fa'
      from public.founding_seat_reservations where checkout_session_id = 'cs_a5_fa'));
  perform public.founding_seat_paid(a, 'cs_a5_fa');
  perform public.founding_seat_paid(a);
  perform tests.check('ASTRA-4: no path sells a seat past the cap', (select sold = 1 and total = 1 from public.founding_seats));
  perform tests.check('ASTRA-4: the cap is a table constraint',
    tests.outcome('update public.founding_seats set sold = total + 1 where id = true') like '23514 %founding_seats_sold_within_total%');

  -- C10: what age still frees.
  update public.founding_seats set total = 3 where id = true;
  perform public.claim_founding_seat(c);
  update public.founding_seat_holds set held_at = now() - interval '2 hours' where user_id = c;
  pending := public.claim_plan_checkout(d);
  update public.founding_seat_reservations set created_at = now() - interval '2 hours' where checkout_session_id = pending;
  token := public.claim_plan_checkout(e);
  perform public.record_plan_checkout(e, token, 'cs_a5_e', 'regular', false, now() + interval '1 hour');
  update public.founding_seat_reservations set created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' where checkout_session_id = 'cs_a5_e';
  perform public.claim_founding_seat(d);
  perform tests.check('ASTRA-4 (C10): a hold that never reached Stripe is freed by age',
    not exists (select 1 from public.founding_seat_holds where user_id = c));
  perform tests.check('ASTRA-4 (C10): a pending claim is expired by age',
    (select resolution = 'expired' from public.founding_seat_reservations where checkout_session_id = pending));
  perform tests.check('ASTRA-4 (C10): a real session is not expired by age',
    (select resolution is null from public.founding_seat_reservations where checkout_session_id = 'cs_a5_e'));
end $$;

-- ASTRA-27 (C12)
select tests.check('ASTRA-27: every stored refund total got one dated entry',
  (select count(*) = 1 and sum(delta_cents) = 300 and bool_and(refunded_at < now() - interval '39 days') from public.stripe_refund_flows where object_id = 'pi_a5_legacy')
  and not exists (select 1 from public.stripe_payment_refunds r where not exists (select 1 from public.stripe_refund_flows f where f.object_id = r.object_id)));
select tests.check('ASTRA-27: an invoice a dispute closed is now disputed, not refunded',
  (select status = 'disputed' and disputed_cents = 500 and refunded_cents = 0 from public.invoices where id = 'in_a5_legacy'));
select tests.check('ASTRA-27: refund entries are closed to members',
  not has_table_privilege('authenticated', 'public.stripe_refund_flows', 'select')
  and (select relrowsecurity from pg_class where oid = 'public.stripe_refund_flows'::regclass));
do $$
declare
  u uuid := 'a5a00000-0000-0000-0000-000000000018';
  admin uuid := 'a5a00000-0000-0000-0000-000000000007';
  last_month timestamptz := date_trunc('month', now()) - interval '10 days';
  before jsonb;
  after jsonb;
  bill jsonb;
  done boolean;
begin
  insert into public.invoices (id, user_id, amount_paid_cents, status, paid_at, created_at) values
    ('in_a5_nov', u, 1000, 'paid', last_month, last_month),
    ('in_a5_dec', u, 2000, 'paid', now(), now()),
    ('in_a5_mix', u, 1000, 'paid', now(), now());
  insert into public.stripe_invoice_payments (invoice_id, payment_id, amount_paid_cents) values
    ('in_a5_nov', 'pi_a5_nov', 1000), ('in_a5_dec', 'pi_a5_dec', 2000), ('in_a5_mix', 'pi_a5_mix', 1000);
  perform tests.act_as(admin); before := public.admin_billing(); perform tests.act_as(null);

  -- Last month's invoice, refunded this month in two parts.
  perform public.record_payment_refund('in_a5_nov', 'pi_a5_nov', 400, now());
  perform public.record_payment_refund('in_a5_nov', 'pi_a5_nov', 400, now());
  perform tests.act_as(admin); after := public.admin_billing(); perform tests.act_as(null);
  perform tests.check('ASTRA-27 (C12): a refund counts in the month it was made, once',
    (after->>'refunds_this_month_cents')::bigint - (before->>'refunds_this_month_cents')::bigint = 400
    and (select count(*) = 1 from public.stripe_refund_flows where object_id = 'pi_a5_nov'));
  perform public.record_payment_refund('in_a5_nov', 'pi_a5_nov', 1000, now());
  perform tests.act_as(admin); after := public.admin_billing(); perform tests.act_as(null);
  perform tests.check('ASTRA-27 (C12): a larger running total adds only its difference',
    (after->>'refunds_this_month_cents')::bigint - (before->>'refunds_this_month_cents')::bigint = 1000
    and (select count(*) = 2 and sum(delta_cents) = 1000 from public.stripe_refund_flows where object_id = 'pi_a5_nov')
    and (select status = 'refunded' and refunded_cents = 1000 from public.invoices where id = 'in_a5_nov'));
  perform tests.check('ASTRA-27: last month''s revenue is not this month''s',
    (after->>'revenue_this_month_cents')::bigint - (before->>'revenue_this_month_cents')::bigint = 0);

  -- A dispute lost in full.
  perform public.record_payment_dispute('dp_a5_dec', 'in_a5_dec', 'pi_a5_dec', 2000, 'lost', now(), null);
  perform tests.act_as(admin); after := public.admin_billing(); perform tests.act_as(null);
  select i into bill from jsonb_array_elements(after->'invoices') i where i->>'id' = 'in_a5_dec';
  perform tests.check('ASTRA-27: a fully lost dispute makes the invoice disputed with nothing refunded',
    (select status = 'disputed' and refunded_cents = 0 and disputed_cents = 2000 from public.invoices where id = 'in_a5_dec'));
  perform tests.check('ASTRA-27 (C12): invoices carry disputed_cents and the disputed status',
    bill->>'status' = 'disputed' and (bill->>'disputed_cents')::int = 2000 and (bill->>'refunded_cents')::int = 0, bill::text);
  perform tests.check('ASTRA-27 (C12): disputed money is out of revenue, in disputes, and not in refunds',
    (after->>'revenue_this_month_cents')::bigint - (before->>'revenue_this_month_cents')::bigint = -2000
    and (after->>'disputes_this_month_cents')::bigint - coalesce((before->>'disputes_this_month_cents')::bigint, 0) = 2000
    and (after->>'refunds_this_month_cents')::bigint - (before->>'refunds_this_month_cents')::bigint = 1000);
  done := public.record_invoice_event(jsonb_build_object('id', 'in_a5_dec', 'user_id', u, 'amount_paid_cents', 0, 'status', 'open', 'last_event_created', now() + interval '1 minute'));
  perform tests.check('ASTRA-27: a late unpaid event does not reopen a disputed invoice',
    not done and (select status = 'disputed' from public.invoices where id = 'in_a5_dec'));

  -- Part refunded, the rest lost to a dispute.
  perform public.record_payment_refund('in_a5_mix', 'pi_a5_mix', 300, now());
  perform tests.check('ASTRA-27: a part refund leaves the invoice paid',
    (select status = 'paid' and refunded_cents = 300 from public.invoices where id = 'in_a5_mix'));
  perform public.record_payment_dispute('dp_a5_mix', 'in_a5_mix', 'pi_a5_mix', 700, 'lost', now(), null);
  perform tests.act_as(admin); after := public.admin_billing(); perform tests.act_as(null);
  perform tests.check('ASTRA-27: refunds plus a lost dispute that cover the invoice make it disputed',
    (select status = 'disputed' and refunded_cents = 300 and disputed_cents = 700 from public.invoices where id = 'in_a5_mix')
    and (after->>'revenue_this_month_cents')::bigint - (before->>'revenue_this_month_cents')::bigint = -3000
    and (after->>'refunds_this_month_cents')::bigint - (before->>'refunds_this_month_cents')::bigint = 1300
    and (after->>'disputes_this_month_cents')::bigint - coalesce((before->>'disputes_this_month_cents')::bigint, 0) = 2700);
  perform public.record_payment_dispute('dp_a5_mix', 'in_a5_mix', 'pi_a5_mix', 700, 'restored', now() + interval '1 second', null);
  perform tests.check('ASTRA-27: a dispute won back returns the invoice to paid',
    (select status = 'paid' and disputed_cents = 0 from public.invoices where id = 'in_a5_mix'));
end $$;

-- ASTRA-30 (C11)
do $$
declare
  member uuid := 'a5a00000-0000-0000-0000-000000000018';
  reviewer uuid := 'a5a00000-0000-0000-0000-000000000007';
  purchase uuid;
  review uuid;
  waiting uuid;
  notes jsonb := '{"organizer_eyes":"clear","edits":["tighten the close"],"next_step":"send it"}';
  rubric jsonb := '{"scores":[{"criterion":1,"level":3}]}';
  answer jsonb;
begin
  insert into public.addon_purchases (user_id, kind, stripe_payment_intent_id) values (member, 'script_review', 'pi_a5_review') returning id into purchase;
  insert into public.reviews (user_id, purchase_id, kind, status, due_at, submitted_at) values (member, purchase, 'script_review', 'in_progress', current_date + 5, now()) returning id into review;
  insert into public.addon_purchases (user_id, kind, stripe_payment_intent_id) values (member, 'script_review', 'pi_a5_review_2') returning id into purchase;
  insert into public.reviews (user_id, purchase_id, kind, status, due_at) values (member, purchase, 'script_review', 'purchased', current_date + 5) returning id into waiting;

  answer := public.fulfill_review(review, reviewer, notes, rubric);
  perform tests.check('ASTRA-30 (C11): fulfilling returns the review and writes the audit entry with it',
    answer->>'already' = 'false' and answer->'review'->>'status' = 'returned' and answer->'review'->>'id' = review::text
    and (select status = 'returned' and returned_at is not null and reviewer_id = reviewer and reviews.notes = fulfill.notes and reviews.rubric = fulfill.rubric
      from public.reviews, (select notes, rubric) fulfill where id = review)
    and (select count(*) = 1 and bool_and(actor_id = reviewer and actor_role = 'admin' and details->>'reviewer_id' = reviewer::text)
      from public.audit_log where action = 'review_fulfilled' and resource_type = 'review' and resource_id = review::text), answer::text);

  -- The first request saved the review and then lost its audit entry (the old two-step route could do this).
  set local session_replication_role = replica;
  delete from public.audit_log where action = 'review_fulfilled' and resource_id = review::text;
  set local session_replication_role = origin;
  answer := public.fulfill_review(review, reviewer, notes, rubric);
  perform tests.check('ASTRA-30 (C11): sending the same outcome again succeeds and restores the audit entry',
    answer->>'already' = 'true' and answer->'review'->>'status' = 'returned'
    and (select count(*) = 1 from public.audit_log where action = 'review_fulfilled' and resource_id = review::text), answer::text);
  answer := public.fulfill_review(review, reviewer, notes, rubric);
  perform tests.check('ASTRA-30: a third time adds nothing',
    (select count(*) = 1 from public.audit_log where action = 'review_fulfilled' and resource_id = review::text));
  perform tests.expect_error('ASTRA-30 (C11): a different outcome for a returned review is refused',
    format('select public.fulfill_review(%L, %L, %L, %L)', review, reviewer, notes || '{"next_step":"start again"}', rubric), 'ALREADY_RETURNED_DIFFERENT');
  perform tests.expect_error('ASTRA-30 (C11): a review that is not in progress is refused',
    format('select public.fulfill_review(%L, %L, %L, %L)', waiting, reviewer, notes, rubric), 'NOT_IN_PROGRESS');
  perform tests.expect_error('ASTRA-30 (C11): an unknown review is refused',
    format('select public.fulfill_review(%L, %L, %L, %L)', gen_random_uuid(), reviewer, notes, rubric), 'NOT_FOUND');
  insert into public.addon_purchases (user_id, kind, stripe_payment_intent_id) values (member, 'script_review', 'pi_a5_review_3') returning id into purchase;
  insert into public.reviews (user_id, purchase_id, kind, status, due_at, submitted_at) values (member, purchase, 'script_review', 'in_progress', current_date + 5, now()) returning id into review;
  answer := public.fulfill_review(review, reviewer, notes, 'null');
  perform tests.check('ASTRA-30: a review without a rubric can be sent twice (JSON null is no rubric)',
    answer->>'already' = 'false' and public.fulfill_review(review, reviewer, notes, null)->>'already' = 'true'
    and (select r.rubric is null and r.status = 'returned' from public.reviews r where r.id = review));
  perform tests.check('ASTRA-30 (C11): only the server can fulfil',
    not has_function_privilege('authenticated', 'public.fulfill_review(uuid, uuid, jsonb, jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.fulfill_review(uuid, uuid, jsonb, jsonb)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S4. AI metering (C1, C2, C3)
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  v_member uuid := 'a5a00000-0000-0000-0000-000000000021';
  v_talk uuid := 'a5a10000-0000-0000-0000-000000000021';
  v_period date := date_trunc('month', now() at time zone 'utc')::date;
  v_last date := (date_trunc('month', now() at time zone 'utc') - interval '1 month')::date;
  v_first jsonb;
  v_next jsonb;
  v_other jsonb;
  v_id bigint;
  v_got text;
  v_call uuid;
begin
  -- One reservation carries the credits and the allowance, used once per piece of work.
  v_first := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-1', v_talk, 'script_draft', 'draft-scope-1', null, null);
  v_id := (v_first->>'ledger_id')::bigint;
  perform tests.check('ASTRA-15 (C1): reserve returns ledger_id, credits, allowance_taken and fair_use_taken',
    (select array_agg(k order by k collate "C") = array['allowance_taken', 'credits', 'fair_use_taken', 'ledger_id'] from jsonb_object_keys(v_first) k)
    and v_id is not null and v_first->>'credits' = '40' and v_first->>'allowance_taken' = 'true' and v_first->>'fair_use_taken' = 'false', v_first::text);
  perform tests.check('ASTRA-15: the ledger row records what was used and the month it belongs to',
    (select status = 'reserved' and credits = 40 and talk_id = v_talk and action_key = 'script_draft' and allowance_key = 'script_draft'
        and allowance_scope = 'draft-scope-1' and allowance_period = v_period and allowance_taken and fair_use_key is null and not fair_use_taken
      from public.credits_ledger where id = v_id)
    and (select script_drafts_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and exists (select 1 from public.allowance_scopes where user_id = v_member and allowance_key = 'script_draft' and scope_id = 'draft-scope-1'));
  v_next := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-2', v_talk, 'script_draft', 'draft-scope-1', null, null);
  perform tests.check('ASTRA-15 (C1): a later request for the same piece of work uses nothing, and ledger_id is null',
    v_next->'ledger_id' = 'null' and v_next->>'credits' = '0' and v_next->>'allowance_taken' = 'false'
    and (select script_drafts_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and not exists (select 1 from public.credits_ledger where user_id = v_member and idempotency_key = 'a5-draft-2'), v_next::text);
  v_next := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-1', v_talk, 'script_draft', 'draft-scope-1', null, null);
  perform tests.check('ASTRA-15 (C1): the same request again gets the same reservation',
    (v_next->>'ledger_id')::bigint = v_id and v_next->>'credits' = '40' and v_next->>'allowance_taken' = 'true'
    and (select script_drafts_used = 1 from public.allowances where user_id = v_member and period_start = v_period));

  -- The request dies after reserving. The next request gives everything back.
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = v_id;
  v_other := public.reserve_ai_usage(v_member, 'outline', 10, 'a5-outline-1', v_talk, 'outline', null, 'scorecards', 5);
  perform tests.check('ASTRA-16: a reservation whose request died gives back its credits, allowance and piece of work',
    (select status = 'released' and note = 'lease expired' and not allowance_taken from public.credits_ledger where id = v_id)
    and (select script_drafts_used = 0 from public.allowances where user_id = v_member and period_start = v_period)
    and not exists (select 1 from public.allowance_scopes where user_id = v_member and scope_id = 'draft-scope-1'));
  perform tests.check('ASTRA-15 (C1): allowance without a scope and fair use are taken in the same reservation',
    v_other->>'allowance_taken' = 'true' and v_other->>'fair_use_taken' = 'true'
    and (select outlines_used = 1 and fair_use_scorecards_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and (select allowance_key = 'outline' and allowance_scope is null and fair_use_key = 'scorecards' and fair_use_taken
      from public.credits_ledger where id = (v_other->>'ledger_id')::bigint), v_other::text);
  v_next := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-1', v_talk, 'script_draft', 'draft-scope-1', null, null);
  perform tests.check('ASTRA-16: the retry is charged in full, credits and allowance',
    (v_next->>'ledger_id')::bigint = v_id and v_next->>'credits' = '40' and v_next->>'allowance_taken' = 'true'
    and (select status = 'reserved' and note is null and allowance_taken from public.credits_ledger where id = v_id)
    and (select script_drafts_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and exists (select 1 from public.allowance_scopes where user_id = v_member and scope_id = 'draft-scope-1'), v_next::text);

  -- C2
  perform public.release_ai_usage((v_other->>'ledger_id')::bigint, 'model failed');
  perform tests.check('ASTRA-15 (C2): release gives back the credits, the allowance and the fair use',
    (select status = 'released' and note = 'model failed' and not allowance_taken and not fair_use_taken
      from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and (select outlines_used = 0 and fair_use_scorecards_used = 0 from public.allowances where user_id = v_member and period_start = v_period));
  v_next := public.reserve_ai_usage(v_member, 'outline', 10, 'a5-outline-2', v_talk, 'outline', null, 'scorecards', 5);
  perform public.release_ai_usage((v_other->>'ledger_id')::bigint, null);
  perform tests.check('ASTRA-15 (C2): releasing twice gives back once',
    (select outlines_used = 1 and fair_use_scorecards_used = 1 from public.allowances where user_id = v_member and period_start = v_period));

  -- A reservation made last month is given back to last month.
  insert into public.allowances (user_id, period_start, outlines_allowed, outlines_used, fair_use_scorecards_used, resets_at)
    values (v_member, v_last, 5, 2, 2, v_period::timestamptz);
  update public.credits_ledger set allowance_period = v_last where id = (v_next->>'ledger_id')::bigint;
  perform public.release_ai_usage((v_next->>'ledger_id')::bigint, 'released after midnight');
  perform tests.check('ASTRA-16: a release goes to the month the reservation recorded, not the current one',
    (select outlines_used = 1 and fair_use_scorecards_used = 1 from public.allowances where user_id = v_member and period_start = v_last)
    and (select outlines_used = 1 and fair_use_scorecards_used = 1 from public.allowances where user_id = v_member and period_start = v_period));

  -- Any refusal undoes every part.
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'outline', 1300, 'a5-cap', %L, 'outline', null, 'scorecards', 5)$q$, v_member, v_talk));
  perform tests.check('ASTRA-15 (C1): COST_CAP_REACHED leaves the allowance and fair use as they were',
    v_got like '23514 COST_CAP_REACHED%'
    and (select outlines_used = 1 and fair_use_scorecards_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and not exists (select 1 from public.credits_ledger where user_id = v_member and idempotency_key = 'a5-cap'), v_got);
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'outline', 10, 'a5-fair', %L, 'outline', null, 'scorecards', 1)$q$, v_member, v_talk));
  perform tests.check('ASTRA-15 (C1): FAIR_USE_REACHED leaves the allowance as it was',
    v_got like '23514 FAIR_USE_REACHED%'
    and (select outlines_used = 1 from public.allowances where user_id = v_member and period_start = v_period)
    and not exists (select 1 from public.credits_ledger where user_id = v_member and idempotency_key = 'a5-fair'), v_got);
  v_got := tests.outcome($q$select public.reserve_ai_usage('a5a00000-0000-0000-0000-000000000023', 'outline', 10, 'a5-none', null, 'outline', null, null, null)$q$);
  perform tests.check('ASTRA-15 (C1): ALLOWANCE_EXHAUSTED reserves nothing',
    v_got like '23514 ALLOWANCE_EXHAUSTED%'
    and not exists (select 1 from public.credits_ledger where user_id = 'a5a00000-0000-0000-0000-000000000023'), v_got);
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'outline', 10, 'a5-bad', %L, null, null, 'Robert''); drop', 5)$q$, v_member, v_talk));
  perform tests.check('ASTRA-15: a fair-use key is a plain name', v_got like '22023 UNKNOWN_FAIR_USE%', v_got);
  v_next := public.reserve_ai_usage(v_member, 'beat_map', 2, 'a5-plain');
  perform tests.check('ASTRA-15 (C1): credits alone are reserved with the five-argument call',
    v_next->>'credits' = '2' and v_next->>'allowance_taken' = 'false' and v_next->>'fair_use_taken' = 'false'
    and (select status = 'reserved' and allowance_key is null and fair_use_key is null and lease_expires_at > now()
      from public.credits_ledger where id = (v_next->>'ledger_id')::bigint), v_next::text);
  v_next := public.reserve_ai_usage(v_member, 'free_thing', 0, 'a5-zero');
  perform tests.check('ASTRA-15 (C1): a request that uses nothing leaves no ledger row',
    v_next->'ledger_id' = 'null' and not exists (select 1 from public.credits_ledger where user_id = v_member and idempotency_key = 'a5-zero'), v_next::text);

  -- Work that outlived its lease is charged again when it settles.
  v_other := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-7', v_talk, 'script_draft', 'draft-scope-7', null, null);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = (v_other->>'ledger_id')::bigint;
  perform public.reserve_ai_usage(v_member, 'beat_map', 1, 'a5-tick-1');
  perform tests.check('ASTRA-16: the slow request was released when its lease ran out',
    (select status = 'released' from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and (select script_drafts_used = 1 from public.allowances where user_id = v_member and period_start = v_period));
  perform public.settle_credits((v_other->>'ledger_id')::bigint);
  perform tests.check('ASTRA-16: settling it afterwards uses its allowance and piece of work again',
    (select status = 'settled' and allowance_taken from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and (select script_drafts_used = 2 from public.allowances where user_id = v_member and period_start = v_period)
    and exists (select 1 from public.allowance_scopes where user_id = v_member and scope_id = 'draft-scope-7'));
  v_other := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-9', v_talk, 'script_draft', 'draft-scope-9', null, null);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = (v_other->>'ledger_id')::bigint;
  v_next := public.reserve_ai_usage(v_member, 'script_draft', 40, 'a5-draft-9-retry', v_talk, 'script_draft', 'draft-scope-9', null, null);
  perform public.settle_credits((v_other->>'ledger_id')::bigint);
  perform tests.check('ASTRA-16: when a retry already paid for the work, the late result does not use the allowance twice',
    v_next->>'allowance_taken' = 'true'
    and (select status = 'settled' and not allowance_taken from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and (select script_drafts_used = 3 from public.allowances where user_id = v_member and period_start = v_period));

  -- ASTRA-12 (D1): a blocked generation was not delivered, so its dead reservation is released, not charged.
  v_first := public.reserve_ai_usage(v_member, 'outline', 5, 'a5-blocked', v_talk, 'outline', null, null, null);
  v_other := public.reserve_ai_usage(v_member, 'outline', 5, 'a5-delivered', v_talk, 'outline', null, null, null);
  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, credits_ledger_id)
    values (v_member, 'outline', 'm', 'outline.v1', 'blocked_by_linter', (v_first->>'ledger_id')::bigint);
  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, credits_ledger_id)
    values (v_member, 'outline', 'm', 'outline.v1', 'ok', (v_other->>'ledger_id')::bigint) returning id into v_call;
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id in ((v_first->>'ledger_id')::bigint, (v_other->>'ledger_id')::bigint);
  perform public.reserve_ai_usage(v_member, 'beat_map', 1, 'a5-tick-2');
  perform tests.check('ASTRA-12: a lease whose only call was blocked by the linter is released and refunded',
    (select status = 'released' and note = 'lease expired' and llm_call_id is null and not allowance_taken from public.credits_ledger where id = (v_first->>'ledger_id')::bigint));
  perform tests.check('ASTRA-12: a lease whose call was delivered is settled and keeps its allowance',
    (select status = 'settled' and llm_call_id = v_call and allowance_taken from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and (select outlines_used = 2 from public.allowances where user_id = v_member and period_start = v_period));

  -- ASTRA-11 (C3)
  v_first := public.reserve_ai_usage(v_member, 'beat_map', 3, 'a5-finish-1');
  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, credits_ledger_id)
    values (v_member, 'beat_map', 'm', 'beat_map.v1', 'ok', (v_first->>'ledger_id')::bigint) returning id into v_call;
  perform public.finish_ai_generation(v_member, (v_first->>'ledger_id')::bigint, v_call, 'a5-cache-1', '{"text":"done"}');
  perform tests.check('ASTRA-11 (C3): the charge and the saved result are stored together',
    (select status = 'settled' and llm_call_id = v_call from public.credits_ledger where id = (v_first->>'ledger_id')::bigint)
    and public.ai_result_get(v_member, 'a5-cache-1') = '{"text":"done"}');
  v_other := public.reserve_ai_usage(v_member, 'beat_map', 3, 'a5-finish-2');
  v_got := tests.outcome(format($q$select public.finish_ai_generation(%L, %s, null, 'a5-cache-2', null)$q$, v_member, v_other->>'ledger_id'));
  perform tests.check('ASTRA-11 (C3): when the result cannot be stored, the reservation is not settled',
    v_got like '23502 %'
    and (select status = 'reserved' from public.credits_ledger where id = (v_other->>'ledger_id')::bigint)
    and public.ai_result_get(v_member, 'a5-cache-2') is null, v_got);
  v_got := tests.outcome(format($q$select public.finish_ai_generation('a5a00000-0000-0000-0000-000000000022', %s, null, 'a5-cache-3', '{"x":1}')$q$, v_other->>'ledger_id'));
  perform tests.check('ASTRA-11 (C3): a reservation is finished only for its own member',
    v_got like 'P0002 RESERVATION_NOT_FOUND%'
    and public.ai_result_get('a5a00000-0000-0000-0000-000000000022', 'a5-cache-3') is null
    and (select status = 'reserved' from public.credits_ledger where id = (v_other->>'ledger_id')::bigint), v_got);
  perform public.finish_ai_generation(v_member, null, null, 'a5-cache-4', '{"only":"result"}');
  perform public.finish_ai_generation(v_member, (v_other->>'ledger_id')::bigint, null, null, null);
  perform public.finish_ai_generation(v_member, null, null, null, null);
  perform tests.check('ASTRA-11 (C3): either id may be null',
    public.ai_result_get(v_member, 'a5-cache-4') = '{"only":"result"}'
    and (select status = 'settled' from public.credits_ledger where id = (v_other->>'ledger_id')::bigint));

  -- The functions the deployed app calls keep working beside the new ones.
  v_id := (public.reserve_credits(v_member, 'beat_map', 2, 'a5-old-style')).id;
  perform public.release_credits(v_id, 'old app release');
  perform tests.check('ASTRA-15: reserve_credits and release_credits still work for the deployed app',
    (select status = 'released' and note = 'old app release' and allowance_key is null from public.credits_ledger where id = v_id)
    and (select outlines_used = 2 and script_drafts_used = 3 from public.allowances where user_id = v_member and period_start = v_period));

  -- Server only.
  perform tests.act_as(v_member);
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'beat_map', 1, 'a5-member-call')$q$, v_member));
  perform tests.act_as(null);
  perform tests.check('ASTRA-15 (C1, C2, C3): members cannot call the metering functions',
    v_got like '42501 %'
    and not has_function_privilege('authenticated', 'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'execute')
    and not has_function_privilege('authenticated', 'public.release_ai_usage(bigint, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.finish_ai_generation(uuid, bigint, uuid, text, jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'execute')
    and has_function_privilege('service_role', 'public.release_ai_usage(bigint, text)', 'execute')
    and has_function_privilege('service_role', 'public.finish_ai_generation(uuid, bigint, uuid, text, jsonb)', 'execute'), v_got);
end $$;

-- ASTRA-14: the free plan includes one Pitch Pack.
insert into public.pitch_packs (user_id, talk_id) values
  ('a5a00000-0000-0000-0000-000000000022', 'a5a10000-0000-0000-0000-000000000022'),
  ('a5a00000-0000-0000-0000-000000000021', 'a5a10000-0000-0000-0000-000000000021');
do $$
declare
  v_with_pack uuid := 'a5a00000-0000-0000-0000-000000000022';
  v_without uuid := 'a5a00000-0000-0000-0000-000000000023';
  v_paid uuid := 'a5a00000-0000-0000-0000-000000000021';
  v_first jsonb;
  v_again jsonb;
  v_got text;
begin
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'pitch_pack', 20, 'a5-pack-a')$q$, v_with_pack));
  perform tests.check('ASTRA-14 (C1): a free member who has a Pitch Pack gets SPARK_PACK_LIMIT',
    v_got like '23514 SPARK_PACK_LIMIT%' and not exists (select 1 from public.credits_ledger where user_id = v_with_pack), v_got);
  v_first := public.reserve_ai_usage(v_without, 'pitch_pack', 20, 'a5-pack-b');
  perform tests.check('ASTRA-14: a free member without one can make it', (v_first->>'ledger_id') is not null and v_first->>'credits' = '20', v_first::text);
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'pitch_pack', 20, 'a5-pack-c')$q$, v_without));
  perform tests.check('ASTRA-14: a second request while the first is running is refused', v_got like '23514 SPARK_PACK_LIMIT%', v_got);
  v_again := public.reserve_ai_usage(v_without, 'pitch_pack', 20, 'a5-pack-b');
  perform tests.check('ASTRA-14: the running request itself can be repeated', v_again->'ledger_id' = v_first->'ledger_id', v_again::text);
  perform public.release_ai_usage((v_first->>'ledger_id')::bigint, 'model failed');
  v_again := public.reserve_ai_usage(v_without, 'pitch_pack', 20, 'a5-pack-c');
  perform tests.check('ASTRA-14: a failed attempt does not use up the one pack', (v_again->>'ledger_id') is not null, v_again::text);
  v_again := public.reserve_ai_usage(v_with_pack, 'beat_map', 1, 'a5-pack-other');
  perform tests.check('ASTRA-14: the limit is on Pitch Packs only', (v_again->>'ledger_id') is not null, v_again::text);
  v_again := public.reserve_ai_usage(v_paid, 'pitch_pack', 20, 'a5-pack-paid');
  perform tests.check('ASTRA-14: a paid member is not limited', (v_again->>'ledger_id') is not null, v_again::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S5. Applications and reminders
-- ---------------------------------------------------------------------------------------------------
insert into public.events (id, name, ai_policy, theme, curator_verified) values
  ('a5a90000-0000-0000-0000-000000000011', 'TEDxAllowed', 'allowed', 'Roots', true),
  ('a5a90000-0000-0000-0000-000000000012', 'TEDxNoAI', 'prohibited', 'Routes', true);
-- Member 32 holds the applications for ASTRA-19, member 31 those for the answer RPC.
insert into public.applications (id, user_id, talk_id, event_id, cycle_year, status, answers, readiness, readiness_passed, readiness_checked_at) values
  ('a5a70000-0000-0000-0000-000000000001', 'a5a00000-0000-0000-0000-000000000032', 'a5a10000-0000-0000-0000-000000000032', 'a5a90000-0000-0000-0000-000000000011', 2041, 'ready', '{"why":"old"}', '{"scores":[4]}', true, now()),
  ('a5a70000-0000-0000-0000-000000000002', 'a5a00000-0000-0000-0000-000000000032', 'a5a10000-0000-0000-0000-000000000032', 'a5a90000-0000-0000-0000-000000000011', 2042, 'ready', '{"why":"old"}', '{"scores":[4]}', true, now()),
  ('a5a70000-0000-0000-0000-000000000003', 'a5a00000-0000-0000-0000-000000000032', 'a5a10000-0000-0000-0000-000000000032', 'a5a90000-0000-0000-0000-000000000011', 2043, 'ready', '{"why":"old"}', '{"scores":[4]}', true, now()),
  ('a5a70000-0000-0000-0000-000000000004', 'a5a00000-0000-0000-0000-000000000032', 'a5a10000-0000-0000-0000-000000000032', 'a5a90000-0000-0000-0000-000000000011', 2044, 'applied', '{"why":"sent"}', '{"scores":[4]}', true, now()),
  ('a5a70000-0000-0000-0000-000000000011', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', 'a5a90000-0000-0000-0000-000000000011', 2041, 'planned', '{}', null, false, null),
  ('a5a70000-0000-0000-0000-000000000012', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', 'a5a90000-0000-0000-0000-000000000012', 2041, 'planned', '{}', null, false, null),
  ('a5a70000-0000-0000-0000-000000000013', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', 'a5a90000-0000-0000-0000-000000000011', 2045, 'ready', '{"why":"ready"}', '{"scores":[4]}', true, now());

-- ASTRA-19 (C5)
select tests.check('ASTRA-19: the trigger that ran after the Ready gate is gone',
  not exists (select 1 from pg_trigger where tgname = 'reset_readiness_after_answer_change')
  and to_regproc('public.reset_readiness_when_answers_change') is null
  and (select array_agg(tgname::text order by tgname::text collate "C") = array['applications_gate_columns', 'applications_gate_reset', 'applications_gates']
    from pg_trigger where tgrelid = 'public.applications'::regclass and tgname in ('applications_gate_columns', 'applications_gate_reset', 'applications_gates')));
select tests.check('ASTRA-19: applications left Ready without a pass were moved back to Drafting, without touching updated_at',
  (select status = 'drafting' and updated_at < now() - interval '8 days' from public.applications where id = 'a5a70000-0000-0000-0000-0000000000f1'));
do $$
declare
  v_member uuid := 'a5a00000-0000-0000-0000-000000000032';
  v_got text;
  v_saved boolean;
begin
  perform tests.act_as(v_member);
  v_got := tests.outcome($q$update public.applications set answers = '{"why":"new"}' where id = 'a5a70000-0000-0000-0000-000000000001'$q$);
  perform tests.act_as(null);
  perform tests.check('ASTRA-19 (C5): editing an answer of a Ready application moves it to Drafting and clears the result, with no NOT_READY error',
    v_got = 'ok:1' and (select status = 'drafting' and not readiness_passed and readiness is null and readiness_checked_at is null and answers->>'why' = 'new'
      from public.applications where id = 'a5a70000-0000-0000-0000-000000000001'), v_got);
  perform tests.act_as(v_member);
  v_got := tests.outcome($q$update public.applications set answers = '{"why":"edited after sending"}' where id = 'a5a70000-0000-0000-0000-000000000004'$q$);
  perform tests.act_as(null);
  perform tests.check('ASTRA-19: a sent application keeps its status and the scores it was sent with',
    v_got = 'ok:1' and (select status = 'applied' and not readiness_passed and readiness = '{"scores":[4]}' from public.applications where id = 'a5a70000-0000-0000-0000-000000000004'), v_got);
  perform tests.act_as(v_member);
  v_got := tests.outcome($q$update public.applications set notes = 'just a note' where id = 'a5a70000-0000-0000-0000-000000000002'$q$);
  perform tests.act_as(null);
  perform tests.check('ASTRA-19: an edit that is not an answer leaves a Ready application alone',
    v_got = 'ok:1' and (select status = 'ready' and readiness_passed and readiness is not null from public.applications where id = 'a5a70000-0000-0000-0000-000000000002'), v_got);

  v_saved := public.save_application_readiness('a5a70000-0000-0000-0000-000000000002', v_member, '{"why":"old"}',
    public.application_readiness_context('a5a70000-0000-0000-0000-000000000002', v_member), '{"scores":[1]}', false, now());
  perform tests.check('ASTRA-19 (C5): a failed recheck moves a Ready application to Drafting',
    v_saved and (select status = 'drafting' and not readiness_passed and readiness = '{"scores":[1]}' from public.applications where id = 'a5a70000-0000-0000-0000-000000000002'));
  v_saved := public.save_application_readiness('a5a70000-0000-0000-0000-000000000002', v_member, '{"why":"old"}',
    public.application_readiness_context('a5a70000-0000-0000-0000-000000000002', v_member), '{"scores":[4]}', true, now());
  perform tests.check('ASTRA-19: a passed recheck records the pass and leaves the status to the member',
    v_saved and (select status = 'drafting' and readiness_passed from public.applications where id = 'a5a70000-0000-0000-0000-000000000002'));

  update public.events set theme = 'A new theme' where id = 'a5a90000-0000-0000-0000-000000000011';
  perform tests.check('ASTRA-19 (C5): changed requirements clear the result and move Ready to Drafting',
    (select status = 'drafting' and not readiness_passed and readiness is null and readiness_checked_at is null from public.applications where id = 'a5a70000-0000-0000-0000-000000000003')
    and (select not readiness_passed and readiness is null from public.applications where id = 'a5a70000-0000-0000-0000-000000000002'));
  perform tests.check('ASTRA-19: changed requirements leave a sent application as it was sent',
    (select status = 'applied' and readiness = '{"scores":[4]}' from public.applications where id = 'a5a70000-0000-0000-0000-000000000004'));
end $$;

-- ASTRA-20
insert into public.applications (user_id, talk_id, event_name_manual, cycle_year, status)
select 'a5a00000-0000-0000-0000-000000000033', 'a5a10000-0000-0000-0000-000000000033', 'TEDxDraft ' || n, 2041, 'drafting' from generate_series(1, 5) n;
insert into public.applications (id, user_id, talk_id, event_name_manual, cycle_year, status) values
  ('a5a70000-0000-0000-0000-000000000033', 'a5a00000-0000-0000-0000-000000000033', 'a5a10000-0000-0000-0000-000000000033', 'TEDxPlanned', 2041, 'planned'),
  ('a5a70000-0000-0000-0000-000000000034', 'a5a00000-0000-0000-0000-000000000034', 'a5a10000-0000-0000-0000-000000000034', 'TEDxLock', 2041, 'planned');
do $$
declare
  v_holder uuid := 'a5a00000-0000-0000-0000-000000000034';
  v_before integer;
  v_after integer;
  v_got text;
  v_rpc text;
begin
  select count(*) into v_before from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and objsubid = 1
    and ((classid::bigint << 32) | objid::bigint) = hashtextextended(v_holder::text, 0);
  update public.applications set status = 'drafting' where id = 'a5a70000-0000-0000-0000-000000000034';
  select count(*) into v_after from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and objsubid = 1
    and ((classid::bigint << 32) | objid::bigint) = hashtextextended(v_holder::text, 0);
  perform tests.check('ASTRA-20: starting a draft takes the member''s lock (the key the trial event limit uses) before counting',
    v_before = 0 and v_after = 1, v_before || ' then ' || v_after);

  v_got := tests.outcome($q$insert into public.applications (user_id, talk_id, event_name_manual, cycle_year, status)
    values ('a5a00000-0000-0000-0000-000000000033', 'a5a10000-0000-0000-0000-000000000033', 'TEDxSixth', 2041, 'drafting')$q$);
  perform tests.check('ASTRA-20: a sixth draft is refused on insert', v_got like '23514 DRAFT_LIMIT_REACHED%', v_got);
  v_got := tests.outcome($q$update public.applications set status = 'drafting' where id = 'a5a70000-0000-0000-0000-000000000033'$q$);
  perform tests.act_as('a5a00000-0000-0000-0000-000000000033');
  v_rpc := tests.outcome($q$select public.save_application_answers('a5a70000-0000-0000-0000-000000000033', '[{"key":"why","text":"x","source":"user"}]')$q$);
  perform tests.act_as(null);
  perform tests.check('ASTRA-20: and on update', v_got like '23514 DRAFT_LIMIT_REACHED%', v_got);
  perform tests.check('ASTRA-6 (C4): the answer RPC raises DRAFT_LIMIT_REACHED when the save would start a sixth draft',
    v_rpc like '23514 DRAFT_LIMIT_REACHED%'
    and (select status = 'planned' and answers = '{}' from public.applications where id = 'a5a70000-0000-0000-0000-000000000033'), v_rpc);
end $$;

-- ASTRA-6, ASTRA-17 (C4)
update public.applications set authorship = '{"ai_share":0.9}' where id = 'a5a70000-0000-0000-0000-000000000011';
do $$
declare
  v_member uuid := 'a5a00000-0000-0000-0000-000000000031';
  v_app uuid := 'a5a70000-0000-0000-0000-000000000011';
  v_no_ai uuid := 'a5a70000-0000-0000-0000-000000000012';
  v_ready uuid := 'a5a70000-0000-0000-0000-000000000013';
  v_first jsonb;
  v_second jsonb;
  v_third jsonb;
  v_got text;
  v_other text;
begin
  perform tests.act_as(v_member);
  v_first := public.save_application_answers(v_app, '[{"key":"why","text":"A","source":"user"}]');
  -- A second tab, still showing the empty form, saves a different field.
  v_second := public.save_application_answers(v_app, '[{"key":"bio","text":"B","source":"ai_assisted","ai_original":"B0","expected":""}]');
  perform tests.act_as(null);
  perform tests.check('ASTRA-6 (C4): the RPC returns answers, answer_sources, ai_originals, status and changed',
    (select array_agg(k order by k collate "C") = array['ai_originals', 'answer_sources', 'answers', 'changed', 'status'] from jsonb_object_keys(v_first) k)
    and v_first->>'changed' = '1' and v_first->>'status' = 'drafting' and v_first->'answers' = '{"why":"A"}' and v_first->'answer_sources' = '{"why":"user"}', v_first::text);
  perform tests.check('ASTRA-6: two saves from the same stale page keep both answers',
    v_second->'answers' = '{"why":"A","bio":"B"}' and v_second->'answer_sources' = '{"why":"user","bio":"ai_assisted"}' and v_second->'ai_originals' = '{"bio":"B0"}'
    and (select answers = '{"why":"A","bio":"B"}' and answer_sources = '{"why":"user","bio":"ai_assisted"}' and ai_originals = '{"bio":"B0"}' and status = 'drafting'
      from public.applications where id = v_app), v_second::text);
  perform tests.check('ASTRA-6: the stored authorship split is emptied for readers to work out',
    (select authorship = '{}' from public.applications where id = v_app));

  perform tests.act_as(v_member);
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"kept?","source":"user"},{"key":"why","text":"C","source":"user","expected":"stale"}]')$q$, v_app));
  v_first := public.save_application_answers(v_app, '[{"key":"why","text":"C","source":"user","expected":"A"}]');
  v_second := public.save_application_answers(v_app, '[{"key":"why","text":"C","source":"user","expected":"A"}]');
  v_third := public.save_application_answers(v_app, '[{"key":"why","text":"Z","source":"llm"},{"key":"extra","text":"N","source":"llm","ai_original":"N"}]', true);
  perform tests.act_as(null);
  perform tests.check('ASTRA-6 (C4): a stale expected value raises ANSWER_CONFLICT and saves nothing from that call',
    v_got like '23514 ANSWER_CONFLICT%' and v_first->'answers'->>'bio' = 'B', v_got);
  perform tests.check('ASTRA-6 (C4): the expected value, or the same text already stored, is not a conflict',
    v_first->>'changed' = '1' and v_first->'answers'->>'why' = 'C' and v_second->>'changed' = '0' and v_second->'answers'->>'why' = 'C', v_second::text);
  perform tests.check('ASTRA-6 (C4): p_only_empty fills blank answers and leaves written ones',
    v_third->>'changed' = '1' and v_third->'answers' = '{"why":"C","bio":"B","extra":"N"}' and v_third->'answer_sources'->>'extra' = 'llm'
    and v_third->'answer_sources'->>'why' = 'user' and v_third->'ai_originals'->>'extra' = 'N', v_third::text);

  -- ASTRA-17 (D4)
  perform tests.act_as(v_member);
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"mine","source":"user"},{"key":"why","text":"generated","source":"llm"}]')$q$, v_no_ai));
  v_first := public.save_application_answers(v_no_ai, '[{"key":"why","text":"my own words","source":"user"}]');
  perform tests.act_as(null);
  perform tests.check('ASTRA-17 (C4): an AI answer for an event that prohibits AI raises AI_PROHIBITED_BY_ORGANIZER, whatever the feature flag says',
    v_got like '23514 AI_PROHIBITED_BY_ORGANIZER%', v_got);
  perform tests.check('ASTRA-17: the member''s own answer for that event is saved',
    v_first->>'changed' = '1' and v_first->'answers' = '{"why":"my own words"}' and v_first->>'status' = 'drafting', v_first::text);

  -- C5 through the RPC
  perform tests.act_as(v_member);
  v_first := public.save_application_answers(v_ready, '[{"key":"why","text":"rewritten","source":"user","expected":"ready"}]');
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '{"key":"why"}')$q$, v_app));
  v_other := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"why","text":"x","source":"robot"}]')$q$, v_app));
  perform tests.act_as(null);
  perform tests.check('ASTRA-19 (C4, C5): saving an answer of a Ready application returns Drafting and clears readiness',
    v_first->>'status' = 'drafting'
    and (select status = 'drafting' and not readiness_passed and readiness is null from public.applications where id = v_ready), v_first::text);
  perform tests.check('ASTRA-6: malformed entries are refused', v_got like '22023 INVALID_ENTRIES%' and v_other like '22023 INVALID_ENTRIES%', v_got || ' / ' || v_other);

  perform tests.act_as('a5a00000-0000-0000-0000-000000000032');
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"why","text":"theirs","source":"user"}]')$q$, v_app));
  perform tests.act_as('a5a00000-0000-0000-0000-000000000005');
  v_other := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"why","text":"theirs","source":"user"}]')$q$, v_app));
  perform tests.act_as(null);
  perform tests.check('ASTRA-6 (C4): another member''s application raises APPLICATION_NOT_FOUND', v_got like 'P0002 APPLICATION_NOT_FOUND%', v_got);
  perform tests.check('ASTRA-6: a removed account cannot save answers', v_other like '42501 %', v_other);
  perform tests.check('ASTRA-6 (C4): signed-in members can call it; visitors cannot',
    has_function_privilege('authenticated', 'public.save_application_answers(uuid, jsonb, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.save_application_answers(uuid, jsonb, boolean)', 'execute'));
  perform tests.check('ASTRA-6: nobody else''s edit reached the application',
    (select answers = '{"why":"C","bio":"B","extra":"N"}' from public.applications where id = v_app));
end $$;

-- ASTRA-21 (C6)
insert into public.applications (id, user_id, talk_id, event_id, event_name_manual, cycle_year, status, reapply_at) values
  ('a5a70000-0000-0000-0000-0000000000d1', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', 'a5a90000-0000-0000-0000-000000000011', null, 2051, 'declined', (now() at time zone 'utc')::date - 1),
  ('a5a70000-0000-0000-0000-0000000000d2', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', null, 'TEDxManual', 2052, 'reapply', (now() at time zone 'utc')::date),
  ('a5a70000-0000-0000-0000-0000000000d3', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', null, 'TEDxLater', 2053, 'declined', (now() at time zone 'utc')::date + 1),
  ('a5a70000-0000-0000-0000-0000000000d4', 'a5a00000-0000-0000-0000-000000000031', 'a5a10000-0000-0000-0000-000000000031', null, 'TEDxWithdrawn', 2054, 'withdrawn', (now() at time zone 'utc')::date - 5);
do $$
declare
  v_member uuid := 'a5a00000-0000-0000-0000-000000000031';
  v_writer uuid := 'a5a00000-0000-0000-0000-000000000003';
  v_script uuid := 'a5a40000-0000-0000-0000-00000000000a';
  v_today date := (now() at time zone 'utc')::date;
  v_seen text;
begin
  select string_agg(right(application_id::text, 2) || ':' || event_name || ':' || (reapply_at - v_today), ',' order by application_id) into v_seen
    from public.reapply_reminders_due() where user_id = v_member;
  perform tests.check('ASTRA-21 (C6): due reapply dates are listed once each, with the event name; later dates and withdrawn applications are not',
    v_seen = 'd1:TEDxAllowed:-1,d2:TEDxManual:0', v_seen);
  insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values ('reapply', 'a5a70000-0000-0000-0000-0000000000d1', v_today - 1, v_member);
  perform tests.check('ASTRA-21 (C6): a reminder that was sent is not due again',
    (select array_agg(application_id) = array['a5a70000-0000-0000-0000-0000000000d2'::uuid] from public.reapply_reminders_due() where user_id = v_member));
  update public.applications set reapply_at = v_today where id = 'a5a70000-0000-0000-0000-0000000000d1';
  perform tests.check('ASTRA-21 (C6): a changed date is due again',
    (select count(*) = 2 from public.reapply_reminders_due() where user_id = v_member));
  update public.profiles set deadline_reminders = false where user_id = v_member;
  perform tests.check('ASTRA-21: reminders switched off sends none', not exists (select 1 from public.reapply_reminders_due() where user_id = v_member));
  update public.profiles set deadline_reminders = true where user_id = v_member;
  update public.user_roles set access = 'paused' where user_id = v_member;
  perform tests.check('ASTRA-21: a paused account gets none', not exists (select 1 from public.reapply_reminders_due() where user_id = v_member));
  update public.user_roles set access = 'active' where user_id = v_member;

  update public.scripts set organizer_script_deadline = v_today + 3 where id = v_script;
  select string_agg(script_id::text || ':' || talk_title || ':' || (deadline - v_today), ',') into v_seen from public.script_deadline_reminders_due() where user_id = v_writer;
  perform tests.check('ASTRA-21 (C6): a script deadline within seven days is listed with the talk title; one twenty days away is not',
    v_seen = v_script::text || ':Talk of astra-writer@test.local:3', v_seen);
  update public.scripts set organizer_script_deadline = v_today + 8 where id = v_script;
  perform tests.check('ASTRA-21: eight days ahead is too early', not exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  update public.scripts set organizer_script_deadline = v_today - 1 where id = v_script;
  perform tests.check('ASTRA-21: a deadline that has passed is not reminded', not exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  update public.scripts set organizer_script_deadline = v_today + 7 where id = v_script;
  insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values ('script_deadline', v_script, v_today + 7, v_writer);
  perform tests.check('ASTRA-21 (C6): a script reminder that was sent is not due again', not exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  update public.scripts set organizer_script_deadline = v_today where id = v_script;
  perform tests.check('ASTRA-21 (C6): a changed script deadline is due again, up to the day itself', exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  update public.profiles set deadline_reminders = false where user_id = v_writer;
  perform tests.check('ASTRA-21: script reminders respect the switch too', not exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  update public.profiles set deadline_reminders = true where user_id = v_writer;

  perform tests.check('ASTRA-21 (C6): one log row per reminder and date',
    tests.outcome(format($q$insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values ('script_deadline', %L, %L, %L)$q$, v_script, v_today + 7, v_writer)) like '23505 %'
    and tests.outcome(format($q$insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values ('birthday', %L, %L, %L)$q$, v_script, v_today, v_writer)) like '23514 %'
    and (select array_agg(attname::text order by attnum) = array['kind', 'subject_id', 'due_on', 'user_id', 'sent_at'] from pg_attribute
      where attrelid = 'public.member_reminder_log'::regclass and attnum > 0 and not attisdropped)
    and (select pg_get_constraintdef(oid) = 'PRIMARY KEY (kind, subject_id, due_on)' from pg_constraint where conrelid = 'public.member_reminder_log'::regclass and contype = 'p'));
  perform tests.check('ASTRA-21 (C6): the reminder queries and the log are for the server only',
    not has_function_privilege('authenticated', 'public.reapply_reminders_due()', 'execute')
    and not has_function_privilege('authenticated', 'public.script_deadline_reminders_due()', 'execute')
    and has_function_privilege('service_role', 'public.reapply_reminders_due()', 'execute')
    and has_function_privilege('service_role', 'public.script_deadline_reminders_due()', 'execute')
    and not has_table_privilege('authenticated', 'public.member_reminder_log', 'select')
    and has_table_privilege('service_role', 'public.member_reminder_log', 'insert'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S6. Write, amplify, catalogue
-- ---------------------------------------------------------------------------------------------------
-- ASTRA-23 (C15)
select tests.check('ASTRA-23 (C15): a locking criterion that is missing fails',
  public.script_lock_check('{"scores":[{"criterion":1,"level":3},{"criterion":3,"level":3},{"criterion":9,"level":4}]}') = 'SCRIPT_NEEDS_WORK:11'
  and public.script_lock_check('{"scores":[{"criterion":2,"level":4}]}') = 'SCRIPT_NEEDS_WORK:1,3,9,11');
select tests.check('ASTRA-23: a 20-character reason overrides it, a shorter one does not',
  public.script_lock_check('{"scores":[{"criterion":1,"level":3},{"criterion":3,"level":3},{"criterion":9,"level":4}]}', repeat('r', 20)) = 'OK'
  and public.script_lock_check('{"scores":[{"criterion":1,"level":3},{"criterion":3,"level":3},{"criterion":9,"level":4}]}', repeat('r', 19)) = 'SCRIPT_NEEDS_WORK:11');
select tests.check('ASTRA-23: when a criterion is scored twice the lowest level counts',
  public.script_lock_check('{"scores":[{"criterion":1,"level":3},{"criterion":1,"level":2},{"criterion":3,"level":3},{"criterion":9,"level":3},{"criterion":11,"level":3}]}') = 'SCRIPT_NEEDS_WORK:1');
select tests.check('ASTRA-23: no scores at all is not scored',
  public.script_lock_check(null) = 'SCRIPT_NOT_SCORED' and public.script_lock_check('{}') = 'SCRIPT_NOT_SCORED'
  and public.script_lock_check('{"scores":[]}') = 'SCRIPT_NOT_SCORED' and public.script_lock_check('{"scores":"none"}') = 'SCRIPT_NOT_SCORED');
select tests.check('ASTRA-23: the four locking criteria at Level 3 pass',
  public.script_lock_check('{"scores":[{"criterion":1,"level":3},{"criterion":3,"level":3},{"criterion":9,"level":3},{"criterion":11,"level":4},{"criterion":5,"level":1}]}') = 'OK');
do $$
declare
  v_writer uuid := 'a5a00000-0000-0000-0000-000000000003';
  v_version uuid := 'a5a50000-0000-0000-0000-00000000000a';
  v_full jsonb := (select jsonb_build_object('scores', jsonb_agg(jsonb_build_object('criterion', n, 'level', 3) order by n)) from generate_series(1, 11) n);
  v_ten text; v_twelve text; v_high text; v_low text; v_unknown text; v_null text; v_good text;
  v_locked text; v_override text;
begin
  perform tests.act_as(v_writer);
  v_ten := public.save_script_rubric(v_version, jsonb_build_object('scores', (v_full->'scores') - 10), 10, 150, now() + interval '1 hour');
  v_twelve := public.save_script_rubric(v_version, jsonb_set(v_full, '{scores}', (v_full->'scores') || '[{"criterion":11,"level":3}]'), 10, 150, now() + interval '1 hour');
  v_high := public.save_script_rubric(v_version, jsonb_set(v_full, '{scores,4,level}', '5'), 10, 150, now() + interval '1 hour');
  v_low := public.save_script_rubric(v_version, jsonb_set(v_full, '{scores,4,level}', '0'), 10, 150, now() + interval '1 hour');
  v_unknown := public.save_script_rubric(v_version, jsonb_set(v_full, '{scores,10,criterion}', '12'), 10, 150, now() + interval '1 hour');
  v_null := public.save_script_rubric(v_version, null, 10, 150, now() + interval '1 hour');
  v_good := public.save_script_rubric(v_version, jsonb_set(v_full, '{scores,10,level}', '4'), 10, 150, now() + interval '1 hour');
  perform tests.act_as(null);
  perform tests.check('ASTRA-23 (C15): save_script_rubric returns invalid_rubric unless criteria 1 to 11 are each scored once, 1 to 4',
    v_ten = 'invalid_rubric' and v_twelve = 'invalid_rubric' and v_high = 'invalid_rubric' and v_low = 'invalid_rubric'
    and v_unknown = 'invalid_rubric' and v_null = 'invalid_rubric',
    concat_ws(',', v_ten, v_twelve, v_high, v_low, v_unknown, v_null));
  perform tests.check('ASTRA-23: a complete rubric is saved', v_good = 'saved'
    and (select rubric->'scores'->10->>'level' = '4' from public.script_versions where id = v_version), v_good);

  -- A rubric stored before the rule, with criterion 11 never scored.
  update public.script_versions set rubric = jsonb_build_object('scores', (v_full->'scores') - 10) where id = v_version;
  perform tests.act_as(v_writer);
  v_locked := tests.outcome(format('select public.lock_script(%L)', v_version));
  v_override := tests.outcome(format('select public.lock_script(%L, %L)', v_version, 'The organizer set the close.'));
  perform tests.act_as(null);
  perform tests.check('ASTRA-23: lock_script refuses a script whose locking criterion was never scored', v_locked like '%SCRIPT_NEEDS_WORK:11%', v_locked);
  perform tests.check('ASTRA-23: and locks it with a reason', v_override like 'ok:%'
    and (select locked_version_id = v_version and lock_override_reason = 'The organizer set the close.' from public.scripts where id = 'a5a40000-0000-0000-0000-00000000000a'), v_override);
end $$;

-- ASTRA-24 (C16)
do $$
declare
  v_writer uuid := 'a5a00000-0000-0000-0000-000000000003';
  v_other uuid := 'a5a00000-0000-0000-0000-000000000006';
  v_version uuid := 'a5a50000-0000-0000-0000-00000000000a';
  v_count integer;
  v_sky uuid;
  v_new uuid;
  v_got text;
  v_bad text;
begin
  perform tests.act_as(v_writer);
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"The sky is blue.","section_id":"s1","type":"statistic","risk":"high","note":"check the shade","r5_flag":true,"overclaim_flag":false},
    {"text":"I was there.","section_id":"no-such-section","type":"firsthand","risk":"low"},
    {"text":"  THE sky   is blue. ","section_id":"s2","type":"statistic","risk":"low"}]');
  perform tests.act_as(null);
  select id into v_sky from public.claims where script_version_id = v_version and text = 'The sky is blue.';
  perform tests.check('ASTRA-24 (C16): a fact-check stores each claim once and returns how many',
    v_count = 2 and (select count(*) = 2 from public.claims where script_version_id = v_version)
    and (select section_id = 's1' and claim_type = 'statistic' and risk = 'high' and status = 'needs_source' and note = 'check the shade' and r5_flag and not overclaim_flag
      from public.claims where id = v_sky), v_count::text);
  perform tests.check('ASTRA-24 (C16): an unknown section is stored as null, and a first-hand claim starts as a first-hand account',
    (select section_id is null and status = 'firsthand_account' from public.claims where script_version_id = v_version and text = 'I was there.'));

  -- The member reviews one claim, then runs the fact-check again.
  perform tests.act_as(v_writer);
  update public.claims set status = 'source_added', source_url = 'https://example.test/sky', note = 'my own note' where id = v_sky;
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"the SKY is   blue.","section_id":"s2","type":"statistic","risk":"low","note":"a new machine note"},
    {"text":"Brand new claim.","type":"quote","risk":"medium"}]');
  perform tests.act_as(null);
  select id into v_new from public.claims where script_version_id = v_version and text = 'Brand new claim.';
  perform tests.check('ASTRA-24 (C16): a reviewed claim keeps its id, status, source and note across a rerun, and takes the new details',
    v_count = 2 and (select status = 'source_added' and source_url = 'https://example.test/sky' and note = 'my own note'
        and text = 'the SKY is   blue.' and section_id = 's2' and risk = 'low' from public.claims where id = v_sky), v_count::text);
  perform tests.check('ASTRA-24: a claim that is gone and was never reviewed is removed; a new one is added',
    (select count(*) = 2 from public.claims where script_version_id = v_version) and v_new is not null
    and (select status = 'needs_source' and claim_type = 'quote' from public.claims where id = v_new)
    and not exists (select 1 from public.claims where script_version_id = v_version and text = 'I was there.'));

  perform tests.act_as(v_writer);
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"the SKY is   blue.","section_id":"s2","type":"statistic","risk":"low","note":"a new machine note"},
    {"text":"Brand new claim.","type":"quote","risk":"medium"}]');
  perform tests.act_as(null);
  perform tests.check('ASTRA-24: running the same fact-check twice makes no duplicates and keeps every id',
    v_count = 2 and (select count(*) = 2 and bool_and(id in (v_sky, v_new)) from public.claims where script_version_id = v_version));

  -- Duplicates an older, non-transactional run left behind collapse into one.
  insert into public.claims (user_id, script_version_id, text) values (v_writer, v_version, 'Twice said.'), (v_writer, v_version, 'twice  SAID.');
  perform tests.act_as(v_writer);
  v_count := public.replace_factcheck_claims(v_version, '[{"text":"Twice said."}]');
  perform tests.act_as(null);
  perform tests.check('ASTRA-24: old duplicate claims collapse into one, and a reviewed claim the new run does not mention stays',
    v_count = 1
    and (select count(*) = 1 from public.claims where script_version_id = v_version and lower(text) like 'twice%')
    and exists (select 1 from public.claims where id = v_sky)
    and not exists (select 1 from public.claims where id = v_new));

  perform tests.act_as(v_other);
  v_got := tests.outcome(format($q$select public.replace_factcheck_claims(%L, '[]')$q$, v_version));
  perform tests.act_as(v_writer);
  v_bad := tests.outcome(format($q$select public.replace_factcheck_claims(%L, '{"text":"not a list"}')$q$, v_version));
  perform tests.act_as(null);
  perform tests.check('ASTRA-24 (C16): another member''s version raises NOT_FOUND and changes nothing',
    v_got like 'P0002 NOT_FOUND%' and (select count(*) = 2 from public.claims where script_version_id = v_version), v_got);
  perform tests.check('ASTRA-24: claims must be a list', v_bad like '22023 INVALID_CLAIMS%', v_bad);
  perform tests.check('ASTRA-24 (C16): signed-in members can call it; visitors cannot',
    has_function_privilege('authenticated', 'public.replace_factcheck_claims(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.replace_factcheck_claims(uuid, jsonb)', 'execute'));
end $$;

-- ASTRA-35 (C17)
select tests.check('ASTRA-35: checklists saved before 0033 got an id on every item, and kept their text, ticks and existing ids',
  (select count(*) = 3 and count(distinct item->>'id') = 3 and bool_and(nullif(btrim(item->>'id'), '') is not null)
      and array_agg(item->>'text' order by position) = array['tell the organizer', 'post the link', 'thank the team']
      and array_agg((item->>'done')::boolean order by position) = array[true, false, false]
      and (array_agg(item->>'id' order by position))[3] = 'kept'
    from public.launch_plans, jsonb_array_elements(plan) with ordinality as list(item, position) where talk_id = 'a5a10000-0000-0000-0000-000000000006'));
do $$
declare
  v_writer uuid := 'a5a00000-0000-0000-0000-000000000003';
  v_talk uuid := 'a5a10000-0000-0000-0000-000000000003';
  v_plan jsonb;
  v_item text;
  v_done_1 integer; v_done_2 integer; v_done_3 integer;
  v_matched integer;
  v_logged integer;
  v_missing text; v_foreign text; v_foreign_text text;
begin
  perform tests.act_as(v_writer);
  perform public.save_launch_plan(v_talk, '[{"text":"one","done":false},{"id":"keep-me","text":"two","done":false},{"id":"keep-me","text":"three","done":false}]');
  perform tests.act_as(null);
  select plan into v_plan from public.launch_plans where talk_id = v_talk;
  v_item := v_plan->0->>'id';
  perform tests.check('ASTRA-35 (C17): save_launch_plan gives an id to items without one, and a new id to a repeated one',
    jsonb_array_length(v_plan) = 3 and nullif(v_item, '') is not null and v_plan->1->>'id' = 'keep-me'
    and v_plan->2->>'id' not in ('keep-me', v_item) and v_plan->2->>'text' = 'three', v_plan::text);

  perform tests.act_as(v_writer);
  v_done_1 := public.set_launch_item_done_by_id(v_talk, v_item, true);
  v_done_2 := public.set_launch_item_done_by_id(v_talk, v_item, true);
  -- Another tab, still showing the unticked list, saves the wording.
  v_matched := public.save_launch_plan_text(v_talk, jsonb_build_array(
    jsonb_build_object('id', v_item, 'text', 'one, reworded', 'done', false), jsonb_build_object('id', 'not-in-the-plan', 'text', 'ghost')));
  perform tests.act_as(null);
  select plan into v_plan from public.launch_plans where talk_id = v_talk;
  select count(*) into v_logged from public.activity_log where user_id = v_writer and talk_id = v_talk and kind = 'launch_step';
  perform tests.check('ASTRA-35 (C17): an item is marked done by its id, and the count of done items comes back',
    v_done_1 = 1 and v_done_2 = 1, v_done_1 || ',' || v_done_2);
  perform tests.check('ASTRA-35: marking the same item done twice logs one step', v_logged = 1, v_logged::text);
  perform tests.check('ASTRA-35 (C17): saving wording from a stale page changes the text and never the tick',
    v_matched = 1 and jsonb_array_length(v_plan) = 3 and v_plan->0->>'text' = 'one, reworded' and (v_plan->0->>'done')::boolean
    and v_plan->1->>'text' = 'two' and not (v_plan->1->>'done')::boolean, v_plan::text);

  perform tests.act_as(v_writer);
  v_done_1 := public.set_launch_item_done(v_talk, 0, true);
  v_done_2 := public.set_launch_item_done(v_talk, 0, false);
  v_done_3 := public.set_launch_item_done(v_talk, 0, true);
  v_missing := tests.outcome(format($q$select public.set_launch_item_done_by_id(%L, 'not-in-the-plan', true)$q$, v_talk));
  perform tests.act_as('a5a00000-0000-0000-0000-000000000006');
  v_foreign := tests.outcome(format($q$select public.set_launch_item_done_by_id(%L, %L, false)$q$, v_talk, v_item));
  v_foreign_text := tests.outcome(format($q$select public.save_launch_plan_text(%L, '[]')$q$, v_talk));
  perform tests.act_as(null);
  select count(*) into v_logged from public.activity_log where user_id = v_writer and talk_id = v_talk and kind = 'launch_step';
  perform tests.check('ASTRA-35 (C17): the index-based call still works and logs a step only when an item goes from not done to done',
    v_done_1 = 1 and v_done_2 = 0 and v_done_3 = 1 and v_logged = 2, concat_ws(',', v_done_1, v_done_2, v_done_3, v_logged));
  perform tests.check('ASTRA-35: an unknown item, or another member''s plan, is NOT_FOUND',
    v_missing like 'P0002 NOT_FOUND%' and v_foreign like 'P0002 NOT_FOUND%' and v_foreign_text like 'P0002 NOT_FOUND%', concat_ws(' / ', v_missing, v_foreign, v_foreign_text));
  perform tests.check('ASTRA-35 (C17): signed-in members can call both; visitors cannot',
    has_function_privilege('authenticated', 'public.set_launch_item_done_by_id(uuid, text, boolean)', 'execute')
    and has_function_privilege('authenticated', 'public.save_launch_plan_text(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.set_launch_item_done_by_id(uuid, text, boolean)', 'execute')
    and not has_function_privilege('anon', 'public.save_launch_plan_text(uuid, jsonb)', 'execute'));
end $$;

-- ASTRA-9, ASTRA-26 (C18)
insert into public.events (id, name, form_url) values
  ('a5a90000-0000-0000-0000-000000000021', 'TEDxCallOne', 'https://old.test/form'),
  ('a5a90000-0000-0000-0000-000000000022', 'TEDxCallTwo', null);
insert into public.application_calls (call_id, event_id, application_form_url) values ('a5-call-1', 'a5a90000-0000-0000-0000-000000000021', 'https://old.test/form');
do $$
declare
  v_one uuid := 'a5a90000-0000-0000-0000-000000000021';
  v_two uuid := 'a5a90000-0000-0000-0000-000000000022';
  v_run uuid;
  v_answer text;
  v_got text;
begin
  insert into public.crawler_runs (kind) values ('csv_upload') returning id into v_run;

  v_answer := public.apply_call_import('a5-call-1', v_two, v_run, '{"application_status":"open"}', '{"deadline":"2040-01-01"}', false);
  perform tests.check('ASTRA-9 (C18): a call that belongs to another event is a conflict, and nothing is written',
    v_answer = 'conflict'
    and (select application_status = 'unknown' from public.events where id = v_two)
    and (select event_id = v_one and deadline is null and crawler_run_id is null from public.application_calls where call_id = 'a5-call-1'), v_answer);

  v_answer := public.apply_call_import('a5-call-1', v_one, v_run,
    '{"application_status":"open","application_deadline":"2040-01-01","curator_verified":true,"needs_review":false,"last_verified_at":"2040-01-01T00:00:00Z","status_seen_at":"2039-12-31T00:00:00Z","last_seen_at":"2039-12-30T00:00:00Z","name":"Renamed","organizer_id":"a5a80000-0000-0000-0000-000000000001"}',
    jsonb_build_object('call_status', 'open', 'deadline', '2040-01-01', 'event_id', v_two, 'call_id', 'renamed'), false);
  perform tests.check('ASTRA-26 (C18): the event and its call are updated together',
    v_answer = 'ok'
    and (select application_status = 'open' and application_deadline = '2040-01-01' and curator_verified and not needs_review
        and last_verified_at = '2040-01-01T00:00:00Z' and status_seen_at = '2039-12-31T00:00:00Z' and last_seen_at = '2039-12-30T00:00:00Z'
      from public.events where id = v_one)
    and (select call_status = 'open' and deadline = '2040-01-01' and crawler_run_id = v_run from public.application_calls where call_id = 'a5-call-1'), v_answer);
  perform tests.check('ASTRA-26 (C18): only the listed columns can be patched',
    (select name = 'TEDxCallOne' and organizer_id is null and form_url = 'https://old.test/form' from public.events where id = v_one)
    and (select event_id = v_one and application_form_url = 'https://old.test/form' from public.application_calls where call_id = 'a5-call-1')
    and not exists (select 1 from public.application_calls where call_id = 'renamed'));

  v_got := tests.outcome(format($q$select public.apply_call_import('a5-call-1', %L, %L, '{"form_url":"https://new.test/form","application_status":"closed"}', %L, false)$q$,
    v_one, v_run, jsonb_build_object('status_evidence', repeat('x', 201))));
  perform tests.check('ASTRA-26 (C18): a call change the table refuses takes the event change back with it',
    v_got like '23514 %'
    and (select form_url = 'https://old.test/form' and application_status = 'open' from public.events where id = v_one)
    and (select status_evidence is null from public.application_calls where call_id = 'a5-call-1'), v_got);
  v_got := tests.outcome(format($q$select public.apply_call_import('a5-call-1', %L, %L, %L, '{"deadline":"2041-02-02"}', false)$q$,
    v_one, v_run, jsonb_build_object('criteria_snippet', repeat('x', 201))));
  perform tests.check('ASTRA-26 (C18): and an event change the table refuses takes the call change back',
    v_got like '23514 %' and (select deadline = '2040-01-01' from public.application_calls where call_id = 'a5-call-1'), v_got);

  v_answer := public.apply_call_import('a5-call-2', v_two, v_run, '{"application_status":"rolling","form_url":"https://f.test/apply"}',
    '{"call_status":"rolling","application_form_url":"https://f.test/apply","video_required":true,"edition_year":2040}', true);
  perform tests.check('ASTRA-9 (C18): a new call is inserted with its event change',
    v_answer = 'ok'
    and (select event_id = v_two and call_status = 'rolling' and application_form_url = 'https://f.test/apply' and video_required and edition_year = 2040
        and ai_policy = 'unknown' and not needs_review and crawler_run_id = v_run from public.application_calls where call_id = 'a5-call-2')
    and (select application_status = 'rolling' and form_url = 'https://f.test/apply' from public.events where id = v_two), v_answer);
  v_answer := public.apply_call_import('a5-call-2', v_two, null, '{"application_deadline":null}', '{"deadline":null,"video_required":null}', true);
  perform tests.check('ASTRA-26 (C18): a null in a patch clears the column, and a column not named is left alone',
    v_answer = 'ok'
    and (select deadline is null and video_required is null and call_status = 'rolling' and crawler_run_id = v_run from public.application_calls where call_id = 'a5-call-2')
    and (select application_deadline is null and application_status = 'rolling' from public.events where id = v_two), v_answer);

  v_answer := public.apply_call_import('a5-call-3', v_two, v_run, '{"application_status":"open"}', '{"call_status":"open"}', false);
  perform tests.check('ASTRA-9 (C18): a call that is not there is a conflict unless p_insert is true',
    v_answer = 'conflict' and (select application_status = 'rolling' from public.events where id = v_two)
    and not exists (select 1 from public.application_calls where call_id = 'a5-call-3'), v_answer);
  v_answer := public.apply_call_import('a5-call-4', gen_random_uuid(), v_run, '{}', '{}', true);
  perform tests.check('ASTRA-9 (C18): an event that is gone is a conflict',
    v_answer = 'conflict' and not exists (select 1 from public.application_calls where call_id = 'a5-call-4'), v_answer);

  perform tests.act_as('cccccccc-0000-0000-0000-000000000003');
  v_got := tests.outcome(format($q$select public.apply_call_import('a5-call-1', %L, null, '{}', '{}', false)$q$, v_one));
  perform tests.act_as(null);
  perform tests.check('ASTRA-9 (C18): only the server can call it',
    v_got like '42501 %' and not has_function_privilege('authenticated', 'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean)', 'execute')
    and has_function_privilege('service_role', 'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean)', 'execute'), v_got);
end $$;

-- ASTRA-25
select tests.check('ASTRA-25: an event whose website host belongs to exactly one organizer is linked to it',
  (select organizer_id = 'a5a80000-0000-0000-0000-000000000001' from public.events where id = 'a5a90000-0000-0000-0000-000000000001'));
select tests.check('ASTRA-25: a host two organizers share, or nobody has, links nothing',
  (select count(*) = 2 and bool_and(organizer_id is null) from public.events
    where id in ('a5a90000-0000-0000-0000-000000000002', 'a5a90000-0000-0000-0000-000000000003')));
select tests.check('ASTRA-25: the number linked is written to the audit log',
  exists (select 1 from public.audit_log where action = 'organizer_links_backfilled' and (details->>'linked')::int >= 1));

-- ---------------------------------------------------------------------------------------------------
-- Cross-batch contracts: names, parameters and return types, exactly as later batches will call them.
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  v_contract record;
  v_found text;
begin
  for v_contract in select * from (values
    ('C1', 'reserve_ai_usage', 'p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid, p_allowance_key text, p_allowance_scope text, p_fair_use_key text, p_fair_use_cap integer', 'jsonb'),
    ('C2', 'release_ai_usage', 'p_ledger_id bigint, p_note text', 'void'),
    ('C3', 'finish_ai_generation', 'p_user uuid, p_ledger_id bigint, p_llm_call uuid, p_cache_key text, p_result jsonb', 'void'),
    ('C4', 'save_application_answers', 'p_application uuid, p_entries jsonb, p_only_empty boolean', 'jsonb'),
    ('C5', 'save_application_readiness', 'p_application uuid, p_user uuid, p_answers jsonb, p_context text, p_readiness jsonb, p_passed boolean, p_checked_at timestamp with time zone', 'boolean'),
    ('C6', 'reapply_reminders_due', '', 'TABLE(user_id uuid, application_id uuid, event_name text, reapply_at date)'),
    ('C6', 'script_deadline_reminders_due', '', 'TABLE(user_id uuid, script_id uuid, talk_title text, deadline date)'),
    ('C7', 'settle_plan_checkout', 'p_user uuid, p_session text, p_created timestamp with time zone, p_tier plan_kind, p_subscription text', 'text'),
    ('C8', 'claim_plan_checkout', 'p_user uuid, p_replace text', 'text'),
    ('C8', 'record_plan_checkout', 'p_user uuid, p_token text, p_session text, p_tier plan_kind, p_seat_held boolean, p_expires_at timestamp with time zone', 'boolean'),
    ('C8', 'apply_checkout_snapshot', 'p_user uuid, p_session text, p_subscription jsonb', 'timestamp with time zone'),
    ('C9', 'overlapping_plan_subscriptions', 'p_user uuid', 'SETOF text'),
    ('C9', 'mark_subscription_duplicate', 'p_user uuid, p_subscription text, p_reason text', 'boolean'),
    ('C10', 'claim_founding_seat', 'p_user uuid', 'plan_kind'),
    ('C11', 'fulfill_review', 'p_review uuid, p_reviewer uuid, p_notes jsonb, p_rubric jsonb', 'jsonb'),
    ('C12', 'admin_billing', '', 'jsonb'),
    ('C13', 'member_can_write', '', 'boolean'),
    ('C13', 'save_timed_run', 'p_talk uuid, p_duration_s integer, p_beat_reached integer, p_mode text', 'timed_runs'),
    ('C15', 'script_lock_check', 'p_rubric jsonb, p_override text', 'text'),
    ('C15', 'save_script_rubric', 'p_version uuid, p_rubric jsonb, p_slot integer, p_wpm integer, p_requested_at timestamp with time zone', 'text'),
    ('C16', 'replace_factcheck_claims', 'p_version uuid, p_claims jsonb', 'integer'),
    ('C17', 'set_launch_item_done_by_id', 'p_talk uuid, p_item text, p_done boolean', 'integer'),
    ('C17', 'save_launch_plan_text', 'p_talk uuid, p_edits jsonb', 'integer'),
    ('C17', 'save_launch_plan', 'p_talk uuid, p_items jsonb', 'void'),
    ('C17', 'set_launch_item_done', 'p_talk uuid, p_index integer, p_done boolean', 'integer'),
    ('C18', 'apply_call_import', 'p_call_id text, p_event uuid, p_run uuid, p_event_patch jsonb, p_call_patch jsonb, p_insert boolean', 'text'),
    ('C18', 'decide_import_diff', 'p_diff bigint, p_accept boolean, p_actor uuid', 'text')
  ) as c(contract, fn, args, result) loop
    select string_agg(pg_get_function_result(p.oid), ' | ') into v_found from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = v_contract.fn and pg_get_function_identity_arguments(p.oid) = v_contract.args;
    perform tests.check(format('ASTRA contract %s: %s(%s) returns %s', v_contract.contract, v_contract.fn, v_contract.args, v_contract.result),
      v_found = v_contract.result, coalesce(v_found, 'no function with these parameters'));
  end loop;
end $$;
select tests.check('ASTRA contract C8: founding_seat_reservations has applied_at and refund_reason',
  (select count(*) = 2 from pg_attribute where attrelid = 'public.founding_seat_reservations'::regclass and attname in ('applied_at', 'refund_reason') and not attisdropped));
select tests.check('ASTRA contract C1: credits_ledger carries the allowance and fair-use record',
  (select count(*) = 6 from pg_attribute where attrelid = 'public.credits_ledger'::regclass and not attisdropped
    and attname in ('allowance_key', 'allowance_scope', 'allowance_period', 'allowance_taken', 'fair_use_key', 'fair_use_taken')));
select tests.check('ASTRA contract C12: admin_billing has the new keys beside the old ones',
  (select public.admin_billing() ?& array['founding_seats_remaining', 'subscriptions', 'invoices', 'addons', 'revenue_this_month_cents', 'tax_this_month_cents',
    'refunds_this_month_cents', 'disputes_this_month_cents', 'overlapping_subscriptions']
   from tests.act_as('a5a00000-0000-0000-0000-000000000007')));
select tests.act_as(null);

-- ---------------------------------------------------------------------------------------------------
select name, coalesce(left(detail, 200), '') as detail from tests.results where name like 'ASTRA%' and not passed order by name;
select count(*) filter (where passed) as astra_passed, count(*) filter (where not passed) as astra_failed from tests.results where name like 'ASTRA%';
do $$
begin
  if exists (select 1 from tests.results where not passed) then
    raise exception 'ASTRA audit checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where not passed);
  end if;
  if (select count(*) from tests.results where name like 'ASTRA%') < 200 then
    raise exception 'ASTRA audit checks did not all run';
  end if;
end $$;
rollback;
