-- Checks that hold after every migration, and again after each one is applied a second time: nothing seeded was lost,
-- and nothing changed except what a migration header promises (upg.expected, in the seed, says which and why).
\set ON_ERROR_STOP on
select upg.check('no seeded row is lost, rewritten or added without a promise', not exists (select 1 from upg.drift()),
  (select string_agg(tbl || ' ' || key || ' ' || what, '; ') from upg.drift()));
select upg.check('every seeded member can still be found', (select count(*) = 12 from auth.users where id::text like '5eed0001-%'));
select upg.check('the seeded pause on a prepaid plan is still on the subscription and the membership',
  (select paused_until > now() + interval '20 days' from public.subscriptions where id = 'sub_upg_pause')
  and (select paused_until > now() + interval '20 days' and plan = 'founding' and billing_period = 'twelve_month' from public.memberships where user_id = upg.u(2)));
select upg.check('the year the old code had already given is neither taken back nor held again',
  (select plan_ends_at > now() + interval '1 year' from public.memberships where user_id = upg.u(3)));
select upg.check('the reviewed claims are all there with their notes',
  (select count(*) = 3 from public.claims where script_version_id = upg.id(8, 81) and reviewed_at is not null)
  and (select note = 'Changed to "many of us"' and status = 'narrowed' from public.claims where id = upg.id(9, 2))
  and (select source_url = 'https://example.org/sleep-study' from public.claims where id = upg.id(9, 1)));
select upg.check('the final outline, the script and the draft in progress are as they were',
  (select status = 'final' and doc = '{"sections": [{"id": "s1", "purpose": "", "talking_points": []}]}'::jsonb from public.outline_versions where id = upg.id(6, 9))
  and (select draft_doc = '{"sections": [{"id": "s1", "text": ""}]}'::jsonb and draft_id = upg.id(10, 9) and outline_version_id = upg.id(6, 9) from public.scripts where id = upg.id(7, 9))
  and (select status = 'final' from public.outline_versions where id = upg.id(6, 8)));
select upg.check('the member at 100 applications still has all 100', (select count(*) = 100 from public.applications where user_id = upg.u(7)));
select upg.check('the accepted application still holds its talk',
  (select t.event_id = upg.e(1) and t.stage = 'write' from public.talks t where t.id = upg.t(1))
  and exists (select 1 from public.milestones where talk_id = upg.t(1) and key = 'acceptance_logged'));
select upg.check('the pending organizer request on a live event is untouched and still pending',
  (select status = 'pending' and event_id = upg.e(4) and proposed_updates = '{"call_status": "open"}'::jsonb from public.organizer_claims where id = upg.id(13, 2)));
select upg.check('the pending organizer request for the merged event is still pending, with its words',
  (select status = 'pending' and proposed_updates = '{"call_status": "open", "application_deadline": "2027-02-01"}'::jsonb and claimant_email = 'host@upgkeep.test' from public.organizer_claims where id = upg.id(13, 1)));
select upg.check('the merged event is still retired', (select expired from public.events where id = upg.e(3)));
