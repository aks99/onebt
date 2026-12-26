-- Migration 0037, the database part of the Fable 5.2 full audit.
--   M1   visitors read three open calls through a function, never the list
--   M2   official talk links, m.youtube.com included, and the error onboarding maps
--   M5   a pause: once a year, up to three months, mirrored from the subscription and not cleared by other events
--   M6   a failed delayed payment: the steps the webhook takes free the seat and the member's checkout
--   M7   a waiting claim does not carry the claimant's own domain as the official one
--   L4   event reports: active accounts only, ten a day, no direct insert
--   L5   merging duplicate events keeps readiness
--   L7   the plan limits onboarding maps to the upgrade notice
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

-- A subscription as the app reads it from Stripe. Each reading is later than the one before.
create or replace function tests.stripe_sub(p_id text, p_user uuid, p_status text, p_extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_f37', 'status', p_status,
    'plan', 'regular', 'billing_period', 'monthly', 'founding_price', false, 'price_id', 'price_f37', 'amount_cents', 9700,
    'current_period_end', now() + interval '20 days', 'canceled_at', case when p_status = 'canceled' then now() end,
    'observed_at', clock_timestamp()) || p_extra
$$;
create or replace function tests.m(p_user uuid) returns public.memberships
language sql as $$ select * from public.memberships where user_id = p_user $$;

insert into auth.users (id, email) values
  ('f0370000-0000-0000-0000-000000000001', 'f37-paid@test.local'),
  ('f0370000-0000-0000-0000-000000000002', 'f37-other@test.local'),
  ('f0370000-0000-0000-0000-000000000003', 'f37-curator@test.local'),
  ('f0370000-0000-0000-0000-000000000004', 'f37-free@test.local'),
  ('f0370000-0000-0000-0000-000000000005', 'f37-published@test.local'),
  ('f0370000-0000-0000-0000-000000000006', 'f37-reporter@test.local'),
  ('f0370000-0000-0000-0000-000000000007', 'f37-delayed@test.local'),
  ('f0370000-0000-0000-0000-000000000008', 'f37-writer@test.local');
update public.user_roles set role = 'curator' where user_id = 'f0370000-0000-0000-0000-000000000003';
update public.memberships set trial_ends_at = now() - interval '1 day' where user_id::text like 'f0370000-%';

-- ---------------------------------------------------------------------------------------------------
-- M1
-- ---------------------------------------------------------------------------------------------------
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, curator_verified, last_verified_at)
select ('f0371000-0000-0000-0000-00000000000' || n)::uuid, 'tedx-f37-' || n, 'TEDxF37 ' || n, 'f37 ' || n, 'Leeds', 'GB',
  case when n < 6 then current_date + n end, 'standard', 'open', current_date + 60, true, now()
from generate_series(1, 6) n;
select tests.check('F37 M1: the list holds more than three open calls', (select count(*) from public.public_open_calls) >= 6);
set local role anon;
select tests.expect_error('F37 M1: a visitor cannot read the list', $q$select id from public.public_open_calls limit 1$q$, 'permission denied');
select tests.check('F37 M1: a visitor reads exactly three rows', (select count(*) from public.public_open_calls_preview()) = 3);
select tests.check('F37 M1: the three soonest events, soonest first',
  (select array_agg(name) from public.public_open_calls_preview()) = array['TEDxF37 1', 'TEDxF37 2', 'TEDxF37 3']);
select tests.check('F37 M1: the rows carry the marketing columns and no deadline or link',
  (select array_agg(k order by k collate "C") from (select jsonb_object_keys(to_jsonb(p)) as k from (select * from public.public_open_calls_preview() limit 1) p) x)
    = array['application_status', 'city', 'country_code', 'event_date', 'id', 'last_verified_at', 'name', 'theme']);
