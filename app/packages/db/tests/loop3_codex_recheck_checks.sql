-- Loop 3: migration 0035. Batch 1 (billing and Stripe refunds; Codex recheck High 1, 4, 5, Medium 2, 7) and
-- Batch 2 (AI metering, Write, reminders, clip plans; High 6, 7, 8, Medium 3, 5, 6, 8, 9).
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
--
-- The migration is applied a second time below, over a row shaped the way a live database can hold it (an overlap
-- written down as refunded although its refund has failed). That checks its one-time repair and that it can be run
-- again.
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

-- One row of public.founding_seat_reservations as jsonb, for short assertions.
create or replace function tests.reservation(p_session text) returns jsonb
language sql as $$
  select to_jsonb(r) from public.founding_seat_reservations r where r.checkout_session_id = p_session
$$;

-- ---------------------------------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('10093000-0000-0000-0000-000000000001', 'loop3-refund@test.local'),
  ('10093000-0000-0000-0000-000000000002', 'loop3-overlap@test.local'),
  ('10093000-0000-0000-0000-000000000003', 'loop3-release@test.local'),
  ('10093000-0000-0000-0000-000000000004', 'loop3-books@test.local'),
  ('10093000-0000-0000-0000-000000000005', 'loop3-repair@test.local');

-- A duplicate checkout of member 1 (the kind record/note_duplicate_refund works on), and paid ones to stay untouched.
insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason) values
  ('cs_l3_order', '10093000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3_order', null),
  ('cs_l3_ages', '10093000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3_ages', null),
  ('cs_l3_legacy', '10093000-0000-0000-0000-000000000001', 'regular', now(), 'duplicate', 'sub_l3_legacy', null),
  ('cs_l3_tell', '10093000-0000-0000-0000-000000000001', 'founding', now(), 'duplicate', 'sub_l3_tell', 'founding_over_capacity'),
  ('cs_l3_tell_old', '10093000-0000-0000-0000-000000000001', 'founding', now(), 'duplicate', 'sub_l3_tell_old', 'founding_over_capacity'),
  ('cs_l3_paid', '10093000-0000-0000-0000-000000000001', 'regular', now(), 'paid', 'sub_l3_paid', null);

-- An overlap that a live database could hold after the 0034 race: written down as refunded, refund failed.
insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
  ('sub_l3_fix_a', '10093000-0000-0000-0000-000000000005', 'cus_l3_5', 'active', 'regular', 'monthly', 'price_l3', 9700, now() - interval '2 hours'),
  ('sub_l3_fix_b', '10093000-0000-0000-0000-000000000005', 'cus_l3_5', 'canceled', 'regular', 'monthly', 'price_l3', 9700, now() - interval '1 hour'),
  ('sub_l3_fix_c', '10093000-0000-0000-0000-000000000005', 'cus_l3_5', 'canceled', 'regular', 'monthly', 'price_l3', 9700, now() - interval '1 hour');
insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason, refund_id, refund_status) values
  ('sub:sub_l3_fix_b', '10093000-0000-0000-0000-000000000005', 'regular', now(), 'duplicate', 'sub_l3_fix_b', 'overlapping_plan_refunded', 're_l3_fix_b', 'failed'),
  ('sub:sub_l3_fix_c', '10093000-0000-0000-0000-000000000005', 'regular', now(), 'duplicate', 'sub_l3_fix_c', 'overlapping_plan_refunded', 're_l3_fix_c', 'succeeded');

-- ---------------------------------------------------------------------------------------------------
-- Batch 2 fixtures
-- ---------------------------------------------------------------------------------------------------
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

-- One delivered call as the app sends it to finish_ai_call, and the result it saves (it names the call).
create or replace function tests.ai_call(p_id uuid, p_credits integer default 5) returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'action_key', 'outline', 'model', 'm', 'prompt_version', 'outline.v1',
    'input_tokens', 100, 'output_tokens', 50, 'cache_read_tokens', 0, 'cost_usd', 0.01, 'latency_ms', 900, 'credits_charged', p_credits)
$$;
create or replace function tests.ai_result(p_id uuid, p_text text default 'done') returns jsonb
language sql as $$
  select jsonb_build_object('llmCallId', p_id, 'output', jsonb_build_object('text', p_text), 'blocking', false, 'creditsCharged', 5)
$$;
-- What the member has been charged for the attempts of one action (ledger keys share everything before ':attempt:').
create or replace function tests.ai_charged(p_user uuid, p_action text) returns bigint
language sql as $$
  select coalesce(sum(credits), 0) from public.credits_ledger
  where user_id = p_user and status = 'settled' and starts_with(idempotency_key, p_action || ':attempt:')
$$;

insert into auth.users (id, email) values
  ('10093000-0000-0000-0000-000000000011', 'loop3-ai@test.local'),
  ('10093000-0000-0000-0000-000000000012', 'loop3-writer@test.local'),
  ('10093000-0000-0000-0000-000000000013', 'loop3-remind@test.local'),
  ('10093000-0000-0000-0000-000000000014', 'loop3-other@test.local');
update public.memberships set plan = 'regular', billing_period = 'monthly', trial_ends_at = now() - interval '1 day', plan_ends_at = now() + interval '30 days'
where user_id::text like '10093000-0000-0000-0000-00000000001_';

-- The writer: talk a1 for the plain finalization, a2 for the version that goes away, a3 and a4 for clip plans.
insert into public.talks (id, user_id, title, slot_minutes, target_wpm) values
  ('10093100-0000-0000-0000-0000000000a1', '10093000-0000-0000-0000-000000000012', 'Loop 3: finalize', 10, 150),
  ('10093100-0000-0000-0000-0000000000a2', '10093000-0000-0000-0000-000000000012', 'Loop 3: version goes away', 10, 150),
  ('10093100-0000-0000-0000-0000000000a3', '10093000-0000-0000-0000-000000000012', 'Loop 3: clip plans', 10, 150),
  ('10093100-0000-0000-0000-0000000000a4', '10093000-0000-0000-0000-000000000012', 'Loop 3: one clip plan', 10, 150),
  ('10093100-0000-0000-0000-0000000000b1', '10093000-0000-0000-0000-000000000014', 'Loop 3: other member', 10, 150);
