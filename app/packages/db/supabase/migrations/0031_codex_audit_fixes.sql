-- BUG-1: Run the existing send trigger under the owner after checking the member and the
-- status they confirmed. Direct writes to readiness and the qualifying-send flag stay gated.
create or replace function public.mark_application_applied(
  p_application uuid, p_expected_status public.pipeline_status, p_applied_at date default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare result public.applications;
begin
  if not public.account_is_active() then
    raise exception 'active account required' using errcode = 'insufficient_privilege';
  end if;

  update public.applications
  set status = 'applied', applied_at = coalesce(p_applied_at, (now() at time zone 'utc')::date)
  where id = p_application and user_id = auth.uid() and status = p_expected_status and status <> 'applied'
  returning * into result;
  if not found then raise exception 'APPLICATION_NOT_FOUND_OR_MOVED' using errcode = 'no_data_found'; end if;
  return jsonb_build_object('id', result.id, 'counts_toward_100', result.counts_toward_100);
end $$;
revoke all on function public.mark_application_applied(uuid, public.pipeline_status, date) from public, anon, authenticated;
grant execute on function public.mark_application_applied(uuid, public.pipeline_status, date) to authenticated;

create or replace function public.applications_gates() returns trigger
language plpgsql as $$
declare
  active_drafts integer;
begin
  if new.status in ('drafting', 'ready') and (tg_op = 'INSERT' or old.status not in ('drafting', 'ready')) then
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

-- BUG-2: Full tables are available to entitled active accounts for verified records.
-- Existing curator policies provide staff access to unpublished records.
create or replace function public.has_full_catalogue_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and public.has_member_access(p_user)
    and exists (select 1 from public.user_roles where user_id = p_user and access = 'active')
$$;
revoke all on function public.has_full_catalogue_access(uuid) from public, anon, authenticated;
grant execute on function public.has_full_catalogue_access(uuid) to authenticated, service_role;

drop policy if exists events_member_read on public.events;
create policy events_member_read on public.events for select to authenticated
  using (curator_verified and (select public.has_full_catalogue_access(auth.uid())));

drop policy if exists application_calls_member_read on public.application_calls;
create policy application_calls_member_read on public.application_calls for select to authenticated
  using (not needs_review and (select public.has_full_catalogue_access(auth.uid()))
    and exists (select 1 from public.events e where e.id = application_calls.event_id and e.curator_verified));

drop policy if exists organizers_member_read on public.organizers;
create policy organizers_member_read on public.organizers for select to authenticated
  using (not needs_review and (select public.has_full_catalogue_access(auth.uid()))
    and exists (select 1 from public.events e where e.organizer_id = organizers.id and e.curator_verified));

drop policy if exists known_talk_titles_member_read on public.known_talk_titles;
create policy known_talk_titles_member_read on public.known_talk_titles for select to authenticated
  using ((select public.has_full_catalogue_access(auth.uid())));

-- The view owns the table read and explicitly checks the caller. The barrier keeps caller
-- predicates outside its visibility check. Its event ID also supports PostgREST FK embedding.
create or replace view public.catalogue_events with (security_barrier = true) as
select e.id, e.name, e.city, e.region, e.country_code, e.venue, e.lat, e.lng,
  e.event_type, e.event_date, e.end_date, e.theme, e.theme_history, e.application_status,
  e.status_label, e.last_verified_at, e.curator_verified, e.expired, e.source, e.attendee_tier,
  case when access.full_access then e.application_deadline end as application_deadline,
  case when access.full_access then e.deadline_time end as deadline_time,
  case when access.full_access then e.deadline_timezone end as deadline_timezone,
  case when access.full_access then e.deadline_timezone_status end as deadline_timezone_status,
  case when access.full_access then e.call_opens_on end as call_opens_on,
  case when access.full_access then e.status_evidence end as status_evidence,
  case when access.full_access then e.status_source_url end as status_source_url,
  case when access.full_access then e.form_url end as form_url,
  case when access.full_access then e.form_type end as form_type,
  case when access.full_access then e.form_fields end as form_fields,
  e.pitch_video_required, e.local_connection_required, e.talk_length_target,
  case when access.full_access then e.criteria_snippet end as criteria_snippet,
  case when access.full_access then e.ai_policy end as ai_policy,
  case when access.full_access then e.ai_policy_snippet end as ai_policy_snippet,
  case when access.full_access then e.ai_policy_source_url end as ai_policy_source_url,
  case when access.full_access then e.past_speakers_url end as past_speakers_url,
  case when access.full_access then e.event_url end as event_url,
  case when access.full_access then e.organizer_website_url end as organizer_website_url,
  case when access.full_access then e.confidence end as confidence
from public.events e
cross join (select current_user = 'service_role' or (select public.has_full_catalogue_access(auth.uid())) as full_access) access
where ((select public.account_is_active()) and e.curator_verified
       and (access.full_access or (select public.is_spark_free(auth.uid()))))
   or (select public.is_curator()) or current_user = 'service_role';
revoke all on public.catalogue_events from public, anon, authenticated;
grant select on public.catalogue_events to authenticated, service_role;

drop policy if exists event_topics_member_read on public.event_topics;
create policy event_topics_member_read on public.event_topics for select to authenticated
  using (accepted and exists (select 1 from public.catalogue_events e where e.id = event_topics.event_id and e.curator_verified));

create or replace function public.deadline_reminders_due(p_today date default (now() at time zone 'utc')::date)
returns table (user_id uuid, event_id uuid, event_name text, deadline date, days_before integer)
language sql stable security definer set search_path = public as $$
  with interested as (
    select t.user_id, t.event_id from public.target_list t
    union select a.user_id, a.event_id from public.applications a where a.event_id is not null and a.status in ('planned', 'researching', 'drafting', 'ready')
  )
  select i.user_id, e.id, e.name, e.application_deadline, d.days
  from interested i
  join public.events e on e.id = i.event_id and e.curator_verified and not e.expired and e.application_deadline is not null
  join public.profiles p on p.user_id = i.user_id and p.deadline_reminders
  join lateral (values (14), (7), (3), (1)) d(days) on e.application_deadline - p_today = d.days
  where public.has_full_catalogue_access(i.user_id)
    and not exists (select 1 from public.reminder_log r where r.user_id = i.user_id and r.event_id = e.id and r.days_before = d.days and r.deadline = e.application_deadline)
$$;

-- Calendar feed by token: the member's tracked deadlines (F1.2.4, S3.5 Add to calendar).
create or replace function public.calendar_feed(p_token text)
returns table (event_id uuid, event_name text, deadline date, city text, country_code char(2), event_url text)
language sql stable security definer set search_path = public as $$
  select e.id, e.name, e.application_deadline, e.city, e.country_code, e.event_url
  from public.calendar_tokens ct
  join (select t.user_id, t.event_id from public.target_list t
        union select a.user_id, a.event_id from public.applications a where a.event_id is not null and a.status in ('planned', 'researching', 'drafting', 'ready', 'applied')) i on i.user_id = ct.user_id
  join public.events e on e.id = i.event_id and e.curator_verified and not e.expired and e.application_deadline is not null
  where ct.token = p_token and public.has_full_catalogue_access(ct.user_id)
$$;

-- BUG-8: Keep source ownership independent of the last crawler run. Some older expiry runs
-- overwrote crawler_run_id, so only backfill ownership where the row has reliable provenance.
alter type public.record_source add value if not exists 'csv_upload';
alter table public.events add column if not exists import_source_id uuid references public.import_sources(id) on delete set null;
create index if not exists events_import_source_idx on public.events(import_source_id) where import_source_id is not null;

update public.events e set import_source_id = r.source_id
from public.crawler_runs r join public.import_sources s on s.id = r.source_id and s.kind = 'google_sheet'
where e.crawler_run_id = r.id and e.source = 'google_sheet' and r.kind = 'google_sheet'
  and not e.expired and e.expired_at is null and e.import_source_id is null;

-- Serialize ownership changes with the event row. A CSV is an independent source,
-- and reading a row from another sheet does not transfer an existing sheet's ownership.
create or replace function public.set_event_import_source() returns trigger
language plpgsql set search_path = public as $$
declare run public.crawler_runs%rowtype;
begin
  if new.crawler_run_id is null then return new; end if;
  select * into run from public.crawler_runs where id = new.crawler_run_id;
  if run.kind = 'csv_upload' then
    new.source := 'csv_upload';
    new.import_source_id := null;
  elsif run.kind = 'google_sheet' and run.source_id is not null then
    if tg_op = 'UPDATE' then
      if old.source = 'csv_upload' or exists (
        select 1 from public.crawler_runs where id = old.crawler_run_id and kind = 'csv_upload'
      ) then
        new.source := 'csv_upload';
        new.import_source_id := null;
        return new;
      end if;
      new.import_source_id := coalesce(old.import_source_id, run.source_id);
    else
      new.import_source_id := run.source_id;
    end if;
    new.source := 'google_sheet';
  end if;
  return new;
end $$;
drop trigger if exists events_import_source on public.events;
create trigger events_import_source before insert or update of crawler_run_id on public.events
for each row execute function public.set_event_import_source();

create or replace function public.expire_events_missing(p_run uuid, p_source uuid, p_present_keys text[]) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then
    raise exception 'permission denied for expire_events_missing' using errcode = 'insufficient_privilege';
  end if;
  if not exists (
    select 1 from public.crawler_runs r join public.import_sources s on s.id = r.source_id
    where r.id = p_run and r.kind = 'google_sheet' and s.id = p_source and s.kind = 'google_sheet'
  ) then
    raise exception 'INVALID_SHEET_RUN' using errcode = 'check_violation';
  end if;

  update public.events e set expired = true, expired_at = now()
  where e.import_source_id = p_source and e.source = 'google_sheet' and not e.expired
    and e.tedx_event_id is not null
    and not exists (select 1 from unnest(p_present_keys) as present(key) where present.key = e.tedx_event_id);
  get diagnostics n = row_count;
  return n;
end $$;

-- BUG-14: Check the shared UTC-month budget while serializing reservations for this member.
-- Reserved and settled rows both consume the budget of the month in which they were reserved.
create or replace function public.reserve_credits(p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid default null)
returns public.credits_ledger language plpgsql security definer set search_path = public as $$
declare
  entry public.credits_ledger%rowtype;
  used bigint;
  reserved_at timestamptz;
  month_start timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));

  select * into entry from public.credits_ledger
  where user_id = p_user and idempotency_key = p_idempotency_key for update;
  if found and entry.status <> 'released' then return entry; end if;

  reserved_at := clock_timestamp();
  month_start := date_trunc('month', reserved_at, 'UTC');
  select coalesce(sum(credits), 0) into used from public.credits_ledger
  where user_id = p_user and status in ('reserved', 'settled') and created_at >= month_start;
  if used + p_credits > 1200 then
    raise exception 'COST_CAP_REACHED' using errcode = 'check_violation';
  end if;

  if entry.id is not null then
    update public.credits_ledger set status = 'reserved', credits = p_credits, created_at = reserved_at,
      settled_at = null, note = null, talk_id = p_talk, action_key = p_action
    where id = entry.id returning * into entry;
  else
    insert into public.credits_ledger (user_id, talk_id, action_key, credits, status, idempotency_key, created_at)
    values (p_user, p_talk, p_action, p_credits, 'reserved', p_idempotency_key, reserved_at) returning * into entry;
  end if;
  return entry;