select tests.check('F37 M1: the counts stay readable', (select open_calls from public.public_counts) >= 6);
reset role;
set local role authenticated;
select tests.check('F37 M1: a signed-in caller gets the same three', (select count(*) from public.public_open_calls_preview()) = 3);
reset role;

-- ---------------------------------------------------------------------------------------------------
-- M2
-- ---------------------------------------------------------------------------------------------------
select tests.check('F37 M2: accepted: ' || u, public.is_official_talk_url(u)) from unnest(array[
  'https://m.youtube.com/watch?v=abcDEF12345', 'https://m.youtube.com/shorts/abcDEF12345', 'https://www.youtube.com/watch?v=abcDEF12345',
  'https://youtube.com/watch?v=abcDEF12345', 'https://youtu.be/abcDEF12345', 'https://www.youtube.com/shorts/abcDEF12345',
  'https://www.ted.com/talks/some_talk', 'https://ted.com/talks/some_talk']) u;
select tests.check('F37 M2: refused: ' || u, not public.is_official_talk_url(u)) from unnest(array[
  'http://www.youtube.com/watch?v=abcDEF12345', 'https://www.youtube.com/live/abcDEF12345', 'https://m.youtube.com.evil.test/watch?v=abcDEF12345',
  'https://vimeo.com/123456789', 'https://evil.test/https://youtu.be/abcDEF12345', 'https://m.ted.com/talks/x']) u;
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000005');
select tests.expect_error('F37 M2: onboarding refuses another link by its code',
  $q$select public.start_onboarding_talk('published', null, null, null, 'https://vimeo.com/1')$q$, 'OFFICIAL_LINK_REQUIRED');
select tests.check('F37 M2: a refused link leaves no half-made talk', (select count(*) from public.talks) = 0);
select tests.check('F37 M2: onboarding takes a phone link', public.start_onboarding_talk('published', null, null, null, 'https://m.youtube.com/watch?v=abcDEF12345') is not null);
select tests.check('F37 M2: and the talk is published with it', (select publication = 'published' and published_url like 'https://m.youtube.com/%' from public.talks));
select tests.logout();
reset role;

-- ---------------------------------------------------------------------------------------------------
-- M5
-- ---------------------------------------------------------------------------------------------------
create temp table f37 on commit drop as select now() + interval '2 months' as until_at;
do $$
declare
  u uuid := 'f0370000-0000-0000-0000-000000000001';
  o uuid := 'f0370000-0000-0000-0000-000000000002';
  until_at timestamptz := (select f.until_at from f37 f);
  r jsonb;
