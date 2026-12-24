-- Loop 3b: migration 0036, the seven regressions found in the recheck of 0035.
--   Medium 4, Low 1, Low 3   refund of a retired payment (state per payment, news without a refund id, "told")
--   Medium 1                 taking back the retirement of an overlapping subscription puts the plan back
--   Medium 3, Low 2          AI metering (an allowance used once for a piece of work, blocked results)
-- Medium 2 is in the app (the mark Stripe carries); see apps/web/tests/loop3b-regressions.test.ts.
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
--
-- The migration is applied a second time below, over rows shaped the way a live database holds them after 0035
-- (a refund on record with no payment). That checks that it can be run again and that such rows go on working.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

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

create or replace function tests.reservation(p_session text) returns jsonb
language sql as $$
  select to_jsonb(r) from public.founding_seat_reservations r where r.checkout_session_id = p_session
$$;

-- One piece of refund news, as the app sends it.
create or replace function tests.news(p_payment text, p_status text, p_refund text, p_created timestamptz) returns jsonb
language sql as $$
  select jsonb_build_object('payment', p_payment, 'status', p_status, 'refund', p_refund, 'created', p_created)
$$;

-- A subscription as the app reads it from Stripe. Each reading is later than the one before.
create or replace function tests.stripe_says(p_id text, p_user uuid, p_status text, p_period_end timestamptz, p_founding boolean default false) returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_l3b', 'status', p_status,
    'plan', case when p_founding then 'founding' else 'regular' end, 'billing_period', 'monthly', 'founding_price', p_founding,
    'price_id', 'price_l3b', 'amount_cents', 9700, 'current_period_end', p_period_end,
    'canceled_at', case when p_status = 'canceled' then now() end, 'observed_at', clock_timestamp())
$$;

create or replace function tests.ai_call(p_id uuid, p_credits integer default 60) returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'action_key', 'script_section', 'model', 'm', 'prompt_version', 'script_section.v1',
    'input_tokens', 100, 'output_tokens', 50, 'cache_read_tokens', 0, 'cost_usd', 0.01, 'latency_ms', 900, 'credits_charged', p_credits)
$$;
create or replace function tests.ai_result(p_id uuid, p_text text default 'done', p_blocking boolean default false) returns jsonb
language sql as $$
  select jsonb_build_object('llmCallId', p_id, 'output', jsonb_build_object('text', p_text), 'blocking', p_blocking, 'creditsCharged', 60)
$$;
-- What a member has been charged in all, and the script drafts they have used this month.
create or replace function tests.credits_charged(p_user uuid) returns bigint
language sql as $$
  select coalesce(sum(credits), 0) from public.credits_ledger where user_id = p_user and status = 'settled'
$$;
create or replace function tests.drafts_used(p_user uuid) returns integer
language sql as $$
  select script_drafts_used from public.allowances where user_id = p_user and period_start = date_trunc('month', now() at time zone 'utc')::date
$$;
create or replace function tests.draft_scope(p_user uuid, p_scope text) returns jsonb
language sql as $$
  select to_jsonb(s) from public.allowance_scopes s where s.user_id = p_user and s.allowance_key = 'script_draft' and s.scope_id = p_scope
$$;

-- ---------------------------------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('10096000-0000-0000-0000-000000000001', 'loop3b-refund@test.local'),
  ('10096000-0000-0000-0000-000000000002', 'loop3b-lapsed@test.local'),
  ('10096000-0000-0000-0000-000000000003', 'loop3b-deployed@test.local'),
  ('10096000-0000-0000-0000-000000000004', 'loop3b-carried@test.local'),
  ('10096000-0000-0000-0000-000000000005', 'loop3b-founding@test.local'),
  ('10096000-0000-0000-0000-000000000006', 'loop3b-order@test.local'),
  ('10096000-0000-0000-0000-000000000011', 'loop3b-draft@test.local'),
  ('10096000-0000-0000-0000-000000000012', 'loop3b-alone@test.local'),
  ('10096000-0000-0000-0000-000000000013', 'loop3b-lease@test.local'),
  ('10096000-0000-0000-0000-000000000014', 'loop3b-blocked@test.local'),
  ('10096000-0000-0000-0000-000000000015', 'loop3b-plain@test.local');
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() + interval '20 days'
where user_id::text like '10096000-0000-0000-0000-0000000000__';