insert into public.outlines (id, user_id, talk_id) values
  ('10093200-0000-0000-0000-0000000000a1', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a1'),
  ('10093200-0000-0000-0000-0000000000a2', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a2'),
  ('10093200-0000-0000-0000-0000000000b1', '10093000-0000-0000-0000-000000000014', '10093100-0000-0000-0000-0000000000b1');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('10093300-0000-0000-0000-0000000000a1', '10093000-0000-0000-0000-000000000012', '10093200-0000-0000-0000-0000000000a1', 1, '{"sections":[]}', 'final'),
  ('10093300-0000-0000-0000-0000000000a2', '10093000-0000-0000-0000-000000000012', '10093200-0000-0000-0000-0000000000a1', 2, '{"sections":[]}', 'draft'),
  ('10093300-0000-0000-0000-0000000000c1', '10093000-0000-0000-0000-000000000012', '10093200-0000-0000-0000-0000000000a2', 1, '{"sections":[]}', 'final'),
  ('10093300-0000-0000-0000-0000000000c2', '10093000-0000-0000-0000-000000000012', '10093200-0000-0000-0000-0000000000a2', 2, '{"sections":[]}', 'draft'),
  ('10093300-0000-0000-0000-0000000000b1', '10093000-0000-0000-0000-000000000014', '10093200-0000-0000-0000-0000000000b1', 1, '{"sections":[]}', 'draft');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values
  ('10093400-0000-0000-0000-0000000000a1', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a1', '10093300-0000-0000-0000-0000000000a1');
insert into public.script_versions (id, user_id, script_id, version, doc) values
  ('10093500-0000-0000-0000-0000000000a1', '10093000-0000-0000-0000-000000000012', '10093400-0000-0000-0000-0000000000a1', 1, '{"sections":[{"id":"s1","text":"Hello there."}]}');

-- Medium 9: a database in which the unique index of 0034 was never made (its creation lost the race with a save).
-- Talk a3 has three plans, talk a4 has one.
drop index public.clip_plans_one_per_talk;
insert into public.clip_plans (id, user_id, talk_id, clips, created_at) values
  ('10093600-0000-0000-0000-000000000001', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a3', '[{"title":"first"}]', now() - interval '3 days'),
  ('10093600-0000-0000-0000-000000000002', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a3', '[{"title":"newest"}]', now() - interval '1 hour'),
  ('10093600-0000-0000-0000-000000000003', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a3', '[{"title":"second"}]', now() - interval '2 days'),
  ('10093600-0000-0000-0000-000000000004', '10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a4', '[{"title":"only"}]', now() - interval '1 day');

-- ---------------------------------------------------------------------------------------------------
-- The migration, a second time
-- ---------------------------------------------------------------------------------------------------
\ir ../supabase/migrations/0035_loop3_codex_recheck_fixes.sql

select tests.check('LOOP3-B1 High 5: an overlap written down as refunded whose refund failed is put back to owed, once',
  (select refund_reason = 'overlapping_plan' and refund_status = 'failed' from public.founding_seat_reservations where checkout_session_id = 'sub:sub_l3_fix_b')
  and (select refund_reason = 'overlapping_plan_refunded' from public.founding_seat_reservations where checkout_session_id = 'sub:sub_l3_fix_c'));

-- ---------------------------------------------------------------------------------------------------
-- High 4: the state of a refund only moves forward
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  r jsonb;
  t1 timestamptz := '2026-12-20 10:00:00+00';
  t2 timestamptz := '2026-12-21 10:00:00+00';
  t3 timestamptz := '2026-12-22 10:00:00+00';
begin
  -- The audit's case, one refund: pending, succeeded, failed, and then the old "succeeded" is delivered late.
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'pending', t1, 'evt_1');
  perform tests.check('LOOP3-B1 High 4: the first news of a refund is recorded, with the refund''s id and age',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3_1' and (r->>'applied')::boolean and not (r->>'announce')::boolean
    and (tests.reservation('cs_l3_order')->>'refund_created_at')::timestamptz = t1 and tests.reservation('cs_l3_order')->'refund_past_ids' = '[]'::jsonb, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'succeeded', t1, 'evt_2');
  perform tests.check('LOOP3-B1 High 4: a refund that succeeds is recorded and the event is told to announce',
    r->>'refund_status' = 'succeeded' and (r->>'announce')::boolean and (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'failed', t1, 'evt_3');
  perform tests.check('LOOP3-B1 High 4: a failure after success is recorded and reopens the refund',
    r->>'refund_status' = 'failed' and (r->>'reopened')::boolean and not (r->>'announce')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'succeeded', t1, 'evt_2');
  perform tests.check('LOOP3-B1 High 4: an older "succeeded" of the same refund does not replace the newer "failed", and announces nothing',
    r->>'refund_status' = 'failed' and not (r->>'announce')::boolean and not (r->>'applied')::boolean and not (r->>'reopened')::boolean
    and tests.reservation('cs_l3_order')->>'refund_status' = 'failed' and tests.reservation('cs_l3_order')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'pending', t1, 'evt_1');
  perform tests.check('LOOP3-B1 High 4: a late "pending" does not undo "failed" either',
    r->>'refund_status' = 'failed' and not (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'failed', t1, 'evt_3');
  perform tests.check('LOOP3-B1 High 4: the same failure again is not a second reopening',
    r->>'refund_status' = 'failed' and not (r->>'reopened')::boolean, r::text);

  -- A second attempt, made after the first failed: it is newer, so it replaces the one on record.
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_2', 'pending', t2, 'evt_4');
  perform tests.check('LOOP3-B1 High 4: a newer attempt replaces the failed one, which is remembered as past',
    r->>'refund_status' = 'pending' and r->>'refund_id' = 're_l3_2'
    and tests.reservation('cs_l3_order')->'refund_past_ids' = '["re_l3_1"]'::jsonb
    and (tests.reservation('cs_l3_order')->>'refund_created_at')::timestamptz = t2, r::text);
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_2', 'failed', t2, 'evt_5');
  -- The audit's case, two refunds: the first attempt's old "succeeded" arrives after the second attempt failed.
  r := public.note_duplicate_refund('cs_l3_order', 're_l3_1', 'succeeded', t1, 'evt_2');
  perform tests.check('LOOP3-B1 High 4: an older attempt''s "succeeded" does not replace a newer attempt''s "failed"',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3_2' and not (r->>'announce')::boolean and not (r->>'applied')::boolean
    and tests.reservation('cs_l3_order')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund(null, 're_l3_1', 'succeeded', t1, 'evt_2');
  perform tests.check('LOOP3-B1 High 4: a past attempt is no longer the refund on record, so it is not found by its id',
    r is null, r::text);

  -- Which of two refunds is newer is read from when Stripe created them, whatever order the news arrives in.
  r := public.note_duplicate_refund('cs_l3_ages', 're_l3_new', 'pending', t3, 'evt_a');
  r := public.note_duplicate_refund('cs_l3_ages', 're_l3_old', 'succeeded', t1, 'evt_b');
  perform tests.check('LOOP3-B1 High 4: news of a refund created before the one on record is stale, even when it was never seen before',
    r->>'refund_id' = 're_l3_new' and r->>'refund_status' = 'pending' and not (r->>'announce')::boolean and not (r->>'applied')::boolean
    and tests.reservation('cs_l3_ages')->'refund_past_ids' = '["re_l3_old"]'::jsonb, r::text);
  r := public.note_duplicate_refund('cs_l3_ages', 're_l3_old', 'failed', t1, 'evt_c');
  perform tests.check('LOOP3-B1 High 4: an older attempt failing does not reopen the newer one',
    r->>'refund_status' = 'pending' and not (r->>'reopened')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3_ages', 're_l3_new', 'succeeded', t3, 'evt_d');
  perform tests.check('LOOP3-B1 High 4: the refund on record moving forward is accepted as before',
    r->>'refund_status' = 'succeeded' and (r->>'announce')::boolean and (r->>'applied')::boolean, r::text);
  r := public.note_duplicate_refund('cs_l3_ages', 're_l3_new', 'failed', t3, 'evt_e');
  perform tests.check('LOOP3-B1 High 4: a failure of the refund on record is never stale',
    r->>'refund_status' = 'failed' and (r->>'reopened')::boolean, r::text);

  -- The function the deployed app calls knows no ages. It follows the same order rules with what it has.
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'pending');
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'succeeded');
  perform tests.check('LOOP3-B1 High 4: the three-parameter function still announces once and stores it in the same step',
    (r->>'announce')::boolean and tests.reservation('cs_l3_legacy')->>'refund_told_at' is not null
    and not ((public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'succeeded'))->>'announce')::boolean, r::text);
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'failed');
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'succeeded');
  perform tests.check('LOOP3-B1 High 4: through the three-parameter function too, an old "succeeded" does not replace "failed"',
    r->>'refund_status' = 'failed' and not (r->>'announce')::boolean, r::text);
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_b', 'pending');
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_b', 'failed');
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_a', 'succeeded');
  perform tests.check('LOOP3-B1 High 4: and the replaced attempt''s old "succeeded" does not replace the newer attempt''s "failed"',
    r->>'refund_status' = 'failed' and r->>'refund_id' = 're_l3_b' and not (r->>'announce')::boolean, r::text);
  r := public.record_duplicate_refund('cs_l3_legacy', 're_l3_c', 'succeeded');
  perform tests.check('LOOP3-B1 High 4: a new attempt that succeeds is still accepted after a failure, and the member is not told twice',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3_c' and not (r->>'announce')::boolean, r::text);

  perform tests.check('LOOP3-B1 High 4: a refund of nothing that was retired, or of a paid checkout, is not ours',
    public.note_duplicate_refund('cs_l3_missing', 're_x', 'succeeded', t1, 'evt_x') is null
    and public.note_duplicate_refund(null, 're_l3_unknown', 'failed', t1, 'evt_x') is null
    and public.note_duplicate_refund('cs_l3_paid', 're_x', 'succeeded', t1, 'evt_x') is null
    and tests.reservation('cs_l3_paid')->>'refund_status' is null);
  perform tests.check('LOOP3-B1 High 4: an unknown state is refused',
    tests.outcome($q$select public.note_duplicate_refund('cs_l3_order', 're_l3_2', 'refunded', now(), 'evt_x')$q$) like '22023 INVALID_REFUND_STATUS%'
    and tests.outcome($q$select public.record_duplicate_refund('cs_l3_order', 're_l3_2', null)$q$) like '22023 INVALID_REFUND_STATUS%');
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 2: "told" is stored after the telling
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  r jsonb;
  t1 timestamptz := '2026-12-20 10:00:00+00';
  t2 timestamptz := '2026-12-21 10:00:00+00';
  done boolean;
begin
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'pending', t1, 'evt_checkout');
  perform tests.check('LOOP3-B1 Medium 2: a pending refund announces nothing and claims nothing',
    r->>'refund_status' = 'pending' and not (r->>'announce')::boolean and tests.reservation('cs_l3_tell')->>'refund_tell_claim' is null, r::text);
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_refund');
  perform tests.check('LOOP3-B1 Medium 2: recording the success does not store that the member was told',
    (r->>'announce')::boolean and tests.reservation('cs_l3_tell')->>'refund_told_at' is null
    and tests.reservation('cs_l3_tell')->>'refund_tell_claim' = 'evt_refund', r::text);
  -- The audit write or the notice throws: nothing is confirmed, and Stripe delivers the same event again.
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_refund');
  perform tests.check('LOOP3-B1 Medium 2: the same event delivered again is told to announce again',
    (r->>'announce')::boolean and tests.reservation('cs_l3_tell')->>'refund_told_at' is null, r::text);
  -- Another event about the same refund arrives while the first is still telling.
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_sibling');
  perform tests.check('LOOP3-B1 Medium 2: another event is not told to announce while the first holds the telling',
    not (r->>'announce')::boolean and r->>'refund_status' = 'succeeded'
    and tests.reservation('cs_l3_tell')->>'refund_tell_claim' = 'evt_refund', r::text);
  -- The first event never comes back (Stripe gave up on it): after 30 minutes another event takes over.
  update public.founding_seat_reservations set refund_tell_claimed_at = now() - interval '31 minutes' where checkout_session_id = 'cs_l3_tell';
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_sibling');
  perform tests.check('LOOP3-B1 Medium 2: a telling that was abandoned is taken over after 30 minutes',
    (r->>'announce')::boolean and tests.reservation('cs_l3_tell')->>'refund_tell_claim' = 'evt_sibling', r::text);

  done := public.confirm_duplicate_refund_told('cs_l3_tell');
  perform tests.check('LOOP3-B1 Medium 2: confirming stores that the member was told and gives the claim back',
    done and tests.reservation('cs_l3_tell')->>'refund_told_at' is not null
    and tests.reservation('cs_l3_tell')->>'refund_tell_claim' is null and tests.reservation('cs_l3_tell')->>'refund_tell_claimed_at' is null);
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_refund');
  perform tests.check('LOOP3-B1 Medium 2: once confirmed, no event is told to announce, and confirming again changes nothing',
    not (r->>'announce')::boolean and not ((public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'succeeded', t1, 'evt_later'))->>'announce')::boolean
    and not public.confirm_duplicate_refund_told('cs_l3_tell'), r::text);
  -- The refund fails after the member was told, and a new attempt succeeds: they are not told a second time.
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t', 'failed', t1, 'evt_fail');
  r := public.note_duplicate_refund('cs_l3_tell', 're_l3_t2', 'succeeded', t2, 'evt_retry');
  perform tests.check('LOOP3-B1 Medium 2: a member who was told is not told again when a later attempt succeeds',
    r->>'refund_status' = 'succeeded' and r->>'refund_id' = 're_l3_t2' and not (r->>'announce')::boolean, r::text);

  -- A failure while one event holds the telling gives the claim back, so the next success starts clean.
  r := public.note_duplicate_refund('cs_l3_tell_old', 're_l3_o', 'succeeded', t1, 'evt_one');
  r := public.note_duplicate_refund('cs_l3_tell_old', 're_l3_o', 'failed', t1, 'evt_two');
  perform tests.check('LOOP3-B1 Medium 2: a failure before the telling was confirmed drops the claim',
    (r->>'reopened')::boolean and tests.reservation('cs_l3_tell_old')->>'refund_tell_claim' is null
    and tests.reservation('cs_l3_tell_old')->>'refund_told_at' is null, r::text);
  r := public.note_duplicate_refund('cs_l3_tell_old', 're_l3_o2', 'succeeded', t2, 'evt_three');
  perform tests.check('LOOP3-B1 Medium 2: and the attempt that does succeed is announced, by the event that recorded it',
    (r->>'announce')::boolean and tests.reservation('cs_l3_tell_old')->>'refund_tell_claim' = 'evt_three', r::text);
  perform tests.check('LOOP3-B1 Medium 2: there is nothing to confirm for a session that is not a retired payment',
    not public.confirm_duplicate_refund_told('cs_l3_paid') and not public.confirm_duplicate_refund_told('cs_l3_missing')
    and tests.reservation('cs_l3_paid')->>'refund_told_at' is null);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- High 5 and High 1: marking an overlap, and taking the mark back
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000002';
  v uuid := '10093000-0000-0000-0000-000000000003';
  marked boolean;
  r jsonb;
begin
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
    ('sub_l3_a', u, 'cus_l3_2', 'active', 'regular', 'monthly', 'price_l3', 9700, now() - interval '2 hours'),
    ('sub_l3_b', u, 'cus_l3_2', 'active', 'regular', 'monthly', 'price_l3', 9700, now() - interval '1 hour');
  marked := public.mark_subscription_duplicate(u, 'sub_l3_b', 'overlapping_plan');
  perform tests.check('LOOP3-B1 High 5: the extra subscription is retired with its refund owed, as before',
    marked and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan' and tests.reservation('sub:sub_l3_b')->>'resolution' = 'duplicate');
  perform tests.check('LOOP3-B1 High 5: and the one that is left cannot be retired too',
    not public.mark_subscription_duplicate(u, 'sub_l3_a', 'overlapping_plan') and tests.reservation('sub:sub_l3_a') is null);

  -- The audit's case: "succeeded" is recorded, the failure arrives, and only then the overlap is marked refunded.
  r := public.note_duplicate_refund('sub:sub_l3_b', 're_l3_ov', 'succeeded', now(), 'evt_ov');
  r := public.note_duplicate_refund('sub:sub_l3_b', 're_l3_ov', 'failed', now(), 'evt_ov_fail');
  marked := public.mark_subscription_duplicate(u, 'sub_l3_b', 'overlapping_plan_refunded');
  perform tests.check('LOOP3-B1 High 5: an overlap whose refund has failed is not written down as refunded',
    not marked and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan' and tests.reservation('sub:sub_l3_b')->>'refund_status' = 'failed');
  perform tests.check('LOOP3-B1 High 5: so it is still among the refunds that are owed',
    exists (select 1 from public.founding_seat_reservations where user_id = u and resolution = 'duplicate' and subscription_id is not null
      and (refund_reason = 'overlapping_plan' or (refund_reason = 'overlapping_plan_refunded' and refund_status in ('pending', 'failed')))
      and subscription_id = 'sub_l3_b'));
  r := public.note_duplicate_refund('sub:sub_l3_b', 're_l3_ov2', 'pending', now() + interval '1 minute', 'evt_ov2');
  perform tests.check('LOOP3-B1 High 5: nor while the refund is only on its way',
    not public.mark_subscription_duplicate(u, 'sub_l3_b', 'overlapping_plan_refunded') and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan');
  r := public.note_duplicate_refund('sub:sub_l3_b', 're_l3_ov2', 'succeeded', now() + interval '1 minute', 'evt_ov3');
  marked := public.mark_subscription_duplicate(u, 'sub_l3_b', 'overlapping_plan_refunded');
  perform tests.check('LOOP3-B1 High 5: once the refund on record has succeeded the overlap is marked refunded',
    marked and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan_refunded');
  marked := public.mark_subscription_duplicate(u, 'sub_l3_b', 'overlapping_plan');
  perform tests.check('LOOP3-B1 High 5: a late "owed" mark does not undo a refund that is confirmed',
    marked and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan_refunded');
  r := public.note_duplicate_refund('sub:sub_l3_b', 're_l3_ov2', 'failed', now() + interval '1 minute', 'evt_ov4');
  perform tests.check('LOOP3-B1 High 5: a refund that fails after the overlap was marked refunded makes it owed again',
    r->>'refund_reason' = 'overlapping_plan' and (r->>'reopened')::boolean and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan', r::text);
  perform tests.check('LOOP3-B1 High 5: with nothing charged and so no refund on record, "refunded" is stored as before',
    public.mark_subscription_duplicate('10093000-0000-0000-0000-000000000005', 'sub_l3_fix_c', 'overlapping_plan_refunded')
    and public.mark_subscription_duplicate(u, 'sub_l3_b', null) and tests.reservation('sub:sub_l3_b')->>'refund_reason' = 'overlapping_plan');
  perform tests.check('LOOP3-B1 High 5: a subscription of another member is not marked',
    not public.mark_subscription_duplicate(v, 'sub_l3_b', 'overlapping_plan_refunded') and not public.mark_subscription_duplicate(u, 'sub_l3_missing', 'overlapping_plan'));

  -- High 1: the kept subscription turned out to have ended. The mark is taken back while nothing was done about it.
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents, created_at) values
    ('sub_l3_c', v, 'cus_l3_3', 'active', 'regular', 'monthly', 'price_l3', 9700, now() - interval '2 hours'),
    ('sub_l3_d', v, 'cus_l3_3', 'active', 'regular', 'monthly', 'price_l3', 9700, now() - interval '1 hour');
  marked := public.mark_subscription_duplicate(v, 'sub_l3_d', 'overlapping_plan');
  perform tests.check('LOOP3-B1 High 1: a retirement is not taken back for another member',
    marked and not public.release_subscription_duplicate(u, 'sub_l3_d') and tests.reservation('sub:sub_l3_d') is not null);
  marked := public.release_subscription_duplicate(v, 'sub_l3_d');
  perform tests.check('LOOP3-B1 High 1: a retirement nothing has been done about is taken back, and the subscription counts as running again',
    marked and tests.reservation('sub:sub_l3_d') is null
    and (select array_agg(s) = array['sub_l3_d'] from public.overlapping_plan_subscriptions(v) s)
    and not public.release_subscription_duplicate(v, 'sub_l3_d'));
  -- With the kept subscription ended in the stored copy as well, the released one is the member's only plan.
  update public.subscriptions set status = 'canceled' where id = 'sub_l3_c';
  perform tests.check('LOOP3-B1 High 1: and it is then the member''s one running subscription, which cannot be retired',
    not exists (select 1 from public.overlapping_plan_subscriptions(v))
    and not public.mark_subscription_duplicate(v, 'sub_l3_d', 'overlapping_plan'));
  update public.subscriptions set status = 'active' where id = 'sub_l3_c';
  marked := public.mark_subscription_duplicate(v, 'sub_l3_d', 'overlapping_plan');
  r := public.note_duplicate_refund('sub:sub_l3_d', 're_l3_d', 'pending', now(), 'evt_d');
  perform tests.check('LOOP3-B1 High 1: once a refund exists the retirement stays, whatever its state',
    marked and not public.release_subscription_duplicate(v, 'sub_l3_d') and tests.reservation('sub:sub_l3_d')->>'refund_status' = 'pending');
  r := public.note_duplicate_refund('sub:sub_l3_d', 're_l3_d', 'succeeded', now(), 'evt_d2');
  marked := public.mark_subscription_duplicate(v, 'sub_l3_d', 'overlapping_plan_refunded');
  perform tests.check('LOOP3-B1 High 1: and one that is refunded is never taken back',
    marked and not public.release_subscription_duplicate(v, 'sub_l3_d') and tests.reservation('sub:sub_l3_d')->>'refund_reason' = 'overlapping_plan_refunded');
  perform tests.check('LOOP3-B1 High 1: a checkout row is never removed by it',
    not public.release_subscription_duplicate('10093000-0000-0000-0000-000000000001', 'sub_l3_order') and tests.reservation('cs_l3_order') is not null);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 7: an older reading of a payment's refunds cannot replace a newer one
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000004';
  december timestamptz := '2026-12-20 10:00:00+00';
  january timestamptz := '2027-01-05 10:00:00+00';
  read_1 timestamptz := '2027-01-06 09:00:00+00';
  read_2 timestamptz := '2027-01-06 09:00:02+00';
  read_3 timestamptz := '2027-01-06 09:00:04+00';
  v_one jsonb;
  v_both jsonb;
  v_other jsonb;   -- the refunds of the second payment (a refund belongs to one payment)
  booked boolean;
begin
  insert into public.invoices (id, user_id, amount_paid_cents, status, paid_at, created_at) values
    ('in_l3_1', u, 1000, 'paid', '2026-12-01 00:00:00+00', '2026-12-01 00:00:00+00'),
    ('in_l3_2', u, 1000, 'paid', '2026-12-01 00:00:00+00', '2026-12-01 00:00:00+00');
  insert into public.stripe_invoice_payments (invoice_id, payment_id, amount_paid_cents) values ('in_l3_1', 'pi_l3_1', 1000), ('in_l3_2', 'pi_l3_2', 1000);
  v_one := jsonb_build_array(jsonb_build_object('id', 're_l3_dec', 'amount', 400, 'refunded_at', december));
  v_both := v_one || jsonb_build_array(jsonb_build_object('id', 're_l3_jan', 'amount', 300, 'refunded_at', january));
  v_other := jsonb_build_array(jsonb_build_object('id', 're_l3_p2_dec', 'amount', 400, 'refunded_at', december),
    jsonb_build_object('id', 're_l3_p2_jan', 'amount', 300, 'refunded_at', january));

  -- The audit's case: the list read first (one refund) reaches the database after the list read second (two).
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_both, read_2);
  perform tests.check('LOOP3-B1 Medium 7: the newer reading is booked',
    booked and (select count(*) = 2 and sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select listed_at = read_2 from public.stripe_refund_snapshots where object_id = 'pi_l3_1'));
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_one, read_1);
  perform tests.check('LOOP3-B1 Medium 7: an older reading that arrives later does not drop the newer refund',
    not booked and (select count(*) = 2 and sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select array_agg(refund_id order by refund_id) = array['re_l3_dec', 're_l3_jan'] from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select amount_cents = 700 from public.stripe_payment_refunds where object_id = 'pi_l3_1')
    and (select refunded_cents = 700 from public.invoices where id = 'in_l3_1')
    and (select listed_at = read_2 from public.stripe_refund_snapshots where object_id = 'pi_l3_1'));
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', '[]', read_1);
  perform tests.check('LOOP3-B1 Medium 7: nor does an older empty reading remove what is booked',
    not booked and (select sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1'));
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_both, read_2);
  perform tests.check('LOOP3-B1 Medium 7: the same reading again is booked again and changes nothing',
    booked and (select count(*) = 2 and sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1'));

  -- A newer reading still decides: a refund that failed since is no longer in it, and stops counting.
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_one, read_3);
  perform tests.check('LOOP3-B1 Medium 7: a newer reading without a refund (it failed) takes it off the books',
    booked and (select count(*) = 1 and sum(delta_cents) = 400 from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select amount_cents = 400 from public.stripe_payment_refunds where object_id = 'pi_l3_1')
    and (select refunded_cents = 400 from public.invoices where id = 'in_l3_1'));
  booked := public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_both, read_2);
  perform tests.check('LOOP3-B1 Medium 7: and the older reading cannot bring the failed refund back',
    not booked and (select count(*) = 1 and sum(delta_cents) = 400 from public.stripe_refund_flows where object_id = 'pi_l3_1'));
  -- The order is remembered even when nothing is refunded, which removes the payment's total row.
  booked := public.record_payment_refunds('in_l3_2', 'pi_l3_2', '[]', read_2);
  booked := public.record_payment_refunds('in_l3_2', 'pi_l3_2', v_other, read_1);
  perform tests.check('LOOP3-B1 Medium 7: an older reading does not re-add refunds after a newer reading found none',
    not booked and not exists (select 1 from public.stripe_refund_flows where object_id = 'pi_l3_2')
    and not exists (select 1 from public.stripe_payment_refunds where object_id = 'pi_l3_2')
    and (select refunded_cents = 0 from public.invoices where id = 'in_l3_2'));
  -- Call first, then read: a subquery in the same statement would still see the state before the call.
  booked := public.record_payment_refunds('in_l3_2', 'pi_l3_2', v_other, read_3);
  perform tests.check('LOOP3-B1 Medium 7: readings of one payment do not hold back another payment',
    booked
    and (select sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_2')
    and (select sum(delta_cents) = 400 from public.stripe_refund_flows where object_id = 'pi_l3_1'));

  -- The three-parameter function (the deployed app) books what it is given, and leaves the order of readings alone.
  perform public.record_payment_refunds('in_l3_1', 'pi_l3_1', v_both);
  perform tests.check('LOOP3-B1 Medium 7: the three-parameter function still books the list it is given',
    (select count(*) = 2 and sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select listed_at = read_3 from public.stripe_refund_snapshots where object_id = 'pi_l3_1'));
  perform tests.check('LOOP3-B1 Medium 7: a list that is not a list of refunds is refused, and nothing changes',
    tests.outcome($q$select public.record_payment_refunds('in_l3_1', 'pi_l3_1', '[{"id":"re_x","amount":"lots","refunded_at":"2027-01-05"}]', now())$q$) like '22023 INVALID_REFUNDS%'
    and tests.outcome($q$select public.record_payment_refunds('in_l3_1', 'pi_l3_1', '{"id":"re_x"}', now())$q$) like '22023 INVALID_REFUNDS%'
    and (select sum(delta_cents) = 700 from public.stripe_refund_flows where object_id = 'pi_l3_1')
    and (select listed_at = read_3 from public.stripe_refund_snapshots where object_id = 'pi_l3_1'));
  perform tests.check('LOOP3-B1 Medium 7: with no payment to book for, nothing is booked',
    not public.record_payment_refunds(null, null, v_both, read_3));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Contracts and grants
-- ---------------------------------------------------------------------------------------------------
do $$
declare v_contract record; v_found text; v_fn text;
begin
  for v_contract in select * from (values
    ('record_duplicate_refund', 'p_session text, p_refund text, p_status text', 'jsonb'),
    ('note_duplicate_refund', 'p_session text, p_refund text, p_status text, p_refund_created timestamp with time zone, p_claim text', 'jsonb'),
    ('confirm_duplicate_refund_told', 'p_session text', 'boolean'),
    ('mark_subscription_duplicate', 'p_user uuid, p_subscription text, p_reason text', 'boolean'),
    ('release_subscription_duplicate', 'p_user uuid, p_subscription text', 'boolean'),
    ('record_payment_refunds', 'p_invoice text, p_payment_intent text, p_refunds jsonb', 'void'),
    ('record_payment_refunds', 'p_invoice text, p_payment_intent text, p_refunds jsonb, p_listed_at timestamp with time zone', 'boolean')
  ) as v(fn, args, result) loop
    select string_agg(pg_get_function_result(p.oid), ' | ') into v_found from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = v_contract.fn and pg_get_function_identity_arguments(p.oid) = v_contract.args;
    perform tests.check(format('LOOP3-B1 contract: %s(%s) returns %s', v_contract.fn, v_contract.args, v_contract.result),
      v_found = v_contract.result, coalesce(v_found, 'no function with these parameters'));
  end loop;
  foreach v_fn in array array[
    'public.duplicate_refund_step(text, text, text, timestamptz, text, boolean)',
    'public.record_duplicate_refund(text, text, text)',
    'public.note_duplicate_refund(text, text, text, timestamptz, text)',
    'public.confirm_duplicate_refund_told(text)',
    'public.mark_subscription_duplicate(uuid, text, text)',
    'public.release_subscription_duplicate(uuid, text)',
    'public.record_payment_refunds(text, text, jsonb)',
    'public.record_payment_refunds(text, text, jsonb, timestamptz)'
  ] loop
    perform tests.check('LOOP3-B1 grants: ' || v_fn || ' is for the server only',
      has_function_privilege('service_role', v_fn, 'execute') and not has_function_privilege('authenticated', v_fn, 'execute')
      and not has_function_privilege('anon', v_fn, 'execute') and not has_function_privilege('public', v_fn, 'execute'));
  end loop;
end $$;
-- Eight functions in 0035. 0036 adds three with longer or other parameter lists (duplicate_refund_step,
-- note_duplicate_refund and release_subscription_duplicate); the same rule holds for them.
select tests.check('LOOP3-B1 contract: every security definer function of this migration pins its search path',
  (select count(*) = 11 and bool_and(p.prosecdef and coalesce(p.proconfig::text, '') like '%search_path=public%') from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('duplicate_refund_step', 'record_duplicate_refund', 'note_duplicate_refund', 'confirm_duplicate_refund_told',
        'mark_subscription_duplicate', 'release_subscription_duplicate', 'record_payment_refunds')));
select tests.check('LOOP3-B1 grants: the table of refund readings is closed to members and readable by the server',
  not has_table_privilege('authenticated', 'public.stripe_refund_snapshots', 'select')
  and not has_table_privilege('anon', 'public.stripe_refund_snapshots', 'select')
  and has_table_privilege('service_role', 'public.stripe_refund_snapshots', 'select')
  and not has_table_privilege('service_role', 'public.stripe_refund_snapshots', 'insert')
  and (select relrowsecurity from pg_class where oid = 'public.stripe_refund_snapshots'::regclass));

-- A signed-in member who reaches a function directly is refused by the function itself as well.
do $$
declare v_got text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '10093000-0000-0000-0000-000000000001', 'role', 'authenticated')::text, true);
  v_got := concat_ws(' | ',
    tests.outcome($q$select public.note_duplicate_refund('cs_l3_order', 're_x', 'succeeded', now(), 'evt')$q$),
    tests.outcome($q$select public.record_duplicate_refund('cs_l3_order', 're_x', 'succeeded')$q$),
    tests.outcome($q$select public.confirm_duplicate_refund_told('cs_l3_order')$q$),
    tests.outcome($q$select public.mark_subscription_duplicate('10093000-0000-0000-0000-000000000002', 'sub_l3_b', 'overlapping_plan_refunded')$q$),
    tests.outcome($q$select public.release_subscription_duplicate('10093000-0000-0000-0000-000000000003', 'sub_l3_d')$q$),
    tests.outcome($q$select public.record_payment_refunds('in_l3_1', 'pi_l3_1', '[]', now())$q$),
    tests.outcome($q$select public.record_payment_refunds('in_l3_1', 'pi_l3_1', '[]')$q$));
  perform set_config('request.jwt.claims', '', true);
  perform tests.check('LOOP3-B1 grants: each function refuses a caller that is not the server',
    (select count(*) = 7 and bool_and(part like '42501 %') from unnest(string_to_array(v_got, ' | ')) part), v_got);
end $$;

-- ###################################################################################################
-- Batch 2
-- ###################################################################################################

-- ---------------------------------------------------------------------------------------------------
-- High 6: the claim on an AI action has an owner
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  t1 uuid := '10093700-0000-0000-0000-000000000001';
  t2 uuid := '10093700-0000-0000-0000-000000000002';
  t3 uuid := '10093700-0000-0000-0000-000000000003';
  a boolean; b boolean; c boolean; d boolean;
begin
  a := public.ai_action_claim(u, 'l3-claim', t1);
  b := public.ai_action_claim(u, 'l3-claim', t2);
  perform tests.check('LOOP3-B2 High 6: one request holds the claim on an action, a second is refused',
    a and not b and (select token = t1 from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim'));
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes' where user_id = u and idempotency_key = 'l3-claim';
  a := public.ai_action_claim(u, 'l3-claim', t2);
  perform tests.check('LOOP3-B2 High 6: a claim older than 10 minutes is taken over, and then belongs to the new request',
    a and (select token = t2 and claimed_at > now() - interval '1 minute' from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim'));
  -- The first request is still running. It ends and releases "its" claim.
  b := public.ai_action_release(u, 'l3-claim', t1);
  c := public.ai_action_claim(u, 'l3-claim', t3);
  perform tests.check('LOOP3-B2 High 6: the request that lost the claim cannot release its successor''s claim, so a third cannot start',
    not b and not c and (select token = t2 from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim'));
  d := public.ai_action_release(u, 'l3-claim', t2);
  perform tests.check('LOOP3-B2 High 6: the owner releases its claim', d and not exists (select 1 from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim'));

  -- The functions of 0019, which the deployed app calls, work beside the new ones.
  a := public.ai_action_claim(u, 'l3-claim-old');
  b := public.ai_action_claim(u, 'l3-claim-old');
  c := public.ai_action_claim(u, 'l3-claim-old', t1);
  perform tests.check('LOOP3-B2 High 6: the two-parameter claim still works and holds against both kinds of caller', a and not b and not c);
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes', token = t1 where user_id = u and idempotency_key = 'l3-claim-old';
  a := public.ai_action_claim(u, 'l3-claim-old');
  perform tests.check('LOOP3-B2 High 6: a claim the two-parameter function takes over gets a new token',
    a and (select token <> t1 from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim-old'));
  perform public.ai_action_release(u, 'l3-claim-old');
  perform tests.check('LOOP3-B2 High 6: the two-parameter release still works',
    not exists (select 1 from public.ai_action_claims where user_id = u and idempotency_key = 'l3-claim-old'));
  perform tests.check('LOOP3-B2 High 6: a claim needs a token',
    tests.outcome(format($q$select public.ai_action_claim(%L, 'l3-claim-null', null::uuid)$q$, u)) like '22023 TOKEN_REQUIRED%');
  perform public.ai_action_claim(u, 'l3-claim-keep', t3);   -- held until the end of this file
end $$;

-- ---------------------------------------------------------------------------------------------------
-- High 6: two requests for the same result are never both charged
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  ca uuid := '10093800-0000-0000-0000-00000000000a';
  cb uuid := '10093800-0000-0000-0000-00000000000b';
  cc uuid := '10093800-0000-0000-0000-00000000000c';
  cd uuid := '10093800-0000-0000-0000-00000000000d';
  la bigint; lb bigint; lc bigint; ld bigint;
  ra jsonb; rb jsonb; rc jsonb;
  v_id uuid;
begin
  -- The claim of request A ran out after 10 minutes; a retry (request B) took it over and reserved under its own
  -- key while A was still running. Both generate. A finishes first.
  la := (public.reserve_ai_usage(u, 'outline', 5, 'l3-same:attempt:a')->>'ledger_id')::bigint;
  lb := (public.reserve_ai_usage(u, 'outline', 5, 'l3-same:attempt:b')->>'ledger_id')::bigint;
  ra := public.finish_ai_call(u, la, tests.ai_call(ca), 'l3-result-1', tests.ai_result(ca, 'from A'), null, null);
  rb := public.finish_ai_call(u, lb, tests.ai_call(cb), 'l3-result-1', tests.ai_result(cb, 'from B'), null, null);
  perform tests.check('LOOP3-B2 High 6: the first of two requests for one result is charged and saved',
    ra->>'outcome' = 'charged' and (ra->>'charged')::int = 5 and ra->'result' = 'null'::jsonb
    and (select status = 'settled' and llm_call_id = ca from public.credits_ledger where id = la)
    and public.ai_result_get(u, 'l3-result-1')->>'llmCallId' = ca::text, ra::text);
  perform tests.check('LOOP3-B2 High 6: the second is not charged: its reservation is given back and it is handed the saved result',
    rb->>'outcome' = 'duplicate' and (rb->>'charged')::int = 0 and rb->'result'->>'llmCallId' = ca::text
    and (select status = 'released' and note = 'result already delivered' and llm_call_id is null from public.credits_ledger where id = lb)
    and public.ai_result_get(u, 'l3-result-1')->'output'->>'text' = 'from A', rb::text);
  perform tests.check('LOOP3-B2 High 6: the second call is on record as delivered and not charged, naming no reservation',
    (select status = 'ok' and credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = cb)
    and (select status = 'ok' and credits_charged = 5 and credits_ledger_id = la from public.llm_calls where id = ca));
  perform tests.check('LOOP3-B2 High 6: the member is charged once for the action', tests.ai_charged(u, 'l3-same') = 5, tests.ai_charged(u, 'l3-same')::text);
  -- Later the leases run out and another request recovers them: nothing more is charged.
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id in (la, lb);
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3-tick-1');
  perform tests.check('LOOP3-B2 High 6: lease recovery does not charge the second request afterwards',
    tests.ai_charged(u, 'l3-same') = 5 and (select status = 'released' from public.credits_ledger where id = lb));
  -- Each step again, after a lost answer.
  ra := public.finish_ai_call(u, la, tests.ai_call(ca), 'l3-result-1', tests.ai_result(ca, 'from A'), null, null);
  rb := public.finish_ai_call(u, lb, tests.ai_call(cb), 'l3-result-1', tests.ai_result(cb, 'from B'), null, null);
  perform tests.check('LOOP3-B2 High 6: repeating either finish writes nothing and gives the same answer',
    ra->>'outcome' = 'repeat' and (ra->>'charged')::int = 5 and ra->'result' = 'null'::jsonb
    and rb->>'outcome' = 'repeat' and (rb->>'charged')::int = 0 and rb->'result'->>'llmCallId' = ca::text
    and tests.ai_charged(u, 'l3-same') = 5 and (select count(*) = 2 from public.llm_calls where id in (ca, cb)), ra::text || ' ' || rb::text);

  -- The function the deployed app calls has the same rule and its old answer.
  lc := (public.reserve_ai_usage(u, 'outline', 5, 'l3-old:attempt:a')->>'ledger_id')::bigint;
  ld := (public.reserve_ai_usage(u, 'outline', 5, 'l3-old:attempt:b')->>'ledger_id')::bigint;
  v_id := public.finish_ai_call(u, lc, tests.ai_call(cc), 'l3-result-old', tests.ai_result(cc));
  perform tests.check('LOOP3-B2 High 6: the five-parameter finish still answers with the call id', v_id = cc);
  v_id := public.finish_ai_call(u, ld, tests.ai_call(cd), 'l3-result-old', tests.ai_result(cd));
  perform tests.check('LOOP3-B2 High 6: the five-parameter finish does not charge a second request for the same result either',
    v_id = cd and tests.ai_charged(u, 'l3-old') = 5 and (select status = 'released' from public.credits_ledger where id = ld)
    and public.ai_result_get(u, 'l3-result-old')->>'llmCallId' = cc::text);
end $$;

-- The request that lost the claim is not the one that is charged, whatever the result key.
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  t1 uuid := '10093700-0000-0000-0000-000000000011';
  t2 uuid := '10093700-0000-0000-0000-000000000012';
  ca uuid := '10093800-0000-0000-0000-00000000001a';
  cb uuid := '10093800-0000-0000-0000-00000000001b';
  cc uuid := '10093800-0000-0000-0000-00000000001c';
  cd uuid := '10093800-0000-0000-0000-00000000001d';
  ce uuid := '10093800-0000-0000-0000-00000000001e';
  la bigint; lb bigint; lc bigint; ld bigint; le bigint;
  ra jsonb; rb jsonb;
begin
  -- A claims and reserves. Its claim runs out; B takes it over and reserves. The prompt version changed in between,
  -- so the two save under different result keys. A finishes first.
  perform public.ai_action_claim(u, 'l3-over', t1);
  la := (public.reserve_ai_usage(u, 'outline', 5, 'l3-over:attempt:a')->>'ledger_id')::bigint;
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes' where user_id = u and idempotency_key = 'l3-over';
  perform public.ai_action_claim(u, 'l3-over', t2);
  lb := (public.reserve_ai_usage(u, 'outline', 5, 'l3-over:attempt:b')->>'ledger_id')::bigint;
  ra := public.finish_ai_call(u, la, tests.ai_call(ca), 'l3-over-v1', tests.ai_result(ca, 'from A'), 'l3-over', t1);
  perform tests.check('LOOP3-B2 High 6: a request whose claim was taken over is not charged and saves nothing',
    ra->>'outcome' = 'superseded' and (ra->>'charged')::int = 0 and ra->'result' = 'null'::jsonb
    and (select status = 'released' and note = 'superseded by a retry' from public.credits_ledger where id = la)
    and (select credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = ca)
    and public.ai_result_get(u, 'l3-over-v1') is null, ra::text);
  rb := public.finish_ai_call(u, lb, tests.ai_call(cb), 'l3-over-v2', tests.ai_result(cb, 'from B'), 'l3-over', t2);
  perform tests.check('LOOP3-B2 High 6: the request that holds the claim is charged, once, and its result is saved',
    rb->>'outcome' = 'charged' and (rb->>'charged')::int = 5 and tests.ai_charged(u, 'l3-over') = 5
    and public.ai_result_get(u, 'l3-over-v2')->>'llmCallId' = cb::text, rb::text);
  perform tests.check('LOOP3-B2 High 6: the superseded request leaves its successor''s claim alone, the owner releases it',
    not public.ai_action_release(u, 'l3-over', t1) and public.ai_action_release(u, 'l3-over', t2));

  -- The other order: the successor has finished and released before the first request gets there.
  perform public.ai_action_claim(u, 'l3-late', t1);
  lc := (public.reserve_ai_usage(u, 'outline', 5, 'l3-late:attempt:a')->>'ledger_id')::bigint;
  update public.ai_action_claims set claimed_at = now() - interval '11 minutes' where user_id = u and idempotency_key = 'l3-late';
  perform public.ai_action_claim(u, 'l3-late', t2);
  ld := (public.reserve_ai_usage(u, 'outline', 5, 'l3-late:attempt:b')->>'ledger_id')::bigint;
  rb := public.finish_ai_call(u, ld, tests.ai_call(cd), 'l3-late-v1', tests.ai_result(cd, 'from B'), 'l3-late', t2);
  perform public.ai_action_release(u, 'l3-late', t2);
  ra := public.finish_ai_call(u, lc, tests.ai_call(cc), 'l3-late-v1', tests.ai_result(cc, 'from A'), 'l3-late', t1);
  perform tests.check('LOOP3-B2 High 6: a request that finishes after its successor is not charged and is handed the successor''s result',
    rb->>'outcome' = 'charged' and ra->>'outcome' = 'superseded' and (ra->>'charged')::int = 0 and ra->'result'->>'llmCallId' = cd::text
    and tests.ai_charged(u, 'l3-late') = 5 and (select status = 'released' from public.credits_ledger where id = lc)
    and public.ai_result_get(u, 'l3-late-v1')->'output'->>'text' = 'from B', ra::text);

  -- The ordinary case: one request, its own claim.
  perform public.ai_action_claim(u, 'l3-own', t1);
  le := (public.reserve_ai_usage(u, 'outline', 5, 'l3-own:attempt:a')->>'ledger_id')::bigint;
  ra := public.finish_ai_call(u, le, tests.ai_call(ce), 'l3-own-v1', tests.ai_result(ce), 'l3-own', t1);
  perform tests.check('LOOP3-B2 High 6: a request that holds its claim is charged as before',
    ra->>'outcome' = 'charged' and (ra->>'charged')::int = 5 and (select status = 'settled' and llm_call_id = ce from public.credits_ledger where id = le)
    and (select credits_charged = 5 and credits_ledger_id = le from public.llm_calls where id = ce)
    and public.ai_action_release(u, 'l3-own', t1), ra::text);
end $$;

-- Work that outlives its lease is still charged, once, and the allowance goes with the reservation that is given back.
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  ca uuid := '10093800-0000-0000-0000-00000000002a';
  cb uuid := '10093800-0000-0000-0000-00000000002b';
  cc uuid := '10093800-0000-0000-0000-00000000002c';
  cd uuid := '10093800-0000-0000-0000-00000000002d';
  la bigint; lb bigint; lc bigint; ld bigint;
  ra jsonb; rb jsonb;
  v_period date := date_trunc('month', now() at time zone 'utc')::date;
  v_before integer;
begin
  la := (public.reserve_ai_usage(u, 'outline', 5, 'l3-slow:attempt:a')->>'ledger_id')::bigint;
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = la;
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3-tick-2');
  perform tests.check('LOOP3-B2 High 8: a dead reservation with no delivered call is given back, as before',
    (select status = 'released' and note = 'lease expired' from public.credits_ledger where id = la));
  ra := public.finish_ai_call(u, la, tests.ai_call(ca), 'l3-slow-v1', tests.ai_result(ca), null, null);
  perform tests.check('LOOP3-B2 High 6: a generation that finishes after its lease ran out is still charged, once',
    ra->>'outcome' = 'charged' and (ra->>'charged')::int = 5 and tests.ai_charged(u, 'l3-slow') = 5
    and (select status = 'settled' and llm_call_id = ca from public.credits_ledger where id = la), ra::text);
  -- Its retry under another prompt version is a new generation: the earlier charge has its result saved, so it covers nothing.
  lb := (public.reserve_ai_usage(u, 'outline', 5, 'l3-slow:attempt:b')->>'ledger_id')::bigint;
  rb := public.finish_ai_call(u, lb, tests.ai_call(cb), 'l3-slow-v2', tests.ai_result(cb), null, null);
  perform tests.check('LOOP3-B2 High 8: a charge whose result is saved does not make a later generation free',
    rb->>'outcome' = 'charged' and tests.ai_charged(u, 'l3-slow') = 10, rb::text);

  -- A duplicate that used the monthly allowance gives it back with the reservation.
  lc := (public.reserve_ai_usage(u, 'outline', 5, 'l3-allow:attempt:a', null, 'outline', null, null, null)->>'ledger_id')::bigint;
  select outlines_used into v_before from public.allowances where user_id = u and period_start = v_period;
  ld := (public.reserve_ai_usage(u, 'outline', 5, 'l3-allow:attempt:b', null, 'outline', null, null, null)->>'ledger_id')::bigint;
  perform public.finish_ai_call(u, lc, tests.ai_call(cc), 'l3-allow-v1', tests.ai_result(cc), null, null);
  rb := public.finish_ai_call(u, ld, tests.ai_call(cd), 'l3-allow-v1', tests.ai_result(cd), null, null);
  perform tests.check('LOOP3-B2 High 6: the duplicate gives back its allowance as well as its credits',
    rb->>'outcome' = 'duplicate' and v_before = 1
    and (select outlines_used = 1 from public.allowances where user_id = u and period_start = v_period)
    and (select not allowance_taken from public.credits_ledger where id = ld)
    and (select allowance_taken from public.credits_ledger where id = lc), rb::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- High 7: a saved result that can no longer be read does not stand in the way of the new one
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  c_old uuid := '10093800-0000-0000-0000-00000000003a';
  c_new uuid := '10093800-0000-0000-0000-00000000003b';
  c_again uuid := '10093800-0000-0000-0000-00000000003c';
  c_blocked uuid := '10093800-0000-0000-0000-00000000003d';
  c_after uuid := '10093800-0000-0000-0000-00000000003e';
  l1 bigint; l2 bigint; l3 bigint;
  r1 jsonb; r2 jsonb; r3 jsonb;
begin
  -- Three days ago a result was saved under this key. Nothing removed the row.
  insert into public.ai_results (user_id, idempotency_key, result, created_at)
  values (u, 'l3-expired', tests.ai_result(c_old, 'three days old'), now() - interval '3 days');
  perform tests.check('LOOP3-B2 High 7: the expired result is there and is not returned', public.ai_result_get(u, 'l3-expired') is null
    and exists (select 1 from public.ai_results where user_id = u and idempotency_key = 'l3-expired'));
  l1 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-exp:attempt:a')->>'ledger_id')::bigint;
  r1 := public.finish_ai_call(u, l1, tests.ai_call(c_new), 'l3-expired', tests.ai_result(c_new, 'fresh'), null, null);
  perform tests.check('LOOP3-B2 High 7: the new result replaces the expired one and can be picked up at once',
    r1->>'outcome' = 'charged' and public.ai_result_get(u, 'l3-expired')->>'llmCallId' = c_new::text
    and (select created_at > now() - interval '1 minute' and result->'output'->>'text' = 'fresh' from public.ai_results where user_id = u and idempotency_key = 'l3-expired'), r1::text);
  -- The immediate retry finds that result in the app. Even one that generated all the same is not charged.
  l2 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-exp:attempt:b')->>'ledger_id')::bigint;
  r2 := public.finish_ai_call(u, l2, tests.ai_call(c_again), 'l3-expired', tests.ai_result(c_again, 'again'), null, null);
  perform tests.check('LOOP3-B2 High 7: the retry after an expired row is not a second charge',
    r2->>'outcome' = 'duplicate' and tests.ai_charged(u, 'l3-exp') = 5 and public.ai_result_get(u, 'l3-expired')->'output'->>'text' = 'fresh', r2::text);

  -- A blocked result saved before 0033: the app does not use it, so it is not "a result under this key" either.
  insert into public.ai_results (user_id, idempotency_key, result)
  values (u, 'l3-blocked', tests.ai_result(c_blocked, 'blocked') || '{"blocking": true}');
  l3 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-blk:attempt:a')->>'ledger_id')::bigint;
  r3 := public.finish_ai_call(u, l3, tests.ai_call(c_after), 'l3-blocked', tests.ai_result(c_after, 'clean'), null, null);
  perform tests.check('LOOP3-B2 High 7: a blocked result is replaced, and the call that replaces it is charged',
    r3->>'outcome' = 'charged' and public.ai_result_get(u, 'l3-blocked')->>'llmCallId' = c_after::text, r3::text);

  -- ai_result_put on its own keeps the 0031 rule.
  perform public.ai_result_put(u, 'l3-put', '{"n": 1}');
  perform public.ai_result_put(u, 'l3-put', '{"n": 2}');
  perform tests.check('LOOP3-B2 High 7: a result that can still be read is never overwritten', public.ai_result_get(u, 'l3-put') = '{"n": 1}');
  update public.ai_results set created_at = now() - interval '2 days' where user_id = u and idempotency_key = 'l3-put';
  perform tests.check('LOOP3-B2 High 7: at the cutoff the read no longer returns it', public.ai_result_get(u, 'l3-put') is null);
  perform public.ai_result_put(u, 'l3-put', '{"n": 3}');
  perform tests.check('LOOP3-B2 High 7: and the write replaces it, at the same cutoff', public.ai_result_get(u, 'l3-put') = '{"n": 3}');
end $$;

-- ---------------------------------------------------------------------------------------------------
-- High 8: a reservation is charged by its lease only when the result it delivered can be picked up
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  c_orphan uuid := '10093800-0000-0000-0000-00000000004a';
  c_retry uuid := '10093800-0000-0000-0000-00000000004b';
  c_blocked uuid := '10093800-0000-0000-0000-00000000004c';
  c_saved uuid := '10093800-0000-0000-0000-00000000004d';
  c_stale uuid := '10093800-0000-0000-0000-00000000004e';
  c_left uuid := '10093800-0000-0000-0000-00000000004f';
  c_cover uuid := '10093800-0000-0000-0000-000000000050';
  c_next uuid := '10093800-0000-0000-0000-000000000051';
  c_else uuid := '10093800-0000-0000-0000-000000000052';
  l_orphan bigint; l_retry bigint; l_blocked bigint; l_saved bigint; l_stale bigint; l_left bigint; l_cover bigint; l_next bigint; l_else bigint;
  r jsonb; r2 jsonb;
begin
  -- The app before 0034: the delivered call was logged against the reservation, then the step that charges and
  -- saves the result failed. The member has the work on screen; nothing can be picked up on a retry.
  l_orphan := (public.reserve_ai_usage(u, 'outline', 5, 'l3-orphan:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_orphan, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_orphan);
  -- Beside it: a blocked generation, a delivered call whose result is saved, and one whose saved result has expired.
  l_blocked := (public.reserve_ai_usage(u, 'outline', 5, 'l3-blocked:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_ledger_id)
    values (c_blocked, u, 'outline', 'm', 'outline.v1', 'blocked_by_linter', l_blocked);
  l_saved := (public.reserve_ai_usage(u, 'outline', 5, 'l3-saved:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_saved, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_saved);
  insert into public.ai_results (user_id, idempotency_key, result) values (u, 'l3-saved-v1', tests.ai_result(c_saved));
  l_stale := (public.reserve_ai_usage(u, 'outline', 5, 'l3-stale:attempt:a')->>'ledger_id')::bigint;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_stale, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_stale);
  insert into public.ai_results (user_id, idempotency_key, result, created_at) values (u, 'l3-stale-v1', tests.ai_result(c_stale), now() - interval '3 days');
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id in (l_orphan, l_blocked, l_saved, l_stale);

  -- The retry after the deploy: nothing saved, so it reserves under a fresh key. Reserving recovers the leases.
  l_retry := (public.reserve_ai_usage(u, 'outline', 5, 'l3-orphan:attempt:b')->>'ledger_id')::bigint;
  perform tests.check('LOOP3-B2 High 8: a reservation whose delivered result was never saved is given back, not charged by its lease',
    (select status = 'released' and note = 'lease expired' and llm_call_id is null from public.credits_ledger where id = l_orphan)
    and (select status = 'released' and note = 'lease expired' from public.credits_ledger where id = l_stale));
  perform tests.check('LOOP3-B2 High 8: a blocked generation is still given back',
    (select status = 'released' and note = 'lease expired' from public.credits_ledger where id = l_blocked));
  perform tests.check('LOOP3-B2 High 8: a delivered call whose result is saved is still charged by its lease',
    (select status = 'settled' and note = 'lease expired' and llm_call_id = c_saved from public.credits_ledger where id = l_saved));
  r := public.finish_ai_call(u, l_retry, tests.ai_call(c_retry), 'l3-orphan-v1', tests.ai_result(c_retry), null, null);
  perform tests.check('LOOP3-B2 High 8: the retry is the only charge for the action',
    r->>'outcome' = 'charged' and tests.ai_charged(u, 'l3-orphan') = 5
    and (select status = 'settled' and llm_call_id = c_retry from public.credits_ledger where id = l_retry), r::text);
  -- The lease of the reservation that was given back cannot charge it later either.
  update public.credits_ledger set lease_expires_at = now() - interval '1 hour' where id = l_orphan;
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3-tick-3');
  perform tests.check('LOOP3-B2 High 8: both attempts are never charged', tests.ai_charged(u, 'l3-orphan') = 5);

  -- A database where 0034 already charged such a reservation by its lease before this migration came.
  insert into public.credits_ledger (user_id, action_key, credits, status, idempotency_key, llm_call_id, note, settled_at)
    values (u, 'outline', 5, 'settled', 'l3-left:attempt:a', c_left, 'lease expired', now() - interval '1 hour') returning id into l_left;
  insert into public.llm_calls (id, user_id, action_key, model, prompt_version, status, credits_charged, credits_ledger_id)
    values (c_left, u, 'outline', 'm', 'outline.v1', 'ok', 5, l_left);
  l_cover := (public.reserve_ai_usage(u, 'outline', 5, 'l3-left:attempt:b')->>'ledger_id')::bigint;
  r := public.finish_ai_call(u, l_cover, tests.ai_call(c_cover), 'l3-left-v1', tests.ai_result(c_cover, 'the retry'), null, null);
  perform tests.check('LOOP3-B2 High 8: the retry of work that was already charged by its lease is saved and not charged again',
    r->>'outcome' = 'covered' and (r->>'charged')::int = 0 and r->'result' = 'null'::jsonb and tests.ai_charged(u, 'l3-left') = 5
    and (select status = 'released' and note = 'covered by an earlier charge' from public.credits_ledger where id = l_cover)
    and (select credits_charged = 0 and credits_ledger_id is null from public.llm_calls where id = c_cover)
    and public.ai_result_get(u, 'l3-left-v1')->'output'->>'text' = 'the retry', r::text);
  -- That charge covers one retry. A later generation of the same action (another prompt version) is charged.
  l_next := (public.reserve_ai_usage(u, 'outline', 5, 'l3-left:attempt:c')->>'ledger_id')::bigint;
  r := public.finish_ai_call(u, l_next, tests.ai_call(c_next), 'l3-left-v2', tests.ai_result(c_next), null, null);
  -- And it never covers another action.
  l_else := (public.reserve_ai_usage(u, 'outline', 5, 'l3-leftover:attempt:a')->>'ledger_id')::bigint;
  r2 := public.finish_ai_call(u, l_else, tests.ai_call(c_else), 'l3-leftover-v1', tests.ai_result(c_else), null, null);
  perform tests.check('LOOP3-B2 High 8: an earlier charge covers one retry of its own action and nothing else',
    r->>'outcome' = 'charged' and tests.ai_charged(u, 'l3-left') = 10 and r2->>'outcome' = 'charged' and tests.ai_charged(u, 'l3-leftover') = 5,
    r::text || ' ' || r2::text);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 3: what became of a finish step whose answer was lost
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000011';
  other uuid := '10093000-0000-0000-0000-000000000014';
  c1 uuid := '10093800-0000-0000-0000-00000000006a';
  c2 uuid := '10093800-0000-0000-0000-00000000006b';
  c3 uuid := '10093800-0000-0000-0000-00000000006c';
  c4 uuid := '10093800-0000-0000-0000-00000000006d';
  c5 uuid := '10093800-0000-0000-0000-00000000006e';
  l1 bigint; l2 bigint; l3 bigint; l4 bigint;
  r jsonb; r2 jsonb;
  v_got text;
begin
  -- The step was written; the app never saw the answer.
  l1 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-lost:attempt:a')->>'ledger_id')::bigint;
  perform public.finish_ai_call(u, l1, tests.ai_call(c1), 'l3-lost-v1', tests.ai_result(c1), null, null);
  r := public.resolve_ai_call(u, l1, tests.ai_call(c1));
  perform tests.check('LOOP3-B2 Medium 3: a finish that was written is reported with the charge the member has',
    (r->>'written')::boolean and (r->>'charged')::int = 5 and (select status = 'settled' from public.credits_ledger where id = l1)
    and (select count(*) = 1 from public.llm_calls where id = c1), r::text);

  -- The step was never written.
  l2 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-unwritten:attempt:a')->>'ledger_id')::bigint;
  r := public.resolve_ai_call(u, l2, tests.ai_call(c2));
  perform tests.check('LOOP3-B2 Medium 3: a finish that was not written is closed: nothing charged, the reservation given back, the call logged',
    not (r->>'written')::boolean and (r->>'charged')::int = 0
    and (select status = 'released' and note = 'finish not written' from public.credits_ledger where id = l2)
    and (select status = 'ok' and credits_charged = 0 and credits_ledger_id is null and input_tokens = 100 from public.llm_calls where id = c2), r::text);
  -- The finish arrives after all (it was slow, not lost). It must not charge what the member was told was free.
  r2 := public.finish_ai_call(u, l2, tests.ai_call(c2), 'l3-unwritten-v1', tests.ai_result(c2), null, null);
  r := public.resolve_ai_call(u, l2, tests.ai_call(c2));
  perform tests.check('LOOP3-B2 Medium 3: a finish that arrives after the call was closed charges nothing',
    r2->>'outcome' = 'repeat' and (r2->>'charged')::int = 0 and (r->>'written')::boolean and (r->>'charged')::int = 0
    and (select status = 'released' from public.credits_ledger where id = l2) and tests.ai_charged(u, 'l3-unwritten') = 0
    and (select count(*) = 1 from public.llm_calls where id = c2), r2::text || ' ' || r::text);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where id = l2;
  perform public.reserve_ai_usage(u, 'beat_map', 1, 'l3-tick-4');
  perform tests.check('LOOP3-B2 Medium 3: and its lease charges nothing later', tests.ai_charged(u, 'l3-unwritten') = 0);

  -- A finish that was written as a duplicate was not charged, and is reported so.
  l3 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-lost:attempt:b')->>'ledger_id')::bigint;
  perform public.finish_ai_call(u, l3, tests.ai_call(c3), 'l3-lost-v1', tests.ai_result(c3), null, null);
  r := public.resolve_ai_call(u, l3, tests.ai_call(c3));
  perform tests.check('LOOP3-B2 Medium 3: a finish written as a duplicate is reported as not charged',
    (r->>'written')::boolean and (r->>'charged')::int = 0 and tests.ai_charged(u, 'l3-lost') = 5, r::text);

  -- With nothing reserved (a later section of a paid script draft) there is only the call to log.
  r := public.resolve_ai_call(u, null, tests.ai_call(c4, 0));
  perform tests.check('LOOP3-B2 Medium 3: a call that reserved nothing is logged and reported as free',
    not (r->>'written')::boolean and (r->>'charged')::int = 0 and exists (select 1 from public.llm_calls where id = c4 and credits_charged = 0), r::text);

  l4 := (public.reserve_ai_usage(u, 'outline', 5, 'l3-guard:attempt:a')->>'ledger_id')::bigint;
  v_got := concat_ws(' | ',
    tests.outcome(format('select public.resolve_ai_call(%L, %s, %L)', other, l4, tests.ai_call(c5)::text)),
    tests.outcome(format($q$select public.resolve_ai_call(%L, %s, '{"action_key":"outline"}')$q$, u, l4)),
    tests.outcome(format('select public.finish_ai_call(%L, %s, %L, null, null, null, null)', other, l4, tests.ai_call(c5)::text)),
    tests.outcome(format($q$select public.finish_ai_call(%L, %s, '{"id":"10093800-0000-0000-0000-00000000006f"}', null, null, null, null)$q$, u, l4)));
  perform tests.check('LOOP3-B2 Medium 3: a reservation is resolved or finished only for its own member, and a call needs an id and an action',
    v_got like 'P0002 RESERVATION_NOT_FOUND% | 22023 CALL_REQUIRED% | P0002 RESERVATION_NOT_FOUND% | 22023 CALL_REQUIRED%'
    and (select status = 'reserved' from public.credits_ledger where id = l4) and not exists (select 1 from public.llm_calls where id = c5), v_got);
  -- The result cannot be stored: the step fails as a whole, as in 0034.
  v_got := tests.outcome(format($q$select public.finish_ai_call(%L, %s, %L, 'l3-guard-v1', null, null, null)$q$, u, l4, tests.ai_call(c5)::text));
  perform tests.check('LOOP3-B2 High 6: when the result cannot be stored there is still no delivered call and no charge',
    v_got like '23502 %' and (select status = 'reserved' from public.credits_ledger where id = l4)
    and not exists (select 1 from public.llm_calls where id = c5), v_got);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 5: finalizing an outline
-- ---------------------------------------------------------------------------------------------------
-- Stands in for a delete from another session that lands after the version was read and before it is made final:
-- when the previous final version is demoted, the version being finalized disappears.
create or replace function tests.version_goes_away() returns trigger
language plpgsql as $$
begin
  if old.status = 'final' and new.status = 'draft' then
    delete from public.outline_versions where id = '10093300-0000-0000-0000-0000000000c2';
  end if;
  return new;
end $$;

do $$
declare
  v_writer uuid := '10093000-0000-0000-0000-000000000012';
  v_other uuid := '10093000-0000-0000-0000-000000000014';
  v_got text;
begin
  perform tests.act_as(v_writer);
  v_got := tests.outcome($q$select public.finalize_outline('10093300-0000-0000-0000-0000000000a2')$q$);
  perform tests.act_as(null);
  perform tests.check('LOOP3-B2 Medium 5: finalizing a version demotes the previous final, moves the talk on and records the milestone',
    v_got = 'ok:1'
    and (select status = 'final' from public.outline_versions where id = '10093300-0000-0000-0000-0000000000a2')
    and (select status = 'draft' from public.outline_versions where id = '10093300-0000-0000-0000-0000000000a1')
    and (select stage = 'write' from public.talks where id = '10093100-0000-0000-0000-0000000000a1')
    and exists (select 1 from public.milestones where talk_id = '10093100-0000-0000-0000-0000000000a1' and key = 'outline_finalized')
    and exists (select 1 from public.activity_log where talk_id = '10093100-0000-0000-0000-0000000000a1' and kind = 'outline_finalized'), v_got);

  -- A version that is not there (deleted before the call), one in another member's outline, and one of another member.
  perform tests.act_as(v_writer);
  v_got := concat_ws(' | ',
    tests.outcome($q$select public.finalize_outline('10093300-0000-0000-0000-0000000000ff')$q$),
    tests.outcome($q$select public.finalize_outline('10093300-0000-0000-0000-0000000000b1')$q$));
  perform tests.act_as(null);
  perform tests.check('LOOP3-B2 Medium 5: a version that is missing, or is not the member''s, is refused and nothing changes',
    v_got like 'P0001 NOT_FOUND | P0001 NOT_FOUND'
    and (select status = 'final' from public.outline_versions where id = '10093300-0000-0000-0000-0000000000a2')
    and (select status = 'draft' from public.outline_versions where id = '10093300-0000-0000-0000-0000000000b1'), v_got);

  -- The version goes away in the middle of the call.
  create trigger tests_version_goes_away before update on public.outline_versions for each row execute function tests.version_goes_away();
  perform tests.act_as(v_writer);
  v_got := tests.outcome($q$select public.finalize_outline('10093300-0000-0000-0000-0000000000c2')$q$);
  perform tests.act_as(null);
  drop trigger tests_version_goes_away on public.outline_versions;
  perform tests.check('LOOP3-B2 Medium 5: when the version is gone by the time it would be made final, the call fails',
    v_got like 'P0001 NOT_FOUND', v_got);
  perform tests.check('LOOP3-B2 Medium 5: and then the previous final version is still final',
    (select status = 'final' from public.outline_versions where id = '10093300-0000-0000-0000-0000000000c1')
    and (select count(*) = 1 from public.outline_versions where outline_id = '10093200-0000-0000-0000-0000000000a2' and status = 'final'));
  perform tests.check('LOOP3-B2 Medium 5: and no milestone or activity is recorded, and the talk has not moved on',
    not exists (select 1 from public.milestones where talk_id = '10093100-0000-0000-0000-0000000000a2')
    and not exists (select 1 from public.activity_log where talk_id = '10093100-0000-0000-0000-0000000000a2' and kind = 'outline_finalized')
    and (select stage <> 'write' from public.talks where id = '10093100-0000-0000-0000-0000000000a2'));
  perform tests.check('LOOP3-B2 Medium 5: the version row is locked, after the outline, before anything is demoted',
    (select prosrc ~* 'for update of o;.*from public\.outline_versions\s+where id = p_version[^;]*for update;.*set status = ''draft''' from pg_proc where oid = 'public.finalize_outline(uuid)'::regprocedure));
  perform tests.check('LOOP3-B2 Medium 5: members can call it, visitors cannot',
    has_function_privilege('authenticated', 'public.finalize_outline(uuid)', 'execute')
    and not has_function_privilege('anon', 'public.finalize_outline(uuid)', 'execute'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 6: re-running a fact-check
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  v_writer uuid := '10093000-0000-0000-0000-000000000012';
  v_version uuid := '10093500-0000-0000-0000-0000000000a1';
  v_count integer;
  v_noted uuid; v_status uuid; v_plain uuid; v_kept uuid;
  v_src text;
begin
  perform tests.act_as(v_writer);
  v_count := public.replace_factcheck_claims(v_version, '[
    {"text":"Half of all checklists are never read.","type":"number","risk":"high","note":"Where is this number from?","section_id":"s1"},
    {"text":"Nobody questions a surgeon.","type":"causal","risk":"medium","note":"Says who?","section_id":"s1"},
    {"text":"The room went quiet.","type":"history","risk":"low","note":"Can anyone confirm it?","section_id":"s1"},
    {"text":"Juniors speak up when asked by name.","type":"study","risk":"medium","note":"Which study?","section_id":"s1"}]');
  select id into v_noted from public.claims where script_version_id = v_version and text like 'Half of all%';
  select id into v_status from public.claims where script_version_id = v_version and text like 'Nobody questions%';
  select id into v_plain from public.claims where script_version_id = v_version and text like 'The room%';
  select id into v_kept from public.claims where script_version_id = v_version and text like 'Juniors%';
  -- The member reviews two claims: one by a note alone, one by its status.
  update public.claims set note = 'Checked: WHO report 2019, page 4.' where id = v_noted;
  update public.claims set status = 'narrowed' where id = v_status;
  -- The fact-check runs again and lists only the last claim.
  v_count := public.replace_factcheck_claims(v_version, '[{"text":"juniors speak up  when asked by name.","type":"study","risk":"high","note":"A new question.","section_id":"s1"}]');
  perform tests.act_as(null);
  perform tests.check('LOOP3-B2 Medium 6: a claim reviewed by a note or by its status survives the rerun as the member left it',
    v_count = 1
    and (select note = 'Checked: WHO report 2019, page 4.' and reviewed_at is not null from public.claims where id = v_noted)
    and (select status = 'narrowed' and reviewed_at is not null from public.claims where id = v_status));
  perform tests.check('LOOP3-B2 Medium 6: a claim nobody touched that is gone from the new list is removed, one still listed is refreshed',
    not exists (select 1 from public.claims where id = v_plain)
    and (select risk = 'high' and note = 'Which study?' and reviewed_at is null from public.claims where id = v_kept)
    and (select count(*) = 3 from public.claims where script_version_id = v_version));

  select prosrc into v_src from pg_proc where oid = 'public.replace_factcheck_claims(uuid, jsonb)'::regprocedure;
  perform tests.check('LOOP3-B2 Medium 6: the claims are locked before they are read',
    v_src ~* 'perform 1 from public\.claims where script_version_id = v\.id and user_id = v\.user_id order by id for update;\s+with incoming as');
  perform tests.check('LOOP3-B2 Medium 6: the delete tests the claim itself again, not only what was read',
    v_src ~* 'delete from public\.claims c using stored s\s+where c\.id = s\.id and not s\.reviewed[^;]*and c\.reviewed_at is null and c\.source_url is null\s+and \(c\.status = ''needs_source''');
  perform tests.check('LOOP3-B2 Medium 6: members can call it, visitors cannot, and it still runs as the member',
    has_function_privilege('authenticated', 'public.replace_factcheck_claims(uuid, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.replace_factcheck_claims(uuid, jsonb)', 'execute')
    and (select not prosecdef from pg_proc where oid = 'public.replace_factcheck_claims(uuid, jsonb)'::regprocedure));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 8: a reminder claim has an owner
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := '10093000-0000-0000-0000-000000000013';
  s1 uuid := '10093900-0000-0000-0000-000000000001';
  s2 uuid := '10093900-0000-0000-0000-000000000002';
  s3 uuid := '10093900-0000-0000-0000-000000000003';
  s4 uuid := '10093900-0000-0000-0000-000000000004';
  t1 uuid := '10093700-0000-0000-0000-000000000021';
  t2 uuid := '10093700-0000-0000-0000-000000000022';
  t3 uuid := '10093700-0000-0000-0000-000000000023';
  v_due date := (now() at time zone 'utc')::date;
  a boolean; b boolean; c boolean; d boolean;
begin
  a := public.claim_member_reminder('reapply', s1, v_due, u, t1);
  b := public.claim_member_reminder('reapply', s1, v_due, u, t2);
  perform tests.check('LOOP3-B2 Medium 8: only one of two runs gets the claim', a and not b
    and (select token = t1 from public.member_reminder_claims where subject_id = s1));
  -- Run 1 is slow. After 15 minutes run 2 takes the claim over and starts sending.
  update public.member_reminder_claims set claimed_at = now() - interval '16 minutes' where subject_id = s1;
  a := public.claim_member_reminder('reapply', s1, v_due, u, t2);
  perform tests.check('LOOP3-B2 Medium 8: a claim older than 15 minutes is taken over and belongs to the new run',
    a and (select token = t2 and claimed_at > now() - interval '1 minute' from public.member_reminder_claims where subject_id = s1));
  -- Run 1's send failed in the end. It gives "its" claim back.
  b := public.finish_member_reminder('reapply', s1, v_due, u, false, t1);
  c := public.claim_member_reminder('reapply', s1, v_due, u, t3);
  perform tests.check('LOOP3-B2 Medium 8: the run that lost the claim cannot end its successor''s claim, so a third run does not send',
    not b and not c and (select token = t2 from public.member_reminder_claims where subject_id = s1)
    and not exists (select 1 from public.member_reminder_log where subject_id = s1));
  d := public.finish_member_reminder('reapply', s1, v_due, u, true, t2);
  perform tests.check('LOOP3-B2 Medium 8: the owner ends its claim and the reminder is recorded as sent, once',
    d and not exists (select 1 from public.member_reminder_claims where subject_id = s1)
    and (select count(*) = 1 from public.member_reminder_log where kind = 'reapply' and subject_id = s1 and due_on = v_due)
    and not public.claim_member_reminder('reapply', s1, v_due, u, t3));

  -- The run that lost the claim did send: the reminder is recorded (nobody sends it again) and the claim stays its successor's.
  perform public.claim_member_reminder('script_deadline', s2, v_due, u, t1);
  update public.member_reminder_claims set claimed_at = now() - interval '16 minutes' where subject_id = s2;
  perform public.claim_member_reminder('script_deadline', s2, v_due, u, t2);
  a := public.finish_member_reminder('script_deadline', s2, v_due, u, true, t1);
  perform tests.check('LOOP3-B2 Medium 8: a late run that did send records the reminder and leaves the other run''s claim',
    not a and (select token = t2 from public.member_reminder_claims where subject_id = s2)
    and exists (select 1 from public.member_reminder_log where kind = 'script_deadline' and subject_id = s2 and due_on = v_due));
  b := public.finish_member_reminder('script_deadline', s2, v_due, u, true, t2);
  perform tests.check('LOOP3-B2 Medium 8: the other run then ends its own claim; the reminder is on record once',
    b and not exists (select 1 from public.member_reminder_claims where subject_id = s2)
    and (select count(*) = 1 from public.member_reminder_log where subject_id = s2));

  -- A send that failed gives the claim back, so the reminder can be claimed again.
  a := public.claim_member_reminder('reapply', s3, v_due, u, t1);
  b := public.finish_member_reminder('reapply', s3, v_due, u, false, t1);
  c := public.claim_member_reminder('reapply', s3, v_due, u, t2);
  perform tests.check('LOOP3-B2 Medium 8: the owner gives a claim back after a failed send, and the next run can take it',
    a and b and c and not exists (select 1 from public.member_reminder_log where subject_id = s3));
  perform public.finish_member_reminder('reapply', s3, v_due, u, false, t2);

  -- The functions of 0034, which the deployed app calls, work beside the new ones.
  a := public.claim_member_reminder('reapply', s4, v_due, u, t1);
  update public.member_reminder_claims set claimed_at = now() - interval '16 minutes' where subject_id = s4;
  b := public.claim_member_reminder('reapply', s4, v_due, u);
  c := public.finish_member_reminder('reapply', s4, v_due, u, false, t1);
  perform tests.check('LOOP3-B2 Medium 8: a claim the four-parameter function takes over gets its own token',
    a and b and not c and (select token <> t1 from public.member_reminder_claims where subject_id = s4));
  perform public.finish_member_reminder('reapply', s4, v_due, u, true);
  perform tests.check('LOOP3-B2 Medium 8: the five-parameter finish still ends a claim and records the reminder',
    not exists (select 1 from public.member_reminder_claims where subject_id = s4)
    and exists (select 1 from public.member_reminder_log where subject_id = s4)
    and not public.claim_member_reminder('reapply', s4, v_due, u));
  perform tests.check('LOOP3-B2 Medium 8: a claim needs a token',
    tests.outcome(format($q$select public.claim_member_reminder('reapply', %L, %L, %L, null::uuid)$q$, s4, v_due + 1, u)) like '22023 TOKEN_REQUIRED%');
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Medium 9: one clip plan per talk (the migration ran above over a table with no unique index and three plans)
-- ---------------------------------------------------------------------------------------------------
select tests.check('LOOP3-B2 Medium 9: the newest plan of the talk stays, the older ones are moved to the closed table',
  (select array_agg(id::text) = array['10093600-0000-0000-0000-000000000002'] from public.clip_plans where talk_id = '10093100-0000-0000-0000-0000000000a3')
  and (select count(*) = 2 and bool_and(clips->0->>'title' in ('first', 'second')) from public.clip_plans_superseded_0034 where talk_id = '10093100-0000-0000-0000-0000000000a3')
  and (select count(*) = 1 from public.clip_plans where talk_id = '10093100-0000-0000-0000-0000000000a4')
  and exists (select 1 from public.audit_log where action = 'clip_plans.superseded_moved' and details->>'migration' = '0035' and (details->>'moved')::int = 2));
select tests.check('LOOP3-B2 Medium 9: the unique index is there again: valid, unique, on talk_id alone',
  (select i.indisunique and i.indisvalid and i.indpred is null and i.indnkeyatts = 1
    and (select attname from pg_attribute where attrelid = i.indrelid and attnum = i.indkey[0]) = 'talk_id'
   from pg_index i where i.indexrelid = 'public.clip_plans_one_per_talk'::regclass));
select tests.check('LOOP3-B2 Medium 9: a second plan for a talk is refused by the database',
  tests.outcome($q$insert into public.clip_plans (user_id, talk_id, clips) values ('10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a4', '[]')$q$) like '23505 %clip_plans_one_per_talk%'
  and (select count(*) = 1 from public.clip_plans where talk_id = '10093100-0000-0000-0000-0000000000a4'));
do $$
declare v_got text;
begin
  v_got := concat_ws(' | ',
    tests.outcome($q$insert into public.clip_plans (user_id, talk_id, clips) values ('10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a1', '[]')$q$),
    tests.outcome($q$insert into public.clip_plans (user_id, talk_id, clips) values ('10093000-0000-0000-0000-000000000012', '10093100-0000-0000-0000-0000000000a4', '[{"title":"again"}]')
      on conflict (talk_id) do update set clips = excluded.clips$q$));
  perform tests.check('LOOP3-B2 Medium 9: a plan for a talk that has none is saved, and a talk''s plan can be saved over',
    v_got = 'ok:1 | ok:1' and (select clips->0->>'title' = 'again' from public.clip_plans where talk_id = '10093100-0000-0000-0000-0000000000a4'), v_got);
end $$;
-- The migration a third time, now over a database that already holds everything above: with the index in place the
-- guard finds nothing to do, and the rest of the file runs again without an error.
create temporary table l3_clip_before on commit drop as
  select (select count(*) from public.clip_plans) as plans, (select count(*) from public.clip_plans_superseded_0034) as moved;
\ir ../supabase/migrations/0035_loop3_codex_recheck_fixes.sql
select tests.check('LOOP3-B2 Medium 9: where the index is in place the guard changes nothing',
  (select count(*) = (select plans from l3_clip_before) from public.clip_plans)
  and (select count(*) = (select moved from l3_clip_before) from public.clip_plans_superseded_0034)
  and (select count(*) = 1 from public.audit_log where action = 'clip_plans.superseded_moved' and details->>'migration' = '0035'));
select tests.check('LOOP3-B2: running the migration again keeps what the claims and the ledger hold',
  (select count(*) = 1 and bool_and(token is not null) from public.ai_action_claims where user_id = '10093000-0000-0000-0000-000000000011' and idempotency_key = 'l3-claim-keep')
  and tests.ai_charged('10093000-0000-0000-0000-000000000011', 'l3-same') = 5);

-- ---------------------------------------------------------------------------------------------------
-- Batch 2 contracts and grants
-- ---------------------------------------------------------------------------------------------------
do $$
declare v_contract record; v_found text;
begin
  for v_contract in select * from (values
    ('ai_action_claim', 'p_user uuid, p_key text', 'boolean'),
    ('ai_action_claim', 'p_user uuid, p_key text, p_token uuid', 'boolean'),
    ('ai_action_release', 'p_user uuid, p_key text', 'void'),
    ('ai_action_release', 'p_user uuid, p_key text, p_token uuid', 'boolean'),
    ('ai_result_put', 'p_user uuid, p_key text, p_result jsonb', 'void'),
    ('recover_credit_leases', 'p_user uuid', 'integer'),
    ('finish_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb', 'uuid'),
    ('finish_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb, p_claim_key text, p_claim_token uuid', 'jsonb'),
    ('resolve_ai_call', 'p_user uuid, p_ledger_id bigint, p_call jsonb', 'jsonb'),
    ('finalize_outline', 'p_version uuid', 'void'),
    ('replace_factcheck_claims', 'p_version uuid, p_claims jsonb', 'integer'),
    ('claim_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid', 'boolean'),
    ('claim_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid, p_token uuid', 'boolean'),
    ('finish_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid, p_sent boolean', 'void'),
    ('finish_member_reminder', 'p_kind text, p_subject uuid, p_due date, p_user uuid, p_sent boolean, p_token uuid', 'boolean')
  ) as v(fn, args, result) loop
    select string_agg(pg_get_function_result(p.oid), ' | ') into v_found from pg_proc p
      where p.pronamespace = 'public'::regnamespace and p.proname = v_contract.fn and pg_get_function_identity_arguments(p.oid) = v_contract.args;
    perform tests.check(format('LOOP3-B2 contract: %s(%s) returns %s', v_contract.fn, v_contract.args, v_contract.result),
      v_found = v_contract.result, coalesce(v_found, 'no function with these parameters'));
  end loop;
end $$;
select tests.check('LOOP3-B2 contract: every security definer function of Batch 2 pins its search path',
  not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
    and p.proname in ('ai_action_claim', 'ai_action_release', 'ai_result_put', 'recover_credit_leases', 'finish_ai_call', 'resolve_ai_call',
      'finalize_outline', 'claim_member_reminder', 'finish_member_reminder')
    and not coalesce(p.proconfig::text, '') like '%search_path=public%'));
select tests.check('LOOP3-B2 grants: the server functions are closed to visitors and members and open to the service role',
  (select bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')
      and has_function_privilege('service_role', p.oid, 'execute')) and count(*) = 12
   from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname in ('ai_action_claim', 'ai_action_release', 'ai_result_put', 'finish_ai_call', 'resolve_ai_call', 'claim_member_reminder', 'finish_member_reminder')));
select tests.check('LOOP3-B2 grants: lease recovery stays internal, and the new columns and the closed table are not readable by members',
  not has_function_privilege('anon', 'public.recover_credit_leases(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.recover_credit_leases(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.recover_credit_leases(uuid)', 'execute')
  and not has_table_privilege('authenticated', 'public.ai_action_claims', 'select')
  and not has_table_privilege('authenticated', 'public.member_reminder_claims', 'select')
  and not has_table_privilege('authenticated', 'public.clip_plans_superseded_0034', 'select'));
do $$
declare v_got text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', '10093000-0000-0000-0000-000000000011', 'role', 'authenticated')::text, true);
  v_got := concat_ws(' | ',
    tests.outcome($q$select public.ai_action_claim('10093000-0000-0000-0000-000000000011', 'k', gen_random_uuid())$q$),
    tests.outcome($q$select public.ai_action_release('10093000-0000-0000-0000-000000000011', 'k', gen_random_uuid())$q$),
    tests.outcome($q$select public.finish_ai_call('10093000-0000-0000-0000-000000000011', null, '{"id":"10093800-0000-0000-0000-0000000000f1","action_key":"outline"}', null, null, null, null)$q$),
    tests.outcome($q$select public.finish_ai_call('10093000-0000-0000-0000-000000000011', null, '{"id":"10093800-0000-0000-0000-0000000000f1","action_key":"outline"}', null, null)$q$),
    tests.outcome($q$select public.resolve_ai_call('10093000-0000-0000-0000-000000000011', null, '{"id":"10093800-0000-0000-0000-0000000000f1","action_key":"outline"}')$q$),
    tests.outcome($q$select public.claim_member_reminder('reapply', gen_random_uuid(), current_date, '10093000-0000-0000-0000-000000000011', gen_random_uuid())$q$),
    tests.outcome($q$select public.claim_member_reminder('reapply', gen_random_uuid(), current_date, '10093000-0000-0000-0000-000000000011')$q$),
    tests.outcome($q$select public.finish_member_reminder('reapply', gen_random_uuid(), current_date, '10093000-0000-0000-0000-000000000011', true, gen_random_uuid())$q$));
  perform set_config('request.jwt.claims', '', true);
  perform tests.check('LOOP3-B2 grants: each server function refuses a caller that is not the server',
    (select count(*) = 8 and bool_and(part like '42501 %') from unnest(string_to_array(v_got, ' | ')) part), v_got);
end $$;

-- ---------------------------------------------------------------------------------------------------
select name, coalesce(left(detail, 200), '') as detail from tests.results where name like 'LOOP3-B%' and not passed order by name;
select count(*) filter (where passed and name like 'LOOP3-B1%') as loop3_b1_passed, count(*) filter (where not passed and name like 'LOOP3-B1%') as loop3_b1_failed,
  count(*) filter (where passed and name like 'LOOP3-B2%') as loop3_b2_passed, count(*) filter (where not passed and name like 'LOOP3-B2%') as loop3_b2_failed
from tests.results where name like 'LOOP3-B%';
do $$
begin
  if exists (select 1 from tests.results where name like 'LOOP3-B%' and not passed) then
    raise exception 'Loop 3 checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where name like 'LOOP3-B%' and not passed);
  end if;
  if (select count(*) from tests.results where name like 'LOOP3-B1%') < 76 then
    raise exception 'Loop 3 Batch 1 checks did not all run: % of at least 76', (select count(*) from tests.results where name like 'LOOP3-B1%');
  end if;
  if (select count(*) from tests.results where name like 'LOOP3-B2%') < 94 then
    raise exception 'Loop 3 Batch 2 checks did not all run: % of at least 94', (select count(*) from tests.results where name like 'LOOP3-B2%');
  end if;
end $$;
rollback;
