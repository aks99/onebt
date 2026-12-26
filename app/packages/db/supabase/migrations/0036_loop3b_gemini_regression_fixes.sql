-- 0036: Loop 3b, the recheck of 0035. Seven regressions (Medium 1 to 4, Low 1 to 3). Re-runnable, like 0032 to 0035.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters
-- and return type; what is new has a new name or a longer parameter list. Nothing in an earlier migration is edited.
--
--   Medium 4   the state of a refund is kept per payment: a refund that failed for good on one payment of an invoice
--              is not stale behind a newer refund of another payment
--   Low 1      news without a refund id does not replace "failed"
--   Low 3      "the member was told" is stored only while the refund on record is still succeeded
--   Medium 1   taking back the retirement of an overlapping subscription puts the member's plan back from it
--   Medium 2   (app) the Stripe mark of a duplicate is written after its payments are found, and removed when the
--              retirement is taken back. Nothing in the database changes for it.
--   Medium 3   a reservation whose allowance another request has gone ahead on is not given back: it stays the one
--              charge for that piece of work
--   Low 2      a blocked result is not a result that can be picked up, in lease recovery and in the finish step

-- ===================================================================================================
-- Refund of a retired payment, per payment (Medium 4, Low 1)
-- ===================================================================================================

-- 0035 kept one refund per reservation and told the newer of two refunds from the older by when Stripe created
-- them. That is right for the refunds of one payment, which are attempts made one after another. An invoice can be
-- paid by several payments, and their refunds have no such order: the last failed attempt on one payment can be
-- older than a refund that is still on its way for another, and was dropped as stale. The failure was then never
-- recorded or reported.
--
-- refund_by_payment   the refund on record for each payment: {"<payment>": {"id", "status", "created"}}. The key ''
--                     holds a refund whose payment is not known (a caller that names none, or a row from before
--                     this migration).
-- refund_id, refund_status and refund_created_at stay what every reader knows them as, the refund that decides the
-- whole: failed if the refund of any payment failed, else pending if any is on its way, else succeeded; of those,
-- the newest.
alter table public.founding_seat_reservations
  add column if not exists refund_by_payment jsonb not null default '{}';

