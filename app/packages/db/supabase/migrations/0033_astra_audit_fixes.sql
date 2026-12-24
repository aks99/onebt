-- 0033: ASTRA audit 1, database half (Batch 1). Re-runnable, like 0032.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters
-- and return type. The new functions are the cross-batch contracts C1 to C18 of the fix plan.
--
--   S1  ownership and uniqueness   ASTRA-1, 22
--   S2  entitlements               ASTRA-2, 13
--   S3  billing                    ASTRA-3, 4, 27, 30
--   S4  AI metering                ASTRA-11, 12, 14, 15, 16
--   S5  applications, reminders    ASTRA-6, 17, 19, 20, 21
--   S6  write, amplify, catalogue  ASTRA-9, 23, 24, 25, 26, 35

-- ===================================================================================================
-- S1. Ownership and uniqueness
-- ===================================================================================================

-- ASTRA-1: record every writing row whose owner differs from its parent's, before anything below touches it.
create table if not exists public.ownership_audit_0033 (
  tbl text not null,
  row_id uuid not null,
  detail text not null,
  found_at timestamptz not null default now(),
  primary key (tbl, row_id, detail)
);
alter table public.ownership_audit_0033 enable row level security;
revoke all on public.ownership_audit_0033 from public, anon, authenticated;
grant select on public.ownership_audit_0033 to service_role;

-- Run before the merge below, and again after it: merging two parents of different owners makes a new mismatch.
create or replace function public.scan_ownership_0033() returns void
language sql set search_path = public as $$
  insert into public.ownership_audit_0033 (tbl, row_id, detail)
  select 'outlines', o.id, format('owner %s, talk %s owned by %s', o.user_id, t.id, t.user_id)
    from public.outlines o join public.talks t on t.id = o.talk_id where o.user_id <> t.user_id
  union all
  select 'scripts', s.id, format('owner %s, talk %s owned by %s', s.user_id, t.id, t.user_id)
    from public.scripts s join public.talks t on t.id = s.talk_id where s.user_id <> t.user_id
  union all
  select 'outline_versions', v.id, format('owner %s, outline %s owned by %s', v.user_id, o.id, o.user_id)
    from public.outline_versions v join public.outlines o on o.id = v.outline_id where v.user_id <> o.user_id
  union all
  select 'script_versions', v.id, format('owner %s, script %s owned by %s', v.user_id, s.id, s.user_id)
    from public.script_versions v join public.scripts s on s.id = v.script_id where v.user_id <> s.user_id
  union all
  select 'scripts', s.id, format('owner %s, outline version %s owned by %s', s.user_id, v.id, v.user_id)
    from public.scripts s join public.outline_versions v on v.id = s.outline_version_id where s.user_id <> v.user_id
  union all
  select 'claims', c.id, format('owner %s, script version %s owned by %s', c.user_id, v.id, v.user_id)
    from public.claims c join public.script_versions v on v.id = c.script_version_id where c.user_id <> v.user_id
  union all
  select 'scripts', s.id, format('locked version %s belongs to script %s, owner %s', v.id, v.script_id, v.user_id)
    from public.scripts s join public.script_versions v on v.id = s.locked_version_id
    where v.script_id <> s.id or v.user_id <> s.user_id
  on conflict do nothing
$$;
revoke all on function public.scan_ownership_0033() from public, anon, authenticated, service_role;
do $$ begin perform public.scan_ownership_0033(); end $$;

-- ASTRA-22: one outline and one script per talk. Duplicates made by simultaneous first requests are merged into one
-- parent. Every version keeps its id and its text; only its number and its parent change. This runs before the
-- composite keys below, so a mismatched legacy row cannot stop it.
do $$
declare
  dup record;
  keep uuid;
  final_version uuid;
  base integer;
  donor public.scripts;
  merged uuid[];
begin
  for dup in select talk_id from public.outlines group by talk_id having count(*) > 1 loop
    -- The talk owner's outline first, then the one with a final version, then the most versions, then the oldest.
    select o.id into keep from public.outlines o join public.talks t on t.id = o.talk_id
    where o.talk_id = dup.talk_id
    order by (o.user_id = t.user_id) desc,
      exists (select 1 from public.outline_versions v where v.outline_id = o.id and v.status = 'final') desc,
      (select count(*) from public.outline_versions v where v.outline_id = o.id) desc, o.created_at, o.id
    limit 1;
    select array_agg(id) into merged from public.outlines where talk_id = dup.talk_id and id <> keep;

    -- One final version may remain per outline: the one finalized last.
    select v.id into final_version from public.outline_versions v join public.outlines o on o.id = v.outline_id
    where o.talk_id = dup.talk_id and v.status = 'final'
    order by v.finalized_at desc nulls last, v.created_at desc, v.id limit 1;
    update public.outline_versions v set status = 'draft' from public.outlines o
    where o.id = v.outline_id and o.talk_id = dup.talk_id and v.status = 'final' and v.id <> final_version;

    select coalesce(max(version), 0) into base from public.outline_versions where outline_id = keep;
    update public.outline_versions v set outline_id = keep, version = base + n.position
    from (
      select x.id, row_number() over (order by o.created_at, o.id, x.version) as position
      from public.outline_versions x join public.outlines o on o.id = x.outline_id
      where o.id = any (merged)
    ) n where v.id = n.id;
    delete from public.outlines where id = any (merged);
    insert into public.audit_log (action, resource_type, resource_id, details)
    values ('outline.merge_duplicates', 'outline', keep::text, jsonb_build_object('talk_id', dup.talk_id, 'merged', merged));
  end loop;

  for dup in select talk_id from public.scripts group by talk_id having count(*) > 1 loop
    select s.id into keep from public.scripts s join public.talks t on t.id = s.talk_id
    where s.talk_id = dup.talk_id
    order by (s.user_id = t.user_id) desc, (s.locked_version_id is not null) desc,
      (select count(*) from public.script_versions v where v.script_id = s.id) desc, s.created_at, s.id
    limit 1;
    select array_agg(id) into merged from public.scripts where talk_id = dup.talk_id and id <> keep;

    select coalesce(max(version), 0) into base from public.script_versions where script_id = keep;
    update public.script_versions v set script_id = keep, version = base + n.position
    from (
      select x.id, row_number() over (order by s.created_at, s.id, x.version) as position
      from public.script_versions x join public.scripts s on s.id = x.script_id
      where s.id = any (merged)
    ) n where v.id = n.id;

    -- An unfinished draft and a deadline the member entered move over only where the kept script has none.
    select * into donor from public.scripts where id = any (merged) and draft_doc is not null
    order by draft_started_at desc nulls last, created_at desc limit 1;
    if found then
      update public.scripts set draft_doc = donor.draft_doc, draft_id = donor.draft_id, draft_started_at = donor.draft_started_at
      where id = keep and draft_doc is null;
    end if;
    update public.scripts set organizer_script_deadline =
      (select max(organizer_script_deadline) from public.scripts where id = any (merged))
    where id = keep and organizer_script_deadline is null;
    delete from public.scripts where id = any (merged);
    insert into public.audit_log (action, resource_type, resource_id, details)
    values ('script.merge_duplicates', 'script', keep::text, jsonb_build_object('talk_id', dup.talk_id, 'merged', merged));
  end loop;
end $$;

do $$ begin perform public.scan_ownership_0033(); end $$;

-- Plain unique indexes, not constraints: PostgREST reads constraints to decide whether an embed is one-to-one, and
-- the embeds in the app must keep their shape. ON CONFLICT (talk_id) works with either.
create unique index if not exists outlines_one_per_talk on public.outlines (talk_id);
create unique index if not exists scripts_one_per_talk on public.scripts (talk_id);

-- ASTRA-1: a child row must have the same owner as its parent.
do $$
declare t text;
begin
  foreach t in array array['talks', 'outlines', 'outline_versions', 'scripts', 'script_versions'] loop
    if not exists (select 1 from pg_constraint where conrelid = ('public.' || t)::regclass and conname = t || '_id_user_id_key') then
      execute format('alter table public.%I add constraint %I unique (id, user_id)', t, t || '_id_user_id_key');
    end if;
  end loop;
end $$;

-- Each composite key REPLACES the single-column key and takes over its name. Two foreign keys between the same two
-- tables would make every unhinted PostgREST embed (scripts -> talks, scripts -> outline_versions,
-- outline_versions -> outlines) ambiguous, and would break the hinted ones. New writes are checked at once; old
-- rows are checked by VALIDATE, and a failure there is a warning because the rows are listed in ownership_audit_0033.
do $$
declare k record;
begin
  for k in select * from (values
    ('outlines', 'talk_id', 'talks', 'cascade'),
    ('outline_versions', 'outline_id', 'outlines', 'cascade'),
    ('scripts', 'talk_id', 'talks', 'cascade'),
    ('scripts', 'outline_version_id', 'outline_versions', 'restrict'),
    ('script_versions', 'script_id', 'scripts', 'cascade'),
    ('claims', 'script_version_id', 'script_versions', 'cascade')
  ) as v(child, col, parent, on_delete) loop
    if not exists (select 1 from pg_constraint where conrelid = ('public.' || k.child)::regclass
      and conname = k.child || '_' || k.col || '_fkey' and cardinality(conkey) = 2) then
      execute format('alter table public.%I drop constraint if exists %I', k.child, k.child || '_' || k.col || '_fkey');
      execute format('alter table public.%I add constraint %I foreign key (%I, user_id) references public.%I (id, user_id) on delete %s not valid',
        k.child, k.child || '_' || k.col || '_fkey', k.col, k.parent, k.on_delete);
    end if;
    begin
      execute format('alter table public.%I validate constraint %I', k.child, k.child || '_' || k.col || '_fkey');
    exception when foreign_key_violation then
      raise warning '0033: % has rows whose owner differs from their % (see ownership_audit_0033). New rows are checked.', k.child, k.parent;
    end;
  end loop;
end $$;

-- locked_version_id is ON DELETE SET NULL, which a composite key would apply to user_id too. A trigger checks it.
create or replace function public.scripts_locked_version_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.locked_version_id is not null and not exists (
    select 1 from public.script_versions v
    where v.id = new.locked_version_id and v.script_id = new.id and v.user_id = new.user_id
  ) then
    raise exception 'LOCKED_VERSION_MISMATCH: the locked version must belong to this script and its owner' using errcode = 'foreign_key_violation';
  end if;
  return new;
end $$;
revoke all on function public.scripts_locked_version_owner() from public, anon, authenticated;
drop trigger if exists scripts_locked_version_owner on public.scripts;
create trigger scripts_locked_version_owner before insert or update of locked_version_id on public.scripts
for each row execute function public.scripts_locked_version_owner();

