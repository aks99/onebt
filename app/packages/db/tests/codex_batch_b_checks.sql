-- Codex integrated audit, Loop 1, Batch B: the one database change of that batch, in migration 0034.
-- Finding 25: dismiss_variant_field records "Keep mine" on a personalized suggestion in a single statement.
-- Run after rls_and_gates.sql (it creates the tests schema and tests.check). Everything here is rolled back.
\set ON_ERROR_STOP on
begin;
set local client_min_messages = warning;

-- Act as a signed-in member (authenticated role and JWT), or as the server when p_user is null.
create or replace function tests.act_as(p_user uuid) returns void
language plpgsql as $$
begin
  if p_user is null then
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
end $$;

-- 'ok:<rows>' when the statement runs, otherwise '<sqlstate> <message>'.
create or replace function tests.outcome(p_sql text) returns text
language plpgsql as $$
declare n bigint;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return 'ok:' || n;
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

-- ---------------------------------------------------------------------------------------------------
-- Fixtures: two members, each with a Pitch Pack and one personalization of it.
-- ---------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('c0deb000-0000-0000-0000-000000000001', 'codex-b-member@test.local'),
  ('c0deb000-0000-0000-0000-000000000002', 'codex-b-other@test.local');
update public.memberships set plan = 'regular', billing_period = 'monthly', plan_ends_at = now() + interval '30 days'
where user_id in ('c0deb000-0000-0000-0000-000000000001', 'c0deb000-0000-0000-0000-000000000002');
insert into public.talks (id, user_id, title, slot_minutes, target_wpm) values
  ('c0deb100-0000-0000-0000-000000000001', 'c0deb000-0000-0000-0000-000000000001', 'Batch B member: main', 10, 150),
  ('c0deb100-0000-0000-0000-000000000002', 'c0deb000-0000-0000-0000-000000000002', 'Batch B other: main', 10, 150);
insert into public.pitch_packs (id, user_id, talk_id) values
  ('c0deb200-0000-0000-0000-000000000001', 'c0deb000-0000-0000-0000-000000000001', 'c0deb100-0000-0000-0000-000000000001'),
  ('c0deb200-0000-0000-0000-000000000002', 'c0deb000-0000-0000-0000-000000000002', 'c0deb100-0000-0000-0000-000000000002');
insert into public.events (id, name, ai_policy, curator_verified) values
  ('c0deb900-0000-0000-0000-000000000001', 'TEDxCodexBatchB', 'allowed', true);
-- 01: a small personalization. 02: one well over 6,000 characters, the size above which the app's own guard was
-- skipped. 03: one whose __dismissed is not a list. 04: the other member's.
insert into public.pitch_variants (id, user_id, pitch_pack_id, event_id, fields) values
  ('c0deb300-0000-0000-0000-000000000001', 'c0deb000-0000-0000-0000-000000000001', 'c0deb200-0000-0000-0000-000000000001', 'c0deb900-0000-0000-0000-000000000001',
    '{"bio":"Short bio.","why_you":"Short why."}'),
  ('c0deb300-0000-0000-0000-000000000002', 'c0deb000-0000-0000-0000-000000000001', 'c0deb200-0000-0000-0000-000000000001', 'c0deb900-0000-0000-0000-000000000001',
    jsonb_build_object('bio', repeat('A long bio. ', 400), 'why_you', repeat('A long reason. ', 300), 'idea_statement', 'The idea.')),
  ('c0deb300-0000-0000-0000-000000000003', 'c0deb000-0000-0000-0000-000000000001', 'c0deb200-0000-0000-0000-000000000001', 'c0deb900-0000-0000-0000-000000000001',
    '{"bio":"Short bio.","__dismissed":"bio"}'),
  ('c0deb300-0000-0000-0000-000000000004', 'c0deb000-0000-0000-0000-000000000002', 'c0deb200-0000-0000-0000-000000000002', 'c0deb900-0000-0000-0000-000000000001',
    '{"bio":"The other member''s bio."}');

do $$
declare
  v_member uuid := 'c0deb000-0000-0000-0000-000000000001';
  v_small uuid := 'c0deb300-0000-0000-0000-000000000001';
  v_large uuid := 'c0deb300-0000-0000-0000-000000000002';
  v_odd uuid := 'c0deb300-0000-0000-0000-000000000003';
  v_theirs uuid := 'c0deb300-0000-0000-0000-000000000004';
  v_before jsonb;
  v_fields jsonb;
  v_ok boolean;
  v_got text;