-- Retired payments of member 1. The last three are rows as 0035 left them: a refund on record, no payment known.
insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason) values
  ('cs_l3b_two', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_two', null),
  ('cs_l3b_event', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_event', null),
  ('cs_l3b_same', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_same', null),
  ('cs_l3b_noid', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_noid', null),
  ('cs_l3b_noid2', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_noid2', null),
  ('cs_l3b_told', '10096000-0000-0000-0000-000000000001', 'founding', now(), 'duplicate', 'sub_l3b_told', 'founding_over_capacity'),
  ('cs_l3b_deployed', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_deployed', null),
  ('cs_l3b_paid', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'paid', 'sub_l3b_paid', null);
insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason,
  refund_id, refund_status, refund_created_at, refund_past_ids) values
  ('cs_l3b_old', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_old', null, 're_l3b_old', 'pending', '2026-12-20 10:00:00+00', '{}'),
  ('cs_l3b_old2', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_old2', null, 're_l3b_old2', 'failed', '2026-12-20 10:00:00+00', '{}'),
  -- The audit's case as 0035 recorded it: the second payment's refund on record, the first payment's last attempt dropped as past.
  ('cs_l3b_stuck', '10096000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3b_stuck', null, 're_l3b_s2', 'pending', '2026-12-20 10:03:20+00', '{re_l3b_s1c}');

-- ---------------------------------------------------------------------------------------------------
-- The migration, a second time
-- ---------------------------------------------------------------------------------------------------
\ir ../supabase/migrations/0036_loop3b_gemini_regression_fixes.sql

select tests.check('LOOP3B M4: running the migration again leaves a row of 0035 as it was',
  tests.reservation('cs_l3b_old')->>'refund_id' = 're_l3b_old' and tests.reservation('cs_l3b_old')->>'refund_status' = 'pending'
  and tests.reservation('cs_l3b_old')->'refund_by_payment' = '{}'::jsonb);

-- ---------------------------------------------------------------------------------------------------
-- Medium 4: the state of a refund is kept per payment
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  r jsonb;
  t100 timestamptz := '2026-12-20 10:01:40+00';
  t110 timestamptz := '2026-12-20 10:01:50+00';
  t120 timestamptz := '2026-12-20 10:02:00+00';
  t200 timestamptz := '2026-12-20 10:03:20+00';
  t500 timestamptz := '2026-12-20 10:08:20+00';
begin
  -- An invoice paid by two payments. First settlement: a first attempt on each, both on their way.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(
    tests.news('pi_l3b_1', 'pending', 're_l3b_1a', t100), tests.news('pi_l3b_2', 'pending', 're_l3b_2', t200)), 'evt_1');
  perform tests.check('LOOP3B M4: the first reading records each payment''s refund, and the newest pending one decides the whole',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3b_2' and (r->>'applied')::boolean and not (r->>'announce')::boolean and not (r->>'reopened')::boolean
    and tests.reservation('cs_l3b_two')->'refund_by_payment'->'pi_l3b_1'->>'id' = 're_l3b_1a'
    and tests.reservation('cs_l3b_two')->'refund_by_payment'->'pi_l3b_2'->>'id' = 're_l3b_2'
    and (tests.reservation('cs_l3b_two')->>'refund_created_at')::timestamptz = t200, r::text);

  -- The audit's case: the first payment runs out of attempts, the last one created at 120. The second payment's
  -- refund, created at 200, is still pending.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(
    tests.news('pi_l3b_1', 'failed', 're_l3b_1c', t120), tests.news('pi_l3b_2', 'pending', 're_l3b_2', t200)), 'evt_2');
  perform tests.check('LOOP3B M4: a refund that failed for good on one payment is recorded although another payment''s refund is newer',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_1c' and (r->>'reopened')::boolean and (r->>'applied')::boolean and not (r->>'announce')::boolean
    and tests.reservation('cs_l3b_two')->>'refund_status' = 'failed'
    and (tests.reservation('cs_l3b_two')->>'refund_created_at')::timestamptz = t120, r::text);
  perform tests.check('LOOP3B M4: the attempt it replaced is past, and the other payment''s refund is not',
    tests.reservation('cs_l3b_two')->'refund_past_ids' = '["re_l3b_1a"]'::jsonb
    and tests.reservation('cs_l3b_two')->'refund_by_payment'->'pi_l3b_2'->>'status' = 'pending', tests.reservation('cs_l3b_two')::text);
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(
    tests.news('pi_l3b_1', 'failed', 're_l3b_1c', t120), tests.news('pi_l3b_2', 'pending', 're_l3b_2', t200)), 'evt_2');
  perform tests.check('LOOP3B M4: the same reading again is not a second reopening',
    r->>'refund_status' = 'failed' and not (r->>'reopened')::boolean, r::text);

  -- The protections of 0035 hold, payment by payment.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(tests.news('pi_l3b_1', 'succeeded', 're_l3b_1a', t100)), 'evt_old');
  perform tests.check('LOOP3B M4: an older attempt''s late "succeeded" does not replace the newer "failed" of its payment',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_1c' and not (r->>'applied')::boolean and not (r->>'announce')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(tests.news('pi_l3b_1', 'succeeded', 're_l3b_1c', t120)), 'evt_old2');
  perform tests.check('LOOP3B M4: nor does an old "succeeded" of the failed refund itself',
    r->>'refund_status' = 'failed' and not (r->>'applied')::boolean and tests.reservation('cs_l3b_two')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(tests.news('pi_l3b_1', 'pending', 're_l3b_1b', t110)), 'evt_old3');
  perform tests.check('LOOP3B M4: news of an attempt older than the one on record for its payment is stale, and remembered as past',
    r->>'refund_status' = 'failed' and not (r->>'applied')::boolean
    and tests.reservation('cs_l3b_two')->'refund_past_ids' = '["re_l3b_1a", "re_l3b_1b"]'::jsonb, r::text);

  -- The other payment's refund succeeds. One payment is still failed, so the whole is.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(
    tests.news('pi_l3b_1', 'failed', 're_l3b_1c', t120), tests.news('pi_l3b_2', 'succeeded', 're_l3b_2', t200)), 'evt_3');
  perform tests.check('LOOP3B M4: a newer "succeeded" of another payment does not replace the failure, and announces nothing',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_1c' and not (r->>'announce')::boolean and not (r->>'reopened')::boolean
    and tests.reservation('cs_l3b_two')->'refund_by_payment'->'pi_l3b_2'->>'status' = 'succeeded'
    and not public.confirm_duplicate_refund_told('cs_l3b_two'), r::text);

  -- A person pays the first payment back by hand: a new refund of that payment, newer than its failed attempts.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(
    tests.news('pi_l3b_1', 'succeeded', 're_l3b_1m', t500), tests.news('pi_l3b_2', 'succeeded', 're_l3b_2', t200)), 'evt_4');
  perform tests.check('LOOP3B M4: once every payment''s refund has succeeded the whole has, and the event is told to announce',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3b_1m' and (r->>'announce')::boolean and (r->>'applied')::boolean
    and tests.reservation('cs_l3b_two')->>'refund_tell_claim' = 'evt_4', r::text);
  -- And the second payment's refund fails after all. It is older than the refund that decides the whole.
  r := public.note_duplicate_refund('cs_l3b_two', jsonb_build_array(tests.news('pi_l3b_2', 'failed', 're_l3b_2', t200)), 'evt_5');
  perform tests.check('LOOP3B M4: a refund of one payment failing after the whole succeeded reopens it, however new the other payment''s refund is',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_2' and (r->>'reopened')::boolean
    and tests.reservation('cs_l3b_two')->>'refund_tell_claim' is null, r::text);

  -- The same through a refund's own event, which carries one piece of news.
  r := public.note_duplicate_refund('cs_l3b_event', jsonb_build_array(tests.news('pi_l3b_e2', 'pending', 're_l3b_e2', t200)), 'evt_a');
  r := public.note_duplicate_refund('cs_l3b_event', jsonb_build_array(tests.news('pi_l3b_e1', 'failed', 're_l3b_e1', t120)), 'evt_b');
  perform tests.check('LOOP3B M4: the event of one payment''s refund failing is not stale behind another payment''s newer refund',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_e1' and (r->>'reopened')::boolean and (r->>'applied')::boolean
    and tests.reservation('cs_l3b_event')->'refund_past_ids' = '[]'::jsonb, r::text);
  r := public.note_duplicate_refund(null, jsonb_build_array(tests.news('pi_l3b_e2', 'succeeded', 're_l3b_e2', t200)), 'evt_c');
  perform tests.check('LOOP3B M4: without a session, a refund is found by its id also when another payment''s refund decides the whole',
    r->>'session' = 'cs_l3b_event' and r->>'refund_status' = 'failed' and not (r->>'announce')::boolean
    and tests.reservation('cs_l3b_event')->'refund_by_payment'->'pi_l3b_e2'->>'status' = 'succeeded', r::text);

  -- One payment, with its payment named: exactly the order rules of 0035.
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'pending', 're_l3b_new', t200)), 'evt_a');
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'failed', 're_l3b_older', t120)), 'evt_b');
  perform tests.check('LOOP3B M4: within one payment an older attempt failing is still stale behind the newer attempt',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3b_new' and not (r->>'reopened')::boolean and not (r->>'applied')::boolean
    and tests.reservation('cs_l3b_same')->'refund_past_ids' = '["re_l3b_older"]'::jsonb, r::text);
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'succeeded', 're_l3b_new', t200)), 'evt_c');
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'failed', 're_l3b_new', t200)), 'evt_d');
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'succeeded', 're_l3b_new', t200)), 'evt_c');
  perform tests.check('LOOP3B M4: and an old "succeeded" does not replace the newer "failed" of the same refund',
    r->>'refund_status' = 'failed' and not (r->>'applied')::boolean and not (r->>'announce')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3b_same', jsonb_build_array(tests.news('pi_l3b_s', 'succeeded', 're_l3b_newest', t500)), 'evt_e');
  perform tests.check('LOOP3B M4: a newer attempt of the same payment that succeeds replaces the failed one',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3b_newest' and (r->>'announce')::boolean
    and tests.reservation('cs_l3b_same')->'refund_past_ids' = '["re_l3b_older", "re_l3b_new"]'::jsonb, r::text);

  -- Rows from before this migration: a refund on record whose payment is not known.
  r := public.note_duplicate_refund('cs_l3b_old', jsonb_build_array(tests.news('pi_l3b_o', 'succeeded', 're_l3b_old', '2026-12-20 10:00:00+00')), 'evt_a');
  perform tests.check('LOOP3B M4: news of the refund on a row of 0035 moves that record on, and names its payment',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3b_old' and (r->>'announce')::boolean
    and tests.reservation('cs_l3b_old')->'refund_by_payment' ? 'pi_l3b_o' and not (tests.reservation('cs_l3b_old')->'refund_by_payment' ? ''), r::text);
  r := public.note_duplicate_refund('cs_l3b_old2', jsonb_build_array(tests.news('pi_l3b_o2', 'pending', 're_l3b_retry', t500)), 'evt_a');
  perform tests.check('LOOP3B M4: a new attempt on a row of 0035 replaces its one record, as an attempt of the same payment',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3b_retry'
    and tests.reservation('cs_l3b_old2')->'refund_past_ids' = '["re_l3b_old2"]'::jsonb
    and (select count(*) = 1 from jsonb_object_keys(tests.reservation('cs_l3b_old2')->'refund_by_payment')), r::text);
  r := public.note_duplicate_refund('cs_l3b_stuck', jsonb_build_array(
    tests.news('pi_l3b_s1', 'failed', 're_l3b_s1c', t120), tests.news('pi_l3b_s2', 'pending', 're_l3b_s2', t200)), 'evt_a');
  perform tests.check('LOOP3B M4: a row that 0035 left pending behind the other payment is put right by the next reading',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_s1c' and (r->>'reopened')::boolean
    and tests.reservation('cs_l3b_stuck')->'refund_by_payment'->'pi_l3b_s2'->>'id' = 're_l3b_s2'
    and tests.reservation('cs_l3b_stuck')->'refund_by_payment'->'pi_l3b_s1'->>'status' = 'failed', r::text);

  -- The functions the deployed app calls name no payment: one record, the rules of 0035.
  r := public.note_duplicate_refund('cs_l3b_deployed', 're_l3b_d1', 'pending', t200, 'evt_a');
  r := public.note_duplicate_refund('cs_l3b_deployed', 're_l3b_d0', 'failed', t120, 'evt_b');
  perform tests.check('LOOP3B M4: through the five-parameter function an older refund failing is stale, as in 0035',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3b_d1' and not (r->>'applied')::boolean
    and (select count(*) = 1 from jsonb_object_keys(tests.reservation('cs_l3b_deployed')->'refund_by_payment')), r::text);
  r := public.record_duplicate_refund('cs_l3b_deployed', 're_l3b_d1', 'succeeded');
  perform tests.check('LOOP3B M4: and the three-parameter function still announces and stores the telling in one step',
    r->>'refund_status' = 'succeeded' and (r->>'announce')::boolean and tests.reservation('cs_l3b_deployed')->>'refund_told_at' is not null, r::text);

  perform tests.check('LOOP3B M4: news that is not a list of states is refused, and a paid checkout is not ours',
    tests.outcome($q$select public.note_duplicate_refund('cs_l3b_two', '[]'::jsonb, 'evt_x')$q$) like '22023 INVALID_REFUND_STATUS%'
    and tests.outcome($q$select public.note_duplicate_refund('cs_l3b_two', '{"status":"failed"}'::jsonb, 'evt_x')$q$) like '22023 INVALID_REFUND_STATUS%'
    and tests.outcome($q$select public.note_duplicate_refund('cs_l3b_two', '[{"refund":"re_x","status":"refunded"}]'::jsonb, 'evt_x')$q$) like '22023 INVALID_REFUND_STATUS%'
    and tests.outcome($q$select public.note_duplicate_refund('cs_l3b_two', null::jsonb, 'evt_x')$q$) like '22023 INVALID_REFUND_STATUS%'
    and public.note_duplicate_refund('cs_l3b_paid', jsonb_build_array(tests.news('pi_x', 'failed', 're_x', now())), 'evt_x') is null
    and public.note_duplicate_refund(null, jsonb_build_array(tests.news('pi_x', 'failed', 're_l3b_unknown', now())), 'evt_x') is null
    and tests.reservation('cs_l3b_paid')->>'refund_status' is null);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Low 1: news without a refund id does not replace "failed"
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  r jsonb;
  t1 timestamptz := '2026-12-20 10:00:00+00';
begin
  r := public.note_duplicate_refund('cs_l3b_noid', 're_l3b_n1', 'failed', t1, 'evt_a');
  r := public.note_duplicate_refund('cs_l3b_noid', null, 'succeeded', null, 'evt_b');
  perform tests.check('LOOP3B L1: a "succeeded" that names no refund does not replace "failed"',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_n1' and not (r->>'applied')::boolean and not (r->>'announce')::boolean
    and tests.reservation('cs_l3b_noid')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund('cs_l3b_noid', null, 'pending', null, 'evt_c');
  perform tests.check('LOOP3B L1: nor does a "pending" that names no refund',
    r->>'refund_status' = 'failed' and not (r->>'applied')::boolean, r::text);
  r := public.record_duplicate_refund('cs_l3b_noid', null, 'succeeded');
  perform tests.check('LOOP3B L1: the three-parameter function keeps "failed" as well, and tells no one',
    r->>'refund_status' = 'failed' and not (r->>'announce')::boolean and tests.reservation('cs_l3b_noid')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund('cs_l3b_noid', jsonb_build_array(tests.news('pi_l3b_n', 'succeeded', null, null)), 'evt_d');
  perform tests.check('LOOP3B L1: the same with the payment named',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3b_n1' and not (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3b_noid', 're_l3b_n2', 'succeeded', t1 + interval '1 hour', 'evt_e');
  perform tests.check('LOOP3B L1: a newer attempt that names its refund still replaces the failed one',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3b_n2' and (r->>'announce')::boolean, r::text);

  -- What held before still holds.
  r := public.note_duplicate_refund('cs_l3b_noid2', null, 'succeeded', null, 'evt_a');
  perform tests.check('LOOP3B L1: the first news is recorded with or without a refund id',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' is null and (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3b_noid2', null, 'pending', null, 'evt_b');
  perform tests.check('LOOP3B L1: "pending" still does not replace "succeeded"',
    r->>'refund_status' = 'succeeded' and not (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3b_noid2', null, 'failed', null, 'evt_c');
  perform tests.check('LOOP3B L1: and a failure is recorded whatever it names',
    r->>'refund_status' = 'failed' and (r->>'reopened')::boolean and (r->>'applied')::boolean, r::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Low 3: "told" is stored only while the refund on record is still succeeded
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  r jsonb;
  t1 timestamptz := '2026-12-20 10:00:00+00';
  t2 timestamptz := '2026-12-21 10:00:00+00';
  done boolean;
begin
  r := public.note_duplicate_refund('cs_l3b_told', jsonb_build_array(tests.news('pi_l3b_t', 'succeeded', 're_l3b_t1', t1)), 'evt_ok');
  perform tests.check('LOOP3B L3: a refund that succeeded is to be announced', (r->>'announce')::boolean, r::text);
  -- Between the announcement and its confirmation the refund fails.
  r := public.note_duplicate_refund('cs_l3b_told', jsonb_build_array(tests.news('pi_l3b_t', 'failed', 're_l3b_t1', t1)), 'evt_fail');
  done := public.confirm_duplicate_refund_told('cs_l3b_told');
  perform tests.check('LOOP3B L3: the telling is not stored once the refund has failed',
    not done and tests.reservation('cs_l3b_told')->>'refund_told_at' is null and tests.reservation('cs_l3b_told')->>'refund_status' = 'failed');
  r := public.note_duplicate_refund('cs_l3b_told', jsonb_build_array(tests.news('pi_l3b_t', 'pending', 're_l3b_t2', t2)), 'evt_retry');
  perform tests.check('LOOP3B L3: nor while the next attempt is only on its way',
    not public.confirm_duplicate_refund_told('cs_l3b_told') and tests.reservation('cs_l3b_told')->>'refund_told_at' is null);
  -- The attempt that succeeds is announced, and that telling is stored.
  r := public.note_duplicate_refund('cs_l3b_told', jsonb_build_array(tests.news('pi_l3b_t', 'succeeded', 're_l3b_t2', t2)), 'evt_done');
  done := public.confirm_duplicate_refund_told('cs_l3b_told');
  perform tests.check('LOOP3B L3: so the refund that does succeed is announced, and then stored as told',
    (r->>'announce')::boolean and done and tests.reservation('cs_l3b_told')->>'refund_told_at' is not null
    and tests.reservation('cs_l3b_told')->>'refund_tell_claim' is null and not public.confirm_duplicate_refund_told('cs_l3b_told'), r::text);
  perform tests.check('LOOP3B L3: there is nothing to confirm for a paid checkout or an unknown session',
    not public.confirm_duplicate_refund_told('cs_l3b_paid') and not public.confirm_duplicate_refund_told('cs_l3b_missing'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 1: taking back a retirement puts the member's plan back
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10096000-0000-0000-0000-000000000002';
  v uuid := '10096000-0000-0000-0000-000000000003';
  w uuid := '10096000-0000-0000-0000-000000000004';
  f uuid := '10096000-0000-0000-0000-000000000005';
  o uuid := '10096000-0000-0000-0000-000000000006';
  a_end timestamptz := now() + interval '20 days';
  b_end timestamptz := now() + interval '29 days';
  r jsonb;
  ok boolean;
begin
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, current_period_end, created_at) values
    ('sub_l3b_a', u, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, a_end, now() - interval '10 days'),
    ('sub_l3b_b', u, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, b_end, now() - interval '1 hour'),
    ('sub_l3b_va', v, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, a_end, now() - interval '10 days'),
    ('sub_l3b_vb', v, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, b_end, now() - interval '1 hour'),
    ('sub_l3b_wa', w, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, a_end, now() - interval '10 days'),
    ('sub_l3b_wb', w, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, b_end, now() - interval '1 hour'),
    ('sub_l3b_wc', w, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, b_end, now() - interval '30 minutes'),
    ('sub_l3b_fa', f, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, a_end, now() - interval '10 days'),
    ('sub_l3b_fb', f, 'cus_l3b', 'active', 'founding', 'monthly', 'price_l3b_f', 1700, b_end, now() - interval '1 hour'),
    ('sub_l3b_oa', o, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, a_end, now() - interval '10 days'),
    ('sub_l3b_ob', o, 'cus_l3b', 'active', 'regular', 'monthly', 'price_l3b', 9700, b_end, now() - interval '1 hour');

  -- The audit's case. B is retired beside A. A's end is applied while B is marked: B does not count as a plan, so
  -- the member lapses to Spark. Then the app finds A ended and takes B's retirement back.
  ok := public.mark_subscription_duplicate(u, 'sub_l3b_b', 'overlapping_plan');
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_a', u, 'canceled', a_end));
  perform tests.check('LOOP3B M1: the kept subscription ending while the other is retired lapses the plan (the state to recover from)',
    ok and (r->>'lapsed')::boolean and (select plan = 'spark' from public.memberships where user_id = u), r::text);
  r := public.release_subscription_duplicate(u, 'sub_l3b_b', tests.stripe_says('sub_l3b_b', u, 'active', b_end), tests.stripe_says('sub_l3b_a', u, 'canceled', a_end));
  perform tests.check('LOOP3B M1: taking the retirement back puts the plan back from the subscription that goes on',
    (r->>'released')::boolean and (r->>'restored')::boolean and tests.reservation('sub:sub_l3b_b') is null
    and (select plan = 'regular' and billing_period = 'monthly' and plan_ends_at = b_end and not founding_price from public.memberships where user_id = u)
    and public.has_member_access(u), r::text);
  r := public.release_subscription_duplicate(u, 'sub_l3b_b', tests.stripe_says('sub_l3b_b', u, 'canceled', b_end), null);
  perform tests.check('LOOP3B M1: repeating the call takes nothing back and writes nothing, whatever it is given',
    not (r->>'released')::boolean and not (r->>'restored')::boolean
    and (select status = 'active' from public.subscriptions where id = 'sub_l3b_b')
    and (select plan = 'regular' and plan_ends_at = b_end from public.memberships where user_id = u), r::text);
  ok := public.mark_subscription_duplicate(u, 'sub_l3b_b', 'overlapping_plan');
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_b', u, 'canceled', b_end));
  perform tests.check('LOOP3B M1: the released subscription is the member''s one plan again: it cannot be retired, and its end lapses the plan',
    not ok and (r->>'lapsed')::boolean and (select plan = 'spark' from public.memberships where user_id = u), r::text);

  -- An earlier delivery had already put the plan back to A, which sets B's stored copy to canceled (0032). A ends
  -- and the plan lapses. What Stripe says now about B is what counts.
  ok := public.mark_subscription_duplicate(o, 'sub_l3b_ob', 'overlapping_plan');
  ok := public.restore_duplicate_checkout_plan(o, 'sub_l3b_ob', tests.stripe_says('sub_l3b_oa', o, 'active', a_end));
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_oa', o, 'canceled', a_end));
  perform tests.check('LOOP3B M1: (setup) the retired subscription''s stored copy is canceled and the plan has lapsed',
    (select status = 'canceled' from public.subscriptions where id = 'sub_l3b_ob') and (select plan = 'spark' from public.memberships where user_id = o));
  r := public.release_subscription_duplicate(o, 'sub_l3b_ob', tests.stripe_says('sub_l3b_ob', o, 'past_due', b_end), tests.stripe_says('sub_l3b_oa', o, 'canceled', a_end));
  perform tests.check('LOOP3B M1: the plan is put back from what Stripe says now, also for a subscription that is past due',
    (r->>'released')::boolean and (r->>'restored')::boolean
    and (select status = 'past_due' and plan_lapsed_at is null from public.subscriptions where id = 'sub_l3b_ob')
    and (select plan = 'regular' and plan_ends_at = b_end from public.memberships where user_id = o), r::text);

  -- The function the deployed app calls has nothing from Stripe: the stored copy is used.
  ok := public.mark_subscription_duplicate(v, 'sub_l3b_vb', 'overlapping_plan');
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_va', v, 'canceled', a_end));
  ok := public.release_subscription_duplicate(v, 'sub_l3b_vb');
  perform tests.check('LOOP3B M1: the two-parameter function answers as before and puts the plan back from the stored copy',
    ok and tests.reservation('sub:sub_l3b_vb') is null
    and (select plan = 'regular' and plan_ends_at = b_end from public.memberships where user_id = v)
    and not public.release_subscription_duplicate(v, 'sub_l3b_vb'));

  -- Another subscription carries the plan: nothing is overwritten.
  update public.memberships set plan_ends_at = a_end where user_id = w;
  ok := public.mark_subscription_duplicate(w, 'sub_l3b_wb', 'overlapping_plan');
  r := public.release_subscription_duplicate(w, 'sub_l3b_wb', tests.stripe_says('sub_l3b_wb', w, 'active', b_end), null);
  perform tests.check('LOOP3B M1: while another running subscription carries the plan, the membership is left as it is',
    ok and (r->>'released')::boolean and not (r->>'restored')::boolean
    and (select plan = 'regular' and plan_ends_at = a_end from public.memberships where user_id = w), r::text);
  -- The same when the kept one has ended at Stripe but a third, older than the released one, goes on running.
  ok := public.mark_subscription_duplicate(w, 'sub_l3b_wc', 'overlapping_plan');
  update public.subscriptions set status = 'canceled' where id = 'sub_l3b_wa';
  r := public.release_subscription_duplicate(w, 'sub_l3b_wc', tests.stripe_says('sub_l3b_wc', w, 'active', b_end + interval '5 days'), tests.stripe_says('sub_l3b_wa', w, 'canceled', a_end));
  perform tests.check('LOOP3B M1: a released subscription that is not the one carrying the plan changes nothing either',
    ok and (r->>'released')::boolean and not (r->>'restored')::boolean
    and (select plan_ends_at = a_end from public.memberships where user_id = w), r::text);
  -- With the kept one's end given, the stored copy of it is brought up to date first, and then the released one carries.
  update public.subscriptions set status = 'active' where id = 'sub_l3b_wa';
  update public.subscriptions set status = 'canceled' where id = 'sub_l3b_wc';
  ok := public.mark_subscription_duplicate(w, 'sub_l3b_wb', 'overlapping_plan');
  r := public.release_subscription_duplicate(w, 'sub_l3b_wb', tests.stripe_says('sub_l3b_wb', w, 'active', b_end), tests.stripe_says('sub_l3b_wa', w, 'canceled', a_end));
  perform tests.check('LOOP3B M1: the kept subscription''s end is stored in the same step, so the released one is seen to carry the plan',
    ok and (r->>'released')::boolean and (r->>'restored')::boolean
    and (select status = 'canceled' from public.subscriptions where id = 'sub_l3b_wa')
    and (select plan_ends_at = b_end from public.memberships where user_id = w), r::text);
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_wa', w, 'canceled', a_end));
  perform tests.check('LOOP3B M1: and the kept subscription''s own end event, arriving later, does not lapse the plan',
    not (r->>'lapsed')::boolean and (select plan = 'regular' and plan_ends_at = b_end from public.memberships where user_id = w), r::text);

  -- A subscription that no longer holds a plan restores nothing; a founding one restores the founding price.
  ok := public.mark_subscription_duplicate(f, 'sub_l3b_fb', 'overlapping_plan');
  r := public.project_subscription_snapshot(tests.stripe_says('sub_l3b_fa', f, 'canceled', a_end));
  r := public.release_subscription_duplicate(f, 'sub_l3b_fb', tests.stripe_says('sub_l3b_fb', f, 'paused', b_end, true), null);
  perform tests.check('LOOP3B M1: a released subscription that is not running puts no plan back',
    (r->>'released')::boolean and not (r->>'restored')::boolean and (select plan = 'spark' from public.memberships where user_id = f), r::text);
  update public.subscriptions set status = 'active' where id = 'sub_l3b_fa';
  update public.subscriptions set status = 'active', observed_at = null where id = 'sub_l3b_fb';
  ok := public.mark_subscription_duplicate(f, 'sub_l3b_fb', 'overlapping_plan');
  -- What is given about another member's subscription, or about a different subscription, is not stored.
  r := public.release_subscription_duplicate(f, 'sub_l3b_fb', tests.stripe_says('sub_l3b_b', u, 'active', b_end), tests.stripe_says('sub_l3b_fb', f, 'canceled', b_end, true));
  perform tests.check('LOOP3B M1: a reading of another subscription is ignored, and nothing is put back from it',
    (r->>'released')::boolean and not (r->>'restored')::boolean
    and (select status = 'active' from public.subscriptions where id = 'sub_l3b_fb')
    and (select status = 'canceled' and user_id = u from public.subscriptions where id = 'sub_l3b_b'), r::text);
  ok := public.mark_subscription_duplicate(f, 'sub_l3b_fb', 'overlapping_plan');
  r := public.release_subscription_duplicate(f, 'sub_l3b_fb', tests.stripe_says('sub_l3b_fb', f, 'trialing', b_end, true), tests.stripe_says('sub_l3b_fa', f, 'canceled', a_end));
  perform tests.check('LOOP3B M1: a founding subscription puts the founding plan and price back',
    (r->>'released')::boolean and (r->>'restored')::boolean
    and (select plan = 'founding' and founding_price and plan_ends_at = b_end from public.memberships where user_id = f), r::text);

  -- What 0035 guarded is unchanged: only a mark nothing has been done about is taken back.
  update public.subscriptions set status = 'active' where id = 'sub_l3b_va';
  ok := public.mark_subscription_duplicate(v, 'sub_l3b_vb', 'overlapping_plan');
  perform public.note_duplicate_refund('sub:sub_l3b_vb', jsonb_build_array(tests.news('pi_l3b_v', 'pending', 're_l3b_v', now())), 'evt_v');
  update public.memberships set plan = 'spark', plan_ends_at = now() where user_id = v;
  r := public.release_subscription_duplicate(v, 'sub_l3b_vb', tests.stripe_says('sub_l3b_vb', v, 'active', b_end), tests.stripe_says('sub_l3b_va', v, 'canceled', a_end));
  perform tests.check('LOOP3B M1: once a refund is on record the retirement stays and nothing is put back or stored',
    ok and not (r->>'released')::boolean and not (r->>'restored')::boolean and tests.reservation('sub:sub_l3b_vb') is not null
    and (select status = 'active' from public.subscriptions where id = 'sub_l3b_va')
    and (select plan = 'spark' from public.memberships where user_id = v)
    and not ((public.release_subscription_duplicate(u, 'sub_l3b_vb', null, null))->>'released')::boolean, r::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 3: a reservation that paid for a piece of work is not given back once another request relies on it
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10096000-0000-0000-0000-000000000011';
  t1 uuid := '10096700-0000-0000-0000-000000000001';
  t2 uuid := '10096700-0000-0000-0000-000000000002';
  c1 uuid := '10096800-0000-0000-0000-000000000001';
  c2 uuid := '10096800-0000-0000-0000-000000000002';
  c3 uuid := '10096800-0000-0000-0000-000000000003';
  c4 uuid := '10096800-0000-0000-0000-000000000004';
  c5 uuid := '10096800-0000-0000-0000-000000000005';
  c6 uuid := '10096800-0000-0000-0000-000000000006';
  la bigint; lb bigint; lc bigint; ld bigint;
  ra jsonb; rb jsonb; res jsonb;
begin
  -- The audit's case. Worker 1 holds the claim on a script section and reserves: the draft's allowance and 60 credits.
  perform public.ai_action_claim(u, 'l3b-sec1', t1);
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-sec1:attempt:a', null, 'script_draft', 'script_version:d1', null, null);
  la := (res->>'ledger_id')::bigint;
  perform tests.check('LOOP3B M3: the first request of a draft takes the allowance and the credits, and nothing has relied on it yet',
    la is not null and (res->>'credits')::int = 60 and (res->>'allowance_taken')::boolean and tests.drafts_used(u) = 1
    and tests.draft_scope(u, 'script_version:d1') is not null and tests.draft_scope(u, 'script_version:d1')->>'relied_at' is null, res::text);
  -- It stalls past the ten minutes of its claim, not past the fifteen of its reservation. Worker 2 takes the claim over.
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes' where user_id = u and idempotency_key = 'l3b-sec1';
  perform public.ai_action_claim(u, 'l3b-sec1', t2);
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-sec1:attempt:b', null, 'script_draft', 'script_version:d1', null, null);
  perform tests.check('LOOP3B M3: the retry finds the draft paid for, takes nothing, and leaves a note on what it relied on',
    res->>'ledger_id' is null and (res->>'credits')::int = 0 and not (res->>'allowance_taken')::boolean and tests.drafts_used(u) = 1
    and tests.draft_scope(u, 'script_version:d1')->>'relied_at' is not null, res::text);
  -- Worker 1 finishes. It no longer holds the claim.
  ra := public.finish_ai_call(u, la, tests.ai_call(c1), 'l3b-sec1-v1', tests.ai_result(c1, 'from worker 1'), 'l3b-sec1', t1);
  perform tests.check('LOOP3B M3: the superseded request''s reservation is not given back: the retry relied on it',
    ra->>'outcome' = 'superseded' and (ra->>'charged')::int = 60 and ra->'result' = 'null'::jsonb
    and (select status = 'settled' and note = 'kept: superseded by a retry' and credits = 60 and allowance_taken and llm_call_id = c1 from public.credits_ledger where id = la), ra::text);
  perform tests.check('LOOP3B M3: the allowance stays used, the draft stays paid for, and the call is logged with its charge',
    tests.drafts_used(u) = 1 and tests.draft_scope(u, 'script_version:d1') is not null
    and (select credits_charged = 60 and credits_ledger_id = la and status = 'ok' from public.llm_calls where id = c1)
    and public.ai_result_get(u, 'l3b-sec1-v1') is null);
  -- Worker 2 delivers the section. It has no reservation.
  rb := public.finish_ai_call(u, null, tests.ai_call(c2, 0), 'l3b-sec1-v1', tests.ai_result(c2, 'from worker 2'), 'l3b-sec1', t2);
  perform tests.check('LOOP3B M3: the retry delivers at no further charge, so the section is paid for once: 60 credits and one draft',
    rb->>'outcome' = 'free' and (rb->>'charged')::int = 0 and public.ai_result_get(u, 'l3b-sec1-v1')->>'llmCallId' = c2::text
    and tests.credits_charged(u) = 60 and tests.drafts_used(u) = 1, rb::text);
  ra := public.finish_ai_call(u, la, tests.ai_call(c1), 'l3b-sec1-v1', tests.ai_result(c1, 'from worker 1'), 'l3b-sec1', t1);
  perform tests.check('LOOP3B M3: repeating the superseded finish writes nothing and reports the same charge',
    ra->>'outcome' = 'repeat' and (ra->>'charged')::int = 60 and tests.credits_charged(u) = 60
    and ((public.resolve_ai_call(u, la, tests.ai_call(c1)))->>'charged')::int = 60, ra::text);
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-sec2:attempt:a', null, 'script_draft', 'script_version:d1', null, null);
  perform tests.check('LOOP3B M3: the later sections of the draft go on being free',
    res->>'ledger_id' is null and tests.drafts_used(u) = 1 and tests.credits_charged(u) = 60, res::text);

  -- The same race when the retry has not reserved yet: nobody relied on the reservation, so it is given back whole
  -- and the retry pays for itself. Still one charge.
  perform public.ai_action_claim(u, 'l3b-early', t1);
  lb := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-early:attempt:a', null, 'script_draft', 'script_version:d2', null, null)->>'ledger_id')::bigint;
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes' where user_id = u and idempotency_key = 'l3b-early';
  perform public.ai_action_claim(u, 'l3b-early', t2);
  ra := public.finish_ai_call(u, lb, tests.ai_call(c3), 'l3b-early-v1', tests.ai_result(c3), 'l3b-early', t1);
  perform tests.check('LOOP3B M3: a superseded reservation that nothing relied on is given back whole, as in 0035',
    ra->>'outcome' = 'superseded' and (ra->>'charged')::int = 0
    and (select status = 'released' and note = 'superseded by a retry' and not allowance_taken from public.credits_ledger where id = lb)
    and tests.draft_scope(u, 'script_version:d2') is null and tests.drafts_used(u) = 1
    and (select credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = c3), ra::text);
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-early:attempt:b', null, 'script_draft', 'script_version:d2', null, null);
  lc := (res->>'ledger_id')::bigint;
  rb := public.finish_ai_call(u, lc, tests.ai_call(c4), 'l3b-early-v1', tests.ai_result(c4), 'l3b-early', t2);
  perform tests.check('LOOP3B M3: and the retry then pays for the draft itself, once',
    lc is not null and (res->>'credits')::int = 60 and rb->>'outcome' = 'charged' and (rb->>'charged')::int = 60
    and tests.credits_charged(u) = 120 and tests.drafts_used(u) = 2, rb::text);

  -- Every other way a reservation is given back follows the same rule. A generation that fails, with its own fair use:
  ld := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-fail:attempt:a', null, 'script_draft', 'script_version:d3', 'factcheck', 10)->>'ledger_id')::bigint;
  perform public.reserve_ai_usage(u, 'script_section', 60, 'l3b-fail2:attempt:a', null, 'script_draft', 'script_version:d3', null, null);
  perform public.release_ai_usage(ld, 'model failed');
  perform tests.check('LOOP3B M3: a failed generation whose draft another request relies on keeps the draft paid for, and gives back only its own fair use',
    (select status = 'settled' and note = 'kept: model failed' and allowance_taken and not fair_use_taken and llm_call_id is null from public.credits_ledger where id = ld)
    and tests.draft_scope(u, 'script_version:d3') is not null and tests.drafts_used(u) = 3 and tests.credits_charged(u) = 180
    and (select fair_use_factcheck_used = 0 from public.allowances where user_id = u and period_start = date_trunc('month', now() at time zone 'utc')::date));
  perform public.release_ai_usage(ld, 'model failed');
  perform tests.check('LOOP3B M3: giving it back again changes nothing',
    (select status = 'settled' and note = 'kept: model failed' from public.credits_ledger where id = ld) and tests.drafts_used(u) = 3 and tests.credits_charged(u) = 180);
end $$;

-- A reservation nothing relied on, and one with no piece of work, are given back whole as in 0033.
do $$
declare
  u uuid := '10096000-0000-0000-0000-000000000012';
  c1 uuid := '10096800-0000-0000-0000-000000000011';
  c2 uuid := '10096800-0000-0000-0000-000000000012';
  c3 uuid := '10096800-0000-0000-0000-000000000013';
  la bigint; lb bigint; lc bigint; ld bigint;
  r jsonb; res jsonb;
  v_period date := date_trunc('month', now() at time zone 'utc')::date;
begin
  la := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-alone:attempt:a', null, 'script_draft', 'script_version:e1', 'factcheck', 10)->>'ledger_id')::bigint;
  perform public.release_ai_usage(la, 'model failed');
  perform tests.check('LOOP3B M3: a failed first request that nothing relied on gives everything back',
    (select status = 'released' and note = 'model failed' and not allowance_taken and not fair_use_taken from public.credits_ledger where id = la)
    and tests.draft_scope(u, 'script_version:e1') is null and tests.drafts_used(u) = 0 and tests.credits_charged(u) = 0
    and (select fair_use_factcheck_used = 0 from public.allowances where user_id = u and period_start = v_period));
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-alone:attempt:b', null, 'script_draft', 'script_version:e1', null, null);
  perform tests.check('LOOP3B M3: so its retry takes the allowance and the credits itself, and its row starts with no note',
    (res->>'credits')::int = 60 and (res->>'allowance_taken')::boolean and tests.drafts_used(u) = 1
    and tests.draft_scope(u, 'script_version:e1')->>'relied_at' is null, res::text);

  -- An allowance that is not tied to a piece of work (an outline), and no allowance at all: nothing can rely on them.
  lb := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-plain:attempt:a', null, 'outline', null, null, null)->>'ledger_id')::bigint;
  lc := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-plain:attempt:b', null, 'outline', null, null, null)->>'ledger_id')::bigint;
  perform public.finish_ai_call(u, lb, tests.ai_call(c1, 5), 'l3b-plain-v1', tests.ai_result(c1), null, null);
  r := public.finish_ai_call(u, lc, tests.ai_call(c2, 5), 'l3b-plain-v1', tests.ai_result(c2), null, null);
  perform tests.check('LOOP3B M3: a second request for the same result is still not charged: its own reservation is given back whole',
    r->>'outcome' = 'duplicate' and (r->>'charged')::int = 0 and (select status = 'released' and not allowance_taken from public.credits_ledger where id = lc)
    and (select outlines_used = 1 from public.allowances where user_id = u and period_start = v_period), r::text);
  ld := (public.reserve_ai_usage(u, 'beat_map', 3, 'l3b-none:attempt:a')->>'ledger_id')::bigint;
  r := public.resolve_ai_call(u, ld, tests.ai_call(c3, 3));
  perform tests.check('LOOP3B M3: a finish step that was never written still gives a plain reservation back and reports no charge',
    not (r->>'written')::boolean and (r->>'charged')::int = 0 and (select status = 'released' and note = 'finish not written' from public.credits_ledger where id = ld)
    and (select credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = c3), r::text);
end $$;

-- The lease that runs out, the finish step that was never written, and a duplicate.
do $$
declare
  u uuid := '10096000-0000-0000-0000-000000000013';
  c1 uuid := '10096800-0000-0000-0000-000000000021';
  c2 uuid := '10096800-0000-0000-0000-000000000022';
  c3 uuid := '10096800-0000-0000-0000-000000000023';
  c4 uuid := '10096800-0000-0000-0000-000000000024';
  la bigint; lb bigint; lc bigint;
  r jsonb; res jsonb;
begin
  -- The first request dies. A retry takes over after ten minutes and relies on it; later its lease runs out.
  la := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-dead:attempt:a', null, 'script_draft', 'script_version:f1', null, null)->>'ledger_id')::bigint;
  perform public.reserve_ai_usage(u, 'script_section', 60, 'l3b-dead:attempt:b', null, 'script_draft', 'script_version:f1', null, null);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = la;
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3b-tick-1');
  perform tests.check('LOOP3B M3: a dead reservation that a retry relied on is kept by lease recovery, not given back',
    (select status = 'settled' and note = 'kept: lease expired' and credits = 60 and allowance_taken from public.credits_ledger where id = la)
    and tests.draft_scope(u, 'script_version:f1') is not null and tests.drafts_used(u) = 1);
  -- If the first request was only slow and finishes after all, the draft is not charged a second time.
  r := public.finish_ai_call(u, la, tests.ai_call(c1), 'l3b-dead-v1', tests.ai_result(c1), null, null);
  perform tests.check('LOOP3B M3: and when that request finishes late after all, the draft is still charged once',
    r->>'outcome' = 'free' and (r->>'charged')::int = 0 and tests.drafts_used(u) = 1
    and (select coalesce(sum(credits), 0) = 60 from public.credits_ledger where user_id = u and status = 'settled' and action_key = 'script_section')
    and (select credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = c1), r::text);

  -- A finish step that was never written, on a reservation another request relies on.
  lb := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-lost:attempt:a', null, 'script_draft', 'script_version:f2', null, null)->>'ledger_id')::bigint;
  perform public.reserve_ai_usage(u, 'script_section', 60, 'l3b-lost2:attempt:a', null, 'script_draft', 'script_version:f2', null, null);
  r := public.resolve_ai_call(u, lb, tests.ai_call(c2));
  perform tests.check('LOOP3B M3: resolving a finish step that was not written keeps such a reservation and reports its charge',
    not (r->>'written')::boolean and (r->>'charged')::int = 60
    and (select status = 'settled' and note = 'kept: finish not written' and llm_call_id = c2 from public.credits_ledger where id = lb)
    and (select credits_charged = 60 and credits_ledger_id = lb from public.llm_calls where id = c2)
    and tests.draft_scope(u, 'script_version:f2') is not null, r::text);
  r := public.resolve_ai_call(u, lb, tests.ai_call(c2));
  perform tests.check('LOOP3B M3: and asking again gives the same answer',
    (r->>'written')::boolean and (r->>'charged')::int = 60, r::text);

  -- The function the deployed app calls knows no claim. The retry, with no reservation, saves its result first; the
  -- first request then finds a result under its key.
  lc := (public.reserve_ai_usage(u, 'script_section', 60, 'l3b-dup:attempt:a', null, 'script_draft', 'script_version:f3', null, null)->>'ledger_id')::bigint;
  res := public.reserve_ai_usage(u, 'script_section', 60, 'l3b-dup:attempt:b', null, 'script_draft', 'script_version:f3', null, null);
  perform public.finish_ai_call(u, null, tests.ai_call(c3, 0), 'l3b-dup-v1', tests.ai_result(c3, 'from the retry'), null, null);
  r := public.finish_ai_call(u, lc, tests.ai_call(c4), 'l3b-dup-v1', tests.ai_result(c4, 'from the first'), null, null);
  perform tests.check('LOOP3B M3: a duplicate whose reservation the other request relied on keeps the charge, and hands out the saved result',
    res->>'ledger_id' is null and r->>'outcome' = 'duplicate' and (r->>'charged')::int = 60 and r->'result'->>'llmCallId' = c3::text
    and (select status = 'settled' and note = 'kept: result already delivered' and llm_call_id = c4 from public.credits_ledger where id = lc)
    and tests.draft_scope(u, 'script_version:f3') is not null and tests.drafts_used(u) = 3
    and public.ai_result_get(u, 'l3b-dup-v1')->'output'->>'text' = 'from the retry', r::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Low 2: a blocked result is not a result that can be picked up
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10096000-0000-0000-0000-000000000014';
  c_blocked uuid := '10096800-0000-0000-0000-000000000031';
  c_saved uuid := '10096800-0000-0000-0000-000000000032';
  c_old uuid := '10096800-0000-0000-0000-000000000033';
  c_retry uuid := '10096800-0000-0000-0000-000000000034';
  c_old2 uuid := '10096800-0000-0000-0000-000000000035';
  c_retry2 uuid := '10096800-0000-0000-0000-000000000036';
  l_blocked bigint; l_saved bigint; l_old bigint; l_retry bigint; l_old2 bigint; l_retry2 bigint;
  r jsonb;
begin
  -- Two reservations left open by the app before 0034, each with a delivered call. The result saved for the first
  -- is one the linter blocked (saved before 0033); the result of the second can be picked up.
  l_blocked := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-blocked:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_blocked, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_blocked);
  insert into public.ai_results (user_id, idempotency_key, result) values (u, 'l3b-blocked-v1', tests.ai_result(c_blocked, 'blocked', true));
  l_saved := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-saved:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_saved, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_saved);
  insert into public.ai_results (user_id, idempotency_key, result) values (u, 'l3b-saved-v1', tests.ai_result(c_saved, 'saved', false));
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id in (l_blocked, l_saved);
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3b-tick-2');
  perform tests.check('LOOP3B L2: lease recovery does not charge a reservation whose only saved result is a blocked one',
    (select status = 'released' and note = 'lease expired' from public.credits_ledger where id = l_blocked));
  perform tests.check('LOOP3B L2: and still charges one whose saved result can be picked up',
    (select status = 'settled' and note = 'lease expired' and llm_call_id = c_saved from public.credits_ledger where id = l_saved));

  -- A lease charge from before 0035 whose saved result is a blocked one: the retry has nothing to pick up, so the
  -- old charge covers it.
  l_old := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-cover:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_old, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_old);
  update public.credits_ledger set status = 'settled', settled_at = now(), note = 'lease expired', llm_call_id = c_old where id = l_old;
  insert into public.ai_results (user_id, idempotency_key, result) values (u, 'l3b-cover-v1', tests.ai_result(c_old, 'blocked', true));
  l_retry := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-cover:attempt:b')->>'ledger_id')::bigint;
  r := public.finish_ai_call(u, l_retry, tests.ai_call(c_retry, 5), 'l3b-cover-v1', tests.ai_result(c_retry, 'the retry'), null, null);
  perform tests.check('LOOP3B L2: an earlier lease charge whose saved result is blocked covers the retry, which is not charged again',
    r->>'outcome' = 'covered' and (r->>'charged')::int = 0
    and (select status = 'released' from public.credits_ledger where id = l_retry)
    and (select note = 'lease expired, covers a retry' from public.credits_ledger where id = l_old)
    and public.ai_result_get(u, 'l3b-cover-v1')->'output'->>'text' = 'the retry', r::text);

  -- With a result that can be picked up, the earlier charge covers nothing, as before.
  l_old2 := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-cover2:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_old2, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_old2);
  update public.credits_ledger set status = 'settled', settled_at = now(), note = 'lease expired', llm_call_id = c_old2 where id = l_old2;
  insert into public.ai_results (user_id, idempotency_key, result) values (u, 'l3b-cover2-v1', tests.ai_result(c_old2, 'kept', false));
  l_retry2 := (public.reserve_ai_usage(u, 'outline', 5, 'l3b-cover2:attempt:b')->>'ledger_id')::bigint;
  r := public.finish_ai_call(u, l_retry2, tests.ai_call(c_retry2, 5), 'l3b-cover2-v2', tests.ai_result(c_retry2, 'another version'), null, null);
  perform tests.check('LOOP3B L2: a charge whose result is saved and not blocked still covers nothing',
    r->>'outcome' = 'charged' and (r->>'charged')::int = 5 and (select note = 'lease expired' from public.credits_ledger where id = l_old2), r::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Contracts and grants
-- ---------------------------------------------------------------------------------------------------
do $$
declare v_contract record; v_found text; v_fn text;
begin
  for v_contract in select * from (values
    -- What the deployed app calls keeps its parameters and its answer.
    ('record_duplicate_refund', 'p_session text, p_refund text, p_status text', 'jsonb'),
    ('note_duplicate_refund', 'p_session text, p_refund text, p_status text, p_refund_created timestamp with time zone, p_claim text', 'jsonb'),
    ('confirm_duplicate_refund_told', 'p_session text', 'boolean'),
    ('release_subscription_duplicate', 'p_user uuid, p_subscription text', 'boolean'),
    ('reserve_ai_usage', 'p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid, p_allowance_key text, p_allowance_scope text, p_fair_use_key text, p_fair_use_cap integer', 'jsonb'),
    ('release_ai_usage', 'p_ledger_id bigint, p_note text', 'void'),
    ('release_credits', 'p_ledger_id bigint, p_note text', 'credits_ledger'),
    ('recover_credit_leases', 'p_user uuid', 'integer'),
    ('finish_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb', 'uuid'),
    ('finish_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb, p_claim_key text, p_claim_token uuid', 'jsonb'),
    ('resolve_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb', 'jsonb'),
    -- What the app calls from now on.
    ('note_duplicate_refund', 'p_session text, p_news jsonb, p_claim text', 'jsonb'),
    ('release_subscription_duplicate', 'p_user uuid, p_subscription text, p_current jsonb, p_kept jsonb', 'jsonb')
  ) as v(fn, args, result) loop
    select string_agg(pg_get_function_result(p.oid), ' | ') into v_found from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = v_contract.fn and pg_get_function_identity_arguments(p.oid) = v_contract.args;
    perform tests.check(format('LOOP3B contract: %s(%s) returns %s', v_contract.fn, v_contract.args, v_contract.result),
      v_found = v_contract.result, coalesce(v_found, 'no function with these parameters'));
  end loop;

  -- Every function this migration makes or replaces that the server calls: the server, and nobody else.
  foreach v_fn in array array[
    'public.duplicate_refund_step(text, jsonb, text, boolean)',
    'public.duplicate_refund_step(text, text, text, timestamptz, text, boolean)',
    'public.note_duplicate_refund(text, jsonb, text)',
    'public.note_duplicate_refund(text, text, text, timestamptz, text)',
    'public.record_duplicate_refund(text, text, text)',
    'public.confirm_duplicate_refund_told(text)',
    'public.release_subscription_duplicate(uuid, text, jsonb, jsonb)',
    'public.release_subscription_duplicate(uuid, text)',
    'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)',
    'public.release_credits(bigint, text)',
    'public.release_ai_usage(bigint, text)',
    'public.finish_ai_call(uuid, bigint, jsonb, text, jsonb, text, uuid)',
    'public.finish_ai_call(uuid, bigint, jsonb, text, jsonb)',
    'public.resolve_ai_call(uuid, bigint, jsonb)'
  ] loop
    perform tests.check('LOOP3B grants: ' || v_fn || ' is for the server only',
      has_function_privilege('service_role', v_fn, 'execute') and not has_function_privilege('authenticated', v_fn, 'execute')
      and not has_function_privilege('anon', v_fn, 'execute') and not has_function_privilege('public', v_fn, 'execute'));
  end loop;
  -- Lease recovery is called only from inside the reservation step: no role is granted it, as 0035 left it.
  perform tests.check('LOOP3B grants: public.recover_credit_leases(uuid) is granted to no one',
    not has_function_privilege('service_role', 'public.recover_credit_leases(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public.recover_credit_leases(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.recover_credit_leases(uuid)', 'execute')
    and not has_function_privilege('public', 'public.recover_credit_leases(uuid)', 'execute'));
end $$;
select tests.check('LOOP3B contract: every function of this migration is security definer and pins its search path',
  -- Twelve: the eleven functions the migration makes or replaces, and the five-parameter note_duplicate_refund of
  -- 0035 that shares a name with one of them.
  (select count(*) = 12 and bool_and(p.prosecdef and coalesce(p.proconfig::text, '') like '%search_path=public%') from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and (p.proname in ('duplicate_refund_step', 'note_duplicate_refund', 'confirm_duplicate_refund_told', 'release_subscription_duplicate',
        'reserve_ai_usage', 'release_credits', 'recover_credit_leases', 'resolve_ai_call')
        or (p.proname = 'finish_ai_call' and p.pronargs = 7))),
  (select string_agg(p.oid::regprocedure::text, ', ') from pg_proc p where p.pronamespace = 'public'::regnamespace
    and (p.proname in ('duplicate_refund_step', 'note_duplicate_refund', 'confirm_duplicate_refund_told', 'release_subscription_duplicate',
      'reserve_ai_usage', 'release_credits', 'recover_credit_leases', 'resolve_ai_call') or (p.proname = 'finish_ai_call' and p.pronargs = 7))));
select tests.check('LOOP3B contract: the two new columns are there, and members cannot write them',
  (select column_default = '''{}''::jsonb' and is_nullable = 'NO' from information_schema.columns
    where table_schema = 'public' and table_name = 'founding_seat_reservations' and column_name = 'refund_by_payment')
  and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'allowance_scopes' and column_name = 'relied_at' and is_nullable = 'YES')
  and not has_table_privilege('authenticated', 'public.allowance_scopes', 'update') and not has_table_privilege('anon', 'public.allowance_scopes', 'update')
  and not has_table_privilege('authenticated', 'public.founding_seat_reservations', 'update') and not has_table_privilege('anon', 'public.founding_seat_reservations', 'update'));

-- A signed-in member, or a visitor, who reaches a function directly is refused: by the grant when they come as
-- their own database role, and by the function itself when only their token says who they are.
do $$
declare
  v_role text; v_sql text; v_got text; v_all text := '';
  v_calls constant text[] := array[
    $q$select public.note_duplicate_refund('cs_l3b_two', '[{"refund":"re_x","status":"succeeded"}]'::jsonb, 'evt')$q$,
    $q$select public.note_duplicate_refund('cs_l3b_two', 're_x', 'succeeded', now(), 'evt')$q$,
    $q$select public.record_duplicate_refund('cs_l3b_two', 're_x', 'succeeded')$q$,
    $q$select public.duplicate_refund_step('cs_l3b_two', '[{"refund":"re_x","status":"succeeded"}]'::jsonb, 'evt', true)$q$,
    $q$select public.duplicate_refund_step('cs_l3b_two', 're_x', 'succeeded', now(), 'evt', true)$q$,
    $q$select public.confirm_duplicate_refund_told('cs_l3b_same')$q$,
    $q$select public.release_subscription_duplicate('10096000-0000-0000-0000-000000000003', 'sub_l3b_vb', null, null)$q$,
    $q$select public.release_subscription_duplicate('10096000-0000-0000-0000-000000000003', 'sub_l3b_vb')$q$,
    $q$select public.reserve_ai_usage('10096000-0000-0000-0000-000000000015', 'outline', 5, 'l3b-direct:attempt:a')$q$,
    $q$select public.finish_ai_call('10096000-0000-0000-0000-000000000015', null, '{"id":"10096800-0000-0000-0000-0000000000f1","action_key":"outline"}'::jsonb, null, null, null, null)$q$,
    $q$select public.finish_ai_call('10096000-0000-0000-0000-000000000015', null, '{"id":"10096800-0000-0000-0000-0000000000f2","action_key":"outline"}'::jsonb, null, null)$q$,
    $q$select public.resolve_ai_call('10096000-0000-0000-0000-000000000015', null, '{"id":"10096800-0000-0000-0000-0000000000f3","action_key":"outline"}'::jsonb)$q$,
    $q$select public.release_credits(1, 'direct')$q$,
    $q$select public.release_ai_usage(1, 'direct')$q$,
    $q$select public.recover_credit_leases('10096000-0000-0000-0000-000000000015')$q$];
begin
  foreach v_role in array array['anon', 'authenticated'] loop
    foreach v_sql in array v_calls loop
      perform set_config('role', v_role, true);
      begin
        execute v_sql;
        v_got := 'ran';
      exception when others then
        v_got := sqlstate;
      end;
      perform set_config('role', 'none', true);
      v_all := v_all || v_role || ':' || v_got || ' ';
    end loop;
  end loop;
  perform tests.check('LOOP3B grants: anon and authenticated cannot execute any server-only function of this migration',
    (select count(*) = 30 and bool_and(part like '%:42501') from unnest(string_to_array(btrim(v_all), ' ')) part), v_all);

  -- The server's role with a member's token: the grant lets the call in, the function refuses it.
  perform set_config('request.jwt.claims', json_build_object('sub', '10096000-0000-0000-0000-000000000015', 'role', 'authenticated')::text, true);
  v_all := '';
  foreach v_sql in array v_calls[1:12] loop
    begin
      execute v_sql;
      v_got := 'ran';
    exception when others then
      v_got := sqlstate || ' ' || sqlerrm;
    end;
    v_all := v_all || v_got || ' | ';
  end loop;
  perform set_config('request.jwt.claims', '', true);
  perform tests.check('LOOP3B grants: each function that takes a member refuses a caller that is not the server',
    (select count(*) = 12 and bool_and(part like '42501 permission denied%') from unnest(string_to_array(rtrim(v_all, ' |'), ' | ')) part), v_all);
  perform tests.check('LOOP3B grants: and none of those calls changed anything',
    not exists (select 1 from public.credits_ledger where user_id = '10096000-0000-0000-0000-000000000015')
    and not exists (select 1 from public.llm_calls where user_id = '10096000-0000-0000-0000-000000000015')
    and tests.reservation('sub:sub_l3b_vb') is not null and tests.reservation('cs_l3b_same')->>'refund_told_at' is null);
end $$;

-- ---------------------------------------------------------------------------------------------------
select name, coalesce(left(detail, 300), '') as detail from tests.results where name like 'LOOP3B %' and not passed order by name;
select count(*) filter (where passed) as loop3b_passed, count(*) filter (where not passed) as loop3b_failed
from tests.results where name like 'LOOP3B %';
do $$
begin
  if exists (select 1 from tests.results where name like 'LOOP3B %' and not passed) then
    raise exception 'Loop 3b checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where name like 'LOOP3B %' and not passed);
  end if;
  if (select count(*) from tests.results where name like 'LOOP3B %') < 107 then
    raise exception 'Loop 3b checks did not all run: % of at least 107', (select count(*) from tests.results where name like 'LOOP3B %');
  end if;
end $$;
rollback;
