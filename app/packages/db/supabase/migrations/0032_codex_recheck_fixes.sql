-- BUG-2 / BUG-20: Spark browsing is available only through its ranked preview.
create or replace view public.catalogue_events with (security_barrier = true) as
select e.id, e.name, e.city, e.region, e.country_code, e.venue, e.lat, e.lng,
  e.event_type, e.event_date, e.end_date, e.theme, e.theme_history, e.application_status,
  case when access.full_access then e.status_label end as status_label, e.last_verified_at, e.curator_verified, e.expired, e.source, e.attendee_tier,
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
       and access.full_access)
   or (select public.is_curator()) or current_user = 'service_role';
create or replace view public.tracked_catalogue_events with (security_barrier = true) as
select e.id, e.name, e.city, e.region, e.country_code, e.venue, e.lat, e.lng,
  e.event_type, e.event_date, e.end_date, e.theme, e.theme_history, e.application_status,
  case when access.full_access then e.status_label end as status_label, e.last_verified_at, e.curator_verified, e.expired, e.source, e.attendee_tier,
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
where (select public.account_is_active()) and e.curator_verified and (
  exists (select 1 from public.applications a where a.user_id = auth.uid() and a.event_id = e.id)
  or exists (select 1 from public.target_list t where t.user_id = auth.uid() and t.event_id = e.id)
  or exists (select 1 from public.event_watches w where w.user_id = auth.uid() and w.event_id = e.id)
  or exists (select 1 from public.talks t where t.user_id = auth.uid() and t.event_id = e.id)
);
revoke all on public.tracked_catalogue_events from public, anon, authenticated;
grant select on public.tracked_catalogue_events to authenticated, service_role;

create or replace function public.spark_event_preview()
returns setof public.catalogue_events
language sql stable security definer set search_path = public as $$
  with member as (
    select p.city, p.region, p.country_code,
      public.content_words(concat_ws(' ', i.title_working, i.throughline, i.belief_challenged)) as words
    from public.profiles p
    left join lateral (
      select t.id from public.talks t where t.user_id = p.user_id and t.archived_at is null
      order by t.created_at desc, t.id limit 1
    ) talk on true
    left join lateral (
      select title_working, throughline, belief_challenged from public.ideas
      where talk_id = talk.id and user_id = p.user_id and status = 'locked'
      order by created_at desc, id limit 1
    ) i on true
    where p.user_id = auth.uid() and public.account_is_active()
      and public.is_spark_free(auth.uid()) and not public.has_full_catalogue_access(auth.uid())
  ), ranked as (
    select e.*, (
      coalesce((select least(4, 4.0 * count(*) filter (where word = any(member.words))
        / nullif(least(4, count(*)), 0))
        from (
          select unnest(public.content_words(concat_ws(' ', e.theme,
            (select string_agg(h->>'theme', ' ') from jsonb_array_elements(e.theme_history) h)))) as word
          union select lower(tag) from public.event_topics where event_id = e.id and accepted
        ) words having count(*) > 0), 0)
      + case when lower(e.city) = lower(member.city) then 3
          when lower(e.region) = lower(member.region) then 2 when e.country_code = member.country_code then 1 else 0 end
      + case when e.application_status = 'open' and e.application_deadline >= (now() at time zone 'utc')::date + 14 then 2
          when e.application_status in ('open', 'announced') then 1 when e.application_status = 'rolling' then 1.5 else 0 end
      + (e.event_type in ('standard', 'university'))::int + (e.application_status in ('open', 'rolling'))::int
    ) as score
    from public.events e cross join member
    where e.curator_verified and not e.expired
      and coalesce(e.event_date, (now() at time zone 'utc')::date) >= (now() at time zone 'utc')::date
      and coalesce(e.application_deadline, (now() at time zone 'utc')::date) >= (now() at time zone 'utc')::date
      and e.application_status not in ('closed', 'invitation_only', 'nomination', 'stale')
      and (e.local_connection_required is not true
        or coalesce(lower(e.city) = lower(member.city) or lower(e.region) = lower(member.region), false))
    order by score desc, e.application_deadline nulls last, e.id
    limit 3
  )
  select (row(id, name, city, region, country_code, venue, lat, lng,
    event_type, event_date, end_date, theme, theme_history, application_status,
    null, last_verified_at, curator_verified, expired, source, attendee_tier,
    null, null, null, null, null, null, null, null, null, null,
    pitch_video_required, local_connection_required, talk_length_target,
    null, null, null, null, null, null, null, null)::public.catalogue_events).*
  -- Qualified on purpose: the bare name would sort by the redacted output column.
  from ranked order by ranked.score desc, ranked.application_deadline nulls last, ranked.id
$$;
revoke all on function public.spark_event_preview() from public, anon, authenticated;
grant execute on function public.spark_event_preview() to authenticated;

-- Existing records remain readable after a downgrade. New member-owned links must point to
-- a visible event, so inserting a record cannot broaden the tracked projection.
create or replace function public.check_event_link_access() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user <> 'authenticated' or new.event_id is null or public.has_full_catalogue_access(auth.uid())
    or (tg_op = 'UPDATE' and new.event_id is not distinct from old.event_id) then return new; end if;
  if not exists (select 1 from public.catalogue_events where id = new.event_id)
    and not exists (select 1 from public.tracked_catalogue_events where id = new.event_id)
    and not exists (select 1 from public.spark_event_preview() where id = new.event_id) then
    raise exception 'EVENT_NOT_AVAILABLE' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
do $$ declare relation text; begin
  foreach relation in array array['applications', 'talks', 'target_list', 'event_watches'] loop
    execute format('drop trigger if exists check_event_link_access on public.%I', relation);
    execute format('create trigger check_event_link_access before insert or update of event_id on public.%I
      for each row execute function public.check_event_link_access()', relation);
  end loop;
end $$;

-- BUG-27: a successful empty suggestion is recorded against the exact tagging inputs.
alter table public.events add column if not exists tag_no_match_input jsonb;
create or replace function public.reset_event_tag_no_match() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.theme, new.theme_history) is distinct from (old.theme, old.theme_history) then
    new.tag_no_match_input := null;
  end if;
  return new;
end $$;
drop trigger if exists reset_event_tag_no_match on public.events;
create trigger reset_event_tag_no_match before update of theme, theme_history on public.events
for each row execute function public.reset_event_tag_no_match();

create or replace function public.record_event_tag_no_match(p_event uuid, p_theme text, p_history jsonb)
returns boolean language sql security definer set search_path = public as $$
  with saved as (
    update public.events set tag_no_match_input = jsonb_build_array(p_theme, p_history)
    where id = p_event and theme is not distinct from p_theme and theme_history is not distinct from p_history
    returning 1
  ) select exists (select 1 from saved)