-- The owner-rights functions check the whole chain themselves and never follow an id into another member's rows.
create or replace function public.finalize_outline(p_version uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.outline_versions; v_talk uuid;
begin
  select ov.* into v from public.outline_versions ov
    join public.outlines o on o.id = ov.outline_id join public.talks t on t.id = o.talk_id
    where ov.id = p_version and ov.user_id = auth.uid() and o.user_id = auth.uid() and t.user_id = auth.uid()
    for update of o;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  update public.outline_versions set status = 'draft'
    where outline_id = v.outline_id and user_id = auth.uid() and status = 'final' and id <> p_version;
  update public.outline_versions set status = 'final' where id = p_version and user_id = auth.uid();
  select talk_id into v_talk from public.outlines where id = v.outline_id and user_id = auth.uid();
  update public.talks set stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
    where id = v_talk and user_id = auth.uid();
  perform public.award_milestone(auth.uid(), v_talk, 'outline_finalized', jsonb_build_object('outline_version_id', p_version));
  perform public.record_activity(auth.uid(), 'outline_finalized', v_talk);
end $$;

create or replace function public.lock_script(p_version uuid, p_override text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v public.script_versions; s public.scripts; t public.talks; v_check text;
begin
  select * into v from public.script_versions where id = p_version and user_id = auth.uid();
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  select talks.* into t from public.talks join public.scripts on scripts.talk_id = talks.id
    where scripts.id = v.script_id and scripts.user_id = auth.uid() and talks.user_id = auth.uid() for update of talks;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  select * into s from public.scripts where id = v.script_id and user_id = auth.uid() for update;
  if s.id is null then raise exception 'NOT_FOUND'; end if;
  select * into v from public.script_versions where id = p_version;
  v_check := public.script_lock_check(v.rubric, p_override);
  if v_check = 'SCRIPT_NOT_SCORED' then raise exception '%', v_check; end if;
  if (v.rubric_slot_minutes, v.rubric_wpm) is distinct from (t.slot_minutes, coalesce(t.measured_wpm, t.target_wpm)) then
    raise exception 'SCRIPT_SCORE_OUTDATED';
  end if;
  if v_check <> 'OK' then raise exception '%', v_check; end if;
  update public.scripts set locked_version_id = p_version, locked_at = now(), lock_override_reason = nullif(trim(coalesce(p_override, '')), ''), unlocked_at = null where id = s.id;
  update public.talks set stage = case when stage in ('position', 'discover', 'apply', 'write') then 'rehearse'::public.talk_stage else stage end where id = t.id;
  perform public.award_milestone(auth.uid(), s.talk_id, 'script_locked', jsonb_build_object('script_version_id', p_version, 'override', p_override is not null));
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'member', 'script.lock', 'script_version', p_version::text, jsonb_build_object('override_reason', p_override));
end $$;

create or replace function public.unlock_script(p_script uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(char_length(trim(p_reason)), 0) < 10 then raise exception 'REASON_REQUIRED'; end if;
  update public.scripts s set locked_version_id = null, unlocked_at = now()
    where s.id = p_script and s.user_id = auth.uid() and s.locked_version_id is not null
      and exists (select 1 from public.talks t where t.id = s.talk_id and t.user_id = auth.uid());
  if not found then raise exception 'NOTHING_LOCKED'; end if;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'member', 'script.unlock', 'script', p_script::text, jsonb_build_object('reason', left(p_reason, 300)));
end $$;

create or replace function public.save_script_section(p_script uuid, p_draft uuid, p_section text, p_patch jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s public.scripts;
  spot integer;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid()
    and exists (select 1 from public.talks t where t.id = scripts.talk_id and t.user_id = auth.uid()) for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft then raise exception 'SCRIPT_DRAFT_CHANGED'; end if;
  select position - 1 into spot from jsonb_array_elements(s.draft_doc->'sections') with ordinality as parts(part, position)
  where part->>'id' = p_section limit 1;
  if spot is null then raise exception 'SCRIPT_DRAFT_CHANGED'; end if;
  -- A section another tab finished first stays as it is.
  if coalesce(btrim(s.draft_doc->'sections'->spot->>'text'), '') = '' then
    update public.scripts set draft_doc = jsonb_set(draft_doc, array['sections', spot::text],
      draft_doc->'sections'->spot || jsonb_build_object('text', p_patch->'text',
        'covered_point_ids', coalesce(p_patch->'covered_point_ids', '[]'), 'uncovered', coalesce(p_patch->'uncovered', '[]')))
    where id = s.id returning * into s;
  end if;
  return jsonb_build_object('doc', s.draft_doc, 'revision', s.draft_revision);
end $$;

create or replace function public.finish_script_draft(p_script uuid, p_draft uuid, p_revision bigint, p_metrics jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s public.scripts;
  v public.script_versions;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid()
    and exists (select 1 from public.talks t where t.id = scripts.talk_id and t.user_id = auth.uid()) for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft or s.draft_revision is distinct from p_revision then
    raise exception 'SCRIPT_DRAFT_CHANGED';
  end if;
  if coalesce(jsonb_array_length(s.draft_doc->'sections'), 0) = 0 or exists (
    select 1 from jsonb_array_elements(s.draft_doc->'sections') part where coalesce(btrim(part->>'text'), '') = ''
  ) then raise exception 'SCRIPT_DRAFT_INCOMPLETE'; end if;
  perform 1 from public.outline_versions where id = s.outline_version_id and user_id = auth.uid() and status = 'final' for share;
  if not found then raise exception 'OUTLINE_NOT_FINAL'; end if;

  insert into public.script_versions
    (user_id, script_id, version, doc, source, word_count, est_seconds, coverage, readability, quirks, post_lock, created_by)
  values (s.user_id, s.id, public.next_script_version(s.id), s.draft_doc, 'llm',
    (p_metrics->>'word_count')::integer, (p_metrics->>'est_seconds')::integer,
    p_metrics->'coverage', p_metrics->'readability', p_metrics->'quirks', s.locked_version_id is not null, s.user_id)
  returning * into v;
  update public.scripts set draft_doc = null, draft_id = null, draft_started_at = null where id = s.id;
  perform public.log_activity(p_kind => 'script_section', p_talk => s.talk_id);
  return jsonb_build_object('id', v.id, 'version', v.version);
end $$;

-- ===================================================================================================
-- S2. Entitlements
-- ===================================================================================================

-- ASTRA-2 (C13): the predicate the app gate uses, for database writes to features sold with membership. A member
-- whose trial or plan has ended keeps read, export and delete on what they saved, and loses insert and update.
create or replace function public.member_can_write() returns boolean
language sql stable security definer set search_path = public as $$
  select public.account_is_active() and public.has_member_access(auth.uid())
$$;
revoke all on function public.member_can_write() from public, anon, authenticated;
grant execute on function public.member_can_write() to authenticated, service_role;

-- The membership test sits in WITH CHECK, and ownership alone stays in USING. A refused update then raises an error
-- the app can report; in USING it would match no rows and look like a save that worked.
do $$
declare t text; own text; app text;
begin
  foreach t in array array['quote_kits', 'pitch_articles', 'slides_checklists', 'story_bank', 'title_workshops',
    'interview_preps', 'organizer_research', 'speaker_one_sheets', 'stage_ladder_plans'] loop
    own := format('user_id = auth.uid() and public.account_is_active() and exists (select 1 from public.talks x where x.id = %I.talk_id and x.user_id = auth.uid())', t);
    app := case when t in ('interview_preps', 'organizer_research') then
      format(' and (application_id is null or exists (select 1 from public.applications a where a.id = %I.application_id and a.user_id = auth.uid()))', t)
      else '' end;
    execute format('drop policy if exists %I on public.%I', t || '_owner_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s and (select public.member_can_write())%s)',
      t || '_owner_insert', t, own, app);
    execute format('drop policy if exists %I on public.%I', t || '_owner_update', t);
    execute format('create policy %I on public.%I for update to authenticated using ((%s) or public.is_admin()) with check ((%s and (select public.member_can_write())%s) or public.is_admin())',
      t || '_owner_update', t, own, own, app);
  end loop;

  -- The Deliver tables are included because the functions below that write them are gated: leaving the tables open
  -- would let the same write through the REST API.
  foreach t in array array['clip_plans', 'press_kits', 'outcomes', 'timed_runs',
    'beats', 'beat_progress', 'runs', 'rehearsal_plans', 'live_audience_logs'] loop
    own := 'user_id = auth.uid() and public.account_is_active()';
    execute format('drop policy if exists %I on public.%I', t || '_own_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s and (select public.member_can_write()))',
      t || '_own_insert', t, own);
    execute format('drop policy if exists %I on public.%I', t || '_own_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s and (select public.member_can_write()))',
      t || '_own_update', t, own, own);
  end loop;
end $$;
drop policy if exists talk_stats_owner_insert on public.talk_stats;
create policy talk_stats_owner_insert on public.talk_stats for insert to authenticated
  with check (public.account_is_active() and (select public.member_can_write())
    and exists (select 1 from public.talks t where t.id = talk_stats.talk_id and t.user_id = auth.uid()));
drop policy if exists talk_stats_owner_update on public.talk_stats;
create policy talk_stats_owner_update on public.talk_stats for update to authenticated
  using (public.account_is_active() and exists (select 1 from public.talks t where t.id = talk_stats.talk_id and t.user_id = auth.uid()))
  with check (public.account_is_active() and (select public.member_can_write())
    and exists (select 1 from public.talks t where t.id = talk_stats.talk_id and t.user_id = auth.uid()));

-- The four owner-rights functions that write Deliver tables skip RLS, so they carry the same test.
create or replace function public.require_member_access(p_user uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.has_member_access(p_user) then
    raise exception 'MEMBERSHIP_REQUIRED' using errcode = 'insufficient_privilege';
  end if;
end $$;
revoke all on function public.require_member_access(uuid) from public, anon, authenticated, service_role;

create or replace function public.save_timed_run(p_talk uuid, p_duration_s integer, p_beat_reached integer default null, p_mode text default 'timer')
returns public.timed_runs language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_talk public.talks%rowtype; v_version uuid; v_words integer; r public.timed_runs%rowtype;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select * into v_talk from public.talks where id = p_talk and user_id = v_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.require_member_access(v_user);
  if p_duration_s is null or p_duration_s <= 0 then raise exception 'RUN_NEEDS_DURATION: a run is saved with its duration' using errcode = 'check_violation'; end if;
  if p_mode not in ('timer', 'prompter') then raise exception 'BAD_MODE' using errcode = 'invalid_parameter_value'; end if;
  if p_mode = 'prompter' and not exists (select 1 from public.feature_flags where key = 'prompter' and enabled) then
    raise exception 'FEATURE_OFF: the prompter arrives after launch' using errcode = 'check_violation';
  end if;
  select s.locked_version_id, sv.word_count into v_version, v_words
    from public.scripts s left join public.script_versions sv on sv.id = s.locked_version_id
    where s.talk_id = p_talk and s.user_id = v_user limit 1;
  insert into public.timed_runs (user_id, talk_id, script_version_id, mode, duration_s, beat_reached, word_count)
    values (v_user, p_talk, v_version, p_mode::public.run_mode, p_duration_s, p_beat_reached, v_words) returning * into r;
  perform public.record_activity(v_user, 'timed_run', p_talk);
  -- 30 seconds is the floor for a run-through (the same floor run_pace_wpm uses for a measurable pace).
  if p_duration_s >= 30 and p_duration_s <= v_talk.slot_minutes * 60 and v_version is not null then
    perform public.award_milestone(v_user, p_talk, 'first_run_under_time', jsonb_build_object('duration_s', p_duration_s, 'slot_minutes', v_talk.slot_minutes));
  end if;
  return r;
end $$;

create or replace function public.build_beat_map(p_version uuid, p_beats jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_script public.scripts%rowtype; v_doc jsonb; v_script_text text; v_beats_text text; n integer;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select s.* into v_script from public.scripts s join public.script_versions sv on sv.script_id = s.id
    where sv.id = p_version and s.user_id = v_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.require_member_access(v_user);
  if v_script.locked_version_id is distinct from p_version then
    raise exception 'SCRIPT_NOT_LOCKED: the beat map is built from the locked version' using errcode = 'check_violation';
  end if;
  if p_beats is null or jsonb_typeof(p_beats) <> 'array' or jsonb_array_length(p_beats) = 0 then
    raise exception 'BEATS_EMPTY' using errcode = 'invalid_parameter_value';
  end if;
  select doc into v_doc from public.script_versions where id = p_version;
  select public.normalize_ws(string_agg(s->>'text', ' ' order by ord)) into v_script_text
    from jsonb_array_elements(v_doc->'sections') with ordinality as t(s, ord);
  select public.normalize_ws(string_agg(b->>'text', ' ' order by (b->>'order')::int)) into v_beats_text
    from jsonb_array_elements(p_beats) b;
  if v_script_text is distinct from v_beats_text then
    raise exception 'BEATS_MISMATCH: the beats must reproduce the script word for word' using errcode = 'check_violation';
  end if;
  delete from public.beats where script_version_id = p_version and user_id = v_user;
  insert into public.beats (user_id, script_version_id, "order", section_id, text, first_words, purpose, target_seconds)
  select v_user, p_version, (b->>'order')::int, b->>'section_id', b->>'text',
         coalesce(nullif(btrim(b->>'first_words'), ''), public.first_words(b->>'text')),
         left(coalesce(b->>'purpose', ''), 40), greatest(1, coalesce((b->>'target_seconds')::int, 1))
  from jsonb_array_elements(p_beats) b;
  get diagnostics n = row_count;
  insert into public.beat_progress (user_id, beat_id) select v_user, id from public.beats where script_version_id = p_version;
  perform public.record_activity(v_user, 'beat_map_built', v_script.talk_id);
  return n;
end $$;

create or replace function public.update_beat(p_beat uuid, p_first_words text default null, p_stage_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not exists (select 1 from public.beats where id = p_beat and user_id = v_user) then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.require_member_access(v_user);
  if p_first_words is not null and length(btrim(p_first_words)) = 0 then raise exception 'CUE_REQUIRED: the cue needs at least one word' using errcode = 'check_violation'; end if;
  update public.beats set
    first_words = coalesce(left(btrim(p_first_words), 60), first_words),
    stage_note = case when p_stage_note is null then stage_note else nullif(left(btrim(p_stage_note), 200), '') end
  where id = p_beat;
end $$;

create or replace function public.record_drill_result(p_beat uuid, p_result text) returns public.beat_progress
language plpgsql security definer set search_path = public as $$
declare bp public.beat_progress%rowtype; next_int integer;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not exists (select 1 from public.beats b where b.id = p_beat and b.user_id = auth.uid()) then
    raise exception 'NOT_FOUND' using errcode = 'no_data_found';
  end if;
  perform public.require_member_access(auth.uid());
  insert into public.beat_progress (user_id, beat_id) values (auth.uid(), p_beat) on conflict do nothing;
  select * into bp from public.beat_progress where user_id = auth.uid() and beat_id = p_beat for update;
  if p_result = 'hit' then
    next_int := case bp.interval_days when 1 then 3 when 3 then 7 when 7 then 14 else 14 end;
    update public.beat_progress set
      hits = hits + 1,
      interval_days = next_int,
      next_review_at = (now() at time zone 'utc')::date + next_int,
      state = (case when next_int >= 14 then 'cold' when next_int >= 7 then 'known' else 'learning' end)::public.beat_state,
      last_reviewed_at = now()
    where user_id = auth.uid() and beat_id = p_beat returning * into bp;
  elsif p_result = 'miss' then
    update public.beat_progress set
      misses = misses + 1,
      interval_days = 1,
      next_review_at = (now() at time zone 'utc')::date + 1,
      state = 'learning',
      last_reviewed_at = now()
    where user_id = auth.uid() and beat_id = p_beat returning * into bp;
  else
    raise exception 'BAD_RESULT: expected hit or miss' using errcode = 'invalid_parameter_value';
  end if;
  return bp;
end $$;

-- ASTRA-13: an active extension carries the member allowances, not only the member gate. The row is recalculated on
-- every consume, so an extension that ends takes the allowances with it.
create or replace function public.ensure_allowance_row(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  m public.memberships%rowtype;
  d record;
  entitled boolean;
  ps date := date_trunc('month', now() at time zone 'utc')::date;
begin
  if not public.caller_may_act_for(p_user) then return; end if;
  select * into m from public.memberships where user_id = p_user;
  entitled := coalesce(m.trial_ends_at > now(), false)
    or coalesce(m.extension_active and (m.extension_until is null or m.extension_until > now()), false);
  select * into d from public.allowance_defaults(m.plan, entitled);
  insert into public.allowances (user_id, period_start, idea_batches_allowed, tailored_applications_allowed,
    outlines_allowed, script_drafts_allowed, editing_passes_allowed, resets_at)
  values (p_user, ps, d.idea_batches, d.tailored, d.outlines, d.drafts, d.passes,
    (ps + interval '1 month') at time zone 'utc')
  on conflict (user_id, period_start) do update set
    idea_batches_allowed = excluded.idea_batches_allowed,
    tailored_applications_allowed = excluded.tailored_applications_allowed,
    outlines_allowed = excluded.outlines_allowed,
    script_drafts_allowed = excluded.script_drafts_allowed,
    editing_passes_allowed = excluded.editing_passes_allowed;
end $$;

create or replace function public.admin_grant_extension(p_user uuid, p_until timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_admin();
  update public.memberships set extension_active = true, extension_until = p_until where user_id = p_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.ensure_allowance_row(p_user);
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'admin', 'grant_extension', 'membership', p_user::text, jsonb_build_object('until', p_until, 'ready_applications', public.ready_applications_sent(p_user)));
end $$;

-- ===================================================================================================
-- S3. Billing
-- ===================================================================================================

-- ASTRA-3, ASTRA-4: when the plan of a paid reservation was applied, and why a payment was refunded.
do $$ begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.founding_seat_reservations'::regclass and attname = 'applied_at' and not attisdropped) then
    alter table public.founding_seat_reservations add column applied_at timestamptz;
    -- Once only: on a later run a paid row without applied_at really is waiting for its plan.
    update public.founding_seat_reservations set applied_at = resolved_at where resolution = 'paid';
  end if;
end $$;
alter table public.founding_seat_reservations add column if not exists refund_reason text;

-- A paid checkout whose plan is not applied yet still blocks another purchase, for up to three days (Stripe's
-- webhook retry window). One already given back as a duplicate does not.
create or replace function public.paid_checkout_unapplied(p_user uuid, p_except text default null) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.founding_seat_reservations r
    where r.user_id = p_user and r.checkout_session_id is distinct from p_except
      and r.resolution = 'paid' and r.applied_at is null and r.resolved_at > now() - interval '3 days'
      and not exists (select 1 from public.founding_seat_reservations d
        where d.subscription_id = r.subscription_id and d.resolution = 'duplicate')
  )
$$;
revoke all on function public.paid_checkout_unapplied(uuid, text) from public, anon, authenticated, service_role;

create or replace function public.claim_plan_checkout(p_user uuid, p_replace text default null) returns text
language plpgsql security definer set search_path = public as $$
declare token text;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if public.has_paid_plan(p_user) or public.paid_checkout_unapplied(p_user) then
    raise exception 'ALREADY_MEMBER: this member has a plan, or a payment that is being confirmed' using errcode = 'check_violation';
  end if;
  if p_replace is not null then
    update public.founding_seat_reservations set resolution = 'released', resolved_at = now()
      where checkout_session_id = p_replace and user_id = p_user and resolution is null
        and (checkout_session_id not like 'pending:%' or created_at < now() - interval '2 minutes');
  end if;
  if exists (select 1 from public.founding_seat_reservations where user_id = p_user and resolution is null) then
    return null;
  end if;
  token := 'pending:' || gen_random_uuid()::text;
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier) values (token, p_user, 'regular');
  return token;
end $$;

create or replace function public.record_plan_checkout(p_user uuid, p_token text, p_session text, p_tier public.plan_kind, p_seat_held boolean, p_expires_at timestamptz)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_expires_at is null or p_expires_at <= now() then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if public.has_paid_plan(p_user) or public.paid_checkout_unapplied(p_user) then return false; end if;
  if p_seat_held then
    perform 1 from public.founding_seats where id = true for update;
    if not exists (select 1 from public.founding_seat_holds where user_id = p_user) then return false; end if;
  end if;
  if not public.record_plan_checkout(p_user, p_token, p_session, p_tier, p_seat_held) then return false; end if;
  update public.founding_seat_reservations set expires_at = p_expires_at where checkout_session_id = p_session;
  return true;
end $$;

-- ASTRA-4: a sold seat can never exceed the cap, in any code path.
do $$ begin
  if exists (select 1 from pg_constraint where conrelid = 'public.founding_seats'::regclass and conname = 'founding_seats_sold_within_total') then
    return;
  elsif exists (select 1 from public.founding_seats where sold > total) then
    insert into public.audit_log (action, resource_type, resource_id, details)
    select 'founding_seats_oversold', 'founding_seats', 'true', jsonb_build_object('sold', sold, 'total', total)
    from public.founding_seats where sold > total
      and not exists (select 1 from public.audit_log where action = 'founding_seats_oversold');
    raise warning '0033: founding seats are already oversold; the cap constraint was not added (see audit_log)';
  else
    alter table public.founding_seats add constraint founding_seats_sold_within_total check (sold <= total);
  end if;
end $$;

-- Turns a member's hold into a sold seat when one is free for them. The caller holds the reservation row; this locks
-- the counter. False, with nothing changed, when every seat is sold or held by someone else.
create or replace function public.take_founding_seat(p_user uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.founding_seats%rowtype; others integer; holding boolean;
begin
  select * into s from public.founding_seats where id = true for update;
  select count(*) filter (where user_id <> p_user), coalesce(bool_or(user_id = p_user), false)
    into others, holding from public.founding_seat_holds;
  if s.sold >= s.total or not (holding or s.sold + others < s.total) then return false; end if;
  delete from public.founding_seat_holds where user_id = p_user;
  update public.founding_seats set sold = s.sold + 1, taken = least(total, s.sold + 1 + others), updated_at = now() where id = true;
  return true;
end $$;
revoke all on function public.take_founding_seat(uuid) from public, anon, authenticated, service_role;

-- C10: age frees only what never reached Stripe (a pending claim, a hold with no session). A real session can still
-- be paid, so it is released by Stripe's expiry event or by the app after Stripe confirms it is unpaid. A hold left
-- behind by a session already on record as closed frees itself as before.
create or replace function public.claim_founding_seat(p_user uuid) returns public.plan_kind
language plpgsql security definer set search_path = public as $$
declare
  s public.founding_seats%rowtype;
  held integer;
begin
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds h where held_at < now() - interval '45 minutes'
    and (checkout_session_id is null or exists (
      select 1 from public.founding_seat_reservations r where r.checkout_session_id = h.checkout_session_id
        and r.user_id = h.user_id and r.resolution in ('expired', 'released', 'duplicate')));
  update public.founding_seat_reservations set resolution = 'expired', resolved_at = now()
    where resolution is null and checkout_session_id like 'pending:%' and created_at < now() - interval '45 minutes';
  select count(*)::int into held from public.founding_seat_holds;

  if exists (select 1 from public.founding_seat_holds where user_id = p_user) then
    update public.founding_seat_holds set held_at = now(), checkout_session_id = null where user_id = p_user;
  elsif s.sold + held < s.total then
    insert into public.founding_seat_holds (user_id) values (p_user);
    held := held + 1;
  elsif s.sold >= s.total then
    update public.founding_seats set taken = least(total, s.sold + held), updated_at = now() where id = true;
    return 'regular';
  else
    raise exception 'FOUNDING_SEATS_HELD: every remaining founding seat is in a checkout right now'
      using errcode = 'check_violation';
  end if;
  update public.founding_seats set taken = least(total, s.sold + held), updated_at = now() where id = true;
  return 'founding';
end $$;

-- C7: 'paid', 'duplicate' (a second payment beside another plan), or 'over_capacity' (a founding payment that
-- arrived after its seat was sold to someone else). The last two are refunded. The seat is counted here, in the same
-- transaction as the verdict, and the same session always gets the same answer.
create or replace function public.settle_plan_checkout(p_user uuid, p_session text, p_created timestamptz, p_tier public.plan_kind, p_subscription text)
returns text language plpgsql security definer set search_path = public as $$
declare
  r public.founding_seat_reservations%rowtype;
  has_row boolean;
  since timestamptz;
  verdict text;
  reason text;
  counted boolean := false;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into r from public.founding_seat_reservations where checkout_session_id = p_session for update;
  has_row := found;
  if has_row and r.resolution in ('paid', 'duplicate') then
    return case when r.refund_reason = 'founding_over_capacity' then 'over_capacity' else r.resolution end;
  end if;
  since := case when has_row then r.created_at else coalesce(p_created, now()) end;
  verdict := case when exists (
      select 1 from public.founding_seat_reservations o
      where o.user_id = p_user and o.checkout_session_id <> p_session and o.resolution = 'paid' and o.resolved_at >= since)
    or public.paid_checkout_unapplied(p_user, p_session)
    or exists (
      select 1 from public.subscriptions s
      where s.user_id = p_user and s.id is distinct from p_subscription and s.status in ('active', 'trialing', 'past_due')
        and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate'))
    then 'duplicate' else 'paid' end;
  if verdict = 'paid' and has_row and r.seat_held and not r.seat_counted then
    counted := public.take_founding_seat(p_user);
    if not counted then verdict := 'duplicate'; reason := 'founding_over_capacity'; end if;
  end if;
  if has_row then
    update public.founding_seat_reservations set resolution = verdict, resolved_at = now(), refund_reason = reason,
      seat_counted = seat_counted or counted, subscription_id = coalesce(p_subscription, subscription_id)
      where checkout_session_id = p_session;
  else
    insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, created_at, resolved_at, resolution, subscription_id)
      values (p_session, p_user, p_tier, since, now(), verdict, p_subscription);
  end if;
  return case when reason is null then verdict else 'over_capacity' end;
end $$;

-- Still called by the webhook after the plan is applied: a no-op once settlement has counted the seat, and it never
-- sells a seat that is not there.
create or replace function public.founding_seat_paid(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Without a session to check, a seat the member's own hold was already turned into counts as counted.
  if exists (select 1 from public.founding_seat_reservations where user_id = p_user and resolution = 'paid' and seat_counted)
    and not exists (select 1 from public.founding_seat_holds where user_id = p_user) then
    return;
  end if;
  perform public.take_founding_seat(p_user);
end $$;
create or replace function public.founding_seat_paid(p_user uuid, p_session text) returns void
language plpgsql security definer set search_path = public as $$
declare r public.founding_seat_reservations%rowtype;
begin
  select * into r from public.founding_seat_reservations where checkout_session_id = p_session and user_id = p_user for update;
  if not found or not r.seat_held or r.seat_counted or r.resolution = 'duplicate' then return; end if;
  if public.take_founding_seat(p_user) then
    update public.founding_seat_reservations set seat_counted = true where checkout_session_id = p_session;
  end if;
end $$;

-- C8: once a paid reservation has been looked at here it no longer blocks. An exception rolls the mark back too.
create or replace function public.apply_checkout_snapshot(p_user uuid, p_session text, p_subscription jsonb) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare sub public.subscriptions := jsonb_populate_record(null::public.subscriptions, p_subscription);
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if sub.user_id is distinct from p_user then return null; end if;
  update public.founding_seat_reservations set applied_at = coalesce(applied_at, now())
    where checkout_session_id = p_session and user_id = p_user and subscription_id = sub.id and resolution = 'paid';
  if not found or not public.is_projected_subscription(p_user, sub.id) then return null; end if;
  perform public.upsert_subscription_event(p_subscription);
  select * into sub from public.subscriptions where id = sub.id;
  if sub.status not in ('active', 'trialing', 'past_due') then return null; end if;
  if sub.current_period_end is null then raise exception 'MISSING_STRIPE_PERIOD_END'; end if;
  if sub.status = 'past_due' then
    sub.current_period_end := coalesce(sub.paid_through,
      (select plan_ends_at from public.memberships where user_id = p_user and plan in ('founding', 'regular')),
      sub.current_period_end);
  end if;
  perform public.apply_paid_plan(p_user, sub.plan, sub.billing_period, sub.founding_price, sub.current_period_end);
  return sub.current_period_end;
end $$;

-- C9: the member's running subscriptions beyond the one that carries their plan. The one that carries it is named by
-- the checkout applied last; without such a checkout it is the oldest.
create or replace function public.overlapping_plan_subscriptions(p_user uuid) returns setof text
language sql stable security definer set search_path = public as $$
  with held as (
    select s.id, s.created_at,
      (select max(r.applied_at) from public.founding_seat_reservations r
        where r.user_id = p_user and r.subscription_id = s.id and r.resolution = 'paid') as applied_at
    from public.subscriptions s
    where s.user_id = p_user and s.status in ('active', 'trialing', 'past_due')
      and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate')
  )
  select id from held order by applied_at desc nulls last, created_at, id offset 1
$$;
revoke all on function public.overlapping_plan_subscriptions(uuid) from public, anon, authenticated;
grant execute on function public.overlapping_plan_subscriptions(uuid) to service_role;

-- Marks a subscription as a duplicate to refund. From then on its events never grant, extend or end the plan. False
-- when the subscription is not this member's.
create or replace function public.mark_subscription_duplicate(p_user uuid, p_subscription text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare tier public.plan_kind;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select plan into tier from public.subscriptions where id = p_subscription and user_id = p_user;
  if not found then return false; end if;
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason)
  values ('sub:' || p_subscription, p_user, tier, now(), 'duplicate', p_subscription, p_reason)
  on conflict (checkout_session_id) do update set resolution = 'duplicate',
    refund_reason = coalesce(excluded.refund_reason, public.founding_seat_reservations.refund_reason);
  return true;
end $$;
revoke all on function public.mark_subscription_duplicate(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_subscription_duplicate(uuid, text, text) to service_role;

-- ASTRA-27: refunds as dated amounts. stripe_payment_refunds keeps one running total per payment; this keeps when
-- each part of it was refunded, so a month's refunds can be added up whatever month the invoice is from.
create table if not exists public.stripe_refund_flows (
  id bigint generated always as identity primary key,
  object_id text not null,
  refunded_at timestamptz not null,
  delta_cents integer not null check (delta_cents > 0)
);
create index if not exists stripe_refund_flows_object_idx on public.stripe_refund_flows (object_id);
create index if not exists stripe_refund_flows_date_idx on public.stripe_refund_flows (refunded_at);
alter table public.stripe_refund_flows enable row level security;
revoke all on public.stripe_refund_flows from public, anon, authenticated;
grant select on public.stripe_refund_flows to service_role;
insert into public.stripe_refund_flows (object_id, refunded_at, delta_cents)
select r.object_id, r.refunded_at, r.amount_cents from public.stripe_payment_refunds r
where not exists (select 1 from public.stripe_refund_flows f where f.object_id = r.object_id);

create or replace function public.record_payment_refund(p_invoice text, p_payment_intent text, p_amount integer, p_refunded_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
declare
  payment_key text := coalesce(p_payment_intent, p_invoice);
  stored public.stripe_payment_refunds;
  recorded bigint;
begin
  if p_amount <= 0 or payment_key is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  insert into public.stripe_payment_refunds (object_id, amount_cents, refunded_at, verified)
  values (payment_key, p_amount, p_refunded_at, true)
  on conflict (object_id) do update set
    amount_cents = greatest(case when stripe_payment_refunds.verified then stripe_payment_refunds.amount_cents end, excluded.amount_cents),
    refunded_at = least(case when stripe_payment_refunds.verified then stripe_payment_refunds.refunded_at end, excluded.refunded_at),
    verified = true
  returning * into stored;
  select coalesce(sum(delta_cents), 0) into recorded from public.stripe_refund_flows where object_id = payment_key;
  -- The total only shrinks when Stripe corrects an amount that 0031 had estimated.
  if stored.amount_cents < recorded then
    delete from public.stripe_refund_flows where object_id = payment_key;
    recorded := 0;
  end if;
  if stored.amount_cents > recorded then
    insert into public.stripe_refund_flows (object_id, refunded_at, delta_cents)
    values (payment_key, p_refunded_at, stored.amount_cents - recorded);
  end if;
  perform public.reconcile_stripe_payment(p_invoice, p_payment_intent);
end $$;

create or replace function public.record_payment_dispute(p_id text, p_invoice text, p_payment text, p_amount integer, p_state text, p_created timestamptz, p_successful_refunds integer) returns void
language plpgsql security definer set search_path = public as $$
declare legacy_amount integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  insert into public.stripe_payment_disputes as d values (p_id, p_invoice, p_payment, p_amount, p_state, p_created)
  on conflict (id) do update set
    invoice_id = coalesce(excluded.invoice_id, d.invoice_id), payment_id = coalesce(excluded.payment_id, d.payment_id),
    amount_cents = excluded.amount_cents, state = excluded.state, event_created = excluded.event_created
  where (d.event_created < excluded.event_created
      or (d.event_created = excluded.event_created and array_position(array['opened','withdrawn','lost','restored'], d.state)
        < array_position(array['opened','withdrawn','lost','restored'], excluded.state)))
    and not (d.state in ('withdrawn','lost','restored') and excluded.state = 'opened');
  -- 0031 represented some withdrawals as refunds. Recheck the actual Charge
  -- refunds before removing a matching legacy entry on reinstatement.
  if p_state = 'restored' and p_successful_refunds is not null and p_payment is not null
    and exists (select 1 from public.stripe_payment_disputes where id = p_id and state = 'restored') then
    delete from public.stripe_payment_refunds where object_id = p_payment and not verified
      and refunded_at <= p_created returning amount_cents into legacy_amount;
    if legacy_amount is not null then
      delete from public.stripe_payment_refunds where object_id = p_invoice and not verified
        and amount_cents = legacy_amount and refunded_at <= p_created;
      -- A total that is gone takes its dated entries with it.
      delete from public.stripe_refund_flows f where f.object_id in (p_payment, p_invoice)
        and not exists (select 1 from public.stripe_payment_refunds r where r.object_id = f.object_id);
      update public.reviews r set status = case when r.returned_at is not null then 'returned'::public.review_status
          when r.submitted_at is not null then 'in_progress'::public.review_status
          when r.reviewer_id is not null then 'assigned'::public.review_status else 'purchased'::public.review_status end
      from public.addon_purchases a where r.purchase_id = a.id and a.stripe_payment_intent_id = p_payment
        and r.status = 'refunded' and r.pre_dispute_status is null and p_successful_refunds < a.amount_cents;
    end if;
    perform public.record_payment_refund(p_invoice, p_payment, p_successful_refunds, p_created);
  end if;
  perform public.reconcile_stripe_payment(p_invoice, p_payment);
end $$;

-- 'refunded' means the money was refunded. 'disputed' means disputes, alone or on top of refunds, took it all.
create or replace function public.reconcile_invoice_payments(p_invoice text) returns void
language plpgsql set search_path = public as $$
declare
  refund_total bigint;
  dispute_total bigint;
  payment_losses bigint;
  direct_disputes bigint;
begin
  select coalesce(sum(least(p.amount_paid_cents, coalesce(r.amount_cents, 0))), 0),
    coalesce(sum(least(p.amount_paid_cents, coalesce(d.amount, 0))), 0),
    coalesce(sum(least(p.amount_paid_cents, coalesce(r.amount_cents, 0) + coalesce(d.amount, 0))), 0)
  into refund_total, dispute_total, payment_losses
  from public.stripe_invoice_payments p
  left join public.stripe_payment_refunds r on r.object_id = p.payment_id
  left join lateral (
    select sum(amount_cents) as amount from public.stripe_payment_disputes
    where payment_id = p.payment_id and (invoice_id is null or invoice_id = p_invoice)
      and state in ('withdrawn', 'lost')
  ) d on true
  where p.invoice_id = p_invoice;

  -- Legacy invoice-keyed refunds duplicated payment-keyed totals. Use the larger
  -- amount to retain invoice-only refunds without counting both representations.
  refund_total := greatest(refund_total,
    (select amount_cents from public.stripe_payment_refunds where object_id = p_invoice));
  select coalesce(sum(amount_cents), 0) into direct_disputes
  from public.stripe_payment_disputes d where d.invoice_id = p_invoice and d.state in ('withdrawn', 'lost')
    and not exists (select 1 from public.stripe_invoice_payments p where p.invoice_id = p_invoice and p.payment_id = d.payment_id);
  update public.invoices set
    refunded_cents = least(amount_paid_cents, refund_total),
    disputed_cents = least(amount_paid_cents, dispute_total + direct_disputes),
    status = case when paid_at is null then status
      when amount_paid_cents > 0 and refund_total >= amount_paid_cents then 'refunded'
      when amount_paid_cents > 0 and dispute_total + direct_disputes > 0
        and greatest(payment_losses, refund_total) + direct_disputes >= amount_paid_cents then 'disputed'
      else 'paid' end
  where id = p_invoice;
end $$;

create or replace function public.record_invoice_event(p_invoice jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  incoming public.invoices%rowtype := jsonb_populate_record(null::public.invoices, p_invoice);
  previous public.invoices%rowtype;
  incoming_paid boolean := incoming.paid_at is not null;
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  perform public.save_invoice_payment_links(p_invoice->'payment_links');
  select * into previous from public.invoices where id = incoming.id for update;
  if not incoming_paid and (previous.paid_at is not null or previous.status in ('paid', 'refunded', 'disputed')) then
    perform public.reconcile_invoice_payments(incoming.id);
    return false;
  end if;
  if previous.last_event_created > incoming.last_event_created
     and (not incoming_paid or previous.paid_at is not null) then
    perform public.reconcile_invoice_payments(incoming.id);
    return false;
  end if;

  incoming.stripe_payment_intent_id := coalesce(incoming.stripe_payment_intent_id, previous.stripe_payment_intent_id);
  insert into public.invoices (id, user_id, subscription_id, stripe_payment_intent_id, amount_paid_cents, tax_cents,
    status, hosted_invoice_url, paid_at, refunded_cents, last_event_created)
  values (incoming.id, incoming.user_id, coalesce(incoming.subscription_id, previous.subscription_id),
    incoming.stripe_payment_intent_id, incoming.amount_paid_cents, incoming.tax_cents,
    case when incoming_paid then 'paid' else incoming.status end,
    coalesce(incoming.hosted_invoice_url, previous.hosted_invoice_url), coalesce(previous.paid_at, incoming.paid_at),
    0, greatest(incoming.last_event_created, previous.last_event_created))
  on conflict (id) do update set
    subscription_id = excluded.subscription_id, stripe_payment_intent_id = excluded.stripe_payment_intent_id,
    amount_paid_cents = excluded.amount_paid_cents, tax_cents = excluded.tax_cents, status = excluded.status,
    hosted_invoice_url = excluded.hosted_invoice_url, paid_at = excluded.paid_at, refunded_cents = excluded.refunded_cents,
    last_event_created = excluded.last_event_created;

  if incoming.stripe_payment_intent_id is not null and incoming.amount_paid_cents > 0
    and not exists (select 1 from public.stripe_invoice_payments where invoice_id = incoming.id) then
    insert into public.stripe_invoice_payments values (incoming.id, incoming.stripe_payment_intent_id, incoming.amount_paid_cents)
    on conflict do nothing;
  end if;
  perform public.reconcile_invoice_payments(incoming.id);

  -- This projection uses open for a failed invoice. Email only the first transition into that state.
  return not incoming_paid and incoming.status = 'open' and previous.status is distinct from 'open' and (select refunded_cents = 0 from public.invoices where id = incoming.id);
end $$;

-- Invoices already closed by a dispute were stored as refunded.
do $$
declare bill text;
begin
  for bill in select id from public.invoices where disputed_cents > 0 and status = 'refunded' loop
    perform public.reconcile_invoice_payments(bill);
  end loop;
end $$;

-- C12
create or replace function public.admin_billing() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.assert_admin();
  select jsonb_build_object(
    'founding_seats_remaining', public.founding_seats_remaining(),
    'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'email', u.email, 'status', s.status, 'plan', s.plan, 'period', s.billing_period, 'founding', s.founding_price,
        'amount_cents', s.amount_cents, 'monthly_cents', public.monthly_value_cents(s.amount_cents, s.billing_period), 'period_end', s.current_period_end, 'cancel_at', s.cancel_at, 'canceled_at', s.canceled_at) order by s.created_at desc), '[]')
      from (select * from public.subscriptions order by created_at desc limit 200) s join auth.users u on u.id = s.user_id),
    -- Members Stripe is charging for more than one plan: [{user_id, email, subscriptions: [id, ...]}]
    'overlapping_subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'email', u.email, 'subscriptions', o.ids) order by u.email), '[]')
      from (select s.user_id, jsonb_agg(s.id order by s.created_at, s.id) as ids from public.subscriptions s
        where s.status in ('active', 'trialing', 'past_due')
          and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate')
        group by s.user_id having count(*) > 1) o join auth.users u on u.id = o.user_id),
    'invoices', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', u.email, 'amount_paid_cents', i.amount_paid_cents, 'tax_cents', i.tax_cents, 'refunded_cents', i.refunded_cents, 'disputed_cents', i.disputed_cents, 'status', i.status, 'paid_at', i.paid_at, 'url', i.hosted_invoice_url) order by i.created_at desc), '[]')
      from (select * from public.invoices order by created_at desc limit 100) i join auth.users u on u.id = i.user_id),
    'addons', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'email', u.email, 'kind', a.kind, 'amount_cents', a.amount_cents, 'purchased_at', a.purchased_at, 'refunded_at', a.refunded_at,
        'review_status', (select r.status from public.reviews r where r.purchase_id = a.id limit 1), 'due_at', (select r.due_at from public.reviews r where r.purchase_id = a.id limit 1)) order by a.purchased_at desc), '[]')
      from public.addon_purchases a join auth.users u on u.id = a.user_id),
    'revenue_this_month_cents', (select coalesce(sum(greatest(amount_paid_cents - refunded_cents - disputed_cents, 0)), 0) from public.invoices where paid_at >= date_trunc('month', now())),
    'tax_this_month_cents', (select coalesce(sum(tax_cents), 0) from public.invoices where paid_at >= date_trunc('month', now())),
    -- An older entry keyed by invoice repeats the entry keyed by that invoice's payment; count the payment's.
    'refunds_this_month_cents', (select coalesce(sum(f.delta_cents), 0) from public.stripe_refund_flows f
      where f.refunded_at >= date_trunc('month', now()) and not exists (
        select 1 from public.stripe_invoice_payments p join public.stripe_refund_flows paid on paid.object_id = p.payment_id
        where p.invoice_id = f.object_id and p.payment_id <> f.object_id)),
    'disputes_this_month_cents', (select coalesce(sum(amount_cents), 0) from public.stripe_payment_disputes
      where state in ('withdrawn', 'lost') and event_created >= date_trunc('month', now()))
  ) into v;
  return v;
