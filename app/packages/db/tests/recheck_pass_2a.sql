\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email) values
  ('32000000-0000-0000-0000-000000000001', 'spark-32@test.local'),
  ('32000000-0000-0000-0000-000000000002', 'publisher-32@test.local'),
  ('32000000-0000-0000-0000-000000000003', 'invited-32@test.local'),
  ('32000000-0000-0000-0000-000000000004', 'billing-32@test.local');

insert into public.events (id, tedx_event_id, name, event_type, city, curator_verified, application_status, application_deadline, status_label, form_url)
select ('32000000-0000-0000-0001-00000000000' || n)::uuid, 'preview-32-' || n, 'Preview ' || n, 'standard',
  'Preview Town', true, 'open', current_date + (array[-1, 30, 20, 18, 1, -2])[n],
  'Closes on a private date', 'https://example.test/private'
from generate_series(1, 6) n;
update public.profiles set city = 'Preview Town' where user_id = '32000000-0000-0000-0000-000000000001';
insert into public.target_list (user_id, event_id) values
  ('32000000-0000-0000-0000-000000000001', '32000000-0000-0000-0001-000000000006'),
  ('32000000-0000-0000-0000-000000000002', '32000000-0000-0000-0001-000000000005');
update public.memberships set trial_ends_at = now() - interval '1 day'
where user_id = '32000000-0000-0000-0000-000000000001';
set local role authenticated;
select tests.login('32000000-0000-0000-0000-000000000001');
select tests.check('BUG-2: Spark cannot browse the member catalogue',
  not exists (select 1 from public.catalogue_events) and not exists (select 1 from public.events));
select tests.check('BUG-2: existing targets are scoped to the owner and redacted',
  (select count(*) = 1 and bool_and(t.id = '32000000-0000-0000-0001-000000000006' and t.form_url is null)
    from public.tracked_catalogue_events t));
select tests.expect_error('BUG-2: linking an arbitrary event cannot unlock it',
  $q$insert into public.event_watches (user_id,event_id) values ('32000000-0000-0000-0000-000000000001','32000000-0000-0000-0001-000000000005')$q$,
  'EVENT_NOT_AVAILABLE');
select tests.check('BUG-20: Spark ranks authoritative deadlines and redacts fresh and expired dates',
  (select array_agg(e.name order by ord) = array['Preview 4','Preview 3','Preview 2']
    and bool_and(e.application_deadline is null and e.status_label is null and e.form_url is null)
  from public.spark_event_preview() with ordinality e(
    id, name, city, region, country_code, venue, lat, lng, event_type, event_date, end_date,
    theme, theme_history, application_status, status_label, last_verified_at, curator_verified, expired, source, attendee_tier,
    application_deadline, deadline_time, deadline_timezone, deadline_timezone_status, call_opens_on, status_evidence,
    status_source_url, form_url, form_type, form_fields, pitch_video_required, local_connection_required, talk_length_target,
    criteria_snippet, ai_policy, ai_policy_snippet, ai_policy_source_url, past_speakers_url, event_url, organizer_website_url, confidence, ord)));
select tests.logout();
select tests.login('32000000-0000-0000-0000-000000000002');
select tests.expect_error('NEW-4: published talk cannot be inserted directly',
  $q$insert into public.talks (user_id, publication, published_url) values
    ('32000000-0000-0000-0000-000000000002', 'published', 'https://youtu.be/abcdefghi')$q$, 'USE_SET_PUBLICATION');
select tests.expect_error('NEW-4: onboarding cannot publish a nonofficial link',
  $q$select public.start_onboarding_talk('published', null, null, null, 'https://example.test/video')$q$, 'OFFICIAL_LINK_REQUIRED');
select public.start_onboarding_talk('published', null, null, null, 'https://youtu.be/abcdefghi');
select tests.check('NEW-4: published onboarding records the date and launch milestone', exists (
  select 1 from public.talks t join public.milestones m on m.talk_id = t.id
  where t.path = 'published' and t.publication = 'published' and t.published_at is not null and m.key = 'talk_published'
));
select tests.expect_error('NEW-4: owner cannot directly replace publication fields',
  $q$update public.talks set published_at = now() - interval '1 day'$q$, 'USE_SET_PUBLICATION');
