-- Migration 0039, the database part of the Astra 6.3 High audit, Phase 1 (A1) and Phase 2 (A2). One block per finding.
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

create or replace function tests.u39(n int) returns uuid language sql as $$ select ('a0390000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create or replace function tests.m39(p_user uuid) returns public.memberships language sql as $$ select * from public.memberships where user_id = p_user $$;
create or replace function tests.sub39(p_id text, p_user uuid, p_period text, p_end timestamptz, p_paused timestamptz default null, p_extra jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_a39', 'status', 'active',
    'plan', 'founding', 'billing_period', p_period, 'founding_price', true, 'price_id', 'price_a39',
    'amount_cents', case p_period when 'monthly' then 1700 when 'six_month' then 7700 else 14700 end,
    'current_period_end', p_end, 'paused_until', p_paused, 'observed_at', clock_timestamp()) || p_extra
$$;
create or replace function tests.inv39(p_id text, p_user uuid, p_sub text, p_status text, p_start timestamptz, p_end timestamptz, p_cents int default 14700) returns boolean
language sql as $$
  select public.record_invoice_event(jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_subscription_id', p_sub, 'status', p_status,
    'amount_paid_cents', case when p_status = 'paid' then p_cents else 0 end, 'tax_cents', 0, 'paid_at', case when p_status = 'paid' then clock_timestamp() end,
    'period_start', p_start, 'period_end', p_end, 'last_event_created', clock_timestamp()))
$$;

insert into auth.users (id, email) select tests.u39(n), 'a39-' || n || '@test.local' from generate_series(1, 30) n;
update public.user_roles set role = 'curator' where user_id = tests.u39(3);
update public.user_roles set role = 'admin' where user_id = tests.u39(4);
update public.memberships set trial_ends_at = now() - interval '1 day' where user_id::text like 'a0390000-%';

-- ---------------------------------------------------------------------------------------------------
-- A1-H1, A1-H2, A1-M2
-- ---------------------------------------------------------------------------------------------------
do $$
declare
  u uuid := tests.u39(1); v uuid := tests.u39(2); w uuid := tests.u39(5); x uuid := tests.u39(6); y uuid := tests.u39(7);
  ends timestamptz := date_trunc('second', now() + interval '10 days'); y1 timestamptz; y2 timestamptz;