begin
  perform tests.check('F37 M5: no plan, no pause', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'NOT_ACTIVE');
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', '{"paused_until": null}'));
  perform tests.check('F37 M5: a paid member has access', public.has_member_access(u) and public.has_paid_plan(u));
  perform tests.check('F37 M5: another member cannot pause this subscription', public.claim_subscription_pause(o, 'sub_f37', until_at)->>'status' = 'NOT_ACTIVE');
  perform tests.check('F37 M5: longer than three months is refused', public.claim_subscription_pause(u, 'sub_f37', now() + interval '3 months 2 days')->>'status' = 'INVALID_LENGTH');
  perform tests.check('F37 M5: a date in the past is refused', public.claim_subscription_pause(u, 'sub_f37', now() - interval '1 day')->>'status' = 'INVALID_LENGTH');
  perform tests.check('F37 M5: no date is refused', public.claim_subscription_pause(u, 'sub_f37', null)->>'status' = 'INVALID_LENGTH');

  perform tests.check('F37 M5: exactly three months is allowed', public.claim_subscription_pause(u, 'sub_f37', now() + interval '3 months')->>'status' = 'ok');
  perform tests.check('F37 M5: a second request while the first is at Stripe waits', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'PAUSE_IN_PROGRESS');
  perform tests.check('F37 M5: asking uses nothing up', (tests.m(u)).last_paused_at is null and (tests.m(u)).paused_until is null and public.has_member_access(u));
  perform public.release_pause_claim(u);
  perform tests.check('F37 M5: after Stripe refused, the member can ask again', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'ok');
  update public.memberships set pause_claimed_at = now() - interval '3 minutes' where user_id = u;
  perform tests.check('F37 M5: a request that died does not block for good', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'ok');

  -- Stripe took it: the snapshot carries the pause.
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', jsonb_build_object('paused_until', until_at)));
  perform tests.check('F37 M5: the pause reaches the membership', (tests.m(u)).paused_until = until_at and (tests.m(u)).last_paused_at = now() and (tests.m(u)).pause_claimed_at is null);
  perform tests.check('F37 M5: a paused member has no member access but keeps the plan', not public.has_member_access(u) and public.has_paid_plan(u));
  perform tests.check('F37 M5: a paused member cannot pause again', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'ALREADY_PAUSED');
  update public.memberships set last_paused_at = now() - interval '10 days' where user_id = u;
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', jsonb_build_object('paused_until', until_at, 'current_period_end', now() + interval '50 days')));
  -- Monthly plans only: the month that was not charged is the month that was locked. A six- or twelve-month renewal inside
  -- a pause is never handed over like this (P1-H1, fable_audit_0038_checks.sql).
  perform tests.check('F37 M5: a monthly renewal during the pause does not end it', (tests.m(u)).paused_until = until_at and (tests.m(u)).plan_ends_at = now() + interval '50 days');
  perform tests.check('F37 M5: nor does it count as a new pause', (tests.m(u)).last_paused_at = now() - interval '10 days');
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active'));
  perform tests.check('F37 M5: a snapshot that says nothing about a pause leaves it alone', (tests.m(u)).paused_until = until_at);
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'past_due', jsonb_build_object('paused_until', until_at)));
  perform tests.check('F37 M5: a past due event keeps the pause too', (tests.m(u)).paused_until = until_at);

  -- Resume early.
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', '{"paused_until": null}'));
  perform tests.check('F37 M5: resuming gives access back', (tests.m(u)).paused_until is null and public.has_member_access(u));
  r := public.claim_subscription_pause(u, 'sub_f37', until_at);
  perform tests.check('F37 M5: once a year, and says when the next one can start', r->>'status' = 'PAUSE_LIMIT' and (r->>'next_at')::timestamptz = now() + interval '355 days');
  update public.memberships set last_paused_at = now() - interval '364 days' where user_id = u;
  perform tests.check('F37 M5: 364 days is not a year', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'PAUSE_LIMIT');
  update public.memberships set last_paused_at = now() - interval '365 days' where user_id = u;
  perform tests.check('F37 M5: 365 days is', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'ok');

  -- A plan that is already set to end.
  perform public.release_pause_claim(u);
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', jsonb_build_object('paused_until', null, 'cancel_at', now() + interval '20 days')));
  perform tests.check('F37 M5: a plan that is set to end cannot be paused', public.claim_subscription_pause(u, 'sub_f37', until_at)->>'status' = 'ENDING');

  -- A pause ends with its subscription, and an old subscription does not touch the new one's pause.
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'active', jsonb_build_object('paused_until', until_at)));
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'canceled', jsonb_build_object('paused_until', until_at)));
  perform tests.check('F37 M5: a pause ends with its subscription', (tests.m(u)).plan = 'spark' and (tests.m(u)).paused_until is null);
  update public.memberships set paused_until = until_at where user_id = u;
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37_new', u, 'active', '{"paused_until": null}'));
  perform tests.check('F37 M5: a new plan never starts paused', public.has_member_access(u) and (tests.m(u)).paused_until is null);
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37_new', u, 'active', jsonb_build_object('paused_until', until_at)));
  perform public.project_subscription_snapshot(tests.stripe_sub('sub_f37', u, 'canceled', '{"paused_until": null}'));
  perform tests.check('F37 M5: an ended subscription does not end the pause of the running one', (tests.m(u)).paused_until = until_at);
