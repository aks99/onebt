-- 0035: Loop 3, Codex recheck of 0034. Batch 1 (billing and Stripe refunds), then Batch 2 (AI metering, Write,
-- reminders, clip plans). Re-runnable, like 0032 to 0034.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters
-- and return type; what is new has a new name or a longer parameter list. Nothing in an earlier migration is edited.
--
--   High 4     the state of a refund only moves forward: an old "succeeded" cannot replace a newer "failed"
--   High 5     an overlap is not written down as refunded while its refund is pending or failed
--   High 1     a retirement that turns out to be unsafe (the kept subscription ended) can be taken back
--   Medium 2   "the member was told" is recorded after the telling, not before
--   Medium 7   an older reading of Stripe's refund list cannot replace a newer one
--
-- Batch 2 (second half of this file):
--   High 6     two requests for the same AI result are never both charged: the claim on an action has an owner,
--              and the finish step charges only the owner, and only while no result is saved under the key
--   High 7     a saved result that has expired (or was blocked) is replaced by the new one, not kept in its way
--   High 8     a reservation is charged by its lease only when the result it delivered can still be picked up
--   Medium 3   the app can ask what became of a finish step whose answer was lost, and is told the real charge
--   Medium 5   finalizing an outline locks the version first and changes nothing when the version is gone
--   Medium 6   re-running a fact-check locks the claims and looks at each claim again as it deletes it
--   Medium 8   a reminder claim has an owner; only the owner ends it
--   Medium 9   one clip plan per talk is checked again under a table lock

-- ===================================================================================================
-- Refund of a retired payment: state, order and announcement (High 4, Medium 2)
-- ===================================================================================================

-- refund_created_at   when Stripe created the refund on record. Refunds of one payment are attempts made one after
--                     another, so this says which of two refunds is the newer attempt.
-- refund_past_ids     earlier attempts that a newer one has replaced. News about them changes nothing any more.
-- refund_tell_claim   the webhook event that is telling the member about the refund right now, and since when.
alter table public.founding_seat_reservations
  add column if not exists refund_created_at timestamptz,
  add column if not exists refund_past_ids text[] not null default '{}',
  add column if not exists refund_tell_claim text,
  add column if not exists refund_tell_claimed_at timestamptz;

