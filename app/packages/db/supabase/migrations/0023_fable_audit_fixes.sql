-- Audit fixes: access states, server-only gate columns, and talk ownership for child rows.

create or replace function public.has_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and (
    coalesce((select role in ('curator','admin') from public.user_roles where user_id = p_user), false)
    or coalesce((
    select coalesce(ur.access::text, 'active') not in ('paused', 'removed') and (
      (m.plan in ('founding', 'regular') and (m.plan_ends_at is null or m.plan_ends_at > now()) and (m.paused_until is null or m.paused_until < now()))
      or (m.plan = 'spark' and m.trial_ends_at > now())
      or (m.extension_active and (m.extension_until is null or m.extension_until > now()))
    )
    from public.memberships m left join public.user_roles ur on ur.user_id = m.user_id where m.user_id = p_user
    ), false))
$$;

create or replace view public.public_counts as
select (select count(*) from public.events e where e.curator_verified and not e.expired and e.application_status = 'open'
  and (e.application_deadline is null or e.application_deadline >= (now() at time zone 'utc')::date)) as open_calls,
  (select public.founding_seats_remaining()) as founding_seats_remaining;

create or replace view public.verify_queue as
select e.id, e.tedx_event_id, e.name, e.city, e.country_code, e.event_date, e.application_status, e.application_deadline,
       e.curator_verified, e.needs_review, e.confidence, e.last_verified_at,
       coalesce(w.n, 0) + coalesce(t.n, 0) as interest,
       greatest(0, extract(day from now() - coalesce(e.last_verified_at, e.created_at)))::int as stale_days
from public.events e
left join (select event_id, count(*) n from public.event_watches group by event_id) w on w.event_id = e.id
left join (select event_id, count(*) n from public.target_list group by event_id) t on t.event_id = e.id
where public.is_curator() and not e.expired and (e.event_date is null or e.event_date >= (now() at time zone 'utc')::date - 30)
  and (not e.curator_verified or e.needs_review or e.last_verified_at is null or e.last_verified_at < now() - interval '14 days'
       or (e.application_deadline is not null and e.application_deadline between (now() at time zone 'utc')::date and (now() at time zone 'utc')::date + 45));

