-- Recheck 1, second half: BUG-13, BUG-14, BUG-23, NEW-2, NEW-3, NEW-5, NEW-6 and NEW-7.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('33000000-0000-0000-0000-000000000001', 'writer-33@test.local'),
  ('33000000-0000-0000-0000-000000000002', 'other-33@test.local');
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '30 days'
where user_id = '33000000-0000-0000-0000-000000000001';
insert into public.talks (id, user_id, slot_minutes, target_wpm) values
  ('33000000-0000-0000-0001-000000000001', '33000000-0000-0000-0000-000000000001', 10, 150);
insert into public.idea_briefs (id, user_id, talk_id, answers, is_draft) values
  ('33000000-0000-0000-0002-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0001-000000000001',
    jsonb_build_object('idea', repeat('A real idea. ', 60)), false);
insert into public.outlines (id, user_id, talk_id, brief_id, structure_template) values
  ('33000000-0000-0000-0003-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0001-000000000001', '33000000-0000-0000-0002-000000000001', 'ted_four_beat');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status) values
  ('33000000-0000-0000-0004-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0003-000000000001', 1, '{"sections":[]}', 'final');
insert into public.scripts (id, user_id, talk_id, outline_version_id) values
  ('33000000-0000-0000-0005-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0001-000000000001', '33000000-0000-0000-0004-000000000001');
insert into public.script_versions (id, user_id, script_id, version, doc) values
  ('33000000-0000-0000-0006-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0005-000000000001', 1,
    '{"sections":[{"id":"a","title":"Opening","text":"  "}]}');

-- Legacy rows, then the migration once more: it must repair them, and applying it twice must be harmless.
insert into public.talks (id, user_id, title, publication, published_at, published_url) values
  ('33000000-0000-0000-0001-000000000011', '33000000-0000-0000-0000-000000000002', 'stats only', 'delivered', null, 'https://example.test/dashboard'),
  ('33000000-0000-0000-0001-000000000012', '33000000-0000-0000-0000-000000000002', 'overwritten', 'published', now(), 'https://example.test/dashboard'),
  ('33000000-0000-0000-0001-000000000013', '33000000-0000-0000-0000-000000000002', 'genuine', 'published', now(), 'https://youtu.be/genuine1'),
  ('33000000-0000-0000-0001-000000000014', '33000000-0000-0000-0000-000000000002', 'cleared', 'published', now(), null);
