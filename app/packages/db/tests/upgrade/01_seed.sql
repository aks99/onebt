-- Upgrade test seed. Loaded on a database that holds migrations 0001 to 0037 only, as the records of people who were
-- already using the product when 0038 and later were deployed. Everything is made with the functions and triggers of that
-- time (never with a later column). The last step snapshots the rows, so the checks can say "this was not touched".
\set ON_ERROR_STOP on
set client_min_messages = warning;
\o /dev/null
create schema if not exists upg;

create function upg.id(p_kind int, p_n int) returns uuid language sql immutable as $$ select ('5eed' || lpad(p_kind::text, 4, '0') || '-0000-0000-0000-' || lpad(p_n::text, 12, '0'))::uuid $$;
create function upg.u(n int) returns uuid language sql immutable as $$ select upg.id(1, n) $$;
create function upg.e(n int) returns uuid language sql immutable as $$ select upg.id(2, n) $$;
create function upg.t(n int) returns uuid language sql immutable as $$ select upg.id(3, n) $$;
-- A subscription as the app reads it from Stripe (the shape of tests.sub38).
create function upg.sub(p_id text, p_user uuid, p_period text, p_end timestamptz, p_paused timestamptz default null, p_status text default 'active') returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_' || p_id, 'status', p_status, 'plan', 'founding',
    'billing_period', p_period, 'founding_price', true, 'price_id', 'price_upg',
    'amount_cents', case p_period when 'monthly' then 1700 when 'six_month' then 7700 else 14700 end,
    'current_period_end', p_end, 'paused_until', p_paused, 'observed_at', clock_timestamp(), 'last_event_created', clock_timestamp())
$$;
create function upg.inv(p_id text, p_user uuid, p_sub text, p_status text, p_cents int, p_paid timestamptz) returns boolean language sql as $$
  select public.record_invoice_event(jsonb_build_object('id', p_id, 'user_id', p_user, 'subscription_id', p_sub, 'status', p_status,
    'amount_paid_cents', p_cents, 'tax_cents', 0, 'paid_at', p_paid, 'last_event_created', clock_timestamp()))
$$;

insert into auth.users (id, email) select upg.u(n), 'upg-' || n || '@test.local' from generate_series(1, 12) n;
update public.user_roles set role = 'curator' where user_id = upg.u(12);
update public.memberships set trial_ends_at = now() - interval '1 day' where user_id::text like '5eed0001-%';
-- Paying members who are not on the free plan, so the plan limits of the free plan do not apply to the seed.
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_started_at = now() - interval '200 days', plan_ends_at = now() + interval '20 days'
  where user_id in (select upg.u(n) from generate_series(1, 11) n where n not in (2, 3, 4, 5, 6, 7));

-- Events: 1 open and verified (accepted by a member, watched), 2 and 3 duplicates of each other (merged by a curator), 4 closed.
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, curator_verified, last_verified_at) values
  (upg.e(1), 'tedx-upg-one', 'TEDxUpgOne', 'upgone', 'Leeds', 'GB', current_date + 150, 'standard', 'open', current_date + 40, true, now()),
  (upg.e(2), 'tedx-upg-keep', 'TEDxUpgKeep', 'upgkeep', 'Bristol', 'GB', current_date + 160, 'standard', 'open', current_date + 45, true, now()),
  (upg.e(3), 'tedx-upg-dup', 'TEDxUpgKeep 2027', 'upgkeep2027', 'Bristol', 'GB', current_date + 160, 'standard', 'unknown', null, false, now()),
  (upg.e(4), 'tedx-upg-closed', 'TEDxUpgClosed', 'upgclosed', 'York', 'GB', current_date + 170, 'standard', 'closed', null, true, now());

-- ===================================================================================================
-- 1. An acceptance made before 0038, whose application was given another date afterwards
-- ===================================================================================================
insert into public.talks (id, user_id, title, stage) values (upg.t(1), upg.u(1), 'Why kitchens teach patience', 'apply');
insert into public.applications (id, user_id, talk_id, event_id, status, applied_at, event_date) values (upg.id(4, 1), upg.u(1), upg.t(1), upg.e(1), 'applied', current_date - 30, current_date + 100);
update public.applications set status = 'accepted', outcome = 'accepted', outcome_at = current_date - 5 where id = upg.id(4, 1);
-- The date moved after acceptance. Before 0038 the talk kept the old one.
update public.applications set event_date = current_date + 120 where id = upg.id(4, 1);
-- A member who watches the open event (0038 stamps the day it opened and tells them once).
insert into public.event_watches (user_id, event_id) values (upg.u(1), upg.e(1));