end $$;

-- ASTRA-30 (C11): the review and its audit entry are written together. Sending the same outcome again succeeds and
-- puts back an audit entry that is missing.
create or replace function public.fulfill_review(p_review uuid, p_reviewer uuid, p_notes jsonb, p_rubric jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.reviews; again boolean := false;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  p_notes := nullif(p_notes, 'null'::jsonb);
  p_rubric := nullif(p_rubric, 'null'::jsonb);
  select * into r from public.reviews where id = p_review for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if r.status = 'in_progress' then
    update public.reviews set status = 'returned', returned_at = now(), reviewer_id = p_reviewer, notes = p_notes, rubric = p_rubric
      where id = p_review returning * into r;
  elsif r.status = 'returned' then
    if (r.notes, r.rubric) is distinct from (p_notes, p_rubric) then
      raise exception 'ALREADY_RETURNED_DIFFERENT' using errcode = 'check_violation';
    end if;
    again := true;
  else
    raise exception 'NOT_IN_PROGRESS' using errcode = 'check_violation';
  end if;
  if not again or not exists (select 1 from public.audit_log
    where action = 'review_fulfilled' and resource_type = 'review' and resource_id = p_review::text) then
    insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (r.reviewer_id, 'admin', 'review_fulfilled', 'review', p_review::text, jsonb_build_object('reviewer_id', r.reviewer_id));
  end if;
  return jsonb_build_object('review', to_jsonb(r), 'already', again);
end $$;
revoke all on function public.fulfill_review(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.fulfill_review(uuid, uuid, jsonb, jsonb) to service_role;

-- ===================================================================================================
-- S4. AI metering
-- ===================================================================================================

-- ASTRA-15, ASTRA-16: one ledger row carries everything an AI request used: credits, the monthly allowance (with the
-- piece of work it was used once for), fair use, and the month they belong to. The keys are set only when that part
-- was used; the *_taken flags say whether it is used right now, so giving it back happens once, in the right month.
alter table public.credits_ledger
  add column if not exists allowance_key text,
  add column if not exists allowance_scope text,
  add column if not exists allowance_period date,
  add column if not exists allowance_taken boolean not null default false,
  add column if not exists fair_use_key text,
  add column if not exists fair_use_taken boolean not null default false;

create or replace function public.shift_allowance_usage(p_user uuid, p_period date, p_allowance_key text, p_fair_use_key text, p_by integer) returns void
language plpgsql security definer set search_path = public as $$
declare col text;
begin
  if p_allowance_key is not null then
    col := case p_allowance_key
      when 'idea_batch' then 'idea_batches_used'
      when 'tailored_application' then 'tailored_applications_used'
      when 'outline' then 'outlines_used'
      when 'script_draft' then 'script_drafts_used'
      when 'editing_pass' then 'editing_passes_used' end;
    if col is null then raise exception 'UNKNOWN_ALLOWANCE: %', p_allowance_key using errcode = 'invalid_parameter_value'; end if;
    execute format('update public.allowances set %1$I = greatest(%1$I + $1, 0) where user_id = $2 and period_start = $3', col) using p_by, p_user, p_period;
  end if;
  if p_fair_use_key is not null then
    if p_fair_use_key !~ '^[a-z_]+$' then raise exception 'UNKNOWN_FAIR_USE: %', p_fair_use_key using errcode = 'invalid_parameter_value'; end if;
    col := 'fair_use_' || p_fair_use_key || '_used';
    execute format('update public.allowances set %1$I = greatest(%1$I + $1, 0) where user_id = $2 and period_start = $3', col) using p_by, p_user, p_period;
  end if;
end $$;
revoke all on function public.shift_allowance_usage(uuid, date, text, text, integer) from public, anon, authenticated, service_role;

-- Everything that ends a reservation without delivering work comes through here. Repeating it changes nothing.
create or replace function public.release_credits(p_ledger_id bigint, p_note text default null) returns public.credits_ledger
language plpgsql security definer set search_path = public as $$
declare entry public.credits_ledger%rowtype;
begin
  select * into entry from public.credits_ledger where id = p_ledger_id;
  if not found then return entry; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || entry.user_id::text, 0));
  select * into entry from public.credits_ledger where id = p_ledger_id for update;
  if entry.status <> 'reserved' then return entry; end if;
  perform public.shift_allowance_usage(entry.user_id, entry.allowance_period,
    case when entry.allowance_taken then entry.allowance_key end, case when entry.fair_use_taken then entry.fair_use_key end, -1);
  if entry.allowance_taken and entry.allowance_scope is not null then
    delete from public.allowance_scopes
      where user_id = entry.user_id and allowance_key = entry.allowance_key and scope_id = entry.allowance_scope;
  end if;
  update public.credits_ledger set status = 'released', settled_at = now(), note = coalesce(p_note, note),
    allowance_taken = false, fair_use_taken = false
  where id = p_ledger_id returning * into entry;
  return entry;
