-- Codex integrated audit, Loop 1, Batch A: migration 0034 (findings 1, 2, 3, 4, 7, 8, 9, 10, 13, 14, 15, 16, 17,
-- 18, 22, 24, 41, 43). Run after rls_and_gates.sql and astra_audit_checks.sql (they create the tests schema and its
-- helpers). Everything here is rolled back.
--
-- The migration is applied a second time below, over rows shaped the way a live database can hold them (several clip
-- plans for one talk, claims reviewed before reviewed_at existed, queued call changes without an event). That checks
-- its one-time repairs and that it can be run again.
\set ON_ERROR_STOP on

-- Finding 7 needs one legacy row that is older than the transaction that tests it: PostgreSQL checks a foreign key
-- again on any update of a row the same transaction inserted, which a row left over from before 0033 never is. So
-- this one fixture is committed here and removed at the end of the file (and first, in case an earlier run stopped
-- half way). Everything else is rolled back.
delete from public.outline_versions where id = 'c0de3000-0000-0000-0000-0000000000ff';
delete from auth.users where id in ('c0de0000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f2');
begin;
insert into auth.users (id, email) values
  ('c0de0000-0000-0000-0000-0000000000f1', 'codex-legacy-owner@test.local'),
  ('c0de0000-0000-0000-0000-0000000000f2', 'codex-legacy-other@test.local');
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '30 days'
where user_id in ('c0de0000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f2');
insert into public.talks (id, user_id, title, slot_minutes, target_wpm) values
  ('c0de1000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f1', 'Legacy owner: main', 10, 150);
insert into public.outlines (id, user_id, talk_id) values
  ('c0de2000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f1', 'c0de1000-0000-0000-0000-0000000000f1');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('c0de3000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f1', 'c0de2000-0000-0000-0000-0000000000f1', 1, '{"sections":[]}', 'draft');
-- The outline's one final slot is held by a version whose row names another member (a mismatch from before the
-- composite keys of 0033, which no longer let one in).
set local session_replication_role = replica;
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('c0de3000-0000-0000-0000-0000000000ff', 'c0de0000-0000-0000-0000-0000000000f2', 'c0de2000-0000-0000-0000-0000000000f1', 2, '{"sections":[]}', 'final');
set local session_replication_role = origin;
commit;

begin;
set local client_min_messages = warning;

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
  ('c0de0000-0000-0000-0000-000000000001', 'codex-writer@test.local'),
  ('c0de0000-0000-0000-0000-000000000002', 'codex-other@test.local'),
  ('c0de0000-0000-0000-0000-000000000003', 'codex-spark@test.local'),
  ('c0de0000-0000-0000-0000-000000000004', 'codex-bill-1@test.local'),
  ('c0de0000-0000-0000-0000-000000000005', 'codex-bill-2@test.local'),
  ('c0de0000-0000-0000-0000-000000000006', 'codex-seat-x@test.local'),
  ('c0de0000-0000-0000-0000-000000000007', 'codex-seat-y@test.local'),
  ('c0de0000-0000-0000-0000-000000000008', 'codex-curator@test.local'),
  ('c0de0000-0000-0000-0000-000000000009', 'codex-apps@test.local'),
  ('c0de0000-0000-0000-0000-000000000010', 'codex-remind@test.local');

update public.memberships set trial_ends_at = now() - interval '1 day' where user_id::text like 'c0de0000-%';
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '30 days'
where user_id in ('c0de0000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000002',
  'c0de0000-0000-0000-0000-000000000009', 'c0de0000-0000-0000-0000-000000000010');
update public.user_roles set role = 'curator' where user_id = 'c0de0000-0000-0000-0000-000000000008';