select tests.logout();
select tests.login('32000000-0000-0000-0000-000000000003');
select public.start_onboarding_talk('invited', 10, '2027-03-01', ' TEDx Lisbon ', null);
select tests.check('BUG-26: invited onboarding names the event on the talk and the acceptance',
  (select t.event_name_manual = 'TEDx Lisbon' and t.stage = 'write' and t.publication = 'not_delivered'
      and a.event_name_manual = 'TEDx Lisbon' and a.status = 'accepted' and a.event_date = '2027-03-01'
    from public.talks t join public.applications a on a.talk_id = t.id where t.user_id = auth.uid()));
select tests.logout();
reset role;

do $$
declare
  member uuid := '32000000-0000-0000-0000-000000000002';
  event uuid;
  org uuid;
  call uuid;
  diff bigint;
  sheet_a uuid;
  sheet_b uuid;
  run_a uuid;
  run_b uuid;
  run_latest uuid;
  run_csv uuid;
  claim uuid;
  verdict text;
  saved boolean;
begin
  insert into public.import_sources (kind, label) values ('google_sheet', 'A') returning id into sheet_a;
  insert into public.import_sources (kind, label) values ('google_sheet', 'B') returning id into sheet_b;
  insert into public.crawler_runs (kind, source_id, started_at) values ('google_sheet', sheet_a, now() - interval '1 hour') returning id into run_a;
  insert into public.crawler_runs (kind, source_id) values ('google_sheet', sheet_b) returning id into run_b;
  insert into public.crawler_runs (kind, source_id) values ('google_sheet', sheet_a) returning id into run_latest;
  insert into public.crawler_runs (kind) values ('csv_upload') returning id into run_csv;
  insert into public.organizers (name) values ('Removed Organizer') returning id into org;
  insert into public.events (tedx_event_id, name, theme, source, organizer_id, crawler_run_id, form_url, public_contact_email)
  values ('shared-32', 'Shared', 'Health', 'google_sheet', org, run_a, 'https://old.test', 'before@test.local') returning id into event;
  perform public.begin_sheet_event_snapshot(run_b, sheet_b, array['shared-32']);
  perform public.expire_events_missing(run_latest, sheet_a, '{}');
  if (select expired from public.events where id = event) then raise exception 'BUG-8: sheet A expired a row still in sheet B'; end if;
  if public.begin_sheet_event_snapshot(run_a, sheet_a, array['shared-32'])
    or public.expire_events_missing(run_a, sheet_a, '{}') <> 0 then raise exception 'BUG-8: superseded run was accepted'; end if;
  perform public.expire_events_missing(run_b, sheet_b, '{}');
  if not (select expired from public.events where id = event) then raise exception 'BUG-8: last sheet removal did not expire'; end if;
  update public.events set crawler_run_id = run_csv where id = event;
  perform public.begin_sheet_event_snapshot(run_b, sheet_b, array['shared-32']);
  perform public.expire_events_missing(run_b, sheet_b, '{}');
  if (select expired from public.events where id = event) then raise exception 'BUG-8: CSV presence should revive and protect event'; end if;

  insert into public.application_calls (call_id, event_id, application_form_url) values ('shared-call-32', event, 'https://old.test') returning id into call;
  insert into public.import_diffs (run_id, entity, record_key, field, before, after)
  values (run_b, 'call', 'shared-call-32', 'application_form_url', '"https://old.test"', '"https://queued.test"') returning id into diff;
  update public.events set form_url = 'https://newer.test' where id = event;
  -- Call first, then read: subqueries in the same statement would still see the state before the call.
  verdict := public.decide_import_diff(diff, true, member);
  if verdict <> 'conflict'
    or (select status <> 'pending' from public.import_diffs where id = diff)
    or (select application_form_url <> 'https://old.test' from public.application_calls where id = call)
    then raise exception 'BUG-9: approving a stale diff changed the call or decision'; end if;
  update public.events set form_url = 'https://old.test' where id = event;
  verdict := public.decide_import_diff(diff, true, member);
  if verdict <> 'ok'
    or (select form_url <> 'https://queued.test' from public.events where id = event)
    or (select application_form_url <> 'https://queued.test' from public.application_calls where id = call)
    or (select status <> 'accepted' from public.import_diffs where id = diff)
    then raise exception 'BUG-9: successful approval did not publish atomically'; end if;

  perform public.set_organizer_removal(org, true);
  if (select public_contact_email is not null from public.events where id = event) then raise exception 'BUG-10: linked event still contains contact'; end if;
  insert into public.organizer_claims (event_id, claimant_email, proposed_updates)
  values (event, 'claim@test.local', '{"public_contact_email":"claimed@test.local","call_status":"open"}') returning id into claim;
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  perform public.decide_organizer_claim(claim, member, 'approved', 'checked');
  if (select public_contact_email is not null or application_status <> 'open' from public.events where id = event)
    then raise exception 'BUG-10: approved claim republished contact or lost permitted changes'; end if;

  saved := public.record_event_tag_no_match(event, 'Health', '[]');
  if not saved
    or (select tag_no_match_input is null from public.events where id = event)
    then raise exception 'BUG-27: no-match attempt was not stored'; end if;
  update public.events set theme = 'Technology' where id = event;
  saved := public.record_event_tag_no_match(event, 'Health', '[]');
  if saved
    or (select tag_no_match_input is not null from public.events where id = event)
    then raise exception 'BUG-27: changed theme must be eligible and stale attempts cannot block it'; end if;