insert into public.milestones (user_id, talk_id, key, meta)
select user_id, id, 'talk_published', '{"url":"https://youtu.be/original1"}' from public.talks
where title in ('overwritten', 'cleared') and user_id = '33000000-0000-0000-0000-000000000002';
insert into public.talk_stats (talk_id, on_date, views)
select id, day, 5 from public.talks, (values (date '2026-01-01'), (date '2026-02-01')) d(day)
where user_id = '33000000-0000-0000-0000-000000000002';
insert into public.script_versions (id, user_id, script_id, version, doc, rubric, created_at) values
  ('33000000-0000-0000-0006-000000000011', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0005-000000000001', 11, '{"sections":[]}', '{"scores":[]}', now() + interval '1 hour'),
  ('33000000-0000-0000-0006-000000000012', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0005-000000000001', 12, '{"sections":[]}', '{"scores":[]}', now() - interval '1 hour');
set local client_min_messages = warning;
\ir ../supabase/migrations/0032_codex_recheck_fixes.sql
-- 0032 puts back its own versions of functions that 0033 replaces, so 0033 follows it here as it does in a real apply.
\ir ../supabase/migrations/0033_astra_audit_fixes.sql
select tests.check('BUG-23: a stats address leaves the official link and stays with the latest reading',
  (select published_url is null from public.talks where title = 'stats only')
  and (select array_agg(r.source_url order by r.on_date) = array[null, 'https://example.test/dashboard']
    from public.talk_stats r join public.talks t on t.id = r.talk_id where t.title = 'stats only'));
select tests.check('BUG-23: the link confirmed at publication comes back',
  (select bool_and(published_url = 'https://youtu.be/original1') and count(*) = 2 from public.talks where title in ('overwritten', 'cleared')));
select tests.check('BUG-23: a genuine official link and its readings are untouched',
  (select published_url = 'https://youtu.be/genuine1' from public.talks where title = 'genuine')
  and not exists (select 1 from public.talk_stats r join public.talks t on t.id = r.talk_id where t.title = 'genuine' and r.source_url is not null));
select tests.check('BUG-13: an older score is trusted only when the talk has not changed since',
  (select rubric_slot_minutes = 10 and rubric_wpm = 150 from public.script_versions where id = '33000000-0000-0000-0006-000000000011')
  and (select rubric_slot_minutes is null from public.script_versions where id = '33000000-0000-0000-0006-000000000012'));

-- BUG-13: a score belongs to the settings it was made with.
set local role authenticated;
select tests.login('33000000-0000-0000-0000-000000000001');
do $$
declare
  script_version uuid := '33000000-0000-0000-0006-000000000001';
  talk uuid := '33000000-0000-0000-0001-000000000001';
  good jsonb := '{"scores":[{"criterion":1,"level":3},{"criterion":2,"level":3},{"criterion":3,"level":3},{"criterion":4,"level":3},{"criterion":5,"level":3},{"criterion":6,"level":3},{"criterion":7,"level":3},{"criterion":8,"level":3},{"criterion":9,"level":3},{"criterion":10,"level":3},{"criterion":11,"level":3}]}';
  verdict text;
begin
  verdict := public.save_script_rubric(script_version, good, 10, 150, now());
  perform tests.check('BUG-13: a score for the current settings is saved with them', verdict = 'saved'
    and (select rubric_slot_minutes = 10 and rubric_wpm = 150 from public.script_versions where id = script_version));
  verdict := public.save_script_rubric(script_version, jsonb_set(good, '{scores,0,level}', '4'), 10, 150, now() - interval '1 minute');
  perform tests.check('BUG-13: an older request cannot replace a newer score', verdict = 'superseded'
    and (select rubric = good from public.script_versions where id = script_version));
  update public.talks set slot_minutes = 5 where id = talk;
  perform tests.expect_error('BUG-13: a ten-minute score cannot lock a five-minute talk',
    format('select public.lock_script(%L)', script_version), 'SCRIPT_SCORE_OUTDATED');
  perform tests.expect_error('BUG-13: a written reason does not stand in for a current score',
    format('select public.lock_script(%L, %L)', script_version, 'A reason that is easily long enough.'), 'SCRIPT_SCORE_OUTDATED');
  verdict := public.save_script_rubric(script_version, good, 10, 150, now() + interval '1 minute');
  perform tests.check('BUG-13: a score in flight during the change is refused', verdict = 'settings_changed');
  verdict := public.save_script_rubric(script_version, good, 5, 150, now());
  update public.talks set measured_wpm = 130 where id = talk;
  perform tests.expect_error('BUG-13: a new measured pace also needs a new score',
    format('select public.lock_script(%L)', script_version), 'SCRIPT_SCORE_OUTDATED');
  verdict := public.save_script_rubric(script_version, good, 5, 130, now());
  perform public.lock_script(script_version);
  perform tests.check('BUG-13: a current score locks',
    (select locked_version_id = script_version from public.scripts where id = '33000000-0000-0000-0005-000000000001'));
end $$;

-- NEW-2: two tabs each finish a section of the same draft.
do $$
declare
  script uuid := '33000000-0000-0000-0005-000000000001';
  draft uuid := gen_random_uuid();
  first jsonb;
  second jsonb;
  late jsonb;
  finished jsonb;
  metrics jsonb := '{"word_count":2,"est_seconds":1,"coverage":{},"readability":{},"quirks":[]}';
begin
  update public.scripts set draft_id = draft, draft_doc = '{"sections":[{"id":"a","title":"A","text":""},{"id":"b","title":"B","text":""}]}' where id = script;
  first := public.save_script_section(script, draft, 'a', '{"text":"Tab one","covered_point_ids":["p1"],"uncovered":[]}');
  second := public.save_script_section(script, draft, 'b', '{"text":"Tab two"}');
  perform tests.check('NEW-2: a section merges into the latest draft and keeps the other one',
    second->'doc'->'sections'->0->>'text' = 'Tab one' and second->'doc'->'sections'->0->>'title' = 'A'
    and second->'doc'->'sections'->1->>'text' = 'Tab two' and (second->>'revision')::bigint > (first->>'revision')::bigint);
  late := public.save_script_section(script, draft, 'a', '{"text":"A slower copy of section one"}');
  perform tests.check('NEW-2: a delayed request cannot replace a written section', late = second);
  perform tests.expect_error('NEW-2: a version cannot be made from an earlier revision',
    format('select public.finish_script_draft(%L, %L, %L, %L)', script, draft, first->>'revision', metrics), 'SCRIPT_DRAFT_CHANGED');
  perform tests.expect_error('NEW-2: a replaced draft refuses sections',
    format('select public.save_script_section(%L, %L, %L, %L)', script, gen_random_uuid(), 'a', '{"text":"x"}'), 'SCRIPT_DRAFT_CHANGED');
  finished := public.finish_script_draft(script, draft, (second->>'revision')::bigint, metrics);
  perform tests.check('NEW-2: the finished version is the stored draft',
    (select doc = second->'doc' from public.script_versions where id = (finished->>'id')::uuid)
    and (select draft_id is null from public.scripts where id = script));
  draft := gen_random_uuid();
  update public.scripts set draft_id = draft, draft_doc = '{"sections":[{"id":"a","text":"Written"},{"id":"b","text":" "}]}', draft_revision = 0 where id = script;
  perform tests.expect_error('NEW-2: an unfinished draft cannot become a version',
    format('select public.finish_script_draft(%L, %L, (select draft_revision from public.scripts where id = %L), %L)', script, draft, script, metrics), 'SCRIPT_DRAFT_INCOMPLETE');
  perform tests.check('NEW-2: a client cannot set the revision back',
    (select draft_revision > (second->>'revision')::bigint from public.scripts where id = script));
end $$;

-- NEW-7: revisions follow the content.
do $$
declare plan uuid; n integer;
begin
  insert into public.clip_plans (user_id, talk_id, clips)
  values (auth.uid(), '33000000-0000-0000-0001-000000000001', '[{"title":"One"}]') returning id into plan;
  update public.clip_plans set clips = '[{"title":"Two"}]' where id = plan and revision = 1;
  update public.clip_plans set clips = '[]' where id = plan and revision = 1;
  get diagnostics n = row_count;
  perform tests.check('NEW-7: a clear that names an old revision changes nothing',
    n = 0 and (select revision = 2 and clips->0->>'title' = 'Two' from public.clip_plans where id = plan));
  update public.clip_plans set clips = clips, revision = 1 where id = plan;
  perform tests.check('NEW-7: only a content change moves the revision', (select revision = 2 from public.clip_plans where id = plan));
end $$;
select tests.logout();
reset role;

-- BUG-14: abandoned reservations give their budget back; finished work is always charged.
do $$
declare
  member uuid := '33000000-0000-0000-0000-000000000001';
  abandoned public.credits_ledger;
  logged public.credits_ledger;
  slow public.credits_ledger;
  entry public.credits_ledger;
  call uuid;
begin
  abandoned := public.reserve_credits(member, 'outline', 700, 'lease-abandoned');
  logged := public.reserve_credits(member, 'outline', 300, 'lease-logged');
  slow := public.reserve_credits(member, 'outline', 200, 'lease-slow');
  perform tests.expect_error('BUG-14: live reservations still hold the cap',
    format('select public.reserve_credits(%L, %L, 1, %L)', member, 'outline', 'lease-extra'), 'COST_CAP_REACHED');
  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, credits_ledger_id)
  values (member, 'outline', 'm', 'outline.v1', 'ok', logged.id) returning id into call;
  insert into public.llm_calls (user_id, action_key, model, prompt_version, status, credits_ledger_id)
  values (member, 'outline', 'm', 'outline.v1', 'error', abandoned.id);
  update public.credits_ledger set lease_expires_at = now() - interval '1 second' where user_id = member and status = 'reserved';
  entry := public.reserve_credits(member, 'outline', 900, 'lease-after');
  perform tests.check('BUG-14: expired reservations are released, or settled when their call was logged',
    entry.status = 'reserved'
    and (select status = 'released' and note = 'lease expired' from public.credits_ledger where id = abandoned.id)
    and (select status = 'settled' and llm_call_id = call from public.credits_ledger where id = logged.id));
  entry := public.settle_credits(slow.id);
  perform tests.check('BUG-14: a result that outlived its lease is still charged, once', entry.status = 'settled'
    and (public.settle_credits(slow.id)).settled_at = entry.settled_at);
  entry := public.release_credits((select id from public.credits_ledger where idempotency_key = 'lease-after' and user_id = member), 'model failed');
  entry := public.settle_credits(entry.id);
  perform tests.check('BUG-14: a failed call can never be settled afterwards', entry.status = 'released');
  perform tests.expect_error('BUG-14: settling an unknown reservation is an error', 'select public.settle_credits(-1)', 'RESERVATION_NOT_FOUND');
  perform tests.check('BUG-14: only the server can recover reservations',
    not has_function_privilege('authenticated', 'public.recover_credit_leases(uuid)', 'execute'));
end $$;

-- NEW-3 and NEW-5 share one application.
insert into public.events (id, tedx_event_id, name, event_type, curator_verified, application_status, theme, form_url, form_fields) values
  ('33000000-0000-0000-0007-000000000001', 'ready-33-1', 'Ready 1', 'standard', true, 'open', 'Thresholds', 'https://example.test/form', '[{"key":"why"}]'),
  ('33000000-0000-0000-0007-000000000002', 'ready-33-2', 'Ready 2', 'standard', true, 'open', 'Thresholds', 'https://example.test/form', '[{"key":"why"}]');
insert into public.applications (id, user_id, talk_id, event_id, status, answers) values
  ('33000000-0000-0000-0008-000000000001', '33000000-0000-0000-0000-000000000001', '33000000-0000-0000-0001-000000000001',
    '33000000-0000-0000-0007-000000000001', 'drafting', '{"why":"Because"}');
create function pg_temp.certify() returns boolean language sql as $$
  select public.save_application_readiness(id, user_id, answers, public.application_readiness_context(id, user_id), '{}', true, now())
  from public.applications where id = '33000000-0000-0000-0008-000000000001'
$$;
do $$
declare
  app uuid := '33000000-0000-0000-0008-000000000001';
  member uuid := '33000000-0000-0000-0000-000000000001';
  first_event uuid := '33000000-0000-0000-0007-000000000001';
  before_change text := public.application_readiness_context(app, member);
  saved boolean;
begin
  update public.events set form_fields = '[{"key":"why"},{"key":"video"}]' where id = first_event;
  saved := public.save_application_readiness(app, member, '{"why":"Because"}', before_change, '{}', true, now());
  perform tests.check('NEW-5: a check that read the old requirements is refused', not saved
    and not (select readiness_passed from public.applications where id = app));

  saved := pg_temp.certify();
  update public.applications set status = 'ready' where id = app;
  update public.events set form_url = 'https://example.test/moved', venue = 'Hall' where id = first_event;
  perform tests.check('NEW-5: details the model never read leave the pass alone', saved
    and (select readiness_passed and status = 'ready' from public.applications where id = app));
  update public.events set talk_length_target = '5 minutes' where id = first_event;
  perform tests.check('NEW-5: changed requirements clear the pass and reopen the draft',
    (select not readiness_passed and readiness_checked_at is null and status = 'drafting' from public.applications where id = app));

  saved := pg_temp.certify();
  update public.applications set status = 'ready' where id = app;
end $$;
set local role authenticated;
select tests.login('33000000-0000-0000-0000-000000000001');
update public.applications set event_id = '33000000-0000-0000-0007-000000000002' where id = '33000000-0000-0000-0008-000000000001';
select tests.check('NEW-5: pointing the application at another event clears the pass',
  (select not readiness_passed and status = 'drafting' from public.applications where id = '33000000-0000-0000-0008-000000000001'));
select tests.logout();
reset role;

do $$
declare
  app uuid := '33000000-0000-0000-0008-000000000001';
  member uuid := '33000000-0000-0000-0000-000000000001';
  sent integer;
  week integer;
begin
  perform pg_temp.certify();
  perform set_config('request.jwt.claims', json_build_object('sub', member, 'role', 'authenticated')::text, true);
  perform public.mark_application_applied(app, 'drafting', current_date - 20);
  perform set_config('request.jwt.claims', '', true);
  select count(*) into sent from public.activity_log where user_id = member and kind = 'application_sent';
  select completed into week from public.week_commitments where user_id = member and week_start = public.week_start_of();
  perform tests.check('NEW-3: the original send is logged', sent = 1);
  update public.events set theme = 'A new theme' where id = '33000000-0000-0000-0007-000000000002';
  perform tests.check('NEW-5: a sent application keeps its history',
    (select readiness_passed and counts_toward_100 and status = 'applied' from public.applications where id = app));

  update public.applications set follow_up_at = current_date where id = app;
  perform public.mark_follow_ups_due();
  update public.applications set status = 'applied', follow_up_sent_at = now() where id = app and status = 'follow_up_due';
  perform tests.check('NEW-3: recording the follow-up is not a second send',
    (select status = 'applied' and follow_up_sent_at is not null from public.applications where id = app)
    and (select count(*) = 1 from public.activity_log where user_id = member and kind = 'application_sent')
    and (select completed = week from public.week_commitments where user_id = member and week_start = public.week_start_of()));
  update public.applications set status = 'interview' where id = app;
  update public.applications set status = 'applied', send_logged_at = null where id = app;
  perform tests.check('NEW-3: correcting a later status is not a second send',
    (select count(*) = 1 from public.activity_log where user_id = member and kind = 'application_sent'));
  update public.applications set status = 'reapply' where id = app;
  update public.applications set status = 'applied' where id = app;
  perform tests.check('NEW-3: applying again in a new cycle is a new send',
    (select count(*) = 2 from public.activity_log where user_id = member and kind = 'application_sent'));
end $$;

-- NEW-6: nothing starts until there is something to read.
do $$
declare
  member uuid := '33000000-0000-0000-0000-000000000001';
  app uuid := '33000000-0000-0000-0008-000000000001';
  blank_script uuid := '33000000-0000-0000-0006-000000000001';
  review uuid;
  attempt text := 'update public.reviews set %s, submitted_at = now(), status = ''in_progress'' where id = %L';
begin
  perform public.record_review_purchase(member, 'application_review', 'pi_33', 49700, current_date);
  select r.id into review from public.reviews r join public.addon_purchases a on a.id = r.purchase_id where a.stripe_payment_intent_id = 'pi_33';
  update public.applications set answers = '{"why":"  ","bio":""}' where id = app;
  perform tests.expect_error('NEW-6: an application with blank answers cannot start a review', format(attempt, format('application_id = %L', app), review), 'SUBMISSION_EMPTY');
  perform tests.expect_error('NEW-6: a script with blank sections cannot start a review', format(attempt, format('script_version_id = %L', blank_script), review), 'SUBMISSION_EMPTY');
  perform tests.expect_error('NEW-6: punctuation is not a submission', format(attempt, 'submission_text = '' ... - ''', review), 'SUBMISSION_EMPTY');
  perform tests.check('NEW-6: a refused submission leaves the purchase and its clock untouched',
    (select status = 'purchased' and submitted_at is null and application_id is null from public.reviews where id = review));
  update public.applications set answers = '{"why":"東京で話したい","bio":""}' where id = app;
  update public.reviews set application_id = app, submitted_at = now(), status = 'in_progress' where id = review;
  perform tests.check('NEW-6: one real answer in any script is enough',
    (select status = 'in_progress' and submission_reference_text like '%東京%' from public.reviews where id = review));
end $$;

do $$
begin
  if exists (select 1 from tests.results where not passed) then raise exception 'Pass 2B checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where not passed); end if;
end $$;
rollback;