-- Talks. 01 is the writer's main talk, a1 holds an outline with no version, a2 the launch plan, a3 an empty copy kit.
insert into public.talks (id, user_id, title, slot_minutes, target_wpm) values
  ('c0de1000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'Writer: main', 10, 150),
  ('c0de1000-0000-0000-0000-0000000000a1', 'c0de0000-0000-0000-0000-000000000001', 'Writer: empty outline', 10, 150),
  ('c0de1000-0000-0000-0000-0000000000a2', 'c0de0000-0000-0000-0000-000000000001', 'Writer: launch', 10, 150),
  ('c0de1000-0000-0000-0000-0000000000a3', 'c0de0000-0000-0000-0000-000000000001', 'Writer: no copy yet', 10, 150),
  ('c0de1000-0000-0000-0000-0000000000a4', 'c0de0000-0000-0000-0000-000000000001', 'Writer: clip plans', 10, 150),
  ('c0de1000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000002', 'Other: main', 10, 150),
  ('c0de1000-0000-0000-0000-000000000003', 'c0de0000-0000-0000-0000-000000000003', 'Spark: main', 10, 150),
  ('c0de1000-0000-0000-0000-000000000009', 'c0de0000-0000-0000-0000-000000000009', 'Apps: main', 10, 150),
  ('c0de1000-0000-0000-0000-000000000010', 'c0de0000-0000-0000-0000-000000000010', 'Remind: main', 10, 150);

insert into public.outlines (id, user_id, talk_id) values
  ('c0de2000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-000000000001'),
  ('c0de2000-0000-0000-0000-0000000000a1', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-0000000000a1'),
  ('c0de2000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000002', 'c0de1000-0000-0000-0000-000000000002');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('c0de3000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de2000-0000-0000-0000-000000000001', 1, '{"sections":[]}', 'final');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values
  ('c0de4000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-000000000001', 'c0de3000-0000-0000-0000-000000000001');
insert into public.script_versions (id, user_id, script_id, version, doc) values
  ('c0de5000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de4000-0000-0000-0000-000000000001', 1,
    '{"sections":[{"id":"s1","text":"Hello there."}]}'),
  ('c0de5000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000001', 'c0de4000-0000-0000-0000-000000000001', 2,
    '{"sections":[{"id":"s1","text":"Hello again."}]}');

-- ---------------------------------------------------------------------------------------------------
-- Rows as a live database can hold them, before the migration runs again
-- ---------------------------------------------------------------------------------------------------
-- Finding 18: until ASTRA-33 every save added a clip plan row.
drop index public.clip_plans_one_per_talk;
insert into public.clip_plans (id, user_id, talk_id, clips, created_at) values
  ('c0de6000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-0000000000a4', '[{"title":"first"}]', now() - interval '3 days'),
  ('c0de6000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-0000000000a4', '[{"title":"second"}]', now() - interval '2 days'),
  ('c0de6000-0000-0000-0000-000000000003', 'c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-0000000000a4', '[{"title":"newest"}]', now() - interval '1 day'),
  ('c0de6000-0000-0000-0000-000000000004', 'c0de0000-0000-0000-0000-000000000002', 'c0de1000-0000-0000-0000-000000000002', '[{"title":"only"}]', now() - interval '1 day');

-- Finding 14: claims from before reviewed_at existed. One has a note that was changed after it was listed.
set local session_replication_role = replica;
insert into public.claims (id, user_id, script_version_id, text, note, created_at, updated_at) values
  ('c0de7000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000001', 'c0de5000-0000-0000-0000-000000000002', 'Legacy noted claim.', 'I checked this in the annual report.', now() - interval '3 days', now() - interval '2 days'),
  ('c0de7000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000001', 'c0de5000-0000-0000-0000-000000000002', 'Legacy untouched claim.', 'Where is this from?', now() - interval '3 days', now() - interval '3 days');
set local session_replication_role = origin;

-- Finding 15: two queued call changes without an event. The event of the second took in another event afterwards.
insert into public.events (id, name, application_deadline, form_url) values
  ('c0de9000-0000-0000-0000-000000000001', 'TEDxCodexOne', '2040-01-31', 'https://one.test/form'),
  ('c0de9000-0000-0000-0000-000000000002', 'TEDxCodexTwo', '2040-01-31', 'https://two.test/form'),
  ('c0de9000-0000-0000-0000-000000000003', 'TEDxCodexThree', '2040-03-31', 'https://three.test/form');
insert into public.application_calls (call_id, event_id, deadline) values
  ('cx-call-1', 'c0de9000-0000-0000-0000-000000000001', '2040-01-31'),
  ('cx-call-quiet', 'c0de9000-0000-0000-0000-000000000003', '2040-03-31'),
  ('cx-call-moved', 'c0de9000-0000-0000-0000-000000000002', '2040-01-31');
insert into public.crawler_runs (id, kind) values ('c0dea000-0000-0000-0000-000000000001', 'csv_upload');
insert into public.import_diffs (run_id, entity, record_key, field, before, after, created_at) values
  ('c0dea000-0000-0000-0000-000000000001', 'call', 'cx-call-quiet', 'deadline', '"2040-03-31"', '"2040-04-15"', now() - interval '2 days'),
  ('c0dea000-0000-0000-0000-000000000001', 'call', 'cx-call-moved', 'deadline', '"2040-01-31"', '"2040-02-20"', now() - interval '2 days');
update public.import_diffs set event_id = null where record_key in ('cx-call-quiet', 'cx-call-moved');
insert into public.audit_log (action, resource_type, resource_id, details, created_at)
values ('event.merge', 'event', 'c0de9000-0000-0000-0000-000000000002', '{"duplicate":"c0de9000-0000-0000-0000-0000000000dd"}', now() - interval '1 day');

-- ---------------------------------------------------------------------------------------------------
-- The migration, a second time
-- ---------------------------------------------------------------------------------------------------
\ir ../supabase/migrations/0034_codex_integrated_audit_fixes.sql

select tests.check('CODEX-A finding 18: the older clip plans of a talk are moved aside and the newest stays',
  (select array_agg(id::text order by id) = array['c0de6000-0000-0000-0000-000000000003'] from public.clip_plans where talk_id = 'c0de1000-0000-0000-0000-0000000000a4')
  and (select count(*) = 2 and bool_and(clips->0->>'title' in ('first', 'second')) from public.clip_plans_superseded_0034 where talk_id = 'c0de1000-0000-0000-0000-0000000000a4')
  and (select count(*) = 1 from public.clip_plans where talk_id = 'c0de1000-0000-0000-0000-000000000002')
  and exists (select 1 from public.audit_log where action = 'clip_plans.superseded_moved' and (details->>'moved')::int = 2));
select tests.check('CODEX-A finding 18: one clip plan per talk is a rule of the database',
  (select indisunique from pg_index where indexrelid = 'public.clip_plans_one_per_talk'::regclass)
  and tests.outcome($q$insert into public.clip_plans (user_id, talk_id, clips) values ('c0de0000-0000-0000-0000-000000000001', 'c0de1000-0000-0000-0000-0000000000a4', '[]')$q$) like '23505 %clip_plans_one_per_talk%');
select tests.check('CODEX-A finding 18: the table of moved plans is closed to members',
  (select relrowsecurity from pg_class where oid = 'public.clip_plans_superseded_0034'::regclass)
  and not has_table_privilege('authenticated', 'public.clip_plans_superseded_0034', 'select')
  and has_table_privilege('service_role', 'public.clip_plans_superseded_0034', 'select'));

select tests.check('CODEX-A finding 14: a claim whose note was changed before reviewed_at existed counts as reviewed; an untouched one does not',
  (select reviewed_at = updated_at from public.claims where id = 'c0de7000-0000-0000-0000-000000000001')
  and (select reviewed_at is null from public.claims where id = 'c0de7000-0000-0000-0000-000000000002'));

select tests.check('CODEX-A finding 15: a waiting call change is given its event only where the call cannot have moved since',
  (select event_id = 'c0de9000-0000-0000-0000-000000000003' from public.import_diffs where record_key = 'cx-call-quiet')
  and (select event_id is null from public.import_diffs where record_key = 'cx-call-moved'));

-- ---------------------------------------------------------------------------------------------------
-- S1. Billing
-- ---------------------------------------------------------------------------------------------------
-- Findings 1 and 2
do $$
declare
  u uuid := 'c0de0000-0000-0000-0000-000000000004';
  u2 uuid := 'c0de0000-0000-0000-0000-000000000005';
  verdict text;
  marked boolean;
  r jsonb;
begin
  -- The audit's case: A and B both running and mirrored, neither checkout applied.
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
    ('sub_cx_a', u, 'cus_cx_1', 'active', 'regular', 'monthly', 'price_cx', 9700, now() - interval '2 hours'),
    ('sub_cx_b', u, 'cus_cx_1', 'active', 'regular', 'monthly', 'price_cx', 9700, now() - interval '1 hour');
  perform tests.check('CODEX-A finding 1: the overlap list read by one handler names the newer subscription',
    (select array_agg(s) = array['sub_cx_b'] from public.overlapping_plan_subscriptions(u) s));
  -- While that handler is asking Stripe about A, A's own checkout is settled: B is running, so A is the duplicate.
  verdict := public.settle_plan_checkout(u, 'cs_cx_a', now(), 'regular', 'sub_cx_a');
  -- The first handler now tries to retire B from its stale list.
  marked := public.mark_subscription_duplicate(u, 'sub_cx_b', 'overlapping_plan');
  perform tests.check('CODEX-A finding 1: once A is retired, B is no longer an extra subscription and is not retired',
    verdict = 'duplicate' and not marked
    and not exists (select 1 from public.founding_seat_reservations where subscription_id = 'sub_cx_b' and resolution = 'duplicate')
    and (select count(distinct subscription_id) = 1 from public.founding_seat_reservations where user_id = u and resolution = 'duplicate'),
    verdict || ' / marked ' || marked);
  -- Call first, then read: a subquery in the same statement would still see the state before the call.
  marked := public.mark_subscription_duplicate(u, 'sub_cx_a', 'overlapping_plan_refunded');
  perform tests.check('CODEX-A finding 1: a subscription already retired can be marked again, to record its reason',
    marked and (select refund_reason = 'overlapping_plan_refunded' from public.founding_seat_reservations where checkout_session_id = 'sub:sub_cx_a'));

  -- The other order: B's checkout is paid first, both subscriptions are then mirrored, the overlap handler retires
  -- B, and A's checkout arrives last.
  verdict := public.settle_plan_checkout(u2, 'cs_cx_b2', now(), 'regular', 'sub_cx_b2');
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
    ('sub_cx_a2', u2, 'cus_cx_2', 'active', 'regular', 'monthly', 'price_cx', 9700, now() - interval '2 hours'),
    ('sub_cx_b2', u2, 'cus_cx_2', 'active', 'regular', 'monthly', 'price_cx', 9700, now() - interval '1 hour');
  marked := public.mark_subscription_duplicate(u2, 'sub_cx_b2', 'overlapping_plan');
  perform tests.check('CODEX-A finding 1: with both running, the extra subscription is retired',
    verdict = 'paid' and marked
    and (select resolution = 'duplicate' and refund_reason = 'overlapping_plan' from public.founding_seat_reservations where checkout_session_id = 'sub:sub_cx_b2'));
  perform tests.check('CODEX-A finding 1: and then the one that is left cannot be retired too',
    not public.mark_subscription_duplicate(u2, 'sub_cx_a2', 'overlapping_plan')
    and not exists (select 1 from public.founding_seat_reservations where subscription_id = 'sub_cx_a2'));
  verdict := public.settle_plan_checkout(u2, 'cs_cx_a2', now() - interval '10 minutes', 'regular', 'sub_cx_a2');
  perform tests.check('CODEX-A finding 1: the checkout of the kept subscription is the plan, not a duplicate of the retired one''s payment',
    verdict = 'paid', verdict);
  perform tests.check('CODEX-A finding 1: the member is left with exactly one running subscription that is not retired',
    (select count(*) = 1 from public.subscriptions s where s.user_id = u2 and s.status = 'active'
      and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate'))
    and (select count(*) = 1 from public.subscriptions s where s.user_id = u and s.status = 'active'
      and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate')));

  -- Finding 2: the state of the refund of a retired payment.
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'pending');
  perform tests.check('CODEX-A finding 2: a pending refund is recorded and announces nothing',
    r->>'refund_status' = 'pending' and not (r->>'announce')::boolean and r->>'user_id' = u::text and r->>'subscription_id' = 'sub_cx_a'
    and (select refund_id = 're_cx_1' and refund_told_at is null from public.founding_seat_reservations where checkout_session_id = 'cs_cx_a'), r::text);
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'succeeded');
  perform tests.check('CODEX-A finding 2: the first success announces, once',
    (r->>'announce')::boolean and r->>'refund_status' = 'succeeded'
    and not ((public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'succeeded'))->>'announce')::boolean, r::text);
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'pending');
  perform tests.check('CODEX-A finding 2: a late "pending" for the same refund does not undo "succeeded"', r->>'refund_status' = 'succeeded', r::text);
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'failed');
  perform tests.check('CODEX-A finding 2: a refund that fails after it succeeded is reopened',
    (r->>'reopened')::boolean and r->>'refund_status' = 'failed'
    and not ((public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'failed'))->>'reopened')::boolean, r::text);
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_2', 'pending');
  perform tests.check('CODEX-A finding 2: a new attempt replaces the failed one',
    r->>'refund_status' = 'pending' and (select refund_id = 're_cx_2' from public.founding_seat_reservations where checkout_session_id = 'cs_cx_a'), r::text);
  r := public.record_duplicate_refund('cs_cx_a', 're_cx_1', 'failed');
  perform tests.check('CODEX-A finding 2: the earlier attempt failing again does not undo the new attempt',
    r->>'refund_status' = 'pending' and not (r->>'reopened')::boolean, r::text);
  r := public.record_duplicate_refund(null, 're_cx_2', 'succeeded');
  perform tests.check('CODEX-A finding 2: a refund is found by its id when its session is not known, and the member is not told twice',
    r->>'session' = 'cs_cx_a' and r->>'refund_status' = 'succeeded' and not (r->>'announce')::boolean, r::text);

  perform public.mark_subscription_duplicate(u2, 'sub_cx_b2', 'overlapping_plan_refunded');
  r := public.record_duplicate_refund('sub:sub_cx_b2', 're_cx_3', 'failed');
  perform tests.check('CODEX-A finding 2: an overlapping subscription recorded as refunded is owed again when the refund fails',
    r->>'refund_reason' = 'overlapping_plan' and (r->>'reopened')::boolean
    and (select refund_reason = 'overlapping_plan' and refund_status = 'failed' from public.founding_seat_reservations where checkout_session_id = 'sub:sub_cx_b2'), r::text);
  perform tests.check('CODEX-A finding 2: a refund of nothing we retired, or of a paid checkout, is not ours',
    public.record_duplicate_refund('cs_cx_missing', 're_x', 'succeeded') is null
    and public.record_duplicate_refund(null, 're_unknown', 'failed') is null
    and public.record_duplicate_refund('cs_cx_b2', 're_x', 'succeeded') is null
    and (select refund_status is null from public.founding_seat_reservations where checkout_session_id = 'cs_cx_b2'));
  perform tests.check('CODEX-A finding 2: an unknown state is refused',
    tests.outcome($q$select public.record_duplicate_refund('cs_cx_a', 're_cx_2', 'refunded')$q$) like '22023 INVALID_REFUND_STATUS%');
  perform tests.check('CODEX-A findings 1 and 2: the billing functions are for the server only',
    not has_function_privilege('authenticated', 'public.record_duplicate_refund(text, text, text)', 'execute')
    and has_function_privilege('service_role', 'public.record_duplicate_refund(text, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.mark_subscription_duplicate(uuid, text, text)', 'execute')
    and has_function_privilege('service_role', 'public.mark_subscription_duplicate(uuid, text, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.settle_plan_checkout(uuid, text, timestamptz, public.plan_kind, text)', 'execute'));