end $$;

do $$
declare
  member uuid := '32000000-0000-0000-0000-000000000002';
  before_end timestamptz := now() + interval '1 day';
  checkout_end timestamptz := now() + interval '30 days';
  renewal_end timestamptz := now() + interval '60 days';
  sample jsonb;
  checkout jsonb;
  result timestamptz;
begin
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolution, subscription_id)
  values ('cs_32', member, 'regular', 'paid', 'sub_32'), ('cs_duplicate_32', member, 'regular', 'duplicate', 'sub_duplicate_32');
  sample := jsonb_build_object('id', 'sub_32', 'user_id', member, 'stripe_customer_id','cus_32','status','active',
    'plan','regular','billing_period','monthly','founding_price',false,'price_id','price_32','amount_cents',9700,
    'current_period_end', before_end, 'last_event_created', now() - interval '1 hour');
  perform public.upsert_subscription_event(sample);
  if public.upsert_subscription_event(sample || '{"status":"canceled"}') then raise exception 'BUG-4: equal timestamp conflicting payload accepted'; end if;
  checkout := sample || jsonb_build_object('current_period_end', checkout_end, 'observed_at', now() - interval '2 minutes');
  result := public.apply_checkout_snapshot(member, 'cs_32', checkout);
  if result is distinct from checkout_end then raise exception 'BUG-4: checkout preferred stale mirror'; end if;
  perform public.project_subscription_snapshot(checkout || jsonb_build_object('current_period_end', renewal_end, 'observed_at', now() - interval '1 minute'));
  if public.apply_checkout_snapshot(member, 'cs_32', checkout) is distinct from renewal_end
    then raise exception 'BUG-4: delayed checkout regressed newer paid-through'; end if;
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, price_id, amount_cents)
  values ('sub_duplicate_32', member, 'cus_32', 'active', 'regular', 'monthly', 'price_32', 9700);
  perform public.restore_duplicate_checkout_plan(member, 'sub_duplicate_32', checkout);
  if (select plan_ends_at is distinct from renewal_end from public.memberships where user_id = member)
    or (select status <> 'canceled' from public.subscriptions where id = 'sub_duplicate_32')
    then raise exception 'BUG-4: duplicate restoration did not use the guarded latest snapshot'; end if;
end $$;

-- BUG-4: an older checkout yields only while a newer paid checkout's subscription still holds the plan.
do $$
declare
  member uuid := '32000000-0000-0000-0000-000000000004';
  older jsonb;
  newer jsonb;
  outcome jsonb;