end $$;

-- C2
create or replace function public.release_ai_usage(p_ledger_id bigint, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.release_credits(p_ledger_id, p_note);
end $$;
revoke all on function public.release_ai_usage(bigint, text) from public, anon, authenticated;
grant execute on function public.release_ai_usage(bigint, text) to service_role;

-- A request that died. It is charged only when its generation was logged as delivered (status ok). A generation the
-- linter blocked was not delivered (decision D1), so it goes back like any other.
create or replace function public.recover_credit_leases(p_user uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare expired record; n integer := 0;
begin
  for expired in
    select r.id, (select c.id from public.llm_calls c where c.credits_ledger_id = r.id and c.status = 'ok'
      order by c.created_at desc limit 1) as call_id
    from public.credits_ledger r
    where r.user_id = p_user and r.status = 'reserved' and coalesce(r.lease_expires_at, r.created_at + interval '15 minutes') <= clock_timestamp()
    order by r.id for update of r
  loop
    if expired.call_id is null then
      perform public.release_credits(expired.id, 'lease expired');
    else
      update public.credits_ledger set status = 'settled', llm_call_id = coalesce(llm_call_id, expired.call_id), settled_at = now(), note = 'lease expired'
      where id = expired.id;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Work that outlived its lease is still charged: what the expiry gave back is used again, in its own month and
-- without a cap check, because the member has the result. If a retry has since paid for the same piece of work, its
-- allowance is not used twice.
create or replace function public.settle_credits(p_ledger_id bigint, p_llm_call uuid default null) returns public.credits_ledger
language plpgsql security definer set search_path = public as $$
declare entry public.credits_ledger%rowtype; use_allowance boolean;
begin
  select * into entry from public.credits_ledger where id = p_ledger_id;
  if not found then raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || entry.user_id::text, 0));
  select * into entry from public.credits_ledger where id = p_ledger_id for update;
  if entry.status = 'released' and entry.note = 'lease expired' then
    use_allowance := entry.allowance_key is not null;
    if use_allowance and entry.allowance_scope is not null then
      insert into public.allowance_scopes (user_id, allowance_key, scope_id)
      values (entry.user_id, entry.allowance_key, entry.allowance_scope) on conflict do nothing;
      use_allowance := found;
    end if;
    perform public.shift_allowance_usage(entry.user_id, entry.allowance_period,
      case when use_allowance then entry.allowance_key end, entry.fair_use_key, 1);
    update public.credits_ledger set allowance_taken = use_allowance, fair_use_taken = fair_use_key is not null where id = p_ledger_id;
  elsif entry.status <> 'reserved' then
    return entry;
  end if;
  update public.credits_ledger set status = 'settled', settled_at = now(), llm_call_id = coalesce(p_llm_call, llm_call_id)
  where id = p_ledger_id returning * into entry;
  return entry;
