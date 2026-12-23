-- Audit fixes: access states, server-only gate columns, and talk ownership for child rows.

create or replace function public.has_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and (
    coalesce((select role in ('curator','admin') and access = 'active' from public.user_roles where user_id = p_user), false)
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
where (public.is_curator() or public.caller_is_server()) and not e.expired and (e.event_date is null or e.event_date >= (now() at time zone 'utc')::date - 30)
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

-- The admin form treats an empty end date as open-ended access and Spark as no paid access.
create or replace function public.admin_set_plan(p_user uuid, p_plan public.plan_kind, p_period public.billing_period default null, p_founding boolean default null, p_ends_at timestamptz default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_admin();
  if p_plan in ('founding','regular') and p_period is null then raise exception 'PAID_PLAN_REQUIRES_PERIOD' using errcode = 'check_violation'; end if;
  if p_user = auth.uid() and p_plan <> 'spark' then raise exception 'CANNOT_CHANGE_SELF_PLAN' using errcode = 'check_violation'; end if;
  insert into public.memberships (user_id, plan, billing_period, founding_price, plan_started_at, plan_ends_at)
    values (p_user, p_plan, case when p_plan = 'spark' then null else p_period end, coalesce(p_founding, false), now(), case when p_plan = 'spark' then null else p_ends_at end)
  on conflict (user_id) do update set plan = excluded.plan, billing_period = excluded.billing_period,
    founding_price = coalesce(p_founding, public.memberships.founding_price), plan_started_at = now(), plan_ends_at = excluded.plan_ends_at;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'admin', 'set_plan', 'membership', p_user::text, jsonb_build_object('plan', p_plan, 'period', p_period, 'founding', p_founding, 'ends_at', p_ends_at, 'note', left(coalesce(p_note, ''), 200)));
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
  if new.event_id is not null and (public.is_trial_active(new.user_id) or public.is_spark_free(new.user_id)) then
    perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));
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
create trigger trial_application_event_limit before insert on public.applications for each row execute function public.enforce_trial_event_limit();

-- Any changed application answer invalidates a prior readiness pass, including server-side AI accepts/prefills.
create or replace function public.reset_readiness_when_answers_change() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.answers is distinct from old.answers then
    new.readiness_passed := false;
    new.readiness_checked_at := null;
  end if;
  return new;
end $$;
create trigger reset_readiness_after_answer_change before update of answers on public.applications
for each row execute function public.reset_readiness_when_answers_change();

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

insert into public.feature_flags (key, enabled, note) values ('phase2_amplify', true, 'Server gate for Phase 2 Amplify routes'), ('phase2b', true, 'Server gate for Phase 2B find and write routes') on conflict (key) do nothing;