end $$;
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000001');
select tests.expect_error('F37 M5: a member cannot ask the database for a pause',
  $q$select public.claim_subscription_pause('f0370000-0000-0000-0000-000000000001', 'sub_f37_new', now() + interval '1 month')$q$, 'permission denied');
select tests.expect_error('F37 M5: or give a claim back', $q$select public.release_pause_claim('f0370000-0000-0000-0000-000000000001')$q$, 'permission denied');
update public.memberships set paused_until = null, last_paused_at = null where user_id = 'f0370000-0000-0000-0000-000000000001';
select tests.check('F37 M5: or lift the pause and the yearly count', (select paused_until is not null and last_paused_at is not null from public.memberships where user_id = 'f0370000-0000-0000-0000-000000000001'));
select tests.logout();
reset role;

-- ---------------------------------------------------------------------------------------------------
-- M6: what the webhook does for checkout.session.async_payment_failed
-- ---------------------------------------------------------------------------------------------------
update public.founding_seats set total = sold + 1, taken = sold;
delete from public.founding_seat_holds;
do $$
declare u uuid := 'f0370000-0000-0000-0000-000000000007'; other uuid := 'f0370000-0000-0000-0000-000000000004'; token text; blocked boolean := false;
begin
  token := public.claim_plan_checkout(u, null);
  perform tests.check('F37 M6: the member holds the last seat', public.claim_founding_seat(u) = 'founding');
  perform tests.check('F37 M6: the checkout is on record', public.record_plan_checkout(u, token, 'cs_f37', 'founding', true, now() + interval '30 minutes'));
  begin perform public.claim_founding_seat(other); exception when others then blocked := sqlerrm like 'FOUNDING_SEATS_HELD%'; end;
  perform tests.check('F37 M6: nobody else can take it', blocked);
  -- The two steps of the webhook.
  perform public.release_founding_hold(u, 'cs_f37');
  update public.founding_seat_reservations set resolution = 'expired', resolved_at = now() where checkout_session_id = 'cs_f37';
  perform tests.check('F37 M6: the seat is free again', public.claim_founding_seat(other) = 'founding');
  perform tests.check('F37 M6: and the member can start a new checkout', public.claim_plan_checkout(u, null) is not null);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- M7
-- ---------------------------------------------------------------------------------------------------
insert into public.organizer_claims (id, event_id, claimant_email, claimant_name, claimant_role, official_domain, domain_matches_event, status) values
  ('f0377000-0000-0000-0000-000000000001', 'f0371000-0000-0000-0000-000000000001', 'x@Stranger.example', 'X', 'Host', 'stranger.example', false, 'pending'),
  ('f0377000-0000-0000-0000-000000000002', 'f0371000-0000-0000-0000-000000000002', 'x@stranger.example', 'X', 'Host', 'tedxf37.example', false, 'pending'),
  ('f0377000-0000-0000-0000-000000000003', 'f0371000-0000-0000-0000-000000000003', 'x@tedxf37.example', 'X', 'Host', 'tedxf37.example', true, 'pending');

-- ---------------------------------------------------------------------------------------------------
-- The migration, a second time
-- ---------------------------------------------------------------------------------------------------
\ir ../supabase/migrations/0037_fable_audit_fixes.sql

select tests.check('F37 M7: the claimant''s own domain is taken off a waiting claim that does not match',
  (select official_domain is null from public.organizer_claims where id = 'f0377000-0000-0000-0000-000000000001'));
select tests.check('F37 M7: a real event domain and a match are left alone',
  (select count(*) = 2 from public.organizer_claims where id::text like 'f0377000-%' and official_domain = 'tedxf37.example'));
select tests.check('F37: a pause survives running the migration again', (tests.m('f0370000-0000-0000-0000-000000000001')).paused_until = (select until_at from f37));