end $$;

-- Finding 8
do $$
declare
  x uuid := 'c0de0000-0000-0000-0000-000000000006';
  y uuid := 'c0de0000-0000-0000-0000-000000000007';
  first_token text;
  second_token text;
  token text;
  done boolean;
begin
  delete from public.founding_seat_holds;
  update public.founding_seats set total = 2, sold = 0, taken = 0 where id = true;

  -- A request that fails at Stripe gives back its claim and the hold it took, in one step.
  token := public.claim_plan_checkout(x);
  perform public.claim_founding_seat(x);
  done := public.give_back_plan_checkout(x, token, true);
  perform tests.check('CODEX-A finding 8: the claim and the hold it took go back together',
    done and not exists (select 1 from public.founding_seat_holds where user_id = x)
    and not exists (select 1 from public.founding_seat_reservations where checkout_session_id = token)
    and (select taken = 0 from public.founding_seats where id = true));

  -- The audit's case. Request 1 holds a claim and a seat. Its claim goes stale and request 2 takes it over, claims
  -- the seat again and binds it to its own Stripe session. Then request 1's cleanup runs.
  first_token := public.claim_plan_checkout(x);
  perform public.claim_founding_seat(x);
  update public.founding_seat_reservations set created_at = now() - interval '3 minutes' where checkout_session_id = first_token;
  second_token := public.claim_plan_checkout(x, first_token);
  perform public.claim_founding_seat(x);
  done := public.record_plan_checkout(x, second_token, 'cs_cx_live', 'founding', true, now() + interval '30 minutes');
  perform tests.check('CODEX-A finding 8: the replacement checkout is live and holds the seat',
    second_token like 'pending:%' and done and (select checkout_session_id = 'cs_cx_live' from public.founding_seat_holds where user_id = x));
  done := public.give_back_plan_checkout(x, first_token, true);
  perform tests.check('CODEX-A finding 8: the failed checkout''s cleanup does not release the newer checkout''s hold',
    not done and (select checkout_session_id = 'cs_cx_live' from public.founding_seat_holds where user_id = x)
    and (select resolution is null from public.founding_seat_reservations where checkout_session_id = 'cs_cx_live')
    and (select taken = 1 from public.founding_seats where id = true));

  -- Even with its claim still its own, a request never frees a hold that belongs to a Stripe session.
  token := public.claim_plan_checkout(y);
  insert into public.founding_seat_holds (user_id, checkout_session_id) values (y, 'cs_cx_elsewhere');
  done := public.give_back_plan_checkout(y, token, true);
  perform tests.check('CODEX-A finding 8: a hold bound to a session stays, whatever claim is given back',
    done and (select checkout_session_id = 'cs_cx_elsewhere' from public.founding_seat_holds where user_id = y));
  delete from public.founding_seat_holds where user_id = y;
  token := public.claim_plan_checkout(y);
  perform public.claim_founding_seat(y);
  done := public.give_back_plan_checkout(y, token, false);
  perform tests.check('CODEX-A finding 8: without the hold flag only the claim goes back',
    done and exists (select 1 from public.founding_seat_holds where user_id = y and checkout_session_id is null)
    and not public.give_back_plan_checkout(y, token, true));
  perform tests.check('CODEX-A finding 8: giving a claim back is for the server only',
    not has_function_privilege('authenticated', 'public.give_back_plan_checkout(uuid, text, boolean)', 'execute')
    and has_function_privilege('service_role', 'public.give_back_plan_checkout(uuid, text, boolean)', 'execute'));
end $$;

-- Finding 13
do $$
declare
  u uuid := 'c0de0000-0000-0000-0000-000000000004';
  december timestamptz := '2026-12-20 10:00:00+00';
  january timestamptz := '2027-01-05 10:00:00+00';
  v_refunds jsonb;