-- ===================================================================================================
-- 2. A pause on a prepaid plan that was already running, and a renewal that a pause had already made free
-- ===================================================================================================
select public.project_subscription_snapshot(upg.sub('sub_upg_pause', upg.u(2), 'twelve_month', now() + interval '10 days', now() + interval '25 days'));
-- The year the old code gave away: the renewal arrived during the pause and its invoice was voided.
select public.project_subscription_snapshot(upg.sub('sub_upg_free', upg.u(3), 'twelve_month', now() + interval '10 days'));
select upg.inv('in_upg_free_void', upg.u(3), 'sub_upg_free', 'void', 0, null);
select public.project_subscription_snapshot(upg.sub('sub_upg_free', upg.u(3), 'twelve_month', now() + interval '10 days' + interval '1 year'));

-- ===================================================================================================
-- 3. A monthly subscription whose period had already advanced, paid invoices without a period, and invoices without a subscription
-- ===================================================================================================
select public.project_subscription_snapshot(upg.sub('sub_upg_adv', upg.u(4), 'monthly', now() + interval '3 days'));
select upg.inv('in_upg_adv_1', upg.u(4), 'sub_upg_adv', 'paid', 1700, now() - interval '58 days');
select upg.inv('in_upg_adv_2', upg.u(4), 'sub_upg_adv', 'paid', 1700, now() - interval '28 days');
select public.project_subscription_snapshot(upg.sub('sub_upg_adv', upg.u(4), 'monthly', now() + interval '33 days'));
select upg.inv('in_upg_adv_3', upg.u(4), 'sub_upg_adv', 'paid', 1700, now() - interval '1 day');
-- Recorded before the subscription was known: the invoice has no subscription. One member with one subscription, one with two.
select public.project_subscription_snapshot(upg.sub('sub_upg_one', upg.u(5), 'monthly', now() + interval '12 days'));
insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_upg_orphan', upg.u(5), null, 1700, 'paid', now() - interval '18 days');
select public.project_subscription_snapshot(upg.sub('sub_upg_two_a', upg.u(6), 'monthly', now() - interval '40 days', null, 'canceled'));
select public.project_subscription_snapshot(upg.sub('sub_upg_two_b', upg.u(6), 'monthly', now() + interval '9 days'));
insert into public.invoices (id, user_id, subscription_id, amount_paid_cents, status, paid_at) values ('in_upg_orphan_two', upg.u(6), null, 1700, 'paid', now() - interval '45 days');

-- ===================================================================================================
-- 4. An account at its storage limit for applications (100 before 0039)
-- ===================================================================================================
insert into public.talks (id, user_id, title, stage) values (upg.t(4), upg.u(7), 'Slow mornings', 'apply');
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_started_at = now() - interval '90 days', plan_ends_at = now() + interval '20 days' where user_id = upg.u(7);
insert into public.applications (user_id, talk_id, event_name_manual, status, applied_at)
  select upg.u(7), upg.t(4), 'TEDxFull ' || n, 'applied', current_date - 10 from generate_series(1, 100) n;

-- ===================================================================================================
-- 5. An outline, a script and fact-check claims a person has reviewed
-- ===================================================================================================
insert into public.talks (id, user_id, title, stage) values (upg.t(8), upg.u(8), 'The quiet hour', 'write');
insert into public.story_bank (id, user_id, talk_id, title, moment, takeaway) values (upg.id(9, 8), upg.u(8), upg.t(8), 'The empty chair', 'Nobody spoke for a minute.', 'Silence is an answer.');
insert into public.outlines (id, user_id, talk_id, structure_template) values (upg.id(5, 8), upg.u(8), upg.t(8), 'ted_four_beat');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status, source, finalized_at) values
  (upg.id(6, 8), upg.u(8), upg.id(5, 8), 1, '{"sections": [{"id": "s1", "purpose": "Open with the kettle", "talking_points": ["The kettle", "The silence"]}, {"id": "s2", "purpose": "Close", "talking_points": ["What changed"]}]}', 'final', 'user', now() - interval '20 days');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values (upg.id(7, 8), upg.u(8), upg.t(8), upg.id(6, 8));
insert into public.script_versions (id, user_id, script_id, version, doc, source, word_count) values
  (upg.id(8, 81), upg.u(8), upg.id(7, 8), 1, '{"sections": [{"id": "s1", "text": "Studies show that sleep matters. I boil the kettle at six."}, {"id": "s2", "text": "Nine in ten of us feel better after a walk."}]}', 'user', 20),
  (upg.id(8, 82), upg.u(8), upg.id(7, 8), 2, '{"sections": [{"id": "s1", "text": "Studies show that sleep matters. I boil the kettle at six."}, {"id": "s2", "text": "Nine in ten of us feel better after a walk."}]}', 'user', 20);