-- ---------------------------------------------------------------------------------------------------
-- L4
-- ---------------------------------------------------------------------------------------------------
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000006');
select tests.check('F37 L4: ten reports go through',
  (select count(public.report_event('f0371000-0000-0000-0000-000000000001', 'outdated', null, 'n' || n)) from generate_series(1, 10) n) = 10);
select tests.expect_error('F37 L4: the eleventh does not', $q$select public.report_event('f0371000-0000-0000-0000-000000000001', 'tip')$q$, 'REPORT_RATE_LIMIT');
select tests.expect_error('F37 L4: a member cannot insert a report directly',
  $q$insert into public.event_reports (event_id, user_id, kind) values ('f0371000-0000-0000-0000-000000000001', 'f0370000-0000-0000-0000-000000000006', 'tip')$q$, 'row-level security');
update public.event_reports set created_at = now() - interval '2 days';
select tests.expect_error('F37 L4: or move reports out of the day that is counted', $q$select public.report_event('f0371000-0000-0000-0000-000000000001', 'tip')$q$, 'REPORT_RATE_LIMIT');
select tests.check('F37 L4: a member still reads their own reports', (select count(*) from public.event_reports) = 10);
select tests.login('f0370000-0000-0000-0000-000000000002');
select tests.check('F37 L4: the cap is per member', public.report_event('f0371000-0000-0000-0000-000000000001', 'tip') is not null);
reset role;
update public.event_reports set created_at = now() - interval '25 hours' where user_id = 'f0370000-0000-0000-0000-000000000006';
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000006');
select tests.check('F37 L4: a day later the member can report again', public.report_event('f0371000-0000-0000-0000-000000000001', 'tip') is not null);
reset role;
update public.user_roles set access = 'paused' where user_id = 'f0370000-0000-0000-0000-000000000002';
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000002');
select tests.expect_error('F37 L4: a paused account cannot report', $q$select public.report_event('f0371000-0000-0000-0000-000000000001', 'tip')$q$, 'active account required');
reset role;
update public.user_roles set access = 'removed' where user_id = 'f0370000-0000-0000-0000-000000000002';
set local role authenticated;
select tests.expect_error('F37 L4: nor a removed one', $q$select public.report_event('f0371000-0000-0000-0000-000000000001', 'tip')$q$, 'active account required');
select tests.login('f0370000-0000-0000-0000-000000000003');
select tests.check('F37 L4: a curator sees and settles reports', (select count(*) from public.event_reports where user_id = 'f0370000-0000-0000-0000-000000000006') = 11);
select tests.logout();
reset role;

-- ---------------------------------------------------------------------------------------------------
-- L5
-- ---------------------------------------------------------------------------------------------------
insert into public.talks (id, user_id, title) values
  ('f0375000-0000-0000-0000-000000000001', 'f0370000-0000-0000-0000-000000000001', 'Talk'), ('f0375000-0000-0000-0000-000000000008', 'f0370000-0000-0000-0000-000000000008', 'Talk');
insert into public.applications (id, user_id, talk_id, event_id, status, answers, readiness, readiness_passed, readiness_checked_at) values
  ('f0376000-0000-0000-0000-000000000001', 'f0370000-0000-0000-0000-000000000001', 'f0375000-0000-0000-0000-000000000001', 'f0371000-0000-0000-0000-000000000005', 'ready', '{"q":"a"}', '{"score":9}', true, now()),
  ('f0376000-0000-0000-0000-000000000008', 'f0370000-0000-0000-0000-000000000008', 'f0375000-0000-0000-0000-000000000008', 'f0371000-0000-0000-0000-000000000005', 'drafting', '{"q":"b"}', '{"score":4}', false, now());
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000003');
select public.merge_events('f0371000-0000-0000-0000-000000000004', 'f0371000-0000-0000-0000-000000000005');
select tests.logout();
reset role;
select tests.check('F37 L5: a merge keeps Ready, the pass and the scores',
  (select event_id = 'f0371000-0000-0000-0000-000000000004' and status = 'ready' and readiness_passed and readiness_checked_at is not null and readiness = '{"score":9}'
    from public.applications where id = 'f0376000-0000-0000-0000-000000000001'));