begin
  insert into public.invoices (id, user_id, amount_paid_cents, status, paid_at, created_at) values
    ('in_cx_1', u, 1000, 'paid', '2026-12-01 00:00:00+00', '2026-12-01 00:00:00+00'),
    ('in_cx_2', u, 1000, 'paid', '2026-12-01 00:00:00+00', '2026-12-01 00:00:00+00');
  insert into public.stripe_invoice_payments (invoice_id, payment_id, amount_paid_cents) values ('in_cx_1', 'pi_cx_1', 1000), ('in_cx_2', 'pi_cx_2', 1000);
  v_refunds := jsonb_build_array(
    jsonb_build_object('id', 're_cx_jan', 'amount', 300, 'refunded_at', january),
    jsonb_build_object('id', 're_cx_dec', 'amount', 400, 'refunded_at', december));

  -- The audit's case: December's event arrives after January's refund has also succeeded. Whatever event brings the
  -- news, the list is the same, and each refund is booked on its own day.
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', v_refunds);
  perform tests.check('CODEX-A finding 13: two refunds made in different months are booked in their own months',
    (select count(*) = 2 from public.stripe_refund_flows where object_id = 'pi_cx_1')
    and (select sum(delta_cents) = 400 from public.stripe_refund_flows where object_id = 'pi_cx_1' and refunded_at >= '2026-12-01' and refunded_at < '2027-01-01')
    and (select sum(delta_cents) = 300 from public.stripe_refund_flows where object_id = 'pi_cx_1' and refunded_at >= '2027-01-01' and refunded_at < '2027-02-01')
    and (select array_agg(refund_id order by refund_id) = array['re_cx_dec', 're_cx_jan'] from public.stripe_refund_flows where object_id = 'pi_cx_1'));
  perform tests.check('CODEX-A finding 13: the payment total and the invoice follow',
    (select amount_cents = 700 and refunded_at = december and verified from public.stripe_payment_refunds where object_id = 'pi_cx_1')
    and (select refunded_cents = 700 and status = 'paid' from public.invoices where id = 'in_cx_1'));
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', v_refunds);
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', v_refunds);
  perform tests.check('CODEX-A finding 13: the same list again changes nothing',
    (select count(*) = 2 and sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_cx_1'));

  -- An entry booked the old way (one total on the day of the event) is replaced by the dated list.
  perform public.record_payment_refund('in_cx_2', 'pi_cx_2', 700, december);
  perform tests.check('CODEX-A finding 13: the older call still books the whole increase on the day it is given',
    (select count(*) = 1 and sum(delta_cents) = 700 and bool_and(refunded_at = december and refund_id is null) from public.stripe_refund_flows where object_id = 'pi_cx_2'));
  perform public.record_payment_refunds('in_cx_2', 'pi_cx_2', v_refunds);
  perform tests.check('CODEX-A finding 13: and the dated list then puts each part in its month',
    (select count(*) = 2 and count(refund_id) = 2 from public.stripe_refund_flows where object_id = 'pi_cx_2')
    and (select sum(delta_cents) = 300 from public.stripe_refund_flows where object_id = 'pi_cx_2' and refunded_at >= '2027-01-01'));

  -- A refund that failed is no longer in Stripe's list of succeeded refunds: it stops counting.
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', jsonb_build_array(jsonb_build_object('id', 're_cx_dec', 'amount', 400, 'refunded_at', december)));
  perform tests.check('CODEX-A finding 13 (and 2): a refund that is no longer in the list stops counting',
    (select count(*) = 1 and sum(delta_cents) = 400 from public.stripe_refund_flows where object_id = 'pi_cx_1')
    and (select amount_cents = 400 from public.stripe_payment_refunds where object_id = 'pi_cx_1')
    and (select refunded_cents = 400 from public.invoices where id = 'in_cx_1'));
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', '[]');
  perform tests.check('CODEX-A finding 13: an empty list means nothing is refunded',
    not exists (select 1 from public.stripe_refund_flows where object_id = 'pi_cx_1')
    and not exists (select 1 from public.stripe_payment_refunds where object_id = 'pi_cx_1')
    and (select refunded_cents = 0 and status = 'paid' from public.invoices where id = 'in_cx_1'));
  perform public.record_payment_refunds('in_cx_1', 'pi_cx_1', jsonb_build_array(jsonb_build_object('id', 're_cx_all', 'amount', 1000, 'refunded_at', january)));
  perform tests.check('CODEX-A finding 13: a full refund closes the invoice as refunded',
    (select refunded_cents = 1000 and status = 'refunded' from public.invoices where id = 'in_cx_1'));
  perform tests.check('CODEX-A finding 13: a list that is not a list of refunds is refused, and nothing changes',
    tests.outcome($q$select public.record_payment_refunds('in_cx_1', 'pi_cx_1', '[{"id":"re_x","amount":"lots","refunded_at":"2027-01-05"}]')$q$) like '22023 INVALID_REFUNDS%'
    and tests.outcome($q$select public.record_payment_refunds('in_cx_1', 'pi_cx_1', '{"id":"re_x"}')$q$) like '22023 INVALID_REFUNDS%'
    and tests.outcome($q$select public.record_payment_refunds('in_cx_1', 'pi_cx_1', '[{"amount":5,"refunded_at":"2027-01-05"}]')$q$) like '22023 INVALID_REFUNDS%'
    and (select sum(delta_cents) = 1000 from public.stripe_refund_flows where object_id = 'pi_cx_1'));
  perform tests.check('CODEX-A finding 13: recording refunds is for the server only',
    not has_function_privilege('authenticated', 'public.record_payment_refunds(text, text, jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.record_payment_refunds(text, text, jsonb)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S2. AI metering
-- ---------------------------------------------------------------------------------------------------
-- Finding 3
do $$
declare
  v_member uuid := 'c0de0000-0000-0000-0000-000000000001';
  v_talk uuid := 'c0de1000-0000-0000-0000-000000000001';
  v_first jsonb;
  v_second jsonb;
  v_call uuid := 'c0deca11-0000-0000-0000-000000000001';
  v_lost uuid := 'c0deca11-0000-0000-0000-000000000002';
  v_got text;
  v_call_json jsonb;
begin
  v_first := public.reserve_ai_usage(v_member, 'outline', 5, 'cx-finish-1', v_talk);
  v_call_json := jsonb_build_object('id', v_call, 'talk_id', v_talk, 'action_key', 'outline', 'model', 'm', 'prompt_version', 'outline.v1',
    'input_tokens', 100, 'output_tokens', 50, 'cache_read_tokens', 10, 'cost_usd', 0.0123, 'latency_ms', 900, 'credits_charged', 5);
  perform public.finish_ai_call(v_member, (v_first->>'ledger_id')::bigint, v_call_json, 'cx-cache-1', '{"text":"done"}');
  perform tests.check('CODEX-A finding 3: the delivered call, the charge and the saved result are written together',
    (select status = 'ok' and credits_ledger_id = (v_first->>'ledger_id')::bigint and credits_charged = 5 and user_id = v_member and talk_id = v_talk
      and input_tokens = 100 and output_tokens = 50 and cache_read_tokens = 10 and latency_ms = 900 and cost_usd = 0.0123 from public.llm_calls where id = v_call)
    and (select status = 'settled' and llm_call_id = v_call from public.credits_ledger where id = (v_first->>'ledger_id')::bigint)
    and public.ai_result_get(v_member, 'cx-cache-1') = '{"text":"done"}');
  perform public.finish_ai_call(v_member, (v_first->>'ledger_id')::bigint, v_call_json, 'cx-cache-1', '{"text":"done"}');
  perform tests.check('CODEX-A finding 3: repeating the step after a lost answer writes nothing twice',
    (select count(*) = 1 from public.llm_calls where id = v_call)
    and (select count(*) = 1 from public.credits_ledger where user_id = v_member and idempotency_key = 'cx-finish-1' and status = 'settled'));

  -- The step fails as a whole: the result cannot be stored.
  v_second := public.reserve_ai_usage(v_member, 'outline', 5, 'cx-finish-2', v_talk);
  v_got := tests.outcome(format($q$select public.finish_ai_call(%L, %s, %L, 'cx-cache-2', null)$q$, v_member, v_second->>'ledger_id',
    (v_call_json || jsonb_build_object('id', v_lost))::text));
  perform tests.check('CODEX-A finding 3: when the result cannot be stored there is no delivered call and no charge',
    v_got like '23502 %'
    and not exists (select 1 from public.llm_calls where id = v_lost)
    and (select status = 'reserved' from public.credits_ledger where id = (v_second->>'ledger_id')::bigint)
    and public.ai_result_get(v_member, 'cx-cache-2') is null, v_got);
  -- What the app then writes: the call, on record as not charged and naming no reservation.
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged) values (v_lost, v_member, 'outline', 'm', 'outline.v1', 'ok', 0);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = (v_second->>'ledger_id')::bigint;
  -- The retry reserves under a new key; the first reservation's lease has run out.
  perform public.reserve_ai_usage(v_member, 'outline', 5, 'cx-finish-2-retry', v_talk);
  perform tests.check('CODEX-A finding 3: the reservation that was never finished is given back, so the retry is the only charge',
    (select status = 'released' and note = 'lease expired' and llm_call_id is null from public.credits_ledger where id = (v_second->>'ledger_id')::bigint)
    and (select count(*) = 1 from public.credits_ledger where user_id = v_member and idempotency_key like 'cx-finish-2%' and status in ('reserved', 'settled')));

  v_got := tests.outcome(format($q$select public.finish_ai_call('c0de0000-0000-0000-0000-000000000002', %s, %L, null, null)$q$, v_first->>'ledger_id',
    (v_call_json || jsonb_build_object('id', 'c0deca11-0000-0000-0000-000000000003'))::text));
  perform tests.check('CODEX-A finding 3: a reservation is finished only for its own member, and nothing is logged',
    v_got like 'P0002 RESERVATION_NOT_FOUND%' and not exists (select 1 from public.llm_calls where id = 'c0deca11-0000-0000-0000-000000000003'), v_got);
  perform tests.check('CODEX-A finding 3: a call without an id or an action is refused',
    tests.outcome(format($q$select public.finish_ai_call(%L, null, '{"action_key":"outline"}', null, null)$q$, v_member)) like '22023 CALL_REQUIRED%'
    and tests.outcome(format($q$select public.finish_ai_call(%L, null, '{"id":"c0deca11-0000-0000-0000-000000000004"}', null, null)$q$, v_member)) like '22023 CALL_REQUIRED%');
  perform public.finish_ai_call(v_member, null, v_call_json || jsonb_build_object('id', 'c0deca11-0000-0000-0000-000000000005', 'credits_charged', 0), 'cx-cache-free', '{"text":"free"}');
  perform tests.check('CODEX-A finding 3: with nothing to charge, the call and the saved result are still one step',
    (select status = 'ok' and credits_ledger_id is null from public.llm_calls where id = 'c0deca11-0000-0000-0000-000000000005')
    and public.ai_result_get(v_member, 'cx-cache-free') = '{"text":"free"}');
  perform tests.check('CODEX-A finding 3: finishing a call is for the server only',
    not has_function_privilege('authenticated', 'public.finish_ai_call(uuid, bigint, jsonb, text, jsonb)', 'execute')
    and has_function_privilege('service_role', 'public.finish_ai_call(uuid, bigint, jsonb, text, jsonb)', 'execute'));
  perform tests.act_as(v_member);
  v_got := tests.outcome(format($q$select public.finish_ai_call(%L, null, %L, null, null)$q$, v_member, v_call_json::text));
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 3: a signed-in member cannot call it', v_got like '42501 %', v_got);
end $$;

-- Finding 9
do $$
declare
  v_spark uuid := 'c0de0000-0000-0000-0000-000000000003';
  v_talk uuid := 'c0de1000-0000-0000-0000-000000000003';
  v_member uuid := 'c0de0000-0000-0000-0000-000000000002';
  v_first jsonb;
  v_again jsonb;
  v_got text;
begin
  v_first := public.reserve_ai_usage(v_spark, 'pitch_pack', 15, 'cx-pack-1', v_talk);
  perform public.settle_credits((v_first->>'ledger_id')::bigint);
  -- The charge is settled and the pack row is not saved yet. A second request with other steering has another key.
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'pitch_pack', 15, 'cx-pack-2', %L)$q$, v_spark, v_talk));
  perform tests.check('CODEX-A finding 9: between the charge and the saved pack, a second free Pitch Pack is refused',
    (select status = 'settled' from public.credits_ledger where id = (v_first->>'ledger_id')::bigint)
    and not exists (select 1 from public.pitch_packs where user_id = v_spark)
    and v_got like '23514 SPARK_PACK_LIMIT%'
    and not exists (select 1 from public.credits_ledger where user_id = v_spark and idempotency_key = 'cx-pack-2'), v_got);
  v_again := public.reserve_ai_usage(v_spark, 'pitch_pack', 15, 'cx-pack-1', v_talk);
  perform tests.check('CODEX-A finding 9: the same request again gets its own reservation back, not a refusal',
    v_again->>'ledger_id' = v_first->>'ledger_id');
  -- A charge whose saved result can no longer be picked up, with still no pack: the member may generate again.
  update public.credits_ledger set settled_at = now() - interval '3 days' where id = (v_first->>'ledger_id')::bigint;
  v_again := public.reserve_ai_usage(v_spark, 'pitch_pack', 15, 'cx-pack-3', v_talk);
  perform tests.check('CODEX-A finding 9: after two days without a saved pack the free pack can be generated again',
    (v_again->>'ledger_id') is not null and v_again->>'ledger_id' <> v_first->>'ledger_id');
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'pitch_pack', 15, 'cx-pack-4', %L)$q$, v_spark, v_talk));
  perform tests.check('CODEX-A finding 9: and while that one is running a further request is refused, as before', v_got like '23514 SPARK_PACK_LIMIT%', v_got);
  perform public.release_ai_usage((v_again->>'ledger_id')::bigint, 'model failed');
  insert into public.pitch_packs (user_id, talk_id) values (v_spark, v_talk);
  v_got := tests.outcome(format($q$select public.reserve_ai_usage(%L, 'pitch_pack', 15, 'cx-pack-5', %L)$q$, v_spark, v_talk));
  perform tests.check('CODEX-A finding 9: a saved pack still closes the free plan''s one pack', v_got like '23514 SPARK_PACK_LIMIT%', v_got);

  v_first := public.reserve_ai_usage(v_member, 'pitch_pack', 15, 'cx-pack-m1');
  perform public.settle_credits((v_first->>'ledger_id')::bigint);
  v_again := public.reserve_ai_usage(v_member, 'pitch_pack', 15, 'cx-pack-m2');
  perform tests.check('CODEX-A finding 9: a member regenerates as often as they like', (v_again->>'ledger_id') is not null);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S3. Write