-- One step of a refund's life, shared by the two functions below. The row is found by its checkout session (or
-- 'sub:<id>' for an overlapping subscription), or by the refund's id when the session is not known. Null when
-- there is no such row.
--
-- What is stale, and so changes nothing (High 4):
--   * for the refund on record, a state behind the one stored. A refund goes pending, succeeded, failed and never
--     back: a late "succeeded" does not undo "failed", a late "pending" undoes neither;
--   * anything about an attempt that a newer attempt has replaced;
--   * anything about a refund Stripe created before the one on record (an older attempt);
--   * when the ages are not known (a caller of the three-parameter function, or a row from before this migration),
--     the failure of a refund other than the one on record, as in 0034.
-- A refund that is newer than the one on record replaces it, and the replaced one is remembered as past.
--
--   announce: the caller is the one to tell the member that the refund succeeded.
--     p_tell_now (the 0034 contract): true once, and "told" is stored in the same step.
--     otherwise (Medium 2): true until confirm_duplicate_refund_told is called, for one event at a time. The event
--     named by p_claim holds the telling for 30 minutes; the same event asking again (a redelivery after a failed
--     audit write or notice) is given it again at once, any other event is not, so a member is not told twice.
--   reopened: a refund that was pending or succeeded is now recorded as failed.
--   applied: false when the news was stale.
create or replace function public.duplicate_refund_step(p_session text, p_refund text, p_status text,
  p_refund_created timestamptz, p_claim text, p_tell_now boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.founding_seat_reservations%rowtype;
  states constant text[] := array['pending', 'succeeded', 'failed'];
  stale boolean := false;
  replaces boolean := false;
  tell boolean := false;
  reopened boolean := false;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_status is null or not (p_status = any(states)) then
    raise exception 'INVALID_REFUND_STATUS' using errcode = 'invalid_parameter_value';
  end if;
  select * into r from public.founding_seat_reservations
    where resolution = 'duplicate'
      and ((p_session is not null and checkout_session_id = p_session)
        or (p_session is null and p_refund is not null and refund_id = p_refund))
    order by resolved_at desc nulls last, checkout_session_id limit 1 for update;
  if not found then return null; end if;

  if p_refund is not null and r.refund_id is not null and p_refund <> r.refund_id then
    if p_refund = any(r.refund_past_ids) then
      stale := true;
    elsif p_refund_created is not null and r.refund_created_at is not null and p_refund_created <> r.refund_created_at then
      stale := p_refund_created < r.refund_created_at;
    else
      stale := p_status = 'failed';
    end if;
    replaces := not stale;
    if stale and not (p_refund = any(r.refund_past_ids)) then
      update public.founding_seat_reservations set refund_past_ids = array_append(refund_past_ids, p_refund)
        where checkout_session_id = r.checkout_session_id returning * into r;
    end if;
  elsif p_refund is not null and r.refund_id is not null then
    stale := coalesce(array_position(states, p_status) < array_position(states, r.refund_status), false);
  else
    -- No refund id on one side: only the 0034 rule applies. (Not "=": with no state stored yet that would be null.)
    stale := p_status = 'pending' and r.refund_status is not distinct from 'succeeded';
  end if;

  if not stale then
    reopened := p_status = 'failed' and r.refund_status is distinct from 'failed';
    if p_status = 'succeeded' and r.refund_told_at is null then
      tell := coalesce(p_tell_now, false) or p_claim is null or r.refund_tell_claim is null
        or r.refund_tell_claim = p_claim or r.refund_tell_claimed_at is null
        or r.refund_tell_claimed_at < now() - interval '30 minutes';
    end if;
    update public.founding_seat_reservations set
      refund_past_ids = case when replaces and not (r.refund_id = any(refund_past_ids)) then array_append(refund_past_ids, r.refund_id) else refund_past_ids end,
      refund_id = coalesce(p_refund, refund_id),
      refund_created_at = case when p_refund is null then refund_created_at when replaces then p_refund_created
        else coalesce(p_refund_created, refund_created_at) end,
      refund_status = p_status,
      refund_told_at = case when tell and coalesce(p_tell_now, false) then now() else refund_told_at end,
      refund_tell_claim = case when p_status <> 'succeeded' then null when tell and not coalesce(p_tell_now, false) then p_claim else refund_tell_claim end,
      refund_tell_claimed_at = case when p_status <> 'succeeded' then null when tell and not coalesce(p_tell_now, false) and p_claim is not null then now() else refund_tell_claimed_at end,
      refund_reason = case when p_status <> 'succeeded' and refund_reason = 'overlapping_plan_refunded' then 'overlapping_plan' else refund_reason end
    where checkout_session_id = r.checkout_session_id returning * into r;
  end if;
  return jsonb_build_object('session', r.checkout_session_id, 'user_id', r.user_id, 'subscription_id', r.subscription_id,
    'refund_reason', r.refund_reason, 'refund_status', r.refund_status, 'refund_id', r.refund_id,
    'announce', tell, 'reopened', reopened, 'applied', not stale);
end $$;
revoke all on function public.duplicate_refund_step(text, text, text, timestamptz, text, boolean) from public, anon, authenticated;
grant execute on function public.duplicate_refund_step(text, text, text, timestamptz, text, boolean) to service_role;

-- The function the deployed app calls. Same parameters and answer as in 0034, with the order rules above: it knows
-- no refund ages, and stores "told" in the same step as before.
create or replace function public.record_duplicate_refund(p_session text, p_refund text, p_status text) returns jsonb
language sql security definer set search_path = public as $$
  select public.duplicate_refund_step(p_session, p_refund, p_status, null, null, true)
$$;
revoke all on function public.record_duplicate_refund(text, text, text) from public, anon, authenticated;
grant execute on function public.record_duplicate_refund(text, text, text) to service_role;

-- The function the app calls from now on. p_refund_created is when Stripe created the refund; p_claim is the id of
-- the webhook event that is being handled. "announce" does not store that the member was told: the app tells, and
-- then calls confirm_duplicate_refund_told.
create or replace function public.note_duplicate_refund(p_session text, p_refund text, p_status text,
  p_refund_created timestamptz, p_claim text) returns jsonb
language sql security definer set search_path = public as $$
  select public.duplicate_refund_step(p_session, p_refund, p_status, p_refund_created, p_claim, false)
$$;
revoke all on function public.note_duplicate_refund(text, text, text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.note_duplicate_refund(text, text, text, timestamptz, text) to service_role;

-- Medium 2: called after the audit entry is written and the member's notice is sent. Until then every delivery of
-- the event is told to announce. True when this call is the one that stored it.
create or replace function public.confirm_duplicate_refund_told(p_session text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  update public.founding_seat_reservations
    set refund_told_at = now(), refund_tell_claim = null, refund_tell_claimed_at = null
    where checkout_session_id = p_session and resolution = 'duplicate' and refund_told_at is null;
  return found;
end $$;
revoke all on function public.confirm_duplicate_refund_told(text) from public, anon, authenticated;
grant execute on function public.confirm_duplicate_refund_told(text) to service_role;

-- ===================================================================================================
-- Overlapping subscriptions (High 5, High 1)
-- ===================================================================================================

-- High 5: an overlap already written down as refunded whose refund is in fact pending or failed (the failure arrived
-- between "succeeded" and the mark) goes back to being owed, so it is picked up again.
update public.founding_seat_reservations set refund_reason = 'overlapping_plan'
  where resolution = 'duplicate' and refund_reason = 'overlapping_plan_refunded' and refund_status in ('pending', 'failed');

-- As in 0034, with one more rule: the reason is not overwritten blindly. "Refunded" is stored only while the refund
-- on record has not failed and is not pending; otherwise the subscription stays owed and the answer is false. A
-- refund that is confirmed is not put back to owed by a late mark either.
-- False when the subscription is not this member's, is no longer an extra one, or cannot be marked refunded yet.
create or replace function public.mark_subscription_duplicate(p_user uuid, p_subscription text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  tier public.plan_kind;
  d public.founding_seat_reservations%rowtype;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select plan into tier from public.subscriptions where id = p_subscription and user_id = p_user;
  if not found then return false; end if;
  if not exists (select 1 from public.founding_seat_reservations
      where user_id = p_user and subscription_id = p_subscription and resolution = 'duplicate')
    and not exists (select 1 from public.overlapping_plan_subscriptions(p_user) as extra(id) where extra.id = p_subscription) then
    return false;
  end if;
  select * into d from public.founding_seat_reservations where checkout_session_id = 'sub:' || p_subscription for update;
  if not found then
    insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason)
    values ('sub:' || p_subscription, p_user, tier, now(), 'duplicate', p_subscription, p_reason);
    return true;
  end if;
  if p_reason = 'overlapping_plan_refunded' and d.refund_status in ('pending', 'failed') then
    update public.founding_seat_reservations set resolution = 'duplicate', refund_reason = 'overlapping_plan'
      where checkout_session_id = d.checkout_session_id;
    return false;
  end if;
  update public.founding_seat_reservations set resolution = 'duplicate',
    refund_reason = case
      when p_reason = 'overlapping_plan' and refund_reason = 'overlapping_plan_refunded' and refund_status = 'succeeded' then refund_reason
      else coalesce(p_reason, refund_reason) end
    where checkout_session_id = d.checkout_session_id;
  return true;
end $$;
revoke all on function public.mark_subscription_duplicate(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_subscription_duplicate(uuid, text, text) to service_role;

-- High 1: takes back the retirement of an overlapping subscription. The app asks Stripe once more, after the mark
-- and before anything is canceled, whether the subscription that is to be kept is still running. When it is not,
-- the marked subscription is the member's last one and must go on carrying the plan. Only a mark that nothing has
-- been done about yet is taken back: once a refund exists the money is on its way, and a person decides.
create or replace function public.release_subscription_duplicate(p_user uuid, p_subscription text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  delete from public.founding_seat_reservations
    where checkout_session_id = 'sub:' || p_subscription and user_id = p_user and resolution = 'duplicate'
      and refund_reason = 'overlapping_plan' and refund_id is null and refund_status is null;
  return found;
end $$;
revoke all on function public.release_subscription_duplicate(uuid, text) from public, anon, authenticated;
grant execute on function public.release_subscription_duplicate(uuid, text) to service_role;

-- ===================================================================================================
-- Dated refunds of a payment (Medium 7)
-- ===================================================================================================

-- When Stripe's list of a payment's refunds was last read for the list that is booked. The app reads the list
-- before it takes the database lock, so two readings can arrive in either order. Kept apart from
-- stripe_payment_refunds, whose row goes when nothing is refunded.
create table if not exists public.stripe_refund_snapshots (
  object_id text primary key,
  listed_at timestamptz not null
);
alter table public.stripe_refund_snapshots enable row level security;
revoke all on public.stripe_refund_snapshots from public, anon, authenticated;
grant select on public.stripe_refund_snapshots to service_role;

-- As the 0034 function, with the moment the list was read. A list read before the one already booked is an older
-- picture of the payment: it is dropped whole, so it can neither remove a refund the newer list has nor bring back
-- one that has failed since. True when the list was booked, false when it was older.
-- p_listed_at null (the three-parameter function below, which the deployed app calls) keeps the 0034 behaviour: the
-- list is booked as it arrives, and what is known about the order of readings is left as it is.
create or replace function public.record_payment_refunds(p_invoice text, p_payment_intent text, p_refunds jsonb, p_listed_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  payment_key text := coalesce(p_payment_intent, p_invoice);
  total bigint;
  first_at timestamptz;
  booked_at timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if payment_key is null then return false; end if;
  if p_refunds is null or jsonb_typeof(p_refunds) <> 'array' or exists (
    select 1 from jsonb_array_elements(p_refunds) e
    where nullif(e->>'id', '') is null or jsonb_typeof(e->'amount') is distinct from 'number' or nullif(e->>'refunded_at', '') is null
  ) then
    raise exception 'INVALID_REFUNDS' using errcode = 'invalid_parameter_value';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));

  if p_listed_at is not null then
    select listed_at into booked_at from public.stripe_refund_snapshots where object_id = payment_key;
    if booked_at is not null and p_listed_at < booked_at then return false; end if;
    insert into public.stripe_refund_snapshots (object_id, listed_at) values (payment_key, p_listed_at)
    on conflict (object_id) do update set listed_at = excluded.listed_at;
  end if;

  select coalesce(sum(amount), 0), min(refunded_at) into total, first_at
  from (select distinct on (e->>'id') (e->>'amount')::integer as amount, (e->>'refunded_at')::timestamptz as refunded_at
    from jsonb_array_elements(p_refunds) e where (e->>'amount')::integer > 0 order by e->>'id') listed;

  delete from public.stripe_refund_flows f
    where f.object_id = payment_key or f.refund_id in (select e->>'id' from jsonb_array_elements(p_refunds) e);
  if total = 0 then
    delete from public.stripe_payment_refunds where object_id = payment_key;
  else
    insert into public.stripe_payment_refunds (object_id, amount_cents, refunded_at, verified)
    values (payment_key, total, first_at, true)
    on conflict (object_id) do update set amount_cents = excluded.amount_cents, refunded_at = excluded.refunded_at, verified = true;
    insert into public.stripe_refund_flows (object_id, refund_id, refunded_at, delta_cents)
    select distinct on (e->>'id') payment_key, e->>'id', (e->>'refunded_at')::timestamptz, (e->>'amount')::integer
    from jsonb_array_elements(p_refunds) e where (e->>'amount')::integer > 0 order by e->>'id';
  end if;
  perform public.reconcile_stripe_payment(p_invoice, p_payment_intent);
  return true;
end $$;
revoke all on function public.record_payment_refunds(text, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.record_payment_refunds(text, text, jsonb, timestamptz) to service_role;

create or replace function public.record_payment_refunds(p_invoice text, p_payment_intent text, p_refunds jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.record_payment_refunds(p_invoice, p_payment_intent, p_refunds, null::timestamptz);
end $$;
revoke all on function public.record_payment_refunds(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_payment_refunds(text, text, jsonb) to service_role;

-- ###################################################################################################
-- Batch 2
-- ###################################################################################################

-- ===================================================================================================
-- AI metering: one charge per result (High 6, High 7, High 8, Medium 3)
-- ===================================================================================================

-- High 6: who holds the claim on an action. A claim older than 10 minutes can be taken over (0019), and the request
-- that held it may still be running. The token says which of the two holds the claim now: the app makes one per
-- request and gives it to the claim, the finish step and the release.
alter table public.ai_action_claims add column if not exists token uuid not null default gen_random_uuid();

-- The claim, with its owner. True when this request holds the claim now: there was none, or the one there was older
-- than 10 minutes and is taken over (its token is replaced, so its old owner can no longer finish or release it).
-- The two-parameter function of 0019 stays for the deployed app; a claim it takes over gets a new token too.
create or replace function public.ai_action_claim(p_user uuid, p_key text, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_token is null then raise exception 'TOKEN_REQUIRED' using errcode = 'invalid_parameter_value'; end if;
  insert into public.ai_action_claims as c (user_id, idempotency_key, claimed_at, token)
  values (p_user, left(p_key, 200), now(), p_token)
  on conflict (user_id, idempotency_key) do update set claimed_at = excluded.claimed_at, token = excluded.token
    where c.claimed_at < now() - interval '10 minutes';
  return found;
end $$;
revoke all on function public.ai_action_claim(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.ai_action_claim(uuid, text, uuid) to service_role;

-- Ends the claim of its owner only. A request whose claim was taken over leaves its successor's claim alone, so a
-- third request cannot start beside the successor. True when the claim was this request's.
create or replace function public.ai_action_release(p_user uuid, p_key text, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  delete from public.ai_action_claims where user_id = p_user and idempotency_key = left(p_key, 200) and token = p_token;
  return found;
end $$;
revoke all on function public.ai_action_release(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.ai_action_release(uuid, text, uuid) to service_role;

-- High 7: a saved result is kept while it can be read, and replaced once it cannot. ai_result_get stops returning a
-- result after two days, and the app does not use a result that was blocked; a row like that must not stand in the
-- way of the new result, or the request that just paid has nothing to pick up and its retry pays again. (0031
-- already replaced an expired row; this states the rule once, with the same cutoff as the read, and adds the blocked
-- rows that were saved before 0033.) A result that can still be read is never overwritten.
create or replace function public.ai_result_put(p_user uuid, p_key text, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ai_results as r (user_id, idempotency_key, result, created_at) values (p_user, left(p_key, 200), p_result, now())
  on conflict (user_id, idempotency_key) do update set result = excluded.result, created_at = excluded.created_at
    where r.created_at <= now() - interval '2 days' or r.result->>'blocking' = 'true';
  if random() < 0.05 then delete from public.ai_results where created_at < now() - interval '2 days'; end if;
end $$;
revoke all on function public.ai_result_put(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.ai_result_put(uuid, text, jsonb) to service_role;

-- High 8: a request that died. Its reservation is charged from here only when the call it delivered is on record
-- (status ok, as before) and the result of that call is saved and can still be picked up. Since 0034 the log entry,
-- the charge and the saved result are written in one step, so a reservation left open with a delivered call comes
-- from the app before it: the call was logged, the step that charges and saves did not get through. A retry of
-- that request finds no saved result and is charged under its own key. Charging the old reservation as well would
-- be a second charge for the same work, so it is given back like any other dead reservation. The note stays
-- 'lease expired': work that outlives its lease and then finishes is still charged by settle_credits.
create or replace function public.recover_credit_leases(p_user uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare expired record; n integer := 0;
begin
  for expired in
    select r.id, (select c.id from public.llm_calls c
        where c.credits_ledger_id = r.id and c.status = 'ok'
          and exists (select 1 from public.ai_results s where s.user_id = r.user_id
            and s.created_at > now() - interval '2 days' and s.result->>'llmCallId' = c.id::text)
        order by c.created_at desc limit 1) as call_id
    from public.credits_ledger r
    where r.user_id = p_user and r.status = 'reserved' and coalesce(r.lease_expires_at, r.created_at + interval '15 minutes') <= clock_timestamp()
    order by r.id for update of r
  loop
    if expired.call_id is null then
      perform public.release_credits(expired.id, 'lease expired');
    else
      update public.credits_ledger set status = 'settled', llm_call_id = coalesce(llm_call_id, expired.call_id), settled_at = now(), note = 'lease expired'
      where id = expired.id;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.recover_credit_leases(uuid) from public, anon, authenticated;

-- High 6: the finish step decides, under the member's lock, whether this call is the one to charge. It is not when
--   superseded   the request no longer holds the claim on the action (p_claim_token is not the token on record):
--                a retry took the claim over after 10 minutes and is the one that delivers. Nothing is saved, so
--                the retry is charged, once.
--   duplicate    another call has already saved a result under this key that can still be read. That call was
--                charged; this one is a second generation of the same result.
--   covered      an earlier attempt of the same action was charged by its lease (before this migration) and the
--                result it delivered was never saved. This retry is the same work: it is saved, not charged again.
--                The ledger keys of one action share everything before ':attempt:'.
-- In each case the reservation is given back whole (credits, allowance, fair use) and the call is logged as
-- delivered and not charged. Otherwise the call is logged, charged and saved as in 0034.
-- Repeating the step for a call that is already logged writes nothing and gives the same answer.
--   call_id   the logged call
--   outcome   'charged', 'free' (nothing to charge, or the reservation was closed before), one of the three above,
--             or 'repeat'
--   charged   the credits this call was charged
--   result    the saved result of the other call, when there is one: the app hands that out, as a retry would get
create or replace function public.finish_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb,
  p_claim_key text, p_claim_token uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  call_id uuid := (p_call->>'id')::uuid;
  cache_key text := left(p_cache_key, 200);
  entry public.credits_ledger%rowtype;
  saved jsonb;
  held uuid;
  earlier bigint;
  void text;
  charged integer := 0;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if call_id is null or nullif(p_call->>'action_key', '') is null then
    raise exception 'CALL_REQUIRED' using errcode = 'invalid_parameter_value';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));
  if p_ledger_id is not null then
    select * into entry from public.credits_ledger where id = p_ledger_id and user_id = p_user for update;
    if not found then raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  end if;
  -- The result another call saved under this key, by the rule of ai_result_get and of the app (two days, not blocked).
  if cache_key is not null then
    select result into saved from public.ai_results
      where user_id = p_user and idempotency_key = cache_key and created_at > now() - interval '2 days'
        and result->>'blocking' is distinct from 'true' and result->>'llmCallId' is distinct from call_id::text;
  end if;

  if exists (select 1 from public.llm_calls where id = call_id) then
    return jsonb_build_object('call_id', call_id, 'outcome', 'repeat',
      'charged', case when entry.status = 'settled' and entry.llm_call_id = call_id then entry.credits else 0 end, 'result', saved);
  end if;

  if p_claim_token is not null then
    select token into held from public.ai_action_claims where user_id = p_user and idempotency_key = left(p_claim_key, 200);
    if held is distinct from p_claim_token then void := 'superseded'; end if;
  end if;
  if void is null and saved is not null then void := 'duplicate'; end if;
  if void is null and cache_key is not null and p_ledger_id is not null and position(':attempt:' in entry.idempotency_key) > 0 then
    select e.id into earlier from public.credits_ledger e
      where e.user_id = p_user and e.id <> entry.id and e.status = 'settled' and e.note = 'lease expired'
        and e.settled_at > now() - interval '2 days'
        and starts_with(e.idempotency_key, split_part(entry.idempotency_key, ':attempt:', 1) || ':attempt:')
        and not exists (select 1 from public.ai_results s where s.user_id = p_user
          and s.created_at > now() - interval '2 days' and s.result->>'llmCallId' = e.llm_call_id::text)
      order by e.id limit 1;
    if found then
      void := 'covered';
      update public.credits_ledger set note = 'lease expired, covers a retry' where id = earlier;   -- one retry, not every later one
    end if;
  end if;

  if void is not null and p_ledger_id is not null then
    perform public.release_credits(p_ledger_id, case void when 'superseded' then 'superseded by a retry'
      when 'duplicate' then 'result already delivered' else 'covered by an earlier charge' end);
  end if;
  insert into public.llm_calls (id, user_id, talk_id, action_key, model, prompt_version, input_tokens, output_tokens,
    cache_read_tokens, cost_usd, latency_ms, credits_charged, status, credits_ledger_id)
  values (call_id, p_user, nullif(p_call->>'talk_id', '')::uuid, p_call->>'action_key', p_call->>'model', p_call->>'prompt_version',
    coalesce((p_call->>'input_tokens')::integer, 0), coalesce((p_call->>'output_tokens')::integer, 0),
    coalesce((p_call->>'cache_read_tokens')::integer, 0), coalesce((p_call->>'cost_usd')::numeric, 0),
    (p_call->>'latency_ms')::integer, case when void is null then coalesce((p_call->>'credits_charged')::integer, 0) else 0 end, 'ok',
    case when void is null then p_ledger_id end);
  if void is null and p_ledger_id is not null then
    entry := public.settle_credits(p_ledger_id, call_id);
    if entry.status = 'settled' and entry.llm_call_id = call_id then
      charged := entry.credits;
    else
      -- The reservation was closed before this step (given back for good, or charged for another call): this call
      -- is delivered and not charged, and must not look like a charge to lease recovery or to the books.
      update public.llm_calls set credits_charged = 0, credits_ledger_id = null where id = call_id;
    end if;
  end if;
  if cache_key is not null and (void is null or void = 'covered') then
    perform public.ai_result_put(p_user, cache_key, p_result);
  end if;
  return jsonb_build_object('call_id', call_id,
    'outcome', coalesce(void, case when entry.status = 'settled' and entry.llm_call_id = call_id then 'charged' else 'free' end),
    'charged', charged, 'result', case when void in ('superseded', 'duplicate') then saved end);
end $$;
revoke all on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb, text, uuid) from public, anon, authenticated;
grant execute on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb, text, uuid) to service_role;

-- The function the deployed app calls: same parameters and answer as in 0034. It knows no claim, so it is refused
-- as a duplicate or as covered, never as superseded.
create or replace function public.finish_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb) returns uuid
language sql security definer set search_path = public as $$
  select (public.finish_ai_call(p_user, p_ledger_id, p_call, p_cache_key, p_result, null::text, null::uuid)->>'call_id')::uuid
$$;
revoke all on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb) to service_role;

-- Medium 3: what became of a finish step whose answer never arrived. The app calls this when finish_ai_call failed
-- every time it was tried, which can mean the step was not written, or was written and the answer was lost.
--   written = true    the call is logged: the step was written. charged is what the member was charged for it.
--   written = false   the step was not written, and now cannot be: the reservation is given back here (a finish
--                     that arrives later finds the call logged and changes nothing), and the call is logged as
--                     delivered and not charged, naming no reservation.
-- Either way the answer is what the ledger says, decided under the same lock as the finish step.
create or replace function public.resolve_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  call_id uuid := (p_call->>'id')::uuid;
  entry public.credits_ledger%rowtype;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if call_id is null or nullif(p_call->>'action_key', '') is null then
    raise exception 'CALL_REQUIRED' using errcode = 'invalid_parameter_value';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));
  if p_ledger_id is not null then
    select * into entry from public.credits_ledger where id = p_ledger_id and user_id = p_user for update;
    if not found then raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  end if;
  if exists (select 1 from public.llm_calls where id = call_id) then
    return jsonb_build_object('call_id', call_id, 'written', true,
      'charged', case when entry.status = 'settled' and entry.llm_call_id = call_id then entry.credits else 0 end);
  end if;
  if p_ledger_id is not null then perform public.release_credits(p_ledger_id, 'finish not written'); end if;
  insert into public.llm_calls (id, user_id, talk_id, action_key, model, prompt_version, input_tokens, output_tokens,
    cache_read_tokens, cost_usd, latency_ms, credits_charged, status)
  values (call_id, p_user, nullif(p_call->>'talk_id', '')::uuid, p_call->>'action_key', p_call->>'model', p_call->>'prompt_version',
    coalesce((p_call->>'input_tokens')::integer, 0), coalesce((p_call->>'output_tokens')::integer, 0),
    coalesce((p_call->>'cache_read_tokens')::integer, 0), coalesce((p_call->>'cost_usd')::numeric, 0),
    (p_call->>'latency_ms')::integer, 0, 'ok');
  return jsonb_build_object('call_id', call_id, 'written', false, 'charged', 0);
end $$;
revoke all on function public.resolve_ai_call(uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.resolve_ai_call(uuid, bigint, jsonb) to service_role;

-- ===================================================================================================
-- Write (Medium 5, Medium 6)
-- ===================================================================================================

-- Medium 5: 0034 locked the outline and not the version. A version deleted at that moment left the last update
-- without a row: the previous final was already demoted, the outline had no final version, and the milestone was
-- recorded all the same. Now the outline is locked first (as before: one finalization of an outline at a time),
-- then the version itself, and it is read again under that lock. A version that is gone, or is not this member's
-- or not in this outline, ends the call before anything is demoted or recorded. The update that makes it final is
-- checked too: no row, no milestone.
create or replace function public.finalize_outline(p_version uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_outline uuid; v_talk uuid;
begin
  select o.id, o.talk_id into v_outline, v_talk from public.outline_versions ov
    join public.outlines o on o.id = ov.outline_id join public.talks t on t.id = o.talk_id
    where ov.id = p_version and ov.user_id = auth.uid() and o.user_id = auth.uid() and t.user_id = auth.uid()
    for update of o;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform 1 from public.outline_versions
    where id = p_version and outline_id = v_outline and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.outline_versions set status = 'draft'
    where outline_id = v_outline and status = 'final' and id <> p_version;
  update public.outline_versions set status = 'final'
    where id = p_version and outline_id = v_outline and user_id = auth.uid();
  if not found then raise exception 'NOT_FOUND'; end if;
  update public.talks set stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
    where id = v_talk and user_id = auth.uid();
  perform public.award_milestone(auth.uid(), v_talk, 'outline_finalized', jsonb_build_object('outline_version_id', p_version));
  perform public.record_activity(auth.uid(), 'outline_finalized', v_talk);
end $$;
revoke all on function public.finalize_outline(uuid) from public, anon;
grant execute on function public.finalize_outline(uuid) to authenticated, service_role;

-- Medium 6: 0034 decided which claims to delete from one reading of the table and deleted them later in the same
-- statement. A note or a status the member saved in between was on a claim already marked "not reviewed", and the
-- claim was deleted with it. Two changes:
--   * every claim of the version is locked before it is read, so an edit either is already there when the claims
--     are read or waits until this run is done;
--   * the delete looks at the claim itself once more (reviewed_at, source, status), not only at what was read. When
--     a delete has to wait for a row, PostgreSQL tests these conditions again on the row as it is then.
-- Everything else is as in 0034.
create or replace function public.replace_factcheck_claims(p_version uuid, p_claims jsonb) returns integer
language plpgsql set search_path = public as $$
declare v public.script_versions; n integer;
begin
  if p_claims is null or jsonb_typeof(p_claims) <> 'array' then raise exception 'INVALID_CLAIMS' using errcode = 'invalid_parameter_value'; end if;
  select * into v from public.script_versions where id = p_version and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform 1 from public.claims where script_version_id = v.id and user_id = v.user_id order by id for update;

  with incoming as (
    select distinct on (match) *
    from (
      select lower(btrim(regexp_replace(c->>'text', '\s+', ' ', 'g'))) as match, position, c->>'text' as text, c->>'type' as claim_type,
        c->>'risk' as risk, c->>'note' as note, coalesce((c->>'r5_flag')::boolean, false) as r5_flag,
        coalesce((c->>'overclaim_flag')::boolean, false) as overclaim_flag,
        (select s->>'id' from jsonb_array_elements(case when jsonb_typeof(v.doc->'sections') = 'array' then v.doc->'sections' else '[]' end) s
          where s->>'id' = c->>'section_id' limit 1) as section_id
      from jsonb_array_elements(p_claims) with ordinality as list(c, position)
    ) read where match <> '' order by match, position
  ), stored as (
    -- Earlier runs could leave the same claim twice: the reviewed one, then the oldest, is the one that stays.
    select id, reviewed, match, row_number() over (partition by match order by reviewed desc, created_at, id) as place
    from (
      select id, created_at, lower(btrim(regexp_replace(text, '\s+', ' ', 'g'))) as match,
        reviewed_at is not null
          or not (source_url is null and (status = 'needs_source' or (status = 'firsthand_account' and claim_type is not distinct from 'firsthand'))) as reviewed
      from public.claims where script_version_id = v.id and user_id = v.user_id
    ) read
  ), kept as (
    select s.id, i.* from stored s join incoming i on i.match = s.match where s.place = 1
  ), refreshed as (
    update public.claims c set text = k.text, section_id = k.section_id, claim_type = k.claim_type, risk = k.risk,
      r5_flag = k.r5_flag, overclaim_flag = k.overclaim_flag
    from kept k where c.id = k.id
  ), removed as (
    delete from public.claims c using stored s
    where c.id = s.id and not s.reviewed and not exists (select 1 from kept k where k.id = s.id)
      and c.reviewed_at is null and c.source_url is null
      and (c.status = 'needs_source' or (c.status = 'firsthand_account' and c.claim_type is not distinct from 'firsthand'))
  ), added as (
    insert into public.claims (user_id, script_version_id, section_id, text, claim_type, risk, status, note, r5_flag, overclaim_flag)
    select v.user_id, v.id, i.section_id, i.text, i.claim_type, i.risk,
      case when i.claim_type = 'firsthand' then 'firsthand_account'::public.claim_status else 'needs_source' end, i.note, i.r5_flag, i.overclaim_flag
    from incoming i where not exists (select 1 from kept k where k.match = i.match) order by i.position
  )
  select count(*) into n from incoming;
  return n;
end $$;
revoke all on function public.replace_factcheck_claims(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.replace_factcheck_claims(uuid, jsonb) to authenticated;

-- ===================================================================================================
-- Reminders (Medium 8)
-- ===================================================================================================

-- A claim older than 15 minutes can be taken over (0034), and the run that held it may still be sending. The token
-- says which run holds the claim now. The app makes one per reminder and gives it to the claim and to its end.
alter table public.member_reminder_claims add column if not exists token uuid not null default gen_random_uuid();

-- As in 0034, with the owner of the claim. A claim that is taken over gets the new owner's token.
create or replace function public.claim_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_token is null then raise exception 'TOKEN_REQUIRED' using errcode = 'invalid_parameter_value'; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_reminder:' || p_kind || ':' || p_subject::text || ':' || p_due::text, 0));
  if exists (select 1 from public.member_reminder_log where kind = p_kind and subject_id = p_subject and due_on = p_due) then
    return false;
  end if;
  insert into public.member_reminder_claims as c (kind, subject_id, due_on, user_id, claimed_at, token)
  values (p_kind, p_subject, p_due, p_user, now(), p_token)
  on conflict (kind, subject_id, due_on) do update set claimed_at = now(), user_id = excluded.user_id, token = excluded.token
    where c.claimed_at < now() - interval '15 minutes';
  return found;
end $$;
revoke all on function public.claim_member_reminder(text, uuid, date, uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_member_reminder(text, uuid, date, uuid, uuid) to service_role;

-- The function the deployed app calls: same parameters and answer as in 0034. Each claim gets a token of its own,
-- so a claim it takes over no longer answers to the token of the run it was taken from.
create or replace function public.claim_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid) returns boolean
language sql security definer set search_path = public as $$
  select public.claim_member_reminder(p_kind, p_subject, p_due, p_user, gen_random_uuid())
$$;
revoke all on function public.claim_member_reminder(text, uuid, date, uuid) from public, anon, authenticated;
grant execute on function public.claim_member_reminder(text, uuid, date, uuid) to service_role;

-- Ends the claim of its owner only. A run whose claim was taken over still records a reminder it did send (the
-- member has it, and the record is what stops another one), and leaves the claim of the run that took over where
-- it is: that run is sending now, and a third run must go on seeing the reminder as claimed.
-- True when the claim was this run's. The five-parameter function of 0034 stays for the deployed app.
create or replace function public.finish_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid, p_sent boolean, p_token uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_reminder:' || p_kind || ':' || p_subject::text || ':' || p_due::text, 0));
  if coalesce(p_sent, false) then
    insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values (p_kind, p_subject, p_due, p_user)
    on conflict (kind, subject_id, due_on) do nothing;
  end if;
  delete from public.member_reminder_claims
    where kind = p_kind and subject_id = p_subject and due_on = p_due and token = p_token;
  return found;
end $$;
revoke all on function public.finish_member_reminder(text, uuid, date, uuid, boolean, uuid) from public, anon, authenticated;
grant execute on function public.finish_member_reminder(text, uuid, date, uuid, boolean, uuid) to service_role;

-- ===================================================================================================
-- Clip plans (Medium 9)
-- ===================================================================================================

-- 0034 moved the older clip plans of a talk away and then made the unique index, as two steps with no lock held
-- across them: a save between the two could add a second plan and make the index fail. 0034 is applied and is not
-- edited. This block does the same work again in the safe order: the table is locked against writes first (SHARE
-- ROW EXCLUSIVE; reads go on), any plan that is not the newest of its talk is moved to the same closed table, and
-- the index is made, or found, before the lock is given up. Where 0034 went through there is nothing to move and
-- the index is there: the block changes nothing. An index of that name that is not a valid unique index on
-- talk_id stops the migration instead of being taken for the rule.
do $$
declare moved integer;
begin
  lock table public.clip_plans in share row exclusive mode;
  with ranked as (
    select id, row_number() over (partition by talk_id order by created_at desc, id desc) as place from public.clip_plans
  ), gone as (
    delete from public.clip_plans c using ranked r where c.id = r.id and r.place > 1
    returning c.id, c.user_id, c.talk_id, c.clips, c.created_at, c.revision
  )
  insert into public.clip_plans_superseded_0034 (id, user_id, talk_id, clips, created_at, revision)
  select id, user_id, talk_id, clips, created_at, revision from gone on conflict (id) do nothing;
  get diagnostics moved = row_count;
  if moved > 0 then
    insert into public.audit_log (action, resource_type, details) values ('clip_plans.superseded_moved', 'clip_plan', jsonb_build_object('moved', moved, 'migration', '0035'));
  end if;
  create unique index if not exists clip_plans_one_per_talk on public.clip_plans (talk_id);
  if not exists (
    select 1 from pg_index i
    where i.indexrelid = 'public.clip_plans_one_per_talk'::regclass and i.indrelid = 'public.clip_plans'::regclass
      and i.indisunique and i.indisvalid and i.indpred is null and i.indnkeyatts = 1
      and (select attname from pg_attribute where attrelid = i.indrelid and attnum = i.indkey[0]) = 'talk_id'
  ) then
    raise exception 'clip_plans_one_per_talk is not a valid unique index on clip_plans(talk_id)';
  end if;
end $$;
