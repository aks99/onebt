-- ---------------------------------------------------------------
-- 0024: one payable plan checkout per member (Codex audit C1)
--
-- Before this, two checkout requests for one member could both create a Stripe session, and an earlier
-- session could be marked released while it was still payable. The member could pay twice.
--
-- Now:
--   * a member has at most one unresolved reservation (unique index), so the database, not the timing
--     of two requests, decides who may talk to Stripe;
--   * a request claims a "pending:<uuid>" reservation BEFORE it creates the Stripe session, then swaps
--     the real session id in. The checkout address is only handed to the member after that swap succeeds;
--   * an earlier reservation is only marked released by the request that replaces it, and the app only
--     asks for that after Stripe has confirmed the earlier session is expired;
--   * when a checkout is paid, settle_plan_checkout decides under a per-member lock whether it is the
--     member's plan or a second payment ("duplicate"), which the webhook cancels and refunds.
-- ---------------------------------------------------------------

alter table public.founding_seat_reservations add column if not exists subscription_id text;
alter table public.founding_seat_reservations drop constraint if exists founding_seat_reservations_resolution_check;
alter table public.founding_seat_reservations add constraint founding_seat_reservations_resolution_check
  check (resolution in ('paid', 'expired', 'released', 'superseded', 'duplicate'));

-- Existing rows. A Stripe session lives 30 minutes, so anything older than 45 minutes is closed.
update public.founding_seat_reservations set resolution = 'expired', resolved_at = now()
  where resolution is null and created_at < now() - interval '45 minutes';
-- Younger doubles left by the old race: keep the newest. The older ones cannot be confirmed closed from
-- SQL, so they are labelled superseded (not released). If one is still paid, settle_plan_checkout handles it.
update public.founding_seat_reservations r set resolution = 'superseded', resolved_at = now()
  where r.resolution is null and exists (
    select 1 from public.founding_seat_reservations n
    where n.user_id = r.user_id and n.resolution is null
      and (n.created_at, n.checkout_session_id) > (r.created_at, r.checkout_session_id));
create unique index if not exists founding_seat_reservations_one_open
  on public.founding_seat_reservations (user_id) where resolution is null;
create index if not exists founding_seat_reservations_subscription
  on public.founding_seat_reservations (subscription_id) where subscription_id is not null;

-- Claims the member's single open reservation. Returns the pending token, or null when another checkout
-- for this member is still unresolved (the caller must not create a Stripe session then).
--   p_replace: the reservation this request has dealt with. A real session id must already be confirmed
--   expired at Stripe by the caller. A pending token can only be taken over once it is 2 minutes old
--   (its request died); a session that request may still create is refused by record_plan_checkout.
create or replace function public.claim_plan_checkout(p_user uuid, p_replace text default null)
returns text language plpgsql security definer set search_path = public as $$
declare token text;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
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

-- Swaps the Stripe session id into the pending reservation. False means the claim is gone (taken over
-- or resolved); the caller must then expire the session it created and never hand out its address.
create or replace function public.record_plan_checkout(p_user uuid, p_token text, p_session text, p_tier public.plan_kind, p_seat_held boolean)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_token not like 'pending:%' or p_session like 'pending:%' then raise exception 'invalid checkout token' using errcode = 'check_violation'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  update public.founding_seat_reservations set checkout_session_id = p_session, claimed_tier = p_tier, seat_held = p_seat_held
    where checkout_session_id = p_token and user_id = p_user and resolution is null;
  if not found then return false; end if;
  if p_tier = 'founding' then
    update public.founding_seat_holds set checkout_session_id = p_session where user_id = p_user;
  end if;
  return true;
end $$;

-- Gives a pending claim back when no session was created. True when the claim was still this request's.
create or replace function public.abandon_plan_checkout(p_user uuid, p_token text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  delete from public.founding_seat_reservations
    where checkout_session_id = p_token and user_id = p_user and resolution is null and checkout_session_id like 'pending:%';
  return found;
end $$;

-- A paid plan checkout. Returns 'paid' when this checkout is the member's plan, or 'duplicate' when
-- another checkout of the same member was paid while this one existed. Safe to call again for the
-- same session (a webhook retry gets the first answer). A paid session with no reservation row
-- (never recorded) is written down here so a later one is judged against it.
create or replace function public.settle_plan_checkout(p_user uuid, p_session text, p_created timestamptz, p_tier public.plan_kind, p_subscription text)
returns text language plpgsql security definer set search_path = public as $$
declare r public.founding_seat_reservations%rowtype; has_row boolean; since timestamptz; verdict text;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into r from public.founding_seat_reservations where checkout_session_id = p_session for update;
  has_row := found;
  if has_row and r.resolution in ('paid', 'duplicate') then return r.resolution; end if;
  since := case when has_row then r.created_at else coalesce(p_created, now()) end;
  verdict := case when exists (
      select 1 from public.founding_seat_reservations o
      where o.user_id = p_user and o.checkout_session_id <> p_session and o.resolution = 'paid' and o.resolved_at >= since)
    then 'duplicate' else 'paid' end;
  if has_row then
    update public.founding_seat_reservations set resolution = verdict, resolved_at = now(), subscription_id = coalesce(p_subscription, subscription_id)
      where checkout_session_id = p_session;
  else
    insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, created_at, resolved_at, resolution, subscription_id)
      values (p_session, p_user, p_tier, since, now(), verdict, p_subscription);
  end if;
  return verdict;
end $$;

revoke all on function public.claim_plan_checkout(uuid, text), public.record_plan_checkout(uuid, text, text, public.plan_kind, boolean),
  public.abandon_plan_checkout(uuid, text), public.settle_plan_checkout(uuid, text, timestamptz, public.plan_kind, text) from public, anon, authenticated;
grant execute on function public.claim_plan_checkout(uuid, text), public.record_plan_checkout(uuid, text, text, public.plan_kind, boolean),
  public.abandon_plan_checkout(uuid, text), public.settle_plan_checkout(uuid, text, timestamptz, public.plan_kind, text) to service_role;

-- Ends a member's plan as of a known moment (Codex re-audit B2). Used when a refunded duplicate checkout
-- had written its own plan values and the subscription that was kept has since ended: the member returns
-- to Spark, the founding price flag is set outright (the webhook applies the 30-day rule, 10.10, to the
-- kept subscription) and the end date is the kept subscription's, so the 30-day window is not restarted.
create or replace function public.end_plan_as_of(p_user uuid, p_founding boolean, p_ended_at timestamptz) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  update public.memberships set plan = 'spark', billing_period = null, founding_price = coalesce(p_founding, false),
    plan_ends_at = least(coalesce(p_ended_at, now()), now()), updated_at = now()
  where user_id = p_user;
  perform public.ensure_allowance_row(p_user);
end $$;
revoke all on function public.end_plan_as_of(uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.end_plan_as_of(uuid, boolean, timestamptz) to service_role;