select tests.check('F37 L5: and the scores of a draft',
  (select event_id = 'f0371000-0000-0000-0000-000000000004' and status = 'drafting' and readiness = '{"score":4}' from public.applications where id = 'f0376000-0000-0000-0000-000000000008'));
select tests.check('F37 L5: the merge does not leave its mark on', coalesce(current_setting('app.merging_events', true), '') <> 'on');
update public.applications set event_id = 'f0371000-0000-0000-0000-000000000006' where id = 'f0376000-0000-0000-0000-000000000001';
select tests.check('F37 L5: a real change of event still resets it, in the same transaction',
  (select status = 'drafting' and not readiness_passed and readiness is null from public.applications where id = 'f0376000-0000-0000-0000-000000000001'));

-- ---------------------------------------------------------------------------------------------------
-- L7
-- ---------------------------------------------------------------------------------------------------
insert into public.talks (id, user_id, title) values ('f0375000-0000-0000-0000-000000000004', 'f0370000-0000-0000-0000-000000000004', 'Talk');
set local role authenticated;
select tests.login('f0370000-0000-0000-0000-000000000004');
select tests.check('F37 L7: a free member may log one application', public.trial_limit_check('f0370000-0000-0000-0000-000000000004', 'application'));
insert into public.applications (user_id, talk_id, event_name_manual, status) values ('f0370000-0000-0000-0000-000000000004', 'f0375000-0000-0000-0000-000000000004', 'TEDxOne', 'applied');
select tests.check('F37 L7: the check says no before the second', not public.trial_limit_check('f0370000-0000-0000-0000-000000000004', 'application'));
select tests.expect_error('F37 L7: and the database refuses it by its code',
  $q$insert into public.applications (user_id, talk_id, event_name_manual, status) values ('f0370000-0000-0000-0000-000000000004', 'f0375000-0000-0000-0000-000000000004', 'TEDxTwo', 'applied')$q$, 'SPARK_APPLICATION_LIMIT');
select tests.logout();
reset role;

-- ---------------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------------
select tests.check('F37: every owner-rights function of 0037 sets search_path', (
  select count(*) = 8 and bool_and(exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))
  from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname in ('public_open_calls_preview', 'upsert_subscription_event',
    'apply_paid_plan', 'mirror_subscription_pause', 'claim_subscription_pause', 'release_pause_claim', 'report_event', 'merge_events')));
select tests.check('F37: server-only functions are closed to the browser roles', not exists (
  select 1 from pg_proc p, unnest(array['anon', 'authenticated']) r where p.pronamespace = 'public'::regnamespace
    and p.proname in ('upsert_subscription_event', 'apply_paid_plan', 'mirror_subscription_pause', 'claim_subscription_pause', 'release_pause_claim')
    and has_function_privilege(r, p.oid, 'execute')));
select tests.check('F37: visitors cannot call the member functions',
  not has_function_privilege('anon', 'public.report_event(uuid, public.report_kind, text, text)', 'execute') and not has_function_privilege('anon', 'public.merge_events(uuid, uuid)', 'execute'));

select name, detail from tests.results where name like 'F37%' and not passed order by name;
select count(*) filter (where passed) as f37_passed, count(*) filter (where not passed) as f37_failed from tests.results where name like 'F37%';
do $$ begin
  if exists (select 1 from tests.results where name like 'F37%' and not passed) then
    raise exception 'Fable 0037 checks failed: %', (select string_agg(name, ', ') from tests.results where name like 'F37%' and not passed);
  end if;
  if (select count(*) from tests.results where name like 'F37%') < 82 then
    raise exception 'Fable 0037 checks did not all run: % of at least 82', (select count(*) from tests.results where name like 'F37%');
  end if;
end $$;
rollback;
