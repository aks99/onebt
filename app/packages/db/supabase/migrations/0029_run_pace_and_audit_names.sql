-- 0029: (1) timed runs too short to measure give no pace; (2) names for the ids in the admin audit log.
--
-- (1) A timed run that is too short to be a real read-through no longer produces a pace.
--
-- Before: a run stopped after 3 seconds against a 129-word script showed "2580 wpm" in the run list, and it was
-- averaged into talks.measured_wpm. Three such runs pushed the average outside the 60..260 check on that column,
-- so the update inside the insert trigger failed and the run itself could not be saved.
--
-- Now: a run counts toward the pace only when it lasted at least 30 seconds and its own pace is between 60 and
-- 260 words a minute (the same range the column allows). Other runs are still saved and listed, without a pace.
-- The web app applies the same rule (lib/deliver/rules.ts runPace), so the screen is right before and after this runs.

create or replace function public.run_pace_wpm(p_word_count integer, p_duration_s integer) returns integer
language sql immutable set search_path = public as $$
  select case
    when p_word_count is null or p_word_count <= 0 or p_duration_s is null or p_duration_s < 30 then null
    when round(p_word_count::numeric / p_duration_s * 60) between 60 and 260 then round(p_word_count::numeric / p_duration_s * 60)::int
  end
$$;

create or replace function public.update_measured_wpm() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer; wpm numeric;
begin
  select count(*), sum(word_count)::numeric / nullif(sum(duration_s), 0) * 60
    into n, wpm
  from public.timed_runs
  where talk_id = new.talk_id and mode = 'timer' and public.run_pace_wpm(word_count, duration_s) is not null;
  if n >= 3 and wpm is not null then
    update public.talks set measured_wpm = least(260, greatest(60, round(wpm)::int)) where id = new.talk_id;
  end if;
  return new;
end $$;

create or replace function public.recent_runs(p_talk uuid, p_limit integer default 10)
returns table (id uuid, started_at timestamptz, duration_s integer, beat_reached integer, word_count integer, wpm integer, under_slot boolean)
language sql stable security definer set search_path = public as $$
  select r.id, r.started_at, r.duration_s, r.beat_reached, r.word_count,
         public.run_pace_wpm(r.word_count, r.duration_s),
         r.duration_s <= t.slot_minutes * 60
  from public.timed_runs r join public.talks t on t.id = r.talk_id
  where r.talk_id = p_talk and r.user_id = auth.uid() and r.mode = 'timer'
  order by r.started_at desc limit p_limit
$$;

revoke all on function public.run_pace_wpm(integer, integer) from public;
grant execute on function public.run_pace_wpm(integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Admin audit log: names for the ids it shows. The log stores ids (a member, an event, an idea, a script,
-- a review, an organizer claim); the Audit screen now prints the member's email or the event's name instead.
-- Admins only, read only. For an idea, a script or a review it returns the owner's email, never the content.
create or replace function public.admin_audit_names(p_users uuid[] default '{}', p_events uuid[] default '{}', p_ideas uuid[] default '{}',
  p_scripts uuid[] default '{}', p_script_versions uuid[] default '{}', p_reviews uuid[] default '{}', p_claims uuid[] default '{}')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_users jsonb; v_events jsonb; v_owners jsonb;
begin
  perform public.assert_admin();
  select coalesce(jsonb_object_agg(u.id::text, u.email::text), '{}'::jsonb) into v_users
    from auth.users u where u.id = any(coalesce(p_users, '{}')) and u.email is not null;
  select coalesce(jsonb_object_agg(e.id::text, e.name), '{}'::jsonb) into v_events
    from (select ev.id, ev.name from public.events ev where ev.id = any(coalesce(p_events, '{}'))
          union
          select c.id, ev.name from public.organizer_claims c join public.events ev on ev.id = c.event_id where c.id = any(coalesce(p_claims, '{}'))) e
    where e.name is not null;
  select coalesce(jsonb_object_agg(o.id::text, u.email::text), '{}'::jsonb) into v_owners
    from (select i.id, i.user_id from public.ideas i where i.id = any(coalesce(p_ideas, '{}'))
          union select s.id, s.user_id from public.scripts s where s.id = any(coalesce(p_scripts, '{}'))
          union select sv.id, sv.user_id from public.script_versions sv where sv.id = any(coalesce(p_script_versions, '{}'))
          union select r.id, r.user_id from public.reviews r where r.id = any(coalesce(p_reviews, '{}'))) o
    join auth.users u on u.id = o.user_id where u.email is not null;
  return jsonb_build_object('users', v_users, 'events', v_events, 'owners', v_owners);
end $$;

revoke all on function public.admin_audit_names(uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[]) from public;
grant execute on function public.admin_audit_names(uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[]) to authenticated, service_role;
