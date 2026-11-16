-- One Big Talk: migration 16
-- Security hardening (build step 14, 16 Nov 2026; decisions logged in blueprint Appendix C, v1.18).
--   1. Founding seats: a seat counts as sold only when it is paid. A checkout holds a seat for one member
--      at a time; holds expire on their own; the public count is 30 minus seats sold.
--   2. Rate limits for the public endpoints and for checkout creation.
--   3. Functions that run with the owner's rights and take a user id now check who is asking,
--      and anonymous visitors can no longer call them.
--   4. A database test now fails if a new function of that kind is left open.
--   5. The public Idea Test stays off until its page exists (feature flag).
--   6. One member record cannot exceed 512 KB.

-- ---------------------------------------------------------------
-- 0. Who is asking: the member themself, an admin, or the server (service role or a direct database
--    connection such as a migration or a scheduled job, which carries no JWT claims).
-- ---------------------------------------------------------------
create or replace function public.caller_is_server() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is null
     and coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role'
$$;

create or replace function public.caller_may_act_for(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() is not null then coalesce(auth.uid() = p_user, false) or public.is_admin()
    else public.caller_is_server()
  end
$$;

-- ---------------------------------------------------------------
-- 1. Founding seats
--    sold  = seats paid for (the public number is total minus sold, so it cannot reach zero with nothing sold)
--    holds = one row per member with a checkout in progress; a hold lasts 45 minutes at most
--            (Stripe closes a checkout after 30) and is removed when the checkout is paid, expires or fails
--    taken = sold plus open holds, kept for the admin screens
-- ---------------------------------------------------------------
alter table public.founding_seats add column if not exists sold integer not null default 0 check (sold >= 0);
update public.founding_seats set sold = least(total, greatest(sold,
  (select count(*)::int from public.subscriptions s where s.founding_price and s.status in ('active', 'trialing', 'past_due'))));

create table if not exists public.founding_seat_holds (
  user_id uuid primary key references auth.users(id) on delete cascade,
  held_at timestamptz not null default now(),
  checkout_session_id text
);
alter table public.founding_seat_holds enable row level security;
alter table public.founding_seat_holds force row level security;
create policy fsh_admin_read on public.founding_seat_holds for select to authenticated using (public.is_admin());

-- Returns the tier this member's checkout gets.
--   founding : the member holds a seat (a second click reuses the same hold, it never takes a second seat)
--   regular  : all founding seats are sold
--   raises FOUNDING_SEATS_HELD when unsold seats exist but every one is in somebody's checkout right now,
--   so nobody is charged the regular price while a founding seat may still open.
create or replace function public.claim_founding_seat(p_user uuid)
returns public.plan_kind language plpgsql security definer set search_path = public as $$
declare
  s public.founding_seats%rowtype;
  held integer;
begin
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds where held_at < now() - interval '45 minutes';
  update public.founding_seat_reservations set resolution = 'expired', resolved_at = now()
    where resolution is null and created_at < now() - interval '45 minutes';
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

-- A paid founding checkout: the hold becomes a sold seat. Called once per paid checkout by the Stripe webhook.
create or replace function public.founding_seat_paid(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.founding_seats%rowtype; held integer;
begin
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds where user_id = p_user;
  select count(*)::int into held from public.founding_seat_holds;
  update public.founding_seats set sold = s.sold + 1, taken = least(total, s.sold + 1 + held), updated_at = now() where id = true;
end $$;

-- Gives a hold back (checkout expired, or Stripe refused to create it). With a session id, only the hold
-- that belongs to that checkout is released, so an old checkout expiring never frees a newer one's seat.
create or replace function public.release_founding_hold(p_user uuid, p_session text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.founding_seats%rowtype; held integer; n integer;
begin
  select * into s from public.founding_seats where id = true for update;
  delete from public.founding_seat_holds where user_id = p_user and (p_session is null or checkout_session_id = p_session);
  get diagnostics n = row_count;
  select count(*)::int into held from public.founding_seat_holds;
  update public.founding_seats set taken = least(total, s.sold + held), updated_at = now() where id = true;
  return n > 0;
end $$;

-- The unconditional release is gone: it could push the count out of step with what was sold.
drop function if exists public.release_founding_seat();

-- The public number: founding seats not yet sold.
create or replace function public.founding_seats_remaining() returns integer
language sql stable security definer set search_path = public as $$
  select greatest(total - sold, 0) from public.founding_seats where id = true
$$;

-- ---------------------------------------------------------------
-- 2. Rate limits (fixed window). The subject is a salted hash of the visitor's address or a user id;
--    raw addresses are never stored. Service role only.
-- ---------------------------------------------------------------
create table if not exists public.rate_limits (
  bucket text not null,
  subject text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, subject, window_start)
);
alter table public.rate_limits enable row level security;
alter table public.rate_limits force row level security;

create or replace function public.rate_limit_hit(p_bucket text, p_subject text, p_limit integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / greatest(p_window_seconds, 1)) * greatest(p_window_seconds, 1));
  n integer;
begin
  insert into public.rate_limits (bucket, subject, window_start, hits) values (p_bucket, left(p_subject, 128), w, 1)
  on conflict (bucket, subject, window_start) do update set hits = public.rate_limits.hits + 1
  returning hits into n;
  if random() < 0.02 then delete from public.rate_limits where window_start < now() - interval '2 days'; end if;
  return n <= p_limit;
end $$;

-- ---------------------------------------------------------------
-- 3. Functions that take a user id: answer only for the member themself, an admin or the server.
-- ---------------------------------------------------------------
create or replace function public.is_trial_active(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user)
     and coalesce((select m.plan = 'spark' and m.trial_ends_at > now() from public.memberships m where m.user_id = p_user), false)
$$;

create or replace function public.has_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and coalesce((
    select (m.plan in ('founding', 'regular') and (m.plan_ends_at is null or m.plan_ends_at > now()) and (m.paused_until is null or m.paused_until < now()))
        or (m.plan = 'spark' and m.trial_ends_at > now())
        or (m.extension_active and (m.extension_until is null or m.extension_until > now()))
    from public.memberships m where m.user_id = p_user), false)
$$;

create or replace function public.trial_limit_check(p_user uuid, p_kind text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare n integer;
begin
  if not public.caller_may_act_for(p_user) then return false; end if;
  if not public.is_trial_active(p_user) then return true; end if;
  if p_kind = 'lock_idea' then
    select count(*) into n from public.ideas where user_id = p_user and status = 'locked';
    return n < 1;
  elsif p_kind = 'track_event' then
    select count(distinct event_id) into n from (
      select event_id from public.target_list where user_id = p_user
      union select event_id from public.applications where user_id = p_user and event_id is not null) x;
    return n < 3;
  end if;
  return true;
end $$;

create or replace function public.ready_applications_sent(p_user uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case when public.caller_may_act_for(p_user) then (
    select count(*)::int from public.applications
    where user_id = p_user and counts_toward_100 and status in ('applied', 'follow_up_due', 'interview', 'accepted', 'declined', 'reapply'))
  else 0 end
$$;

create or replace function public.dossier_char_count(p_dossier uuid) returns integer
language sql stable security definer set search_path = public as $$
  select case when public.caller_may_act_for((select user_id from public.idea_dossiers where id = p_dossier)) then
         coalesce((select sum(char_length(v))::int from public.idea_dossiers d, jsonb_each_text(d.answers) e(k, v) where d.id = p_dossier), 0)
       + coalesce((select char_length(pasted_material) from public.idea_dossiers where id = p_dossier), 0)
  else 0 end
$$;

-- The curator's duplicate finder answers curators, admins and the server only.
create or replace function public.event_dedup_candidates(p_event uuid)
returns table (candidate_id uuid, similarity real, km double precision, days_apart integer)
language sql stable security definer set search_path = public as $$
  select e2.id,
         similarity(e1.name_key, e2.name_key) as similarity,
         public.distance_km(e1.lat, e1.lng, e2.lat, e2.lng) as km,
         abs(e1.event_date - e2.event_date) as days_apart
  from public.events e1
  join public.events e2 on e2.id <> e1.id
  where e1.id = p_event
    and (public.is_curator() or public.caller_is_server())
    and similarity(e1.name_key, e2.name_key) > 0.6
    and (e1.city = e2.city or coalesce(public.distance_km(e1.lat, e1.lng, e2.lat, e2.lng), 0) < 25)
    and (e1.event_date is null or e2.event_date is null or abs(e1.event_date - e2.event_date) <= 60)
  order by similarity desc
$$;

-- Catalogue maintenance answers curators, admins and the server only.
create or replace function public.expire_past_events() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then raise exception 'permission denied for expire_past_events' using errcode = 'insufficient_privilege'; end if;
  with gone as (update public.events set expired = true, expired_at = now()
    where not expired and event_date is not null and event_date < (now() at time zone 'utc')::date - 30 returning id)
  select count(*) into n from gone;
  return n;
end $$;

create or replace function public.mark_stale_calls() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then raise exception 'permission denied for mark_stale_calls' using errcode = 'insufficient_privilege'; end if;
  with s as (update public.events set application_status = 'stale'
    where not expired and application_status = 'open' and application_deadline >= (now() at time zone 'utc')::date
      and coalesce(last_verified_at, status_seen_at, created_at) < now() - interval '14 days' returning id)
  select count(*) into n from s;
  return n;
end $$;

-- ensure_allowance_row is called inside other server functions and by the new-user trigger. Asked directly
-- for somebody else's id, it now does nothing.
create or replace function public.ensure_allowance_row(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  m public.memberships%rowtype;
  d record;
  ps date := date_trunc('month', now() at time zone 'utc')::date;
begin
  if not public.caller_may_act_for(p_user) then return; end if;
  select * into m from public.memberships where user_id = p_user;
  select * into d from public.allowance_defaults(m.plan, coalesce(m.trial_ends_at > now(), false));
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

-- ---------------------------------------------------------------
-- 4. Grants. Server-only functions lose every member and visitor grant. Member functions lose the
--    anonymous grant.
-- ---------------------------------------------------------------
-- server only (the app calls these with the service role)
revoke execute on function public.claim_founding_seat(uuid) from public, anon, authenticated;
revoke execute on function public.founding_seat_paid(uuid) from public, anon, authenticated;
revoke execute on function public.release_founding_hold(uuid, text) from public, anon, authenticated;
revoke execute on function public.rate_limit_hit(text, text, integer, integer) from public, anon, authenticated;
revoke execute on function public.credits_settled_this_month(uuid) from public, anon, authenticated;
revoke execute on function public.mark_follow_ups_due() from public, anon, authenticated;
grant execute on function public.claim_founding_seat(uuid), public.founding_seat_paid(uuid), public.release_founding_hold(uuid, text),
  public.rate_limit_hit(text, text, integer, integer), public.credits_settled_this_month(uuid),
  public.mark_follow_ups_due() to service_role;

-- members only, and each one checks the caller
revoke execute on function public.caller_may_act_for(uuid) from public, anon;
revoke execute on function public.caller_is_server() from public, anon;
revoke execute on function public.event_dedup_candidates(uuid) from public, anon;
revoke execute on function public.expire_past_events() from public, anon;
revoke execute on function public.mark_stale_calls() from public, anon;
revoke execute on function public.is_trial_active(uuid) from public, anon;
revoke execute on function public.has_member_access(uuid) from public, anon;
revoke execute on function public.trial_limit_check(uuid, text) from public, anon;
revoke execute on function public.ready_applications_sent(uuid) from public, anon;
revoke execute on function public.ready_applications_detail(uuid) from public, anon;
revoke execute on function public.dossier_char_count(uuid) from public, anon;
revoke execute on function public.ensure_allowance_row(uuid) from public, anon;
revoke execute on function public.next_outline_version(uuid) from public, anon;
revoke execute on function public.next_pitch_pack_version(uuid) from public, anon;
revoke execute on function public.next_script_version(uuid) from public, anon;
grant execute on function public.caller_may_act_for(uuid), public.caller_is_server(), public.event_dedup_candidates(uuid),
  public.expire_past_events(), public.mark_stale_calls(), public.is_trial_active(uuid), public.has_member_access(uuid),
  public.trial_limit_check(uuid, text), public.ready_applications_sent(uuid), public.ready_applications_detail(uuid),
  public.dossier_char_count(uuid), public.ensure_allowance_row(uuid), public.next_outline_version(uuid),
  public.next_pitch_pack_version(uuid), public.next_script_version(uuid) to authenticated, service_role;

-- the calendar feed is keyed by the member's private token; the app reads it on the server, so visitors lose the direct grant
revoke execute on function public.calendar_feed(text) from public, anon;
grant execute on function public.calendar_feed(text) to authenticated, service_role;

-- the seat counter stays public on purpose
grant execute on function public.founding_seats_remaining() to anon, authenticated, service_role;

-- New functions: Postgres opens every new function to everyone by default. The database test suite now fails
-- if a function that runs with the owner's rights and has no caller check is open to visitors or members,
-- so each later migration has to check the caller or revoke the grant.

-- ---------------------------------------------------------------
-- 4b. One member record cannot hold more than 512 KB. Members write their own rows straight to the
--     database, so without this a single row could store unlimited text. A long script is about 40 KB.
-- ---------------------------------------------------------------
create or replace function public.enforce_row_size() returns trigger
language plpgsql as $$
begin
  if pg_column_size(new) > 524288 then
    raise exception 'ROW_TOO_LARGE: that is more text than one record can hold' using errcode = 'check_violation';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'profiles','consents','talks','idea_dossiers','ideas','idea_expansions','writing_samples',
    'prior_stages','event_watches','target_list','pitch_packs','pitch_variants','applications','idea_briefs',
    'outlines','outline_versions','scripts','script_versions','claims','beats','beat_progress','timed_runs',
    'runs','rehearsal_plans','live_audience_logs','launch_plans','clip_plans','press_kits','outcomes','event_reports'
  ] loop
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.enforce_row_size()', t || '_row_size', t);
  end loop;
end $$;

-- ---------------------------------------------------------------
-- 5. The public Idea Test is off until its page is built and the owner switches it on in Admin, AI settings.
-- ---------------------------------------------------------------
insert into public.feature_flags (key, enabled, note) values
  ('public_idea_test', false, 'Public Idea Test endpoint. Off until the public page exists; rate limited when on.')
on conflict (key) do nothing;