create or replace function public.expire_events_missing(p_run uuid, p_source uuid, p_present_keys text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then raise exception 'permission denied for expire_events_missing' using errcode = 'insufficient_privilege'; end if;
  with gone as (
    update public.events e set expired = true, expired_at = now(), crawler_run_id = p_run
    where e.source = 'google_sheet' and not e.expired and e.tedx_event_id is not null
      and not (e.tedx_event_id = any(coalesce(p_present_keys, '{}'::text[])))
      and exists (select 1 from public.import_sources s where s.id = p_source and s.kind = 'google_sheet')
    returning e.id)
  select count(*) into n from gone;
  return n;
end $$;

create or replace function public.prevent_member_gate_edits() returns trigger
language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and current_user = 'authenticated' and not public.is_admin() then
    if tg_table_name = 'applications' then
      if (to_jsonb(new)->'readiness_passed') is distinct from (to_jsonb(old)->'readiness_passed')
        or (to_jsonb(new)->'counts_toward_100') is distinct from (to_jsonb(old)->'counts_toward_100')
        or (to_jsonb(new)->'readiness_checked_at') is distinct from (to_jsonb(old)->'readiness_checked_at') then
        raise exception 'server-managed application gate columns' using errcode = 'insufficient_privilege';
      end if;
    elsif tg_table_name = 'ideas' and (to_jsonb(new)->'status') is distinct from (to_jsonb(old)->'status') then
      raise exception 'use lock_idea to change idea status' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger applications_gate_columns before update on public.applications for each row execute function public.prevent_member_gate_edits();
create trigger ideas_gate_columns before update on public.ideas for each row execute function public.prevent_member_gate_edits();

create or replace function public.prevent_member_gate_inserts() returns trigger
language plpgsql set search_path = public as $$
begin
  if auth.uid() is not null and current_user = 'authenticated' and not public.is_admin() then
    if tg_table_name = 'applications' then
      if coalesce((to_jsonb(new)->>'readiness_passed')::boolean, false) or coalesce((to_jsonb(new)->>'counts_toward_100')::boolean, false) or to_jsonb(new)->>'readiness_checked_at' is not null then
        raise exception 'server-managed application gate columns' using errcode = 'insufficient_privilege';
      end if;
    elsif tg_table_name = 'ideas' and coalesce(to_jsonb(new)->>'status', '') <> 'candidate' then
      raise exception 'use lock_idea to change idea status' using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger applications_gate_insert before insert on public.applications for each row execute function public.prevent_member_gate_inserts();
create trigger ideas_gate_insert before insert on public.ideas for each row execute function public.prevent_member_gate_inserts();

drop index if exists public.reviews_purchase_id_unique;
create unique index reviews_purchase_id_unique on public.reviews(purchase_id);

create or replace function public.admin_set_plan(p_user uuid, p_plan public.plan_kind, p_period public.billing_period default null, p_founding boolean default null, p_ends_at timestamptz default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_admin();
  if p_plan in ('founding','regular') and p_period is null then raise exception 'PAID_PLAN_REQUIRES_PERIOD' using errcode = 'check_violation'; end if;
  if p_user = auth.uid() and p_plan <> 'spark' then raise exception 'CANNOT_CHANGE_SELF_PLAN' using errcode = 'check_violation'; end if;
  insert into public.memberships (user_id, plan, billing_period, founding_price, plan_started_at, plan_ends_at)
    values (p_user, p_plan, case when p_plan = 'spark' then null else p_period end, coalesce(p_founding, false), now(), p_ends_at)
  on conflict (user_id) do update set plan = excluded.plan, billing_period = excluded.billing_period,
    founding_price = coalesce(p_founding, public.memberships.founding_price), plan_started_at = now(), plan_ends_at = p_ends_at;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'admin', 'set_plan', 'membership', p_user::text, jsonb_build_object('plan', p_plan, 'period', p_period, 'founding', p_founding, 'ends_at', p_ends_at, 'note', left(coalesce(p_note, ''), 200)));
end $$;

-- Active trials may target at most three distinct events, the same boundary as trial checks.
create or replace function public.enforce_trial_event_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if public.is_spark_free(new.user_id) then
    select count(distinct event_id) into n from (
      select event_id from public.target_list where user_id = new.user_id
      union select event_id from public.applications where user_id = new.user_id and event_id is not null
    ) events;
    if n >= 3 and not exists (select 1 from public.target_list where user_id = new.user_id and event_id = new.event_id)
      and not exists (select 1 from public.applications where user_id = new.user_id and event_id = new.event_id) then
      raise exception 'TRIAL_EVENT_LIMIT' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger trial_event_limit before insert on public.target_list for each row execute function public.enforce_trial_event_limit();

create or replace function public.check_child_talk_owner() returns trigger
language plpgsql security definer set search_path = public as $$
declare owner_id uuid;
begin
  if new.talk_id is null or auth.uid() is null or public.is_admin() or public.caller_is_server() then return new; end if;
  select user_id into owner_id from public.talks where id = new.talk_id;
  if owner_id is distinct from auth.uid() or (to_jsonb(new) ? 'user_id' and (to_jsonb(new)->>'user_id') is distinct from auth.uid()::text) then
    raise exception 'talk does not belong to member' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
do $$ declare t text; begin
  foreach t in array array['applications','celebration_dismissals','clip_plans','idea_briefs','idea_dossiers','ideas','interview_preps','launch_plans','live_audience_logs','organizer_research','outcomes','outlines','pitch_articles','pitch_packs','press_kits','quote_kits','rehearsal_plans','runs','scripts','slides_checklists','speaker_one_sheets','stage_ladder_plans','story_bank','target_list','timed_runs','title_workshops'] loop
    execute format('create trigger %I before insert or update of talk_id on public.%I for each row execute function public.check_child_talk_owner()', t || '_talk_owner', t);
  end loop;
end $$;
