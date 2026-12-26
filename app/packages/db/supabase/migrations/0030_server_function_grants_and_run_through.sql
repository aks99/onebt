-- 0030: (1) the server role can call every server-side function; (2) a timed run of a few seconds is not a run-through.
--
-- (1) Server-side (service_role) execute on the functions in public.
--
-- 0008 and later migrations revoke execute from public, anon and authenticated on the functions that move
-- allowances, credits and plans (consume_allowance, consume_fair_use, settle_credits, release_credits,
-- apply_paid_plan, lapse_plan, deadline_reminders_due and others) and never grant it to service_role. The
-- server only reaches them where the platform's default privileges happen to add that grant. Where they do
-- not (a plain Postgres, or migrations applied by another role) every AI action stops with "permission denied
-- for function consume_allowance" before the model is called, and the member sees "That didn't work" on every
-- generate button; the Stripe webhook cannot apply a paid plan either. This is the function-side twin of 0028,
-- which made the same grant explicit for tables.
--
-- service_role is used only by the server. Nothing changes for anon or authenticated: their grants, every
-- revoke above, and every in-function check (assert_admin, auth.uid() ownership) stay exactly as they were.
grant execute on all functions in schema public to service_role;

-- ---------------------------------------------------------------------------------------------------
-- (2) A timed run of a few seconds is not "a run under the slot".
--
-- Before: any run shorter than the slot earned the first_run_under_time milestone once a script was locked, so
-- opening the timer and pressing Finish after 3 seconds put "First run under time" on the Journey. 0029 already
-- keeps such runs out of the measured pace; this applies the same 30-second floor to the milestone. The run is
-- still saved and listed. The web app uses the same floor for the readiness line on Today (lib/deliver/rules.ts
-- isRunThrough), so the screen is right before and after this runs.
create or replace function public.save_timed_run(p_talk uuid, p_duration_s integer, p_beat_reached integer default null, p_mode text default 'timer')
returns public.timed_runs language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_talk public.talks%rowtype; v_version uuid; v_words integer; r public.timed_runs%rowtype;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select * into v_talk from public.talks where id = p_talk and user_id = v_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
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

-- Milestones already earned by a run under 30 seconds: take them back, then give the milestone to any talk whose
-- real runs earn it (a run of 30 seconds or more, inside the slot, against a locked script).
delete from public.milestones where key = 'first_run_under_time' and coalesce((meta->>'duration_s')::int, 0) < 30;
insert into public.milestones (user_id, talk_id, key, earned_at, meta)
select distinct on (r.user_id, r.talk_id) r.user_id, r.talk_id, 'first_run_under_time', r.started_at,
       jsonb_build_object('duration_s', r.duration_s, 'slot_minutes', t.slot_minutes)
from public.timed_runs r join public.talks t on t.id = r.talk_id
where r.duration_s >= 30 and r.duration_s <= t.slot_minutes * 60 and r.script_version_id is not null
order by r.user_id, r.talk_id, r.started_at
on conflict (user_id, talk_id, key) do nothing;