-- A grace-period founder has no active seat hold, so their return must not consume another seat.
alter table public.founding_seat_reservations add column if not exists seat_held boolean not null default false;
alter table public.founding_seat_reservations add column if not exists seat_counted boolean not null default false;
create or replace function public.founding_seat_paid(p_user uuid, p_session text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.founding_seats%rowtype; held integer; r public.founding_seat_reservations%rowtype;
begin
  select * into r from public.founding_seat_reservations where checkout_session_id=p_session and user_id=p_user for update;
  if not found or not r.seat_held or r.seat_counted then return; end if;
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds where user_id = p_user;
  select count(*)::int into held from public.founding_seat_holds;
  update public.founding_seats set sold = s.sold + 1, taken = least(total, s.sold + 1 + held), updated_at = now() where id = true;
  update public.founding_seat_reservations set seat_counted=true where checkout_session_id=p_session;
end $$;
revoke all on function public.founding_seat_paid(uuid) from public, anon, authenticated;
revoke all on function public.founding_seat_paid(uuid,text) from public, anon, authenticated;
grant execute on function public.founding_seat_paid(uuid,text) to service_role;

create or replace function public.decide_organizer_claim(p_claim uuid, p_actor uuid, p_decision text, p_review_note text)
returns public.organizer_claims language plpgsql security definer set search_path = public as $$
declare c public.organizer_claims; result public.organizer_claims;
begin
  if not public.caller_is_server() then raise exception 'server only' using errcode = 'insufficient_privilege'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'invalid decision' using errcode = 'check_violation'; end if;
  select * into c from public.organizer_claims where id = p_claim for update;
  if not found then raise exception 'CLAIM_NOT_FOUND' using errcode = 'no_data_found'; end if;
  if c.status <> 'pending' then raise exception 'CLAIM_ALREADY_DECIDED' using errcode = 'check_violation'; end if;
  if p_decision = 'approved' and c.event_id is null then raise exception 'CLAIM_EVENT_REQUIRED' using errcode = 'check_violation'; end if;
  if p_decision = 'approved' then
    update public.events set
      application_status = coalesce((c.proposed_updates->>'call_status')::public.call_status, application_status),
      application_deadline = coalesce((c.proposed_updates->>'application_deadline')::date, application_deadline),
      form_url = coalesce(c.proposed_updates->>'application_url', form_url),
      public_contact_email = coalesce(c.proposed_updates->>'public_contact_email', public_contact_email)
    where id = c.event_id;
    if not found then raise exception 'CLAIM_EVENT_NOT_FOUND' using errcode = 'no_data_found'; end if;
  end if;
  update public.organizer_claims set status = p_decision, reviewed_by = p_actor, reviewed_at = now(), review_note = p_review_note
    where id = p_claim returning * into result;
  insert into public.audit_log(actor_id, actor_role, action, resource_type, resource_id, details)
    values (p_actor, case when exists(select 1 from public.user_roles where user_id=p_actor and role='admin') then 'admin'::public.app_role else 'curator'::public.app_role end, 'organizer_claim_'||p_decision, 'organizer_claim', p_claim::text, jsonb_build_object('event_id',c.event_id,'fields',case when p_decision='approved' then (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(c.proposed_updates) k) else '[]'::jsonb end));
  return result;
end $$;
revoke all on function public.decide_organizer_claim(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.decide_organizer_claim(uuid, uuid, text, text) to service_role;

-- Member-owned application and idea writes that touch server-managed gate fields.
create or replace function public.save_application_readiness(p_application uuid, p_readiness jsonb, p_passed boolean, p_checked_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.applications set readiness = p_readiness, readiness_passed = p_passed, readiness_checked_at = p_checked_at where id = p_application;
end $$;
revoke all on function public.save_application_readiness(uuid, jsonb, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.save_application_readiness(uuid, jsonb, boolean, timestamptz) to service_role;

create or replace function public.archive_idea(p_idea uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.account_is_active() then raise exception 'active account required' using errcode = 'insufficient_privilege'; end if;
  update public.ideas set status = 'archived', archived_at = now()
    where id = p_idea and user_id = auth.uid() and status <> 'locked';
  if not found then raise exception 'IDEA_NOT_FOUND_OR_LOCKED' using errcode = 'check_violation'; end if;
end $$;
revoke all on function public.archive_idea(uuid) from public, anon;
grant execute on function public.archive_idea(uuid) to authenticated;

alter table public.stripe_events add column if not exists status text not null default 'done' check (status in ('processing','done'));
alter table public.stripe_events add column if not exists processing_at timestamptz;
alter table public.stripe_events alter column processed_at drop not null;
alter table public.invoices add column if not exists stripe_payment_intent_id text;
create index if not exists invoices_payment_intent_idx on public.invoices(stripe_payment_intent_id) where stripe_payment_intent_id is not null;
create or replace function public.claim_stripe_event(p_id text, p_type text, p_created timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
declare claimed integer;
begin
  insert into public.stripe_events(id,type,created,status,processing_at,processed_at)
  values(p_id,p_type,p_created,'processing',now(),null)
  on conflict(id) do update set type=excluded.type, created=excluded.created, status='processing', processing_at=now(), processed_at=null
    where public.stripe_events.status='processing' and public.stripe_events.processing_at < now() - interval '5 minutes';
  get diagnostics claimed = row_count;
  return claimed > 0;
end $$;
revoke all on function public.claim_stripe_event(text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.claim_stripe_event(text,text,timestamptz) to service_role;

create or replace function public.account_is_active() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select access='active' from public.user_roles where user_id=auth.uid()), false)
$$;
revoke all on function public.account_is_active() from public, anon;
grant execute on function public.account_is_active() to authenticated, service_role;

-- The owner-row policies also apply to direct Supabase data API requests.
drop policy if exists week_commitments_own on public.week_commitments;
drop policy if exists milestones_own_read on public.milestones;
drop policy if exists activity_own_read on public.activity_log;
drop policy if exists calendar_tokens_own on public.calendar_tokens;
do $$ declare t text; begin
  foreach t in array array['profiles','consents','talks','idea_dossiers','ideas','idea_expansions','writing_samples',
    'prior_stages','event_watches','target_list','pitch_packs','pitch_variants','applications','idea_briefs',
    'outlines','outline_versions','scripts','script_versions','claims','beats','beat_progress','timed_runs',
    'runs','rehearsal_plans','live_audience_logs','launch_plans','clip_plans','press_kits','outcomes',
    'event_reports','week_commitments','milestones','activity_log',
    'calendar_tokens','allowances','credits_ledger','llm_calls','subscriptions','invoices','addon_purchases','reviews'] loop
    execute format('drop policy if exists %I on public.%I', t || '_own_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_own_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using ((user_id = auth.uid() and public.account_is_active()) or public.is_admin())', t || '_own_select', t);
    if t = 'profiles' then
      execute format('create policy profiles_own_update on public.profiles for update to authenticated using (user_id = auth.uid() and public.account_is_active()) with check (user_id = auth.uid() and public.account_is_active())');
    end if;
    if t not in ('profiles','allowances','credits_ledger','llm_calls','subscriptions','invoices','addon_purchases','reviews','milestones','activity_log','calendar_tokens') then
      execute format('create policy %I on public.%I for insert to authenticated with check (user_id = auth.uid() and public.account_is_active())', t || '_own_insert', t);
      execute format('create policy %I on public.%I for update to authenticated using (user_id = auth.uid() and public.account_is_active()) with check (user_id = auth.uid() and public.account_is_active())', t || '_own_update', t);
      execute format('create policy %I on public.%I for delete to authenticated using (user_id = auth.uid() and public.account_is_active())', t || '_own_delete', t);
    end if;
  end loop;
end $$;
drop policy if exists reviews_owner_select on public.reviews;
-- Phase 2 owner policies also require active access, including their direct data API paths.
do $$ declare t text; begin
  foreach t in array array['quote_kits','pitch_articles','slides_checklists','story_bank','title_workshops','interview_preps','organizer_research','speaker_one_sheets','stage_ladder_plans','celebration_dismissals'] loop
    execute format('drop policy if exists %I on public.%I', t||'_owner_select', t);
    execute format('drop policy if exists %I on public.%I', t||'_owner_insert', t);
    execute format('drop policy if exists %I on public.%I', t||'_owner_update', t);
    execute format('drop policy if exists %I on public.%I', t||'_owner_delete', t);
    execute format('create policy %I on public.%I for select to authenticated using ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())', t||'_owner_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()))', t||'_owner_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin()) with check ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())', t||'_owner_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())', t||'_owner_delete', t);
  end loop;
end $$;
drop policy if exists talk_stats_owner_insert on public.talk_stats;
drop policy if exists talk_stats_owner_update on public.talk_stats;
drop policy if exists talk_stats_owner_delete on public.talk_stats;
create policy talk_stats_owner_insert on public.talk_stats for insert to authenticated with check (public.account_is_active() and exists(select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));
create policy talk_stats_owner_update on public.talk_stats for update to authenticated using (public.account_is_active() and exists(select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid())) with check (public.account_is_active() and exists(select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));
create policy talk_stats_owner_delete on public.talk_stats for delete to authenticated using (public.account_is_active() and exists(select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));
drop policy if exists talk_stats_owner on public.talk_stats;
create policy talk_stats_owner on public.talk_stats for select to authenticated
  using ((exists(select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()) and public.account_is_active()) or public.is_admin());

-- Keep optional application references owned by the caller after the active-account policy refresh above.
drop policy interview_preps_owner_insert on public.interview_preps;
drop policy interview_preps_owner_update on public.interview_preps;
create policy interview_preps_owner_insert on public.interview_preps for insert to authenticated
  with check (user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid())));
create policy interview_preps_owner_update on public.interview_preps for update to authenticated
  using ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())
  with check ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid()))) or public.is_admin());
drop policy organizer_research_owner_insert on public.organizer_research;
drop policy organizer_research_owner_update on public.organizer_research;
create policy organizer_research_owner_insert on public.organizer_research for insert to authenticated
  with check (user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid())));
create policy organizer_research_owner_update on public.organizer_research for update to authenticated
  using ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())
  with check ((user_id=auth.uid() and public.account_is_active() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid()))) or public.is_admin());