end $$;

-- BUG-15: Replace an expired entry at the exact cutoff used by ai_result_get, while retaining fresh results.
create or replace function public.ai_result_put(p_user uuid, p_key text, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ai_results (user_id, idempotency_key, result) values (p_user, left(p_key, 200), p_result)
  on conflict (user_id, idempotency_key) do update set result = excluded.result, created_at = excluded.created_at
    where ai_results.created_at <= excluded.created_at - interval '2 days';
  if random() < 0.05 then delete from public.ai_results where created_at < now() - interval '2 days'; end if;
end $$;

-- BUG-18: Share the restraint rules between the member action and the daily promotion.
create or replace function public.application_follow_up_verdict(a public.applications) returns text
language plpgsql stable security invoker set search_path = public as $$
declare today date := (now() at time zone 'utc')::date;
begin
  if a.status not in ('applied', 'follow_up_due') then return 'NOT_APPLIED'; end if;
  if a.follow_up_sent_at is not null then return 'ALREADY_SENT'; end if;
  if a.no_enquiries then return 'ORGANIZER_SAYS_NO'; end if;
  if a.decision_date >= today then return 'BEFORE_DECISION_DATE'; end if;
  if not public.has_full_catalogue_access(a.user_id) or not exists (
    select 1 from public.events e where e.id = a.event_id and e.curator_verified and nullif(btrim(e.form_url), '') is not null
  ) then return 'NO_PUBLIC_FORM'; end if;
  if a.applied_at > today - 14 then return 'TOO_EARLY'; end if;
  return 'OK';
end $$;
revoke all on function public.application_follow_up_verdict(public.applications) from public, anon, authenticated;

create or replace function public.follow_up_allowed(p_app uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare a public.applications;
begin
  select * into a from public.applications where id = p_app and user_id = auth.uid();
  if not found then return 'NOT_FOUND'; end if;
  return public.application_follow_up_verdict(a);
end $$;

create or replace function public.mark_follow_ups_due() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update public.applications a set status = 'follow_up_due'
  where a.status = 'applied' and a.follow_up_at <= (now() at time zone 'utc')::date
    and public.application_follow_up_verdict(a) = 'OK';
  get diagnostics n = row_count;
  return n;
end $$;

-- BUG-25: The server checks the deployed file before making this call. Recheck the actor
-- and the recorded evaluation here before changing the active version.
drop policy if exists prompt_versions_admin_write on public.prompt_versions;
revoke insert, update, delete, truncate on public.prompt_versions from public, anon, authenticated;
drop function if exists public.admin_activate_prompt(text, text);
create or replace function public.admin_activate_prompt(p_action text, p_version text, p_actor uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pass_rate numeric;
begin
  if not public.caller_is_server() or not exists (
    select 1 from public.user_roles where user_id = p_actor and role = 'admin' and access = 'active'
  ) then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;

  perform pg_advisory_xact_lock(hashtextextended('prompt-activation:' || p_action, 0));
  select eval_pass_rate into pass_rate from public.prompt_versions
  where action_key = p_action and version = p_version for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if pass_rate is distinct from 100 then raise exception 'PROMPT_EVAL_REQUIRED' using errcode = 'check_violation'; end if;

  update public.prompt_versions set active = false where action_key = p_action and active and version <> p_version;
  update public.prompt_versions set active = true, activated_at = now(), activated_by = p_actor
    where action_key = p_action and version = p_version;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (p_actor, 'admin', 'activate_prompt', 'prompt_version', p_action || '.' || p_version, '{}');
end $$;
revoke all on function public.admin_activate_prompt(text, text, uuid) from public, anon, authenticated;
grant execute on function public.admin_activate_prompt(text, text, uuid) to service_role;

-- BUG-26: Keep the accepted event on the Talk Record, including manually entered names.
create or replace function public.applications_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'applied' and (tg_op = 'INSERT' or old.status is distinct from 'applied') then
    perform public.award_milestone(new.user_id, new.talk_id, 'first_application_sent', jsonb_build_object('application_id', new.id));
    perform public.record_activity(new.user_id, 'application_sent', new.talk_id);
  end if;
  if new.status = 'accepted' and (tg_op = 'INSERT' or old.status is distinct from 'accepted') then
    perform public.award_milestone(new.user_id, new.talk_id, 'acceptance_logged', jsonb_build_object('application_id', new.id));
    update public.talks set
      event_id = case when new.event_id is null and nullif(btrim(new.event_name_manual), '') is null then event_id else new.event_id end,
      event_name_manual = case when new.event_id is not null then null
        else coalesce(nullif(btrim(new.event_name_manual), ''), event_name_manual) end,
      event_date = coalesce(new.event_date, event_date),
      stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
      where id = new.talk_id and user_id = new.user_id;
  end if;
  return new;
end $$;

-- Recover previously logged invited names when the Talk Record still has no event name.
update public.talks t set event_name_manual = (
  select btrim(a.event_name_manual) from public.applications a
  where a.talk_id = t.id and a.user_id = t.user_id and a.status = 'accepted' and a.event_id is null
    and nullif(btrim(a.event_name_manual), '') is not null
  order by a.updated_at desc, a.id limit 1
)
where t.path = 'invited' and t.event_id is null and nullif(btrim(t.event_name_manual), '') is null
  and exists (select 1 from public.applications a
    where a.talk_id = t.id and a.user_id = t.user_id and a.status = 'accepted' and a.event_id is null
      and nullif(btrim(a.event_name_manual), '') is not null);

-- BUG-28: Only the rate-limited API may insert new captures. NOT VALID preserves legacy
-- rows while enforcing format and consent on every new write.
drop policy if exists email_captures_insert on public.email_captures;
revoke insert on public.email_captures from public, anon, authenticated;
revoke usage, select on sequence public.email_captures_id_seq from public, anon, authenticated;
grant insert on public.email_captures to service_role;
grant usage, select on sequence public.email_captures_id_seq to service_role;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.email_captures'::regclass and conname = 'email_captures_valid_input') then
    alter table public.email_captures add constraint email_captures_valid_input check (
      char_length(email::text) <= 254 and email::text ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      and char_length(consent_text) <= 500 and consent_text ~ '[^[:space:]]'
    ) not valid;
  end if;
end $$;

-- BUG-3: keep the reservation and its Founding hold through Stripe's actual checkout expiry.
-- Older sessions and pending claims keep their existing 45-minute cleanup window.
alter table public.founding_seat_reservations add column if not exists expires_at timestamptz;

create or replace function public.record_plan_checkout(
  p_user uuid, p_token text, p_session text, p_tier public.plan_kind, p_seat_held boolean, p_expires_at timestamptz
) returns boolean language plpgsql security definer set search_path = public as $$
begin
  if p_expires_at is null or p_expires_at <= now() then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if p_seat_held then
    perform 1 from public.founding_seats where id = true for update;
    if not exists (select 1 from public.founding_seat_holds where user_id = p_user) then return false; end if;
  end if;
  if not public.record_plan_checkout(p_user, p_token, p_session, p_tier, p_seat_held) then return false; end if;
  update public.founding_seat_reservations set expires_at = p_expires_at where checkout_session_id = p_session;
  return true;
end $$;
revoke all on function public.record_plan_checkout(uuid, text, text, public.plan_kind, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.record_plan_checkout(uuid, text, text, public.plan_kind, boolean, timestamptz) to service_role;

create or replace function public.claim_founding_seat(p_user uuid)
returns public.plan_kind language plpgsql security definer set search_path = public as $$
declare
  s public.founding_seats%rowtype;
  held integer;
begin
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds h where held_at < now() - interval '45 minutes'
    and not exists (
      select 1 from public.founding_seat_reservations r where r.checkout_session_id = h.checkout_session_id
        and r.user_id = h.user_id and r.resolution is null and r.expires_at >= now()
    );
  update public.founding_seat_reservations set resolution = 'expired', resolved_at = now()
    where resolution is null and created_at < now() - interval '45 minutes'
      and (expires_at is null or expires_at < now());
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

-- BUG-4 and BUG-6: use the ordered subscription mirror when projecting membership. Checkout
-- can supply Stripe's subscription directly while the mirror is still missing or incomplete.
create or replace function public.has_paid_plan(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and exists (
    select 1 from public.memberships m where m.user_id = p_user and m.plan in ('founding', 'regular')
      and (m.plan_ends_at is null or m.plan_ends_at > now() or exists (
        select 1 from public.subscriptions s where s.user_id = m.user_id and s.status = 'past_due'
        and not exists (
          select 1 from public.founding_seat_reservations r where r.subscription_id = s.id and r.resolution = 'duplicate'
        )
      ))
  )
$$;
revoke all on function public.has_paid_plan(uuid) from public, anon, authenticated;
grant execute on function public.has_paid_plan(uuid) to authenticated, service_role;

create or replace function public.has_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and (
    coalesce((select role in ('curator','admin') and access = 'active' from public.user_roles where user_id = p_user), false)
    or coalesce((
    select coalesce(ur.access::text, 'active') not in ('paused', 'removed') and (
      (public.has_paid_plan(p_user) and (m.paused_until is null or m.paused_until < now()))
      or (m.plan = 'spark' and m.trial_ends_at > now())
      or (m.extension_active and (m.extension_until is null or m.extension_until > now()))
    )
    from public.memberships m left join public.user_roles ur on ur.user_id = m.user_id where m.user_id = p_user
    ), false))
$$;

create or replace function public.upsert_subscription_event(p_subscription jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; n integer;
begin
  s := jsonb_populate_record(null::public.subscriptions, p_subscription);
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || s.user_id::text, 0));
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, founding_price,
      price_id, amount_cents, current_period_end, cancel_at, canceled_at, last_event_created)
    values (s.id, s.user_id, s.stripe_customer_id, s.status, s.plan, s.billing_period, coalesce(s.founding_price, false),
      s.price_id, s.amount_cents, s.current_period_end, s.cancel_at, s.canceled_at, s.last_event_created)
  on conflict (id) do update set
    user_id = excluded.user_id, stripe_customer_id = excluded.stripe_customer_id, status = excluded.status,
    plan = excluded.plan, billing_period = excluded.billing_period, founding_price = excluded.founding_price,
    price_id = excluded.price_id, amount_cents = excluded.amount_cents,
    current_period_end = excluded.current_period_end, cancel_at = excluded.cancel_at, canceled_at = excluded.canceled_at,
    last_event_created = excluded.last_event_created,
    plan_lapsed_at = case when excluded.status in ('active', 'trialing', 'past_due') then null else public.subscriptions.plan_lapsed_at end
  where (public.subscriptions.last_event_created is null or excluded.last_event_created is null
      or excluded.last_event_created >= public.subscriptions.last_event_created)
    and not (excluded.status in ('incomplete', 'incomplete_expired')
      and public.subscriptions.status in ('active', 'trialing', 'past_due')
      and public.subscriptions.last_event_created is not null and excluded.last_event_created is not null
      and excluded.last_event_created <= public.subscriptions.last_event_created);
  get diagnostics n = row_count;
  return n > 0;
end $$;

create or replace function public.apply_checkout_plan(
  p_user uuid, p_session text, p_subscription text, p_status text,
  p_period public.billing_period, p_period_end timestamptz
) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  reservation public.founding_seat_reservations%rowtype;
  sub public.subscriptions%rowtype;
  period_end timestamptz := p_period_end;
  tier public.plan_kind;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into reservation from public.founding_seat_reservations
  where checkout_session_id = p_session and user_id = p_user and subscription_id = p_subscription and resolution = 'paid';
  if not found or p_status not in ('active', 'trialing', 'past_due') then return null; end if;

  if exists (
    select 1 from public.founding_seat_reservations r
    where r.user_id = p_user and r.resolution = 'paid' and r.created_at > reservation.created_at
  ) then return null; end if;
  tier := reservation.claimed_tier;

  select * into sub from public.subscriptions where id = p_subscription and user_id = p_user for update;
  if found then
    if sub.status in ('unpaid', 'canceled', 'incomplete_expired', 'paused') then return null; end if;
    if sub.status in ('active', 'trialing', 'past_due') then
      period_end := coalesce(sub.current_period_end, period_end);
      p_period := sub.billing_period;
      tier := sub.plan;
    end if;
  end if;
  if period_end is null then raise exception 'MISSING_STRIPE_PERIOD_END'; end if;
  -- A delayed purchase completion during dunning preserves the last paid-through date.
  if sub.status = 'past_due' or p_status = 'past_due' then
    select coalesce(m.plan_ends_at, period_end) into period_end
    from public.memberships m where m.user_id = p_user;
  end if;
  perform public.apply_paid_plan(p_user, tier, p_period, tier = 'founding', period_end);
  return period_end;
end $$;

create or replace function public.apply_subscription_plan(p_user uuid, p_subscription text, p_event_created timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare sub public.subscriptions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into sub from public.subscriptions where id = p_subscription and user_id = p_user for update;
  if not found or sub.last_event_created is distinct from p_event_created
    or sub.status not in ('active', 'trialing')
    or exists (select 1 from public.founding_seat_reservations where subscription_id = sub.id and resolution = 'duplicate')
  then return; end if;
  if sub.current_period_end is null then raise exception 'MISSING_STRIPE_PERIOD_END'; end if;
  perform public.apply_paid_plan(p_user, sub.plan, sub.billing_period, sub.founding_price, sub.current_period_end);
end $$;

create or replace function public.lapse_plan_once(p_subscription text, p_user uuid, p_keep_founding boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare sub public.subscriptions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into sub from public.subscriptions where id = p_subscription and user_id = p_user for update;
  if not found or sub.plan_lapsed_at is not null or sub.status not in ('canceled', 'unpaid', 'incomplete_expired')
    or exists (
      select 1 from public.subscriptions s where s.user_id = p_user and s.id <> p_subscription
        and s.status in ('active', 'trialing', 'past_due')
        and not exists (select 1 from public.founding_seat_reservations r where r.subscription_id = s.id and r.resolution = 'duplicate')
    )
  then return false; end if;
  if (select plan from public.memberships where user_id = p_user for update) = 'spark' then return false; end if;
  update public.subscriptions set plan_lapsed_at = now() where id = p_subscription;
  perform public.lapse_plan(p_user, p_keep_founding);
  return true;
end $$;

revoke all on function public.apply_checkout_plan(uuid, text, text, text, public.billing_period, timestamptz),
  public.apply_subscription_plan(uuid, text, timestamptz), public.lapse_plan_once(text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.apply_checkout_plan(uuid, text, text, text, public.billing_period, timestamptz),
  public.apply_subscription_plan(uuid, text, timestamptz), public.lapse_plan_once(text, uuid, boolean) to service_role;

-- BUG-5 and BUG-7: keep refunds durable before either purchase projection exists.
-- The invoice and payment intent keys let each webhook reconcile against either Stripe identifier.
alter table public.invoices add column if not exists last_event_created timestamptz;
create table if not exists public.stripe_payment_refunds (
  object_id text primary key,
  amount_cents integer not null check (amount_cents > 0),
  refunded_at timestamptz not null
);
alter table public.stripe_payment_refunds enable row level security;
revoke all on public.stripe_payment_refunds from public, anon, authenticated;
grant select on public.stripe_payment_refunds to service_role;

create or replace function public.record_invoice_event(p_invoice jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  incoming public.invoices%rowtype := jsonb_populate_record(null::public.invoices, p_invoice);
  previous public.invoices%rowtype;
  refunded integer;
  incoming_paid boolean := incoming.paid_at is not null;
begin
  -- Refunds take these locks in the same order. A refund that finds no row still commits its ledger entry.
  perform pg_advisory_xact_lock(hashtextextended('stripe_refund:' || incoming.id, 0));
  if incoming.stripe_payment_intent_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('stripe_refund:' || incoming.stripe_payment_intent_id, 0));
  end if;
  select * into previous from public.invoices where id = incoming.id for update;
  if not incoming_paid and (previous.paid_at is not null or previous.status in ('paid', 'refunded')) then return false; end if;
  if previous.last_event_created > incoming.last_event_created
     and (not incoming_paid or previous.paid_at is not null) then return false; end if;

  incoming.stripe_payment_intent_id := coalesce(incoming.stripe_payment_intent_id, previous.stripe_payment_intent_id);
  select greatest(previous.refunded_cents, coalesce(max(amount_cents), 0)) into refunded
  from public.stripe_payment_refunds where object_id in (incoming.id, incoming.stripe_payment_intent_id);

  insert into public.invoices (id, user_id, subscription_id, stripe_payment_intent_id, amount_paid_cents, tax_cents,
    status, hosted_invoice_url, paid_at, refunded_cents, last_event_created)
  values (incoming.id, incoming.user_id, coalesce(incoming.subscription_id, previous.subscription_id),
    incoming.stripe_payment_intent_id, incoming.amount_paid_cents, incoming.tax_cents,
    case when previous.status = 'refunded'
      or (incoming_paid and refunded > 0 and refunded >= incoming.amount_paid_cents) then 'refunded'
      when incoming_paid then 'paid' else incoming.status end,
    coalesce(incoming.hosted_invoice_url, previous.hosted_invoice_url), coalesce(previous.paid_at, incoming.paid_at),
    refunded, greatest(incoming.last_event_created, previous.last_event_created))
  on conflict (id) do update set
    subscription_id = excluded.subscription_id, stripe_payment_intent_id = excluded.stripe_payment_intent_id,
    amount_paid_cents = excluded.amount_paid_cents, tax_cents = excluded.tax_cents, status = excluded.status,
    hosted_invoice_url = excluded.hosted_invoice_url, paid_at = excluded.paid_at, refunded_cents = excluded.refunded_cents,
    last_event_created = excluded.last_event_created;

  -- This projection uses open for a failed invoice. Email only the first transition into that state.
  return not incoming_paid and incoming.status = 'open' and previous.status is distinct from 'open' and refunded = 0;
end $$;

create or replace function public.record_payment_refund(p_invoice text, p_payment_intent text, p_amount integer, p_refunded_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_amount <= 0 then return; end if;
  if p_invoice is not null then
    perform pg_advisory_xact_lock(hashtextextended('stripe_refund:' || p_invoice, 0));
    insert into public.stripe_payment_refunds values (p_invoice, p_amount, p_refunded_at)
    on conflict (object_id) do update set amount_cents = greatest(stripe_payment_refunds.amount_cents, excluded.amount_cents),
      refunded_at = least(stripe_payment_refunds.refunded_at, excluded.refunded_at);
  end if;
  if p_payment_intent is not null then
    perform pg_advisory_xact_lock(hashtextextended('stripe_refund:' || p_payment_intent, 0));
    insert into public.stripe_payment_refunds values (p_payment_intent, p_amount, p_refunded_at)
    on conflict (object_id) do update set amount_cents = greatest(stripe_payment_refunds.amount_cents, excluded.amount_cents),
      refunded_at = least(stripe_payment_refunds.refunded_at, excluded.refunded_at);
  end if;

  update public.invoices set refunded_cents = greatest(refunded_cents, p_amount),
    status = case when paid_at is not null and greatest(refunded_cents, p_amount) >= amount_paid_cents then 'refunded' else status end
  where id = p_invoice or stripe_payment_intent_id = p_payment_intent;

  with purchase as (
    update public.addon_purchases set refunded_at = least(refunded_at, p_refunded_at)
    where stripe_payment_intent_id = p_payment_intent returning id, amount_cents
  )
  update public.reviews r set status = 'refunded' from purchase p
  where r.purchase_id = p.id and p_amount >= p.amount_cents and r.status not in ('returned', 'refunded');
end $$;

create or replace function public.record_review_purchase(p_user uuid, p_kind public.review_kind, p_payment_intent text, p_amount integer, p_due date)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  purchase uuid;
  refund public.stripe_payment_refunds%rowtype;
  fully_refunded boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_refund:' || p_payment_intent, 0));
  select * into refund from public.stripe_payment_refunds where object_id = p_payment_intent;
  fully_refunded := coalesce(refund.amount_cents >= p_amount, false);
  insert into public.addon_purchases (user_id, kind, amount_cents, stripe_payment_intent_id, refunded_at)
  values (p_user, p_kind, p_amount, p_payment_intent, refund.refunded_at)
  on conflict (stripe_payment_intent_id) do nothing returning id into purchase;
  if not found then
    -- Also repair a purchase stranded by the previous two-write implementation.
    select id into purchase from public.addon_purchases
    where stripe_payment_intent_id = p_payment_intent and user_id = p_user and kind = p_kind;
    if not found then return false; end if;
  end if;

  insert into public.reviews (user_id, purchase_id, kind, due_at, status)
  values (p_user, purchase, p_kind, p_due, case when fully_refunded then 'refunded'::public.review_status else 'purchased' end)
  on conflict (purchase_id) do nothing;
  return found and not fully_refunded;
end $$;

revoke all on function public.record_invoice_event(jsonb), public.record_payment_refund(text, text, integer, timestamptz),
  public.record_review_purchase(uuid, public.review_kind, text, integer, date) from public, anon, authenticated;
grant execute on function public.record_invoice_event(jsonb), public.record_payment_refund(text, text, integer, timestamptz),
  public.record_review_purchase(uuid, public.review_kind, text, integer, date) to service_role;

-- BUG-10: removal and intake serialize on the organizer row. An active removal suppresses
-- contact writes, including an import that began before the curator requested removal.
create or replace function public.set_organizer_removal(p_organizer uuid, p_requested boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.organizers set removal_requested_at = case when p_requested then coalesce(removal_requested_at, now()) end
  where id = p_organizer;
  if not found then return false; end if;
  if p_requested then
    delete from public.organizer_contacts where organizer_id = p_organizer;
  end if;
  return true;
end $$;
revoke all on function public.set_organizer_removal(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_organizer_removal(uuid, boolean) to service_role;

create or replace function public.suppress_removed_organizer_contact() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select removal_requested_at from public.organizers where id = new.organizer_id for update) is not null then
    return null;
  end if;
  return new;
end $$;
revoke all on function public.suppress_removed_organizer_contact() from public, anon, authenticated;
drop trigger if exists suppress_removed_organizer_contact on public.organizer_contacts;
create trigger suppress_removed_organizer_contact before insert or update on public.organizer_contacts
for each row execute function public.suppress_removed_organizer_contact();
delete from public.organizer_contacts c using public.organizers o
where c.organizer_id = o.id and o.removal_requested_at is not null;

-- BUG-11: the answer comparison and readiness write happen in the same row update.
drop function if exists public.save_application_readiness(uuid, jsonb, boolean, timestamptz);
create or replace function public.save_application_readiness(
  p_application uuid, p_user uuid, p_answers jsonb, p_readiness jsonb, p_passed boolean, p_checked_at timestamptz
) returns boolean language plpgsql security definer set search_path = public as $$
begin
  update public.applications set readiness = p_readiness, readiness_passed = p_passed, readiness_checked_at = p_checked_at
  where id = p_application and user_id = p_user and answers = p_answers;
  return found;
end $$;
revoke all on function public.save_application_readiness(uuid, uuid, jsonb, jsonb, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.save_application_readiness(uuid, uuid, jsonb, jsonb, boolean, timestamptz) to service_role;

-- BUG-21: freeze the reference content in the same write that starts the review.
-- Existing reviews can only be backfilled from draft content still available at migration time.
alter table public.reviews
  add column if not exists submission_reference_text text,
  add column if not exists submission_reference_ids jsonb;

create or replace function public.review_reference_text(p_user uuid, p_application uuid, p_script uuid, p_strict boolean)
returns text language plpgsql stable set search_path = public as $$
declare
  answers jsonb;
  script jsonb;
  application_text text;
  script_text text;
begin
  if p_application is not null then
    select a.answers into answers from public.applications a where a.id = p_application and a.user_id = p_user;
    if not found and p_strict then raise foreign_key_violation using message = 'INVALID_REFERENCE'; end if;
    if jsonb_typeof(answers) = 'object' then
      select string_agg(key || ': ' || coalesce(value, ''), E'\n\n' order by key)
      into application_text from jsonb_each_text(answers);
    end if;
  end if;
  if p_script is not null then
    select v.doc into script from public.script_versions v where v.id = p_script and v.user_id = p_user;
    if not found and p_strict then raise foreign_key_violation using message = 'INVALID_REFERENCE'; end if;
    if jsonb_typeof(script->'sections') = 'array' then
      select string_agg(coalesce(part->>'title', '') || E'\n' || coalesce(part->>'text', ''), E'\n\n' order by position)
      into script_text from jsonb_array_elements(script->'sections') with ordinality as parts(part, position);
    end if;
  end if;
  return concat_ws(E'\n\n', application_text, script_text);
end $$;

drop trigger if exists freeze_review_submission on public.reviews;
update public.reviews r set
  submission_reference_text = coalesce(r.submission_reference_text, public.review_reference_text(r.user_id, r.application_id, r.script_version_id, false)),
  submission_reference_ids = coalesce(r.submission_reference_ids, jsonb_strip_nulls(jsonb_build_object(
    'application_id', r.application_id, 'script_version_id', r.script_version_id
  )))
where (r.status in ('in_progress', 'returned') or r.submitted_at is not null)
  and (r.submission_reference_text is null or r.submission_reference_ids is null);

create or replace function public.freeze_review_submission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'purchased' and new.status = 'in_progress' then
    new.submission_reference_text := public.review_reference_text(new.user_id, new.application_id, new.script_version_id, true);
    new.submission_reference_ids := jsonb_strip_nulls(jsonb_build_object(
      'application_id', new.application_id, 'script_version_id', new.script_version_id
    ));
  else
    new.submission_reference_text := old.submission_reference_text;
    new.submission_reference_ids := old.submission_reference_ids;
  end if;
  return new;
end $$;
revoke all on function public.review_reference_text(uuid, uuid, uuid, boolean), public.freeze_review_submission() from public, anon, authenticated;
create trigger freeze_review_submission before update on public.reviews
for each row execute function public.freeze_review_submission();

-- BUG-13: keep the current script settings in step with the talk. Historical version estimates stay intact.
create or replace function public.script_budget_from_talk() returns trigger
language plpgsql set search_path = public as $$
begin
  select slot_minutes, target_wpm into new.slot_minutes, new.target_wpm
  from public.talks where id = new.talk_id and user_id = new.user_id for share;
  return new;
end $$;

drop trigger if exists scripts_budget_from_talk on public.scripts;
create trigger scripts_budget_from_talk before insert or update of talk_id, user_id on public.scripts
for each row execute function public.script_budget_from_talk();

create or replace function public.sync_talk_script_budget() returns trigger
language plpgsql set search_path = public as $$
begin
  update public.scripts set slot_minutes = new.slot_minutes, target_wpm = new.target_wpm
  where talk_id = new.id and user_id = new.user_id;
  return new;
end $$;

drop trigger if exists talks_sync_script_budget on public.talks;
create trigger talks_sync_script_budget after update of slot_minutes, target_wpm on public.talks
for each row when (old.slot_minutes is distinct from new.slot_minutes or old.target_wpm is distinct from new.target_wpm)
execute function public.sync_talk_script_budget();

update public.scripts s set slot_minutes = t.slot_minutes, target_wpm = t.target_wpm
from public.talks t where s.talk_id = t.id and s.user_id = t.user_id
  and (s.slot_minutes, s.target_wpm) is distinct from (t.slot_minutes, t.target_wpm);

-- BUG-23: a reading can record its own source without writing the official publication URL.
alter table public.talk_stats add column if not exists source_url text;

-- BUG-24: use the same qualifying-send predicate as ready_applications_sent.
create or replace function public.admin_reports() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb; v_month date := date_trunc('month', now() at time zone 'utc')::date;
begin
  perform public.assert_admin();
  select jsonb_build_object(
    'outcomes', (select jsonb_build_object('applied', count(*) filter (where applied_at is not null), 'interview', count(*) filter (where status = 'interview' or outcome in ('accepted', 'declined')),
        'accepted', count(*) filter (where outcome = 'accepted'), 'declined', count(*) filter (where outcome = 'declined'), 'withdrawn', count(*) filter (where outcome = 'withdrawn'),
        'ready_sent', count(*) filter (where counts_toward_100 and status in ('applied', 'follow_up_due', 'interview', 'accepted', 'declined', 'reapply'))) from public.applications),
    'churn', (select coalesce(jsonb_agg(jsonb_build_object('plan', plan, 'period', billing_period, 'total', total, 'canceled', canceled, 'churn_pct', case when total > 0 then round(canceled * 100.0 / total, 1) else 0 end)), '[]')
      from (select plan, billing_period, count(*) total, count(*) filter (where status in ('canceled', 'expired')) canceled from public.subscriptions group by plan, billing_period) c),
    'allowance_burn', (select jsonb_build_object('members_with_usage', count(*),
        'idea_batches_pct', round(100.0 * coalesce(sum(idea_batches_used), 0) / nullif(sum(idea_batches_allowed), 0), 1),
        'outlines_pct', round(100.0 * coalesce(sum(outlines_used), 0) / nullif(sum(outlines_allowed), 0), 1),
        'script_drafts_pct', round(100.0 * coalesce(sum(script_drafts_used), 0) / nullif(sum(script_drafts_allowed), 0), 1),
        'editing_passes_pct', round(100.0 * coalesce(sum(editing_passes_used), 0) / nullif(sum(editing_passes_allowed), 0), 1),
        'tailored_applications_pct', round(100.0 * coalesce(sum(tailored_applications_used), 0) / nullif(sum(tailored_applications_allowed), 0), 1))
      from public.allowances where period_start = v_month),
    'event_coverage', (select jsonb_build_object('total', count(*), 'verified', count(*) filter (where last_verified_at is not null),
        'with_deadline', count(*) filter (where application_deadline is not null), 'open_calls', count(*) filter (where application_status = 'open'),
        'stale_60d', count(*) filter (where last_verified_at < now() - interval '60 days'),
        'deadline_coverage_pct', round(100.0 * count(*) filter (where application_deadline is not null) / nullif(count(*), 0), 1)) from public.events),
    'practice_this_week', (select jsonb_build_object('members_with_runs', count(distinct user_id), 'runs', count(*)) from public.timed_runs where started_at >= public.week_start_of()),
    'discovered_in_app_pct', (select round(100.0 * count(*) filter (where event_id is not null) / nullif(count(*) filter (where applied_at is not null), 0), 1) from public.applications where applied_at is not null)
  ) into v;
  return v;
end $$;

-- BUG-12: commit the completed version and clear its draft together. A superseded draft cannot publish a version.
create or replace function public.finish_script_draft(p_script uuid, p_draft uuid, p_doc jsonb, p_metrics jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  s public.scripts;
  v public.script_versions;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid() for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft then
    raise exception 'SCRIPT_DRAFT_CHANGED';
  end if;
  perform 1 from public.outline_versions where id = s.outline_version_id and status = 'final' for share;
  if not found then raise exception 'OUTLINE_NOT_FINAL'; end if;

  insert into public.script_versions
    (user_id, script_id, version, doc, source, word_count, est_seconds, coverage, readability, quirks, post_lock, created_by)
  values (s.user_id, s.id, public.next_script_version(s.id), p_doc, 'llm',
    (p_metrics->>'word_count')::integer, (p_metrics->>'est_seconds')::integer,
    p_metrics->'coverage', p_metrics->'readability', p_metrics->'quirks', s.locked_version_id is not null, s.user_id)
  returning * into v;
  update public.scripts set draft_doc = null, draft_id = null, draft_started_at = null where id = s.id;
  perform public.log_activity(p_kind => 'script_section', p_talk => s.talk_id);
  return jsonb_build_object('id', v.id, 'version', v.version);
end $$;
revoke all on function public.finish_script_draft(uuid, uuid, jsonb, jsonb) from public, anon;
grant execute on function public.finish_script_draft(uuid, uuid, jsonb, jsonb) to authenticated;
