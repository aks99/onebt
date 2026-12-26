-- Migration 0038, the database part of the Fable 5.2 Max audit, Phase 1 and Phase 2.
--   P1-H1  a pause and a six- or twelve-month renewal
--   P2-H1  "Tell me when it opens"
--   P2-M1  parking and reopening an application
--   P2-M3  the event date of an accepted application reaches the talk;  P2-L5  a corrected outcome is taken back
--   P2-M4  practice progress and claims follow the words into a new version
--   P2-M5  the sheet does not undo a curator or an approved organizer update
--   P2-M6  a returned review is announced once
--   P2-M7  this month's allowances, for the plan the member has now
--   P2-M8  the ceiling
--   P2-L1  one piece of work is one session
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

create or replace function tests.sub38(p_id text, p_user uuid, p_period text, p_end timestamptz, p_paused timestamptz default null, p_status text default 'active', p_extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_f38', 'status', p_status,
    'plan', 'founding', 'billing_period', p_period, 'founding_price', true, 'price_id', 'price_f38',
    'amount_cents', case p_period when 'monthly' then 1700 when 'six_month' then 7700 else 14700 end,
    'current_period_end', p_end, 'paused_until', p_paused, 'observed_at', clock_timestamp()) || p_extra
$$;
create or replace function tests.m38(p_user uuid) returns public.memberships
language sql as $$ select * from public.memberships where user_id = p_user $$;
create or replace function tests.u38(n int) returns uuid language sql as $$ select ('f0380000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;

insert into auth.users (id, email) select tests.u38(n), 'f38-' || n || '@test.local' from generate_series(1, 16) n;
update public.user_roles set role = 'curator' where user_id = tests.u38(3);
update public.memberships set trial_ends_at = now() - interval '1 day' where user_id::text like 'f0380000-%';

-- ---------------------------------------------------------------------------------------------------
-- P1-H1
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := tests.u38(1); v uuid := tests.u38(2); w uuid := tests.u38(4); x uuid := tests.u38(5); y uuid := tests.u38(6);
  ends timestamptz := now() + interval '10 days';
  back timestamptz := now() + interval '1 month';
  r jsonb;
begin
  -- The request is refused: twelve months, six months, and a renewal just outside the pause.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends));
  r := public.claim_subscription_pause(u, 'sub_f38_year', back);
  perform tests.check('F38 P1-H1: a pause over a twelve-month renewal is refused, with the day', r->>'status' = 'RENEWAL_IN_PAUSE' and (r->>'renews_at')::timestamptz = ends);
  perform tests.check('F38 P1-H1: a refused pause holds nothing back', (tests.m38(u)).pause_claimed_at is null and (tests.m38(u)).last_paused_at is null);
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_half', v, 'six_month', ends));
  perform tests.check('F38 P1-H1: a pause over a six-month renewal is refused', public.claim_subscription_pause(v, 'sub_f38_half', back)->>'status' = 'RENEWAL_IN_PAUSE');
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_half', v, 'six_month', back + interval '12 hours'));
  perform tests.check('F38 P1-H1: a renewal within a day of the end of the pause is refused too', public.claim_subscription_pause(v, 'sub_f38_half', back)->>'status' = 'RENEWAL_IN_PAUSE');
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_half', v, 'six_month', now() + interval '5 months'));
  perform tests.check('F38 P1-H1: a prepaid plan can pause when it ends well before the renewal', public.claim_subscription_pause(v, 'sub_f38_half', now() + interval '3 months')->>'status' = 'ok');
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_month', w, 'monthly', ends));
  perform tests.check('F38 P1-H1: a monthly plan pauses over its renewal as before', public.claim_subscription_pause(w, 'sub_f38_month', back)->>'status' = 'ok');

  -- A pause put on in the Stripe dashboard over a twelve-month renewal: the voided year does not extend the plan.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends, back));
  perform tests.check('F38 P1-H1: the pause itself changes no date', (tests.m38(u)).plan_ends_at = ends and (tests.m38(u)).paused_until = back);
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends + interval '1 year', back));
  perform tests.check('F38 P1-H1: a renewal voided by the pause does not extend the plan', (tests.m38(u)).plan_ends_at = ends);
  perform tests.check('F38 P1-H1: nor what counts as paid', (select paid_through = ends and covered_until = ends and unpaid_period_end = ends + interval '1 year' from public.subscriptions where id = 'sub_f38_year'));
  perform tests.check('F38 P1-H1: it is written down for the team, once', (select count(*) = 1 from public.audit_log where action = 'billing.renewal_not_charged' and resource_id = 'sub_f38_year'));
  -- The pause ends. Every later reading of the same period still gives nothing.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends + interval '1 year', null));
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends + interval '1 year', null));
  perform tests.check('F38 P1-H1: the end of the pause does not hand the year over either', (tests.m38(u)).plan_ends_at = ends and (tests.m38(u)).paused_until is null);
  perform tests.check('F38 P1-H1: what was paid for is kept', public.has_member_access(u));
  update public.memberships set plan_ends_at = now() - interval '1 minute' where user_id = u;
  perform tests.check('F38 P1-H1: once it is used up, so is the access', not public.has_member_access(u) and not public.has_paid_plan(u));
  update public.memberships set plan_ends_at = ends where user_id = u;
  -- An old, small or unrelated payment does not settle it. A real one does.
  insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_f38_old', u, 'sub_f38_year', 14700, 'paid', ends - interval '1 year');
  insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_f38_void', u, 'sub_f38_year', 0, 'void', null);
  insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_f38_small', u, 'sub_f38_year', 1700, 'paid', ends + interval '1 hour');
  perform tests.check('F38 P1-H1: an earlier, a voided or a small payment settles nothing', (tests.m38(u)).plan_ends_at = ends);
  insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_f38_real', u, 'sub_f38_year', 14700, 'paid', ends + interval '2 hours');
  perform tests.check('F38 P1-H1: the payment for the period does', (tests.m38(u)).plan_ends_at = ends + interval '1 year' and (select unpaid_period_end is null and paid_through = ends + interval '1 year' from public.subscriptions where id = 'sub_f38_year'));
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_year', u, 'twelve_month', ends + interval '1 year', null));
  perform tests.check('F38 P1-H1: and the next reading agrees', (tests.m38(u)).plan_ends_at = ends + interval '1 year');

  -- Monthly, paused, then changed to twelve months while paused: that invoice is voided too.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_switch', x, 'monthly', ends, back));
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_switch', x, 'twelve_month', now() + interval '1 year', back));
  perform tests.check('F38 P1-H1: a change to twelve months during a pause gives no free year', (tests.m38(x)).plan_ends_at = ends);
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_switch', x, 'twelve_month', now() + interval '1 year', null));
  perform tests.check('F38 P1-H1: not after resuming either', (tests.m38(x)).plan_ends_at = ends);
  -- The renewal after that is charged as usual.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_switch', x, 'twelve_month', now() + interval '2 years', null));
  perform tests.check('F38 P1-H1: the next, charged renewal counts in full', (tests.m38(x)).plan_ends_at = now() + interval '2 years' and (select unpaid_period_end is null from public.subscriptions where id = 'sub_f38_switch'));

  -- Without a pause nothing changed, for a renewal and for a change of plan.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_plain', y, 'monthly', ends));
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_plain', y, 'six_month', now() + interval '6 months'));
  perform tests.check('F38 P1-H1: a change of plan without a pause counts at once', (tests.m38(y)).plan_ends_at = now() + interval '6 months');
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_plain', y, 'six_month', now() + interval '12 months'));
  perform tests.check('F38 P1-H1: so does an ordinary six-month renewal', (tests.m38(y)).plan_ends_at = now() + interval '12 months');
  -- A pause that was over before the renewal.
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_plain', y, 'six_month', now() + interval '12 months', now() + interval '1 month'));
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_plain', y, 'six_month', now() + interval '18 months', null, 'active', jsonb_build_object('observed_at', now() + interval '12 months')));
  perform tests.check('F38 P1-H1: a renewal long after the pause counts', (tests.m38(y)).plan_ends_at = now() + interval '18 months');