-- One step of a refund's life, for one piece of news or several at once (one per payment, as the app reads them
-- from Stripe in one go). The row is found as in 0035: by its checkout session (or 'sub:<id>'), or by a refund's id
-- when the session is not known, now also when that refund is on record for a payment that does not decide the whole.
--
-- p_news: [{"refund": id or null, "status": "pending" | "succeeded" | "failed", "created": when Stripe created the
--           refund, or null, "payment": the payment it is a refund of, or null}]
--
-- Each piece of news is measured against the refund on record for its own payment, by the rules of 0035:
--   * for the same refund, a state behind the one stored is stale (pending, succeeded, failed, never back);
--   * anything about an attempt that a newer attempt has replaced is stale;
--   * anything about a refund created before the one on record is stale; one created after it replaces it;
--   * when the ages are not known, the failure of another refund is stale.
-- Low 1: when one side has no refund id, "failed" is kept as well: news that names no refund does not undo it, just
-- as "pending" does not undo "succeeded".
-- Which record a piece of news is measured against:
--   * the one that holds the same refund, whatever payment is named;
--   * else the one of the payment named. A record whose payment is not known is taken to be that payment's when
--     no other news in the same call names its refund (one payment is the rule, and a row from before this
--     migration has one record);
--   * else, with no payment named, the record with no payment, or failing that the one that decides the whole.
-- So a caller that never names a payment (the functions of 0035) gets exactly the single record of 0035.
--
--   announce, reopened, applied: as in 0035, read from the state of the whole. announce needs news of a success that
--   was not stale, and every payment's refund succeeded. reopened: the whole is now failed and was not before.
create or replace function public.duplicate_refund_step(p_session text, p_news jsonb, p_claim text, p_tell_now boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.founding_seat_reservations%rowtype;
  states constant text[] := array['pending', 'succeeded', 'failed'];
  weight constant text[] := array['succeeded', 'pending', 'failed'];   -- which state decides the whole: the last one present
  n record;
  slots jsonb;
  past text[];
  slot text;
  cur jsonb;
  cur_id text;
  cur_status text;
  cur_created timestamptz;
  top jsonb;
  first_refund text;
  stale boolean;
  replaces boolean;
  applied boolean := false;
  succeeded_news boolean := false;
  tell boolean := false;
  reopened boolean := false;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_news is null or jsonb_typeof(p_news) <> 'array' or jsonb_array_length(p_news) = 0 or exists (
    select 1 from jsonb_array_elements(p_news) e
    where jsonb_typeof(e) <> 'object' or e->>'status' is null or not (e->>'status' = any(states))
  ) then
    raise exception 'INVALID_REFUND_STATUS' using errcode = 'invalid_parameter_value';
  end if;
  first_refund := nullif(p_news->0->>'refund', '');
  select * into r from public.founding_seat_reservations f
    where f.resolution = 'duplicate'
      and ((p_session is not null and f.checkout_session_id = p_session)
        or (p_session is null and first_refund is not null and (f.refund_id = first_refund
          or exists (select 1 from jsonb_each(f.refund_by_payment) s where s.value->>'id' = first_refund))))
    order by f.resolved_at desc nulls last, f.checkout_session_id limit 1 for update;
  if not found then return null; end if;

  slots := r.refund_by_payment;
  past := r.refund_past_ids;
  -- A row from before this migration: its one record is of a payment that is not known.
  if slots = '{}'::jsonb and (r.refund_id is not null or r.refund_status is not null) then
    slots := jsonb_build_object('', jsonb_build_object('id', r.refund_id, 'status', r.refund_status, 'created', r.refund_created_at));
  end if;

  -- News of a refund that is already on record goes first, so a record without a payment gets the payment its own
  -- refund names before any other payment can take it for its own.
  for n in
    select nullif(e->>'refund', '') as refund, e->>'status' as status, nullif(e->>'created', '')::timestamptz as created,
      nullif(e->>'payment', '') as payment
    from jsonb_array_elements(p_news) with ordinality as list(e, position)
    order by exists (select 1 from jsonb_each(slots) s where s.value->>'id' = nullif(e->>'refund', '')) desc, position
  loop
    slot := null;
    if n.refund is not null then
      select s.key into slot from jsonb_each(slots) s where s.value->>'id' = n.refund order by s.key limit 1;
    end if;
    if slot is null and n.payment is not null then
      slot := n.payment;
    elsif slot is null and not (slots ? '') and slots <> '{}'::jsonb then
      select s.key into slot from jsonb_each(slots) s
        order by array_position(weight, s.value->>'status') desc, (s.value->>'created')::timestamptz desc nulls last, s.value->>'id' desc nulls last, s.key
        limit 1;
    end if;
    slot := coalesce(slot, '');
    -- The record without a payment takes the name of the payment, now that one is named.
    if n.payment is not null and (slot = '' or slot = n.payment) and (slots ? '') and not (slots ? n.payment) then
      slots := (slots - '') || jsonb_build_object(n.payment, slots->'');
      slot := n.payment;
    end if;

    cur := slots->slot;
    cur_id := cur->>'id';
    cur_status := cur->>'status';
    cur_created := (cur->>'created')::timestamptz;
    stale := false;
    replaces := false;
    if n.refund is not null and cur_id is not null and n.refund <> cur_id then
      if n.refund = any(past) then
        stale := true;
      elsif n.created is not null and cur_created is not null and n.created <> cur_created then
        stale := n.created < cur_created;
      else
        stale := n.status = 'failed';
      end if;
      replaces := not stale;
      if stale and not (n.refund = any(past)) then past := array_append(past, n.refund); end if;
    elsif n.refund is not null and cur_id is not null then
      stale := coalesce(array_position(states, n.status) < array_position(states, cur_status), false);
    else
      -- No refund id on one side. (Not "=": with no state stored yet that would be null.)
      stale := (n.status = 'pending' and cur_status is not distinct from 'succeeded')
        or (n.status <> 'failed' and cur_status is not distinct from 'failed');
    end if;

    if not stale then
      if replaces and not (cur_id = any(past)) then past := array_append(past, cur_id); end if;
      slots := slots || jsonb_build_object(slot, jsonb_build_object(
        'id', coalesce(n.refund, cur_id),
        'status', n.status,
        'created', case when n.refund is null then cur_created when replaces then n.created else coalesce(n.created, cur_created) end));
      applied := true;
      succeeded_news := succeeded_news or n.status = 'succeeded';
    end if;
  end loop;

  if applied then
    select s.value into top from jsonb_each(slots) s
      order by array_position(weight, s.value->>'status') desc, (s.value->>'created')::timestamptz desc nulls last, s.value->>'id' desc nulls last, s.key
      limit 1;
    reopened := top->>'status' = 'failed' and r.refund_status is distinct from 'failed';
    if top->>'status' = 'succeeded' and succeeded_news and r.refund_told_at is null then
      tell := coalesce(p_tell_now, false) or p_claim is null or r.refund_tell_claim is null
        or r.refund_tell_claim = p_claim or r.refund_tell_claimed_at is null
        or r.refund_tell_claimed_at < now() - interval '30 minutes';
    end if;
    update public.founding_seat_reservations set
      refund_by_payment = slots,
      refund_past_ids = past,
      refund_id = top->>'id',
      refund_created_at = (top->>'created')::timestamptz,
      refund_status = top->>'status',
      refund_told_at = case when tell and coalesce(p_tell_now, false) then now() else refund_told_at end,
      refund_tell_claim = case when top->>'status' <> 'succeeded' then null when tell and not coalesce(p_tell_now, false) then p_claim else refund_tell_claim end,
      refund_tell_claimed_at = case when top->>'status' <> 'succeeded' then null when tell and not coalesce(p_tell_now, false) and p_claim is not null then now() else refund_tell_claimed_at end,
      refund_reason = case when top->>'status' <> 'succeeded' and refund_reason = 'overlapping_plan_refunded' then 'overlapping_plan' else refund_reason end
    where checkout_session_id = r.checkout_session_id returning * into r;
  elsif past is distinct from r.refund_past_ids or slots is distinct from r.refund_by_payment then
    update public.founding_seat_reservations set refund_past_ids = past, refund_by_payment = slots
      where checkout_session_id = r.checkout_session_id returning * into r;
  end if;
  return jsonb_build_object('session', r.checkout_session_id, 'user_id', r.user_id, 'subscription_id', r.subscription_id,
    'refund_reason', r.refund_reason, 'refund_status', r.refund_status, 'refund_id', r.refund_id,
    'announce', tell, 'reopened', reopened, 'applied', applied);
end $$;
revoke all on function public.duplicate_refund_step(text, jsonb, text, boolean) from public, anon, authenticated;
grant execute on function public.duplicate_refund_step(text, jsonb, text, boolean) to service_role;

-- The step of 0035, for one piece of news that names no payment. record_duplicate_refund and the five-parameter
-- note_duplicate_refund of 0035 call it, and so keep their parameters and answers, with Low 1 added.
create or replace function public.duplicate_refund_step(p_session text, p_refund text, p_status text,
  p_refund_created timestamptz, p_claim text, p_tell_now boolean) returns jsonb
language sql security definer set search_path = public as $$
  select public.duplicate_refund_step(p_session,
    jsonb_build_array(jsonb_build_object('refund', p_refund, 'status', p_status, 'created', p_refund_created)), p_claim, p_tell_now)
$$;
revoke all on function public.duplicate_refund_step(text, text, text, timestamptz, text, boolean) from public, anon, authenticated;
grant execute on function public.duplicate_refund_step(text, text, text, timestamptz, text, boolean) to service_role;

-- The function the app calls from now on: the news with the payment of each refund, all payments of an invoice in
-- one call. As in 0035, "announce" does not store that the member was told.
create or replace function public.note_duplicate_refund(p_session text, p_news jsonb, p_claim text) returns jsonb
language sql security definer set search_path = public as $$
  select public.duplicate_refund_step(p_session, p_news, p_claim, false)
$$;
revoke all on function public.note_duplicate_refund(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.note_duplicate_refund(text, jsonb, text) to service_role;

-- Low 3: between "announce" and this call the refund can fail. The telling is then not stored: the attempt that does
-- succeed later is announced, and its event stores it. True when this call is the one that stored it.
create or replace function public.confirm_duplicate_refund_told(p_session text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  update public.founding_seat_reservations
    set refund_told_at = now(), refund_tell_claim = null, refund_tell_claimed_at = null
    where checkout_session_id = p_session and resolution = 'duplicate' and refund_told_at is null
      and refund_status = 'succeeded';
  return found;
end $$;
revoke all on function public.confirm_duplicate_refund_told(text) from public, anon, authenticated;
grant execute on function public.confirm_duplicate_refund_told(text) to service_role;

-- ===================================================================================================
-- Taking back the retirement of an overlapping subscription (Medium 1)
-- ===================================================================================================

-- 0035 only removed the mark. While a subscription is marked it does not count as one of the member's plans: if the
-- kept subscription's end was applied in that time, the plan lapsed, and nothing put it back when the mark went.
-- An earlier delivery may also have set the stored copy of the marked subscription to canceled.
--
-- Now the mark is removed and the plan put back in one step, under the member's lock:
--   p_kept      the subscription that was to be kept, as the app has just read it from Stripe (it has ended; that
--               is why the retirement is taken back). Stored first, so it no longer counts as running here.
--   p_current   the subscription that is released, as Stripe reports it now. Stored next.
-- Both may be null: the stored copies are then used as they are.
-- The plan is put back from the released subscription when it still holds a plan (active, trialing, past due) and
-- is the one that carries the member's plan: no newer paid checkout holds it and no other running subscription
-- comes before it. Otherwise the membership is left alone, so a plan another subscription sets is not overwritten.
-- Only a mark that is taken back in this call puts anything back, so repeating the call changes nothing.
--   released   the mark was taken back (false when there was none to take back, or a refund is on record)
--   restored   the member's plan was written from the released subscription
create or replace function public.release_subscription_duplicate(p_user uuid, p_subscription text, p_current jsonb, p_kept jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  seen public.subscriptions;
  sub public.subscriptions%rowtype;
  ends_at timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  delete from public.founding_seat_reservations
    where checkout_session_id = 'sub:' || p_subscription and user_id = p_user and resolution = 'duplicate'
      and refund_reason = 'overlapping_plan' and refund_id is null and refund_status is null;
  if not found then return jsonb_build_object('released', false, 'restored', false); end if;

  if p_kept is not null and jsonb_typeof(p_kept) = 'object' then
    seen := jsonb_populate_record(null::public.subscriptions, p_kept);
    if seen.user_id = p_user and seen.id is distinct from p_subscription then perform public.upsert_subscription_event(p_kept); end if;
  end if;
  if p_current is not null and jsonb_typeof(p_current) = 'object' then
    seen := jsonb_populate_record(null::public.subscriptions, p_current);
    if seen.user_id = p_user and seen.id = p_subscription then perform public.upsert_subscription_event(p_current); end if;
  end if;

  select * into sub from public.subscriptions where id = p_subscription and user_id = p_user for update;
  if not found or sub.status not in ('active', 'trialing', 'past_due') or sub.current_period_end is null
    or not public.is_projected_subscription(p_user, sub.id)
    or exists (select 1 from public.overlapping_plan_subscriptions(p_user) as extra(id) where extra.id = sub.id)
  then
    return jsonb_build_object('released', true, 'restored', false);
  end if;
  -- Past due: the plan runs to what was paid for, as when a checkout is applied (0032).
  ends_at := case when sub.status = 'past_due' then coalesce(sub.paid_through,
      (select plan_ends_at from public.memberships where user_id = p_user and plan in ('founding', 'regular')),
      sub.current_period_end)
    else sub.current_period_end end;
  perform public.apply_paid_plan(p_user, sub.plan, sub.billing_period, sub.founding_price, ends_at);
  update public.subscriptions set plan_lapsed_at = null where id = sub.id and plan_lapsed_at is not null;
  return jsonb_build_object('released', true, 'restored', true);
end $$;
revoke all on function public.release_subscription_duplicate(uuid, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.release_subscription_duplicate(uuid, text, jsonb, jsonb) to service_role;

-- The function the deployed app calls: same parameters and answer as in 0035. It has nothing new from Stripe, so
-- the plan is put back from the stored copy of the subscription, when that still holds a plan.
create or replace function public.release_subscription_duplicate(p_user uuid, p_subscription text) returns boolean
language sql security definer set search_path = public as $$
  select (public.release_subscription_duplicate(p_user, p_subscription, null::jsonb, null::jsonb)->>'released')::boolean
$$;
revoke all on function public.release_subscription_duplicate(uuid, text) from public, anon, authenticated;
grant execute on function public.release_subscription_duplicate(uuid, text) to service_role;

-- ===================================================================================================
-- AI metering: an allowance that is used once for a piece of work (Medium 3), blocked results (Low 2)
-- ===================================================================================================

-- A script draft is paid for once: the first request of the draft takes the allowance and the credits and holds
-- the draft's row in allowance_scopes; every later request of the same draft finds the row and takes nothing. Giving
-- the first reservation back removed that row and returned the credits and the allowance. When another request had
-- already gone ahead on it (a retry that took over the claim after ten minutes, while the first request was still
-- running), that request delivered its section with nothing charged to anyone.
--
-- relied_at   when a request last went ahead at no charge because this piece of work was already paid for. The row
--             lives exactly as long as the reservation that paid, so it is about that reservation.
alter table public.allowance_scopes add column if not exists relied_at timestamptz;

-- As in 0034, with one more step: a request that finds its piece of work already paid for leaves a note on the row
-- it relied on. A request that is refused further down rolls the note back with everything else.
create or replace function public.reserve_ai_usage(
  p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid default null,
  p_allowance_key text default null, p_allowance_scope text default null,
  p_fair_use_key text default null, p_fair_use_cap integer default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  entry public.credits_ledger%rowtype;
  charge integer := coalesce(p_credits, 0);
  scope text := left(p_allowance_scope, 200);
  allowance_used boolean := false;
  fair_used boolean := p_fair_use_key is not null;
  used bigint;
  reserved_at timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || p_user::text, 0));
  perform public.recover_credit_leases(p_user);

  select * into entry from public.credits_ledger where user_id = p_user and idempotency_key = p_idempotency_key for update;
  if found and entry.status <> 'released' then
    return jsonb_build_object('ledger_id', entry.id, 'credits', entry.credits,
      'allowance_taken', entry.allowance_taken, 'fair_use_taken', entry.fair_use_taken);
  end if;

  -- ASTRA-14: the free plan includes one Pitch Pack. A pack that is saved, being generated, or paid for and not
  -- saved yet all count.
  if p_action = 'pitch_pack' and not public.has_member_access(p_user) and (
    exists (select 1 from public.pitch_packs where user_id = p_user)
    or exists (select 1 from public.credits_ledger where user_id = p_user and action_key = 'pitch_pack'
      and (status = 'reserved' or (status = 'settled' and settled_at > now() - interval '2 days')))
  ) then
    raise exception 'SPARK_PACK_LIMIT: the free plan includes one Pitch Pack' using errcode = 'check_violation';
  end if;

  if p_allowance_key is not null then
    if scope is null then
      allowance_used := true;
    else
      insert into public.allowance_scopes (user_id, allowance_key, scope_id) values (p_user, p_allowance_key, scope) on conflict do nothing;
      allowance_used := found;
      if not allowance_used then
        charge := 0;   -- this piece of work is already paid for
        update public.allowance_scopes set relied_at = clock_timestamp()
          where user_id = p_user and allowance_key = p_allowance_key and scope_id = scope;
      end if;
    end if;
    if allowance_used then perform public.consume_allowance(p_user, p_allowance_key); end if;
  end if;
  if fair_used then
    if p_fair_use_key !~ '^[a-z_]+$' or p_fair_use_cap is null then
      raise exception 'UNKNOWN_FAIR_USE: % (cap %)', p_fair_use_key, p_fair_use_cap using errcode = 'invalid_parameter_value';
    end if;
    perform public.consume_fair_use(p_user, p_fair_use_key, p_fair_use_cap);
  end if;

  reserved_at := clock_timestamp();
  if charge > 0 then
    select coalesce(sum(credits), 0) into used from public.credits_ledger
    where user_id = p_user and status in ('reserved', 'settled') and created_at >= date_trunc('month', reserved_at, 'UTC');
    if used + charge > 1200 then raise exception 'COST_CAP_REACHED' using errcode = 'check_violation'; end if;
  end if;

  if charge > 0 or allowance_used or fair_used then
    insert into public.credits_ledger as l (user_id, talk_id, action_key, credits, status, idempotency_key, created_at, lease_expires_at,
      allowance_key, allowance_scope, allowance_period, allowance_taken, fair_use_key, fair_use_taken)
    values (p_user, p_talk, p_action, charge, 'reserved', p_idempotency_key, reserved_at, reserved_at + interval '15 minutes',
      case when allowance_used then p_allowance_key end, case when allowance_used then scope end,
      date_trunc('month', now() at time zone 'utc')::date, allowance_used, p_fair_use_key, fair_used)
    on conflict (user_id, idempotency_key) do update set   -- only a released attempt gets this far
      talk_id = excluded.talk_id, action_key = excluded.action_key, credits = excluded.credits, status = 'reserved',
      created_at = excluded.created_at, lease_expires_at = excluded.lease_expires_at, settled_at = null, note = null, llm_call_id = null,
      allowance_key = excluded.allowance_key, allowance_scope = excluded.allowance_scope, allowance_period = excluded.allowance_period,
      allowance_taken = excluded.allowance_taken, fair_use_key = excluded.fair_use_key, fair_use_taken = excluded.fair_use_taken
    returning * into entry;
  else
    entry.id := null;
  end if;
  return jsonb_build_object('ledger_id', entry.id, 'credits', charge, 'allowance_taken', allowance_used, 'fair_use_taken', fair_used);
end $$;
revoke all on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) to service_role;

-- Everything that ends a reservation without delivering work comes through here (a failed generation, a lease that
-- ran out, a finish step that found the request superseded). Repeating it changes nothing.
-- Medium 3: a reservation that paid for a piece of work is not given back once another request has gone ahead on
-- it. That request took nothing and can no longer be charged, so this reservation stays the one charge for the
-- piece of work: it is closed as settled, the credits and the allowance stay used and the row in allowance_scopes
-- stays, so later requests of the same piece of work go on being free. Only what belongs to this one call, its fair
-- use, goes back. The note says why ('kept: ...'), and is not 'lease expired': the reservation is not one whose
-- late result settle_credits charges, nor an old lease charge that covers a retry.
-- Every other reservation is given back whole, as in 0033: one with no allowance, one whose allowance is not tied to
-- a piece of work, and one that no other request has relied on (a retry then pays for itself).
create or replace function public.release_credits(p_ledger_id bigint, p_note text default null) returns public.credits_ledger
language plpgsql security definer set search_path = public as $$
declare entry public.credits_ledger%rowtype; relied boolean := false;
begin
  select * into entry from public.credits_ledger where id = p_ledger_id;
  if not found then return entry; end if;
  perform pg_advisory_xact_lock(hashtextextended('ai-credits:' || entry.user_id::text, 0));
  select * into entry from public.credits_ledger where id = p_ledger_id for update;
  if entry.status <> 'reserved' then return entry; end if;
  if entry.allowance_taken and entry.allowance_scope is not null then
    select s.relied_at is not null into relied from public.allowance_scopes s
      where s.user_id = entry.user_id and s.allowance_key = entry.allowance_key and s.scope_id = entry.allowance_scope for update;
    relied := coalesce(relied, false);
  end if;
  if relied then
    perform public.shift_allowance_usage(entry.user_id, entry.allowance_period, null,
      case when entry.fair_use_taken then entry.fair_use_key end, -1);
    update public.credits_ledger set status = 'settled', settled_at = now(), note = 'kept: ' || coalesce(p_note, 'released'),
      fair_use_taken = false
    where id = p_ledger_id returning * into entry;
    return entry;
  end if;
  perform public.shift_allowance_usage(entry.user_id, entry.allowance_period,
    case when entry.allowance_taken then entry.allowance_key end, case when entry.fair_use_taken then entry.fair_use_key end, -1);
  if entry.allowance_taken and entry.allowance_scope is not null then
    delete from public.allowance_scopes
      where user_id = entry.user_id and allowance_key = entry.allowance_key and scope_id = entry.allowance_scope;
  end if;
  update public.credits_ledger set status = 'released', settled_at = now(), note = coalesce(p_note, note),
    allowance_taken = false, fair_use_taken = false
  where id = p_ledger_id returning * into entry;
  return entry;
end $$;
revoke all on function public.release_credits(bigint, text) from public, anon, authenticated;
grant execute on function public.release_credits(bigint, text) to service_role;

-- Low 2: as in 0035, and the saved result must be one the app would hand out. A blocked result (saved before 0033)
-- is not: ai_result_put replaces it and the finish step does not count it, so lease recovery does not either.
create or replace function public.recover_credit_leases(p_user uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare expired record; n integer := 0;
begin
  for expired in
    select r.id, (select c.id from public.llm_calls c
        where c.credits_ledger_id = r.id and c.status = 'ok'
          and exists (select 1 from public.ai_results s where s.user_id = r.user_id
            and s.created_at > now() - interval '2 days' and s.result->>'blocking' is distinct from 'true'
            and s.result->>'llmCallId' = c.id::text)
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

-- As in 0035, with two changes.
-- Low 2: "covered" asks whether the earlier charge's result can be picked up by the same rule as everywhere else
-- (two days, not blocked).
-- Medium 3: when this call is not the one to charge (superseded, duplicate, covered), its reservation goes through
-- release_credits as before. If that keeps the reservation, because another request went ahead on the allowance it
-- paid for, the reservation is the charge for the piece of work and this call is the call it is charged for: the
-- log entry names the reservation and the credits, and `charged` says so. The outcome and the result handed back
-- are unchanged. An earlier lease charge is marked as covering a retry only when the retry was in fact given back.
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
  was_open boolean;
  kept boolean := false;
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
          and s.created_at > now() - interval '2 days' and s.result->>'blocking' is distinct from 'true'
          and s.result->>'llmCallId' = e.llm_call_id::text)
      order by e.id limit 1;
    if found then void := 'covered'; end if;
  end if;

  if void is not null and p_ledger_id is not null then
    was_open := entry.status = 'reserved';
    entry := public.release_credits(p_ledger_id, case void when 'superseded' then 'superseded by a retry'
      when 'duplicate' then 'result already delivered' else 'covered by an earlier charge' end);
    if was_open and entry.status = 'settled' then
      update public.credits_ledger set llm_call_id = call_id where id = p_ledger_id returning * into entry;
      kept := true;
      charged := entry.credits;
    end if;
  end if;
  if void = 'covered' and not kept then
    update public.credits_ledger set note = 'lease expired, covers a retry' where id = earlier;   -- one retry, not every later one
  end if;
  insert into public.llm_calls (id, user_id, talk_id, action_key, model, prompt_version, input_tokens, output_tokens,
    cache_read_tokens, cost_usd, latency_ms, credits_charged, status, credits_ledger_id)
  values (call_id, p_user, nullif(p_call->>'talk_id', '')::uuid, p_call->>'action_key', p_call->>'model', p_call->>'prompt_version',
    coalesce((p_call->>'input_tokens')::integer, 0), coalesce((p_call->>'output_tokens')::integer, 0),
    coalesce((p_call->>'cache_read_tokens')::integer, 0), coalesce((p_call->>'cost_usd')::numeric, 0),
    (p_call->>'latency_ms')::integer,
    case when void is null then coalesce((p_call->>'credits_charged')::integer, 0) when kept then charged else 0 end, 'ok',
    case when void is null or kept then p_ledger_id end);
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

-- As in 0035. When the reservation of a finish step that was never written is kept by release_credits (Medium 3),
-- the answer is the charge that stays, and the call is logged with it.
create or replace function public.resolve_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  call_id uuid := (p_call->>'id')::uuid;
  entry public.credits_ledger%rowtype;
  was_open boolean;
  kept boolean := false;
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
  if exists (select 1 from public.llm_calls where id = call_id) then
    return jsonb_build_object('call_id', call_id, 'written', true,
      'charged', case when entry.status = 'settled' and entry.llm_call_id = call_id then entry.credits else 0 end);
  end if;
  if p_ledger_id is not null then
    was_open := entry.status = 'reserved';
    entry := public.release_credits(p_ledger_id, 'finish not written');
    if was_open and entry.status = 'settled' then
      update public.credits_ledger set llm_call_id = call_id where id = p_ledger_id returning * into entry;
      kept := true;
      charged := entry.credits;
    end if;
  end if;
  insert into public.llm_calls (id, user_id, talk_id, action_key, model, prompt_version, input_tokens, output_tokens,
    cache_read_tokens, cost_usd, latency_ms, credits_charged, status, credits_ledger_id)
  values (call_id, p_user, nullif(p_call->>'talk_id', '')::uuid, p_call->>'action_key', p_call->>'model', p_call->>'prompt_version',
    coalesce((p_call->>'input_tokens')::integer, 0), coalesce((p_call->>'output_tokens')::integer, 0),
    coalesce((p_call->>'cache_read_tokens')::integer, 0), coalesce((p_call->>'cost_usd')::numeric, 0),
    (p_call->>'latency_ms')::integer, charged, 'ok', case when kept then p_ledger_id end);
  return jsonb_build_object('call_id', call_id, 'written', false, 'charged', charged);
end $$;
revoke all on function public.resolve_ai_call(uuid, bigint, jsonb) from public, anon, authenticated;
grant execute on function public.resolve_ai_call(uuid, bigint, jsonb) to service_role;
