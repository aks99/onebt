-- 0037: Fable 5.2 full audit. The database part of M1, M2, M5, M7, L4 and L5. Re-runnable, like 0032 to 0036.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters
-- and return type. The one read it takes away is the anonymous select on public_open_calls, so between this
-- migration and the new app the /open-calls page keeps serving its last good copy (it is regenerated hourly, and a
-- failed read never replaces a stored page). Nothing in an earlier migration is edited.
--
--   M1   a visitor who is not logged in reads three open calls, not the whole list
--   M2   m.youtube.com links count as the official video
--   M5   a paused subscription is mirrored into the membership, and a pause can be taken once a year
--   M7   claims no longer carry the claimant's own domain as the event's official one
--   L4   event reports need an active account and are capped at ten a day per member
--   L5   merging duplicate events keeps the readiness of the applications it moves

-- ===================================================================================================
-- M1. Open calls for visitors
-- ===================================================================================================

-- The view lists every verified open call and was readable with the public key, so the limit of three existed only in
-- the page's own query. The page now calls the function below, which cannot return more than three rows.
revoke all on public.public_open_calls from public, anon;

create or replace function public.public_open_calls_preview()
returns table (id uuid, name text, city text, country_code char(2), theme text, event_date date,
  application_status public.call_status, last_verified_at timestamptz)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.city, c.country_code, c.theme, c.event_date, c.application_status, c.last_verified_at
  from public.public_open_calls c
  order by c.event_date asc nulls last, c.id
  limit 3
$$;
revoke all on function public.public_open_calls_preview() from public, anon, authenticated;
grant execute on function public.public_open_calls_preview() to anon, authenticated, service_role;

-- ===================================================================================================
-- M2. Official talk links
-- ===================================================================================================

-- As in 0014, and the address a phone gives for a YouTube video. The same rule is OFFICIAL_URL in the app
-- (lib/amplify/rules.ts).
create or replace function public.is_official_talk_url(p text) returns boolean
language sql immutable set search_path = public as $$
  select p is not null and p ~* '^https://((www\.|m\.)?youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{6,}|(www\.)?youtu\.be/[A-Za-z0-9_-]{6,}|(www\.)?ted\.com/talks/[A-Za-z0-9_-]+)'
$$;

-- ===================================================================================================
-- M5. Pausing a subscription
-- ===================================================================================================

-- Stripe holds the pause (pause_collection with the day it ends). The app reads the subscription from Stripe and
-- stores what it read, so the pause travels with the subscription:
--   subscriptions.paused_until     the end of the pause Stripe reports, null when it is not paused
--   memberships.paused_until       the same for the subscription that carries the plan. has_member_access reads it (0031)
--   memberships.last_paused_at     when the last pause began. "Once a year" is measured from it
--   memberships.pause_claimed_at   a pause request that is being put through at Stripe right now
alter table public.subscriptions add column if not exists paused_until timestamptz;
alter table public.memberships
  add column if not exists last_paused_at timestamptz,
  add column if not exists pause_claimed_at timestamptz;

-- As in 0032, with the pause. A snapshot that says nothing about a pause (the app before this migration) leaves the
-- stored one alone.
create or replace function public.upsert_subscription_event(p_subscription jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; n integer;
begin
  s := jsonb_populate_record(null::public.subscriptions, p_subscription);
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || s.user_id::text, 0));
  if exists (select 1 from public.founding_seat_reservations where subscription_id = s.id and resolution = 'duplicate')
    then return false; end if;
  insert into public.subscriptions (id, user_id, stripe_customer_id, status, plan, billing_period, founding_price,
      price_id, amount_cents, current_period_end, cancel_at, canceled_at, last_event_created, observed_at, paid_through, paused_until)
    values (s.id, s.user_id, s.stripe_customer_id, s.status, s.plan, s.billing_period, coalesce(s.founding_price, false),
      s.price_id, s.amount_cents, s.current_period_end, s.cancel_at, s.canceled_at, s.last_event_created, s.observed_at,
      case when s.status in ('active', 'trialing') then s.current_period_end end, s.paused_until)
  on conflict (id) do update set
    user_id = excluded.user_id, stripe_customer_id = excluded.stripe_customer_id, status = excluded.status,
    plan = excluded.plan, billing_period = excluded.billing_period, founding_price = excluded.founding_price,
    price_id = excluded.price_id, amount_cents = excluded.amount_cents,
    current_period_end = excluded.current_period_end, cancel_at = excluded.cancel_at, canceled_at = excluded.canceled_at,
    last_event_created = greatest(public.subscriptions.last_event_created, excluded.last_event_created),
    observed_at = excluded.observed_at,
    paid_through = coalesce(excluded.paid_through, public.subscriptions.paid_through),
    paused_until = case when p_subscription ? 'paused_until' then excluded.paused_until else public.subscriptions.paused_until end,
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
revoke all on function public.upsert_subscription_event(jsonb) from public, anon, authenticated;
grant execute on function public.upsert_subscription_event(jsonb) to service_role;