end $$;

-- C1: one reservation for one AI request. Any refusal undoes every part of it. ledger_id is null when the request
-- uses nothing (a later section of a script draft whose allowance is already paid).
create or replace function public.reserve_ai_usage(
  p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid default null,
  p_allowance_key text default null, p_allowance_scope text default null,
  p_fair_use_key text default null, p_fair_use_cap integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  entry public.credits_ledger%rowtype;
  charge integer := coalesce(p_credits, 0);
  scope text := left(p_allowance_scope, 200);
  allowance_used boolean := false;
  fair_used boolean := p_fair_use_key is not null;
  used bigint;
  reserved_at timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));
  perform public.recover_credit_leases(p_user);

  select * into entry from public.credits_ledger where user_id = p_user and idempotency_key = p_idempotency_key for update;
  if found and entry.status <> 'released' then
    return jsonb_build_object('ledger_id', entry.id, 'credits', entry.credits,
      'allowance_taken', entry.allowance_taken, 'fair_use_taken', entry.fair_use_taken);
  end if;

  -- ASTRA-14: the free plan includes one Pitch Pack.
  if p_action = 'pitch_pack' and not public.has_member_access(p_user) and (
    exists (select 1 from public.pitch_packs where user_id = p_user)
    or exists (select 1 from public.credits_ledger where user_id = p_user and action_key = 'pitch_pack' and status = 'reserved')
  ) then
    raise exception 'SPARK_PACK_LIMIT: the free plan includes one Pitch Pack' using errcode = 'check_violation';
  end if;

  if p_allowance_key is not null then
    if scope is null then
      allowance_used := true;
    else
      insert into public.allowance_scopes (user_id, allowance_key, scope_id) values (p_user, p_allowance_key, scope) on conflict do nothing;
      allowance_used := found;
      if not allowance_used then charge := 0; end if;   -- this piece of work is already paid for
    end if;
    if allowance_used then perform public.consume_allowance(p_user, p_allowance_key); end if;
  end if;
  if fair_used then
    if p_fair_use_key !~ '^[a-z_]+$' or p_fair_use_cap is null then
      raise exception 'UNKNOWN_FAIR_USE: % (cap %)', p_fair_use_key, p_fair_use_cap using errcode = 'invalid_parameter_value';
    end if;
    perform public.consume_fair_use(p_user, p_fair_use_key, p_fair_use_cap);
  end if;

  reserved_at := clock_timestamp();
  if charge > 0 then
    select coalesce(sum(credits), 0) into used from public.credits_ledger
    where user_id = p_user and status in ('reserved', 'settled') and created_at >= date_trunc('month', reserved_at, 'UTC');
    if used + charge > 1200 then raise exception 'COST_CAP_REACHED' using errcode = 'check_violation'; end if;
  end if;

  if charge > 0 or allowance_used or fair_used then
    insert into public.credits_ledger as l (user_id, talk_id, action_key, credits, status, idempotency_key, created_at, lease_expires_at,
      allowance_key, allowance_scope, allowance_period, allowance_taken, fair_use_key, fair_use_taken)
    values (p_user, p_talk, p_action, charge, 'reserved', p_idempotency_key, reserved_at, reserved_at + interval '15 minutes',
      case when allowance_used then p_allowance_key end, case when allowance_used then scope end,
      date_trunc('month', now() at time zone 'utc')::date, allowance_used, p_fair_use_key, fair_used)
    on conflict (user_id, idempotency_key) do update set   -- only a released attempt gets this far
      talk_id = excluded.talk_id, action_key = excluded.action_key, credits = excluded.credits, status = 'reserved',
      created_at = excluded.created_at, lease_expires_at = excluded.lease_expires_at, settled_at = null, note = null, llm_call_id = null,
      allowance_key = excluded.allowance_key, allowance_scope = excluded.allowance_scope, allowance_period = excluded.allowance_period,
      allowance_taken = excluded.allowance_taken, fair_use_key = excluded.fair_use_key, fair_use_taken = excluded.fair_use_taken
    returning * into entry;
  else
    entry.id := null;
  end if;
  return jsonb_build_object('ledger_id', entry.id, 'credits', charge, 'allowance_taken', allowance_used, 'fair_use_taken', fair_used);