end $$;
-- The payment is reported before the subscription is: never marked as unpaid.
do $$
declare z uuid := tests.u38(7); ends timestamptz := now() - interval '2 hours';
begin
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_order', z, 'six_month', ends, now() + interval '5 days'));
  insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_f38_order', z, 'sub_f38_order', 7700, 'paid', now() - interval '1 hour');
  perform public.project_subscription_snapshot(tests.sub38('sub_f38_order', z, 'six_month', ends + interval '6 months', now() + interval '5 days'));
  perform tests.check('F38 P1-H1: a renewal that was paid counts, whatever the order of the news', (tests.m38(z)).plan_ends_at = ends + interval '6 months');
end $$;

-- ---------------------------------------------------------------------------------------------------
-- P2-H1
-- ---------------------------------------------------------------------------------------------------
do $$ begin
  -- Two members with a plan, one on the free plan, one paused, one with reminder emails off.
  update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '1 month', paused_until = null, last_paused_at = null where user_id in (tests.u38(8), tests.u38(9), tests.u38(11), tests.u38(12));
  update public.memberships set paused_until = now() + interval '10 days' where user_id = tests.u38(11);
  update public.profiles set deadline_reminders = false where user_id = tests.u38(12);
end $$;
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, curator_verified, last_verified_at) values
  ('f0381000-0000-0000-0000-000000000001', 'tedx-f38-1', 'TEDxF38 Closed', 'f38 1', 'Leeds', 'GB', current_date + 200, 'standard', 'closed', null, true, now()),
  ('f0381000-0000-0000-0000-000000000002', 'tedx-f38-2', 'TEDxF38 Past deadline', 'f38 2', 'Leeds', 'GB', current_date + 200, 'standard', 'open', current_date - 3, true, now()),
  ('f0381000-0000-0000-0000-000000000003', 'tedx-f38-3', 'TEDxF38 Open', 'f38 3', 'Leeds', 'GB', current_date + 200, 'standard', 'open', current_date + 90, true, now());