insert into public.claims (id, user_id, script_version_id, section_id, text, claim_type, risk, status) values
  (upg.id(9, 1), upg.u(8), upg.id(8, 81), 's1', 'Studies show that sleep matters', 'statistic', 'medium', 'needs_source'),
  (upg.id(9, 2), upg.u(8), upg.id(8, 81), 's2', 'Nine in ten of us feel better after a walk', 'statistic', 'high', 'needs_source'),
  (upg.id(9, 3), upg.u(8), upg.id(8, 81), 's1', 'I boil the kettle at six', 'firsthand', 'low', 'needs_source');
update public.claims set status = 'source_added', source_url = 'https://example.org/sleep-study', note = 'Checked the paper myself' where id = upg.id(9, 1);
update public.claims set status = 'narrowed', note = 'Changed to "many of us"' where id = upg.id(9, 2);
update public.claims set status = 'firsthand_account' where id = upg.id(9, 3);

-- A final outline with nothing in it, and a script draft in progress on top of it.
insert into public.talks (id, user_id, title, stage) values (upg.t(9), upg.u(9), 'Untitled so far', 'write');
insert into public.outlines (id, user_id, talk_id, structure_template) values (upg.id(5, 9), upg.u(9), upg.t(9), 'ted_four_beat');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status, source, finalized_at, created_at) values
  (upg.id(6, 9), upg.u(9), upg.id(5, 9), 1, '{"sections": [{"id": "s1", "purpose": "", "talking_points": []}]}', 'final', 'user', now() - interval '5 days', now() - interval '6 days');
insert into public.scripts (id, user_id, talk_id, outline_version_id, draft_id, draft_doc, draft_started_at) values
  (upg.id(7, 9), upg.u(9), upg.t(9), upg.id(6, 9), upg.id(10, 9), '{"sections": [{"id": "s1", "text": ""}]}', now() - interval '1 day');

-- ===================================================================================================
-- 6. An idea brief that was saved "final" on spaces alone, one that is a real brief with feedback, and a pitch pack
-- ===================================================================================================
insert into public.talks (id, user_id, title, stage) values (upg.t(10), upg.u(10), 'Thin brief', 'position'), (upg.t(11), upg.u(11), 'Solid brief', 'position');
insert into public.idea_briefs (id, user_id, talk_id, version, answers, is_draft, completeness) values
  (upg.id(11, 10), upg.u(10), upg.t(10), 1, jsonb_build_object('idea', repeat('abcd', 60) || repeat(E'\n', 300) || 'end'), false, '{"note": "needs more"}'),
  (upg.id(11, 11), upg.u(11), upg.t(11), 1, jsonb_build_object('idea', repeat('wordy', 130)), false, '{"note": "good"}');
insert into public.pitch_packs (id, user_id, talk_id, version, fields, pitch_kit) values
  (upg.id(12, 1), upg.u(10), upg.t(10), 1, '{"hook": "first"}', '{"filming": "Use daylight"}'),
  (upg.id(12, 2), upg.u(10), upg.t(10), 2, '{"hook": "second"}', '{}');

-- ===================================================================================================
-- 7. A merged event (a curator merged 3 into 2 before 0039), a talk set to it, and organizer claims waiting
-- ===================================================================================================
insert into public.talks (id, user_id, title, stage, event_id) values (upg.t(12), upg.u(11), 'Set to the duplicate', 'apply', upg.e(3));
insert into public.event_watches (user_id, event_id) values (upg.u(11), upg.e(3));
insert into public.organizer_claims (id, event_id, claimant_email, claimant_role, proposed_updates, created_at) values
  (upg.id(13, 1), upg.e(3), 'host@upgkeep.test', 'organizer', '{"call_status": "open", "application_deadline": "2027-02-01"}', now() - interval '3 days'),
  (upg.id(13, 2), upg.e(4), 'host@upgclosed.test', 'organizer', '{"call_status": "open"}', now() - interval '2 days');
select set_config('request.jwt.claims', json_build_object('sub', upg.u(12), 'role', 'authenticated')::text, false);
select public.merge_events(upg.e(2), upg.e(3));
select set_config('request.jwt.claims', '', false);

-- Records made while locking kept the originally picked title.
insert into public.talks (id, user_id, title, stage) values
  (upg.t(13), upg.u(10), 'The picked angle', 'discover'),
  (upg.t(14), upg.u(10), 'An independent title', 'discover');
insert into public.ideas (id, talk_id, user_id, title_working, status) values
  (upg.id(14, 1), upg.t(13), upg.u(10), 'The picked angle', 'candidate'),
  (upg.id(14, 2), upg.t(13), upg.u(10), 'The locked angle', 'locked'),
  (upg.id(14, 3), upg.t(14), upg.u(10), 'Another locked angle', 'locked');