$$;
revoke all on function public.record_event_tag_no_match(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_event_tag_no_match(uuid, text, jsonb) to service_role;

-- NEW-4: only validated transitions may write publication state.
create or replace function public.gate_talk_publication() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user in ('authenticated', 'anon') and (
    (tg_op = 'INSERT' and (new.publication <> 'not_delivered' or new.published_url is not null or new.published_at is not null))
    or (tg_op = 'UPDATE' and (new.publication, new.published_url, new.published_at)
      is distinct from (old.publication, old.published_url, old.published_at))
  ) then raise exception 'USE_SET_PUBLICATION' using errcode = 'insufficient_privilege'; end if;
  return new;
end $$;
drop trigger if exists gate_talk_publication on public.talks;
create trigger gate_talk_publication before insert or update on public.talks
for each row execute function public.gate_talk_publication();

create or replace function public.start_onboarding_talk(
  p_path public.talk_path, p_slot integer, p_event_date date, p_event_name text, p_url text
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  member uuid := auth.uid();
  talk_id uuid;
begin
  if member is null or not public.account_is_active() then
    raise exception 'active account required' using errcode = 'insufficient_privilege';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('onboarding:' || member::text, 0));
  select id into talk_id from public.talks where user_id = member and archived_at is null order by created_at desc limit 1;
  if found then return talk_id; end if;
  insert into public.talks (user_id, path, stage, slot_minutes, event_date, event_name_manual)
  values (member, p_path, case when p_path = 'invited' then 'write'::public.talk_stage else 'position' end,
    case when p_path = 'invited' then coalesce(p_slot, 10) else 10 end,
    case when p_path = 'invited' then p_event_date end,
    case when p_path = 'invited' then nullif(btrim(p_event_name), '') end)
  returning id into talk_id;
  if p_path = 'published' then
    perform public.set_publication(talk_id, 'published', p_url);
  elsif p_path = 'invited' and nullif(btrim(p_event_name), '') is not null then
    insert into public.applications (user_id, talk_id, event_name_manual, status, outcome, event_date)
    values (member, talk_id, btrim(p_event_name), 'accepted', 'accepted', p_event_date);
  end if;
  return talk_id;
end $$;
revoke all on function public.start_onboarding_talk(public.talk_path, integer, date, text, text) from public, anon, authenticated;
grant execute on function public.start_onboarding_talk(public.talk_path, integer, date, text, text) to authenticated;

-- BUG-8: track every sheet independently. CSV presence is additive because uploads are not snapshots.
create table if not exists public.event_sheet_presence (
  event_id uuid not null references public.events(id) on delete cascade,
  source_id uuid not null references public.import_sources(id) on delete cascade,
  primary key (event_id, source_id)
);
create index if not exists event_sheet_presence_source_idx on public.event_sheet_presence(source_id);
revoke all on public.event_sheet_presence from public, anon, authenticated;
alter table public.event_sheet_presence enable row level security;
grant select on public.event_sheet_presence to service_role;
alter table public.events add column if not exists csv_present boolean not null default false;
alter table public.events add column if not exists sheet_missing boolean not null default false;
alter table public.import_sources add column if not exists latest_event_run uuid;
insert into public.event_sheet_presence (event_id, source_id)
select e.id, e.import_source_id from public.events e
where e.import_source_id is not null and not e.expired
  and exists (select 1 from public.import_sources s where s.id = e.import_source_id and s.latest_event_run is null)
on conflict do nothing;
-- The old importer recorded only the first owner and the last run. Recover both
-- where they are still known and let subsequent snapshots refine their presence.
insert into public.event_sheet_presence (event_id, source_id)
select e.id, s.id from public.events e
join public.crawler_runs r on r.id = e.crawler_run_id and r.kind = 'google_sheet'
join public.import_sources s on s.id = r.source_id and s.latest_event_run is null
where e.source = 'google_sheet' and not e.expired
on conflict do nothing;
update public.events set csv_present = true where source = 'csv_upload' and not csv_present;

create or replace function public.lock_event_presence() returns trigger
language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('catalogue_event_presence', 0));
  return null;
end $$;
drop trigger if exists lock_event_presence on public.events;
create trigger lock_event_presence before insert or update of crawler_run_id on public.events
for each statement execute function public.lock_event_presence();

create or replace function public.claim_sheet_event_run(p_run uuid, p_source uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare latest uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('catalogue_event_presence', 0));
  select latest_event_run into latest from public.import_sources where id = p_source and kind = 'google_sheet' for update;
  if not found or not exists (
    select 1 from public.crawler_runs where id = p_run and source_id = p_source and kind = 'google_sheet'
  ) then raise exception 'INVALID_SHEET_RUN' using errcode = 'check_violation'; end if;
  if exists (
    select 1 from public.crawler_runs newer, public.crawler_runs incoming
    where newer.id = latest and incoming.id = p_run and (newer.started_at, newer.id) > (incoming.started_at, incoming.id)
  ) then return false; end if;
  update public.import_sources set latest_event_run = p_run where id = p_source;
  return true;
end $$;

create or replace function public.set_event_import_source() returns trigger
language plpgsql security definer set search_path = public as $$
declare run public.crawler_runs%rowtype;
begin
  if new.crawler_run_id is null then return new; end if;
  select * into run from public.crawler_runs where id = new.crawler_run_id;
  if run.kind = 'csv_upload' then
    new.import_source_id := null;
    new.csv_present := true;
    new.source := 'csv_upload';
  elsif run.kind = 'google_sheet' and run.source_id is not null then
    if not public.claim_sheet_event_run(run.id, run.source_id) then
      raise exception 'SUPERSEDED_SHEET_RUN' using errcode = 'check_violation';
    end if;
    if tg_op = 'UPDATE' and not old.expired and new.expired and (
      old.csv_present or exists (select 1 from public.event_sheet_presence
        where event_id = old.id and source_id <> run.source_id)
    ) then new.expired := false; end if;
    if not new.csv_present and new.source in ('google_sheet', 'csv_upload') then
      new.source := 'google_sheet';
    end if;
  else return new;
  end if;
  if tg_op = 'UPDATE' and old.sheet_missing then
    new.expired := false;
    new.expired_at := null;
    new.sheet_missing := false;
  end if;
  return new;
end $$;

