-- Migration 0040, the database part of the audit recommendations. Run after rls_and_gates.sql (it creates the tests
-- schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

create or replace function tests.u40(n int) returns uuid language sql as $$ select ('a0400000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into auth.users (id, email) select tests.u40(n), 'a40-' || n || '@test.local' from generate_series(1, 14) n;
update public.user_roles set role = 'admin' where user_id = tests.u40(14);

-- ---------------------------------------------------------------------------------------------------
-- Onboarding: changing the starting point
-- ---------------------------------------------------------------------------------------------------
create or replace function tests.start40(p_user uuid, p_path text, p_slot int default null, p_date date default null, p_name text default null, p_url text default null) returns uuid
language plpgsql as $$
declare v uuid;
begin
  perform tests.login(p_user);
  v := public.start_onboarding_talk(p_path::public.talk_path, p_slot, p_date, p_name, p_url);
  perform tests.logout();
  return v;
end $$;
create or replace function tests.talk40(p uuid) returns public.talks language sql as $$ select * from public.talks where id = p $$;
create or replace function tests.refused40(p_user uuid, p_path text) returns boolean language plpgsql as $$
begin
  perform tests.start40(p_user, p_path, 12, current_date + 60, 'TEDxOther', 'https://www.youtube.com/watch?v=abcdefghijk');
  return false;
exception when others then
  perform tests.logout();
  return sqlerrm = 'PATH_CHANGE_NOT_ALLOWED';
end $$;

do $$
declare u uuid := tests.u40(1); v uuid := tests.u40(2); w uuid := tests.u40(3); x uuid := tests.u40(4); y uuid := tests.u40(5); a uuid; b uuid; t public.talks;
begin
  -- apply, then invited, then apply again
  a := tests.start40(u, 'apply');
  b := tests.start40(u, 'invited', 12, current_date + 60, 'TEDxLeeds');
  t := tests.talk40(a);
  perform tests.check('A40 path: the same talk moves to the invited path', a = b and t.path = 'invited' and t.stage = 'write' and t.slot_minutes = 12 and t.event_date = current_date + 60 and t.event_name_manual = 'TEDxLeeds');
  perform tests.check('A40 path: the invitation is one accepted application', (select count(*) = 1 and bool_and(status = 'accepted') from public.applications where talk_id = a));
  perform tests.start40(u, 'invited', 15, current_date + 70, 'TEDxYork');
  t := tests.talk40(a);
  perform tests.check('A40 path: corrected answers change the invitation and make no second one', t.slot_minutes = 15 and t.event_name_manual = 'TEDxYork' and t.event_date = current_date + 70
    and (select count(*) = 1 and bool_and(event_name_manual = 'TEDxYork' and event_date = current_date + 70) from public.applications where talk_id = a));
  perform tests.start40(u, 'apply');
  t := tests.talk40(a);
  perform tests.check('A40 path: back to applying takes the invitation back', t.path = 'apply' and t.stage = 'position' and t.slot_minutes = 10 and t.event_date is null and t.event_name_manual is null and t.event_id is null
    and not exists (select 1 from public.applications where talk_id = a) and not exists (select 1 from public.application_acceptances where talk_id = a)
    and not exists (select 1 from public.milestones where talk_id = a and key = 'acceptance_logged'));
  perform tests.check('A40 path: the free plan still has room for its one application', public.trial_limit_check(u, 'application'));

  -- published and back
  b := tests.start40(v, 'published', null, null, null, 'https://www.youtube.com/watch?v=abcdefghijk');
  perform tests.start40(v, 'apply');
  t := tests.talk40(b);
  perform tests.check('A40 path: a published talk can become a new one', t.path = 'apply' and t.stage = 'position' and t.publication = 'not_delivered' and t.published_url is null and t.published_at is null
    and not exists (select 1 from public.launch_plans where talk_id = b) and not exists (select 1 from public.milestones where talk_id = b and key = 'talk_published'));
  perform tests.start40(v, 'published', null, null, null, 'https://www.youtube.com/watch?v=abcdefghijk');
  perform tests.check('A40 path: and published again', (tests.talk40(b)).stage = 'amplify' and (tests.talk40(b)).publication = 'published');

  -- a locked idea is kept
  a := tests.start40(w, 'apply');
  insert into public.ideas (user_id, talk_id, title_working, status, locked_at) values (w, a, 'An idea', 'locked', now());
  update public.talks set idea_id = (select id from public.ideas where talk_id = a), stage = 'discover' where id = a;
  perform tests.start40(w, 'invited', 12, current_date + 60, 'TEDxLeeds');
  perform tests.start40(w, 'apply');
  perform tests.check('A40 path: the chosen idea survives both changes', (tests.talk40(a)).idea_id is not null and (tests.talk40(a)).stage = 'discover');

  -- an application the member logged is theirs
  a := tests.start40(x, 'apply');
  insert into public.applications (user_id, talk_id, event_name_manual, status, outcome, applied_at) values (x, a, 'TEDxMine', 'accepted', 'accepted', current_date - 5);
  perform tests.check('A40 path: refused when the member logged an acceptance of their own', tests.refused40(x, 'published') and (tests.talk40(a)).path = 'apply');

  -- finished
  a := tests.start40(y, 'apply');
  update public.profiles set expectation_acknowledged_at = now() where user_id = y;
  perform tests.check('A40 path: refused once onboarding is finished', tests.refused40(y, 'invited') and (tests.talk40(a)).path = 'apply');
  perform tests.check('A40 path: and the same path still answers with the talk', tests.start40(y, 'apply') = a);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Deadline reminders
-- ---------------------------------------------------------------------------------------------------
do $$
declare u uuid := tests.u40(6); e uuid := 'e0400000-0000-0000-0000-000000000001'; d0 date := (now() at time zone 'utc')::date; dl date := d0 + 14;
  function_due text;
begin
  update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '90 days' where user_id = u;
  insert into public.events (id, name, name_key, curator_verified, application_status, application_deadline) values (e, 'TEDxForty', 'forty', true, 'open', dl);
  insert into public.target_list (user_id, event_id, created_at) values (u, e, now() - interval '30 days');

  perform tests.check('A40 reminders: due on the day', (select array_agg(days_before) = array[14] from public.deadline_reminders_due(d0) where user_id = u));
  perform tests.check('A40 reminders: a missed day is made up the day after, under the same number', (select array_agg(days_before) = array[14] from public.deadline_reminders_due(d0 + 1) where user_id = u));
  insert into public.reminder_log (user_id, event_id, days_before, deadline) values (u, e, 14, dl);
  perform tests.check('A40 reminders: and never twice', not exists (select 1 from public.deadline_reminders_due(d0 + 1) where user_id = u) and not exists (select 1 from public.deadline_reminders_due(d0 + 6) where user_id = u));
  perform tests.check('A40 reminders: the next one is due at seven days', (select array_agg(days_before) = array[7] from public.deadline_reminders_due(d0 + 7) where user_id = u));
  perform tests.check('A40 reminders: after a long gap only the nearest goes out', (select array_agg(days_before) = array[3] from public.deadline_reminders_due(d0 + 12) where user_id = u));
  perform tests.check('A40 reminders: the last one can still go on the deadline itself', (select array_agg(days_before) = array[1] from public.deadline_reminders_due(dl) where user_id = u));
  perform tests.check('A40 reminders: nothing after the deadline', not exists (select 1 from public.deadline_reminders_due(dl + 1) where user_id = u));
  perform tests.check('A40 reminders: nothing before two weeks', not exists (select 1 from public.deadline_reminders_due(d0 - 1) where user_id = u));

  delete from public.reminder_log where user_id = u;
  update public.target_list set created_at = now() + interval '4 days' where user_id = u;
  perform tests.check('A40 reminders: an event saved ten days ahead gets no two-week reminder', not exists (select 1 from public.deadline_reminders_due(d0 + 5) where user_id = u));
  perform tests.check('A40 reminders: and gets the seven-day one', (select array_agg(days_before) = array[7] from public.deadline_reminders_due(d0 + 8) where user_id = u));
  update public.target_list set created_at = now() + interval '7 days' where user_id = u;
  perform tests.check('A40 reminders: saved on the day itself still counts', (select array_agg(days_before) = array[7] from public.deadline_reminders_due(d0 + 7) where user_id = u));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- The open-calls view
-- ---------------------------------------------------------------------------------------------------
select tests.check('A40 view: no API role reads the open-calls view', not has_table_privilege('anon', 'public.public_open_calls', 'select') and not has_table_privilege('authenticated', 'public.public_open_calls', 'select'));
insert into public.events (name, name_key, curator_verified, expired, application_status, application_deadline, event_date)
select 'TEDxRule ' || s || v || x || coalesce(dl::text, '-') || coalesce(ed::text, '-'), 'rule', v, x, s, (now() at time zone 'utc')::date + dl, (now() at time zone 'utc')::date + ed
from unnest(enum_range(null::public.call_status)) s, unnest(array[true, false]) v, unnest(array[true, false]) x, unnest(array[null, -1, 0, 1]) dl, unnest(array[null, -1, 0, 1]) ed;
select tests.check('A40 view: it lists exactly the calls the one rule accepts', (select count(*) > 0 and bool_and(public.call_is_accepting(e) = exists (select 1 from public.public_open_calls c where c.id = e.id)) from public.events e)
  and exists (select 1 from public.public_open_calls where application_status = 'rolling'));
select tests.login(tests.u40(6));
set local role authenticated;
select tests.check('A40 view: a member still reads the public count and the preview', (select count(*) from public.public_counts) = 1 and (select count(*) from public.public_open_calls_preview()) <= 3);
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- Every kit that is saved as one piece moves its own time when it changes
-- ---------------------------------------------------------------------------------------------------
do $$
declare u uuid := tests.u40(1); t uuid := (select id from public.talks where user_id = tests.u40(1)); k text; moved boolean;
begin
  foreach k in array array['press_kits', 'quote_kits', 'pitch_articles', 'slides_checklists'] loop
    execute format('insert into public.%I (talk_id, user_id, updated_at) values ($1, $2, now() - interval ''1 day'')', k) using t, u;
    execute format('update public.%I set user_id = user_id where talk_id = $1', k) using t;
    execute format('select updated_at > now() - interval ''1 hour'' from public.%I where talk_id = $1', k) into moved using t;
    perform tests.check('A40 kits: a change moves the time of ' || k, moved);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------
-- The two lists for administrators
-- ---------------------------------------------------------------------------------------------------
do $$
declare a uuid := tests.u40(7); b uuid := tests.u40(8); v jsonb; h jsonb; s uuid;
begin
  insert into public.invoices (id, user_id, amount_paid_cents, status, created_at, stripe_subscription_id) values
    ('in_a40_lost', a, 1700, 'paid', now() - interval '2 hours', 'sub_a40_unknown'), ('in_a40_new', a, 1700, 'paid', now(), 'sub_a40_unknown'),
    ('in_a40_dup', a, 1700, 'paid', now() - interval '2 hours', 'sub_a40_dup'), ('in_a40_back', a, 1700, 'refunded', now() - interval '2 hours', null);
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, created_at, resolved_at, resolution, subscription_id, refund_reason, refund_status) values
    ('cs_a40_owed', a, 'founding', now(), now(), 'duplicate', 'sub_a40_dup', null, 'failed'),
    ('cs_a40_paid_back', a, 'founding', now(), now(), 'duplicate', 'sub_a40_dup2', null, 'succeeded'),
    ('sub:a40', a, 'founding', now(), now(), 'duplicate', 'a40', 'overlapping_plan_refunded', null),
    ('cs_a40_stuck', b, 'founding', now() - interval '5 hours', null, null, null, null, null);
  perform tests.login(tests.u40(14));
  v := public.admin_billing_open_items();
  h := public.admin_workflow_health();
  perform tests.check('A40 billing: only the invoice nothing explains is listed', (select array_agg(i->>'id') from jsonb_array_elements(v->'unmatched_invoices') i where i->>'id' like 'in_a40%') = array['in_a40_lost']);
  perform tests.check('A40 billing: only the refund still owed is listed', (select array_agg(i->>'id') from jsonb_array_elements(v->'owed_refunds') i where i->>'id' like '%a40%') = array['cs_a40_owed']);
  perform tests.check('A40 billing: a checkout left open past its time is listed', exists (select 1 from jsonb_array_elements(v->'stuck_seat_holds') i where i->>'checkout' = 'cs_a40_stuck'));
  perform tests.logout();

  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, error_code) select a, 'a40_action', 'm', 'v', 'gate_refused', 'A40_CODE' from generate_series(1, 200);
  insert into public.crawler_runs (kind, started_at) values ('google_sheet', now() - interval '3 hours');
  insert into public.email_log (to_email, template, status) values ('x@test.local', 'a40_mail', 'failed: no');
  perform tests.login(tests.u40(14));
  v := public.admin_workflow_health();
  perform tests.logout();
  perform tests.check('A40 health: repeated refusals are counted once per member', exists (select 1 from jsonb_array_elements(v->'ai_refusals_7d') i where i->>'action' = 'a40_action' and i->>'code' = 'A40_CODE' and (i->>'times')::int = 200 and (i->>'members')::int = 1));
  perform tests.check('A40 health: an import that never finished is counted', (v->'imports'->>'unfinished')::int = (h->'imports'->>'unfinished')::int + 1);
  perform tests.check('A40 health: a failed email is counted', exists (select 1 from jsonb_array_elements(v->'failed_emails_7d') i where i->>'template' = 'a40_mail'));
end $$;
select tests.login(tests.u40(6));
set local role authenticated;
select tests.expect_error('A40 billing: a member cannot read the list', 'select public.admin_billing_open_items()', 'ADMIN_ONLY');
select tests.expect_error('A40 health: a member cannot read the overview', 'select public.admin_workflow_health()', 'ADMIN_ONLY');
reset role;
select tests.logout();
select tests.check('A40: every new function is pinned to its schema', (select bool_and(p.proconfig @> array['search_path=public, pg_temp']) from pg_proc p where p.pronamespace = 'public'::regnamespace
  and p.proname in ('start_onboarding_talk', 'deadline_reminders_due', 'admin_billing_open_items', 'admin_workflow_health')));

-- Print and fail on the checks of this file.
do $$
declare bad text;
begin
  select string_agg(name || coalesce(': ' || detail, ''), E'\n') filter (where not passed) into bad from tests.results where name like 'A40%';
  if bad is not null then raise exception E'failed:\n%', bad; end if;
end $$;
select count(*) as a40_passed from tests.results where name like 'A40%' and passed;
rollback;