begin
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolution, subscription_id, created_at)
  values ('cs_old_32', member, 'founding', 'paid', 'sub_old_32', now() - interval '60 days'),
    ('cs_new_32', member, 'regular', 'paid', 'sub_new_32', now() - interval '1 day');
  older := jsonb_build_object('id', 'sub_old_32', 'user_id', member, 'stripe_customer_id', 'cus_o', 'status', 'active',
    'plan', 'founding', 'billing_period', 'monthly', 'founding_price', true, 'price_id', 'p', 'amount_cents', 1700,
    'current_period_end', now() + interval '10 days', 'last_event_created', now() - interval '1 hour', 'observed_at', now() - interval '1 hour');
  newer := older || jsonb_build_object('id', 'sub_new_32', 'plan', 'regular', 'founding_price', false, 'amount_cents', 9700,
    'current_period_end', now() + interval '30 days');
  perform public.project_subscription_snapshot(newer);
  perform public.project_subscription_snapshot(older);
  if (select plan <> 'regular' from public.memberships where user_id = member) then raise exception 'BUG-4: older subscription replaced the newer held plan'; end if;
  outcome := public.project_subscription_snapshot(older || jsonb_build_object('status', 'canceled', 'observed_at', now() - interval '50 minutes'));
  if (outcome->>'lapsed')::boolean or (select plan <> 'regular' from public.memberships where user_id = member)
    then raise exception 'BUG-4: ending the older subscription ended the newer plan'; end if;
  outcome := public.project_subscription_snapshot(newer || jsonb_build_object('status', 'canceled', 'observed_at', now() - interval '40 minutes'));
  if not (outcome->>'lapsed')::boolean or (select plan <> 'spark' from public.memberships where user_id = member)
    then raise exception 'BUG-4: ending the held subscription did not lapse the plan'; end if;
  perform public.project_subscription_snapshot(older || jsonb_build_object('observed_at', now() - interval '30 minutes'));
  if (select plan <> 'founding' from public.memberships where user_id = member)
    then raise exception 'BUG-4: an ended newer subscription still blocked an active one'; end if;
end $$;

do $$
declare
  member uuid := '32000000-0000-0000-0000-000000000002';
  bill jsonb := jsonb_build_object('id','in_32','user_id',member,'amount_paid_cents',1000,'tax_cents',0,
    'status','paid','paid_at',now(),'last_event_created',now());
  links jsonb := '[{"invoice_id":"in_32","payment_id":"pi_32a","amount_paid_cents":400},
                   {"invoice_id":"in_32","payment_id":"pi_32b","amount_paid_cents":600}]';
begin
  perform public.record_payment_refund(null, 'pi_32a', 400, now());
  perform public.record_invoice_event(bill || jsonb_build_object('payment_links', links));
  if (select refunded_cents <> 400 or status <> 'paid' from public.invoices where id = 'in_32')
    then raise exception 'BUG-7: refund before invoice was not linked'; end if;

  perform public.record_payment_dispute('dp_32', null, 'pi_32b', 600, 'withdrawn', now(), null);
  if (select refunded_cents <> 400 or disputed_cents <> 600 or status <> 'refunded' from public.invoices where id = 'in_32')
    then raise exception 'NEW-1: withdrawal should be tracked separately'; end if;
  perform public.record_payment_dispute('dp_32', null, 'pi_32b', 600, 'restored', now() + interval '1 second', 0);
  perform public.record_payment_dispute('dp_32', null, 'pi_32b', 600, 'withdrawn', now(), null);
  if (select refunded_cents <> 400 or disputed_cents <> 0 or status <> 'paid' from public.invoices where id = 'in_32')
    then raise exception 'NEW-1: reinstatement did not restore paid status and retain actual refunds'; end if;

  perform public.record_payment_refund(null, 'pi_32b', 600, now());
  perform public.record_payment_refund(null, 'pi_32b', 600, now());
  if (select refunded_cents <> 1000 or status <> 'refunded' from public.invoices where id = 'in_32')
    then raise exception 'BUG-7: multiple payments did not reconcile idempotently'; end if;

  perform public.record_payment_dispute('dp_review_32', null, 'pi_review_32', 49700, 'withdrawn', now(), null);
  if public.record_review_purchase(member, 'script_review', 'pi_review_32', 49700, current_date)
    then raise exception 'NEW-1: dispute before paid review should suppress new booking'; end if;
  perform public.record_payment_dispute('dp_review_32', null, 'pi_review_32', 49700, 'restored', now() + interval '1 second', 0);
  if (select r.status <> 'purchased' or a.refunded_at is not null from public.reviews r
    join public.addon_purchases a on a.id = r.purchase_id where a.stripe_payment_intent_id = 'pi_review_32')
    then raise exception 'NEW-1: reinstatement did not restore the paid review'; end if;
end $$;

do $$
begin
  if exists (select 1 from tests.results where not passed) then raise exception 'Pass 2A checks failed: %', (select string_agg(name, ', ') from tests.results where not passed); end if;
end $$;
rollback;