-- ---------------------------------------------------------------------------------------------------
-- Finding 4
do $$
declare
  v_writer uuid := 'c0de0000-0000-0000-0000-000000000001';
  v_full uuid := 'c0de2000-0000-0000-0000-000000000001';
  v_empty uuid := 'c0de2000-0000-0000-0000-0000000000a1';
  v_theirs uuid := 'c0de2000-0000-0000-0000-000000000002';
  v_kept boolean;
  v_gone boolean;
  v_other boolean;
begin
  perform tests.act_as(v_writer);
  v_kept := public.delete_outline_if_empty(v_full);
  v_other := public.delete_outline_if_empty(v_theirs);
  v_gone := public.delete_outline_if_empty(v_empty);
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 4: an outline that has a version is not removed, and its versions stay',
    not v_kept and exists (select 1 from public.outlines where id = v_full)
    and (select count(*) = 1 from public.outline_versions where outline_id = v_full));
  perform tests.check('CODEX-A finding 4: an outline with no version is removed', v_gone and not exists (select 1 from public.outlines where id = v_empty));
  perform tests.check('CODEX-A finding 4: another member''s empty outline is not', not v_other and exists (select 1 from public.outlines where id = v_theirs));
  perform tests.check('CODEX-A finding 4: visitors cannot call it',
    not has_function_privilege('anon', 'public.delete_outline_if_empty(uuid)', 'execute')
    and has_function_privilege('authenticated', 'public.delete_outline_if_empty(uuid)', 'execute'));
end $$;

-- Finding 7 (the fixture is the committed one at the top of this file)
do $$
declare
  v_owner uuid := 'c0de0000-0000-0000-0000-0000000000f1';
  v_other uuid := 'c0de0000-0000-0000-0000-0000000000f2';
  v_mine uuid := 'c0de3000-0000-0000-0000-0000000000f1';
  v_theirs uuid := 'c0de3000-0000-0000-0000-0000000000ff';
  v_got text;
begin
  perform tests.check('CODEX-A finding 7: the legacy state is there: the final version under the owner''s outline names another member',
    (select status = 'final' and user_id = v_other from public.outline_versions where id = v_theirs)
    and (select status = 'draft' and user_id = v_owner from public.outline_versions where id = v_mine));
  perform tests.act_as(v_owner);
  v_got := tests.outcome(format('select public.finalize_outline(%L)', v_mine));
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 7: the owner can finalize their version; the mismatched final version is demoted',
    v_got = 'ok:1'
    and (select status = 'final' from public.outline_versions where id = v_mine)
    and (select status = 'draft' and user_id = v_other from public.outline_versions where id = v_theirs)
    and (select count(*) = 1 from public.outline_versions where outline_id = 'c0de2000-0000-0000-0000-0000000000f1' and status = 'final'), v_got);
  perform tests.check('CODEX-A finding 7: finalizing moves the talk on and awards the milestone, as before',
    (select stage = 'write' from public.talks where id = 'c0de1000-0000-0000-0000-0000000000f1')
    and exists (select 1 from public.milestones where talk_id = 'c0de1000-0000-0000-0000-0000000000f1' and key = 'outline_finalized'));
  perform tests.act_as(v_other);
  v_got := tests.outcome(format('select public.finalize_outline(%L)', v_theirs));
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 7: the other member still cannot finalize a version inside an outline that is not theirs',
    v_got like '% NOT_FOUND' and (select status = 'final' from public.outline_versions where id = v_mine), v_got);
end $$;

-- Finding 14
do $$
declare
  v_writer uuid := 'c0de0000-0000-0000-0000-000000000001';
  v_version uuid := 'c0de5000-0000-0000-0000-000000000001';
  v_count integer;
  v_noted uuid;
  v_refreshed uuid;
begin
  perform tests.act_as(v_writer);
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"Half of all checklists are never read.","type":"number","risk":"high","note":"Where is this number from?","section_id":"s1"},
    {"text":"Nobody questions a surgeon.","type":"causal","risk":"medium","note":"Says who?","section_id":"s1"},
    {"text":"The room went quiet.","type":"history","risk":"low","note":"Can anyone confirm it?","section_id":"s1"}]');
  select id into v_noted from public.claims where script_version_id = v_version and text like 'Half of all%';
  select id into v_refreshed from public.claims where script_version_id = v_version and text like 'The room%';
  perform tests.check('CODEX-A finding 14: a fresh fact-check lists claims nobody has reviewed',
    v_count = 3 and (select count(*) = 3 and bool_and(reviewed_at is null) from public.claims where script_version_id = v_version));

  -- The member records their review in the note alone: no link, the status left as it was.
  update public.claims set note = 'Checked: WHO surgical safety report 2019, page 4.' where id = v_noted;
  perform tests.check('CODEX-A finding 14: writing a note marks the claim as reviewed',
    (select reviewed_at is not null and status = 'needs_source' and source_url is null from public.claims where id = v_noted)
    and (select count(*) = 2 from public.claims where script_version_id = v_version and reviewed_at is null));

  -- The fact-check is run again. It no longer lists the first two claims, and words the third a little differently.
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"the room  went quiet.","type":"history","risk":"medium","note":"A new question.","section_id":"s1"},
    {"text":"Juniors speak up when asked by name.","type":"study","risk":"medium","note":"Which study?","section_id":"s1"}]');
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 14: the claim reviewed by note alone survives the rerun, with the member''s note',
    (select note = 'Checked: WHO surgical safety report 2019, page 4.' from public.claims where id = v_noted));
  perform tests.check('CODEX-A finding 14: a claim nobody reviewed that is gone from the new list is still removed',
    v_count = 2 and not exists (select 1 from public.claims where script_version_id = v_version and text like 'Nobody questions%')
    and (select count(*) = 3 from public.claims where script_version_id = v_version));
  perform tests.check('CODEX-A finding 14: refreshing a claim from the new list is not a review',
    (select reviewed_at is null and risk = 'medium' and note = 'Can anyone confirm it?' from public.claims where id = v_refreshed));

  perform tests.act_as(v_writer);
  update public.claims set status = 'narrowed' where id = v_refreshed;
  update public.claims set source_url = 'https://example.org/study' where script_version_id = v_version and text like 'Juniors%';
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 14: a changed status or a source marks a claim as reviewed too',
    (select count(*) = 3 and bool_and(reviewed_at is not null) from public.claims where script_version_id = v_version));
end $$;

-- Finding 43
do $$
declare
  v_writer uuid := 'c0de0000-0000-0000-0000-000000000001';
  v_version uuid := 'c0de5000-0000-0000-0000-000000000001';
  v_full jsonb;
  v_missing jsonb;
  v_got text;
begin
  select jsonb_build_object('scores', jsonb_agg(jsonb_build_object('criterion', n, 'level', 3, 'reason', 'clear') order by n)) into v_full from generate_series(1, 11) n;
  -- All eleven criteria, and criterion 5 has no level.
  select jsonb_build_object('scores', jsonb_agg(case when n = 5 then jsonb_build_object('criterion', n, 'reason', 'clear') else jsonb_build_object('criterion', n, 'level', 3, 'reason', 'clear') end order by n))
    into v_missing from generate_series(1, 11) n;
  perform tests.check('CODEX-A finding 43: a complete rubric is complete', public.script_rubric_complete(v_full));
  perform tests.check('CODEX-A finding 43: a score with no level makes the rubric incomplete', not public.script_rubric_complete(v_missing));
  perform tests.check('CODEX-A finding 43: so do a null level, a level that is text, and a score with no criterion',
    not public.script_rubric_complete(jsonb_set(v_full, '{scores,4,level}', 'null'))
    and not public.script_rubric_complete(jsonb_set(v_full, '{scores,4,level}', '"3"'))
    and not public.script_rubric_complete(jsonb_set(v_full, '{scores,4}', '{"level":3}'))
    and not public.script_rubric_complete(jsonb_set(v_full, '{scores,4,level}', '5'))
    and not public.script_rubric_complete('{"scores":[]}') and not public.script_rubric_complete(null));
  perform tests.act_as(v_writer);
  v_got := public.save_script_rubric(v_version, v_missing, 10, 150, now());
  perform tests.check('CODEX-A finding 43: the save refuses it, as the app''s own check does',
    v_got = 'invalid_rubric' and (select rubric is null from public.script_versions where id = v_version), v_got);
  v_got := public.save_script_rubric(v_version, v_full, 10, 150, now());
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 43: and still saves a complete one', v_got = 'saved', v_got);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S4. Applications (findings 10 and 24)
-- ---------------------------------------------------------------------------------------------------
insert into public.events (id, name, ai_policy, curator_verified) values
  ('c0de9000-0000-0000-0000-000000000011', 'TEDxCodexAllowed', 'allowed', true),
  ('c0de9000-0000-0000-0000-000000000012', 'TEDxCodexNoAI', 'prohibited', true);
insert into public.applications (id, user_id, talk_id, event_id, cycle_year, status) values
  ('c0de8000-0000-0000-0000-000000000001', 'c0de0000-0000-0000-0000-000000000009', 'c0de1000-0000-0000-0000-000000000009', 'c0de9000-0000-0000-0000-000000000011', 2061, 'planned'),
  ('c0de8000-0000-0000-0000-000000000002', 'c0de0000-0000-0000-0000-000000000009', 'c0de1000-0000-0000-0000-000000000009', 'c0de9000-0000-0000-0000-000000000012', 2062, 'planned');
do $$
declare
  v_member uuid := 'c0de0000-0000-0000-0000-000000000009';
  v_app uuid := 'c0de8000-0000-0000-0000-000000000001';
  v_strict uuid := 'c0de8000-0000-0000-0000-000000000002';
  v_saved jsonb;
  v_got text;