create or replace function public.record_event_sheet_presence() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.event_sheet_presence (event_id, source_id)
  select new.id, source_id from public.crawler_runs
  where id = new.crawler_run_id and kind = 'google_sheet' and source_id is not null
  on conflict do nothing;
  return null;
end $$;
drop trigger if exists record_event_sheet_presence on public.events;
create trigger record_event_sheet_presence after insert or update of crawler_run_id on public.events
for each row execute function public.record_event_sheet_presence();

create or replace function public.expire_events_missing(p_run uuid, p_source uuid, p_present_keys text[])
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then
    raise exception 'permission denied for expire_events_missing' using errcode = 'insufficient_privilege';
  end if;
  if not public.claim_sheet_event_run(p_run, p_source) then return 0; end if;
  insert into public.event_sheet_presence (event_id, source_id)
  select id, p_source from public.events where tedx_event_id = any(p_present_keys)
  on conflict do nothing;
  update public.events set expired = false, expired_at = null, sheet_missing = false
  where sheet_missing and tedx_event_id = any(p_present_keys);

  with gone as (
    delete from public.event_sheet_presence p using public.events e
    where p.event_id = e.id and p.source_id = p_source
      and not coalesce(e.tedx_event_id = any(p_present_keys), false)
    returning p.event_id
  )
  update public.events e set expired = true, expired_at = now(), sheet_missing = true
  from gone where e.id = gone.event_id and not e.expired and not e.csv_present
    and e.source = 'google_sheet'
    and not exists (select 1 from public.event_sheet_presence p where p.event_id = e.id and p.source_id <> p_source);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.claim_sheet_event_run(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_sheet_event_run(uuid, uuid) to service_role;

-- BUG-9: lock and compare the published value and the call row before changing either.
alter table public.import_diffs add column if not exists call_before jsonb;
create or replace function public.decide_import_diff(p_diff bigint, p_accept boolean, p_actor uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  d public.import_diffs;
  e public.events;
  c public.application_calls;
  o public.organizers;
  event_field text;
  patch jsonb;
begin
  select * into d from public.import_diffs where id = p_diff for update;
  if not found or d.status <> 'pending' then return 'already_decided'; end if;
  if p_accept then
    if d.entity in ('event', 'call') then
      if d.entity = 'event' then
        select * into e from public.events where tedx_event_id = d.record_key for update;
        event_field := case d.field when 'call_status' then 'application_status' when 'deadline' then 'application_deadline' else d.field end;
        if e.id is null then return 'conflict'; end if;
      else
        select events.* into e from public.events join public.application_calls c0 on c0.event_id = events.id
        where c0.call_id = d.record_key for update of events;
        select * into c from public.application_calls where call_id = d.record_key for update;
        if e.id is null or c.event_id is distinct from e.id then return 'conflict'; end if;
        event_field := case d.field
          when 'call_status' then 'application_status' when 'deadline' then 'application_deadline'
          when 'application_form_url' then 'form_url' when 'video_required' then 'pitch_video_required'
          when 'slot_lengths' then 'talk_length_target'
          when 'form_type' then d.field when 'call_opens_on' then d.field when 'status_evidence' then d.field
          when 'status_source_url' then d.field when 'status_seen_at' then d.field when 'deadline_timezone' then d.field
          when 'deadline_timezone_status' then d.field when 'deadline_raw' then d.field when 'criteria_snippet' then d.field
          when 'ai_policy' then d.field when 'ai_policy_snippet' then d.field when 'ai_policy_source_url' then d.field
          when 'past_speakers_url' then d.field end;
      end if;
      if d.field = '*' then
        if d.entity = 'event' then
          update public.events set needs_review = false where id = e.id and needs_review;
          if not found then return 'conflict'; end if;
        end if;
      else
        if event_field is not null and (to_jsonb(e)->event_field) is distinct from coalesce(d.before, 'null'::jsonb)
          then return 'conflict'; end if;
        if d.entity = 'call' and d.field <> 'deadline_timezone_status'
          and (to_jsonb(c)->d.field) is distinct from coalesce(d.call_before->0, d.before, 'null'::jsonb)
          then return 'conflict'; end if;
        if event_field is not null then
          patch := jsonb_build_object(event_field, d.after);
          execute format('update public.events set %1$I = (jsonb_populate_record(null::public.events, $1)).%1$I,
            last_seen_at = now()%2$s where id = $2',
            event_field, case when d.field = 'call_status' then ', status_seen_at = now()' else '' end)
            using patch, e.id;
        end if;
        if d.entity = 'call' and d.field <> 'deadline_timezone_status' then
          execute format('update public.application_calls set %1$I = (jsonb_populate_record(null::public.application_calls, $1)).%1$I where id = $2', d.field)
            using jsonb_build_object(d.field, d.after), c.id;
        end if;
      end if;
    elsif d.field not in ('*', 'removal_requested_at') then
      select * into o from public.organizers where external_id = d.record_key for update;
      if not found or (to_jsonb(o)->d.field) is distinct from coalesce(d.before, 'null'::jsonb) then return 'conflict'; end if;
      execute format('update public.organizers set %1$I = (jsonb_populate_record(null::public.organizers, $1)).%1$I where id = $2', d.field)
        using jsonb_build_object(d.field, d.after), o.id;
    end if;
  end if;
  update public.import_diffs set status = case when p_accept then 'accepted' else 'rejected' end,
    decided_by = p_actor, decided_at = now() where id = p_diff;
  return 'ok';
end $$;
revoke all on function public.decide_import_diff(bigint, boolean, uuid) from public, anon, authenticated;
grant execute on function public.decide_import_diff(bigint, boolean, uuid) to service_role;

-- BUG-10: acquire the same lock before either side takes any row locks.
create or replace function public.lock_organizer_public_contact() returns trigger
language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('organizer_public_contact', 0));
  return null;
end $$;
drop trigger if exists lock_organizer_public_contact on public.organizers;
create trigger lock_organizer_public_contact before update of removal_requested_at on public.organizers
for each statement execute function public.lock_organizer_public_contact();
drop trigger if exists lock_organizer_public_contact on public.events;
create trigger lock_organizer_public_contact before insert or update of public_contact_email, organizer_id on public.events
for each statement execute function public.lock_organizer_public_contact();

create or replace function public.suppress_event_public_contact() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.public_contact_email is not null and exists (
    select 1 from public.organizers where id = new.organizer_id and removal_requested_at is not null
  ) then new.public_contact_email := null; end if;
  return new;
end $$;
drop trigger if exists suppress_event_public_contact on public.events;
create trigger suppress_event_public_contact before insert or update of public_contact_email, organizer_id on public.events
for each row execute function public.suppress_event_public_contact();

create or replace function public.clear_removed_public_contact() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.events set public_contact_email = null where organizer_id = new.id and public_contact_email is not null;
  return null;
end $$;
drop trigger if exists clear_removed_public_contact on public.organizers;
create trigger clear_removed_public_contact after update of removal_requested_at on public.organizers
for each row when (new.removal_requested_at is not null) execute function public.clear_removed_public_contact();
update public.events e set public_contact_email = null from public.organizers o
where o.id = e.organizer_id and o.removal_requested_at is not null and e.public_contact_email is not null;

create or replace function public.begin_sheet_event_snapshot(p_run uuid, p_source uuid, p_present_keys text[])
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.claim_sheet_event_run(p_run, p_source) then return false; end if;
  insert into public.event_sheet_presence (event_id, source_id)
  select id, p_source from public.events where tedx_event_id = any(p_present_keys)
  on conflict do nothing;
  update public.events set expired = false, expired_at = null, sheet_missing = false
  where sheet_missing and tedx_event_id = any(p_present_keys);
  return true;
end $$;
revoke all on function public.begin_sheet_event_snapshot(uuid, uuid, text[]) from public, anon, authenticated;
grant execute on function public.begin_sheet_event_snapshot(uuid, uuid, text[]) to service_role;

create or replace function public.finder_event_by_id(p_event uuid)
returns setof public.catalogue_events
language sql stable security invoker set search_path = public as $$
  select * from public.catalogue_events where id = p_event
  union
  select * from public.tracked_catalogue_events where id = p_event
  union
  select * from public.spark_event_preview() where id = p_event
  limit 1
$$;
revoke all on function public.finder_event_by_id(uuid) from public, anon, authenticated;
grant execute on function public.finder_event_by_id(uuid) to authenticated;

-- BUG-7 / NEW-1: store paid allocations even before an invoice is projected. Refund
-- and dispute events can then arrive before or after the invoice without losing money state.
create table if not exists public.stripe_invoice_payments (
  invoice_id text not null,
  payment_id text not null,
  amount_paid_cents integer not null check (amount_paid_cents > 0),
  primary key (invoice_id, payment_id)
);
create index if not exists stripe_invoice_payments_payment_idx on public.stripe_invoice_payments(payment_id);
create table if not exists public.stripe_payment_disputes (
  id text primary key,
  invoice_id text,
  payment_id text,
  amount_cents integer not null check (amount_cents >= 0),
  state text not null check (state in ('opened', 'withdrawn', 'lost', 'restored')),
  event_created timestamptz not null
);
create index if not exists stripe_payment_disputes_payment_idx on public.stripe_payment_disputes(payment_id);
create index if not exists stripe_payment_disputes_invoice_idx on public.stripe_payment_disputes(invoice_id);
alter table public.stripe_invoice_payments enable row level security;
alter table public.stripe_payment_disputes enable row level security;
revoke all on public.stripe_invoice_payments, public.stripe_payment_disputes from public, anon, authenticated;
grant select on public.stripe_invoice_payments, public.stripe_payment_disputes to service_role;
alter table public.invoices add column if not exists disputed_cents integer not null default 0;
alter table public.reviews add column if not exists pre_dispute_status public.review_status;
alter table public.stripe_payment_refunds add column if not exists verified boolean not null default false;

insert into public.stripe_invoice_payments (invoice_id, payment_id, amount_paid_cents)
select id, stripe_payment_intent_id, amount_paid_cents from public.invoices i
where stripe_payment_intent_id is not null and amount_paid_cents > 0
  and not exists (select 1 from public.stripe_invoice_payments where invoice_id = i.id)
on conflict do nothing;

create or replace function public.save_invoice_payment_links(p_links jsonb) returns void
language sql set search_path = public as $$
  insert into public.stripe_invoice_payments (invoice_id, payment_id, amount_paid_cents)
  select invoice_id, payment_id, amount_paid_cents
  from jsonb_to_recordset(nullif(p_links, 'null'::jsonb)) as p(invoice_id text, payment_id text, amount_paid_cents integer)
  where amount_paid_cents > 0
  on conflict (invoice_id, payment_id) do update set amount_paid_cents = excluded.amount_paid_cents
$$;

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
      when amount_paid_cents > 0
        and greatest(payment_losses, refund_total) + direct_disputes >= amount_paid_cents
        then 'refunded' else 'paid' end
  where id = p_invoice;
end $$;

create or replace function public.reconcile_review_payment(p_payment text) returns void
language plpgsql set search_path = public as $$
declare
  refund public.stripe_payment_refunds;
  disputed bigint;
begin
  select * into refund from public.stripe_payment_refunds where object_id = p_payment;
  select coalesce(sum(amount_cents), 0) into disputed from public.stripe_payment_disputes
    where payment_id = p_payment and state in ('withdrawn', 'lost');
  update public.addon_purchases set refunded_at = refund.refunded_at
    where stripe_payment_intent_id = p_payment;
  update public.reviews r set
    pre_dispute_status = case
      when coalesce(refund.amount_cents, 0) >= a.amount_cents then null
      when coalesce(refund.amount_cents, 0) + disputed >= a.amount_cents then coalesce(r.pre_dispute_status, r.status)
    end,
    status = case when coalesce(refund.amount_cents, 0) + disputed >= a.amount_cents then 'refunded'::public.review_status
      else coalesce(r.pre_dispute_status, r.status) end
  from public.addon_purchases a
  where r.purchase_id = a.id and a.stripe_payment_intent_id = p_payment
    and r.status <> 'returned' and (r.status <> 'refunded' or r.pre_dispute_status is not null);
end $$;

create or replace function public.reconcile_stripe_payment(p_invoice text, p_payment text) returns void
language plpgsql set search_path = public as $$
declare invoice text;
begin
  for invoice in
    select p_invoice where p_invoice is not null
    union select invoice_id from public.stripe_invoice_payments where payment_id = p_payment
  loop
    perform public.reconcile_invoice_payments(invoice);
  end loop;
  perform public.reconcile_review_payment(p_payment);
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
  if not incoming_paid and (previous.paid_at is not null or previous.status in ('paid', 'refunded')) then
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


create or replace function public.record_payment_refund(p_invoice text, p_payment_intent text, p_amount integer, p_refunded_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare payment_key text := coalesce(p_payment_intent, p_invoice);
begin
  if p_amount <= 0 or payment_key is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  insert into public.stripe_payment_refunds (object_id, amount_cents, refunded_at, verified)
  values (payment_key, p_amount, p_refunded_at, true)
  on conflict (object_id) do update set
    amount_cents = greatest(case when stripe_payment_refunds.verified then stripe_payment_refunds.amount_cents end, excluded.amount_cents),
    refunded_at = least(case when stripe_payment_refunds.verified then stripe_payment_refunds.refunded_at end, excluded.refunded_at),
    verified = true;
  perform public.reconcile_stripe_payment(p_invoice, p_payment_intent);
end $$;

create or replace function public.record_invoice_payment_links(p_links jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare invoice text;
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  perform public.save_invoice_payment_links(p_links);
  for invoice in select distinct link->>'invoice_id' from jsonb_array_elements(p_links) link loop
    perform public.reconcile_invoice_payments(invoice);
  end loop;
end $$;

create or replace function public.record_payment_dispute(p_id text, p_invoice text, p_payment text,
  p_amount integer, p_state text, p_created timestamptz, p_successful_refunds integer)
returns void language plpgsql security definer set search_path = public as $$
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

create or replace function public.record_review_purchase(p_user uuid, p_kind public.review_kind, p_payment_intent text, p_amount integer, p_due date)
returns boolean language plpgsql security definer set search_path = public as $$
declare purchase uuid; review_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  insert into public.addon_purchases (user_id, kind, amount_cents, stripe_payment_intent_id)
  values (p_user, p_kind, p_amount, p_payment_intent)
  on conflict (stripe_payment_intent_id) do nothing returning id into purchase;
  if not found then
    select id into purchase from public.addon_purchases
      where stripe_payment_intent_id = p_payment_intent and user_id = p_user and kind = p_kind;
    if not found then return false; end if;
  end if;
  insert into public.reviews (user_id, purchase_id, kind, due_at, status)
  values (p_user, purchase, p_kind, p_due, 'purchased')
  on conflict (purchase_id) do nothing returning id into review_id;
  perform public.reconcile_review_payment(p_payment_intent);
  return review_id is not null and exists (select 1 from public.reviews where id = review_id and status = 'purchased');
end $$;

revoke all on function public.save_invoice_payment_links(jsonb), public.reconcile_invoice_payments(text),
  public.reconcile_review_payment(text), public.reconcile_stripe_payment(text, text),
  public.record_invoice_payment_links(jsonb), public.record_payment_dispute(text, text, text, integer, text, timestamptz, integer)
  from public, anon, authenticated;
grant execute on function public.record_invoice_payment_links(jsonb),
  public.record_payment_dispute(text, text, text, integer, text, timestamptz, integer) to service_role;

-- BUG-4: an authoritative Stripe read is ordered by when the read began.
-- Webhook timestamps alone cannot order conflicting events created in one second.
alter table public.subscriptions add column if not exists observed_at timestamptz;
alter table public.subscriptions add column if not exists paid_through timestamptz;
update public.subscriptions set paid_through = current_period_end
where observed_at is null and paid_through is null and status in ('active', 'trialing');

-- A subscription yields only to a newer paid checkout whose subscription still holds the plan.
-- An ended or unknown newer one must not stop this subscription from granting or ending the plan.
create or replace function public.is_projected_subscription(p_user uuid, p_subscription text)
returns boolean language sql stable set search_path = public as $$
  select not exists (select 1 from public.founding_seat_reservations
    where subscription_id = p_subscription and resolution = 'duplicate')
  and not exists (
    select 1 from public.founding_seat_reservations r
    join public.subscriptions s on s.id = r.subscription_id and s.status in ('active', 'trialing', 'past_due')
    where r.user_id = p_user and r.resolution = 'paid' and r.subscription_id <> p_subscription
      and r.created_at >= coalesce((select max(own.created_at) from public.founding_seat_reservations own
        where own.subscription_id = p_subscription and own.resolution = 'paid'), '-infinity')
  )
$$;
create or replace function public.upsert_subscription_event(p_subscription jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; n integer;
begin
  s := jsonb_populate_record(null::public.subscriptions, p_subscription);
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || s.user_id::text, 0));
  if exists (select 1 from public.founding_seat_reservations where subscription_id = s.id and resolution = 'duplicate')
    then return false; end if;
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, founding_price,
      price_id, amount_cents, current_period_end, cancel_at, canceled_at, last_event_created, observed_at, paid_through)
    values (s.id, s.user_id, s.stripe_customer_id, s.status, s.plan, s.billing_period, coalesce(s.founding_price, false),
      s.price_id, s.amount_cents, s.current_period_end, s.cancel_at, s.canceled_at, s.last_event_created, s.observed_at,
      case when s.status in ('active', 'trialing') then s.current_period_end end)
  on conflict (id) do update set
    user_id = excluded.user_id, stripe_customer_id = excluded.stripe_customer_id, status = excluded.status,
    plan = excluded.plan, billing_period = excluded.billing_period, founding_price = excluded.founding_price,
    price_id = excluded.price_id, amount_cents = excluded.amount_cents,
    current_period_end = excluded.current_period_end, cancel_at = excluded.cancel_at, canceled_at = excluded.canceled_at,
    last_event_created = greatest(public.subscriptions.last_event_created, excluded.last_event_created),
    observed_at = excluded.observed_at,
    paid_through = coalesce(excluded.paid_through, public.subscriptions.paid_through),
    plan_lapsed_at = case when excluded.status in ('active', 'trialing', 'past_due') then null else public.subscriptions.plan_lapsed_at end
  where public.subscriptions.user_id = excluded.user_id and (
    (excluded.observed_at is not null
      and (public.subscriptions.observed_at is null or excluded.observed_at > public.subscriptions.observed_at))
    or (excluded.observed_at is null and public.subscriptions.observed_at is null
      and (public.subscriptions.last_event_created is null or excluded.last_event_created > public.subscriptions.last_event_created))
  );
  get diagnostics n = row_count;
  return n > 0;
end $$;

create or replace function public.apply_subscription_plan(p_user uuid, p_subscription text, p_event_created timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare sub public.subscriptions%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into sub from public.subscriptions where id = p_subscription and user_id = p_user for update;
  if not found or sub.last_event_created is distinct from p_event_created
    or sub.status not in ('active', 'trialing')
    or not public.is_projected_subscription(p_user, sub.id)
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
  if not found or not public.is_projected_subscription(p_user, sub.id) or sub.plan_lapsed_at is not null or sub.status not in ('canceled', 'unpaid', 'incomplete_expired')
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


create or replace function public.project_subscription_snapshot(p_subscription jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  sub public.subscriptions := jsonb_populate_record(null::public.subscriptions, p_subscription);
  ended boolean := false;
  keep_founding boolean := false;
begin
  if not public.upsert_subscription_event(p_subscription) then return jsonb_build_object('accepted', false); end if;
  select * into sub from public.subscriptions where id = sub.id;
  if sub.status in ('active', 'trialing') then
    perform public.apply_subscription_plan(sub.user_id, sub.id, sub.last_event_created);
  elsif sub.status in ('canceled', 'unpaid', 'incomplete_expired') then
    keep_founding := coalesce(sub.canceled_at, sub.observed_at, sub.last_event_created) <=
      coalesce(sub.current_period_end, sub.observed_at, sub.last_event_created) + interval '30 days';
    ended := public.lapse_plan_once(sub.id, sub.user_id, keep_founding);
  end if;
  return jsonb_build_object('accepted', true, 'lapsed', ended, 'keepFounding', keep_founding);
end $$;

create or replace function public.apply_checkout_snapshot(p_user uuid, p_session text, p_subscription jsonb)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare sub public.subscriptions := jsonb_populate_record(null::public.subscriptions, p_subscription);
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if sub.user_id is distinct from p_user or not public.is_projected_subscription(p_user, sub.id)
    or not exists (select 1 from public.founding_seat_reservations where checkout_session_id = p_session
      and user_id = p_user and subscription_id = sub.id and resolution = 'paid') then return null; end if;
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

create or replace function public.restore_duplicate_checkout_plan(p_user uuid, p_duplicate text, p_subscription jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  sub public.subscriptions := jsonb_populate_record(null::public.subscriptions, p_subscription);
  ended_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  if not exists (select 1 from public.founding_seat_reservations where user_id = p_user
    and subscription_id = p_duplicate and resolution = 'duplicate') then return false; end if;
  update public.subscriptions set status = 'canceled', canceled_at = coalesce(canceled_at, now())
    where id = p_duplicate and user_id = p_user;
  if not found then return null; end if;
  if sub.user_id is distinct from p_user or not public.is_projected_subscription(p_user, sub.id) then return false; end if;
  perform public.upsert_subscription_event(p_subscription);
  select * into sub from public.subscriptions where id = sub.id;
  if sub.status in ('active', 'trialing', 'past_due') and sub.current_period_end is not null then
    perform public.apply_paid_plan(p_user, sub.plan, sub.billing_period, sub.founding_price,
      case when sub.status = 'past_due' then coalesce(sub.paid_through, sub.current_period_end)
        else sub.current_period_end end);
    return true;
  elsif sub.status in ('canceled', 'unpaid', 'incomplete_expired') and not exists (
    select 1 from public.subscriptions s where s.user_id = p_user and s.id <> sub.id
      and s.status in ('active', 'trialing', 'past_due')
      and not exists (select 1 from public.founding_seat_reservations where subscription_id = s.id and resolution = 'duplicate')
  ) then
    ended_at := least(sub.current_period_end, sub.observed_at, now());
    perform public.end_plan_as_of(p_user, sub.founding_price and ended_at >= now() - interval '30 days', ended_at);
    return true;
  end if;
  return false;
end $$;

revoke all on function public.is_projected_subscription(uuid, text), public.project_subscription_snapshot(jsonb),
  public.apply_checkout_snapshot(uuid, text, jsonb), public.restore_duplicate_checkout_plan(uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.project_subscription_snapshot(jsonb), public.apply_checkout_snapshot(uuid, text, jsonb),
  public.restore_duplicate_checkout_plan(uuid, text, jsonb) to service_role;

-- BUG-13: a score is valid only for the slot and pace it was made with. The lock compares them under
-- the talk row's lock, and a slower request for older settings cannot store its score.
alter table public.script_versions
  add column if not exists rubric_slot_minutes integer,
  add column if not exists rubric_wpm integer,
  add column if not exists rubric_requested_at timestamptz;
-- Older scores carry no settings. Keep those whose talk has not changed since the version was written;
-- any other score has to be made again before locking.
update public.script_versions v set rubric_slot_minutes = t.slot_minutes,
  rubric_wpm = coalesce(t.measured_wpm, t.target_wpm), rubric_requested_at = v.created_at
from public.scripts s join public.talks t on t.id = s.talk_id
where v.script_id = s.id and v.rubric is not null and v.rubric_slot_minutes is null and t.updated_at <= v.created_at;

create or replace function public.save_script_rubric(
  p_version uuid, p_rubric jsonb, p_slot integer, p_wpm integer, p_requested_at timestamptz
) returns text language plpgsql set search_path = public as $$
begin
  perform 1 from public.talks t
  join public.scripts s on s.talk_id = t.id join public.script_versions v on v.script_id = s.id
  where v.id = p_version and v.user_id = auth.uid()
    and t.slot_minutes = p_slot and coalesce(t.measured_wpm, t.target_wpm) = p_wpm
  for share of t;
  if not found then return 'settings_changed'; end if;
  update public.script_versions set rubric = p_rubric, rubric_slot_minutes = p_slot, rubric_wpm = p_wpm, rubric_requested_at = p_requested_at
  where id = p_version and user_id = auth.uid()
    and (rubric_requested_at is null or rubric_requested_at <= p_requested_at or (rubric_slot_minutes, rubric_wpm) is distinct from (p_slot, p_wpm));
  return case when found then 'saved' else 'superseded' end;
end $$;
revoke all on function public.save_script_rubric(uuid, jsonb, integer, integer, timestamptz) from public, anon;
grant execute on function public.save_script_rubric(uuid, jsonb, integer, integer, timestamptz) to authenticated;

create or replace function public.lock_script(p_version uuid, p_override text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v public.script_versions; s public.scripts; t public.talks; v_check text;
begin
  select * into v from public.script_versions where id = p_version and user_id = auth.uid();
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  select talks.* into t from public.talks join public.scripts on scripts.talk_id = talks.id where scripts.id = v.script_id for update of talks;
  select * into s from public.scripts where id = v.script_id for update;
  select * into v from public.script_versions where id = p_version;
  v_check := public.script_lock_check(v.rubric, p_override);
  if v_check = 'SCRIPT_NOT_SCORED' then raise exception '%', v_check; end if;
  if (v.rubric_slot_minutes, v.rubric_wpm) is distinct from (t.slot_minutes, coalesce(t.measured_wpm, t.target_wpm)) then
    raise exception 'SCRIPT_SCORE_OUTDATED';
  end if;
  if v_check <> 'OK' then raise exception '%', v_check; end if;
  update public.scripts set locked_version_id = p_version, locked_at = now(), lock_override_reason = nullif(trim(coalesce(p_override, '')), ''), unlocked_at = null where id = s.id;
  update public.talks set stage = case when stage in ('position', 'discover', 'apply', 'write') then 'rehearse'::public.talk_stage else stage end where id = s.talk_id;
  perform public.award_milestone(auth.uid(), s.talk_id, 'script_locked', jsonb_build_object('script_version_id', p_version, 'override', p_override is not null));
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'member', 'script.lock', 'script_version', p_version::text, jsonb_build_object('override_reason', p_override));
end $$;

-- BUG-14: a reservation holds budget for 15 minutes, longer than any request can run. The member's next
-- reservation settles an expired one whose model call was logged and releases the rest.
alter table public.credits_ledger add column if not exists lease_expires_at timestamptz;
alter table public.llm_calls add column if not exists credits_ledger_id bigint;
create index if not exists llm_calls_ledger_idx on public.llm_calls(credits_ledger_id) where credits_ledger_id is not null;
update public.credits_ledger set lease_expires_at = created_at + interval '15 minutes'
where status = 'reserved' and lease_expires_at is null;

create or replace function public.recover_credit_leases(p_user uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update public.credits_ledger l set
    status = case when expired.call_id is null then 'released'::public.ledger_status else 'settled' end,
    llm_call_id = coalesce(l.llm_call_id, expired.call_id), settled_at = now(), note = 'lease expired'
  from (
    select r.id, (select c.id from public.llm_calls c where c.credits_ledger_id = r.id and c.status in ('ok', 'blocked_by_linter')
      order by c.created_at desc limit 1) as call_id
    from public.credits_ledger r
    where r.user_id = p_user and r.status = 'reserved' and coalesce(r.lease_expires_at, r.created_at + interval '15 minutes') <= clock_timestamp()
  ) expired
  where l.id = expired.id and l.status = 'reserved';
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.recover_credit_leases(uuid) from public, anon, authenticated;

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
  perform public.recover_credit_leases(p_user);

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
      lease_expires_at = reserved_at + interval '15 minutes', settled_at = null, note = null, talk_id = p_talk, action_key = p_action
    where id = entry.id returning * into entry;
  else
    insert into public.credits_ledger (user_id, talk_id, action_key, credits, status, idempotency_key, created_at, lease_expires_at)
    values (p_user, p_talk, p_action, p_credits, 'reserved', p_idempotency_key, reserved_at, reserved_at + interval '15 minutes') returning * into entry;
  end if;
  return entry;
end $$;

-- A result that arrives after its lease ran out was still delivered, so it is charged.
create or replace function public.settle_credits(p_ledger_id bigint, p_llm_call uuid default null) returns public.credits_ledger
language plpgsql security definer set search_path = public as $$
declare entry public.credits_ledger%rowtype;
begin
  update public.credits_ledger set status = 'settled', settled_at = now(), llm_call_id = coalesce(p_llm_call, llm_call_id)
  where id = p_ledger_id and (status = 'reserved' or (status = 'released' and note = 'lease expired')) returning * into entry;
  if not found then select * into entry from public.credits_ledger where id = p_ledger_id; end if;
  if entry.id is null then raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  return entry;
end $$;

-- BUG-23: Stats used to write its source over the talk's official link. Move what is identifiable to the
-- latest reading, then put back the link recorded when the talk was published, or none.
update public.talk_stats r set source_url = t.published_url
from public.talks t
where r.talk_id = t.id and r.source_url is null and t.published_url is not null
  and (t.publication <> 'published' or not public.is_official_talk_url(t.published_url))
  and r.on_date = (select max(latest.on_date) from public.talk_stats latest where latest.talk_id = t.id);
update public.talks t set published_url = case when t.publication = 'published' then (
    select m.meta->>'url' from public.milestones m
    where m.talk_id = t.id and m.key = 'talk_published' and public.is_official_talk_url(m.meta->>'url')
  ) end
where (t.published_url is not null and not public.is_official_talk_url(t.published_url))
  or (t.published_url is null and t.publication = 'published' and exists (
    select 1 from public.milestones m where m.talk_id = t.id and m.key = 'talk_published' and public.is_official_talk_url(m.meta->>'url')));

-- NEW-2: sections merge into the draft one at a time under the script row's lock, and every change to the
-- draft moves its revision, so a finished version is made only from the draft its metrics describe.
alter table public.scripts add column if not exists draft_revision bigint not null default 0;
create or replace function public.bump_script_draft_revision() returns trigger
language plpgsql set search_path = public as $$
begin
  new.draft_revision := old.draft_revision
    + ((new.draft_id, new.draft_doc) is distinct from (old.draft_id, old.draft_doc))::integer;
  return new;
end $$;
drop trigger if exists bump_script_draft_revision on public.scripts;
create trigger bump_script_draft_revision before update on public.scripts
for each row execute function public.bump_script_draft_revision();

create or replace function public.save_script_section(p_script uuid, p_draft uuid, p_section text, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  s public.scripts;
  spot integer;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid() for update;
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
revoke all on function public.save_script_section(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.save_script_section(uuid, uuid, text, jsonb) to authenticated;

drop function if exists public.finish_script_draft(uuid, uuid, jsonb, jsonb);
create or replace function public.finish_script_draft(p_script uuid, p_draft uuid, p_revision bigint, p_metrics jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  s public.scripts;
  v public.script_versions;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid() for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft or s.draft_revision is distinct from p_revision then
    raise exception 'SCRIPT_DRAFT_CHANGED';
  end if;
  if coalesce(jsonb_array_length(s.draft_doc->'sections'), 0) = 0 or exists (
    select 1 from jsonb_array_elements(s.draft_doc->'sections') part where coalesce(btrim(part->>'text'), '') = ''
  ) then raise exception 'SCRIPT_DRAFT_INCOMPLETE'; end if;
  perform 1 from public.outline_versions where id = s.outline_version_id and status = 'final' for share;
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
revoke all on function public.finish_script_draft(uuid, uuid, bigint, jsonb) from public, anon;
grant execute on function public.finish_script_draft(uuid, uuid, bigint, jsonb) to authenticated;

-- NEW-3: the send is logged once per application cycle. Coming back from Follow-up Due, or from any other
-- later status, is not a new send.
do $$ begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.applications'::regclass and attname = 'send_logged_at') then
    alter table public.applications add column send_logged_at timestamptz;
    -- Marking the sends already logged is not a member edit, so it must not move updated_at.
    alter table public.applications disable trigger applications_touch;
    update public.applications set send_logged_at = coalesce(applied_at::timestamptz, created_at)
    where status in ('applied', 'follow_up_due', 'interview', 'accepted', 'declined', 'reapply')
      or (applied_at is not null and status <> 'planned');
    alter table public.applications enable trigger applications_touch;
  end if;
end $$;
create or replace function public.mark_application_send() returns trigger
language plpgsql set search_path = public as $$
begin
  new.send_logged_at := case when tg_op = 'UPDATE' then old.send_logged_at end;
  if new.status = 'applied' and (new.send_logged_at is null or (tg_op = 'UPDATE' and old.status = 'reapply')) then
    new.send_logged_at := clock_timestamp();
  end if;
  return new;
end $$;
drop trigger if exists applications_send_once on public.applications;
create trigger applications_send_once before insert or update on public.applications
for each row execute function public.mark_application_send();

create or replace function public.applications_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'applied' and (tg_op = 'INSERT' or old.status is distinct from 'applied') then
    perform public.award_milestone(new.user_id, new.talk_id, 'first_application_sent', jsonb_build_object('application_id', new.id));
    if tg_op = 'INSERT' or new.send_logged_at is distinct from old.send_logged_at then
      perform public.record_activity(new.user_id, 'application_sent', new.talk_id);
    end if;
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

-- NEW-5: readiness holds for the event and the requirements the model read. The save compares both, and a
-- later change to either clears the pass on applications that have not been sent.
create or replace function public.application_readiness_context(p_application uuid, p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select md5(jsonb_build_array(a.event_id, case when a.event_id is null then a.event_name_manual end,
    e.theme, e.form_fields, e.talk_length_target, e.local_connection_required)::text)
  from public.applications a left join public.events e on e.id = a.event_id
  where a.id = p_application and a.user_id = p_user
$$;
drop function if exists public.save_application_readiness(uuid, uuid, jsonb, jsonb, boolean, timestamptz);
create or replace function public.save_application_readiness(
  p_application uuid, p_user uuid, p_answers jsonb, p_context text, p_readiness jsonb, p_passed boolean, p_checked_at timestamptz
) returns boolean language plpgsql security definer set search_path = public as $$
begin
  -- Event before application: a requirements change takes the two rows in the same order.
  perform 1 from public.events where id = (select event_id from public.applications where id = p_application and user_id = p_user) for share;
  perform 1 from public.applications where id = p_application and user_id = p_user for update;
  update public.applications set readiness = p_readiness, readiness_passed = p_passed, readiness_checked_at = p_checked_at
  where id = p_application and user_id = p_user and answers = p_answers
    and public.application_readiness_context(id, user_id) = p_context;
  return found;
end $$;
revoke all on function public.application_readiness_context(uuid, uuid),
  public.save_application_readiness(uuid, uuid, jsonb, text, jsonb, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.application_readiness_context(uuid, uuid),
  public.save_application_readiness(uuid, uuid, jsonb, text, jsonb, boolean, timestamptz) to service_role;

create or replace function public.reset_readiness_when_event_changes() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.event_id, new.event_name_manual) is distinct from (old.event_id, old.event_name_manual)
    and old.status in ('planned', 'researching', 'drafting', 'ready') then
    new.readiness_passed := false;
    new.readiness_checked_at := null;
    if new.status = 'ready' then new.status := 'drafting'; end if;
  end if;
  return new;
end $$;
-- The name places it after applications_gate_columns (which refuses member edits to these columns) and
-- before applications_gates (which derives Ready and the qualifying send from them).
drop trigger if exists applications_gate_reset on public.applications;
create trigger applications_gate_reset before update on public.applications
for each row execute function public.reset_readiness_when_event_changes();

create or replace function public.reset_readiness_when_requirements_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.applications set readiness_passed = false, readiness_checked_at = null,
    status = case when status = 'ready' then 'drafting'::public.pipeline_status else status end
  where event_id = new.id and status in ('planned', 'researching', 'drafting', 'ready')
    and (readiness_passed or readiness_checked_at is not null);
  return null;
end $$;
create index if not exists applications_event_idx on public.applications(event_id) where event_id is not null;
drop trigger if exists reset_readiness_when_requirements_change on public.events;
create trigger reset_readiness_when_requirements_change
after update of theme, form_fields, talk_length_target, local_connection_required on public.events
for each row when ((old.theme, old.form_fields, old.talk_length_target, old.local_connection_required)
  is distinct from (new.theme, new.form_fields, new.talk_length_target, new.local_connection_required))
execute function public.reset_readiness_when_requirements_change();

-- NEW-6: a review starts only on words a person can read, checked in the write that takes the snapshot.
create or replace function public.review_has_content(p_user uuid, p_text text, p_application uuid, p_script uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from (
      select p_text as body
      union all
      select answer.value from public.applications a
        cross join lateral jsonb_each_text(case when jsonb_typeof(a.answers) = 'object' then a.answers else '{}' end) answer
        where a.id = p_application and a.user_id = p_user
      union all
      select part->>'text' from public.script_versions v
        cross join lateral jsonb_array_elements(case when jsonb_typeof(v.doc->'sections') = 'array' then v.doc->'sections' else '[]' end) part
        where v.id = p_script and v.user_id = p_user
    ) submitted where body ~ '[^[:space:][:punct:][:cntrl:]]'
  )
$$;
create or replace function public.freeze_review_submission() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'purchased' and new.status = 'in_progress' then
    new.submission_reference_text := public.review_reference_text(new.user_id, new.application_id, new.script_version_id, true);
    new.submission_reference_ids := jsonb_strip_nulls(jsonb_build_object(
      'application_id', new.application_id, 'script_version_id', new.script_version_id
    ));
    if not public.review_has_content(new.user_id, new.submission_text, new.application_id, new.script_version_id) then
      raise exception 'SUBMISSION_EMPTY' using errcode = 'check_violation';
    end if;
  else
    new.submission_reference_text := old.submission_reference_text;
    new.submission_reference_ids := old.submission_reference_ids;
  end if;
  return new;
end $$;
revoke all on function public.review_has_content(uuid, text, uuid, uuid) from public, anon, authenticated;

-- NEW-7: an in-place change to a clip plan moves its revision, so a clear can name exactly what it saw.
alter table public.clip_plans add column if not exists revision integer not null default 1;
create or replace function public.bump_clip_plan_revision() returns trigger
language plpgsql set search_path = public as $$
begin
  new.revision := old.revision + (new.clips is distinct from old.clips)::integer;
  return new;
end $$;
drop trigger if exists bump_clip_plan_revision on public.clip_plans;
create trigger bump_clip_plan_revision before update on public.clip_plans
for each row execute function public.bump_clip_plan_revision();