end $$;
revoke all on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) to service_role;

-- C3 (ASTRA-11): the charge and the saved result are stored together, so a retry finds the result it was charged for.
create or replace function public.finish_ai_generation(p_user uuid, p_ledger_id bigint, p_llm_call uuid, p_cache_key text, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_ledger_id is not null then
    if not exists (select 1 from public.credits_ledger where id = p_ledger_id and user_id = p_user) then
      raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found';
    end if;
    perform public.settle_credits(p_ledger_id, p_llm_call);
  end if;
  if p_cache_key is not null then perform public.ai_result_put(p_user, p_cache_key, p_result); end if;
end $$;
revoke all on function public.finish_ai_generation(uuid, bigint, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ai_generation(uuid, bigint, uuid, text, jsonb) to service_role;

-- ===================================================================================================
-- S5. Applications and reminders
-- ===================================================================================================

-- ASTRA-19 (C5): one trigger drops a readiness result that no longer describes the application. It runs after the
-- guard on the gate columns and before applications_gates (triggers fire in name order), so an edited Ready draft
-- goes back to Drafting instead of failing the Ready gate or staying Ready without a pass.
drop trigger if exists reset_readiness_after_answer_change on public.applications;
drop function if exists public.reset_readiness_when_answers_change();
create or replace function public.reset_readiness_when_event_changes() returns trigger
language plpgsql set search_path = public as $$
declare unsent boolean := old.status in ('planned', 'researching', 'drafting', 'ready');
begin
  if new.answers is distinct from old.answers
    or (unsent and (new.event_id, new.event_name_manual) is distinct from (old.event_id, old.event_name_manual)) then
    new.readiness_passed := false;
    new.readiness_checked_at := null;
    -- A sent application keeps the scores it was sent with.
    if unsent then
      new.readiness := null;
      if new.status = 'ready' then new.status := 'drafting'; end if;
    end if;
  end if;
  return new;
end $$;

create or replace function public.reset_readiness_when_requirements_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.applications set readiness_passed = false, readiness_checked_at = null, readiness = null,
    status = case when status = 'ready' then 'drafting'::public.pipeline_status else status end
  where event_id = new.id and status in ('planned', 'researching', 'drafting', 'ready')
    and (readiness_passed or readiness_checked_at is not null or readiness is not null);
  return null;
end $$;

create or replace function public.save_application_readiness(p_application uuid, p_user uuid, p_answers jsonb, p_context text, p_readiness jsonb, p_passed boolean, p_checked_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  -- Event before application: a requirements change takes the two rows in the same order.
  perform 1 from public.events where id = (select event_id from public.applications where id = p_application and user_id = p_user) for share;
  perform 1 from public.applications where id = p_application and user_id = p_user for update;
  update public.applications set readiness = p_readiness, readiness_passed = p_passed, readiness_checked_at = p_checked_at,
    status = case when not p_passed and status = 'ready' then 'drafting'::public.pipeline_status else status end
  where id = p_application and user_id = p_user and answers = p_answers
    and public.application_readiness_context(id, user_id) = p_context;
  return found;
end $$;

-- ASTRA-20: the count and the move are one step per member. The key is the one enforce_trial_event_limit takes.
create or replace function public.applications_gates() returns trigger
language plpgsql as $$
declare
  active_drafts integer;
begin
  if new.status in ('drafting', 'ready') and (tg_op = 'INSERT' or old.status not in ('drafting', 'ready')) then
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
    select count(*) into active_drafts from public.applications
      where user_id = new.user_id and status in ('drafting', 'ready') and id <> new.id;
    if active_drafts >= 5 then
      raise exception 'DRAFT_LIMIT_REACHED: finish or park one of your 5 drafts first.' using errcode = 'check_violation';
    end if;
  end if;

  if new.status = 'ready' and not new.readiness_passed then
    raise exception 'NOT_READY: this application has not passed the readiness check yet.' using errcode = 'check_violation';
  end if;

  if new.status = 'applied' and (tg_op = 'INSERT' or old.status <> 'applied') then
    new.applied_at := coalesce(new.applied_at, (now() at time zone 'utc')::date);
    new.follow_up_at := coalesce(new.follow_up_at, new.applied_at + 14);
    -- Marking a follow-up sent returns the card to Applied without changing the original send.
    if tg_op = 'UPDATE' and old.status = 'follow_up_due' and new.follow_up_sent_at is not null then
      new.counts_toward_100 := old.counts_toward_100;
    else
      if tg_op = 'UPDATE' and new.readiness_passed and new.event_id is not null
        and current_user = 'authenticated' and not public.is_admin() then
        raise exception 'use mark_application_applied for server-managed application gate columns' using errcode = 'insufficient_privilege';
      end if;
      new.counts_toward_100 := new.readiness_passed and new.event_id is not null;
    end if;
  end if;

  if new.outcome is not null and new.outcome_at is null then
    new.outcome_at := (now() at time zone 'utc')::date;
  end if;
  return new;
end $$;

-- Applications already left Ready without a pass. This is a repair, not a member edit, so updated_at stays.
do $$ begin
  if exists (select 1 from public.applications where status = 'ready' and not readiness_passed) then
    alter table public.applications disable trigger applications_touch;
    update public.applications set status = 'drafting' where status = 'ready' and not readiness_passed;
    alter table public.applications enable trigger applications_touch;
  end if;
end $$;

-- C4 (ASTRA-6, ASTRA-17): the only way answers should be written. Each entry merges into the row as it is now, so two
-- tabs editing different fields both keep their work.
--   entry: {key, text, source: 'user' | 'llm' | 'ai_assisted', ai_original?, expected?}
--   expected: the answer the member was looking at. If the stored answer is neither that nor the new text, nothing
--   is saved (ANSWER_CONFLICT).
--   returns {answers, answer_sources, ai_originals, status, changed}; changed is the number of entries written.
create or replace function public.save_application_answers(p_application uuid, p_entries jsonb, p_only_empty boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  app public.applications;
  entry jsonb;
  field text;
  value text;
  origin text;
  present text;
  changes integer := 0;
begin
  if not public.account_is_active() then
    raise exception 'active account required' using errcode = 'insufficient_privilege';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'INVALID_ENTRIES' using errcode = 'invalid_parameter_value';
  end if;
  select * into app from public.applications where id = p_application and user_id = auth.uid() for update;
  if not found then raise exception 'APPLICATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  if exists (select 1 from jsonb_array_elements(p_entries) e where e->>'source' = 'llm')
    and exists (select 1 from public.events where id = app.event_id and ai_policy = 'prohibited') then
    raise exception 'AI_PROHIBITED_BY_ORGANIZER' using errcode = 'check_violation';
  end if;

  for entry in select e from jsonb_array_elements(p_entries) e loop
    field := entry->>'key';
    value := coalesce(entry->>'text', '');
    origin := entry->>'source';
    if coalesce(btrim(field), '') = '' or origin is null or origin not in ('user', 'llm', 'ai_assisted') then
      raise exception 'INVALID_ENTRIES' using errcode = 'invalid_parameter_value';
    end if;
    present := coalesce(app.answers->>field, '');
    continue when coalesce(p_only_empty, false) and btrim(present) <> '';
    if entry ? 'expected' and present <> coalesce(entry->>'expected', '') and present <> value then
      raise exception 'ANSWER_CONFLICT' using errcode = 'check_violation', detail = field;
    end if;
    continue when (app.answers->>field, app.answer_sources->>field) is not distinct from (value, origin)
      and (entry->>'ai_original' is null or app.ai_originals->>field is not distinct from entry->>'ai_original');
    app.answers := app.answers || jsonb_build_object(field, value);
    app.answer_sources := app.answer_sources || jsonb_build_object(field, origin);
    if entry->>'ai_original' is not null then
      app.ai_originals := app.ai_originals || jsonb_build_object(field, entry->>'ai_original');
    end if;
    changes := changes + 1;
  end loop;

  if changes > 0 then
    -- Ready goes back to Drafting in reset_readiness_when_event_changes, and the draft limit is applied in
    -- applications_gates. The stored authorship split is emptied; readers work it out from these columns.
    update public.applications set answers = app.answers, answer_sources = app.answer_sources, ai_originals = app.ai_originals,
      authorship = '{}'::jsonb,
      status = case when status in ('planned', 'researching') then 'drafting'::public.pipeline_status else status end
    where id = app.id returning * into app;
  end if;
  return jsonb_build_object('answers', app.answers, 'answer_sources', app.answer_sources, 'ai_originals', app.ai_originals,
    'status', app.status, 'changed', changes);
end $$;
revoke all on function public.save_application_answers(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_application_answers(uuid, jsonb, boolean) to authenticated;

-- C6 (ASTRA-21): the two reminders the product promises. A row in the log is one reminder sent for one date, so a
-- date the member changes is due again.
create table if not exists public.member_reminder_log (
  kind text not null check (kind in ('reapply', 'script_deadline')),
  subject_id uuid not null,
  due_on date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (kind, subject_id, due_on)
);
create index if not exists member_reminder_log_user_idx on public.member_reminder_log (user_id);
alter table public.member_reminder_log enable row level security;
alter table public.member_reminder_log force row level security;
revoke all on public.member_reminder_log from public, anon, authenticated;
grant all on public.member_reminder_log to service_role;

create or replace function public.reapply_reminders_due() returns table (user_id uuid, application_id uuid, event_name text, reapply_at date)
language sql stable security definer set search_path = public as $$
  select a.user_id, a.id, coalesce(e.name, a.event_name_manual), a.reapply_at
  from public.applications a
  join public.profiles p on p.user_id = a.user_id and p.deadline_reminders
  join public.user_roles ur on ur.user_id = a.user_id and ur.access = 'active'
  left join public.events e on e.id = a.event_id
  where a.reapply_at <= (now() at time zone 'utc')::date and a.status in ('declined', 'reapply')
    and not exists (select 1 from public.member_reminder_log l
      where l.kind = 'reapply' and l.subject_id = a.id and l.due_on = a.reapply_at)
$$;
revoke all on function public.reapply_reminders_due() from public, anon, authenticated;
grant execute on function public.reapply_reminders_due() to service_role;

create or replace function public.script_deadline_reminders_due() returns table (user_id uuid, script_id uuid, talk_title text, deadline date)
language sql stable security definer set search_path = public as $$
  select s.user_id, s.id, t.title, s.organizer_script_deadline
  from public.scripts s
  join public.talks t on t.id = s.talk_id
  join public.profiles p on p.user_id = s.user_id and p.deadline_reminders
  join public.user_roles ur on ur.user_id = s.user_id and ur.access = 'active'
  where (now() at time zone 'utc')::date between s.organizer_script_deadline - 7 and s.organizer_script_deadline
    and not exists (select 1 from public.member_reminder_log l
      where l.kind = 'script_deadline' and l.subject_id = s.id and l.due_on = s.organizer_script_deadline)
$$;
revoke all on function public.script_deadline_reminders_due() from public, anon, authenticated;
grant execute on function public.script_deadline_reminders_due() to service_role;

-- ===================================================================================================
-- S6. Write, amplify, catalogue
-- ===================================================================================================

-- ASTRA-23 (C15): the same rule as lockCheck in the app. A locking criterion that is missing fails, and when one is
-- scored more than once the lowest level counts.
create or replace function public.script_lock_check(p_rubric jsonb, p_override text default null) returns text
language plpgsql immutable as $$
declare v_fail text;
begin
  if p_rubric is null or jsonb_typeof(p_rubric->'scores') is distinct from 'array' or jsonb_array_length(p_rubric->'scores') = 0 then
    return 'SCRIPT_NOT_SCORED';
  end if;
  select string_agg(need.criterion::text, ',' order by need.criterion) into v_fail
  from unnest(array[1, 3, 9, 11]) as need(criterion)
  left join (
    select s->>'criterion' as criterion, min((s->>'level')::numeric) as level from jsonb_array_elements(p_rubric->'scores') s
    where jsonb_typeof(s->'level') = 'number' group by 1
  ) scored on scored.criterion = need.criterion::text
  where coalesce(scored.level, 0) < 3;
  if v_fail is not null and coalesce(char_length(trim(p_override)), 0) < 20 then return 'SCRIPT_NEEDS_WORK:' || v_fail; end if;
  return 'OK';
end $$;

-- Criteria 1 to 11, each scored once, from 1 to 4.
create or replace function public.script_rubric_complete(p_rubric jsonb) returns boolean
language sql immutable as $$
  select case when jsonb_typeof(p_rubric->'scores') is distinct from 'array' then false else (
    select count(*) = 11 and count(distinct s->>'criterion') = 11
      and coalesce(bool_and(s->>'criterion' in ('1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11') and s->>'level' in ('1', '2', '3', '4')
        and jsonb_typeof(s->'criterion') = 'number' and jsonb_typeof(s->'level') = 'number'), false)
    from jsonb_array_elements(p_rubric->'scores') s) end
$$;
revoke all on function public.script_rubric_complete(jsonb) from public, anon;
grant execute on function public.script_rubric_complete(jsonb) to authenticated, service_role;

create or replace function public.save_script_rubric(p_version uuid, p_rubric jsonb, p_slot integer, p_wpm integer, p_requested_at timestamptz) returns text
language plpgsql set search_path = public as $$
begin
  if not public.script_rubric_complete(p_rubric) then return 'invalid_rubric'; end if;
  perform 1 from public.talks t
  join public.scripts s on s.talk_id = t.id join public.script_versions v on v.script_id = s.id
  where v.id = p_version and v.user_id = auth.uid() and s.user_id = auth.uid() and t.user_id = auth.uid()
    and t.slot_minutes = p_slot and coalesce(t.measured_wpm, t.target_wpm) = p_wpm
  for share of t;
  if not found then return 'settings_changed'; end if;
  update public.script_versions set rubric = p_rubric, rubric_slot_minutes = p_slot, rubric_wpm = p_wpm, rubric_requested_at = p_requested_at
  where id = p_version and user_id = auth.uid()
    and (rubric_requested_at is null or rubric_requested_at <= p_requested_at or (rubric_slot_minutes, rubric_wpm) is distinct from (p_slot, p_wpm));
  return case when found then 'saved' else 'superseded' end;
end $$;

-- C16 (ASTRA-24): a new fact-check replaces the old one in one step. A claim that is still there (same words, however
-- spaced or capitalized) keeps its id, status, source and note. A claim that is gone is removed only if the member
-- never reviewed it. Returns the number of claims in the new fact-check.
create or replace function public.replace_factcheck_claims(p_version uuid, p_claims jsonb) returns integer
language plpgsql set search_path = public as $$
declare v public.script_versions; n integer;
begin
  if p_claims is null or jsonb_typeof(p_claims) <> 'array' then raise exception 'INVALID_CLAIMS' using errcode = 'invalid_parameter_value'; end if;
  select * into v from public.script_versions where id = p_version and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;

  with incoming as (
    select distinct on (match) *
    from (
      select lower(btrim(regexp_replace(c->>'text', '\s+', ' ', 'g'))) as match, position, c->>'text' as text, c->>'type' as claim_type,
        c->>'risk' as risk, c->>'note' as note, coalesce((c->>'r5_flag')::boolean, false) as r5_flag,
        coalesce((c->>'overclaim_flag')::boolean, false) as overclaim_flag,
        (select s->>'id' from jsonb_array_elements(case when jsonb_typeof(v.doc->'sections') = 'array' then v.doc->'sections' else '[]' end) s
          where s->>'id' = c->>'section_id' limit 1) as section_id
      from jsonb_array_elements(p_claims) with ordinality as list(c, position)
    ) read where match <> '' order by match, position
  ), stored as (
    -- Earlier runs could leave the same claim twice: the reviewed one, then the oldest, is the one that stays.
    select id, reviewed, match, row_number() over (partition by match order by reviewed desc, created_at, id) as place
    from (
      select id, created_at, lower(btrim(regexp_replace(text, '\s+', ' ', 'g'))) as match,
        not (source_url is null and (status = 'needs_source' or (status = 'firsthand_account' and claim_type is not distinct from 'firsthand'))) as reviewed
      from public.claims where script_version_id = v.id and user_id = v.user_id
    ) read
  ), kept as (
    select s.id, i.* from stored s join incoming i on i.match = s.match where s.place = 1
  ), refreshed as (
    update public.claims c set text = k.text, section_id = k.section_id, claim_type = k.claim_type, risk = k.risk,
      r5_flag = k.r5_flag, overclaim_flag = k.overclaim_flag
    from kept k where c.id = k.id
  ), removed as (
    delete from public.claims c using stored s
    where c.id = s.id and not s.reviewed and not exists (select 1 from kept k where k.id = s.id)
  ), added as (
    insert into public.claims (user_id, script_version_id, section_id, text, claim_type, risk, status, note, r5_flag, overclaim_flag)
    select v.user_id, v.id, i.section_id, i.text, i.claim_type, i.risk,
      case when i.claim_type = 'firsthand' then 'firsthand_account'::public.claim_status else 'needs_source' end, i.note, i.r5_flag, i.overclaim_flag
    from incoming i where not exists (select 1 from kept k where k.match = i.match) order by i.position
  )
  select count(*) into n from incoming;
  return n;
end $$;
revoke all on function public.replace_factcheck_claims(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_factcheck_claims(uuid, jsonb) to authenticated;

-- C17 (ASTRA-35): checklist items have ids, and their wording and their ticks are saved separately.
create or replace function public.launch_plan_with_ids(p_items jsonb) returns jsonb
language sql volatile set search_path = public as $$
  select coalesce(jsonb_agg(case when jsonb_typeof(item) <> 'object' or (nullif(btrim(item->>'id'), '') is not null and place = 1) then item
    else item || jsonb_build_object('id', gen_random_uuid()::text) end order by position), '[]'::jsonb)
  from (select item, position, row_number() over (partition by item->>'id' order by position) as place
    from jsonb_array_elements(p_items) with ordinality as list(item, position)) read
$$;
revoke all on function public.launch_plan_with_ids(jsonb) from public, anon, authenticated, service_role;

do $$ begin
  if exists (select 1 from public.launch_plans, jsonb_array_elements(plan) item where jsonb_typeof(item) = 'object' and nullif(btrim(item->>'id'), '') is null) then
    alter table public.launch_plans disable trigger launch_plans_touch;
    update public.launch_plans set plan = public.launch_plan_with_ids(plan)
    where exists (select 1 from jsonb_array_elements(plan) item where jsonb_typeof(item) = 'object' and nullif(btrim(item->>'id'), '') is null);
    alter table public.launch_plans enable trigger launch_plans_touch;
  end if;
end $$;

create or replace function public.save_launch_plan(p_talk uuid, p_items jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not exists (select 1 from public.talks where id = p_talk and user_id = v_user) then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'BAD_PLAN' using errcode = 'invalid_parameter_value'; end if;
  insert into public.launch_plans (talk_id, user_id, plan) values (p_talk, v_user, public.launch_plan_with_ids(p_items))
  on conflict (talk_id) do update set plan = excluded.plan;
end $$;

create or replace function public.set_launch_item_done(p_talk uuid, p_index integer, p_done boolean) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_plan jsonb; v_done integer; v_was boolean;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select plan into v_plan from public.launch_plans where talk_id = p_talk and user_id = v_user for update;
  if v_plan is null then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if p_index < 0 or p_index >= jsonb_array_length(v_plan) then raise exception 'BAD_INDEX' using errcode = 'invalid_parameter_value'; end if;
  v_was := coalesce((v_plan->p_index->>'done')::boolean, false);
  if v_was is distinct from coalesce(p_done, false) then
    v_plan := jsonb_set(v_plan, array[p_index::text, 'done'], to_jsonb(coalesce(p_done, false)));
    update public.launch_plans set plan = v_plan where talk_id = p_talk and user_id = v_user;
    if p_done then perform public.record_activity(v_user, 'launch_step', p_talk); end if;
  end if;
  select count(*) into v_done from jsonb_array_elements(v_plan) i where (i->>'done')::boolean;
  return v_done;
end $$;

create or replace function public.set_launch_item_done_by_id(p_talk uuid, p_item text, p_done boolean) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_index integer;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  -- Locked first, so the place of the item cannot move between finding it and marking it.
  perform 1 from public.launch_plans where talk_id = p_talk and user_id = v_user for update;
  select position - 1 into v_index from public.launch_plans, jsonb_array_elements(plan) with ordinality as list(item, position)
    where talk_id = p_talk and user_id = v_user and item->>'id' = p_item limit 1;
  if v_index is null then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  return public.set_launch_item_done(p_talk, v_index, p_done);
end $$;
revoke all on function public.set_launch_item_done_by_id(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.set_launch_item_done_by_id(uuid, text, boolean) to authenticated, service_role;

-- p_edits: [{id, text}]. Only the wording changes; anything else in an entry is ignored. Returns how many items matched.
create or replace function public.save_launch_plan_text(p_talk uuid, p_edits jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_plan jsonb; v_matched integer;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if p_edits is null or jsonb_typeof(p_edits) <> 'array' then raise exception 'BAD_PLAN' using errcode = 'invalid_parameter_value'; end if;
  select plan into v_plan from public.launch_plans where talk_id = p_talk and user_id = v_user for update;
  if v_plan is null then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  with edits as (
    select distinct on (e->>'id') e->>'id' as id, e->'text' as text from jsonb_array_elements(p_edits) with ordinality as list(e, position)
    where e->>'id' is not null and jsonb_typeof(e->'text') = 'string' order by e->>'id', position desc
  )
  select coalesce(jsonb_agg(case when edits.id is null then item else jsonb_set(item, '{text}', edits.text) end order by position), '[]'::jsonb),
    count(edits.id) into v_plan, v_matched
  from jsonb_array_elements(v_plan) with ordinality as list(item, position) left join edits on edits.id = item->>'id';
  if v_matched > 0 then update public.launch_plans set plan = v_plan where talk_id = p_talk and user_id = v_user; end if;
  return v_matched;
end $$;
revoke all on function public.save_launch_plan_text(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_launch_plan_text(uuid, jsonb) to authenticated, service_role;

-- C18 (ASTRA-9, ASTRA-26): the published event and its call change together or not at all. 'conflict' (nothing is
-- written) when the event is gone, when the call belongs to another event, or when a call to update is gone.
-- p_event_patch and p_call_patch are keyed by COLUMN name; a key outside the lists below is ignored.
create or replace function public.apply_call_import(p_call_id text, p_event uuid, p_run uuid, p_event_patch jsonb, p_call_patch jsonb, p_insert boolean) returns text
language plpgsql security definer set search_path = public as $$
declare
  ev jsonb := coalesce(nullif(p_event_patch, 'null'::jsonb), '{}'::jsonb);
  ca jsonb := coalesce(nullif(p_call_patch, 'null'::jsonb), '{}'::jsonb);
  e public.events := jsonb_populate_record(null::public.events, ev);
  c public.application_calls := jsonb_populate_record(null::public.application_calls, ca);
  current_call public.application_calls;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform 1 from public.events where id = p_event for update;
  if not found then return 'conflict'; end if;
  select * into current_call from public.application_calls where call_id = p_call_id for update;
  if found and current_call.event_id <> p_event then return 'conflict'; end if;
  if current_call.id is null and not coalesce(p_insert, false) then return 'conflict'; end if;

  if current_call.id is null then
    insert into public.application_calls (call_id, event_id, crawler_run_id, edition_year, call_status, call_opens_on, status_evidence,
      status_source_url, status_seen_at, application_form_url, form_type, deadline, deadline_timezone, deadline_raw, criteria_snippet,
      slot_lengths, video_required, requirements_notes, past_speakers_url, ai_policy, ai_policy_snippet, ai_policy_source_url, confidence, needs_review)
    values (p_call_id, p_event, p_run, c.edition_year, coalesce(c.call_status, 'unknown'), c.call_opens_on, c.status_evidence,
      c.status_source_url, c.status_seen_at, c.application_form_url, c.form_type, c.deadline, c.deadline_timezone, c.deadline_raw, c.criteria_snippet,
      c.slot_lengths, c.video_required, c.requirements_notes, c.past_speakers_url, coalesce(c.ai_policy, 'unknown'), c.ai_policy_snippet,
      c.ai_policy_source_url, c.confidence, coalesce(c.needs_review, false))
    on conflict (call_id) do nothing;
    if not found then return 'conflict'; end if;   -- another import added it a moment ago
  elsif ca <> '{}'::jsonb then
    update public.application_calls k set
      crawler_run_id = coalesce(p_run, k.crawler_run_id),
      edition_year = case when ca ? 'edition_year' then c.edition_year else k.edition_year end,
      call_status = case when ca ? 'call_status' then c.call_status else k.call_status end,
      call_opens_on = case when ca ? 'call_opens_on' then c.call_opens_on else k.call_opens_on end,
      status_evidence = case when ca ? 'status_evidence' then c.status_evidence else k.status_evidence end,
      status_source_url = case when ca ? 'status_source_url' then c.status_source_url else k.status_source_url end,
      status_seen_at = case when ca ? 'status_seen_at' then c.status_seen_at else k.status_seen_at end,
      application_form_url = case when ca ? 'application_form_url' then c.application_form_url else k.application_form_url end,
      form_type = case when ca ? 'form_type' then c.form_type else k.form_type end,
      deadline = case when ca ? 'deadline' then c.deadline else k.deadline end,
      deadline_timezone = case when ca ? 'deadline_timezone' then c.deadline_timezone else k.deadline_timezone end,
      deadline_raw = case when ca ? 'deadline_raw' then c.deadline_raw else k.deadline_raw end,
      criteria_snippet = case when ca ? 'criteria_snippet' then c.criteria_snippet else k.criteria_snippet end,
      slot_lengths = case when ca ? 'slot_lengths' then c.slot_lengths else k.slot_lengths end,
      video_required = case when ca ? 'video_required' then c.video_required else k.video_required end,
      requirements_notes = case when ca ? 'requirements_notes' then c.requirements_notes else k.requirements_notes end,
      past_speakers_url = case when ca ? 'past_speakers_url' then c.past_speakers_url else k.past_speakers_url end,
      ai_policy = case when ca ? 'ai_policy' then c.ai_policy else k.ai_policy end,
      ai_policy_snippet = case when ca ? 'ai_policy_snippet' then c.ai_policy_snippet else k.ai_policy_snippet end,
      ai_policy_source_url = case when ca ? 'ai_policy_source_url' then c.ai_policy_source_url else k.ai_policy_source_url end,
      confidence = case when ca ? 'confidence' then c.confidence else k.confidence end,
      needs_review = case when ca ? 'needs_review' then c.needs_review else k.needs_review end
    where k.id = current_call.id;
  end if;

  if ev <> '{}'::jsonb then
    update public.events t set
      application_status = case when ev ? 'application_status' then e.application_status else t.application_status end,
      application_deadline = case when ev ? 'application_deadline' then e.application_deadline else t.application_deadline end,
      form_url = case when ev ? 'form_url' then e.form_url else t.form_url end,
      pitch_video_required = case when ev ? 'pitch_video_required' then e.pitch_video_required else t.pitch_video_required end,
      talk_length_target = case when ev ? 'talk_length_target' then e.talk_length_target else t.talk_length_target end,
      form_type = case when ev ? 'form_type' then e.form_type else t.form_type end,
      call_opens_on = case when ev ? 'call_opens_on' then e.call_opens_on else t.call_opens_on end,
      status_evidence = case when ev ? 'status_evidence' then e.status_evidence else t.status_evidence end,
      status_source_url = case when ev ? 'status_source_url' then e.status_source_url else t.status_source_url end,
      status_seen_at = case when ev ? 'status_seen_at' then e.status_seen_at else t.status_seen_at end,
      deadline_timezone = case when ev ? 'deadline_timezone' then e.deadline_timezone else t.deadline_timezone end,
      deadline_timezone_status = case when ev ? 'deadline_timezone_status' then e.deadline_timezone_status else t.deadline_timezone_status end,
      deadline_raw = case when ev ? 'deadline_raw' then e.deadline_raw else t.deadline_raw end,
      criteria_snippet = case when ev ? 'criteria_snippet' then e.criteria_snippet else t.criteria_snippet end,
      ai_policy = case when ev ? 'ai_policy' then e.ai_policy else t.ai_policy end,
      ai_policy_snippet = case when ev ? 'ai_policy_snippet' then e.ai_policy_snippet else t.ai_policy_snippet end,
      ai_policy_source_url = case when ev ? 'ai_policy_source_url' then e.ai_policy_source_url else t.ai_policy_source_url end,
      past_speakers_url = case when ev ? 'past_speakers_url' then e.past_speakers_url else t.past_speakers_url end,
      curator_verified = case when ev ? 'curator_verified' then e.curator_verified else t.curator_verified end,
      needs_review = case when ev ? 'needs_review' then e.needs_review else t.needs_review end,
      last_verified_at = case when ev ? 'last_verified_at' then e.last_verified_at else t.last_verified_at end,
      last_seen_at = case when ev ? 'last_seen_at' then e.last_seen_at else t.last_seen_at end
    where t.id = p_event;
  end if;
  return 'ok';
end $$;
revoke all on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) to service_role;

-- ASTRA-25: events imported apart from their organizer get the link back when the event's own website host belongs to
-- exactly one organizer. Hosts that many organizers share prove nothing, so they are left alone.
do $$
declare linked integer;
begin
  with hosts as (
    select o.id, regexp_replace(split_part(split_part(regexp_replace(lower(btrim(o.website_domain)), '^[a-z][a-z0-9+.-]*://', ''), '/', 1), ':', 1), '^www\.', '') as host
    from public.organizers o where nullif(btrim(o.website_domain), '') is not null
  ), owners as (
    select host, (array_agg(id))[1] as organizer_id from hosts where host like '%.%' group by host having count(*) = 1
  ), orphans as (
    select e.id, regexp_replace(split_part(regexp_replace(regexp_replace(lower(btrim(e.organizer_website_url)), '^[a-z][a-z0-9+.-]*://', ''), '[/?#].*$', ''), ':', 1), '^www\.', '') as host
    from public.events e where e.organizer_id is null and nullif(btrim(e.organizer_website_url), '') is not null
  )
  update public.events e set organizer_id = owners.organizer_id
  from orphans join owners using (host)
  where e.id = orphans.id
    and owners.host !~ '(^|\.)(ted|facebook|instagram|linkedin|twitter|x|youtube|linktr|google|eventbrite|medium|notion|wixsite|wordpress|blogspot|weebly|squarespace)\.[a-z.]+$';
  get diagnostics linked = row_count;
  if linked > 0 or not exists (select 1 from public.audit_log where action = 'organizer_links_backfilled') then
    insert into public.audit_log (action, resource_type, details) values ('organizer_links_backfilled', 'event', jsonb_build_object('linked', linked));
  end if;
end $$;