begin
  y1 := ends + interval '1 year'; y2 := ends + interval '2 years';
  -- The pause was never seen. The voided invoice is on record first.
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_a', u, 'twelve_month', ends));
  perform tests.inv39('in_a39_void', u, 'sub_a39_a', 'void', ends, y1);
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_a', u, 'twelve_month', y1));
  perform tests.check('A39 A1-H1: a renewal whose invoice was voided gives nothing, with no pause on record', (tests.m39(u)).plan_ends_at = ends
    and (select unpaid_period_end = y1 and covered_until = ends from public.subscriptions where id = 'sub_a39_a'));
  -- A1-H2. A large payment for something else, and a payment that went back.
  perform tests.inv39('in_a39_other', u, 'sub_a39_a', 'paid', ends - interval '1 year', ends);
  perform tests.check('A39 A1-H2: a payment for another period does not settle it', (tests.m39(u)).plan_ends_at = ends);
  insert into public.invoices (id, user_id, subscription_id, stripe_subscription_id, amount_paid_cents, refunded_cents, status, paid_at, period_start, period_end)
    values ('in_a39_back', u, 'sub_a39_a', 'sub_a39_a', 14700, 14700, 'refunded', now(), ends, y1);
  perform tests.check('A39 A1-H2: a refunded payment for the period does not settle it', (tests.m39(u)).plan_ends_at = ends);
  insert into public.invoices (id, user_id, subscription_id, stripe_subscription_id, amount_paid_cents, disputed_cents, status, paid_at, period_start, period_end)
    values ('in_a39_disp', u, 'sub_a39_a', 'sub_a39_a', 14700, 14700, 'disputed', now(), ends, y1);
  perform tests.check('A39 A1-H2: nor does a disputed one', (tests.m39(u)).plan_ends_at = ends);
  -- The refund is known before the invoice: judged on the final status, not on the first write.
  insert into public.stripe_payment_refunds (object_id, amount_cents, refunded_at, verified) values ('pi_a39_r', 14700, now(), true);
  perform public.record_invoice_event(jsonb_build_object('id', 'in_a39_race', 'user_id', u, 'stripe_subscription_id', 'sub_a39_a', 'status', 'paid', 'amount_paid_cents', 14700, 'tax_cents', 0,
    'paid_at', now(), 'period_start', ends, 'period_end', y1, 'last_event_created', now(), 'stripe_payment_intent_id', 'pi_a39_r'));
  perform tests.check('A39 A1-H2: an invoice that is refunded as it arrives settles nothing', (select status = 'refunded' from public.invoices where id = 'in_a39_race') and (tests.m39(u)).plan_ends_at = ends);
  perform tests.inv39('in_a39_real', u, 'sub_a39_a', 'paid', ends, y1);
  perform tests.check('A39 A1-H2: the paid invoice of the period does', (tests.m39(u)).plan_ends_at = y1 and (select unpaid_period_end is null and paid_through = y1 from public.subscriptions where id = 'sub_a39_a'));

  -- The other order: the subscription moved on first, the voided invoice is reported later.
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_b', v, 'twelve_month', ends));
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_b', v, 'twelve_month', y1));
  perform tests.check('A39 A1-H1: (setup) an ordinary renewal counts at once', (tests.m39(v)).plan_ends_at = y1);
  perform tests.inv39('in_a39_b1', v, 'sub_a39_b', 'open', ends, y1);
  perform tests.check('A39 A1-H1: an open invoice changes nothing', (tests.m39(v)).plan_ends_at = y1);
  perform tests.inv39('in_a39_b1', v, 'sub_a39_b', 'void', ends, y1);
  perform tests.check('A39 A1-H1: a renewal is taken back when its invoice turns out to be voided', (tests.m39(v)).plan_ends_at = ends and (select paid_through <= ends from public.subscriptions where id = 'sub_a39_b'));
  perform tests.check('A39 A1-H1: and written down once', (select count(*) = 1 from public.audit_log where action = 'billing.renewal_not_charged' and resource_id = 'sub_a39_b'));
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_b', v, 'twelve_month', y1));
  perform tests.check('A39 A1-H1: the next reading does not hand it back', (tests.m39(v)).plan_ends_at = ends);
  -- A second year, voided as well, reported late again: covered is still what was really paid for.
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_b', v, 'twelve_month', y2));
  perform tests.inv39('in_a39_b2', v, 'sub_a39_b', 'uncollectible', y1, y2);
  perform tests.check('A39 A1-H1: two unpaid periods lead back to the last paid day', (tests.m39(v)).plan_ends_at = ends);

  -- A paid renewal, and a late "void" for a period that was paid.
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_c', w, 'six_month', ends));
  perform tests.inv39('in_a39_c1', w, 'sub_a39_c', 'paid', ends, ends + interval '6 months', 7700);
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_c', w, 'six_month', ends + interval '6 months'));
  perform tests.inv39('in_a39_c0', w, 'sub_a39_c', 'void', ends, ends + interval '6 months');
  perform tests.check('A39 A1-H1: a period that has a paid invoice stays paid', (tests.m39(w)).plan_ends_at = ends + interval '6 months');
  -- Monthly plans are not touched by any of this.
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_m', x, 'monthly', ends));
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_m', x, 'monthly', ends + interval '1 month'));
  perform tests.inv39('in_a39_m', x, 'sub_a39_m', 'void', ends, ends + interval '1 month');
  perform tests.check('A39 A1-H1: a voided monthly invoice changes no date', (tests.m39(x)).plan_ends_at = ends + interval '1 month');

  -- A1-M2. The invoice first, the subscription after it.
  perform tests.inv39('in_a39_early', y, 'sub_a39_early', 'paid', now(), ends, 7700);
  perform tests.check('A39 A1-M2: an early invoice keeps the name of its subscription', (select subscription_id is null and stripe_subscription_id = 'sub_a39_early' from public.invoices where id = 'in_a39_early'));
  perform public.project_subscription_snapshot(tests.sub39('sub_a39_early', y, 'six_month', ends));
  perform tests.check('A39 A1-M2: and is attached when the subscription arrives', (select subscription_id = 'sub_a39_early' from public.invoices where id = 'in_a39_early'));
  perform tests.inv39('in_a39_second', y, 'sub_a39_early', 'paid', ends, ends + interval '6 months', 7700);
  perform tests.check('A39 A1-M2: one that comes after it is attached at once', (select subscription_id = 'sub_a39_early' from public.invoices where id = 'in_a39_second'));
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolution, resolved_at, subscription_id) values ('cs_a39_dup', y, 'founding', 'duplicate', now(), 'sub_a39_dup');
  perform tests.inv39('in_a39_dup', y, 'sub_a39_dup', 'paid', now(), ends, 7700);
  perform tests.check('A39 A1-M2: the invoice of a refunded duplicate is never the first purchase', (select subscription_id is null from public.invoices where id = 'in_a39_dup'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- A1-H3
-- ---------------------------------------------------------------------------------------------------
do $$ declare c jsonb := jsonb_build_object('id', 'cs_a39_x', 'kind', 'checkout', 'user_id', tests.u39(1), 'event_id', 'evt_1', 'price_id', 'price_gone', 'amount_cents', 7700); b jsonb; begin
  perform tests.check('A39 A1-H3: the first failure is news', public.note_unmatched_checkout(c));
  perform tests.check('A39 A1-H3: a retry is counted and is not news', not public.note_unmatched_checkout(c));
  perform tests.check('A39 A1-H3: the row counts its attempts', (select attempts = 2 and resolved_at is null from public.unmatched_checkouts where id = 'cs_a39_x'));
  perform tests.check('A39 A1-H3: a member id that is not one is kept out, the row is not', public.note_unmatched_checkout('{"id": "cs_a39_y", "kind": "checkout", "user_id": "nobody"}'));
  perform tests.check('A39 A1-H3: that row has no member', (select user_id is null from public.unmatched_checkouts where id = 'cs_a39_y'));
  perform tests.login(tests.u39(4));
  b := public.admin_billing();
  perform tests.check('A39 A1-H3: the team sees both, with the member', jsonb_array_length(b->'unmatched_checkouts') >= 2 and b->'unmatched_checkouts' @> '[{"id": "cs_a39_x", "email": "a39-1@test.local", "attempts": 2}]');
  perform tests.check('A39 A1-M1: and the renewals nobody paid', b->'unpaid_renewals' @> '[{"id": "sub_a39_b"}]');
  perform tests.logout();
  perform tests.check('A39 A1-H3: once matched it leaves the list', public.resolve_unmatched_checkout('cs_a39_x') and not public.resolve_unmatched_checkout('cs_a39_x'));
end $$;

-- ---------------------------------------------------------------------------------------------------
-- A1-H4
-- ---------------------------------------------------------------------------------------------------
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '1 month' where user_id in (select tests.u39(n) from generate_series(8, 16) n);
insert into public.talks (id, user_id, title, stage) select ('a0393000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, tests.u39(n), 'A39 talk ' || n, 'apply' from generate_series(8, 20) n;
create or replace function tests.t39(n int) returns uuid language sql as $$ select ('a0393000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
do $$ begin
  insert into public.applications (user_id, talk_id, event_name_manual, status, applied_at) select tests.u39(8), tests.t39(8), 'TEDxMany ' || n, 'applied', current_date from generate_series(1, 130) n;
  perform tests.check('A39 A1-H4: a member can hold more than 100 applications', (select count(*) = 130 from public.applications where user_id = tests.u39(8)));
  delete from public.applications where user_id = tests.u39(8);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- A1-H5 and A1-M13 (and the outline and draft of A2-H3, A2-M4, A2-M5)
-- ---------------------------------------------------------------------------------------------------
insert into public.outlines (id, user_id, talk_id, structure_template) values ('a0394000-0000-0000-0000-000000000001', tests.u39(9), tests.t39(9), 'ted_four_beat');
insert into public.outline_versions (id, user_id, outline_id, version, doc, status, source) values
  ('a0394000-0000-0000-0000-000000000011', tests.u39(9), 'a0394000-0000-0000-0000-000000000001', 1, '{"sections": [{"id": "s1", "purpose": "Open", "talking_points": []}, {"id": "s2", "purpose": "Close", "talking_points": []}]}', 'draft', 'user'),
  ('a0394000-0000-0000-0000-000000000012', tests.u39(9), 'a0394000-0000-0000-0000-000000000001', 2, '{"sections": [{"id": "s1", "purpose": "Another opening", "talking_points": []}, {"id": "s2", "purpose": "Close", "talking_points": []}]}', 'draft', 'user'),
  ('a0394000-0000-0000-0000-000000000013', tests.u39(9), 'a0394000-0000-0000-0000-000000000001', 3, '{"sections": []}', 'draft', 'user'),
  ('a0394000-0000-0000-0000-000000000014', tests.u39(9), 'a0394000-0000-0000-0000-000000000001', 4, '{"sections": [{"id": "s1", "purpose": "  ", "talking_points": [{"id": "p", "text": " "}]}]}', 'draft', 'user');
select tests.login(tests.u39(9));
set local role authenticated;
select tests.expect_error('A39 A2-M4: an outline without sections cannot be finalized', $q$select public.finalize_outline('a0394000-0000-0000-0000-000000000013')$q$, 'OUTLINE_EMPTY');
select tests.expect_error('A39 A2-M4: nor one whose sections say nothing', $q$select public.finalize_outline('a0394000-0000-0000-0000-000000000014')$q$, 'OUTLINE_EMPTY');
select tests.check('A39 A2-M4: and no milestone was given for it', not exists (select 1 from public.milestones where key = 'outline_finalized' and talk_id = tests.t39(9)));
select public.finalize_outline('a0394000-0000-0000-0000-000000000011') is null as finalized;
insert into public.scripts (id, user_id, talk_id, outline_version_id) values ('a0395000-0000-0000-0000-000000000001', tests.u39(9), tests.t39(9), 'a0394000-0000-0000-0000-000000000011');
update public.scripts set draft_id = 'a0396000-0000-0000-0000-00000000000a', draft_started_at = now(), draft_doc = '{"sections": [{"id": "s1", "text": ""}, {"id": "s2", "text": ""}]}' where id = 'a0395000-0000-0000-0000-000000000001';
select tests.check('A39 A2-H3: a draft remembers its outline', (select draft_outline_version_id = 'a0394000-0000-0000-0000-000000000011' from public.scripts where id = 'a0395000-0000-0000-0000-000000000001'));
select tests.expect_error('A39 A2-M5: a section of spaces is not saved', $q$select public.save_script_section('a0395000-0000-0000-0000-000000000001', 'a0396000-0000-0000-0000-00000000000a', 's1', '{"text": "  "}')$q$, 'SECTION_EMPTY');
select public.save_script_section('a0395000-0000-0000-0000-000000000001', 'a0396000-0000-0000-0000-00000000000a', 's1', '{"text": "Words from the first outline."}') is not null as saved;
-- The outline is revised, a new draft starts, its first section fails, and the old draft is put back.
select public.finalize_outline('a0394000-0000-0000-0000-000000000012') is null as revised;
update public.scripts set outline_version_id = 'a0394000-0000-0000-0000-000000000012', draft_id = 'a0396000-0000-0000-0000-00000000000b', draft_doc = '{"sections": [{"id": "s1", "text": ""}, {"id": "s2", "text": ""}]}' where id = 'a0395000-0000-0000-0000-000000000001';
select tests.check('A39 A2-H3: the new draft belongs to the new outline', (select draft_outline_version_id = 'a0394000-0000-0000-0000-000000000012' from public.scripts where id = 'a0395000-0000-0000-0000-000000000001'));
update public.scripts set draft_id = 'a0396000-0000-0000-0000-00000000000a', draft_outline_version_id = 'a0394000-0000-0000-0000-000000000011', draft_doc = '{"sections": [{"id": "s1", "text": "Words from the first outline."}, {"id": "s2", "text": ""}]}' where id = 'a0395000-0000-0000-0000-000000000001';
select tests.check('A39 A2-H3: an old draft that is put back keeps its own outline', (select draft_outline_version_id = 'a0394000-0000-0000-0000-000000000011' and outline_version_id = 'a0394000-0000-0000-0000-000000000012' from public.scripts where id = 'a0395000-0000-0000-0000-000000000001'));
select tests.expect_error('A39 A2-H3: it cannot be continued under the new outline', $q$select public.save_script_section('a0395000-0000-0000-0000-000000000001', 'a0396000-0000-0000-0000-00000000000a', 's2', '{"text": "New words."}')$q$, 'SCRIPT_OUTLINE_CHANGED');
update public.scripts set draft_doc = '{"sections": [{"id": "s1", "text": "Words from the first outline."}, {"id": "s2", "text": "More."}]}', draft_outline_version_id = 'a0394000-0000-0000-0000-000000000012' where id = 'a0395000-0000-0000-0000-000000000001';
select tests.expect_error('A39 A2-H3: nor finished, and the origin of a draft cannot be rewritten',
  format($q$select public.finish_script_draft('a0395000-0000-0000-0000-000000000001', 'a0396000-0000-0000-0000-00000000000a', %s, '{"word_count": 1, "est_seconds": 1}')$q$, (select draft_revision from public.scripts where id = 'a0395000-0000-0000-0000-000000000001')), 'SCRIPT_OUTLINE_CHANGED');
update public.scripts set draft_id = null, draft_doc = null, draft_started_at = null where id = 'a0395000-0000-0000-0000-000000000001';
select tests.check('A39 A2-H3: no draft, no origin', (select draft_outline_version_id is null from public.scripts where id = 'a0395000-0000-0000-0000-000000000001'));
reset role;

create or replace function tests.v39(n int, p_doc jsonb) returns uuid language sql as $$
  insert into public.script_versions (id, user_id, script_id, version, doc, source, word_count) values (('a0397000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, tests.u39(9), 'a0395000-0000-0000-0000-000000000001', n, p_doc, 'user', 700) returning id $$;
create or replace function tests.beats39(p_lines text[]) returns jsonb language sql as $$   -- each line is "section|text"
  select jsonb_agg(jsonb_build_object('order', i, 'section_id', split_part(t, '|', 1), 'text', split_part(t, '|', 2), 'first_words', split_part(split_part(t, '|', 2), ' ', 1), 'purpose', 'idea', 'target_seconds', 5) order by i) from unnest(p_lines) with ordinality x(t, i) $$;
select tests.v39(1, '{"sections": [{"id": "s1", "text": "We can do this. A first thought."}, {"id": "s2", "text": "We can do this. We can do this."}]}') is not null as v1;
update public.scripts set locked_version_id = 'a0397000-0000-0000-0000-000000000001' where id = 'a0395000-0000-0000-0000-000000000001';
select tests.login(tests.u39(9));
set local role authenticated;
select tests.check('A39 A1-M13: (setup) a map with a refrain', public.build_beat_map('a0397000-0000-0000-0000-000000000001', tests.beats39(array['s1|We can do this.', 's1|A first thought.', 's2|We can do this.', 's2|We can do this.'])) = 4);
select public.record_drill_result(id, 'hit') is not null, public.update_beat(id, 'OPEN', 'softly') is null from public.beat_map(tests.t39(9)) where "order" = 1;
select public.record_drill_result(id, 'miss') is not null, public.update_beat(id, 'LAST', 'loud') is null from public.beat_map(tests.t39(9)) where "order" = 4;
select tests.check('A39 A1-M13: (setup) building the same map again', public.build_beat_map('a0397000-0000-0000-0000-000000000001', tests.beats39(array['s1|We can do this.', 's1|A first thought.', 's2|We can do this.', 's2|We can do this.'])) = 4);
select tests.check('A39 A1-M13: each time the line is said keeps its own progress, cue and note',
  (select array_agg(first_words || ':' || hits || ':' || misses || ':' || coalesce(stage_note, '') order by "order") = array['OPEN:1:0:softly', 'A:0:0:', 'We:0:0:', 'LAST:0:1:loud'] from public.beat_map(tests.t39(9))));
reset role;
select tests.v39(2, '{"sections": [{"id": "s9", "text": "We can do this. A first thought."}, {"id": "s2", "text": "We can do this. New words. We can do this."}, {"id": "s3", "text": "We can do this."}]}') is not null as v2;
update public.scripts set locked_version_id = 'a0397000-0000-0000-0000-000000000002' where id = 'a0395000-0000-0000-0000-000000000001';
set local role authenticated;
select tests.check('A39 A1-M13: (setup) a new version with a renamed section and one more refrain', public.build_beat_map('a0397000-0000-0000-0000-000000000002', tests.beats39(array['s9|We can do this.', 's9|A first thought.', 's2|We can do this.', 's2|New words.', 's2|We can do this.', 's3|We can do this.'])) = 6);
select tests.check('A39 A1-M13: the renamed section keeps its line, the extra refrain starts new',
  (select array_agg(first_words || ':' || hits || ':' || misses order by "order") = array['OPEN:1:0', 'A:0:0', 'We:0:0', 'New:0:0', 'LAST:0:1', 'We:0:0'] from public.beat_map(tests.t39(9))));
-- A1-H5
insert into public.claims (user_id, script_version_id, section_id, text) values
  (tests.u39(9), 'a0397000-0000-0000-0000-000000000002', 's9', 'We can do this'), (tests.u39(9), 'a0397000-0000-0000-0000-000000000002', 's2', 'We can do this'),
  (tests.u39(9), 'a0397000-0000-0000-0000-000000000002', 's2', 'New words');
update public.claims set note = 'about the first one', source_url = 'https://example.org/1' where script_version_id = 'a0397000-0000-0000-0000-000000000002' and section_id = 's9';
update public.claims set note = 'about the second one', source_url = 'https://example.org/2' where script_version_id = 'a0397000-0000-0000-0000-000000000002' and section_id = 's2' and text = 'We can do this';
reset role;
select tests.v39(3, '{"sections": [{"id": "s9", "text": "We can do this."}, {"id": "s2", "text": "We can do this. New words."}]}') is not null as v3;
select tests.check('A39 A1-H5: two reviews of the same wording both come along', (select array_agg(note order by note nulls last) = array['about the first one', 'about the second one', null] from public.claims where script_version_id = 'a0397000-0000-0000-0000-000000000003'));
alter table public.claims disable trigger member_row_limit;
insert into public.claims (user_id, script_version_id, text) select tests.u39(9), 'a0397000-0000-0000-0000-000000000001', 'filler number ' || n from generate_series(1, 4600) n;
select tests.v39(4, '{"sections": [{"id": "s9", "text": "We can do this."}, {"id": "s2", "text": "We can do this. New words."}]}') is not null as v4;
select tests.check('A39 A1-H5: close to the cap only copies nobody reviewed make room', (select count(*) = 4 from public.claims where user_id = tests.u39(9) and text = 'We can do this' and script_version_id in ('a0397000-0000-0000-0000-000000000002', 'a0397000-0000-0000-0000-000000000003'))
  and (select count(*) = 3 from public.claims where script_version_id = 'a0397000-0000-0000-0000-000000000004'));
insert into public.claims (user_id, script_version_id, text) select tests.u39(9), 'a0397000-0000-0000-0000-000000000001', 'more filler ' || n from generate_series(1, 400) n;
select tests.v39(5, '{"sections": [{"id": "s9", "text": "We can do this."}, {"id": "s2", "text": "We can do this. New words."}]}') is not null as v5;
select tests.check('A39 A1-H5: at the cap the save works and every reviewed note is still there', (select count(*) >= 6 from public.claims where user_id = tests.u39(9) and note like 'about the %' and script_version_id <> 'a0397000-0000-0000-0000-000000000005')
  and exists (select 1 from public.script_versions where id = 'a0397000-0000-0000-0000-000000000005'));
select tests.check('A39 A1-H5: a claim is never lost to make room for nothing', exists (select 1 from public.claims where user_id = tests.u39(9) and text = 'New words'));
delete from public.claims where user_id = tests.u39(9) and (text like 'filler%' or text like 'more filler%');
alter table public.claims enable trigger member_row_limit;

-- A2-M18
select tests.login(tests.u39(9));
set local role authenticated;
select tests.check('A39 A2-M18: a run belongs to the version that was practiced', (select script_version_id = 'a0397000-0000-0000-0000-000000000001' and word_count = 700 from public.save_timed_run(tests.t39(9), 200, 2, 'timer', 'a0397000-0000-0000-0000-000000000001')));
select tests.check('A39 A2-M18: and is no milestone for another version', not exists (select 1 from public.milestones where talk_id = tests.t39(9) and key = 'first_run_under_time'));
select tests.check('A39 A2-M18: practiced without a script', (select script_version_id is null and word_count is null from public.save_timed_run(tests.t39(9), 200, null, 'timer', null)));
select tests.expect_error('A39 A2-M18: a version of another talk is refused', format($q$select public.save_timed_run(%L, 200, 2, 'timer', %L)$q$, tests.t39(9), gen_random_uuid()), 'VERSION_NOT_FOUND');
select public.save_timed_run(tests.t39(9), 200, 2, 'timer', 'a0397000-0000-0000-0000-000000000002') is not null as locked_run;
select tests.check('A39 A2-M18: the locked version gives the milestone', exists (select 1 from public.milestones where talk_id = tests.t39(9) and key = 'first_run_under_time'));
reset role;

-- ---------------------------------------------------------------------------------------------------
-- A2-H1, A2-M2, A2-M3
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u39(10));
set local role authenticated;
do $$
declare t uuid := tests.t39(10); a jsonb; b jsonb; c jsonb; long text := repeat('word ', 110);
begin
  a := public.save_idea_brief(t, null, null, jsonb_build_object('idea', 'first'), false);
  perform tests.check('A39 A2-H1: the first save makes the brief', a->>'status' = 'saved' and a->>'version' = '1' and a->>'revision' = '1');
  perform tests.check('A39 A2-H1: sent again after a lost reply, it is not a conflict', public.save_idea_brief(t, null, null, jsonb_build_object('idea', 'first'), false)->>'status' = 'saved');
  b := public.save_idea_brief(t, (a->>'id')::uuid, 1, jsonb_build_object('idea', long), false);
  perform tests.check('A39 A2-H1: a save from the same screen goes on', b->>'status' = 'saved' and b->>'revision' = '2');
  c := public.save_idea_brief(t, (a->>'id')::uuid, 1, jsonb_build_object('idea', 'old tab'), false);
  perform tests.check('A39 A2-H1: a screen that is behind changes nothing and learns what is stored', c->>'status' = 'conflict' and c->'answers'->>'idea' = long);
  perform tests.check('A39 A2-H1: the stored brief is as it was', (select answers->>'idea' = long from public.idea_briefs where id = (a->>'id')::uuid));
  perform public.save_brief_completeness((a->>'id')::uuid, 2, '{"note": "good"}');
  b := public.save_idea_brief(t, (a->>'id')::uuid, 2, jsonb_build_object('idea', long), true);
  perform tests.check('A39 A2-H1: finished, the same brief is no longer a draft, and its feedback stays', b->>'is_draft' = 'false' and b->>'id' = a->>'id' and b->>'revision' = '2' and (select completeness->>'note' = 'good' from public.idea_briefs where id = (a->>'id')::uuid));
  b := public.save_idea_brief(t, (a->>'id')::uuid, 2, jsonb_build_object('idea', long || 'and more'), true);
  perform tests.check('A39 A2-H1: a changed final save is a new version', b->>'status' = 'saved' and b->>'version' = '2' and b->>'revision' = '1');
  c := public.save_idea_brief(t, (a->>'id')::uuid, 2, jsonb_build_object('idea', 'old tab'), false);
  perform tests.check('A39 A2-H1: an old tab cannot turn the finished brief into a draft', c->>'status' = 'conflict' and c->>'id' = b->>'id' and (select not is_draft from public.idea_briefs where id = (b->>'id')::uuid));
  -- A2-M2
  perform tests.check('A39 A2-M2: feedback is stored for its revision', public.save_brief_completeness((b->>'id')::uuid, 1, '{"note": "thin"}'));
  c := public.save_idea_brief(t, (b->>'id')::uuid, 1, jsonb_build_object('idea', long || 'changed'), false);
  perform tests.check('A39 A2-M2: it goes when the answers change', (select completeness is null and revision = 2 from public.idea_briefs where id = (b->>'id')::uuid));
  perform tests.check('A39 A2-M2: feedback on the old answers is not stored', not public.save_brief_completeness((b->>'id')::uuid, 1, '{"note": "late"}'));
  perform tests.check('A39 A2-M2: and leaves no trace', (select completeness is null from public.idea_briefs where id = (b->>'id')::uuid));
  -- A2-M3
  perform tests.expect_error('A39 A2-M3: 600 spaces are not a brief', format('select public.save_idea_brief(%L, %L, 2, %L, true)', t, b->>'id', jsonb_build_object('idea', repeat(' ', 600), 'story', E'\n\n')), 'idea_brief_minimum');
  perform tests.check('A39 A2-M3: white space inside counts once', public.meaningful_chars(E'  one \n\n  two  ') = 7 and public.meaningful_chars(null) = 0);
end $$;
select tests.expect_error('A39 A2-H1: not on another member''s talk', format('select public.save_idea_brief(%L, null, null, %L, false)', tests.t39(11), '{}'), 'NOT_FOUND');

-- ---------------------------------------------------------------------------------------------------
-- A2-M1
-- ---------------------------------------------------------------------------------------------------
do $$
declare i uuid; s jsonb := '{"scores": [{"criterion": 1, "level": 3}, {"criterion": 4, "level": 3}, {"criterion": 5, "level": 3}], "gate_passed": true}';
begin
  insert into public.ideas (user_id, talk_id, title_working, throughline) values (tests.u39(10), tests.t39(10), 'Old', 'A line') returning id into i;
  perform tests.check('A39 A2-M1: a score is stored for the text it was made from', public.save_idea_score(i, 1, s) = 'saved');
  perform tests.check('A39 A2-M1: with the revision it is about', (select score->'scores' is not null and score->>'idea_revision' = '1' from public.ideas where id = i));
  update public.ideas set risk_notes = 'a note' where id = i;
  perform tests.check('A39 A2-M1: an edit of something that is not scored keeps it', (select score ? 'scores' and revision = 1 from public.ideas where id = i));
  -- The way the app writes an edit: the old score object with one more author mark.
  update public.ideas set title_working = 'New', score = score || '{"field_sources": {"title_working": "user"}}' where id = i;
  perform tests.check('A39 A2-M1: an edit of scored text drops the score and keeps who wrote what', (select not score ? 'scores' and score->'field_sources'->>'title_working' = 'user' and revision = 2 from public.ideas where id = i));
  perform tests.expect_error('A39 A2-M1: so it cannot be locked', format('select public.lock_idea(%L)', i), 'IDEA_NOT_SCORED');
  perform tests.check('A39 A2-M1: a score that was under way is not attached to the new text', public.save_idea_score(i, 1, s) = 'changed');
  perform tests.check('A39 A2-M1: the new text stays without a score', (select not score ? 'scores' from public.ideas where id = i));
  update public.ideas set score = s || '{"idea_revision": 1}' where id = i;
  perform tests.check('A39 A2-M1: not by a direct write either', (select score is null or not score ? 'scores' from public.ideas where id = i));
  perform tests.check('A39 A2-M1: scored again, it locks', public.save_idea_score(i, 2, s) = 'saved' and (public.lock_idea(i)).status = 'locked');
end $$;
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- A2-M14, A2-M15
-- ---------------------------------------------------------------------------------------------------
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, form_url, curator_verified, last_verified_at)
  select ('a0391000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'tedx-a39-' || n, 'TEDxA39 ' || n, 'a39 ' || n, 'Leeds', 'GB', current_date + 200, 'standard', 'open', current_date + 90, 'https://form.test/' || n, true, now() from generate_series(1, 9) n;
create or replace function tests.e39(n int) returns uuid language sql as $$ select ('a0391000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into public.applications (id, user_id, talk_id, event_id, status, answers) values ('a0392000-0000-0000-0000-000000000001', tests.u39(11), tests.t39(11), tests.e39(1), 'drafting', '{"bio": "words"}');
create or replace function tests.a39(n int) returns public.applications language sql as $$ select * from public.applications where id = ('a0392000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
select tests.login(tests.u39(11));
set local role authenticated;
select tests.expect_error('A39 A2-M14: an unsent application takes no sent date', $q$update public.applications set applied_at = current_date where id = 'a0392000-0000-0000-0000-000000000001'$q$, 'APPLIED_DATE_UNSENT');
update public.applications set status = 'withdrawn', outcome = null where id = 'a0392000-0000-0000-0000-000000000001';
select tests.check('A39 A2-M14: parking is a state of its own', (tests.a39(1)).parked_at is not null);
select tests.expect_error('A39 A2-M14: a parked one takes no sent date either', $q$update public.applications set applied_at = current_date where id = 'a0392000-0000-0000-0000-000000000001'$q$, 'APPLIED_DATE_UNSENT');
update public.applications set notes = 'x', parked_at = null where id = 'a0392000-0000-0000-0000-000000000001';
select tests.check('A39 A2-M14: and a member cannot rewrite that state', (tests.a39(1)).parked_at is not null);
update public.applications set status = 'drafting' where id = 'a0392000-0000-0000-0000-000000000001' and parked_at is not null;
select tests.check('A39 A2-M14: it opens again', (tests.a39(1)).status = 'drafting' and (tests.a39(1)).parked_at is null);
select public.mark_application_applied('a0392000-0000-0000-0000-000000000001', 'drafting', current_date - 20) is not null as sent;
select tests.check('A39 A2-M15: (setup) sent 20 days ago, a follow-up is fine', public.follow_up_allowed('a0392000-0000-0000-0000-000000000001') = 'OK');
select tests.expect_error('A39 A2-M15: the sent date cannot be emptied', $q$update public.applications set applied_at = null where id = 'a0392000-0000-0000-0000-000000000001'$q$, 'APPLIED_DATE_REQUIRED');
update public.applications set applied_at = current_date - 3 where id = 'a0392000-0000-0000-0000-000000000001';
select tests.check('A39 A2-M15: it can be corrected, and the wait follows', public.follow_up_allowed('a0392000-0000-0000-0000-000000000001') = 'TOO_EARLY');
update public.applications set status = 'withdrawn' where id = 'a0392000-0000-0000-0000-000000000001';
select tests.check('A39 A2-M14: withdrawn after sending is not parked', (tests.a39(1)).parked_at is null);
reset role;
alter table public.applications disable trigger applications_parked;
update public.applications set status = 'applied', applied_at = null where id = 'a0392000-0000-0000-0000-000000000001';
alter table public.applications disable trigger applications_gates;
update public.applications set applied_at = null where id = 'a0392000-0000-0000-0000-000000000001';
alter table public.applications enable trigger applications_gates;
alter table public.applications enable trigger applications_parked;
select tests.login(tests.u39(11));
set local role authenticated;
select tests.check('A39 A2-M15: without a sent date there is no follow-up', public.follow_up_allowed('a0392000-0000-0000-0000-000000000001') = 'NO_SENT_DATE');
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- A1-M11
-- ---------------------------------------------------------------------------------------------------
create or replace function tests.talk39(n int) returns public.talks language sql as $$ select * from public.talks where id = tests.t39(n) $$;
update public.talks set event_name_manual = 'Plans', stage = 'apply' where id = tests.t39(12);
insert into public.applications (id, user_id, talk_id, event_id, status, applied_at, event_date) select ('a0392000-0000-0000-0000-0000000000' || (20 + n))::uuid, tests.u39(12), tests.t39(12), tests.e39(n), 'applied', current_date - 20, current_date + 200 + n from generate_series(1, 3) n;
create or replace function tests.set39(n int, p_status text) returns void language sql as $$ update public.applications set status = p_status::public.pipeline_status where id = ('a0392000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
do $$ begin
  perform tests.set39(21, 'accepted'); perform tests.set39(22, 'accepted');
  perform tests.check('A39 A1-M11: (setup) the latest acceptance holds the talk', (tests.talk39(12)).event_id = tests.e39(2));
  perform tests.set39(21, 'declined');
  perform tests.check('A39 A1-M11: correcting the first one leaves the talk with the second', (tests.talk39(12)).event_id = tests.e39(2) and (tests.talk39(12)).event_date = current_date + 202);
  perform tests.set39(22, 'declined');
  perform tests.check('A39 A1-M11: correcting the second does not bring the first back', (tests.talk39(12)).event_id is null and (tests.talk39(12)).event_name_manual = 'Plans' and (tests.talk39(12)).stage = 'apply'
    and not exists (select 1 from public.milestones where talk_id = tests.t39(12) and key = 'acceptance_logged'));
  perform tests.set39(21, 'accepted'); perform tests.set39(22, 'accepted'); perform tests.set39(23, 'accepted');
  update public.applications set event_date = current_date + 300 where id = 'a0392000-0000-0000-0000-000000000021';
  perform tests.set39(22, 'withdrawn'); perform tests.set39(23, 'withdrawn');
  perform tests.check('A39 A1-M11: the acceptance that is left holds the talk, with its date as it is now', (tests.talk39(12)).event_id = tests.e39(1) and (tests.talk39(12)).event_date = current_date + 300
    and exists (select 1 from public.milestones where talk_id = tests.t39(12) and key = 'acceptance_logged'));
  perform tests.set39(21, 'withdrawn');
  perform tests.check('A39 A1-M11: and with none left the talk says what it said at the start', (tests.talk39(12)).event_id is null and (tests.talk39(12)).event_name_manual = 'Plans');
end $$;
-- A talk set up with its event (the invited path): correcting that one leaves no event.
update public.talks set event_name_manual = 'TEDxInvited', stage = 'write' where id = tests.t39(13);
insert into public.applications (id, user_id, talk_id, event_name_manual, status, outcome) values ('a0392000-0000-0000-0000-000000000031', tests.u39(13), tests.t39(13), 'TEDxInvited', 'accepted', 'accepted');
select tests.set39(31, 'declined');
select tests.check('A39 A1-M11: an event whose acceptance was taken back does not stay on the talk', (tests.talk39(13)).event_name_manual is null);

-- ---------------------------------------------------------------------------------------------------
-- A1-M12, A2-M27, A2-M28
-- ---------------------------------------------------------------------------------------------------
insert into public.applications (id, user_id, talk_id, event_id, status, applied_at, event_date) values ('a0392000-0000-0000-0000-000000000041', tests.u39(14), tests.t39(14), tests.e39(5), 'applied', current_date - 20, current_date + 200),
  ('a0392000-0000-0000-0000-000000000042', tests.u39(14), tests.t39(14), tests.e39(6), 'applied', current_date - 20, current_date + 210);
select tests.set39(41, 'accepted'), tests.set39(42, 'accepted'), tests.set39(42, 'declined');
select tests.set39(42, 'accepted');
update public.talks set event_id = tests.e39(5) where id = tests.t39(15);
insert into public.organizer_claims (id, event_id, claimant_email, claimant_role, proposed_updates, created_at) values
  ('a0398000-0000-0000-0000-000000000001', tests.e39(5), 'one@a39.test', 'organizer', jsonb_build_object('application_deadline', (current_date + 44)::text), now() - interval '1 day'),
  ('a0398000-0000-0000-0000-000000000002', tests.e39(5), 'both@a39.test', 'organizer', '{"application_url": "https://dup.test/form", "call_status": "open"}', now()),
  ('a0398000-0000-0000-0000-000000000003', tests.e39(4), 'both@a39.test', 'organizer', '{"call_status": "closed"}', now() - interval '2 days');
insert into public.crawler_runs (id, kind) values ('a0399000-0000-0000-0000-000000000001', 'google_sheet');
insert into public.import_diffs (run_id, entity, record_key, field, before, after, status) values ('a0399000-0000-0000-0000-000000000001', 'event', 'tedx-a39-5', 'expired', 'true', 'false', 'pending');
select tests.login(tests.u39(3));
set local role authenticated;
select public.merge_events(tests.e39(4), tests.e39(5)) is null as merged;
select tests.expect_error('A39 A2-M27: a merged event is not merged again', format('select public.merge_events(%L, %L)', tests.e39(6), tests.e39(5)), 'EVENT_ALREADY_MERGED');
select tests.expect_error('A39 A2-M27: nor verified', format('select public.verify_event(%L, ''open'', null, null)', tests.e39(5)), 'EVENT_MERGED');
reset role;
select tests.logout();
select tests.check('A39 A1-M12: a talk without an application follows the merge', (tests.talk39(15)).event_id = tests.e39(4));
select tests.check('A39 A1-M12: the talk of another event does not', (tests.talk39(14)).event_id = tests.e39(6) and (tests.a39(41)).event_id = tests.e39(4));
select tests.set39(42, 'declined');
select tests.check('A39 A1-M12: a correction after the merge finds the event that was kept', (tests.talk39(14)).event_id = tests.e39(4));
update public.applications set event_date = current_date + 222 where id = 'a0392000-0000-0000-0000-000000000041';
select tests.check('A39 A1-M12: and a new date of the accepted application still reaches the talk', (tests.talk39(14)).event_date = current_date + 222);
create or replace function tests.ev39(n int) returns public.events language sql as $$ select * from public.events where id = tests.e39(n) $$;
update public.events set expired = false, name = 'TEDxA39 5 again', needs_review = true where id = tests.e39(5);
select tests.check('A39 A2-M27: a sheet that says "active" does not bring a merged event back', (tests.ev39(5)).expired and (tests.ev39(5)).merged_into = tests.e39(4) and not (tests.ev39(5)).needs_review);
update public.events set sheet_missing = true where id = tests.e39(5);
insert into public.import_sources (id, kind, label, google_sheet_id) values ('a0399000-0000-0000-0000-0000000000aa', 'google_sheet', 'A39', 'sheet-a39');
insert into public.crawler_runs (id, kind, source_id) values ('a0399000-0000-0000-0000-000000000002', 'google_sheet', 'a0399000-0000-0000-0000-0000000000aa');
select tests.check('A39 A2-M27: nor does a sheet that lists it again', public.begin_sheet_event_snapshot('a0399000-0000-0000-0000-000000000002', 'a0399000-0000-0000-0000-0000000000aa', array['tedx-a39-5']) and (tests.ev39(5)).expired);
select tests.check('A39 A2-M27: nothing the sheet proposed for it is left waiting', not exists (select 1 from public.import_diffs where record_key = 'tedx-a39-5' and status = 'pending'));
select tests.check('A39 A2-M27: a call is not imported onto it', public.apply_call_import('call-a39-5', tests.e39(5), null, '{}', '{}', true) = 'conflict');
select tests.check('A39 A2-M27: the kept event is found through it', public.surviving_event(tests.e39(5)) = tests.e39(4) and public.surviving_event(tests.e39(4)) = tests.e39(4));
select tests.check('A39 A2-M28: a waiting request moves to the event that was kept', (select event_id = tests.e39(4) and status = 'pending' from public.organizer_claims where id = 'a0398000-0000-0000-0000-000000000001'));
select tests.check('A39 A2-M28: two requests of one person become one, the newer value counts', (select status = 'pending' and proposed_updates = '{"call_status": "open", "application_url": "https://dup.test/form"}' from public.organizer_claims where id = 'a0398000-0000-0000-0000-000000000003')
  and (select status = 'rejected' from public.organizer_claims where id = 'a0398000-0000-0000-0000-000000000002'));
select public.decide_organizer_claim('a0398000-0000-0000-0000-000000000001', tests.u39(3), 'approved', null) is not null as approved;
select tests.check('A39 A2-M28: approved, it changes the live event', (tests.ev39(4)).application_deadline = current_date + 44);
insert into public.organizer_claims (id, event_id, claimant_email, claimant_role, proposed_updates) values ('a0398000-0000-0000-0000-000000000009', tests.e39(5), 'late@a39.test', 'organizer', jsonb_build_object('application_deadline', (current_date + 55)::text));
select tests.check('A39 A2-M28: one that was still on the merged event is applied to the kept one', (public.decide_organizer_claim('a0398000-0000-0000-0000-000000000009', tests.u39(3), 'approved', null)).event_id = tests.e39(4) and (tests.ev39(4)).application_deadline = current_date + 55);

-- ---------------------------------------------------------------------------------------------------
-- A1-M14, A2-M26
-- ---------------------------------------------------------------------------------------------------
select tests.check('A39 A1-M14: (setup) the call', public.apply_call_import('call-a39-7', tests.e39(7), null, '{}', jsonb_build_object('call_status', 'open', 'deadline', current_date + 90), true) = 'ok');
create temporary table seen39 as select jsonb_build_object('event', jsonb_build_object('application_deadline', to_jsonb(e)->'application_deadline', 'application_status', to_jsonb(e)->'application_status', 'last_verified_at', to_jsonb(e)->'last_verified_at'),
  'overrides', e.curated_overrides, 'call', (select jsonb_build_object('deadline', to_jsonb(c)->'deadline') from public.application_calls c where c.call_id = 'call-a39-7')) as expected from public.events e where e.id = tests.e39(7);
select tests.login(tests.u39(3));
set local role authenticated;
select public.verify_event(tests.e39(7), null, current_date + 60, null) is null as corrected;
reset role;
select tests.logout();
select tests.check('A39 A1-M14: an import that read the event before the correction writes nothing',
  public.apply_call_import('call-a39-7', tests.e39(7), null, jsonb_build_object('application_deadline', current_date + 95), jsonb_build_object('deadline', current_date + 95), false, (select expected from seen39)) = 'conflict' and (tests.ev39(7)).application_deadline = current_date + 60);
select tests.check('A39 A1-M14: one that read it as it is now does',
  public.apply_call_import('call-a39-7', tests.e39(7), null, '{"theme": "x", "talk_length_target": "12"}', '{}', false, jsonb_build_object('event', jsonb_build_object('application_deadline', current_date + 60, 'talk_length_target', null), 'overrides', (tests.ev39(7)).curated_overrides)) = 'ok' and (tests.ev39(7)).talk_length_target = '12');
update public.events set deadline_raw = 'late spring', deadline_time = '17:00' where id = tests.e39(7);
select tests.login(tests.u39(3));
set local role authenticated;
select public.verify_event(tests.e39(7), null, null, null) is null as unchanged;
select tests.check('A39 A2-M26: an empty date alone still leaves the deadline', (tests.ev39(7)).application_deadline = current_date + 60);
select public.verify_event(tests.e39(7), null, null, 'wrong date', true) is null as cleared;
reset role;
select tests.logout();
select tests.check('A39 A2-M26: cleared on purpose, the date and its wording go', (tests.ev39(7)).application_deadline is null and (tests.ev39(7)).deadline_raw is null and (tests.ev39(7)).deadline_time is null);
select tests.check('A39 A2-M26: and "no date" is remembered as the curator''s value', (tests.ev39(7)).curated_overrides->'application_deadline' @> '{"value": null, "by": "curator"}');
select public.apply_call_import('call-a39-7', tests.e39(7), null, '{}', '{"form_type": "typeform"}', false) = 'ok' as later_import;
select tests.check('A39 A2-M26: a later import of other fields keeps that memory', (tests.ev39(7)).curated_overrides ? 'application_deadline' and (tests.ev39(7)).application_deadline is null);

-- ---------------------------------------------------------------------------------------------------
-- A2-M25
-- ---------------------------------------------------------------------------------------------------
insert into public.event_watches (user_id, event_id, created_at) values (tests.u39(12), tests.e39(8), now() - interval '2 days'), (tests.u39(12), tests.e39(9), now() - interval '2 days');
update public.events set application_status = 'closed' where id in (tests.e39(8), tests.e39(9));
update public.events set event_date = current_date - 2, application_deadline = null where id = tests.e39(8);
update public.events set application_status = 'open' where id in (tests.e39(8), tests.e39(9));
select tests.check('A39 A2-M25: an event that has taken place opens for nobody', not exists (select 1 from public.event_open_alerts_due() where event_id = tests.e39(8)) and exists (select 1 from public.event_open_alerts_due() where event_id = tests.e39(9)));
select tests.check('A39 A2-M25: and is not in the public list or its count', not exists (select 1 from public.public_open_calls where id = tests.e39(8)) and exists (select 1 from public.public_open_calls where id = tests.e39(9))
  and (select open_calls from public.public_counts) = (select count(*) from public.public_open_calls));

-- ---------------------------------------------------------------------------------------------------
-- A2-M11, A2-M19, A2-M20
-- ---------------------------------------------------------------------------------------------------
select tests.login(tests.u39(16));
set local role authenticated;
insert into public.pitch_packs (user_id, talk_id, version, pitch_kit) values (tests.u39(16), tests.t39(16), 1, '{"link": "https://youtu.be/abcdef1", "length_seconds": 90}');
insert into public.pitch_packs (user_id, talk_id, version) values (tests.u39(16), tests.t39(16), 2);
select tests.check('A39 A2-M11: a new pack starts with the filming kit of the last one', (select pitch_kit->>'link' = 'https://youtu.be/abcdef1' from public.pitch_packs where talk_id = tests.t39(16) and version = 2));
do $$
declare t uuid := tests.t39(16); old_link text := 'https://www.youtube.com/watch?v=oldold1'; new_link text := 'https://www.youtube.com/watch?v=newnew1';
begin
  perform public.set_publication(t, 'published', old_link);
  perform tests.check('A39 A2-M20: copy and bio are saved apart', public.save_launch_kit(t, 'copy', jsonb_build_object('linkedin_post', 'Watch ' || old_link, 'applied_url', old_link), old_link, null) = 'saved'
    and public.save_launch_kit(t, 'bio', '{"website_bio": "New bio"}', null, null) = 'saved');
  perform tests.check('A39 A2-M20: copy that was slower does not take the new bio away', public.save_launch_kit(t, 'copy', jsonb_build_object('linkedin_post', 'Later copy ' || old_link, 'bio_updates', '{"website_bio": "Old bio"}'::jsonb), old_link, null) = 'saved');
  perform tests.check('A39 A2-M20: both parts are the latest', (select copy_kit->'bio_updates'->>'website_bio' = 'New bio' and copy_kit->>'linkedin_post' like 'Later%' from public.launch_plans where talk_id = t));
  perform public.set_publication(t, 'published', new_link);
  perform tests.check('A39 A2-M19: copy with the old link is not written over a corrected one', public.save_launch_kit(t, 'copy', jsonb_build_object('linkedin_post', 'Edited ' || old_link), old_link, null) = 'link_changed');
  perform tests.check('A39 A2-M19: the stored copy is as it was', (select copy_kit->>'linkedin_post' like 'Later%' from public.launch_plans where talk_id = t));
  perform tests.check('A39 A2-M19: with the new link it is', public.save_launch_kit(t, 'copy', jsonb_build_object('linkedin_post', 'Edited ' || new_link), new_link, null) = 'saved');
  perform tests.check('A39 A2-M19: a rewrite of a kit that has changed since it was read is refused', public.save_launch_kit(t, 'kit', '{"linkedin_post": "x"}', new_link, '{"linkedin_post": "what I read"}') = 'changed');
end $$;
select tests.expect_error('A39 A2-M19: not on another member''s talk', format('select public.save_launch_kit(%L, ''bio'', ''{}'', null, null)', tests.t39(9)), 'NOT_FOUND');
reset role;
select tests.logout();

-- ---------------------------------------------------------------------------------------------------
-- A1-M6, A2-M22
-- ---------------------------------------------------------------------------------------------------
do $$ declare m uuid := tests.u39(8); f uuid := tests.u39(20); r jsonb; begin
  perform public.settle_credits((public.reserve_credits(m, 'pitch_pack', public.monthly_extra_credit_ceiling() - 10, 'a39-extra')).id);
  perform tests.expect_error('A39 A1-M6: the additional tools have a limit of their own', format($q$select public.reserve_ai_usage(%L, 'launch_copy', 15, 'a39-over')$q$, m), 'COST_CAP_REACHED');
  perform tests.check('A39 A1-M6: at that limit every named allowance still works', (public.reserve_ai_usage(m, 'outline', 20, 'a39-outline', null, 'outline', null, null, null)->>'credits')::int = 20
    and (public.reserve_ai_usage(m, 'factcheck', 10, 'a39-facts', null, null, null, 'factcheck', 10)->>'credits')::int = 10);
  perform public.settle_credits((public.reserve_credits(m, 'outline', public.monthly_credit_ceiling() - 100, 'a39-named')).id);
  perform tests.expect_error('A39 A1-M6: the guard of the named allowances still holds', format($q$select public.reserve_ai_usage(%L, 'outline', 90, 'a39-named-over', null, 'outline', null, null, null)$q$, m), 'COST_CAP_REACHED');
  -- A2-M22
  r := public.reserve_ai_usage(f, 'bio_updater', 3, 'a39-bio-1');
  perform tests.expect_error('A39 A2-M22: not two at the same moment', format($q$select public.reserve_ai_usage(%L, 'bio_updater', 3, 'a39-bio-2')$q$, f), 'SPARK_BIO_LIMIT');
  perform public.release_ai_usage((r->>'ledger_id')::bigint, 'model failed');
  r := public.reserve_ai_usage(f, 'bio_updater', 3, 'a39-bio-3');
  perform tests.check('A39 A2-M22: a rewrite that failed does not use it up', (r->>'credits')::int = 3);
  perform public.settle_credits((r->>'ledger_id')::bigint);
  update public.credits_ledger set created_at = now() - interval '70 days', settled_at = now() - interval '70 days' where user_id = f;
  perform tests.expect_error('A39 A2-M22: the free plan has one, not one a month', format($q$select public.reserve_ai_usage(%L, 'bio_updater', 3, 'a39-bio-4')$q$, f), 'SPARK_BIO_LIMIT');
  update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '1 month' where user_id = f;
  perform tests.check('A39 A2-M22: a member is not limited to one', (public.reserve_ai_usage(f, 'bio_updater', 3, 'a39-bio-5')->>'credits')::int = 3);
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Permissions of everything new
-- ---------------------------------------------------------------------------------------------------
select tests.check('A39 every definer function sets search_path', not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')));
select tests.check('A39 not for members: ' || f, not has_function_privilege('anon', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')) from unnest(array[
  'public.renewal_was_paid(text, timestamptz, timestamptz, integer)', 'public.renewal_given_up(text, timestamptz)', 'public.covered_before(text, timestamptz, integer)', 'public.withdraw_unpaid_renewal(text)',
  'public.note_unpaid_renewal()', 'public.settle_unpaid_renewal()', 'public.adopt_early_invoices()', 'public.record_invoice_event(jsonb)', 'public.note_unmatched_checkout(jsonb)', 'public.resolve_unmatched_checkout(text)',
  'public.enforce_member_row_limit()', 'public.carry_claims_to_new_version()', 'public.keep_idea_score_current()', 'public.keep_draft_origin()', 'public.applications_sent_state()', 'public.applications_after_change()',
  'public.keep_merged_event_retired()', 'public.surviving_event(uuid)', 'public.move_event_references(uuid, uuid)', 'public.decide_organizer_claim(uuid, uuid, text, text)',
  'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean, jsonb)', 'public.carry_pitch_kit()', 'public.uses_named_allowance(text, text, text)', 'public.monthly_extra_credit_ceiling()',
  'public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer)', 'public.reserve_credits(uuid, text, integer, text, uuid)']) f;
select tests.check('A39 for the app server: ' || f, has_function_privilege('service_role', f, 'execute')) from unnest(array['public.record_invoice_event(jsonb)', 'public.note_unmatched_checkout(jsonb)',
  'public.resolve_unmatched_checkout(text)', 'public.surviving_event(uuid)', 'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean, jsonb)', 'public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean)']) f;
select tests.check('A39 for signed-in members only: ' || f, not has_function_privilege('anon', f, 'execute') and has_function_privilege('authenticated', f, 'execute')) from unnest(array[
  'public.save_idea_brief(uuid, uuid, integer, jsonb, boolean)', 'public.save_brief_completeness(uuid, integer, jsonb)', 'public.save_idea_score(uuid, integer, jsonb)', 'public.finalize_outline(uuid)',
  'public.save_script_section(uuid, uuid, text, jsonb)', 'public.finish_script_draft(uuid, uuid, bigint, jsonb)', 'public.build_beat_map(uuid, jsonb)', 'public.merge_events(uuid, uuid)',
  'public.verify_event(uuid, public.call_status, date, text)', 'public.verify_event(uuid, public.call_status, date, text, boolean)', 'public.save_timed_run(uuid, integer, integer, text, uuid)', 'public.save_launch_kit(uuid, text, jsonb, text, jsonb)']) f;
select tests.check('A39 the list of unmatched checkouts has forced row security and no member grant', (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.unmatched_checkouts'::regclass)
  and not has_table_privilege('authenticated', 'public.unmatched_checkouts', 'select') and not has_table_privilege('anon', 'public.unmatched_checkouts', 'select'));
-- The app reads scripts with their outline version embedded. A second foreign key between the two would break that read.
select tests.check('A39 one path between scripts and outline versions', (select count(*) = 1 from pg_constraint where contype = 'f' and conrelid = 'public.scripts'::regclass and confrelid = 'public.outline_versions'::regclass));

select name, detail from tests.results where name like 'A39%' and not passed order by name;
select count(*) filter (where passed) as a39_passed, count(*) filter (where not passed) as a39_failed from tests.results where name like 'A39%';
do $$ begin
  if exists (select 1 from tests.results where name like 'A39%' and not passed) then
    raise exception 'Astra 0039 checks failed: %', (select string_agg(name, ', ') from tests.results where name like 'A39%' and not passed);
  end if;
end $$;
rollback;