-- As in 0008, without "paused_until = null". It runs on every event of a running subscription, so any event that came
-- during a pause would have ended the pause here. The trigger below is what sets and clears it now.
create or replace function public.apply_paid_plan(p_user uuid, p_plan public.plan_kind, p_period public.billing_period, p_founding boolean, p_period_end timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.memberships set
    plan = p_plan,
    billing_period = p_period,
    founding_price = p_founding,
    plan_started_at = coalesce(plan_started_at, now()),
    plan_ends_at = p_period_end,
    updated_at = now()
  where user_id = p_user;
  perform public.ensure_allowance_row(p_user);
end $$;
revoke all on function public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz) to service_role;

-- The membership follows the pause of the subscription that carries the plan, in the transaction that stores the
-- subscription. A subscription retired as a duplicate, an extra one beside the plan's own, or an old one after a newer
-- checkout changes nothing. A pause ends with its subscription.
-- However a pause began (the Plan page, or a person in the Stripe dashboard), its start is written down once.
create or replace function public.mirror_subscription_pause() returns trigger
language plpgsql security definer set search_path = public as $$
declare until_at timestamptz;
begin
  if not public.is_projected_subscription(new.user_id, new.id) then return null; end if;
  if new.status in ('active', 'trialing', 'past_due') then
    if exists (select 1 from public.overlapping_plan_subscriptions(new.user_id) as extra(id) where extra.id = new.id) then return null; end if;
    until_at := new.paused_until;
  elsif new.status in ('canceled', 'unpaid', 'incomplete_expired') then
    if exists (select 1 from public.subscriptions s where s.user_id = new.user_id and s.id <> new.id and s.status in ('active', 'trialing', 'past_due')
      and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate')) then return null; end if;
    until_at := null;
  else
    return null;
  end if;
  update public.memberships m set
    last_paused_at = case when until_at > now() and (m.paused_until is null or m.paused_until <= now()) then now() else m.last_paused_at end,
    pause_claimed_at = case when until_at is not null then null else m.pause_claimed_at end,
    paused_until = until_at
  where m.user_id = new.user_id and m.paused_until is distinct from until_at;
  return null;
end $$;
revoke all on function public.mirror_subscription_pause() from public, anon, authenticated;
drop trigger if exists subscriptions_mirror_pause on public.subscriptions;
create trigger subscriptions_mirror_pause after insert or update on public.subscriptions
for each row execute function public.mirror_subscription_pause();

-- Asks for the member's pause, before Stripe is called. Decided under the member's plan lock, so two requests at the
-- same moment cannot both go ahead. The rule: up to three months, once in 365 days, counted from the start of the
-- last pause. Nothing is used up here: the year starts when Stripe reports the pause (the trigger above). The claim
-- only keeps a second request out while the first is at Stripe, and stops counting after two minutes.
--   {"status": "ok"}                              go ahead at Stripe
--   {"status": "NOT_ACTIVE" | "ENDING" | "ALREADY_PAUSED" | "PAUSE_IN_PROGRESS" | "INVALID_LENGTH"}
--   {"status": "PAUSE_LIMIT", "next_at": when the next pause can start}
create or replace function public.claim_subscription_pause(p_user uuid, p_subscription text, p_resumes_at timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.memberships%rowtype; s public.subscriptions%rowtype;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  -- An hour of slack: the app works the date out just before it asks.
  if p_resumes_at is null or p_resumes_at <= now() or p_resumes_at > now() + interval '3 months' + interval '1 hour' then
    return jsonb_build_object('status', 'INVALID_LENGTH');
  end if;
  select * into m from public.memberships where user_id = p_user for update;
  select * into s from public.subscriptions where id = p_subscription and user_id = p_user;
  if m.user_id is null or s.id is null or s.status not in ('active', 'trialing') or not public.has_paid_plan(p_user)
    or not public.is_projected_subscription(p_user, s.id)
    or exists (select 1 from public.overlapping_plan_subscriptions(p_user) as extra(id) where extra.id = s.id) then
    return jsonb_build_object('status', 'NOT_ACTIVE');
  end if;
  if s.cancel_at is not null then return jsonb_build_object('status', 'ENDING'); end if;
  if m.paused_until > now() then return jsonb_build_object('status', 'ALREADY_PAUSED'); end if;
  if m.last_paused_at > now() - interval '365 days' then
    return jsonb_build_object('status', 'PAUSE_LIMIT', 'next_at', m.last_paused_at + interval '365 days');
  end if;
  if m.pause_claimed_at > now() - interval '2 minutes' then return jsonb_build_object('status', 'PAUSE_IN_PROGRESS'); end if;
  update public.memberships set pause_claimed_at = now() where user_id = p_user;
  return jsonb_build_object('status', 'ok');
end $$;

-- Stripe did not take the pause: the member can ask again at once.
create or replace function public.release_pause_claim(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  update public.memberships set pause_claimed_at = null where user_id = p_user and pause_claimed_at is not null;
end $$;
revoke all on function public.claim_subscription_pause(uuid, text, timestamptz), public.release_pause_claim(uuid) from public, anon, authenticated;
grant execute on function public.claim_subscription_pause(uuid, text, timestamptz), public.release_pause_claim(uuid) to service_role;

-- ===================================================================================================
-- M7. Organizer claims
-- ===================================================================================================

-- official_domain held the claimant's own email domain. On a claim that did not match, that is never the event's
-- domain, so a claim still waiting for a decision is put right. New claims get the event's own domain from the app.
update public.organizer_claims set official_domain = null
where status = 'pending' and not domain_matches_event and official_domain is not null
  and lower(official_domain) = lower(split_part(claimant_email::text, '@', 2));

-- ===================================================================================================
-- L4. Event reports
-- ===================================================================================================

create index if not exists event_reports_user_created_idx on public.event_reports (user_id, created_at desc);

create or replace function public.report_event(p_event uuid, p_kind public.report_kind, p_url text default null, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid := auth.uid(); id uuid;
begin
  if v is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if not public.account_is_active() then raise exception 'active account required' using errcode = 'insufficient_privilege'; end if;
  -- One report of a member at a time, so reports sent together are all counted.
  perform pg_advisory_xact_lock(hashtextextended('event_report:' || v::text, 0));
  if (select count(*) from public.event_reports r where r.user_id = v and r.created_at > now() - interval '24 hours') >= 10 then
    raise exception 'REPORT_RATE_LIMIT: ten reports in 24 hours' using errcode = 'check_violation';
  end if;
  insert into public.event_reports (event_id, user_id, kind, url, note) values (p_event, v, p_kind, left(p_url, 500), left(p_note, 1000)) returning event_reports.id into id;
  return id;
end $$;
revoke all on function public.report_event(uuid, public.report_kind, text, text) from public, anon;
grant execute on function public.report_event(uuid, public.report_kind, text, text) to authenticated, service_role;

-- Members file reports only through report_event. The update policy goes with the insert policy: it let a member move
-- created_at of their own reports back, out of the 24 hours the cap counts. Members still read and delete their own,
-- and curators keep full access (event_reports_curator, 0007).
drop policy if exists event_reports_own_insert on public.event_reports;
drop policy if exists event_reports_own_update on public.event_reports;

-- ===================================================================================================
-- L5. Merging duplicate events
-- ===================================================================================================

-- As in 0010. The kept event is the same event under another row, so the applications it takes over keep their
-- readiness: the move is announced to applications_gate_reset for the length of that one update.
create or replace function public.merge_events(p_keep uuid, p_dup uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_curator() then raise exception 'permission denied'; end if;
  if p_keep = p_dup then raise exception 'SAME_EVENT'; end if;
  update public.event_watches w set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.event_watches x where x.user_id = w.user_id and x.event_id = p_keep);
  delete from public.event_watches where event_id = p_dup;
  update public.target_list t set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.target_list x where x.user_id = t.user_id and x.event_id = p_keep);
  delete from public.target_list where event_id = p_dup;
  perform set_config('app.merging_events', 'on', true);
  update public.applications a set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.applications x where x.user_id = a.user_id and x.event_id = p_keep and x.cycle_year = a.cycle_year);
  perform set_config('app.merging_events', 'off', true);
  update public.application_calls set event_id = p_keep where event_id = p_dup;
  update public.event_topics et set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.event_topics x where x.event_id = p_keep and x.tag = et.tag);
  delete from public.event_topics where event_id = p_dup;
  update public.events set expired = true, expired_at = now(), needs_review = false where id = p_dup;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'curator', 'event.merge', 'event', p_keep::text, jsonb_build_object('duplicate', p_dup));
end $$;
revoke all on function public.merge_events(uuid, uuid) from public, anon;
grant execute on function public.merge_events(uuid, uuid) to authenticated, service_role;

-- As in 0033, except that a merge of duplicate events is not a change of event. Changed answers still reset it.
create or replace function public.reset_readiness_when_event_changes() returns trigger
language plpgsql set search_path = public as $$
declare
  unsent boolean := old.status in ('planned', 'researching', 'drafting', 'ready');
  merging boolean := coalesce(current_setting('app.merging_events', true), '') = 'on';
begin
  if new.answers is distinct from old.answers
    or (unsent and not merging and (new.event_id, new.event_name_manual) is distinct from (old.event_id, old.event_name_manual)) then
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