update public.talks set idea_id = upg.id(14, 2) where id = upg.t(13);
update public.talks set idea_id = upg.id(14, 3) where id = upg.t(14);

insert into public.prior_stages (id, user_id, organization, topic, year, month)
values (upg.id(15, 1), upg.u(10), 'Hospital network', 'Slow decisions', 2025, 3);
update public.pitch_packs set stale = false where user_id = upg.u(10);
update public.memberships set extension_active = true, extension_until = now() - interval '1 day' where user_id = upg.u(8);
update public.memberships set extension_active = true, extension_until = null where user_id = upg.u(9);

-- ===================================================================================================
-- Snapshot of every seeded row, and the changes the migrations promise to make to them
-- ===================================================================================================
create table upg.before (tbl text not null, key text not null, row jsonb not null, primary key (tbl, key));
-- The seeded rows as they are now. The same view is read after each migration.
create view upg.live as
  select 'talks'::text as tbl, id::text as key, to_jsonb(t) as row from public.talks t where user_id::text like '5eed0001-%'
  union all select 'ideas', id::text, to_jsonb(t) from public.ideas t where user_id::text like '5eed0001-%'
  union all select 'prior_stages', id::text, to_jsonb(t) from public.prior_stages t where user_id::text like '5eed0001-%'
  union all select 'applications', id::text, to_jsonb(t) from public.applications t where user_id::text like '5eed0001-%'
  union all select 'memberships', user_id::text, to_jsonb(t) from public.memberships t where user_id::text like '5eed0001-%'
  union all select 'subscriptions', id, to_jsonb(t) from public.subscriptions t where user_id::text like '5eed0001-%'
  union all select 'invoices', id, to_jsonb(t) from public.invoices t where user_id::text like '5eed0001-%'
  union all select 'claims', id::text, to_jsonb(t) from public.claims t where user_id::text like '5eed0001-%'
  union all select 'outlines', id::text, to_jsonb(t) from public.outlines t where user_id::text like '5eed0001-%'
  union all select 'outline_versions', id::text, to_jsonb(t) from public.outline_versions t where user_id::text like '5eed0001-%'
  union all select 'scripts', id::text, to_jsonb(t) from public.scripts t where user_id::text like '5eed0001-%'
  union all select 'script_versions', id::text, to_jsonb(t) from public.script_versions t where user_id::text like '5eed0001-%'
  union all select 'idea_briefs', id::text, to_jsonb(t) from public.idea_briefs t where user_id::text like '5eed0001-%'
  union all select 'pitch_packs', id::text, to_jsonb(t) from public.pitch_packs t where user_id::text like '5eed0001-%'
  union all select 'event_watches', user_id::text || '/' || event_id::text, to_jsonb(t) from public.event_watches t where user_id::text like '5eed0001-%'
  union all select 'milestones', id::text, to_jsonb(t) from public.milestones t where user_id::text like '5eed0001-%'
  union all select 'events', id::text, to_jsonb(t) from public.events t where id::text like '5eed0002-%'
  union all select 'organizer_claims', id::text, to_jsonb(t) from public.organizer_claims t where id::text like '5eed0013-%';
insert into upg.before select * from upg.live;
-- Columns that change on any write and carry no promise.
create table upg.expected (tbl text not null, key text not null, cols text[] not null, why text not null, primary key (tbl, key));
insert into upg.expected select tbl, '*', array['updated_at'], 'touched by any write' from (select distinct tbl from upg.before) x;
insert into upg.expected values
  ('talks', upg.t(1)::text, array['event_date'], '0038 P2-M3: the talk takes the new date of its accepted application'),
  ('talks', upg.t(13)::text, array['title'], '0043 BUG-5: use the locked title when the old title names another idea on the same talk'),
  ('talks', upg.t(12)::text, array['event_id'], '0039 A1-M12: a talk set to a merged event follows the merge'),
  ('invoices', 'in_upg_orphan', array['subscription_id'], '0039 A1-M2: an invoice with no subscription is attached when there is exactly one'),
  ('idea_briefs', upg.id(11, 10)::text, array['is_draft', 'char_count'], '0039 A2-M3: a "final" brief that reached 500 characters on spaces alone is a draft again, and counts only its words'),
  ('pitch_packs', upg.id(12, 2)::text, array['pitch_kit'], '0039 A2-M11: the filming kit moves into the newest version'),
  ('organizer_claims', upg.id(13, 1)::text, array['event_id'], '0039 A2-M28: a pending request moves to the event that was kept');
\o
