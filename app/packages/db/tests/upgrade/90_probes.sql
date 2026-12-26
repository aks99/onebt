-- The upgraded records used through the code of the final migration. Each probe runs in a sub-transaction that is rolled
-- back (the RAISE at its end), so probes cannot disturb each other. Its answer is written down after the rollback.
-- Run by scripts/upgrade-test.sh once, after all migrations have been applied twice.
\set ON_ERROR_STOP on

-- A member's session reads the id helpers of the seed.
grant usage on schema upg to authenticated;
grant execute on all functions in schema upg to authenticated;

-- A member's session, as Supabase makes it.
create or replace function upg.as_member(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
end $$;
create or replace function upg.as_server() returns void language plpgsql as $$
begin
  reset role;
  perform set_config('request.jwt.claims', '', true);
end $$;

-- An acceptance made before 0038 has no saved state. Correcting it must still work and take the milestone back.
do $probe$
declare ok boolean; detail text;
begin
  begin
    update public.applications set status = 'declined', outcome = 'declined' where id = upg.id(4, 1);
    ok := not exists (select 1 from public.milestones where talk_id = upg.t(1) and key = 'acceptance_logged');
    detail := 'event kept on the talk: ' || coalesce((select event_id::text from public.talks where id = upg.t(1)), 'none');
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: an acceptance made before 0038 can be corrected', ok, detail);
end $probe$;

-- The account that sat at 100 applications can add more.
do $probe$
declare ok boolean; detail text;
begin
  begin
    insert into public.applications (user_id, talk_id, event_name_manual, status, applied_at) values (upg.u(7), upg.t(4), 'TEDxFull 101', 'applied', current_date);
    insert into public.applications (user_id, talk_id, event_name_manual, status, applied_at) select upg.u(7), upg.t(4), 'TEDxMore ' || n, 'applied', current_date from generate_series(1, 20) n;
    ok := (select count(*) = 121 from public.applications where user_id = upg.u(7));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: the account at its old limit of 100 applications can add more', ok, detail);
end $probe$;

-- The pause that was already running: a renewal that arrives during it (voided by Stripe) does not make the year free.
do $probe$
declare ok boolean; detail text; ends timestamptz; paused timestamptz;
begin
  begin
    select plan_ends_at, paused_until into ends, paused from public.memberships where user_id = upg.u(2);
    perform upg.inv('in_upg_pause_void', upg.u(2), 'sub_upg_pause', 'void', 0, null);
    perform public.project_subscription_snapshot(upg.sub('sub_upg_pause', upg.u(2), 'twelve_month', ends + interval '1 year', paused));
    ok := (select plan_ends_at = ends from public.memberships where user_id = upg.u(2));
    detail := 'plan ends ' || (select plan_ends_at::text from public.memberships where user_id = upg.u(2)) || ', was ' || ends;
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: a renewal voided by the pause that was already running gives nothing', ok, detail);
end $probe$;

-- The subscription that had already advanced: its next paid month moves the plan on, and nothing is held back.
do $probe$
declare ok boolean; detail text; ends timestamptz;
begin
  begin
    select current_period_end into ends from public.subscriptions where id = 'sub_upg_adv';
    perform public.project_subscription_snapshot(upg.sub('sub_upg_adv', upg.u(4), 'monthly', ends + interval '30 days'));
    perform upg.inv('in_upg_adv_4', upg.u(4), 'sub_upg_adv', 'paid', 1700, now());
    ok := (select plan_ends_at = ends + interval '30 days' from public.memberships where user_id = upg.u(4))
      and (select unpaid_period_end is null from public.subscriptions where id = 'sub_upg_adv');
    detail := 'plan ends ' || (select plan_ends_at::text from public.memberships where user_id = upg.u(4)) || ', expected ' || (ends + interval '30 days');
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: the next paid month of an advanced subscription moves the plan on', ok, detail);
end $probe$;

-- Reviewed claims come along to a new version of the script with the same words, with their notes.
do $probe$
declare ok boolean; detail text;
begin
  begin
    insert into public.script_versions (id, user_id, script_id, version, doc, source, word_count)
    select upg.id(8, 83), user_id, script_id, 3, doc, 'user', word_count from public.script_versions where id = upg.id(8, 81);
    ok := (select count(*) = 3 from public.claims where script_version_id = upg.id(8, 83) and reviewed_at is not null)
      and (select note = 'Changed to "many of us"' and status = 'narrowed' from public.claims where script_version_id = upg.id(8, 83) and text like 'Nine in ten%')
      and (select count(*) = 3 from public.claims where script_version_id = upg.id(8, 81));
    detail := 'claims on the new version: ' || (select count(*) from public.claims where script_version_id = upg.id(8, 83));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: reviewed fact-check claims follow the words into a new script version', ok, detail);
end $probe$;

-- The draft in progress can be continued by its writer.
do $probe$
declare ok boolean; detail text; r jsonb;
begin
  begin
    perform upg.as_member(upg.u(9));
    r := public.save_script_section(upg.id(7, 9), upg.id(10, 9), 's1', '{"text": "A first line, written after the upgrade."}');
    ok := r->'doc'->'sections'->0->>'text' = 'A first line, written after the upgrade.';
    detail := r::text;
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: a script draft in progress before the upgrade can be continued', ok, detail);
end $probe$;

-- The brief that is a real brief: saved from its screen, and an old tab is told what is stored.
do $probe$
declare ok boolean; detail text; a jsonb; b jsonb;
begin
  begin
    perform upg.as_member(upg.u(11));
    a := public.save_idea_brief(upg.t(11), upg.id(11, 11), 1, jsonb_build_object('idea', repeat('wordy', 130) || ' and more'), true);
    b := public.save_idea_brief(upg.t(11), null, null, jsonb_build_object('idea', 'from an old tab'), false);
    ok := a->>'status' = 'saved' and b->>'status' = 'conflict';
    detail := a::text || ' / ' || (b - 'answers')::text;
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: an idea brief saved before the upgrade can be saved again, and an old tab is told', ok, detail);
end $probe$;

-- The merged event stays retired, and the waiting request is applied to the event that was kept.
do $probe$
declare ok boolean; detail text; c public.organizer_claims;
begin
  begin
    update public.events set expired = false, application_status = 'open' where id = upg.e(3);
    ok := (select expired from public.events where id = upg.e(3));
    c := public.decide_organizer_claim(upg.id(13, 1), upg.u(12), 'approved', null);
    ok := ok and c.event_id = upg.e(2) and (select application_deadline = date '2027-02-01' from public.events where id = upg.e(2));
    detail := 'request now on ' || c.event_id;
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: a merged event stays retired and its waiting request reaches the event that was kept', ok, detail);
end $probe$;

-- A curator can still verify the seeded events.
do $probe$
declare ok boolean; detail text;
begin
  begin
    perform upg.as_member(upg.u(12));
    perform public.verify_event(upg.e(1), 'open', current_date + 50, 'checked after the upgrade');
    ok := (select application_deadline = current_date + 50 and curator_verified from public.events where id = upg.e(1));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: a curator can verify a seeded event', ok, detail);
end $probe$;

-- Existing users exercise the new functions and delete trigger after upgrade.
do $probe$
declare ok boolean; detail text;
begin
  begin
    perform upg.as_member(upg.u(10));
    delete from public.prior_stages where id = upg.id(15, 1);
    ok := (select count(*) = 2 and bool_and(stale) from public.pitch_packs where user_id = upg.u(10));
    perform public.unlock_idea(upg.t(13), 'Try the first angle again');
    ok := ok and (select idea_id is null and title is null from public.talks where id = upg.t(13));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: removing a pre-upgrade stage invalidates its packs and unlocking clears the repaired title', ok, detail);
end $probe$;

do $probe$
declare ok boolean; detail text;
begin
  begin
    update public.user_roles set role = 'admin' where user_id = upg.u(12);
    perform upg.as_member(upg.u(12));
    ok := (select not extension_active from public.admin_members('upg-8@test.local'))
      and (select extension_active from public.admin_members('upg-9@test.local'));
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then ok := false; detail := 'raised: ' || sqlerrm; end if;
  end;
  perform upg.check('probe: the member listing distinguishes expired and open-ended extension grants from before the upgrade', ok, detail);
end $probe$;

-- The probes left nothing behind.
select upg.check('probe: nothing a probe did was kept', not exists (select 1 from upg.drift()), (select string_agg(tbl || ' ' || key || ' ' || what, '; ') from upg.drift()));
