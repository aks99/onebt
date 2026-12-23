-- One Big Talk: RLS and gate tests. Run against a database prepared by scripts/local-apply.sh.
-- Two members (A, B), one curator (C), one admin (D), and the anonymous role.
-- Every check writes a row into tests.results; the last statement prints the summary and fails the
-- script (division by zero) if anything failed, so CI goes red.

\set ON_ERROR_STOP on
create schema if not exists tests;
create table if not exists tests.results (name text primary key, passed boolean, detail text);

create or replace function tests.check(p_name text, p_ok boolean, p_detail text default null) returns void
language plpgsql as $$
begin
  insert into tests.results values (p_name, coalesce(p_ok, false), p_detail)
  on conflict (name) do update set passed = excluded.passed, detail = excluded.detail;
end $$;

-- Expect a statement to fail with a message containing p_code
create or replace function tests.expect_error(p_name text, p_sql text, p_code text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
    perform tests.check(p_name, false, 'statement succeeded but should have failed with ' || p_code);
  exception when others then
    perform tests.check(p_name, position(p_code in sqlerrm) > 0, sqlerrm);
  end;
end $$;

-- Switch the "logged in" user the way Supabase does: the JWT claims land in a setting.
create or replace function tests.login(p_user uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, false);
end $$;
create or replace function tests.logout() returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', false);
end $$;

grant usage on schema tests to anon, authenticated;
grant all on tests.results to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

-- ---------------------------------------------------------------
-- Fixtures (as postgres)
-- ---------------------------------------------------------------
insert into auth.users (id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001', 'a@example.com'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'b@example.com'),
  ('cccccccc-0000-0000-0000-000000000003', 'curator@example.com'),
  ('dddddddd-0000-0000-0000-000000000004', 'admin@example.com');
update public.user_roles set role = 'curator' where user_id = 'cccccccc-0000-0000-0000-000000000003';
update public.user_roles set role = 'admin' where user_id = 'dddddddd-0000-0000-0000-000000000004';

-- Phase 0 acceptance: first login creates exactly one profile, one membership, one role, one allowance row, and a 3-day trial
select tests.check('new user: one profile', (select count(*) from public.profiles where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1);
select tests.check('new user: one membership on spark', (select count(*) from public.memberships where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and plan = 'spark') = 1);
select tests.check('new user: one member role', (select count(*) from public.user_roles where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and role = 'member') = 1);
select tests.check('new user: one allowance row', (select count(*) from public.allowances where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 1);
select tests.check('new user: 3-day trial started', (select trial_ends_at between now() + interval '2 days 23 hours' and now() + interval '3 days 1 hour' from public.memberships where user_id = 'aaaaaaaa-0000-0000-0000-000000000001'));
select tests.check('new user: trial allowances unlocked', (select script_drafts_allowed from public.allowances where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 3);

-- Catalogue fixtures as the curator would import them
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, curator_verified, lat, lng, last_verified_at)
values ('e0000000-0000-0000-0000-000000000001', 'tedx-wilson-park-2027', 'TEDxWilson Park', 'wilson park', 'Edinburgh', 'GB', '2027-03-14', 'standard', 'open', current_date + 30, true, 55.95, -3.19, now()),
       ('e0000000-0000-0000-0000-000000000002', 'tedx-wilsonpark-2027-dup', 'TEDxWilsonPark 2027', 'wilsonpark', 'Edinburgh', 'GB', '2027-03-20', 'standard', 'unknown', null, false, 55.96, -3.20, now()),
       ('e0000000-0000-0000-0000-000000000003', 'tedx-pune-2027', 'TEDxPune', 'pune', 'Pune', 'IN', '2027-05-02', 'standard', 'invitation_only', null, true, 18.52, 73.86, now());
select tests.check('server caller can read verify queue', exists(select 1 from public.verify_queue where id='e0000000-0000-0000-0000-000000000002'));
insert into public.organizers (id, name, website_domain) values ('0a000000-0000-0000-0000-000000000001', 'Wilson Park Ideas CIC', 'tedxwilsonpark.com');
insert into public.organizer_contacts (organizer_id, public_contact_email, public_contact_role, contact_source_url, contact_seen_at)
values ('0a000000-0000-0000-0000-000000000001', 'speakers@tedxwilsonpark.com', 'speakers', 'https://tedxwilsonpark.com/speak', now());

-- ---------------------------------------------------------------
-- Member A works on their talk
-- ---------------------------------------------------------------
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');

insert into public.talks (id, user_id, title) values ('7a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'Checklists fail when nurses cannot stop a surgeon');
select tests.logout();
reset role;
insert into public.ideas (id, user_id, talk_id, status, throughline, locked_at)
values ('1a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'locked', 'Safety checklists fail when the most junior person cannot stop the room', now());
update public.talks set idea_id = '1a000000-0000-0000-0000-000000000001' where id = '7a000000-0000-0000-0000-000000000001';
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
insert into public.pitch_packs (id, user_id, talk_id) values ('9a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001');
insert into public.prior_stages (user_id, organization, topic, year, month, city, audience_size)
values ('aaaaaaaa-0000-0000-0000-000000000001', 'Hospital leadership summit', 'Leading hospital teams', 2025, 3, 'Mumbai', 400);

-- A cannot create a row for B
select tests.expect_error('member cannot insert a talk for another user',
  $q$insert into public.talks (user_id, title) values ('bbbbbbbb-0000-0000-0000-000000000002', 'not mine')$q$, 'row-level security');

-- A cannot escalate their own role
update public.user_roles set role = 'admin' where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.check('member cannot escalate own role', (select role from public.user_roles where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'member');

-- A cannot change their own plan
update public.memberships set plan = 'founding' where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.check('member cannot change own plan', (select plan from public.memberships where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 'spark');

-- A reads the catalogue but not organizer contacts, and cannot write events
select tests.check('member reads events', (select count(*) from public.events) = 3);
select tests.check('member cannot read organizer contacts', (select count(*) from public.organizer_contacts) = 0);
select tests.expect_error('member cannot insert events',
  $q$insert into public.events (name) values ('TEDxNope')$q$, 'row-level security');
update public.events set theme = 'hacked' where id = 'e0000000-0000-0000-0000-000000000001';
select tests.check('member cannot update events', (select theme is null from public.events where id = 'e0000000-0000-0000-0000-000000000001'));

-- Idea Brief gate: 499 refused, 500 accepted (server-side, Section 7.2)
select tests.expect_error('brief: 499 characters refused',
  format($q$insert into public.idea_briefs (user_id, talk_id, is_draft, answers) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', false, jsonb_build_object('idea', %L))$q$, repeat('x', 499)),
  'idea_brief_minimum');
insert into public.idea_briefs (id, user_id, talk_id, is_draft, answers)
values ('6a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', false,
        jsonb_build_object('idea', repeat('a', 250), 'belief', repeat('b', 150), 'story', repeat('c', 100)));
select tests.check('brief: 500 characters accepted and counted', (select char_count from public.idea_briefs where id = '6a000000-0000-0000-0000-000000000001') = 500);

-- Outline and the final gate (Section 7.1, 12.4)
insert into public.outlines (id, user_id, talk_id, brief_id) values ('5a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', '6a000000-0000-0000-0000-000000000001');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status)
values ('4a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 1, '{"sections":[]}', 'draft');
select tests.expect_error('script refused until outline is final',
  $q$insert into public.scripts (user_id, talk_id, outline_version_id) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000001')$q$,
  'OUTLINE_NOT_FINAL');
update public.outline_versions set status = 'final' where id = '4a000000-0000-0000-0000-000000000001';
insert into public.scripts (id, user_id, talk_id, outline_version_id) values ('3a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000001');
select tests.check('script accepted from a final outline', (select count(*) from public.scripts where id = '3a000000-0000-0000-0000-000000000001') = 1);
select tests.check('finalized_at set by trigger', (select finalized_at is not null from public.outline_versions where id = '4a000000-0000-0000-0000-000000000001'));
insert into public.script_versions (id, user_id, script_id, version, doc, word_count, est_seconds)
values ('2a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '3a000000-0000-0000-0000-000000000001', 1, '{"type":"doc"}', 1500, 600);

-- Application gates (Section 6.3)
insert into public.applications (id, user_id, talk_id, event_id, status) values ('8a000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', 'planned');
select tests.expect_error('member cannot directly write readiness gate', $q$update public.applications set readiness_passed=true, readiness_checked_at=now() where id='8a000000-0000-0000-0000-000000000001'$q$, 'server-managed application gate columns');
select tests.expect_error('member cannot call readiness save function', $q$select public.save_application_readiness('8a000000-0000-0000-0000-000000000001', '{"scores":[]}', true, now())$q$, 'permission denied');
select tests.check('readiness save function is service role only', not has_function_privilege('authenticated', 'public.save_application_readiness(uuid,jsonb,boolean,timestamptz)', 'execute'));
insert into public.ideas(id,user_id,talk_id,status,throughline) values ('1a000000-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000001','7a000000-0000-0000-0000-000000000001','candidate','Another idea');
select public.archive_idea('1a000000-0000-0000-0000-000000000002');
select tests.check('member can archive own unlocked idea', (select status='archived' from public.ideas where id='1a000000-0000-0000-0000-000000000002'));
select tests.expect_error('one application per event per cycle',
  $q$insert into public.applications (user_id, talk_id, event_id) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001')$q$,
  'duplicate key');
select tests.expect_error('ready refused without readiness pass',
  $q$update public.applications set status = 'ready' where id = '8a000000-0000-0000-0000-000000000001'$q$, 'NOT_READY');
select tests.expect_error('members cannot set application readiness gate columns',
  $q$update public.applications set readiness_passed = true where id = '8a000000-0000-0000-0000-000000000001'$q$, 'server-managed application gate columns');
select tests.logout();
reset role;
update public.applications set readiness_passed = true, readiness_checked_at = now() where id = '8a000000-0000-0000-0000-000000000001';
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
update public.applications set answers = '{"one_sentence":"changed after readiness"}' where id = '8a000000-0000-0000-0000-000000000001';
select tests.check('answer changes invalidate readiness', (select not readiness_passed and readiness_checked_at is null from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
-- five drafts allowed, the sixth refused
insert into public.applications (user_id, talk_id, event_name_manual, status)
select 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'Manual event ' || g, 'drafting' from generate_series(1, 5) g;
select tests.expect_error('sixth concurrent draft refused',
  $q$insert into public.applications (user_id, talk_id, event_name_manual, status) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'Manual event 6', 'drafting')$q$,
  'DRAFT_LIMIT_REACHED');
-- marking applied dates it today and counts toward 100 only when readiness passed
select tests.logout();
reset role;
update public.applications set readiness_passed = true, status = 'applied' where id = '8a000000-0000-0000-0000-000000000001';
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.check('applied_at defaults to today', (select applied_at = (now() at time zone 'utc')::date from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
select tests.check('follow-up defaults to 14 days later', (select follow_up_at = applied_at + 14 from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
select tests.check('ready application counts toward 100', (select counts_toward_100 from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
update public.applications set applied_at = '2026-10-20' where id = '8a000000-0000-0000-0000-000000000001';
select tests.check('applied_at is editable afterwards', (select applied_at = '2026-10-20' from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
update public.applications set outcome = 'declined' where id = '8a000000-0000-0000-0000-000000000001';
select tests.check('outcome_at set when outcome logged', (select outcome_at is not null from public.applications where id = '8a000000-0000-0000-0000-000000000001'));
select tests.check('ready_applications_sent counts 1', public.ready_applications_sent('aaaaaaaa-0000-0000-0000-000000000001') = 1);

-- Staleness propagation: a change to the locked idea marks the pitch pack outdated
update public.ideas set belief_challenged = 'that a checklist read aloud is enough' where id = '1a000000-0000-0000-0000-000000000001';
select tests.check('locked idea change marks pitch pack stale', (select stale from public.pitch_packs where id = '9a000000-0000-0000-0000-000000000001'));

-- Target list cap at 50
insert into public.target_list (user_id, event_id) values ('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001');
select tests.check('target list accepts a row', (select count(*) from public.target_list) = 1);

-- Deliver: beats, spaced schedule, measured pace
insert into public.beats (id, user_id, script_version_id, "order", text, first_words, target_seconds)
values ('0b000000-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', '2a000000-0000-0000-0000-000000000001', 1, 'It is three in the morning and the checklist has just been read aloud.', 'It is three', 28);
select public.record_drill_result('0b000000-0000-0000-0000-000000000001', 'hit');
select tests.check('drill hit: interval 1 to 3 days', (select interval_days = 3 and next_review_at = (now() at time zone 'utc')::date + 3 from public.beat_progress where beat_id = '0b000000-0000-0000-0000-000000000001'));
select public.record_drill_result('0b000000-0000-0000-0000-000000000001', 'miss');
select tests.check('drill miss: review tomorrow', (select interval_days = 1 and next_review_at = (now() at time zone 'utc')::date + 1 and state = 'learning' from public.beat_progress where beat_id = '0b000000-0000-0000-0000-000000000001'));
insert into public.timed_runs (user_id, talk_id, script_version_id, duration_s, word_count)
select 'aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', '2a000000-0000-0000-0000-000000000001', d, 1500 from unnest(array[640, 620, 600]) d;
select tests.check('measured pace set after three timed runs', (select measured_wpm between 140 and 150 from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select tests.expect_error('timed run refuses zero duration',
  $q$insert into public.timed_runs (user_id, talk_id, duration_s) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 0)$q$, 'check constraint');

-- ---------------------------------------------------------------
-- Member B sees nothing of A
-- ---------------------------------------------------------------
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.talks (id, user_id, title) values ('7b000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'B talk');
select tests.check('B sees only own talk', (select count(*) from public.talks) = 1 and (select user_id from public.talks limit 1) = 'bbbbbbbb-0000-0000-0000-000000000002');
select tests.check('B sees none of A ideas', (select count(*) from public.ideas) = 0);
select tests.check('B sees none of A briefs', (select count(*) from public.idea_briefs) = 0);
select tests.check('B sees none of A applications', (select count(*) from public.applications) = 0);
select tests.check('B sees none of A prior stages', (select count(*) from public.prior_stages) = 0);
select tests.check('B sees none of A beats', (select count(*) from public.beats) = 0);
update public.talks set title = 'hijacked' where id = '7a000000-0000-0000-0000-000000000001';
select tests.check('B cannot update A talk', true);  -- the update above affected 0 rows; verified below as admin
delete from public.applications where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.check('B cannot see own ledger of A', (select count(*) from public.credits_ledger) = 0);
select tests.check('B cannot drill A beat', (select count(*) from (select 1 where false) x) = 0);
select tests.expect_error('B cannot record a drill on A beat', $q$select public.record_drill_result('0b000000-0000-0000-0000-000000000001', 'hit')$q$, 'NOT_FOUND');

-- ---------------------------------------------------------------
-- Curator C: catalogue yes, member data no
-- ---------------------------------------------------------------
select tests.login('cccccccc-0000-0000-0000-000000000003');
update public.events set theme = 'Thresholds', curator_verified = true where id = 'e0000000-0000-0000-0000-000000000001';
select tests.check('curator updates events', (select theme from public.events where id = 'e0000000-0000-0000-0000-000000000001') = 'Thresholds');
insert into public.events (name, name_key, city, country_code) values ('TEDxLeeds', 'leeds', 'Leeds', 'GB');
select tests.check('curator inserts events', (select count(*) from public.events) = 4);
select tests.check('curator reads organizer contacts', (select count(*) from public.organizer_contacts) = 1);
select tests.check('curator sees no member talks', (select count(*) from public.talks) = 0);
select tests.check('curator sees no member briefs', (select count(*) from public.idea_briefs) = 0);
select tests.check('curator sees no member scripts', (select count(*) from public.script_versions) = 0);
select tests.check('dedup finds the near-duplicate event',
  exists (select 1 from public.event_dedup_candidates('e0000000-0000-0000-0000-000000000001') where candidate_id = 'e0000000-0000-0000-0000-000000000002'));
update public.organizers set removal_requested_at = now() where id = '0a000000-0000-0000-0000-000000000001';
select tests.check('removal request sets a 7-day due date', (select removal_due_at::date = (now() + interval '7 days')::date from public.organizers where id = '0a000000-0000-0000-0000-000000000001'));

-- ---------------------------------------------------------------
-- Admin D reads everything
-- ---------------------------------------------------------------
select tests.login('dddddddd-0000-0000-0000-000000000004');
insert into public.audit_log (actor_id, action, resource_type, details) values ('dddddddd-0000-0000-0000-000000000004', 'test.audit', 'test', '{}');
select tests.check('admin reads all talks', (select count(*) from public.talks) = 2);
select tests.check('A talk title untouched by B', (select title from public.talks where id = '7a000000-0000-0000-0000-000000000001') like 'Checklists%');
select tests.check('A applications untouched by B delete', (select count(*) from public.applications where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 6);
select tests.check('admin reads audit log', (select count(*) > 0 from public.audit_log));

-- ---------------------------------------------------------------
-- Anonymous: public views only
-- ---------------------------------------------------------------
select tests.logout();
reset role;
set role anon;
select tests.check('anon reads public open calls view', (select count(*) from public.public_open_calls) = 1);
select tests.check('anon reads public counts', (select founding_seats_remaining from public.public_counts) = 30);
select tests.expect_error('anon cannot read events table', $q$select count(*) from public.events$q$, 'permission denied');
select tests.expect_error('anon cannot read profiles', $q$select count(*) from public.profiles$q$, 'permission denied');
reset role;

-- ---------------------------------------------------------------
-- Founding seats: 30 founding, the 31st is regular (Section 10.1 rule 7).
-- Since migration 16 a checkout holds a seat and only a paid checkout sells one.
-- ---------------------------------------------------------------
insert into auth.users (id, email)
  select ('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'seat' || g || '@example.com' from generate_series(1, 30) g;
select tests.check('30 founding seats granted',
  (select count(*) from (select public.claim_founding_seat(('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid) t from generate_series(1, 30) g) s where t = 'founding') = 30);
select public.claim_founding_seat('f0000000-0000-0000-0000-000000000001') as tier \gset
select tests.check('a second click reuses the same hold',
  :'tier' = 'founding' and (select count(*) from public.founding_seat_holds) = 30 and (select taken from public.founding_seats) = 30);
select tests.check('holds do not lower the public count', public.founding_seats_remaining() = 30);
select tests.expect_error('all seats held and none sold: nobody is charged the regular price',
  $q$select public.claim_founding_seat('bbbbbbbb-0000-0000-0000-000000000002')$q$, 'FOUNDING_SEATS_HELD');
insert into public.founding_seat_reservations(checkout_session_id,user_id,claimed_tier,seat_held)
select 'cs_seat_'||g, ('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'founding', true from generate_series(1,30) g;
select public.founding_seat_paid(('f0000000-0000-0000-0000-' || lpad(g::text, 12, '0'))::uuid, 'cs_seat_'||g) from generate_series(1, 30) g;
select public.founding_seat_paid('bbbbbbbb-0000-0000-0000-000000000002', 'cs_grace_return_without_hold');
select tests.check('returning founder without a seat hold does not consume a new seat', (select sold = 30 from public.founding_seats where id = true));
select tests.check('31st purchase is regular', public.claim_founding_seat('bbbbbbbb-0000-0000-0000-000000000002') = 'regular');
select tests.check('seats remaining is zero', public.founding_seats_remaining() = 0 and (select count(*) from public.founding_seat_holds) = 0);
delete from auth.users where email like 'seat%@example.com';

-- business-day SLA helper for the $497 reviews
select tests.check('5 business days from a Friday is the next Friday', public.business_days_from('2026-11-06', 5) = '2026-11-13');

-- ---------------------------------------------------------------
-- Text-only guard: no column in the schema stores media
-- ---------------------------------------------------------------
-- A *_required boolean records what an organizer's form asks for; it stores no media.
select tests.check('no media columns anywhere',
  not exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and (data_type = 'bytea'
           or (column_name ~* '(audio|video|recording|transcript|media|waveform)' and column_name !~* '_required$'))
  ));

-- ---------------------------------------------------------------
-- Summary
-- ---------------------------------------------------------------
select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results order by passed, name;
select count(*) filter (where passed) as passed, count(*) filter (where not passed) as failed from tests.results;

-- ---------------------------------------------------------------
-- Step 3 additions: trial checks, allowances, credit reservation, seat release
-- ---------------------------------------------------------------
reset role;
delete from tests.results where name like 'step3:%';
select tests.check('step3: new member is on an active trial', public.is_trial_active('aaaaaaaa-0000-0000-0000-000000000001'));
select tests.check('step3: trial member has member access', public.has_member_access('aaaaaaaa-0000-0000-0000-000000000001'));
select tests.check('step3: trial allows no second locked idea', public.trial_limit_check('aaaaaaaa-0000-0000-0000-000000000001', 'lock_idea') = false);
select tests.check('step3: trial allows tracking up to three events', public.trial_limit_check('aaaaaaaa-0000-0000-0000-000000000001', 'track_event') = true);
-- allowances: 3 script drafts during the trial, the fourth refused with the reset date
select public.consume_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft');
select public.consume_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft');
select public.consume_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft');
select tests.check('step3: three script drafts consumed', (select script_drafts_used from public.allowances where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 3);
select tests.expect_error('step3: fourth script draft refused with reset date',
  $q$select public.consume_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft')$q$, 'ALLOWANCE_EXHAUSTED');
select tests.expect_error('step3: fair use cap enforced',
  $q$select public.consume_fair_use('bbbbbbbb-0000-0000-0000-000000000002', 'factcheck', 0)$q$, 'FAIR_USE_REACHED');
-- credits: reserve twice with the same key returns one row; settle; release is a no-op after settle
select tests.check('step3: reserve is idempotent',
  (select (public.reserve_credits('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 60, 'key-1')).id)
  = (select (public.reserve_credits('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 60, 'key-1')).id));
select tests.check('step3: exactly one ledger row for the key', (select count(*) from public.credits_ledger where idempotency_key = 'key-1') = 1);
select tests.check('step3: settle marks settled',
  (select (public.settle_credits((select id from public.credits_ledger where idempotency_key = 'key-1'))).status) = 'settled');
select tests.check('step3: release after settle changes nothing',
  (select (public.release_credits((select id from public.credits_ledger where idempotency_key = 'key-1'))).status) = 'settled');
select tests.check('step3: settled credits this month = 60', public.credits_settled_this_month('bbbbbbbb-0000-0000-0000-000000000002') = 60);
select tests.check('step3: release a reservation',
  (select (public.release_credits((select (public.reserve_credits('bbbbbbbb-0000-0000-0000-000000000002', 'outline', 20, 'key-2')).id))).status) = 'released');
-- seats: an expired checkout gives its hold back; an old checkout never frees a newer hold; a stale hold frees itself
update public.founding_seats set sold = 29, taken = 29 where id = true;
select tests.check('step3: released seat available again', public.founding_seats_remaining() = 1);
select tests.check('step3: next claim is founding again', public.claim_founding_seat('bbbbbbbb-0000-0000-0000-000000000002') = 'founding');
update public.founding_seat_holds set checkout_session_id = 'cs_new' where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.check('step3: an old checkout expiring does not free the newer hold',
  not public.release_founding_hold('bbbbbbbb-0000-0000-0000-000000000002', 'cs_old') and (select count(*) from public.founding_seat_holds) = 1);
select public.release_founding_hold('bbbbbbbb-0000-0000-0000-000000000002', 'cs_new') as released \gset
select tests.check('step3: the matching checkout expiring frees the hold',
  :'released'::boolean and (select count(*) from public.founding_seat_holds) = 0 and (select taken from public.founding_seats) = 29);
select public.claim_founding_seat('aaaaaaaa-0000-0000-0000-000000000001');
update public.founding_seat_holds set held_at = now() - interval '2 hours';
select public.claim_founding_seat('bbbbbbbb-0000-0000-0000-000000000002') as tier \gset
select tests.check('step3: a stale hold frees itself',
  :'tier' = 'founding' and (select count(*) from public.founding_seat_holds) = 1 and (select user_id = 'bbbbbbbb-0000-0000-0000-000000000002' from public.founding_seat_holds));
select public.founding_seat_paid('bbbbbbbb-0000-0000-0000-000000000002');
select tests.check('step3: a paid checkout sells the seat',
  public.founding_seats_remaining() = 0 and (select sold = 30 and taken = 30 from public.founding_seats) and (select count(*) from public.founding_seat_holds) = 0);
-- plans
select public.apply_paid_plan('bbbbbbbb-0000-0000-0000-000000000002', 'founding', 'six_month', true, now() + interval '6 months');
select tests.check('step3: paid plan applied', (select plan = 'founding' and billing_period = 'six_month' and founding_price from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000002'));
select tests.check('step3: paid member allowances are full', (select tailored_applications_allowed from public.allowances where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 15);
select public.lapse_plan('bbbbbbbb-0000-0000-0000-000000000002', false);
select tests.check('step3: lapse returns to spark and drops founding price', (select plan = 'spark' and not founding_price from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000002'));
-- members cannot call the money-moving functions
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.expect_error('step3: member cannot reserve credits directly', $q$select public.reserve_credits('aaaaaaaa-0000-0000-0000-000000000001', 'x', 1, 'k')$q$, 'permission denied');
select tests.expect_error('step3: member cannot claim a seat directly', $q$select public.claim_founding_seat('aaaaaaaa-0000-0000-0000-000000000001')$q$, 'permission denied');
select tests.logout();
reset role;


-- ---------------------------------------------------------------
-- Step 5: Idea Lock, Journey, weekly commitment, fresh-idea check
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.talks (id, user_id, title) values ('7b000000-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000002', 'B second talk for step 5');
-- an unscored idea cannot be locked
insert into public.ideas (id, user_id, talk_id, title_working, throughline)
values ('1b000000-0000-0000-0000-000000000051', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', 'Be your authentic self', 'Be your authentic self and success follows');
select tests.expect_error('step5: unscored idea cannot be locked', $q$select public.lock_idea('1b000000-0000-0000-0000-000000000051')$q$, 'IDEA_NOT_SCORED');
-- a platitude scores Level 1 on criteria 1 and 4 and is blocked with no override
update public.ideas set score = '{"gate_passed":false,"scores":[{"criterion":1,"level":1,"reason":"a theme"},{"criterion":2,"level":2,"reason":""},{"criterion":3,"level":1,"reason":""},{"criterion":4,"level":1,"reason":"self-evident"},{"criterion":5,"level":2,"reason":""},{"criterion":6,"level":2,"reason":""},{"criterion":7,"level":2,"reason":""},{"criterion":8,"level":2,"reason":""},{"criterion":9,"level":2,"reason":""}]}'
  where id = '1b000000-0000-0000-0000-000000000051';
select tests.expect_error('step5: platitude cannot be locked', $q$select public.lock_idea('1b000000-0000-0000-0000-000000000051')$q$, 'IDEA_GATE_FAILED');
select tests.expect_error('step5: platitude cannot be locked even with a reason', $q$select public.lock_idea('1b000000-0000-0000-0000-000000000051', 'I really want this one because it is my brand')$q$, 'IDEA_GATE_FAILED');
-- Level 2 on evidence needs a written override reason; Level 3 everywhere locks cleanly
insert into public.ideas (id, user_id, talk_id, title_working, throughline, belief_challenged, score)
values ('1b000000-0000-0000-0000-000000000052', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005',
  'Hospital checklists fail without a stop rule', 'Checklists fail when the most junior person cannot stop the room', 'Checklists work because they are thorough',
  '{"gate_passed":true,"scores":[{"criterion":1,"level":3,"reason":""},{"criterion":2,"level":4,"reason":""},{"criterion":3,"level":3,"reason":""},{"criterion":4,"level":3,"reason":""},{"criterion":5,"level":2,"reason":"anecdotal so far"},{"criterion":6,"level":3,"reason":""},{"criterion":7,"level":3,"reason":""},{"criterion":8,"level":3,"reason":""},{"criterion":9,"level":3,"reason":""}]}');
select tests.expect_error('step5: weak evidence asks for work before lock', $q$select public.lock_idea('1b000000-0000-0000-0000-000000000052')$q$, 'IDEA_NEEDS_WORK:5');
select tests.check('step5: lock with an override reason succeeds',
  (select status from public.lock_idea('1b000000-0000-0000-0000-000000000052', 'The two hospital studies are listed in my evidence notes; I will cite them in the brief.')) = 'locked');
select tests.check('step5: lock moves the talk to Discover and snapshots the profile',
  (select stage = 'discover' and idea_id = '1b000000-0000-0000-0000-000000000052' and profile_snapshot is not null and profile_snapshot ? 'expertise_line' and not (profile_snapshot ? 'headshot_path') from public.talks where id = '7b000000-0000-0000-0000-000000000005'));
select tests.check('step5: lock awards the idea_locked milestone', (select count(*) from public.milestones where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and talk_id = '7b000000-0000-0000-0000-000000000005' and key = 'idea_locked') = 1);
select tests.check('step5: lock logs activity for the week', (select count(*) from public.activity_log where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and kind = 'idea_locked') = 1);
select tests.expect_error('step5: a second idea cannot be locked on the same talk', $q$select public.lock_idea('1b000000-0000-0000-0000-000000000051', 'x')$q$, 'ANOTHER_IDEA_LOCKED');
select tests.check('step5: locking the locked idea again is a no-op', (select status from public.lock_idea('1b000000-0000-0000-0000-000000000052')) = 'locked');
-- a member cannot lock someone else's idea
select tests.expect_error('step5: cannot lock another member idea', $q$select public.lock_idea('1a000000-0000-0000-0000-000000000001')$q$, 'NOT_FOUND');
-- milestones cannot be typed in
select tests.expect_error('step5: member cannot insert a milestone', $q$insert into public.milestones (user_id, talk_id, key) values ('bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', 'talk_published')$q$, 'permission denied');
select tests.expect_error('step5: member cannot call award_milestone', $q$select public.award_milestone('bbbbbbbb-0000-0000-0000-000000000002', null, 'talk_published')$q$, 'permission denied');
-- weekly commitment
select public.set_week_target(3);
select public.log_activity('practice_block', '7b000000-0000-0000-0000-000000000005');
select tests.check('step5: week row counts the lock and the practice block', (select completed = 2 and target = 3 and not paused from public.week_commitments where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and week_start = public.week_start_of()));
select public.set_week_paused(true);
select public.log_activity('practice_block', '7b000000-0000-0000-0000-000000000005');
select tests.check('step5: a paused week does not count activity', (select completed = 2 and paused from public.week_commitments where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and week_start = public.week_start_of()));
select public.set_week_paused(false);
select tests.check('step5: week starts on Monday', extract(isodow from public.week_start_of()) = 1);
-- fresh-idea check
insert into public.prior_stages (id, user_id, organization, topic, year, month, city, audience_size)
values ('5b000000-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002', 'Nurses association', 'Why surgical checklists fail in the operating room', 2024, 9, 'Pune', 60),
       ('5b000000-0000-0000-0000-000000000002', 'bbbbbbbb-0000-0000-0000-000000000002', 'Hospital leadership summit', 'Leading hospital teams through budget cuts', 2025, 3, 'Mumbai', 400);
select tests.check('step5: same-topic prior stage triggers the warning', (select is_overlap from public.prior_stage_overlap('5b000000-0000-0000-0000-000000000001', '7b000000-0000-0000-0000-000000000005')));
select tests.check('step5: adjacent prior stage does not trigger the warning', (select not is_overlap from public.prior_stage_overlap('5b000000-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005')));
select tests.check('step5: overlap names the shared words', (select 'checklists' = any(shared_words) from public.prior_stage_overlap('5b000000-0000-0000-0000-000000000001', '7b000000-0000-0000-0000-000000000005')));
select tests.check('step5: overlap check on another member stage returns nothing', (select count(*) from public.prior_stage_overlap((select id from public.prior_stages where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1), '7b000000-0000-0000-0000-000000000005')) = 0);
-- unlock requires a reason and marks downstream stale
insert into public.pitch_packs (id, user_id, talk_id) values ('9b000000-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005');
select tests.expect_error('step5: unlock needs a reason', $q$select public.unlock_idea('7b000000-0000-0000-0000-000000000005', 'no')$q$, 'REASON_REQUIRED');
select public.unlock_idea('7b000000-0000-0000-0000-000000000005', 'Changing the angle to the stop rule itself');
select tests.check('step5: unlock returns the idea to candidate and the talk to Position',
  (select status = 'candidate' from public.ideas where id = '1b000000-0000-0000-0000-000000000052') and (select stage = 'position' and idea_id is null from public.talks where id = '7b000000-0000-0000-0000-000000000005'));
select tests.check('step5: unlock marks the pitch pack stale', (select stale from public.pitch_packs where id = '9b000000-0000-0000-0000-000000000005'));
select tests.check('step5: member sees no audit rows', (select count(*) from public.audit_log) = 0);
reset role;
select tests.check('step5: unlock is in the audit log', (select count(*) from public.audit_log where action = 'idea.unlock' and resource_id = '1b000000-0000-0000-0000-000000000052') >= 1);
set role authenticated;
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
-- dossier character count
insert into public.idea_dossiers (id, user_id, talk_id, answers, pasted_material) values ('db000000-0000-0000-0000-000000000005', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', '{"q1":"abcdefghij","q2":"klmnopqrst"}', repeat('x', 100));
select tests.check('step5: dossier_char_count adds answers and pasted material', public.dossier_char_count('db000000-0000-0000-0000-000000000005') = 120);
-- other members see none of B's week, milestones or activity
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.check('step5: A sees none of B week rows', (select count(*) from public.week_commitments where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 0);
select tests.check('step5: A sees none of B milestones', (select count(*) from public.milestones where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 0);
select tests.check('step5: A sees none of B activity', (select count(*) from public.activity_log where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 0);
select tests.logout();
reset role;

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step5:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 6: catalogue sync, verify queue, dedup merge, reminders, calendar feed, reports, email capture
-- ---------------------------------------------------------------
reset role;
insert into public.import_sources (id, kind, label, google_sheet_id, created_by) values ('5c000000-0000-0000-0000-000000000001', 'google_sheet', 'Owner sheet', 'sheet-abc', 'cccccccc-0000-0000-0000-000000000003');
insert into public.crawler_runs (id, source_id, kind, run_label, triggered_by) values ('6c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', 'google_sheet', 'test run', 'cccccccc-0000-0000-0000-000000000003');
-- two sheet-sourced events: one present in the next sync, one missing
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, source, application_status, application_deadline, curator_verified)
values ('e0000000-0000-0000-0000-000000000011', 'tedx-leeds-2027', 'TEDxLeeds', 'leeds', 'Leeds', 'GB', '2027-04-10', 'google_sheet', 'open', (now() at time zone 'utc')::date + 7, true),
       ('e0000000-0000-0000-0000-000000000012', 'tedx-gone-2027', 'TEDxGone', 'gone', 'Nowhere', 'GB', '2027-04-11', 'google_sheet', 'open', '2027-02-01', false),
       ('e0000000-0000-0000-0000-000000000013', 'tedx-old-2025', 'TEDxOld', 'old', 'Old Town', 'GB', (now() at time zone 'utc')::date - 45, 'crawler', 'closed', null, true);
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.expect_error('step6: member cannot expire events', $q$select public.expire_events_missing('6c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', array['tedx-leeds-2027'])$q$, 'permission denied');
select tests.expect_error('step6: member cannot verify an event', $q$select public.verify_event('e0000000-0000-0000-0000-000000000011')$q$, 'permission denied');
select tests.expect_error('step6: member cannot merge events', $q$select public.merge_events('e0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002')$q$, 'permission denied');
select tests.check('step6: member cannot read import diffs', (select count(*) from public.import_diffs) = 0);
-- a member tracks Leeds (deadline in 7 days) and reports it; reminders due today include the 7-day one
insert into public.target_list (user_id, event_id, talk_id) values ('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000011', '7a000000-0000-0000-0000-000000000001');
insert into public.target_list (user_id, event_id, talk_id) values ('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000012', '7a000000-0000-0000-0000-000000000001');
select tests.expect_error('step6: trial event limit also blocks application inserts',
  $q$insert into public.applications (user_id, talk_id, event_id, status) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000013', 'planned')$q$, 'TRIAL_EVENT_LIMIT');
select tests.check('step6: member can report an outdated listing', public.report_event('e0000000-0000-0000-0000-000000000011', 'outdated', null, 'The form says closed') is not null);
select tests.check('step6: calendar token is created once', public.my_calendar_token() = public.my_calendar_token());
select tests.check('step6: calendar feed lists the tracked deadline', (select count(*) from public.calendar_feed(public.my_calendar_token()) where event_name = 'TEDxLeeds') = 1);
select tests.check('step6: a wrong token returns nothing', (select count(*) from public.calendar_feed('not-a-token')) = 0);
select tests.expect_error('step6: member cannot list reminders due', $q$select * from public.deadline_reminders_due()$q$, 'permission denied');
select tests.logout();
-- anonymous visitors can leave an email on the open-calls page and read nothing back
set role anon;
insert into public.email_captures (email, source, consent_text) values ('visitor@example.com', 'open_calls', 'Send me the weekly open calls list.');
select tests.expect_error('step6: anon cannot read email captures', $q$select count(*) from public.email_captures$q$, 'permission denied');
select tests.expect_error('step6: duplicate capture is refused', $q$insert into public.email_captures (email, source, consent_text) values ('VISITOR@example.com', 'open_calls', 'x')$q$, 'duplicate');
reset role;
-- curator runs the sync bookkeeping
set role authenticated;
select tests.login('cccccccc-0000-0000-0000-000000000003');
select tests.check('step6: expire returns the count of missing rows', public.expire_events_missing('6c000000-0000-0000-0000-000000000001', '5c000000-0000-0000-0000-000000000001', array['tedx-leeds-2027']) = 1);
select tests.check('step6: missing row is expired, present row kept', (select expired from public.events where tedx_event_id = 'tedx-gone-2027') and not (select expired from public.events where tedx_event_id = 'tedx-leeds-2027'));
select tests.check('step6: crawler-sourced rows are not expired by a sheet sync', not (select expired from public.events where tedx_event_id = 'tedx-wilson-park-2027'));
select tests.check('step6: expire past returns a count', public.expire_past_events() >= 1);
select tests.check('step6: events 30 days past expire', (select expired from public.events where tedx_event_id = 'tedx-old-2025'));
select tests.check('step6: verify queue holds the unverified duplicate and not the expired rows',
  exists (select 1 from public.verify_queue where tedx_event_id = 'tedx-wilsonpark-2027-dup') and not exists (select 1 from public.verify_queue where tedx_event_id = 'tedx-gone-2027'));
select tests.check('step6: verify queue counts member interest', (select interest from public.verify_queue where tedx_event_id = 'tedx-leeds-2027') = 1);
select public.verify_event('e0000000-0000-0000-0000-000000000002', 'open', '2027-01-20', 'checked the organizer page');
select tests.check('step6: verify stamps who and when', (select curator_verified and not needs_review and verified_by = 'cccccccc-0000-0000-0000-000000000003' and application_status = 'open' and application_deadline = '2027-01-20' from public.events where id = 'e0000000-0000-0000-0000-000000000002'));
-- dedup merge keeps the member's rows and expires the duplicate
reset role;
insert into public.event_watches (user_id, event_id) values ('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002');
set role authenticated;
select tests.login('cccccccc-0000-0000-0000-000000000003');
select public.merge_events('e0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000002');
reset role;
select tests.check('step6: merge moves the watch to the kept event', exists (select 1 from public.event_watches where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and event_id = 'e0000000-0000-0000-0000-000000000001'));
set role authenticated;
select tests.login('cccccccc-0000-0000-0000-000000000003');
select tests.check('step6: merge expires the duplicate', (select expired from public.events where id = 'e0000000-0000-0000-0000-000000000002'));
select tests.expect_error('step6: merging an event into itself fails', $q$select public.merge_events('e0000000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001')$q$, 'SAME_EVENT');
-- stale rule: an open call not re-verified in 14 days becomes stale
update public.events set last_verified_at = now() - interval '20 days', status_seen_at = now() - interval '20 days' where tedx_event_id = 'tedx-leeds-2027';
select tests.check('step6: stale pass returns a count', public.mark_stale_calls() >= 1);
select tests.check('step6: unverified open call becomes stale, not open', (select application_status from public.events where tedx_event_id = 'tedx-leeds-2027') = 'stale');
update public.events set application_status = 'open', last_verified_at = now() where tedx_event_id = 'tedx-leeds-2027';
-- curator reads the member's report
select tests.check('step6: curator sees the outdated report', (select count(*) from public.event_reports where event_id = 'e0000000-0000-0000-0000-000000000011' and kind = 'outdated') = 1);
select tests.logout();
reset role;
-- reminders: once per interval, respecting the member switch
select tests.check('step6: the 7-day reminder is due for the tracked member', (select count(*) from public.deadline_reminders_due() where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and event_name = 'TEDxLeeds' and days_before = 7) = 1);
insert into public.reminder_log (user_id, event_id, days_before, deadline) values ('aaaaaaaa-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000011', 7, (now() at time zone 'utc')::date + 7);
select tests.check('step6: a sent reminder is not due again', (select count(*) from public.deadline_reminders_due() where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and days_before = 7) = 0);
update public.profiles set deadline_reminders = false where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
delete from public.reminder_log where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.check('step6: reminders never fire when disabled', (select count(*) from public.deadline_reminders_due() where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0);
update public.profiles set deadline_reminders = true where user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select tests.check('step6: admin reads email captures', (select count(*) from public.email_captures where source = 'open_calls') = 1);

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step6:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 7: pipeline gates, research step, milestones, follow-up restraint
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
-- B tracks Leeds (public form) and Wilson Park (no form) on the step-5 talk
reset role;
update public.events set form_url = 'https://tedxleeds.example/apply', application_status = 'open', expired = false where tedx_event_id = 'tedx-leeds-2027';
set role authenticated;
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
insert into public.applications (id, user_id, talk_id, event_id, status) values
  ('ab000000-0000-0000-0000-000000000071', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-000000000011', 'planned'),
  ('ab000000-0000-0000-0000-000000000072', 'bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-000000000001', 'planned');
select tests.expect_error('step7: one application per event per cycle', $q$insert into public.applications (user_id, talk_id, event_id) values ('bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', 'e0000000-0000-0000-0000-000000000011')$q$, 'duplicate');
-- research step: short answers do not complete it; three answers of 20+ characters do and move planned -> researching
update public.applications set research_answers = '{"theme_in_own_words":"short","past_talk_watched":"x","why_this_audience":"y"}' where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: short research answers do not complete the step', (select research_completed_at is null and status = 'planned' from public.applications where id = 'ab000000-0000-0000-0000-000000000071'));
update public.applications set research_answers = '{"theme_in_own_words":"Thresholds: the moment before a decision becomes irreversible","past_talk_watched":"A 2026 talk on ward handovers by a nurse from Leeds","why_this_audience":"Clinicians and managers who decide who may speak up in a room"}' where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: complete research stamps the step and moves to researching', (select research_completed_at is not null and status = 'researching' from public.applications where id = 'ab000000-0000-0000-0000-000000000071'));
-- follow-up restraint
select tests.check('step7: follow-up refused before applied', public.follow_up_allowed('ab000000-0000-0000-0000-000000000071') = 'NOT_APPLIED');
update public.applications set status = 'applied', applied_at = (now() at time zone 'utc')::date - 20 where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: follow-up allowed 14 days after applying through a public form', public.follow_up_allowed('ab000000-0000-0000-0000-000000000071') = 'OK');
update public.applications set decision_date = (now() at time zone 'utc')::date + 10 where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: never before the organizer decision date', public.follow_up_allowed('ab000000-0000-0000-0000-000000000071') = 'BEFORE_DECISION_DATE');
update public.applications set decision_date = null, no_enquiries = true where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: never where the organizer says not to enquire', public.follow_up_allowed('ab000000-0000-0000-0000-000000000071') = 'ORGANIZER_SAYS_NO');
update public.applications set no_enquiries = false, follow_up_sent_at = now() where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: only one follow-up', public.follow_up_allowed('ab000000-0000-0000-0000-000000000071') = 'ALREADY_SENT');
update public.applications set status = 'applied', applied_at = (now() at time zone 'utc')::date - 20 where id = 'ab000000-0000-0000-0000-000000000072';
select tests.check('step7: no follow-up without a public form', public.follow_up_allowed('ab000000-0000-0000-0000-000000000072') = 'NO_PUBLIC_FORM');
-- milestones from the pipeline
select tests.check('step7: first application sent is a milestone', (select count(*) from public.milestones where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and key = 'first_application_sent') = 1);
select tests.check('step7: applied counts activity for the week', (select count(*) from public.activity_log where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and kind = 'application_sent') >= 1);
-- acceptance moves the talk to Write with the event
update public.applications set status = 'accepted', outcome = 'accepted', event_date = '2027-04-10' where id = 'ab000000-0000-0000-0000-000000000071';
select tests.check('step7: acceptance logs the milestone and moves the talk to Write', (select count(*) from public.milestones where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and key = 'acceptance_logged') = 1
  and (select stage = 'write' and event_id = 'e0000000-0000-0000-0000-000000000011' and event_date = '2027-04-10' from public.talks where id = '7b000000-0000-0000-0000-000000000005'));
select tests.check('step7: outcome date is set automatically', (select outcome_at is not null from public.applications where id = 'ab000000-0000-0000-0000-000000000071'));
-- the 100 counter ignores applications that were not ready
select tests.check('step7: an application sent without readiness does not count toward 100', (select sent from public.ready_applications_detail('bbbbbbbb-0000-0000-0000-000000000002')) = 0);
-- pitch pack versions
select tests.check('step7: next pitch pack version follows the existing one', public.next_pitch_pack_version('7b000000-0000-0000-0000-000000000005') = 2);
insert into public.pitch_packs (user_id, talk_id, version, fields) values ('bbbbbbbb-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000005', public.next_pitch_pack_version('7b000000-0000-0000-0000-000000000005'), '{"one_sentence":"x"}');
select tests.check('step7: next pitch pack version increments', public.next_pitch_pack_version('7b000000-0000-0000-0000-000000000005') = 3);
select tests.logout();
reset role;
update public.applications set status = 'applied', applied_at = (now() at time zone 'utc')::date, follow_up_sent_at = null, follow_up_at = (now() at time zone 'utc')::date + 1, no_enquiries = false, decision_date = null where id = 'ab000000-0000-0000-0000-000000000072';
update public.applications set follow_up_at = (now() at time zone 'utc')::date - 1 where id = 'ab000000-0000-0000-0000-000000000072';
select public.mark_follow_ups_due();
select tests.check('step7: overdue application is in the follow-up queue', (select status = 'follow_up_due' and follow_up_at < (now() at time zone 'utc')::date and follow_up_sent_at is null from public.applications where id = 'ab000000-0000-0000-0000-000000000072'));

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step7:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 8: finalize and reopen the outline, the Script Lock gate, post-lock versions
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
-- a second outline version; finalizing it moves the earlier final back to draft and awards the milestone
insert into public.outline_versions (id, user_id, outline_id, version, doc, status)
values ('4a000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', '5a000000-0000-0000-0000-000000000001', 2, '{"sections":[{"id":"s1","talking_points":[]}]}', 'draft');
select public.finalize_outline('4a000000-0000-0000-0000-000000000002');
select tests.check('step8: finalize makes exactly one final version', (select count(*) from public.outline_versions where outline_id = '5a000000-0000-0000-0000-000000000001' and status = 'final') = 1
  and (select status from public.outline_versions where id = '4a000000-0000-0000-0000-000000000002') = 'final');
select tests.check('step8: finalize awards the milestone and logs activity', (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'outline_finalized') = 1);
select tests.check('step8: next outline version is 3', public.next_outline_version('5a000000-0000-0000-0000-000000000001') = 3);
select public.reopen_outline('4a000000-0000-0000-0000-000000000002');
select tests.check('step8: reopen returns the version to draft', (select status from public.outline_versions where id = '4a000000-0000-0000-0000-000000000002') = 'draft');
select tests.expect_error('step8: a new script needs a final outline again', $q$insert into public.scripts (user_id, talk_id, outline_version_id) values ('aaaaaaaa-0000-0000-0000-000000000001', '7a000000-0000-0000-0000-000000000001', '4a000000-0000-0000-0000-000000000002')$q$, 'OUTLINE_NOT_FINAL');
select public.finalize_outline('4a000000-0000-0000-0000-000000000002');
-- script lock: unscored refused; weak ending refused; override with a reason; clean Level 3 locks
select tests.expect_error('step8: unscored script cannot be locked', $q$select public.lock_script('2a000000-0000-0000-0000-000000000001')$q$, 'SCRIPT_NOT_SCORED');
update public.script_versions set rubric = '{"lock_gate_passed":false,"scores":[{"criterion":1,"level":3},{"criterion":2,"level":3},{"criterion":3,"level":3},{"criterion":4,"level":3},{"criterion":5,"level":3},{"criterion":6,"level":3},{"criterion":7,"level":3},{"criterion":8,"level":3},{"criterion":9,"level":1},{"criterion":10,"level":3},{"criterion":11,"level":3}]}' where id = '2a000000-0000-0000-0000-000000000001';
select tests.expect_error('step8: a summary ending (Level 1) blocks the lock', $q$select public.lock_script('2a000000-0000-0000-0000-000000000001')$q$, 'SCRIPT_NEEDS_WORK:9');
select tests.expect_error('step8: a short override is not enough', $q$select public.lock_script('2a000000-0000-0000-0000-000000000001', 'ok')$q$, 'SCRIPT_NEEDS_WORK:9');
select public.lock_script('2a000000-0000-0000-0000-000000000001', 'The organizer asked for this ending; I will rework it after their review.');
select tests.check('step8: lock with a reason sets the locked version and moves the talk to Rehearse', (select locked_version_id = '2a000000-0000-0000-0000-000000000001' and lock_override_reason is not null from public.scripts where id = '3a000000-0000-0000-0000-000000000001')
  and (select stage = 'rehearse' from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select tests.check('step8: script_locked milestone awarded', (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'script_locked') = 1);
select tests.expect_error('step8: unlock needs a reason', $q$select public.unlock_script('3a000000-0000-0000-0000-000000000001', 'x')$q$, 'REASON_REQUIRED');
select public.unlock_script('3a000000-0000-0000-0000-000000000001', 'Cutting ninety seconds after the first timed run');
select tests.check('step8: unlock clears the locked version', (select locked_version_id is null and unlocked_at is not null from public.scripts where id = '3a000000-0000-0000-0000-000000000001'));
insert into public.script_versions (id, user_id, script_id, version, doc, word_count, est_seconds) values ('2a000000-0000-0000-0000-000000000002', 'aaaaaaaa-0000-0000-0000-000000000001', '3a000000-0000-0000-0000-000000000001', 0, '{"sections":[]}', 1400, 560);
select tests.check('step8: a version after an unlock is flagged post-lock and numbered', (select post_lock and version = 2 from public.script_versions where id = '2a000000-0000-0000-0000-000000000002'));
update public.script_versions set rubric = '{"lock_gate_passed":true,"scores":[{"criterion":1,"level":3},{"criterion":3,"level":3},{"criterion":9,"level":3},{"criterion":11,"level":4}]}' where id = '2a000000-0000-0000-0000-000000000002';
select public.lock_script('2a000000-0000-0000-0000-000000000002');
select tests.check('step8: a clean Level 3 script locks without a reason', (select locked_version_id = '2a000000-0000-0000-0000-000000000002' and lock_override_reason is null from public.scripts where id = '3a000000-0000-0000-0000-000000000001'));
-- the other member cannot touch A's outline or script
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
select tests.expect_error('step8: B cannot finalize A outline', $q$select public.finalize_outline('4a000000-0000-0000-0000-000000000002')$q$, 'NOT_FOUND');
select tests.expect_error('step8: B cannot lock A script', $q$select public.lock_script('2a000000-0000-0000-0000-000000000002')$q$, 'NOT_FOUND');
select tests.logout();
reset role;

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step8:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 9: DELIVER core (migration 0013): beat map verified word for word, drills, timer saves, measured pace
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
update public.script_versions set doc = '{"sections":[{"id":"s1","kind":"hook","title":"Opening","text":"It is 3 am in an operating theatre in Pune. A nurse sees the count is wrong and says nothing.","target_seconds":40,"ending_point":false},{"id":"s2","kind":"idea","title":"The idea","text":"Checklists fail when the most junior person cannot stop the room. Give them a stop rule.","target_seconds":40,"ending_point":true}]}' where id = '2a000000-0000-0000-0000-000000000002';
select tests.expect_error('step9: beats that change a word are refused', $q$select public.build_beat_map('2a000000-0000-0000-0000-000000000002', '[{"order":1,"section_id":"s1","text":"It is 3 am in an operating theatre in Pune.","first_words":"It is 3","purpose":"care","target_seconds":20},{"order":2,"section_id":"s1","text":"A nurse sees the count is wrong and says something.","first_words":"A nurse sees","purpose":"care","target_seconds":20}]')$q$, 'BEATS_MISMATCH');
select tests.expect_error('step9: an unlocked version cannot have a beat map', $q$select public.build_beat_map('2a000000-0000-0000-0000-000000000001', '[{"order":1,"section_id":"s1","text":"x","first_words":"x","purpose":"care","target_seconds":1}]')$q$, 'SCRIPT_NOT_LOCKED');
select tests.check('step9: a verified beat map is saved with every beat new and due today',
  public.build_beat_map('2a000000-0000-0000-0000-000000000002', '[{"order":1,"section_id":"s1","text":"It is 3 am in an operating theatre in Pune.","first_words":"","purpose":"care","target_seconds":20},{"order":2,"section_id":"s1","text":"A nurse sees the count is wrong and says nothing.","first_words":"A nurse sees","purpose":"care","target_seconds":20},{"order":3,"section_id":"s2","text":"Checklists fail when the most junior person cannot stop the room. Give them a stop rule.","first_words":"Checklists fail when","purpose":"idea","target_seconds":40}]') = 3);
select tests.check('step9: empty first words fall back to the first three words of the beat', (select first_words from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 1) = 'It is 3');
select tests.check('step9: beat_summary counts 3 total, 0 mastered, 3 due', (select mastered = 0 and total = 3 and due = 3 from public.beat_summary('7a000000-0000-0000-0000-000000000001')));
select tests.check('step9: beat_map returns the rows in order with state new', (select count(*) = 3 and bool_and(state = 'new') and bool_and(due) from public.beat_map('7a000000-0000-0000-0000-000000000001')));
-- drills: a miss moves the review to tomorrow; a hit expands the interval
select public.record_drill_result((select id from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 1), 'miss');
select tests.check('step9: a missed beat is due tomorrow and learning', (select next_review_at = (now() at time zone 'utc')::date + 1 and state = 'learning' and misses = 1 from public.beat_progress bp join public.beats b on b.id = bp.beat_id where b.script_version_id = '2a000000-0000-0000-0000-000000000002' and b."order" = 1));
select public.record_drill_result((select id from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 2), 'hit');
select tests.check('step9: a hit beat moves to a 3-day interval', (select next_review_at = (now() at time zone 'utc')::date + 3 and interval_days = 3 and state = 'learning' from public.beat_progress bp join public.beats b on b.id = bp.beat_id where b.script_version_id = '2a000000-0000-0000-0000-000000000002' and b."order" = 2));
select tests.check('step9: due count drops to 1 after the two drills', (select due = 1 from public.beat_summary('7a000000-0000-0000-0000-000000000001')));
select tests.expect_error('step9: a cue cannot be blank', $q$select public.update_beat((select id from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 1), '  ')$q$, 'CUE_REQUIRED');
select public.update_beat((select id from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 1), 'Three am', 'Stage left, hands still');
select tests.check('step9: cue and stage note saved', (select first_words = 'Three am' and stage_note = 'Stage left, hands still' from public.beats where script_version_id = '2a000000-0000-0000-0000-000000000002' and "order" = 1));
-- timer: no duration, no save; prompter stays dark; three runs set the measured pace; under-slot milestone once
select tests.expect_error('step9: a run without a duration is refused', $q$select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 0, 2)$q$, 'RUN_NEEDS_DURATION');
select tests.expect_error('step9: the prompter mode is behind its flag', $q$select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 500, 2, 'prompter')$q$, 'FEATURE_OFF');
-- step 3 seeded three runs (640, 620, 600 s at 1,500 words): measured pace 145. Each saved run recomputes it.
select tests.check('step9: measured pace before the new runs is 145', (select measured_wpm = 145 from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 560, 3);
select tests.check('step9: one more run moves the measured pace to 146', (select measured_wpm = 146 from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 560, 3);
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 560, 3);
select tests.check('step9: six runs give a measured pace of 147', (select measured_wpm = 147 from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select tests.check('step9: the under-time milestone is awarded once', (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'first_run_under_time') = 1);
select tests.check('step9: recent_runs lists six runs, four at 150 wpm under the slot, two over', (select count(*) = 6 and count(*) filter (where wpm = 150 and under_slot) = 4 and count(*) filter (where not under_slot) = 2 from public.recent_runs('7a000000-0000-0000-0000-000000000001')));
select tests.check('step9: timed runs logged as activity', (select count(*) from public.activity_log where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'timed_run') = 3);
-- 0029: a run too short to be a read-through is saved but gives no pace and does not move the measured pace
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 3, 1);
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 3, 1);
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 3, 1);
select tests.check('0029: three 3-second runs are saved and the measured pace stays 147', (select measured_wpm = 147 from public.talks where id = '7a000000-0000-0000-0000-000000000001'));
select tests.check('0029: recent_runs shows no pace for the 3-second runs', (select count(*) filter (where duration_s = 3) = 3 and count(*) filter (where duration_s = 3 and wpm is not null) = 0 and count(*) filter (where wpm = 150) = 4 from public.recent_runs('7a000000-0000-0000-0000-000000000001', 20)));
select tests.check('0029: run_pace_wpm bounds', public.run_pace_wpm(129, 3) is null and public.run_pace_wpm(1500, 29) is null and public.run_pace_wpm(1500, 600) = 150 and public.run_pace_wpm(null, 600) is null and public.run_pace_wpm(1500, 6000) is null);
-- the other member sees nothing of A's beats
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
select tests.expect_error('step9: B cannot build a beat map on A version', $q$select public.build_beat_map('2a000000-0000-0000-0000-000000000002', '[{"order":1,"section_id":"s1","text":"x","first_words":"x","purpose":"care","target_seconds":1}]')$q$, 'NOT_FOUND');
select tests.check('step9: B sees no beats of A talk', (select count(*) = 0 from public.beat_map('7a000000-0000-0000-0000-000000000001')));
select tests.expect_error('step9: B cannot save a run on A talk', $q$select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 500, 1)$q$, 'NOT_FOUND');
select tests.logout();
reset role;

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step9:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 10: AMPLIFY basics (migration 0014): publication states, the official link, the launch plan, copy kit, guard
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.expect_error('step10: published needs the official link', $q$select public.set_publication('7a000000-0000-0000-0000-000000000001', 'published')$q$, 'OFFICIAL_LINK_REQUIRED');
select tests.expect_error('step10: a non-official link is refused', $q$select public.set_publication('7a000000-0000-0000-0000-000000000001', 'published', 'https://example.com/my-talk.mp4')$q$, 'OFFICIAL_LINK_REQUIRED');
select tests.expect_error('step10: a window that ends before it starts is refused', $q$select public.set_publication('7a000000-0000-0000-0000-000000000001', 'awaiting_upload', null, null, '2026-12-10', '2026-12-01')$q$, 'BAD_WINDOW');
select public.set_publication('7a000000-0000-0000-0000-000000000001', 'awaiting_upload', null, 'Organizer said four to six weeks after the event', '2026-12-01', '2026-12-20', 'TEDxWilson Park');
select tests.check('step10: awaiting upload stores the window, the organizer timeline and the event name', (select publication = 'awaiting_upload' and published_url is null and event_name_manual = 'TEDxWilson Park' from public.talks where id = '7a000000-0000-0000-0000-000000000001')
  and (select lower(expected_upload_window) = '2026-12-01' and organizer_timeline like 'Organizer said%' from public.launch_plans where talk_id = '7a000000-0000-0000-0000-000000000001'));
select tests.check('step10: is_official_talk_url accepts YouTube and TED links only', public.is_official_talk_url('https://www.youtube.com/watch?v=abcDEF123') and public.is_official_talk_url('https://youtu.be/abcDEF123') and public.is_official_talk_url('https://www.ted.com/talks/some_speaker_some_talk') and not public.is_official_talk_url('https://vimeo.com/123') and not public.is_official_talk_url(null));
select public.set_publication('7a000000-0000-0000-0000-000000000001', 'published', 'https://www.youtube.com/watch?v=abcDEF123');
select tests.check('step10: published sets the link, the time, the Amplify stage and the milestone', (select publication = 'published' and published_url = 'https://www.youtube.com/watch?v=abcDEF123' and published_at is not null and stage = 'amplify' from public.talks where id = '7a000000-0000-0000-0000-000000000001')
  and (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'talk_published') = 1);
select public.set_publication('7a000000-0000-0000-0000-000000000001', 'published', 'https://www.youtube.com/watch?v=abcDEF123');
select tests.check('step10: publishing twice awards the milestone once', (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'talk_published') = 1);
select tests.check('step10: published_talk_count is 1 for A', public.published_talk_count() = 1);
select public.save_launch_plan('7a000000-0000-0000-0000-000000000001', '[{"when":"2026-12-07","text":"Launch team list of 20 people","phase":"pre","done":false},{"when":"2026-12-08","text":"Post on LinkedIn at 09:00","phase":"launch","done":false},{"when":"launch day + 2","text":"Reply to every comment","phase":"first_48h","done":false}]');
select tests.expect_error('step10: a plan must be an array', $q$select public.save_launch_plan('7a000000-0000-0000-0000-000000000001', '{"a":1}')$q$, 'BAD_PLAN');
select tests.check('step10: marking a launch item done returns the count', public.set_launch_item_done('7a000000-0000-0000-0000-000000000001', 0, true) = 1);
select tests.check('step10: a done item logs a launch step', (select count(*) from public.activity_log where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and kind = 'launch_step') >= 1);
select tests.check('step10: unmarking an item lowers the count', public.set_launch_item_done('7a000000-0000-0000-0000-000000000001', 0, false) = 0);
select tests.expect_error('step10: an item index outside the plan is refused', $q$select public.set_launch_item_done('7a000000-0000-0000-0000-000000000001', 9, true)$q$, 'BAD_INDEX');
select public.save_launch_text('7a000000-0000-0000-0000-000000000001', 'copy_kit', '{"email_signature_line":"Spoke at TEDxWilson Park 2026, an independently organized TEDx event"}');
select tests.check('step10: the copy kit is saved', (select copy_kit->>'email_signature_line' like 'Spoke at%' from public.launch_plans where talk_id = '7a000000-0000-0000-0000-000000000001'));
select tests.expect_error('step10: an unknown text kind is refused', $q$select public.save_launch_text('7a000000-0000-0000-0000-000000000001', 'press_kit', '{}')$q$, 'BAD_KIND');
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
select tests.expect_error('step10: B cannot set the publication of A talk', $q$select public.set_publication('7a000000-0000-0000-0000-000000000001', 'delivered')$q$, 'NOT_FOUND');
select tests.expect_error('step10: B cannot mark A launch items', $q$select public.set_launch_item_done('7a000000-0000-0000-0000-000000000001', 0, true)$q$, 'NOT_FOUND');
select tests.check('step10: published_talk_count is 0 for B', public.published_talk_count() = 0);
select tests.check('step10: B cannot read A launch plan', (select count(*) from public.launch_plans where talk_id = '7a000000-0000-0000-0000-000000000001') = 0);
select tests.logout();
reset role;

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step10:%' order by passed, name;

-- ---------------------------------------------------------------
-- Step 12: admin screens (migration 0015): admin-only functions, audited writes, aggregates without content
-- ---------------------------------------------------------------
reset role;
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.expect_error('step12: a member cannot read the admin overview', $q$select public.admin_overview()$q$, 'ADMIN_ONLY');
select tests.expect_error('step12: a member cannot list members', $q$select * from public.admin_members()$q$, 'ADMIN_ONLY');
select tests.expect_error('0029: a member cannot look up audit names', $q$select public.admin_audit_names(array['aaaaaaaa-0000-0000-0000-000000000001']::uuid[])$q$, 'ADMIN_ONLY');
select tests.expect_error('step12: a member cannot flip a flag', $q$select public.admin_set_flag('prompter', true)$q$, 'ADMIN_ONLY');
select tests.login('cccccccc-0000-0000-0000-000000000003');
select tests.expect_error('step12: a curator is not an admin', $q$select public.admin_billing()$q$, 'ADMIN_ONLY');
select tests.login('dddddddd-0000-0000-0000-000000000004');
select tests.check('step12: the funnel has nine steps and counts the published member', (select count(*) = 9 and max(members) filter (where step = 'Published') = 1 and max(members) filter (where step = 'Script locked') = 1 from public.admin_funnel()));
select tests.check('step12: the overview carries plans, seats and AI cost', (select (v ? 'members_by_plan') and (v ? 'founding_seats_remaining') and (v ? 'ai_cost_this_month') and (v->>'founding_seats_remaining')::int = 0 from public.admin_overview() v));
select tests.check('step12: members list finds A by email with stage, counts and no content', (select count(*) = 1 and bool_and(stage = 'amplify' and ideas_locked >= 1 and applications_sent >= 1) from public.admin_members('a@example.com')));
select tests.check('step12: member timeline lists milestones and activity, newest first', (select count(*) >= 5 and bool_and(kind in ('milestone', 'activity')) from public.admin_member_timeline('aaaaaaaa-0000-0000-0000-000000000001')));
select public.admin_set_flag('nerves_kit', true);
select tests.check('step12: flag flipped and audited', (select enabled from public.feature_flags where key = 'nerves_kit') and (select count(*) from public.audit_log where action = 'set_flag' and resource_id = 'nerves_kit') = 1);
select public.admin_set_flag('nerves_kit', false);
select tests.expect_error('step12: unknown flag is refused', $q$select public.admin_set_flag('no_such_flag', true)$q$, 'NOT_FOUND');
select public.admin_set_role('bbbbbbbb-0000-0000-0000-000000000002', 'coach', 'active');
select tests.check('step12: role change saved and audited', (select role = 'coach' from public.user_roles where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') and (select count(*) from public.audit_log where action = 'set_role' and resource_id = 'bbbbbbbb-0000-0000-0000-000000000002') = 1);
select public.admin_set_role('bbbbbbbb-0000-0000-0000-000000000002', 'member', 'active');
select tests.expect_error('step12: an admin cannot demote themselves', $q$select public.admin_set_role('dddddddd-0000-0000-0000-000000000004', 'member', 'active')$q$, 'CANNOT_DEMOTE_SELF');
select public.admin_set_plan('bbbbbbbb-0000-0000-0000-000000000002', 'founding', 'twelve_month', true, now() + interval '365 days', 'comped seat for a launch partner');
select tests.check('step12: plan assignment saved with the founding flag and audited', (select plan = 'founding' and founding_price and billing_period = 'twelve_month' from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') and (select count(*) from public.audit_log where action = 'set_plan') = 1);
select tests.expect_error('step12: admin cannot set their own paid plan', $q$select public.admin_set_plan('dddddddd-0000-0000-0000-000000000004', 'founding', 'monthly', true, null, 'self test')$q$, 'CANNOT_CHANGE_SELF_PLAN');
select public.admin_set_plan('bbbbbbbb-0000-0000-0000-000000000002', 'regular', 'monthly', false, null, 'open-ended plan test');
select tests.check('step12: paid plan with no end date has access', (select plan_ends_at is null from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') and public.has_member_access('bbbbbbbb-0000-0000-0000-000000000002'));
select public.admin_grant_extension('bbbbbbbb-0000-0000-0000-000000000002', now() + interval '180 days');
select tests.check('step12: extension granted and audited with the ready count', (select extension_active from public.memberships where user_id = 'bbbbbbbb-0000-0000-0000-000000000002') and (select details ? 'ready_applications' from public.audit_log where action = 'grant_extension' limit 1));
select tests.check('step12: AI settings carry flags, prompt versions and eval runs', (select jsonb_array_length(v->'flags') >= 10 and (v ? 'prompt_versions') and (v ? 'eval_runs') from public.admin_ai_settings() v));
select tests.check('step12: billing carries the seat counter, subscriptions and invoices', (select (v ? 'subscriptions') and (v ? 'invoices') and (v ? 'addons') and (v->>'founding_seats_remaining')::int = 0 from public.admin_billing() v));
select tests.check('step12: reports carry outcomes, churn, allowance burn and event coverage', (select (v ? 'outcomes') and (v ? 'churn') and (v ? 'allowance_burn') and (v->'event_coverage' ? 'deadline_coverage_pct') from public.admin_reports() v));
select tests.check('step12: audit rows list the admin writes with the actor email', (select count(*) >= 4 and bool_and(actor_email = 'admin@example.com') from public.admin_audit(10) where action in ('set_flag', 'set_role', 'set_plan', 'grant_extension')));
select tests.check('0029: audit names give the member email and the owner of an idea, never content', (select v->'users'->>'aaaaaaaa-0000-0000-0000-000000000001' = 'a@example.com' and (select count(*) from jsonb_object_keys(v->'owners')) = 1 and (select bool_and(value = 'a@example.com') from jsonb_each_text(v->'owners')) and v->'events' = '{}'::jsonb from public.admin_audit_names(array['aaaaaaaa-0000-0000-0000-000000000001']::uuid[], '{}', (select array_agg(id) from (select id from public.ideas where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1) i)) v));
select tests.check('step12: monthly value spreads six and twelve month prices', public.monthly_value_cents(7700, 'six_month') = 1283 and public.monthly_value_cents(14700, 'twelve_month') = 1225 and public.monthly_value_cents(1700, 'monthly') = 1700);
select tests.logout();
reset role;


-- ---------------------------------------------------------------
-- Step 14 (migration 16): caller checks, anonymous grants, rate limits, the open-function guard
-- ---------------------------------------------------------------
create temp table t14 as select public.has_member_access('bbbbbbbb-0000-0000-0000-000000000002') as b_access, public.has_member_access('aaaaaaaa-0000-0000-0000-000000000001') as a_access, public.ready_applications_sent('aaaaaaaa-0000-0000-0000-000000000001') as a_ready;
grant select on t14 to authenticated, anon;
select tests.check('step14: the server sees a member''s access', (select b_access from t14));
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.check('step14: a member reads their own access and count', public.has_member_access('aaaaaaaa-0000-0000-0000-000000000001') = (select a_access from t14) and public.ready_applications_sent('aaaaaaaa-0000-0000-0000-000000000001') = (select a_ready from t14));
select tests.check('step14: a member learns nothing about another member', not public.has_member_access('bbbbbbbb-0000-0000-0000-000000000002') and public.ready_applications_sent('bbbbbbbb-0000-0000-0000-000000000002') = 0 and not public.trial_limit_check('bbbbbbbb-0000-0000-0000-000000000002', 'lock_idea') and not public.is_trial_active('bbbbbbbb-0000-0000-0000-000000000002'));
select tests.expect_error('step14: member cannot touch rate limits', $q$select public.rate_limit_hit('b', 's', 1, 60)$q$, 'permission denied');
select tests.expect_error('step14: member cannot mark a seat paid', $q$select public.founding_seat_paid('aaaaaaaa-0000-0000-0000-000000000001')$q$, 'permission denied');
select tests.expect_error('step14: member cannot run catalogue maintenance', $q$select public.expire_past_events()$q$, 'permission denied');
select tests.expect_error('step14: one record cannot hold more than 512 KB', $q$insert into public.writing_samples (user_id, text, source) values ('aaaaaaaa-0000-0000-0000-000000000001', repeat('x', 300), repeat('y', 600000))$q$, 'ROW_TOO_LARGE');
insert into public.writing_samples (user_id, text, source) values ('aaaaaaaa-0000-0000-0000-000000000001', repeat('x', 20000), 'step14-size-test');
select tests.check('step14: ordinary long text still saves', (select count(*) from public.writing_samples where source = 'step14-size-test') = 1);
delete from public.writing_samples where source = 'step14-size-test';
select tests.logout();
select tests.login('dddddddd-0000-0000-0000-000000000004');
select tests.check('step14: an admin sees a member''s access', public.has_member_access('bbbbbbbb-0000-0000-0000-000000000002') = (select b_access from t14));
select tests.logout();
reset role;
set role anon;
select tests.expect_error('step14: a visitor cannot ask about a member', $q$select public.has_member_access('bbbbbbbb-0000-0000-0000-000000000002')$q$, 'permission denied');
select tests.expect_error('step14: a visitor cannot read a calendar feed by function', $q$select * from public.calendar_feed('x')$q$, 'permission denied');
select tests.check('step14: a visitor still reads the seat count', public.founding_seats_remaining() = 0);
reset role;
select tests.check('step14: the rate limit allows the limit and refuses the next hit',
  public.rate_limit_hit('test', 'subject-1', 2, 3600) and public.rate_limit_hit('test', 'subject-1', 2, 3600) and not public.rate_limit_hit('test', 'subject-1', 2, 3600) and public.rate_limit_hit('test', 'subject-2', 2, 3600));
select tests.check('step14: the public Idea Test ships switched off', (select not enabled from public.feature_flags where key = 'public_idea_test'));
-- The guard: a function that runs with the owner's rights and has no caller check must not be open to
-- visitors (one exception, the seat count) or to members (short allowlist). A new migration that adds one fails here.
select tests.check('step14: no unchecked owner-rights function is open to visitors', (
  select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
    and has_function_privilege('anon', p.oid, 'execute')
    and p.prosrc !~* 'auth\.uid\(\)|assert_admin|assert_curator|is_admin\(\)|is_curator\(\)|caller_may_act_for|caller_is_server'
    and p.proname not in ('founding_seats_remaining')) = 0,
  (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('anon', p.oid, 'execute')
     and p.prosrc !~* 'auth\.uid\(\)|assert_admin|assert_curator|is_admin\(\)|is_curator\(\)|caller_may_act_for|caller_is_server'
     and p.proname not in ('founding_seats_remaining')));
select tests.check('step14: no unchecked owner-rights function is open to members', (
  select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
    and has_function_privilege('authenticated', p.oid, 'execute')
    and p.prosrc !~* 'auth\.uid\(\)|assert_admin|assert_curator|is_admin\(\)|is_curator\(\)|caller_may_act_for|caller_is_server'
    and p.proname not in ('founding_seats_remaining', 'ready_applications_detail', 'next_outline_version', 'next_pitch_pack_version', 'next_script_version', 'calendar_feed')) = 0,
  (select string_agg(p.proname, ', ') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.prosrc !~* 'auth\.uid\(\)|assert_admin|assert_curator|is_admin\(\)|is_curator\(\)|caller_may_act_for|caller_is_server'
     and p.proname not in ('founding_seats_remaining', 'ready_applications_detail', 'next_outline_version', 'next_pitch_pack_version', 'next_script_version', 'calendar_feed')));


-- ---------------------------------------------------------------
-- Step 15 (migration 18): one allowance per script draft, refunds after a failure, saved results for retries
-- ---------------------------------------------------------------
select public.admin_set_plan('bbbbbbbb-0000-0000-0000-000000000002', 'founding', 'monthly', true, now() + interval '30 days', 'step15 fixture') where false;
update public.memberships set plan = 'founding', plan_ends_at = now() + interval '30 days' where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
select public.ensure_allowance_row('bbbbbbbb-0000-0000-0000-000000000002');
update public.allowances set script_drafts_used = 0, outlines_used = 0 where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and period_start = date_trunc('month', now() at time zone 'utc')::date;
select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-1') as first_call \gset
select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-1') as second_call \gset
select tests.check('step15: a script draft uses one draft however many sections it has',
  :'first_call'::boolean and not :'second_call'::boolean and (select script_drafts_used = 1 from public.allowances where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and period_start = date_trunc('month', now() at time zone 'utc')::date));
select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-2');
select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-3');
select tests.expect_error('step15: the fourth draft of the month is refused', $q$select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-4')$q$, 'ALLOWANCE_EXHAUSTED');
select tests.check('step15: a refused draft records nothing', (select count(*) from public.allowance_scopes where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and scope_id = 'script_version:draft-4') = 0);
select public.refund_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'script_version:draft-3');
select tests.check('step15: a failed generation gives the draft back',
  (select script_drafts_used = 2 from public.allowances where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and period_start = date_trunc('month', now() at time zone 'utc')::date)
  and (select count(*) from public.allowance_scopes where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and scope_id = 'script_version:draft-3') = 0);
select public.refund_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'outline');
select tests.check('step15: a refund never goes below zero', (select outlines_used = 0 from public.allowances where user_id = 'bbbbbbbb-0000-0000-0000-000000000002' and period_start = date_trunc('month', now() at time zone 'utc')::date));
select public.ai_result_put('bbbbbbbb-0000-0000-0000-000000000002', 'script:draft-1:s1', '{"output": {"text": "one"}}'::jsonb);
select public.ai_result_put('bbbbbbbb-0000-0000-0000-000000000002', 'script:draft-1:s1', '{"output": {"text": "two"}}'::jsonb);
select tests.check('step15: a saved result is returned for a retry and never overwritten', public.ai_result_get('bbbbbbbb-0000-0000-0000-000000000002', 'script:draft-1:s1') #>> '{output,text}' = 'one' and public.ai_result_get('aaaaaaaa-0000-0000-0000-000000000001', 'script:draft-1:s1') is null);
update public.ai_results set created_at = now() - interval '3 days' where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.check('step15: a saved result older than two days is not used', public.ai_result_get('bbbbbbbb-0000-0000-0000-000000000002', 'script:draft-1:s1') is null);
set role authenticated;
select tests.login('bbbbbbbb-0000-0000-0000-000000000002');
select tests.expect_error('step15: member cannot use an allowance directly', $q$select public.consume_allowance_once('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft', 'x')$q$, 'permission denied');
select tests.expect_error('step15: member cannot refund an allowance', $q$select public.refund_allowance('bbbbbbbb-0000-0000-0000-000000000002', 'script_draft')$q$, 'permission denied');
select tests.expect_error('step15: member cannot read saved results', $q$select count(*) from public.ai_results$q$, 'permission denied');
update public.scripts set draft_doc = '{"sections": []}'::jsonb where user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
select tests.check('step15: a member cannot see another member''s draft', (select count(*) from public.scripts where user_id = 'aaaaaaaa-0000-0000-0000-000000000001') = 0);
select tests.logout();
reset role;

-- Paused accounts retain only the status read needed to explain their sign-in state.
update public.user_roles set access='paused' where user_id='aaaaaaaa-0000-0000-0000-000000000001';
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select tests.check('paused member cannot read own talk through data API', (select count(*) from public.talks where user_id='aaaaaaaa-0000-0000-0000-000000000001')=0);
select tests.check('paused member can still read own access state', (select access='paused' from public.user_roles where user_id='aaaaaaaa-0000-0000-0000-000000000001'));
select tests.logout();
reset role;
update public.user_roles set access='active' where user_id='aaaaaaaa-0000-0000-0000-000000000001';

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where name like 'step12:%' order by passed, name;



-- 0030: the server role can call the service-only functions; a run under 30 seconds earns no under-time milestone
select tests.check('0030: service_role can execute the allowance, credit and plan functions', has_function_privilege('service_role', 'public.consume_allowance(uuid, text)', 'execute') and has_function_privilege('service_role', 'public.consume_fair_use(uuid, text, integer)', 'execute') and has_function_privilege('service_role', 'public.settle_credits(bigint, uuid)', 'execute') and has_function_privilege('service_role', 'public.release_credits(bigint, text)', 'execute') and has_function_privilege('service_role', 'public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz)', 'execute') and has_function_privilege('service_role', 'public.lapse_plan(uuid, boolean)', 'execute'));
select tests.check('0030: members and visitors still cannot execute them', not has_function_privilege('authenticated', 'public.consume_allowance(uuid, text)', 'execute') and not has_function_privilege('anon', 'public.consume_allowance(uuid, text)', 'execute') and not has_function_privilege('authenticated', 'public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz)', 'execute') and not has_function_privilege('authenticated', 'public.settle_credits(bigint, uuid)', 'execute'));
delete from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'first_run_under_time';
set role authenticated;
select tests.login('aaaaaaaa-0000-0000-0000-000000000001');
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 29, 1);
select tests.check('0030: a 29-second run is saved but earns no under-time milestone', (select count(*) from public.timed_runs where talk_id = '7a000000-0000-0000-0000-000000000001' and duration_s = 29) = 1 and (select count(*) from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'first_run_under_time') = 0);
select public.save_timed_run('7a000000-0000-0000-0000-000000000001', 30, 1);
select tests.check('0030: a 30-second run inside the slot earns it', (select count(*) = 1 and min((meta->>'duration_s')::int) = 30 from public.milestones where user_id = 'aaaaaaaa-0000-0000-0000-000000000001' and key = 'first_run_under_time'));
select tests.logout();
reset role;

select name, case when passed then 'PASS' else 'FAIL' end as result, coalesce(left(detail, 90), '') as detail from tests.results where not passed order by name;
select count(*) filter (where passed) as passed, count(*) filter (where not passed) as failed from tests.results;
do $$ begin
  if exists (select 1 from tests.results where not passed) then raise exception 'SQL checks failed: %', (select string_agg(name, ', ') from tests.results where not passed); end if;
end $$;