begin
  perform tests.act_as(v_member);
  v_saved := public.save_application_answers(v_app, '[{"key":"bio","text":"My own words.","source":"auto","expected":""}]');
  perform tests.check('CODEX-A finding 24: with no AI original the database calls a typed answer the member''s',
    v_saved->'answer_sources'->>'bio' = 'user' and (v_saved->>'changed')::int = 1, v_saved::text);

  -- Another tab accepts an AI suggestion: guarded by the answer it last saw.
  v_saved := public.save_application_answers(v_app, '[{"key":"bio","text":"AI bio.","source":"llm","ai_original":"AI bio.","expected":"My own words."}]');
  perform tests.check('CODEX-A finding 10: accepting a suggestion over the answer the screen knew is saved',
    v_saved->'answers'->>'bio' = 'AI bio.' and v_saved->'answer_sources'->>'bio' = 'llm', v_saved::text);
  -- A stale tab accepts an older suggestion: it still believes the answer is the member's first text.
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"An older suggestion.","source":"llm","ai_original":"An older suggestion.","expected":"My own words."}]')$q$, v_app));
  perform tests.check('CODEX-A finding 10: accepting a suggestion from a stale tab is a conflict, and the newer answer stays',
    v_got like '23514 ANSWER_CONFLICT%' and (select answers->>'bio' = 'AI bio.' from public.applications where id = v_app), v_got);
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"An older suggestion.","source":"llm","ai_original":"An older suggestion.","expected":""}]')$q$, v_app));
  perform tests.check('CODEX-A finding 10: a call that sends an empty known answer cannot replace an answer that is there', v_got like '23514 ANSWER_CONFLICT%', v_got);

  -- The first tab, which never saw the AI original, saves a typed edit. One call: the database works out the source.
  v_saved := public.save_application_answers(v_app, '[{"key":"bio","text":"AI bio, with my edit.","source":"auto","expected":"AI bio."}]');
  perform tests.check('CODEX-A finding 24: an edit of an AI draft is "ai_assisted", decided inside the same save',
    v_saved->'answer_sources'->>'bio' = 'ai_assisted' and v_saved->'ai_originals'->>'bio' = 'AI bio.', v_saved::text);
  v_saved := public.save_application_answers(v_app, format('[{"key":"bio","text":%s,"source":"auto","expected":"AI bio, with my edit."}]', to_jsonb(E'  AI bio.\n'::text))::jsonb);
  perform tests.check('CODEX-A finding 24: typed back to exactly the AI text (spaces aside) it is the AI''s text again',
    v_saved->'answer_sources'->>'bio' = 'llm', v_saved::text);
  -- The audit's case: a correction that carried no `expected` could replace an edit saved in between. Now the only
  -- write there is carries it.
  update public.applications set answers = answers || '{"bio":"Saved by the other tab meanwhile."}' where id = v_app;
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"AI bio, with my edit.","source":"auto","expected":"AI bio."}]')$q$, v_app));
  perform tests.check('CODEX-A finding 24: an edit saved in another tab in between is not replaced',
    v_got like '23514 ANSWER_CONFLICT%' and (select answers->>'bio' = 'Saved by the other tab meanwhile.' from public.applications where id = v_app), v_got);

  -- Where the organizer prohibits AI drafting.
  v_saved := public.save_application_answers(v_strict, '[{"key":"bio","text":"Written by me.","source":"auto","expected":""}]');
  perform tests.check('CODEX-A finding 24: the member''s own words are saved where AI drafting is prohibited', v_saved->'answer_sources'->>'bio' = 'user', v_saved::text);
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"why","text":"An AI draft.","source":"auto","ai_original":"An AI draft.","expected":""}]')$q$, v_strict));
  perform tests.check('CODEX-A finding 24: text the database works out to be an unchanged AI draft is refused there', v_got like '23514 AI_PROHIBITED_BY_ORGANIZER%', v_got);
  v_got := tests.outcome(format($q$select public.save_application_answers(%L, '[{"key":"bio","text":"x","source":"robot"}]')$q$, v_app));
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 24: any other source is still refused', v_got like '22023 INVALID_ENTRIES%', v_got);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S5. Reminders (finding 41)
-- ---------------------------------------------------------------------------------------------------
insert into public.applications (id, user_id, talk_id, event_name_manual, cycle_year, status, reapply_at) values
  ('c0de8000-0000-0000-0000-0000000000d1', 'c0de0000-0000-0000-0000-000000000010', 'c0de1000-0000-0000-0000-000000000010', 'TEDxCodexRemind', 2071, 'declined', (now() at time zone 'utc')::date - 1);
insert into public.outlines (id, user_id, talk_id) values ('c0de2000-0000-0000-0000-000000000010', 'c0de0000-0000-0000-0000-000000000010', 'c0de1000-0000-0000-0000-000000000010');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('c0de3000-0000-0000-0000-000000000010', 'c0de0000-0000-0000-0000-000000000010', 'c0de2000-0000-0000-0000-000000000010', 1, '{"sections":[]}', 'final');
insert into public.scripts (id, user_id, talk_id, outline_version_id, organizer_script_deadline) values
  ('c0de4000-0000-0000-0000-000000000010', 'c0de0000-0000-0000-0000-000000000010', 'c0de1000-0000-0000-0000-000000000010', 'c0de3000-0000-0000-0000-000000000010', (now() at time zone 'utc')::date + 3);
do $$
declare
  v_member uuid := 'c0de0000-0000-0000-0000-000000000010';
  v_app uuid := 'c0de8000-0000-0000-0000-0000000000d1';
  v_script uuid := 'c0de4000-0000-0000-0000-000000000010';
  v_due date := (now() at time zone 'utc')::date - 1;
  v_deadline date := (now() at time zone 'utc')::date + 3;
  v_first boolean;
  v_second boolean;
