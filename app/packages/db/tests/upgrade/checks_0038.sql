-- What 0038 promises for the seeded records (read only; they stay true after every later migration unless it says so).
\set ON_ERROR_STOP on
-- P2-M3: the talk follows the date given to its accepted application afterwards, once.
select upg.check('0038 P2-M3: the talk takes the later date of its accepted application',
  (select t.event_date = a.event_date and a.event_date = current_date + 120 from public.talks t join public.applications a on a.talk_id = t.id where t.id = upg.t(1)));
-- P2-H1: calls that are open today count as opened at deploy; a closed one has no opening day.
select upg.check('0038 P2-H1: the open call is stamped as opened, the closed one is not',
  (select call_opened_at is not null from public.events where id = upg.e(1)) and (select call_opened_at is null from public.events where id = upg.e(4)));
select upg.check('0038 P2-H1: the member who waits for the open event is told once',
  (select count(*) = 1 from public.event_open_alerts_due() where event_id = upg.e(1) and user_id = upg.u(1)));
-- P1-H1: the columns exist and nothing was flagged as unpaid by the migration itself.
select upg.check('0038 P1-H1: no seeded subscription is marked as an unpaid renewal by the migration',
  (select count(*) = 0 from public.subscriptions where id like 'sub_upg_%' and (unpaid_period_end is not null or covered_until is not null or unpaid_since is not null)));
-- P2-M3 / L5: the acceptances table is there, and it holds nothing for an acceptance made before it existed.
select upg.check('0038 P2-M3: the saved talk states exist and none was invented for an older acceptance',
  to_regclass('public.application_acceptances') is not null and not exists (select 1 from public.application_acceptances where application_id = upg.id(4, 1)));
-- P2-M5: curated_overrides starts empty on every event.
select upg.check('0038 P2-M5: no event starts with an override', (select count(*) = 0 from public.events where id::text like '5eed0002-%' and curated_overrides <> '{}'::jsonb));