insert into public.event_watches (user_id, event_id, created_at) select tests.u38(n), 'f0381000-0000-0000-0000-000000000001', now() - interval '3 days' from unnest(array[8, 9, 10, 11, 12]) n;
insert into public.event_watches (user_id, event_id, created_at) values (tests.u38(8), 'f0381000-0000-0000-0000-000000000002', now() - interval '3 days'), (tests.u38(8), 'f0381000-0000-0000-0000-000000000003', now() + interval '1 second');
select tests.check('F38 P2-H1: nobody is told while the call is closed or the deadline has passed', (select count(*) from public.event_open_alerts_due() where user_id::text like 'f038%') = 0);
select tests.login('f0380000-0000-0000-0000-000000000003');
set local role authenticated;
select public.verify_event('f0381000-0000-0000-0000-000000000001', 'open', current_date + 40, null);
reset role;
select tests.logout();
select tests.check('F38 P2-H1: a curator opens the call, and the members who can use it are due',
  (select array_agg(user_id order by user_id) from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000001') = array[tests.u38(8), tests.u38(9)]);
select tests.check('F38 P2-H1: with the event, its deadline and the day it opened', (select event_name = 'TEDxF38 Closed' and deadline = current_date + 40 and opened_on = (now() at time zone 'utc')::date from public.event_open_alerts_due() where user_id = tests.u38(9)));
select tests.check('F38 P2-H1: an event that was open already when it was watched is not news', not exists (select 1 from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000003'));
-- One send per watch: claimed, sent, logged.
do $$
declare d record; t uuid := gen_random_uuid();
begin
  select * into d from public.event_open_alerts_due() where user_id = tests.u38(8);
  perform tests.check('F38 P2-H1: the first run takes the alert', public.claim_member_reminder('event_open', d.watch_id, d.opened_on, d.user_id, t));
  perform tests.check('F38 P2-H1: a second run at the same moment does not', not public.claim_member_reminder('event_open', d.watch_id, d.opened_on, d.user_id, gen_random_uuid()));
  perform tests.check('F38 P2-H1: nor is it due while it is being sent', not exists (select 1 from public.event_open_alerts_due() where user_id = d.user_id));
  perform public.finish_member_reminder('event_open', d.watch_id, d.opened_on, d.user_id, false, t);
  perform tests.check('F38 P2-H1: a failed send is due again', exists (select 1 from public.event_open_alerts_due() where user_id = d.user_id));
  perform public.claim_member_reminder('event_open', d.watch_id, d.opened_on, d.user_id, t);
  perform public.finish_member_reminder('event_open', d.watch_id, d.opened_on, d.user_id, true, t);
  perform tests.check('F38 P2-H1: once sent it is never due again', not exists (select 1 from public.event_open_alerts_due() where user_id = d.user_id));
end $$;
-- Stale and open again within weeks is the same opening. The next year's call is a new one.
update public.events set application_status = 'stale' where id = 'f0381000-0000-0000-0000-000000000001';
update public.events set application_status = 'open' where id = 'f0381000-0000-0000-0000-000000000001';
select tests.check('F38 P2-H1: a call that flickers is told once', not exists (select 1 from public.event_open_alerts_due() where user_id = tests.u38(8)));
update public.member_reminder_log set sent_at = now() - interval '300 days', due_on = current_date - 300 where kind = 'event_open' and user_id = tests.u38(8);
select tests.check('F38 P2-H1: the next call, months later, is told again', exists (select 1 from public.event_open_alerts_due() where user_id = tests.u38(8)));
-- The other ways in: the sheet sync, an organizer claim with a new deadline.
select tests.check('F38 P2-H1: (setup) the past-deadline watch is quiet', not exists (select 1 from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000002'));
insert into public.organizer_claims (id, event_id, claimant_email, claimant_role, proposed_updates) values ('f0382000-0000-0000-0000-000000000001', 'f0381000-0000-0000-0000-000000000002', 'org@f38.test', 'organizer', jsonb_build_object('application_deadline', (current_date + 30)::text));
select public.decide_organizer_claim('f0382000-0000-0000-0000-000000000001', tests.u38(3), 'approved', null) is not null as decided;
select tests.check('F38 P2-H1: a new deadline from the organizer opens the call again', exists (select 1 from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000002' and user_id = tests.u38(8)));
update public.events set application_status = 'closed' where id = 'f0381000-0000-0000-0000-000000000002';
select tests.check('F38 P2-H1: closed before the email went out: nobody is told it is open', not exists (select 1 from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000002'));
select tests.check('F38 P2-H1: (setup) import opens it', public.apply_call_import('call-f38-2', 'f0381000-0000-0000-0000-000000000002', null, '{"application_status": "rolling"}', '{"call_status": "rolling"}', true) = 'ok');
select tests.check('F38 P2-H1: the sheet sync opens it, and the member is due', exists (select 1 from public.event_open_alerts_due() where event_id = 'f0381000-0000-0000-0000-000000000002'));
update public.memberships set paused_until = null where user_id = tests.u38(11);
select tests.check('F38 P2-H1: a member who resumes while it is still open is told then', exists (select 1 from public.event_open_alerts_due() where user_id = tests.u38(11)));
set local role authenticated;
select tests.expect_error('F38 P2-H1: members cannot read who is waiting', $q$select * from public.event_open_alerts_due()$q$, 'permission denied');
reset role;

-- ---------------------------------------------------------------------------------------------------
-- P2-M3 and P2-L5
-- ---------------------------------------------------------------------------------------------------
insert into public.talks (id, user_id, title, stage) values ('f0383000-0000-0000-0000-000000000001', tests.u38(8), 'F38 talk', 'apply'), ('f0383000-0000-0000-0000-000000000002', tests.u38(9), 'F38 other', 'position');
insert into public.applications (id, user_id, talk_id, event_id, status, applied_at) values
  ('f0384000-0000-0000-0000-000000000001', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'f0381000-0000-0000-0000-000000000003', 'applied', current_date - 20);
insert into public.applications (id, user_id, talk_id, event_name_manual, status, applied_at) values
  ('f0384000-0000-0000-0000-000000000002', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'TEDxTyped', 'applied', current_date - 20);
create or replace function tests.t38() returns public.talks language sql as $$ select * from public.talks where id = 'f0383000-0000-0000-0000-000000000001' $$;
select tests.login('f0380000-0000-0000-0000-000000000008');
set local role authenticated;
update public.applications set status = 'accepted' where id = 'f0384000-0000-0000-0000-000000000001';
select tests.check('F38 P2-M3: accepted on the board, with no date yet', (tests.t38()).event_id = 'f0381000-0000-0000-0000-000000000003' and (tests.t38()).event_date is null and (tests.t38()).stage = 'write');
update public.applications set event_date = current_date + 50 where id = 'f0384000-0000-0000-0000-000000000001';
select tests.check('F38 P2-M3: the date added later reaches the talk', (tests.t38()).event_date = current_date + 50);
update public.applications set event_date = current_date + 60 where id = 'f0384000-0000-0000-0000-000000000001';
select tests.check('F38 P2-M3: so does a date that moves', (tests.t38()).event_date = current_date + 60);
update public.applications set event_date = current_date + 5 where id = 'f0384000-0000-0000-0000-000000000002';
select tests.check('F38 P2-M3: the date of an application that is not accepted does not', (tests.t38()).event_date = current_date + 60);
select public.set_talk_event_date('f0383000-0000-0000-0000-000000000001', current_date + 70);
select tests.check('F38 P2-M3: set on the Journey page, both agree', (tests.t38()).event_date = current_date + 70 and (select event_date = current_date + 70 from public.applications where id = 'f0384000-0000-0000-0000-000000000001'));
select public.set_talk_event_date('f0383000-0000-0000-0000-000000000001', null);
select tests.check('F38 P2-M3: and it can be cleared', (tests.t38()).event_date is null and (select event_date is null from public.applications where id = 'f0384000-0000-0000-0000-000000000001'));
select tests.expect_error('F38 P2-M3: not on another member''s talk', $q$select public.set_talk_event_date('f0383000-0000-0000-0000-000000000002', current_date)$q$, 'NOT_FOUND');
select tests.expect_error('F38 P2-M3: not a date in another century', $q$select public.set_talk_event_date('f0383000-0000-0000-0000-000000000001', '0202-01-01')$q$, 'INVALID_DATE');
select tests.check('F38 P2-L5: (setup) the acceptance is a milestone', exists (select 1 from public.milestones where key = 'acceptance_logged'));
update public.applications set status = 'declined', outcome = 'declined' where id = 'f0384000-0000-0000-0000-000000000001';
select tests.check('F38 P2-L5: a wrong "Accepted" is taken back: event, date, stage and milestone', (tests.t38()).event_id is null and (tests.t38()).event_date is null and (tests.t38()).stage = 'apply'
  and not exists (select 1 from public.milestones where key = 'acceptance_logged'));
update public.applications set status = 'accepted', outcome = 'accepted' where id = 'f0384000-0000-0000-0000-000000000002';
select tests.check('F38 P2-L5: accepted for an event typed by hand', (tests.t38()).event_name_manual = 'TEDxTyped' and (tests.t38()).event_date = current_date + 5);
update public.applications set status = 'accepted', outcome = 'accepted' where id = 'f0384000-0000-0000-0000-000000000001';
update public.applications set status = 'withdrawn', outcome = 'withdrawn' where id = 'f0384000-0000-0000-0000-000000000001';
select tests.check('F38 P2-L5: the acceptance underneath comes back, with its milestone', (tests.t38()).event_name_manual = 'TEDxTyped' and (tests.t38()).event_date = current_date + 5 and (tests.t38()).event_id is null and exists (select 1 from public.milestones where key = 'acceptance_logged'));
select tests.expect_error('F38 P2-L5: the notes behind this are not readable by members', $q$select * from public.application_acceptances$q$, 'permission denied');
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- P2-M1
-- ---------------------------------------------------------------------------------------------------
insert into public.applications (id, user_id, talk_id, event_name_manual, status, answers) select ('f0384000-0000-0000-0000-00000000001' || n)::uuid, tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'TEDxPark ' || n, 'drafting', '{"bio": "words"}' from generate_series(1, 5) n;
update public.applications set readiness_passed = true, readiness = '{"scores": []}', readiness_checked_at = now(), status = 'ready' where id = 'f0384000-0000-0000-0000-000000000011';
select tests.login('f0380000-0000-0000-0000-000000000008');
set local role authenticated;
select tests.expect_error('F38 P2-M1: five drafts are the limit', $q$insert into public.applications (user_id, talk_id, event_name_manual, status) values (tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'TEDxSixth', 'drafting')$q$, 'DRAFT_LIMIT_REACHED');
update public.applications set status = 'withdrawn', outcome = null where id = 'f0384000-0000-0000-0000-000000000011';
insert into public.applications (id, user_id, talk_id, event_name_manual, status) values ('f0384000-0000-0000-0000-000000000016', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'TEDxSixth', 'drafting');
select tests.check('F38 P2-M1: parking one frees its place', (select status = 'drafting' from public.applications where id = 'f0384000-0000-0000-0000-000000000016'));
select tests.expect_error('F38 P2-M1: reopening needs a free place', $q$update public.applications set status = 'drafting' where id = 'f0384000-0000-0000-0000-000000000011'$q$, 'DRAFT_LIMIT_REACHED');
update public.applications set status = 'withdrawn' where id = 'f0384000-0000-0000-0000-000000000016';
update public.applications set status = 'drafting', outcome = null, outcome_at = null, outcome_reason = null where id = 'f0384000-0000-0000-0000-000000000011' and status = 'withdrawn';
select tests.check('F38 P2-M1: a member can reopen one that had passed, and it is checked again', (select status = 'drafting' and not readiness_passed and readiness is null and answers->>'bio' = 'words' from public.applications where id = 'f0384000-0000-0000-0000-000000000011'));
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- P2-M4
-- ---------------------------------------------------------------------------------------------------
insert into public.idea_briefs (id, user_id, talk_id, version, answers, is_draft) values ('f0385000-0000-0000-0000-000000000001', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 1, jsonb_build_object('a', repeat('word ', 120)), false);
insert into public.outlines (id, user_id, talk_id, structure_template, brief_id) values ('f0385000-0000-0000-0000-000000000002', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'ted_four_beat', 'f0385000-0000-0000-0000-000000000001');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status, source) values ('f0385000-0000-0000-0000-000000000003', tests.u38(8), 'f0385000-0000-0000-0000-000000000002', 1, '{"sections": []}', 'final', 'user');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values ('f0385000-0000-0000-0000-000000000004', tests.u38(8), 'f0383000-0000-0000-0000-000000000001', 'f0385000-0000-0000-0000-000000000003');
create or replace function tests.v38(n int, p_doc jsonb) returns uuid language sql as $$
  insert into public.script_versions (id, user_id, script_id, version, doc, source) values (('f0386000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, tests.u38(8), 'f0385000-0000-0000-0000-000000000004', n, p_doc, 'user') returning id $$;
create or replace function tests.beats38(variadic p text[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('order', i, 'section_id', 's1', 'text', t, 'first_words', split_part(t, ' ', 1), 'purpose', 'idea', 'target_seconds', 5) order by i) from unnest(p) with ordinality x(t, i) $$;
select tests.login('f0380000-0000-0000-0000-000000000008');
select tests.v38(1, '{"sections": [{"id": "s1", "text": "One line stays.  Another line changes. In 2019, 40% of adults said so."}, {"id": "s2", "text": "My grandmother kept bees."}]}') is not null as v1;
update public.scripts set locked_version_id = 'f0386000-0000-0000-0000-000000000001' where id = 'f0385000-0000-0000-0000-000000000004';
set local role authenticated;
select tests.check('F38 P2-M4: the first map', public.build_beat_map('f0386000-0000-0000-0000-000000000001', tests.beats38('One line stays.', 'Another line changes.', 'In 2019, 40% of adults said so.', 'My grandmother kept bees.')) = 4);
select public.record_drill_result(id, 'hit') is not null from public.beat_map('f0383000-0000-0000-0000-000000000001') where text = 'One line stays.';
select public.update_beat(id, 'ONE', 'pause here') is null from public.beat_map('f0383000-0000-0000-0000-000000000001') where text = 'One line stays.';
insert into public.claims (user_id, script_version_id, section_id, text, claim_type, risk) values
  (tests.u38(8), 'f0386000-0000-0000-0000-000000000001', 's1', 'in 2019, 40% of adults said so', 'number', 'high'),
  (tests.u38(8), 'f0386000-0000-0000-0000-000000000001', 's1', 'Another line changes', 'other', 'low'),
  (tests.u38(8), 'f0386000-0000-0000-0000-000000000001', 's2', 'The speaker''s grandmother was a beekeeper', 'firsthand', 'low');
update public.claims set status = 'source_added', source_url = 'https://example.org/study', note = 'checked by hand' where text like 'in 2019%';
reset role;
select tests.v38(2, '{"sections": [{"id": "s1", "text": "One line stays. A changed line is here. In 2019, 40% of adults said so."}, {"id": "s2", "text": "My grandmother kept bees."}]}') is not null as v2;
select tests.check('F38 P2-M4: the claims that still apply come along, with source and note', (select count(*) = 2 and count(*) filter (where source_url = 'https://example.org/study' and note = 'checked by hand' and status = 'source_added' and reviewed_at is not null) = 1
  from public.claims where script_version_id = 'f0386000-0000-0000-0000-000000000002'));
select tests.check('F38 P2-M4: a claim in other words stays while its section is unchanged', exists (select 1 from public.claims where script_version_id = 'f0386000-0000-0000-0000-000000000002' and text like '%beekeeper'));
select tests.check('F38 P2-M4: a claim that was cut does not', not exists (select 1 from public.claims where script_version_id = 'f0386000-0000-0000-0000-000000000002' and text like 'Another%'));
select tests.v38(3, '{"sections": [{"id": "s1", "text": "Another line changes. In 2019, 40% of adults said so, and 140% did not."}, {"id": "s2", "text": "My grandmother kept wasps."}]}') is not null as v3;
select tests.check('F38 P2-M4: a restored line brings its claim back, and each claim comes once', (select array_agg(text order by text) from public.claims where script_version_id = 'f0386000-0000-0000-0000-000000000003') = array['Another line changes', 'in 2019, 40% of adults said so']);
update public.scripts set locked_version_id = 'f0386000-0000-0000-0000-000000000002' where id = 'f0385000-0000-0000-0000-000000000004';
set local role authenticated;
select tests.check('F38 P2-M4: a map for the new version', public.build_beat_map('f0386000-0000-0000-0000-000000000002', tests.beats38('One line stays.', 'A changed line is here.', 'In 2019, 40% of adults said so.', 'My grandmother kept bees.')) = 4);
select tests.check('F38 P2-M4: an unchanged line keeps its practice, cue and note', (select hits = 1 and state <> 'new' and first_words = 'ONE' and stage_note = 'pause here' from public.beat_map('f0383000-0000-0000-0000-000000000001') where text = 'One line stays.'));
select tests.check('F38 P2-M4: a changed line starts new', (select hits = 0 and state = 'new' from public.beat_map('f0383000-0000-0000-0000-000000000001') where text like 'A changed%'));
select tests.check('F38 P2-M4: building it again loses nothing', public.build_beat_map('f0386000-0000-0000-0000-000000000002', tests.beats38('One line stays.', 'A changed line is here.', 'In 2019, 40% of adults said so.', 'My grandmother kept bees.')) = 4
  and (select hits = 1 and first_words = 'ONE' from public.beat_map('f0383000-0000-0000-0000-000000000001') where text = 'One line stays.'));
reset role;
-- Near the cap on stored claims: spare copies go, the save never fails.
insert into public.script_versions (id, user_id, script_id, version, doc, source) values ('f0386000-0000-0000-0000-000000000090', tests.u38(8), 'f0385000-0000-0000-0000-000000000004', 90, '{"sections": []}', 'user');
alter table public.claims disable trigger member_row_limit;
insert into public.claims (user_id, script_version_id, text) select tests.u38(8), 'f0386000-0000-0000-0000-000000000090', 'filler number ' || n from generate_series(1, 4995) n;
alter table public.claims enable trigger member_row_limit;
select tests.check('F38 P2-M4: a member at the cap can still save a new version', tests.v38(91, '{"sections": [{"id": "s1", "text": "In 2019, 40% of adults said so."}]}') is not null);
delete from public.claims where text like 'filler%';
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- P2-M5
-- ---------------------------------------------------------------------------------------------------
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, form_url, deadline_raw, curator_verified, last_verified_at, status_seen_at) values
  ('f0381000-0000-0000-0000-000000000005', 'tedx-f38-5', 'TEDxF38 Sheet', 'f38 5', 'Leeds', 'GB', current_date + 200, 'standard', 'open', current_date + 20, 'https://old.test/form', 'in three weeks', true, now() - interval '60 days', now() - interval '60 days');
select public.apply_call_import('call-f38-5', 'f0381000-0000-0000-0000-000000000005', null, '{}', jsonb_build_object('call_status', 'open', 'deadline', current_date + 20, 'application_form_url', 'https://old.test/form'), true) = 'ok' as call_in;
create or replace function tests.e38() returns public.events language sql as $$ select * from public.events where id = 'f0381000-0000-0000-0000-000000000005' $$;
insert into public.organizer_claims (id, event_id, claimant_email, claimant_role, proposed_updates) values ('f0382000-0000-0000-0000-000000000005', 'f0381000-0000-0000-0000-000000000005', 'org@f38.test', 'organizer',
  jsonb_build_object('call_status', 'open', 'application_deadline', (current_date + 33)::text, 'application_url', 'https://new.test/form'));
select public.decide_organizer_claim('f0382000-0000-0000-0000-000000000005', tests.u38(3), 'approved', null) is not null as decided;
select tests.check('F38 P2-M5: an approved update is applied and remembered, field by field', (tests.e38()).application_deadline = current_date + 33 and (tests.e38()).form_url = 'https://new.test/form'
  and (tests.e38()).curated_overrides->'application_deadline'->>'value' = (current_date + 33)::text and (tests.e38()).curated_overrides->'form_url'->>'by' = 'organizer');
select tests.check('F38 P2-M5: a status that was the same already is not marked', not (tests.e38()).curated_overrides ? 'application_status');
select tests.check('F38 P2-M5: the old wording of the deadline is gone and the day it was checked is today', (tests.e38()).deadline_raw is null and (tests.e38()).last_verified_at = now() and (tests.e38()).status_seen_at = now());
select public.mark_stale_calls() is not null as stale_run;
select tests.check('F38 P2-M5: the sync that follows does not call it stale', (tests.e38()).application_status = 'open');
-- The sheet catches up: followed again. (The import sends the deadline it found on the sheet.)
select public.apply_call_import('call-f38-5', 'f0381000-0000-0000-0000-000000000005', null, '{}', jsonb_build_object('deadline', current_date + 33), false) = 'ok' as caught_up;
select tests.check('F38 P2-M5: once the sheet agrees, that field follows the sheet again', not (tests.e38()).curated_overrides ? 'application_deadline' and (tests.e38()).curated_overrides ? 'form_url');
-- A curator's own check is remembered the same way.
select tests.login('f0380000-0000-0000-0000-000000000003');
set local role authenticated;
select public.verify_event('f0381000-0000-0000-0000-000000000005', 'closed', null, null);
reset role;
select tests.logout();
select tests.check('F38 P2-M5: a call a curator closed is remembered', (tests.e38()).curated_overrides->'application_status'->>'by' = 'curator' and (tests.e38()).application_status = 'closed');
-- A new sheet value waits for a person. Refused, it is remembered. Accepted, it takes over.
insert into public.crawler_runs (id, kind) values ('f0387000-0000-0000-0000-000000000001', 'google_sheet');
insert into public.import_diffs (run_id, entity, record_key, field, before, after, call_before, event_id, status) values
  ('f0387000-0000-0000-0000-000000000001', 'call', 'call-f38-5', 'application_form_url', '"https://new.test/form"', '"https://third.test/form"', '["https://old.test/form"]', 'f0381000-0000-0000-0000-000000000005', 'pending'),
  ('f0387000-0000-0000-0000-000000000001', 'call', 'call-f38-5', 'call_status', '"closed"', '"rolling"', '["open"]', 'f0381000-0000-0000-0000-000000000005', 'pending');
select tests.check('F38 P2-M5: a refused sheet value is remembered and changes nothing', public.decide_import_diff((select max(id) from public.import_diffs where field = 'application_form_url' and record_key = 'call-f38-5'), false, tests.u38(3)) = 'ok'
  and (tests.e38()).form_url = 'https://new.test/form' and (tests.e38()).curated_overrides->'form_url'->>'sheet' = 'https://third.test/form');
select tests.check('F38 P2-M5: an accepted one takes the place of what was set', public.decide_import_diff((select max(id) from public.import_diffs where field = 'call_status' and record_key = 'call-f38-5'), true, tests.u38(3)) = 'ok'
  and (tests.e38()).application_status = 'rolling' and not (tests.e38()).curated_overrides ? 'application_status');

-- ---------------------------------------------------------------------------------------------------
-- P2-M6
-- ---------------------------------------------------------------------------------------------------
insert into public.addon_purchases (id, user_id, kind, amount_cents, stripe_payment_intent_id) values ('f0388000-0000-0000-0000-000000000001', tests.u38(9), 'application_review', 49700, 'pi_f38');
insert into public.reviews (id, user_id, purchase_id, kind, status, due_at, submission_text) values ('f0388000-0000-0000-0000-000000000002', tests.u38(9), 'f0388000-0000-0000-0000-000000000001', 'application_review', 'in_progress', current_date + 3, 'Please read this.');
select tests.check('F38 P2-M6: nothing is due before the review is returned', not exists (select 1 from public.review_ready_notices_due() where review_id = 'f0388000-0000-0000-0000-000000000002'));
select public.fulfill_review('f0388000-0000-0000-0000-000000000002', tests.u38(3), '{"next_step": "send it"}', null) is not null as returned;
select tests.check('F38 P2-M6: returned and not announced yet: due', (select user_id = tests.u38(9) and kind = 'application_review' from public.review_ready_notices_due() where review_id = 'f0388000-0000-0000-0000-000000000002'));
do $$ declare t uuid := gen_random_uuid(); d date := (now() at time zone 'utc')::date; begin
  perform tests.check('F38 P2-M6: one sender takes it', public.claim_member_reminder('review_ready', 'f0388000-0000-0000-0000-000000000002', d, tests.u38(9), t) and not public.claim_member_reminder('review_ready', 'f0388000-0000-0000-0000-000000000002', d, tests.u38(9), gen_random_uuid()));
  perform public.finish_member_reminder('review_ready', 'f0388000-0000-0000-0000-000000000002', d, tests.u38(9), true, t);
end $$;
select tests.check('F38 P2-M6: and it is announced once', not exists (select 1 from public.review_ready_notices_due() where review_id = 'f0388000-0000-0000-0000-000000000002'));
select tests.login('f0380000-0000-0000-0000-000000000008');
set local role authenticated;
select public.mark_review_opened('f0388000-0000-0000-0000-000000000002');
reset role;
select tests.check('F38 P2-M6: another member cannot mark it read', (select opened_at is null from public.reviews where id = 'f0388000-0000-0000-0000-000000000002'));
select tests.login('f0380000-0000-0000-0000-000000000009');
set local role authenticated;
select public.mark_review_opened('f0388000-0000-0000-0000-000000000002');
reset role;
select tests.logout();
select tests.check('F38 P2-M6: its owner can', (select opened_at is not null from public.reviews where id = 'f0388000-0000-0000-0000-000000000002'));

-- ---------------------------------------------------------------------------------------------------
-- P2-M7 and P2-M8
-- ---------------------------------------------------------------------------------------------------
-- The row still says what the trial allowed, and the last row is last month's.
update public.memberships set trial_ends_at = now() - interval '1 hour' where user_id = tests.u38(10);
delete from public.allowances where user_id in (tests.u38(10), tests.u38(9));
insert into public.allowances (user_id, period_start, idea_batches_allowed, idea_batches_used, tailored_applications_allowed, resets_at) values (tests.u38(10), date_trunc('month', now() at time zone 'utc')::date, 10, 1, 15, now() + interval '9 days');
insert into public.allowances (user_id, period_start, editing_passes_allowed, editing_passes_used, resets_at) values (tests.u38(9), (date_trunc('month', now() at time zone 'utc') - interval '1 month')::date, 30, 30, now() - interval '9 days');
insert into public.talks (id, user_id, title) values ('f0383000-0000-0000-0000-000000000010', tests.u38(10), 'Free talk');
select tests.check('F38 P2-M7: not signed in, no answer', public.my_allowances() is null);
select tests.login('f0380000-0000-0000-0000-000000000010');
set local role authenticated;
select tests.check('F38 P2-M7: after the trial the free plan is shown: one set, not ten', (a->>'free_plan')::boolean and a->>'idea_batches_allowed' = '1' and a->>'tailored_applications_allowed' = '0' and a->>'idea_batches_used' = '0') from public.my_allowances() a;
reset role;
insert into public.ideas (user_id, talk_id, title_working, throughline, batch_id, created_at) values (tests.u38(10), 'f0383000-0000-0000-0000-000000000010', 'An old idea', 'A line', gen_random_uuid(), now() - interval '70 days');
set local role authenticated;
select tests.check('F38 P2-M7: a set made in an earlier month is still the one set', a->>'idea_batches_used' = '1') from public.my_allowances() a;
reset role;
select tests.login('f0380000-0000-0000-0000-000000000009');
set local role authenticated;
select tests.check('F38 P2-M7: on the first of the month a member sees a full month, not last month''s', not (a->>'free_plan')::boolean and a->>'editing_passes_used' = '0' and a->>'editing_passes_allowed' = '30' and (a->>'period_start')::date = date_trunc('month', now() at time zone 'utc')::date) from public.my_allowances() a;
reset role;
select tests.logout();
select tests.check('F38 P2-M8: the ceiling is above the five allowances and the fair-use limits together',
  public.monthly_credit_ceiling() > (select d.idea_batches * 10 + d.tailored * 15 + d.outlines * 20 + d.drafts * 60 + d.passes * 25 from public.allowance_defaults('regular', false) d) + 60 * 5 + 60 * 10 + 20 * 5 + 60 * 5 + 10 * 10);
select public.settle_credits((public.reserve_credits(tests.u38(9), 'outline', public.monthly_credit_ceiling() - 10, 'f38-fill')).id) is not null as filled;
select tests.expect_error('F38 P2-M8: and it still holds', $q$select public.reserve_ai_usage(tests.u38(9), 'outline', 20, 'f38-over', null, 'outline', null, null, null)$q$, 'COST_CAP_REACHED');

-- ---------------------------------------------------------------------------------------------------
-- P2-L1
-- ---------------------------------------------------------------------------------------------------
create or replace function tests.w38() returns integer language sql as $$ select completed from public.week_commitments where user_id = tests.u38(13) and week_start = public.week_start_of() $$;
select public.record_activity(tests.u38(13), k) is not null from unnest(array['idea_batch', 'idea_scored', 'idea_scored', 'idea_scored', 'idea_scored', 'idea_scored']) k;
select tests.check('F38 P2-L1: one set of ideas is one work session', tests.w38() = 1);
select tests.check('F38 P2-L1: every row is kept, one of them counts', (select count(*) = 6 and count(*) filter (where counts_toward_week) = 1 from public.activity_log where user_id = tests.u38(13)));
select public.record_activity(tests.u38(13), 'brief_saved') is not null from generate_series(1, 4);
select tests.check('F38 P2-L1: saving the brief four times is one more', tests.w38() = 2);
update public.activity_log set created_at = created_at - interval '1 day' where user_id = tests.u38(13) and kind = 'brief_saved';
select public.record_activity(tests.u38(13), 'brief_saved') is not null as next_day;
select tests.check('F38 P2-L1: the same work on another day counts again', tests.w38() = 3);
update public.week_commitments set paused = true where user_id = tests.u38(13);
select public.record_activity(tests.u38(13), 'timed_run') is not null as while_paused;
update public.week_commitments set paused = false where user_id = tests.u38(13);
select public.record_activity(tests.u38(13), 'timed_run') is not null as after_pause;
select tests.check('F38 P2-L1: a paused week counts nothing, and does not use the day up', tests.w38() = 4);

-- ---------------------------------------------------------------------------------------------------
-- Permissions of everything new
-- ---------------------------------------------------------------------------------------------------
select tests.check('F38 every definer function sets search_path', not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')));
select tests.check('F38 not for members: ' || f, not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')) from unnest(array[
  'public.period_was_paid(text, timestamptz, integer)', 'public.note_unpaid_renewal()', 'public.settle_unpaid_renewal()', 'public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz)',
  'public.claim_subscription_pause(uuid, text, timestamptz)', 'public.event_open_alerts_due()', 'public.review_ready_notices_due()', 'public.applications_after_change()', 'public.carry_claims_to_new_version()',
  'public.stamp_call_opened()', 'public.with_override(public.events, text, text, jsonb, text)', 'public.decide_organizer_claim(uuid, uuid, text, text)', 'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean)',
  'public.decide_import_diff(bigint, boolean, uuid)', 'public.record_activity(uuid, text, uuid)', 'public.monthly_credit_ceiling()', 'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'public.reserve_credits(uuid, text, integer, text, uuid)']) f;
select tests.check('F38 for signed-in members only: ' || f, not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute')) from unnest(array[
  'public.my_allowances()', 'public.set_talk_event_date(uuid, date)', 'public.mark_review_opened(uuid)', 'public.build_beat_map(uuid, jsonb)', 'public.verify_event(uuid, public.call_status, date, text)']) f;
select tests.check('F38 the acceptance notes have forced row security and no member grant', (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.application_acceptances'::regclass)
  and not has_table_privilege('authenticated', 'public.application_acceptances', 'select') and not has_table_privilege('anon', 'public.application_acceptances', 'select'));

select name, detail from tests.results where name like 'F38%' and not passed order by name;
select count(*) filter (where passed) as f38_passed, count(*) filter (where not passed) as f38_failed from tests.results where name like 'F38%';
do $$ begin
  if exists (select 1 from tests.results where name like 'F38%' and not passed) then
    raise exception 'Fable 0038 checks failed: %', (select string_agg(name, ', ') from tests.results where name like 'F38%' and not passed);
  end if;
end $$;
rollback;