begin
  perform tests.check('CODEX-A finding 41: both reminders are due',
    exists (select 1 from public.reapply_reminders_due() where application_id = v_app)
    and exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script));
  -- Two runs at the same moment both saw the reminder as due. Each asks for the claim before sending.
  v_first := public.claim_member_reminder('reapply', v_app, v_due, v_member);
  v_second := public.claim_member_reminder('reapply', v_app, v_due, v_member);
  perform tests.check('CODEX-A finding 41: only one of two runs gets the claim', v_first and not v_second);
  perform tests.check('CODEX-A finding 41: a reminder that is being sent is not due for a later run',
    not exists (select 1 from public.reapply_reminders_due() where application_id = v_app)
    and not exists (select 1 from public.member_reminder_log where subject_id = v_app));
  perform public.finish_member_reminder('reapply', v_app, v_due, v_member, false);
  perform tests.check('CODEX-A finding 41: a send that failed gives the claim back, so the reminder is due again',
    exists (select 1 from public.reapply_reminders_due() where application_id = v_app)
    and not exists (select 1 from public.member_reminder_claims where subject_id = v_app));
  v_first := public.claim_member_reminder('reapply', v_app, v_due, v_member);
  perform public.finish_member_reminder('reapply', v_app, v_due, v_member, true);
  perform tests.check('CODEX-A finding 41: a send that worked is recorded once and the claim is closed',
    v_first and (select count(*) = 1 and bool_and(user_id = v_member) from public.member_reminder_log where kind = 'reapply' and subject_id = v_app and due_on = v_due)
    and not exists (select 1 from public.member_reminder_claims where subject_id = v_app));
  perform tests.check('CODEX-A finding 41: a reminder that was sent is neither due nor claimable again',
    not public.claim_member_reminder('reapply', v_app, v_due, v_member)
    and not exists (select 1 from public.reapply_reminders_due() where application_id = v_app));
  perform public.finish_member_reminder('reapply', v_app, v_due, v_member, true);
  perform tests.check('CODEX-A finding 41: recording it again changes nothing',
    (select count(*) = 1 from public.member_reminder_log where kind = 'reapply' and subject_id = v_app));

  -- A run that died while sending left its claim behind.
  insert into public.member_reminder_claims (kind, subject_id, due_on, user_id, claimed_at) values ('script_deadline', v_script, v_deadline, v_member, now() - interval '5 minutes');
  perform tests.check('CODEX-A finding 41: a fresh claim holds the reminder back',
    not exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script)
    and not public.claim_member_reminder('script_deadline', v_script, v_deadline, v_member));
  update public.member_reminder_claims set claimed_at = now() - interval '20 minutes' where subject_id = v_script;
  perform tests.check('CODEX-A finding 41: a claim older than 15 minutes is taken over, by one run',
    exists (select 1 from public.script_deadline_reminders_due() where script_id = v_script)
    and public.claim_member_reminder('script_deadline', v_script, v_deadline, v_member)
    and not public.claim_member_reminder('script_deadline', v_script, v_deadline, v_member));
  perform tests.check('CODEX-A finding 41: claims are for the server only',
    not has_function_privilege('authenticated', 'public.claim_member_reminder(text, uuid, date, uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.finish_member_reminder(text, uuid, date, uuid, boolean)', 'execute')
    and has_function_privilege('service_role', 'public.claim_member_reminder(text, uuid, date, uuid)', 'execute')
    and has_function_privilege('service_role', 'public.finish_member_reminder(text, uuid, date, uuid, boolean)', 'execute')
    and not has_table_privilege('authenticated', 'public.member_reminder_claims', 'select')
    and (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.member_reminder_claims'::regclass));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S6. Amplify (findings 16 and 17)
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  v_writer uuid := 'c0de0000-0000-0000-0000-000000000001';
  v_talk uuid := 'c0de1000-0000-0000-0000-0000000000a2';
  v_bare uuid := 'c0de1000-0000-0000-0000-0000000000a3';
  a text := 'https://youtu.be/aaaaaaAAAA1';
  b text := 'https://www.youtube.com/watch?v=bbbbbbBBBB2';
  c text := 'https://www.youtube.com/watch?v=ccccccCCCC3';
  v_count integer;
  v_got text;
begin
  -- A talk published with link A, and a copy kit saved before the kit remembered which link it carries.
  update public.talks set publication = 'published', published_url = a, published_at = now() where id = v_talk;
  insert into public.launch_plans (talk_id, user_id, copy_kit, plan) values
    (v_talk, v_writer, jsonb_build_object('personal_email', 'Watch it here: ' || a), '[
      {"id":"i1","when":"launch day","text":"Post the link","phase":"launch","done":false},
      {"id":"i2","when":"launch day + 2","text":"Reply to comments","phase":"first_48h","done":false},
      {"id":"i3","when":"2027-01-02","text":"Tell the organizer","phase":"launch","done":true}]'),
    (v_bare, v_writer, '{}', '[]');

  perform tests.act_as(v_writer);
  perform public.set_publication(v_talk, 'published', b);
  perform tests.check('CODEX-A finding 16: when the link is corrected, a kit that does not know its link is told the old one',
    (select published_url = b from public.talks where id = v_talk)
    and (select copy_kit->>'applied_url' = a and copy_kit->>'personal_email' = 'Watch it here: ' || a from public.launch_plans where talk_id = v_talk));
  -- The copy update failed in the app; the member saves the publication again.
  perform public.set_publication(v_talk, 'published', b);
  perform tests.check('CODEX-A finding 16: saving again keeps that record, so the old link can still be taken out',
    (select copy_kit->>'applied_url' = a from public.launch_plans where talk_id = v_talk));
  perform public.set_publication(v_talk, 'published', c);
  perform tests.check('CODEX-A finding 16: a kit that already knows its link is left as it is',
    (select copy_kit->>'applied_url' = a from public.launch_plans where talk_id = v_talk));
  perform public.set_publication(v_bare, 'published', a);
  perform public.set_publication(v_bare, 'published', b);
  perform tests.check('CODEX-A finding 16: a first publication, or a kit with no copy, gets no record',
    (select copy_kit = '{}'::jsonb from public.launch_plans where talk_id = v_bare)
    and (select published_url = b and publication = 'published' and stage = 'amplify' from public.talks where id = v_bare)
    and exists (select 1 from public.milestones where talk_id = v_bare and key = 'talk_published'));

  -- Finding 17. Another tab ticks an item and edits another after this request read the plan.
  perform public.set_launch_item_done_by_id(v_talk, 'i1', true);
  perform public.save_launch_plan_text(v_talk, '[{"id":"i2","text":"Reply to every comment"}]');
  v_count := public.save_launch_plan_dates(v_talk, '[
    {"id":"i1","from":"launch day","when":"2027-01-04"},
    {"id":"i2","from":"launch day + 2","when":"2027-01-06"}]');
  perform tests.check('CODEX-A finding 17: dating changes only the days; the tick and the wording saved meanwhile stay',
    v_count = 2
    and (select plan @> '[{"id":"i1","when":"2027-01-04","done":true,"text":"Post the link"}]'
      and plan @> '[{"id":"i2","when":"2027-01-06","text":"Reply to every comment","done":false}]'
      and plan @> '[{"id":"i3","when":"2027-01-02","done":true}]' from public.launch_plans where talk_id = v_talk));
  perform tests.check('CODEX-A finding 17: the dated plan is in day order',
    (select array_agg(item->>'id' order by position) = array['i3', 'i1', 'i2']
      from public.launch_plans, jsonb_array_elements(plan) with ordinality as list(item, position) where talk_id = v_talk));
  v_count := public.save_launch_plan_dates(v_talk, '[{"id":"i1","from":"launch day","when":"2027-02-01"},{"id":"gone","from":"launch day","when":"2027-02-01"}]');
  perform tests.check('CODEX-A finding 17: an item that no longer has the day the caller saw is left alone',
    v_count = 0 and (select plan @> '[{"id":"i1","when":"2027-01-04"}]' from public.launch_plans where talk_id = v_talk));
  v_got := tests.outcome($q$select public.save_launch_plan_dates('c0de1000-0000-0000-0000-0000000000a2', '{"id":"i1"}')$q$);
  perform tests.check('CODEX-A finding 17: anything but a list of days is refused', v_got like '22023 BAD_PLAN%', v_got);
  perform tests.act_as('c0de0000-0000-0000-0000-000000000002');
  v_got := tests.outcome($q$select public.save_launch_plan_dates('c0de1000-0000-0000-0000-0000000000a2', '[{"id":"i1","from":"2027-01-04","when":"2030-01-01"}]')$q$);
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 17: another member cannot date this plan',
    v_got like 'P0002 NOT_FOUND%' and (select plan @> '[{"id":"i1","when":"2027-01-04"}]' from public.launch_plans where talk_id = v_talk), v_got);
  perform tests.check('CODEX-A finding 17: visitors cannot call it',
    not has_function_privilege('anon', 'public.save_launch_plan_dates(uuid, jsonb)', 'execute')
    and has_function_privilege('authenticated', 'public.save_launch_plan_dates(uuid, jsonb)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- S7. Catalogue (findings 15 and 22)
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  v_curator uuid := 'c0de0000-0000-0000-0000-000000000008';
  v_run uuid := 'c0dea000-0000-0000-0000-000000000001';
  v_one uuid := 'c0de9000-0000-0000-0000-000000000001';
  v_two uuid := 'c0de9000-0000-0000-0000-000000000002';
  v_diff bigint;
  v_move bigint;
  v_legacy bigint;
  verdict text;
begin
  -- A change to the call's deadline is queued while the call belongs to event one. The app did not send the event
  -- (an older version): the row is given it as it is written.
  insert into public.import_diffs (run_id, entity, record_key, field, before, after)
  values (v_run, 'call', 'cx-call-1', 'deadline', '"2040-01-31"', '"2040-02-15"') returning id into v_diff;
  perform tests.check('CODEX-A finding 15: a queued call change records the event the call belongs to',
    (select event_id = v_one from public.import_diffs where id = v_diff));
  insert into public.import_diffs (run_id, entity, record_key, field, before, after, event_id)
  values (v_run, 'event', 'cx-not-a-call', 'theme', 'null', '"x"', null), (v_run, 'call', 'cx-call-1', 'call_status', '"unknown"', '"open"', v_two);
  perform tests.check('CODEX-A finding 15: an event given by the app is kept, and other entities get none',
    (select event_id is null from public.import_diffs where record_key = 'cx-not-a-call')
    and (select event_id = v_two from public.import_diffs where record_key = 'cx-call-1' and field = 'call_status'));

  -- The call moves to event two (two events were merged). Event two happens to have the same previous deadline.
  update public.application_calls set event_id = v_two where call_id = 'cx-call-1';
  verdict := public.decide_import_diff(v_diff, true, v_curator);
  perform tests.check('CODEX-A finding 15: approving the old change after the call moved publishes nothing on the other event',
    verdict = 'conflict'
    and (select application_deadline = '2040-01-31' from public.events where id = v_two)
    and (select deadline = '2040-01-31' from public.application_calls where call_id = 'cx-call-1')
    and (select status = 'pending' from public.import_diffs where id = v_diff), verdict);
  -- A queued move of the call is checked against its own before-value, and still works.
  insert into public.import_diffs (run_id, entity, record_key, field, before, after, event_id)
  values (v_run, 'call', 'cx-call-1', 'event_id', to_jsonb(v_two), to_jsonb(v_one), v_two) returning id into v_move;
  verdict := public.decide_import_diff(v_move, true, v_curator);
  perform tests.check('CODEX-A finding 15: a queued move of the call is still applied',
    verdict = 'ok' and (select event_id = v_one from public.application_calls where call_id = 'cx-call-1'), verdict);
  verdict := public.decide_import_diff(v_diff, true, v_curator);
  perform tests.check('CODEX-A finding 15: back on the event it was queued for, the change is applied there',
    verdict = 'ok'
    and (select application_deadline = '2040-02-15' from public.events where id = v_one)
    and (select application_deadline = '2040-01-31' from public.events where id = v_two)
    and (select deadline = '2040-02-15' from public.application_calls where call_id = 'cx-call-1'), verdict);

  -- The waiting change the migration could not vouch for (its event took in another event after it was queued).
  select id into v_legacy from public.import_diffs where record_key = 'cx-call-moved';
  verdict := public.decide_import_diff(v_legacy, true, v_curator);
  perform tests.check('CODEX-A finding 15: a waiting change with no event on record cannot be approved',
    verdict = 'conflict' and (select application_deadline = '2040-01-31' from public.events where id = v_two)
    and (select status = 'pending' from public.import_diffs where id = v_legacy), verdict);
  verdict := public.decide_import_diff(v_legacy, false, v_curator);
  perform tests.check('CODEX-A finding 15: it can still be rejected', verdict = 'ok' and (select status = 'rejected' from public.import_diffs where id = v_legacy), verdict);
  select id into v_legacy from public.import_diffs where record_key = 'cx-call-quiet';
  verdict := public.decide_import_diff(v_legacy, true, v_curator);
  perform tests.check('CODEX-A finding 15: a waiting change whose call never moved is approved as before',
    verdict = 'ok' and (select application_deadline = '2040-04-15' from public.events where id = 'c0de9000-0000-0000-0000-000000000003'), verdict);
end $$;

-- Finding 22. A and B resemble each other, B and C resemble each other, A and C do not (their dates are too far
-- apart). A and B are waiting for review; C is not.
insert into public.events (id, name, name_key, city, event_date, needs_review, curator_verified) values
  ('c0de9000-0000-0000-0000-0000000000a1', 'TEDxCodexRiverton', 'codexriverton', 'Riverton', '2041-03-01', true, false),
  ('c0de9000-0000-0000-0000-0000000000b1', 'TEDxCodexRiverton', 'codexriverton', 'Riverton', '2041-04-15', true, false),
  ('c0de9000-0000-0000-0000-0000000000c1', 'TEDxCodexRiverton', 'codexriverton', 'Riverton', '2041-06-01', false, true),
  ('c0de9000-0000-0000-0000-0000000000d1', 'TEDxCodexHarbour', 'codexharbour', 'Harbour', '2041-03-01', true, false),
  ('c0de9000-0000-0000-0000-0000000000e1', 'TEDxCodexHarbour', 'codexharbour', 'Harbour', '2041-03-05', false, true);
do $$
declare
  v_curator uuid := 'c0de0000-0000-0000-0000-000000000008';
  a uuid := 'c0de9000-0000-0000-0000-0000000000a1';
  b uuid := 'c0de9000-0000-0000-0000-0000000000b1';
  c uuid := 'c0de9000-0000-0000-0000-0000000000c1';
  d uuid := 'c0de9000-0000-0000-0000-0000000000d1';
  e uuid := 'c0de9000-0000-0000-0000-0000000000e1';
  done boolean;
  v_got text;
begin
  perform tests.check('CODEX-A finding 22: the list has the pairs A/B and B/C, and no pair A/C',
    (select array_agg(candidate_id order by candidate_id) = array[b] from public.event_dedup_candidates(a))
    and (select array_agg(candidate_id order by candidate_id) = array[a, c] from public.event_dedup_candidates(b)));
  done := public.keep_both_events(a, b, v_curator);
  perform tests.check('CODEX-A finding 22: keeping A and B stores a decision for that pair',
    done and (select count(*) = 1 and bool_and(event_a = least(a, b) and event_b = greatest(a, b) and decided_by = v_curator and decision = 'keep_both')
      from public.event_dedup_decisions where a in (event_a, event_b)));
  perform tests.check('CODEX-A finding 22: A has no pair left and leaves the queue; B keeps its flag because B and C is undecided',
    (select not needs_review from public.events where id = a) and (select needs_review from public.events where id = b));
  perform tests.check('CODEX-A finding 22: so the pair B/C is still there for a curator to look at',
    exists (select 1 from public.events ev, public.event_dedup_candidates(ev.id) cand
      where ev.id = b and ev.needs_review and cand.candidate_id = c
        and not exists (select 1 from public.event_dedup_decisions k where k.event_a = least(ev.id, cand.candidate_id) and k.event_b = greatest(ev.id, cand.candidate_id))));
  perform tests.check('CODEX-A finding 22: the same decision again changes nothing and says so',
    not public.keep_both_events(b, a, v_curator) and (select count(*) = 1 from public.event_dedup_decisions where b in (event_a, event_b)));
  done := public.keep_both_events(c, b, v_curator);
  perform tests.check('CODEX-A finding 22: once B and C is decided too, B leaves the queue',
    done and (select not needs_review from public.events where id = b) and (select count(*) = 2 from public.event_dedup_decisions where b in (event_a, event_b)));

  -- A candidate that has expired is not a pair any more.
  update public.events set expired = true where id = e;
  insert into public.events (id, name, name_key, city, event_date, needs_review) values ('c0de9000-0000-0000-0000-0000000000f1', 'TEDxCodexHarbour', 'codexharbour', 'Harbour', '2041-03-09', false);
  done := public.keep_both_events(d, 'c0de9000-0000-0000-0000-0000000000f1', v_curator);
  perform tests.check('CODEX-A finding 22: an expired look-alike does not keep an event in the queue',
    done and (select not needs_review from public.events where id = d));
  perform tests.check('CODEX-A finding 22: one event, or an event that is not there, is not a pair',
    not public.keep_both_events(a, a, v_curator) and not public.keep_both_events(a, 'c0de9000-0000-0000-0000-00000000dead', v_curator) and not public.keep_both_events(a, null, v_curator));
  perform tests.act_as('c0de0000-0000-0000-0000-000000000001');
  v_got := tests.outcome($q$select public.keep_both_events('c0de9000-0000-0000-0000-0000000000a1', 'c0de9000-0000-0000-0000-0000000000c1')$q$);
  perform tests.act_as(null);
  perform tests.check('CODEX-A finding 22: a member cannot decide pairs, and the decisions are closed to members',
    v_got like '42501 %'
    and not has_function_privilege('authenticated', 'public.keep_both_events(uuid, uuid, uuid)', 'execute')
    and has_function_privilege('service_role', 'public.keep_both_events(uuid, uuid, uuid)', 'execute')
    and not has_table_privilege('authenticated', 'public.event_dedup_decisions', 'select')
    and has_table_privilege('service_role', 'public.event_dedup_decisions', 'select')
    and (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.event_dedup_decisions'::regclass), v_got);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Contracts: every function the app calls after this migration, with its parameters and return type, and the
-- grants that earlier migrations gave to functions this one replaces.
-- ---------------------------------------------------------------------------------------------------
do $$
declare v_contract record; v_found text;
begin
  for v_contract in select * from (values
    ('record_duplicate_refund', 'p_session text, p_refund text, p_status text', 'jsonb'),
    ('give_back_plan_checkout', 'p_user uuid, p_token text, p_release_hold boolean', 'boolean'),
    ('record_payment_refunds', 'p_invoice text, p_payment_intent text, p_refunds jsonb', 'void'),
    ('finish_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb', 'uuid'),
    ('delete_outline_if_empty', 'p_outline uuid', 'boolean'),
    ('claim_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid', 'boolean'),
    ('finish_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid, p_sent boolean', 'void'),
    ('save_launch_plan_dates', 'p_talk uuid, p_dates jsonb', 'integer'),
    ('keep_both_events', 'p_event uuid, p_other uuid, p_actor uuid', 'boolean'),
    ('mark_subscription_duplicate', 'p_user uuid, p_subscription text, p_reason text', 'boolean'),
    ('settle_plan_checkout', 'p_user uuid, p_session text, p_created timestamp with time zone, p_tier plan_kind, p_subscription text', 'text'),
    ('save_application_answers', 'p_application uuid, p_entries jsonb, p_only_empty boolean', 'jsonb'),
    ('replace_factcheck_claims', 'p_version uuid, p_claims jsonb', 'integer'),
    ('decide_import_diff', 'p_diff bigint, p_accept boolean, p_actor uuid', 'text'),
    ('finalize_outline', 'p_version uuid', 'void'),
    ('script_rubric_complete', 'p_rubric jsonb', 'boolean')
  ) as v(fn, args, result) loop
    select string_agg(pg_get_function_result(p.oid), ' | ') into v_found from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = v_contract.fn and pg_get_function_identity_arguments(p.oid) = v_contract.args;
    perform tests.check(format('CODEX-A contract: %s(%s) returns %s', v_contract.fn, v_contract.args, v_contract.result),
      v_found = v_contract.result, coalesce(v_found, 'no function with these parameters'));
  end loop;
end $$;
select tests.check('CODEX-A contract: every security definer function of this migration pins its search path',
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
    and p.proname in ('settle_plan_checkout', 'mark_subscription_duplicate', 'record_duplicate_refund', 'give_back_plan_checkout', 'record_payment_refunds',
      'finish_ai_call', 'reserve_ai_usage', 'delete_outline_if_empty', 'finalize_outline', 'save_application_answers', 'claim_member_reminder',
      'finish_member_reminder', 'reapply_reminders_due', 'script_deadline_reminders_due', 'set_publication', 'save_launch_plan_dates',
      'import_diffs_stamp_event', 'decide_import_diff', 'keep_both_events')
    and not coalesce(p.proconfig::text, '') like '%search_path=public%'));
select tests.check('CODEX-A contract: functions members call keep their grants, and server functions stay closed to members',
  has_function_privilege('authenticated', 'public.set_publication(uuid, public.publication_state, text, text, date, date, text)', 'execute')
  and has_function_privilege('authenticated', 'public.finalize_outline(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.save_application_answers(uuid, jsonb, boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.replace_factcheck_claims(uuid, jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.script_rubric_complete(jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.save_application_answers(uuid, jsonb, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'execute')
  and has_function_privilege('service_role', 'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.decide_import_diff(bigint, boolean, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.decide_import_diff(bigint, boolean, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.reapply_reminders_due()', 'execute')
  and has_function_privilege('service_role', 'public.script_deadline_reminders_due()', 'execute'));

-- ---------------------------------------------------------------------------------------------------
select name, coalesce(left(detail, 200), '') as detail from tests.results where name like 'CODEX-A%' and not passed order by name;
select count(*) filter (where passed) as codex_a_passed, count(*) filter (where not passed) as codex_a_failed from tests.results where name like 'CODEX-A%';
do $$
begin
  if exists (select 1 from tests.results where name like 'CODEX-A%' and not passed) then
    raise exception 'Codex Batch A checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where name like 'CODEX-A%' and not passed);
  end if;
  if (select count(*) from tests.results where name like 'CODEX-A%') < 110 then
    raise exception 'Codex Batch A checks did not all run: % of at least 110', (select count(*) from tests.results where name like 'CODEX-A%');
  end if;
end $$;
rollback;

-- The one committed fixture (finding 7) is removed again.
delete from public.outline_versions where id = 'c0de3000-0000-0000-0000-0000000000ff';
delete from auth.users where id in ('c0de0000-0000-0000-0000-0000000000f1', 'c0de0000-0000-0000-0000-0000000000f2');