begin
  perform tests.check('CODEX-B finding 25: the large fixture is over the 6,000 characters where the old guard was skipped',
    (select length(fields::text) > 6000 from public.pitch_variants where id = v_large));
  select fields into v_before from public.pitch_variants where id = v_large;

  perform tests.act_as(v_member);

  -- The first choice.
  v_ok := public.dismiss_variant_field(v_small, 'why_you');
  select fields into v_fields from public.pitch_variants where id = v_small;
  perform tests.check('CODEX-B finding 25: a dismissed suggestion is recorded, and the suggestions themselves are untouched',
    v_ok and v_fields->'__dismissed' = '["why_you"]'::jsonb and v_fields - '__dismissed' = '{"bio":"Short bio.","why_you":"Short why."}'::jsonb, v_fields::text);

  -- The audit's case. A second tab that loaded the page before the first choice dismisses another suggestion. It
  -- sends only its key: there is no object read earlier to write back, so the first choice cannot be dropped.
  v_ok := public.dismiss_variant_field(v_small, 'bio');
  select fields into v_fields from public.pitch_variants where id = v_small;
  perform tests.check('CODEX-B finding 25: a second dismissal adds to the first instead of replacing it',
    v_ok and v_fields->'__dismissed' = '["why_you","bio"]'::jsonb, v_fields::text);

  -- The same on a personalization of any size.
  v_ok := public.dismiss_variant_field(v_large, 'bio');
  v_ok := public.dismiss_variant_field(v_large, 'idea_statement') and v_ok;
  select fields into v_fields from public.pitch_variants where id = v_large;
  perform tests.check('CODEX-B finding 25: over 6,000 characters both dismissals are kept, and nothing else changes',
    v_ok and v_fields->'__dismissed' = '["bio","idea_statement"]'::jsonb and v_fields - '__dismissed' = v_before, left(v_fields::text, 120));

  -- Asked twice (a double click, a retry): once in the list.
  v_ok := public.dismiss_variant_field(v_small, 'bio');
  select fields into v_fields from public.pitch_variants where id = v_small;
  perform tests.check('CODEX-B finding 25: a key that is already dismissed is not added again',
    v_ok and v_fields->'__dismissed' = '["why_you","bio"]'::jsonb, v_fields::text);

  -- A stored value that is not a list is replaced by one.
  v_ok := public.dismiss_variant_field(v_odd, 'bio');
  select fields into v_fields from public.pitch_variants where id = v_odd;
  perform tests.check('CODEX-B finding 25: a __dismissed value that is not a list becomes a list',
    v_ok and v_fields->'__dismissed' = '["bio"]'::jsonb and v_fields->>'bio' = 'Short bio.', v_fields::text);

  -- Keys the app refuses are refused here as well.
  v_got := tests.outcome(format('select public.dismiss_variant_field(%L, %L)', v_small, '__dismissed'));
  perform tests.check('CODEX-B finding 25: the list''s own key cannot be dismissed', v_got like '22023 INVALID_KEY%', v_got);
  v_got := tests.outcome(format('select public.dismiss_variant_field(%L, %L)', v_small, '   '));
  perform tests.check('CODEX-B finding 25: an empty key is refused', v_got like '22023 INVALID_KEY%', v_got);
  v_got := tests.outcome(format('select public.dismiss_variant_field(%L, null)', v_small));
  perform tests.check('CODEX-B finding 25: a missing key is refused', v_got like '22023 INVALID_KEY%', v_got);
  v_got := tests.outcome(format('select public.dismiss_variant_field(%L, %L)', v_small, repeat('k', 81)));
  perform tests.check('CODEX-B finding 25: a key over 80 characters is refused', v_got like '22023 INVALID_KEY%', v_got);

  -- Another member's personalization, and one that does not exist: false, and nothing is written.
  v_ok := public.dismiss_variant_field(v_theirs, 'bio');
  perform tests.check('CODEX-B finding 25: another member''s personalization is reported as not there', v_ok is false);
  v_ok := public.dismiss_variant_field('c0deb300-0000-0000-0000-0000000000ff', 'bio');
  perform tests.check('CODEX-B finding 25: an unknown personalization is reported as not there', v_ok is false);

  perform tests.act_as(null);
  perform tests.check('CODEX-B finding 25: another member''s personalization is left as it was',
    (select fields = '{"bio":"The other member''s bio."}'::jsonb from public.pitch_variants where id = v_theirs));
end $$;

-- A member whose account is paused reaches the row through the same row level security as a direct update: not at all.
do $$
declare
  v_member uuid := 'c0deb000-0000-0000-0000-000000000001';
  v_small uuid := 'c0deb300-0000-0000-0000-000000000001';
  v_ok boolean;
begin
  update public.pitch_variants set fields = fields - '__dismissed' where id = v_small;
  update public.user_roles set access = 'paused' where user_id = v_member;
  perform tests.act_as(v_member);
  v_ok := public.dismiss_variant_field(v_small, 'bio');
  perform tests.act_as(null);
  perform tests.check('CODEX-B finding 25: the function runs with the caller''s rights, so a paused account changes nothing',
    v_ok is false and (select not fields ? '__dismissed' from public.pitch_variants where id = v_small));
  update public.user_roles set access = 'active' where user_id = v_member;
end $$;

select tests.check('CODEX-B finding 25: members may call the function, visitors may not, and it is not security definer',
  has_function_privilege('authenticated', 'public.dismiss_variant_field(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.dismiss_variant_field(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.dismiss_variant_field(uuid, text)', 'execute')
  and (select not prosecdef from pg_proc where oid = 'public.dismiss_variant_field(uuid, text)'::regprocedure));

-- ---------------------------------------------------------------------------------------------------
select name, coalesce(left(detail, 200), '') as detail from tests.results where name like 'CODEX-B%' and not passed order by name;
select count(*) filter (where passed) as codex_b_passed, count(*) filter (where not passed) as codex_b_failed from tests.results where name like 'CODEX-B%';
do $$
begin
  if exists (select 1 from tests.results where name like 'CODEX-B%' and not passed) then
    raise exception 'Codex Batch B checks failed: %', (select string_agg(name || ' (' || coalesce(detail, '') || ')', '; ') from tests.results where name like 'CODEX-B%' and not passed);
  end if;
  if (select count(*) from tests.results where name like 'CODEX-B%') < 15 then
    raise exception 'Codex Batch B checks did not all run: % of at least 15', (select count(*) from tests.results where name like 'CODEX-B%');
  end if;
end $$;
rollback;
