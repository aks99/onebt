-- 0034: Codex integrated audit, Loop 1, database half. Re-runnable, like 0032 and 0033.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters
-- and return type; what is new has a new name. Nothing in an earlier migration is edited.
--
--   S1  billing            findings 1, 2, 8, 13
--   S2  AI metering        findings 3, 9
--   S3  write              findings 4, 7, 14, 43
--   S4  applications       findings 10, 24
--   S5  reminders          finding 41
--   S6  amplify            findings 16, 17, 18
--   S7  catalogue          findings 15, 22
--   S8  personalization    finding 25 (Batch B)

-- ===================================================================================================
-- S1. Billing
-- ===================================================================================================

-- Finding 1: a paid checkout whose subscription has since been retired as a duplicate no longer makes another
-- checkout of the member a duplicate. Without this, an overlap handler could retire subscription B and the checkout
-- of subscription A could then be settled as a duplicate of B's paid reservation, leaving the member with neither.
-- Everything else is as in 0033.
create or replace function public.settle_plan_checkout(p_user uuid, p_session text, p_created timestamptz, p_tier public.plan_kind, p_subscription text)
returns text language plpgsql security definer set search_path = public as $$
declare
  r public.founding_seat_reservations%rowtype;
  has_row boolean;
  since timestamptz;
  verdict text;
  reason text;
  counted boolean := false;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select * into r from public.founding_seat_reservations where checkout_session_id = p_session for update;
  has_row := found;
  if has_row and r.resolution in ('paid', 'duplicate') then
    return case when r.refund_reason = 'founding_over_capacity' then 'over_capacity' else r.resolution end;
  end if;
  since := case when has_row then r.created_at else coalesce(p_created, now()) end;
  verdict := case when exists (
      select 1 from public.founding_seat_reservations o
      where o.user_id = p_user and o.checkout_session_id <> p_session and o.resolution = 'paid' and o.resolved_at >= since
        and not exists (select 1 from public.founding_seat_reservations d
          where d.subscription_id = o.subscription_id and d.resolution = 'duplicate'))
    or public.paid_checkout_unapplied(p_user, p_session)
    or exists (
      select 1 from public.subscriptions s
      where s.user_id = p_user and s.id is distinct from p_subscription and s.status in ('active', 'trialing', 'past_due')
        and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate'))
    then 'duplicate' else 'paid' end;
  if verdict = 'paid' and has_row and r.seat_held and not r.seat_counted then
    counted := public.take_founding_seat(p_user);
    if not counted then verdict := 'duplicate'; reason := 'founding_over_capacity'; end if;
  end if;
  if has_row then
    update public.founding_seat_reservations set resolution = verdict, resolved_at = now(), refund_reason = reason,
      seat_counted = seat_counted or counted, subscription_id = coalesce(p_subscription, subscription_id)
      where checkout_session_id = p_session;
  else
    insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, created_at, resolved_at, resolution, subscription_id)
      values (p_session, p_user, p_tier, since, now(), verdict, p_subscription);
  end if;
  return case when reason is null then verdict else 'over_capacity' end;
end $$;

-- Finding 1: the decision to retire a subscription is made here, under the member's lock, and not from a list read
-- before it. A subscription is retired only while it is still one of the member's running subscriptions beyond the
-- one that carries the plan, so whatever order two webhook handlers run in, one running subscription is always left.
-- False when the subscription is not this member's, or is no longer an extra one. A subscription already retired
-- can be marked again (the reason is updated), which is how a confirmed refund is recorded.
create or replace function public.mark_subscription_duplicate(p_user uuid, p_subscription text, p_reason text) returns boolean
language plpgsql security definer set search_path = public as $$
declare tier public.plan_kind;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  select plan into tier from public.subscriptions where id = p_subscription and user_id = p_user;
  if not found then return false; end if;
  if not exists (select 1 from public.founding_seat_reservations
      where user_id = p_user and subscription_id = p_subscription and resolution = 'duplicate')
    and not exists (select 1 from public.overlapping_plan_subscriptions(p_user) as extra(id) where extra.id = p_subscription) then
    return false;
  end if;
  insert into public.founding_seat_reservations (checkout_session_id, user_id, claimed_tier, resolved_at, resolution, subscription_id, refund_reason)
  values ('sub:' || p_subscription, p_user, tier, now(), 'duplicate', p_subscription, p_reason)
  on conflict (checkout_session_id) do update set resolution = 'duplicate',
    refund_reason = coalesce(excluded.refund_reason, public.founding_seat_reservations.refund_reason);
  return true;
end $$;
revoke all on function public.mark_subscription_duplicate(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_subscription_duplicate(uuid, text, text) to service_role;

-- Finding 2: what Stripe says about the refund of a retired payment. A refund counts as made only when Stripe
-- reports it succeeded; one that is pending, or that failed, stays on record as owed.
alter table public.founding_seat_reservations
  add column if not exists refund_id text,
  add column if not exists refund_status text,
  add column if not exists refund_told_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.founding_seat_reservations'::regclass and conname = 'founding_seat_reservations_refund_status_check') then
    alter table public.founding_seat_reservations add constraint founding_seat_reservations_refund_status_check
      check (refund_status is null or refund_status in ('pending', 'succeeded', 'failed'));
  end if;
end $$;
create index if not exists founding_seat_reservations_refund_idx on public.founding_seat_reservations (refund_id) where refund_id is not null;

-- Records the state of the refund of a retired payment. The row is found by its checkout session (or 'sub:<id>' for
-- an overlapping subscription), or by the refund's id when the session is not known. Null when there is no such row.
--   announce: true once, the first time the refund is recorded as succeeded (the member is told then, not before);
--   reopened: true when a refund that was pending or succeeded is now recorded as failed. A refund of an overlapping
--     subscription that was recorded as made goes back to being owed, so it is picked up again.
-- A failure of an earlier attempt does not undo a later attempt, and a late "pending" does not undo "succeeded".
create or replace function public.record_duplicate_refund(p_session text, p_refund text, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.founding_seat_reservations%rowtype;
  tell boolean := false;
  reopened boolean := false;
  stale boolean;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_status is null or p_status not in ('pending', 'succeeded', 'failed') then
    raise exception 'INVALID_REFUND_STATUS' using errcode = 'invalid_parameter_value';
  end if;
  select * into r from public.founding_seat_reservations
    where resolution = 'duplicate'
      and ((p_session is not null and checkout_session_id = p_session)
        or (p_session is null and p_refund is not null and refund_id = p_refund))
    order by resolved_at desc nulls last, checkout_session_id limit 1 for update;
  if not found then return null; end if;

  stale := (p_status = 'failed' and p_refund is not null and r.refund_id is not null and r.refund_id <> p_refund)
    or (p_status = 'pending' and r.refund_status = 'succeeded' and (p_refund is null or r.refund_id is not distinct from p_refund));
  if not stale then
    tell := p_status = 'succeeded' and r.refund_told_at is null;
    reopened := p_status = 'failed' and r.refund_status is distinct from 'failed';
    update public.founding_seat_reservations set
      refund_id = coalesce(p_refund, refund_id),
      refund_status = p_status,
      refund_told_at = case when tell then now() else refund_told_at end,
      refund_reason = case when p_status <> 'succeeded' and refund_reason = 'overlapping_plan_refunded' then 'overlapping_plan' else refund_reason end
    where checkout_session_id = r.checkout_session_id returning * into r;
  end if;
  return jsonb_build_object('session', r.checkout_session_id, 'user_id', r.user_id, 'subscription_id', r.subscription_id,
    'refund_reason', r.refund_reason, 'refund_status', r.refund_status, 'announce', tell, 'reopened', reopened);
end $$;
revoke all on function public.record_duplicate_refund(text, text, text) from public, anon, authenticated;
grant execute on function public.record_duplicate_refund(text, text, text) to service_role;

-- Finding 8: giving back a checkout claim and its founding seat hold is one step, under the member's checkout lock.
-- The hold goes back only when the claim was still this request's, and only while the hold belongs to no Stripe
-- session. A replacement checkout that has bound the hold to its own session keeps it.
create or replace function public.give_back_plan_checkout(p_user uuid, p_token text, p_release_hold boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.founding_seats%rowtype; held integer;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || p_user::text, 0));
  delete from public.founding_seat_reservations
    where checkout_session_id = p_token and user_id = p_user and resolution is null and checkout_session_id like 'pending:%';
  if not found then return false; end if;
  if coalesce(p_release_hold, false) then
    select * into s from public.founding_seats where id = true for update;
    delete from public.founding_seat_holds where user_id = p_user and checkout_session_id is null;
    select count(*)::int into held from public.founding_seat_holds;
    update public.founding_seats set taken = least(total, s.sold + held), updated_at = now() where id = true;
  end if;
  return true;
end $$;
revoke all on function public.give_back_plan_checkout(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.give_back_plan_checkout(uuid, text, boolean) to service_role;

-- Finding 13: each refund is booked on the day Stripe made it. The dated entries of a payment are replaced by the
-- list of its succeeded refunds, each with its own id, amount and date, so an event that arrives late cannot put
-- another month's refund in its own month. The list is the whole truth for the payment: a refund that is no longer
-- in it (Stripe reported it as failed) stops counting.
alter table public.stripe_refund_flows add column if not exists refund_id text;
create index if not exists stripe_refund_flows_refund_idx on public.stripe_refund_flows (refund_id) where refund_id is not null;

-- p_refunds: [{id, amount, refunded_at}], every succeeded refund of the payment.
create or replace function public.record_payment_refunds(p_invoice text, p_payment_intent text, p_refunds jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  payment_key text := coalesce(p_payment_intent, p_invoice);
  total bigint;
  first_at timestamptz;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if payment_key is null then return; end if;
  if p_refunds is null or jsonb_typeof(p_refunds) <> 'array' or exists (
    select 1 from jsonb_array_elements(p_refunds) e
    where nullif(e->>'id', '') is null or jsonb_typeof(e->'amount') is distinct from 'number' or nullif(e->>'refunded_at', '') is null
  ) then
    raise exception 'INVALID_REFUNDS' using errcode = 'invalid_parameter_value';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));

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
end $$;
revoke all on function public.record_payment_refunds(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_payment_refunds(text, text, jsonb) to service_role;

-- ===================================================================================================
-- S2. AI metering
-- ===================================================================================================

-- Finding 3: the delivered call, the charge and the saved result are written in one transaction. The log entry that
-- says "delivered" (status ok, tied to the reservation) can therefore never exist without the charge and the saved
-- result beside it: a request that stops before this step leaves a reservation with no delivered call, which lease
-- recovery gives back, and a retry is then the only charge. The app makes the call's id, so repeating the step after
-- a lost answer changes nothing. p_call: {id, talk_id, action_key, model, prompt_version, input_tokens,
-- output_tokens, cache_read_tokens, cost_usd, latency_ms, credits_charged}.
create or replace function public.finish_ai_call(p_user uuid, p_ledger_id bigint, p_call jsonb, p_cache_key text, p_result jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare call_id uuid := (p_call->>'id')::uuid;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if call_id is null or nullif(p_call->>'action_key', '') is null then
    raise exception 'CALL_REQUIRED' using errcode = 'invalid_parameter_value';
  end if;
  if p_ledger_id is not null and not exists (select 1 from public.credits_ledger where id = p_ledger_id and user_id = p_user) then
    raise exception 'RESERVATION_NOT_FOUND' using errcode = 'no_data_found';
  end if;
  insert into public.llm_calls (id, user_id, talk_id, action_key, model, prompt_version, input_tokens, output_tokens,
    cache_read_tokens, cost_usd, latency_ms, credits_charged, status, credits_ledger_id)
  values (call_id, p_user, nullif(p_call->>'talk_id', '')::uuid, p_call->>'action_key', p_call->>'model', p_call->>'prompt_version',
    coalesce((p_call->>'input_tokens')::integer, 0), coalesce((p_call->>'output_tokens')::integer, 0),
    coalesce((p_call->>'cache_read_tokens')::integer, 0), coalesce((p_call->>'cost_usd')::numeric, 0),
    (p_call->>'latency_ms')::integer, coalesce((p_call->>'credits_charged')::integer, 0), 'ok', p_ledger_id)
  on conflict (id) do nothing;
  if p_ledger_id is not null then perform public.settle_credits(p_ledger_id, call_id); end if;
  if p_cache_key is not null then perform public.ai_result_put(p_user, p_cache_key, p_result); end if;
  return call_id;
end $$;
revoke all on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb) from public, anon, authenticated;
grant execute on function public.finish_ai_call(uuid, bigint, jsonb, text, jsonb) to service_role;

-- Finding 9: the free plan's one Pitch Pack. The charge is settled a moment before the pack row is saved, and a
-- second request with other steering has another key, so a settled Pitch Pack charge counts too, for as long as its
-- saved result can still be picked up (two days, the lifetime of a saved result). Everything else is as in 0033.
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
      if not allowance_used then charge := 0; end if;   -- this piece of work is already paid for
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

-- ===================================================================================================
-- S3. Write
-- ===================================================================================================

-- Finding 4: an outline row is removed only while it has no version at all. The row is locked first, so a version
-- another request is saving at the same moment is either seen here (and the outline stays) or cannot be saved
-- (and that request reports its own failure). True when the outline was removed.
create or replace function public.delete_outline_if_empty(p_outline uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  perform 1 from public.outlines where id = p_outline and user_id = auth.uid() for update;
  if not found then return false; end if;
  delete from public.outlines o where o.id = p_outline and o.user_id = auth.uid()
    and not exists (select 1 from public.outline_versions v where v.outline_id = o.id);
  return found;
end $$;
revoke all on function public.delete_outline_if_empty(uuid) from public, anon;
grant execute on function public.delete_outline_if_empty(uuid) to authenticated, service_role;

-- Finding 7: finalizing demotes every other final version of the outline, whoever its row says owns it. The caller
-- owns the outline, the talk and the version being finalized (checked below), so a final version left under the
-- outline by a legacy ownership mismatch can no longer hold the one final slot against its owner.
create or replace function public.finalize_outline(p_version uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v public.outline_versions; v_talk uuid;
begin
  select ov.* into v from public.outline_versions ov
    join public.outlines o on o.id = ov.outline_id join public.talks t on t.id = o.talk_id
    where ov.id = p_version and ov.user_id = auth.uid() and o.user_id = auth.uid() and t.user_id = auth.uid()
    for update of o;
  if v.id is null then raise exception 'NOT_FOUND'; end if;
  update public.outline_versions set status = 'draft'
    where outline_id = v.outline_id and status = 'final' and id <> p_version;
  update public.outline_versions set status = 'final' where id = p_version and user_id = auth.uid();
  select talk_id into v_talk from public.outlines where id = v.outline_id and user_id = auth.uid();
  update public.talks set stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
    where id = v_talk and user_id = auth.uid();
  perform public.award_milestone(auth.uid(), v_talk, 'outline_finalized', jsonb_build_object('outline_version_id', p_version));
  perform public.record_activity(auth.uid(), 'outline_finalized', v_talk);
end $$;

-- Finding 14: a claim the member has touched is theirs to keep. reviewed_at is set whenever its status, source or
-- note changes, so a review recorded in the note alone is a review. A fact-check that is run again only refreshes
-- the model's own columns (text, section, type, risk, flags), which does not set it.
alter table public.claims add column if not exists reviewed_at timestamptz;
create or replace function public.claims_mark_reviewed() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.status, new.source_url, new.note) is distinct from (old.status, old.source_url, old.note) then
    new.reviewed_at := coalesce(new.reviewed_at, now());
  end if;
  return new;
end $$;
revoke all on function public.claims_mark_reviewed() from public, anon, authenticated;
drop trigger if exists claims_mark_reviewed on public.claims;
create trigger claims_mark_reviewed before update on public.claims
for each row execute function public.claims_mark_reviewed();

-- Claims written before this column existed: one with a note that was changed after it was listed is taken as
-- reviewed. Whether the change was the member's cannot be known now, and keeping a claim is the safe mistake.
-- The touch trigger is off so this repair does not look like an edit.
do $$ begin
  if exists (select 1 from public.claims where reviewed_at is null and note is not null and updated_at > created_at + interval '1 second') then
    alter table public.claims disable trigger claims_touch;
    alter table public.claims disable trigger claims_mark_reviewed;
    update public.claims set reviewed_at = updated_at
    where reviewed_at is null and note is not null and updated_at > created_at + interval '1 second';
    alter table public.claims enable trigger claims_touch;
    alter table public.claims enable trigger claims_mark_reviewed;
  end if;
end $$;

-- As in 0033, with one change: a claim is reviewed when the member changed anything on it (reviewed_at), not only
-- when it has a source or another status.
create or replace function public.replace_factcheck_claims(p_version uuid, p_claims jsonb) returns integer
language plpgsql set search_path = public as $$
declare v public.script_versions; n integer;
begin
  if p_claims is null or jsonb_typeof(p_claims) <> 'array' then raise exception 'INVALID_CLAIMS' using errcode = 'invalid_parameter_value'; end if;
  select * into v from public.script_versions where id = p_version and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;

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

-- Finding 43: a score whose level (or criterion) is missing makes the test below NULL for that row, and bool_and
-- leaves NULL rows out. Each row is now counted as failed unless it passes.
create or replace function public.script_rubric_complete(p_rubric jsonb) returns boolean
language sql immutable as $$
  select case when jsonb_typeof(p_rubric->'scores') is distinct from 'array' then false else (
    select count(*) = 11 and count(distinct s->>'criterion') = 11
      and coalesce(bool_and(coalesce(
        s->>'criterion' in ('1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11') and s->>'level' in ('1', '2', '3', '4')
        and jsonb_typeof(s->'criterion') = 'number' and jsonb_typeof(s->'level') = 'number', false)), false)
    from jsonb_array_elements(p_rubric->'scores') s) end
$$;
revoke all on function public.script_rubric_complete(jsonb) from public, anon;
grant execute on function public.script_rubric_complete(jsonb) to authenticated, service_role;

-- ===================================================================================================
-- S4. Applications
-- ===================================================================================================

-- Findings 10 and 24. As in 0033, with one addition: source 'auto'. The database then decides, under the row lock
-- and from the AI original stored at that moment, whether the text is the member's ('user'), an unchanged AI draft
-- ('llm') or an edited one ('ai_assisted'). A typed edit is therefore one call: there is no second, unguarded write
-- to correct the source, and `expected` covers the whole save.
--   entry: {key, text, source: 'user' | 'llm' | 'ai_assisted' | 'auto', ai_original?, expected?}
create or replace function public.save_application_answers(p_application uuid, p_entries jsonb, p_only_empty boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  app public.applications;
  entry jsonb;
  field text;
  value text;
  origin text;
  present text;
  original text;
  prohibited boolean;
  changes integer := 0;
begin
  if not public.account_is_active() then
    raise exception 'active account required' using errcode = 'insufficient_privilege';
  end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception 'INVALID_ENTRIES' using errcode = 'invalid_parameter_value';
  end if;
  select * into app from public.applications where id = p_application and user_id = auth.uid() for update;
  if not found then raise exception 'APPLICATION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  prohibited := exists (select 1 from public.events where id = app.event_id and ai_policy = 'prohibited');
  if prohibited and exists (select 1 from jsonb_array_elements(p_entries) e where e->>'source' = 'llm') then
    raise exception 'AI_PROHIBITED_BY_ORGANIZER' using errcode = 'check_violation';
  end if;

  for entry in select e from jsonb_array_elements(p_entries) e loop
    field := entry->>'key';
    value := coalesce(entry->>'text', '');
    origin := entry->>'source';
    if coalesce(btrim(field), '') = '' or origin is null or origin not in ('user', 'llm', 'ai_assisted', 'auto') then
      raise exception 'INVALID_ENTRIES' using errcode = 'invalid_parameter_value';
    end if;
    present := coalesce(app.answers->>field, '');
    continue when coalesce(p_only_empty, false) and btrim(present) <> '';
    if entry ? 'expected' and present <> coalesce(entry->>'expected', '') and present <> value then
      raise exception 'ANSWER_CONFLICT' using errcode = 'check_violation', detail = field;
    end if;
    if origin = 'auto' then
      original := regexp_replace(coalesce(entry->>'ai_original', app.ai_originals->>field, ''), '^\s+|\s+$', '', 'g');
      origin := case when original = '' then 'user'
        when regexp_replace(value, '^\s+|\s+$', '', 'g') = original then 'llm' else 'ai_assisted' end;
      if origin = 'llm' and prohibited then
        raise exception 'AI_PROHIBITED_BY_ORGANIZER' using errcode = 'check_violation';
      end if;
    end if;
    continue when (app.answers->>field, app.answer_sources->>field) is not distinct from (value, origin)
      and (entry->>'ai_original' is null or app.ai_originals->>field is not distinct from entry->>'ai_original');
    app.answers := app.answers || jsonb_build_object(field, value);
    app.answer_sources := app.answer_sources || jsonb_build_object(field, origin);
    if entry->>'ai_original' is not null then
      app.ai_originals := app.ai_originals || jsonb_build_object(field, entry->>'ai_original');
    end if;
    changes := changes + 1;
  end loop;

  if changes > 0 then
    -- Ready goes back to Drafting in reset_readiness_when_event_changes, and the draft limit is applied in
    -- applications_gates. The stored authorship split is emptied; readers work it out from these columns.
    update public.applications set answers = app.answers, answer_sources = app.answer_sources, ai_originals = app.ai_originals,
      authorship = '{}'::jsonb,
      status = case when status in ('planned', 'researching') then 'drafting'::public.pipeline_status else status end
    where id = app.id returning * into app;
  end if;
  return jsonb_build_object('answers', app.answers, 'answer_sources', app.answer_sources, 'ai_originals', app.ai_originals,
    'status', app.status, 'changed', changes);
end $$;
revoke all on function public.save_application_answers(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_application_answers(uuid, jsonb, boolean) to authenticated;

-- ===================================================================================================
-- S5. Reminders
-- ===================================================================================================

-- Finding 41: a reminder is claimed before it is sent, so two runs at the same moment cannot both send it. A row
-- here is one run sending one reminder right now. member_reminder_log is unchanged: a row there is still one
-- reminder sent for one date. A claim older than 15 minutes belongs to a run that died and can be taken over.
create table if not exists public.member_reminder_claims (
  kind text not null check (kind in ('reapply', 'script_deadline')),
  subject_id uuid not null,
  due_on date not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  claimed_at timestamptz not null default now(),
  primary key (kind, subject_id, due_on)
);
alter table public.member_reminder_claims enable row level security;
alter table public.member_reminder_claims force row level security;
revoke all on public.member_reminder_claims from public, anon, authenticated;
grant select on public.member_reminder_claims to service_role;

-- True when this caller may send the reminder now. The claim and the end of a claim take the same lock, so a
-- reminder that another run has just recorded as sent is never claimed again.
create or replace function public.claim_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_reminder:' || p_kind || ':' || p_subject::text || ':' || p_due::text, 0));
  if exists (select 1 from public.member_reminder_log where kind = p_kind and subject_id = p_subject and due_on = p_due) then
    return false;
  end if;
  insert into public.member_reminder_claims as c (kind, subject_id, due_on, user_id, claimed_at)
  values (p_kind, p_subject, p_due, p_user, now())
  on conflict (kind, subject_id, due_on) do update set claimed_at = now(), user_id = excluded.user_id
    where c.claimed_at < now() - interval '15 minutes';
  return found;
end $$;
revoke all on function public.claim_member_reminder(text, uuid, date, uuid) from public, anon, authenticated;
grant execute on function public.claim_member_reminder(text, uuid, date, uuid) to service_role;

-- Ends a claim: the reminder is recorded as sent, or the claim is given back (the send failed) so the next run
-- tries again.
create or replace function public.finish_member_reminder(p_kind text, p_subject uuid, p_due date, p_user uuid, p_sent boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform pg_advisory_xact_lock(hashtextextended('member_reminder:' || p_kind || ':' || p_subject::text || ':' || p_due::text, 0));
  if coalesce(p_sent, false) then
    insert into public.member_reminder_log (kind, subject_id, due_on, user_id) values (p_kind, p_subject, p_due, p_user)
    on conflict (kind, subject_id, due_on) do nothing;
  end if;
  delete from public.member_reminder_claims where kind = p_kind and subject_id = p_subject and due_on = p_due;
end $$;
revoke all on function public.finish_member_reminder(text, uuid, date, uuid, boolean) from public, anon, authenticated;
grant execute on function public.finish_member_reminder(text, uuid, date, uuid, boolean) to service_role;

-- A reminder that is sent, or being sent right now, is not due.
create or replace function public.reapply_reminders_due() returns table (user_id uuid, application_id uuid, event_name text, reapply_at date)
language sql stable security definer set search_path = public as $$
  select a.user_id, a.id, coalesce(e.name, a.event_name_manual), a.reapply_at
  from public.applications a
  join public.profiles p on p.user_id = a.user_id and p.deadline_reminders
  join public.user_roles ur on ur.user_id = a.user_id and ur.access = 'active'
  left join public.events e on e.id = a.event_id
  where a.reapply_at <= (now() at time zone 'utc')::date and a.status in ('declined', 'reapply')
    and not exists (select 1 from public.member_reminder_log l
      where l.kind = 'reapply' and l.subject_id = a.id and l.due_on = a.reapply_at)
    and not exists (select 1 from public.member_reminder_claims c
      where c.kind = 'reapply' and c.subject_id = a.id and c.due_on = a.reapply_at and c.claimed_at > now() - interval '15 minutes')
$$;
revoke all on function public.reapply_reminders_due() from public, anon, authenticated;
grant execute on function public.reapply_reminders_due() to service_role;

create or replace function public.script_deadline_reminders_due() returns table (user_id uuid, script_id uuid, talk_title text, deadline date)
language sql stable security definer set search_path = public as $$
  select s.user_id, s.id, t.title, s.organizer_script_deadline
  from public.scripts s
  join public.talks t on t.id = s.talk_id
  join public.profiles p on p.user_id = s.user_id and p.deadline_reminders
  join public.user_roles ur on ur.user_id = s.user_id and ur.access = 'active'
  where (now() at time zone 'utc')::date between s.organizer_script_deadline - 7 and s.organizer_script_deadline
    and not exists (select 1 from public.member_reminder_log l
      where l.kind = 'script_deadline' and l.subject_id = s.id and l.due_on = s.organizer_script_deadline)
    and not exists (select 1 from public.member_reminder_claims c
      where c.kind = 'script_deadline' and c.subject_id = s.id and c.due_on = s.organizer_script_deadline and c.claimed_at > now() - interval '15 minutes')
$$;
revoke all on function public.script_deadline_reminders_due() from public, anon, authenticated;
grant execute on function public.script_deadline_reminders_due() to service_role;

-- ===================================================================================================
-- S6. Amplify
-- ===================================================================================================

-- Finding 16: when the talk's official link changes, a copy kit that does not yet remember which link it carries
-- (one saved before applied_url existed) is given the link being replaced, in the same transaction. If the copy
-- cannot be updated afterwards, saving the publication again still knows which link to take out. Everything else is
-- as in 0014.
create or replace function public.set_publication(p_talk uuid, p_state public.publication_state, p_url text default null,
  p_organizer_timeline text default null, p_window_start date default null, p_window_end date default null, p_event_name text default null)
returns public.talks language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); t public.talks%rowtype; previous_url text;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select * into t from public.talks where id = p_talk and user_id = v_user for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  previous_url := nullif(btrim(t.published_url), '');
  if p_state = 'published' and not public.is_official_talk_url(p_url) then
    raise exception 'OFFICIAL_LINK_REQUIRED: paste the official YouTube or TED link; the launch plan is dated from it' using errcode = 'check_violation';
  end if;
  if p_state <> 'published' and p_url is not null and not public.is_official_talk_url(p_url) then
    raise exception 'OFFICIAL_LINK_REQUIRED' using errcode = 'check_violation';
  end if;
  if p_window_start is not null and p_window_end is not null and p_window_end < p_window_start then
    raise exception 'BAD_WINDOW' using errcode = 'check_violation';
  end if;
  update public.talks set
    publication = p_state,
    published_url = case when p_state = 'published' then p_url else coalesce(p_url, published_url) end,
    published_at = case when p_state = 'published' and published_at is null then now() when p_state <> 'published' then null else published_at end,
    event_name_manual = coalesce(nullif(btrim(p_event_name), ''), event_name_manual),
    stage = case when p_state = 'published' then 'amplify'::public.talk_stage when p_state in ('delivered', 'awaiting_upload', 'in_review') and stage in ('rehearse', 'perform') then 'perform'::public.talk_stage else stage end
  where id = p_talk returning * into t;
  insert into public.launch_plans (talk_id, user_id, expected_upload_window, organizer_timeline)
    values (p_talk, v_user, case when p_window_start is not null then daterange(p_window_start, coalesce(p_window_end, p_window_start), '[]') end, p_organizer_timeline)
  on conflict (talk_id) do update set
    expected_upload_window = coalesce(case when p_window_start is not null then daterange(p_window_start, coalesce(p_window_end, p_window_start), '[]') end, public.launch_plans.expected_upload_window),
    organizer_timeline = coalesce(p_organizer_timeline, public.launch_plans.organizer_timeline);
  if previous_url is not null and previous_url is distinct from nullif(btrim(t.published_url), '') then
    update public.launch_plans set copy_kit = copy_kit || jsonb_build_object('applied_url', previous_url)
    where talk_id = p_talk and user_id = v_user and jsonb_typeof(copy_kit) = 'object' and copy_kit <> '{}'::jsonb
      and nullif(btrim(copy_kit->>'applied_url'), '') is null;
  end if;
  if p_state = 'published' then
    perform public.award_milestone(v_user, p_talk, 'talk_published', jsonb_build_object('url', p_url));
  end if;
  return t;
end $$;

-- Finding 17: dating a plan changes only the day of each item, by item id, in the plan as it is stored at that
-- moment. Wording and ticks saved since the caller read the plan stay as they are.
--   p_dates: [{id, from, when}]. `from` is the day the caller saw; an item whose day is something else by now (the
--   plan was dated or replaced in another tab) is left alone. Returns how many items were dated.
create or replace function public.save_launch_plan_dates(p_talk uuid, p_dates jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_plan jsonb; v_matched integer;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if p_dates is null or jsonb_typeof(p_dates) <> 'array' then raise exception 'BAD_PLAN' using errcode = 'invalid_parameter_value'; end if;
  select plan into v_plan from public.launch_plans where talk_id = p_talk and user_id = v_user for update;
  if v_plan is null then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  with dates as (
    select distinct on (e->>'id') e->>'id' as id, e->>'from' as seen, e->'when' as due
    from jsonb_array_elements(p_dates) with ordinality as list(e, position)
    where e->>'id' is not null and jsonb_typeof(e->'when') = 'string' order by e->>'id', position desc
  ), merged as (
    select case when dates.id is null then item else jsonb_set(item, '{when}', dates.due) end as item, position, dates.id is not null as dated
    from jsonb_array_elements(v_plan) with ordinality as list(item, position)
    left join dates on dates.id = item->>'id' and (dates.seen is null or item->>'when' = dates.seen)
  )
  -- In day order, as the app shows a dated plan; items on the same day keep the order they had.
  select coalesce(jsonb_agg(item order by (item->>'when') collate "C", position), '[]'::jsonb), count(*) filter (where dated)
    into v_plan, v_matched from merged;
  if v_matched > 0 then update public.launch_plans set plan = v_plan where talk_id = p_talk and user_id = v_user; end if;
  return v_matched;
end $$;
revoke all on function public.save_launch_plan_dates(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_launch_plan_dates(uuid, jsonb) to authenticated, service_role;

-- Finding 18: one clip plan per talk, enforced by the database, so two first saves at the same moment cannot both
-- succeed. Until ASTRA-33 every save added a row and the app only ever showed the newest; those older rows are moved
-- to a closed table (nothing is thrown away) so the unique index can be made.
create table if not exists public.clip_plans_superseded_0034 (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  talk_id uuid not null,
  clips jsonb not null,
  created_at timestamptz not null,
  revision integer,
  moved_at timestamptz not null default now()
);
alter table public.clip_plans_superseded_0034 enable row level security;
revoke all on public.clip_plans_superseded_0034 from public, anon, authenticated;
grant select on public.clip_plans_superseded_0034 to service_role;

do $$
declare moved integer;
begin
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
    insert into public.audit_log (action, resource_type, details) values ('clip_plans.superseded_moved', 'clip_plan', jsonb_build_object('moved', moved));
  end if;
end $$;
create unique index if not exists clip_plans_one_per_talk on public.clip_plans (talk_id);

-- ===================================================================================================
-- S7. Catalogue
-- ===================================================================================================

-- Finding 15: a queued change to a call remembers the event the call belonged to when the change was queued. If the
-- call has moved to another event by the time a curator approves it, nothing is published.
alter table public.import_diffs add column if not exists event_id uuid;

-- The app sends the event it compared against. A row that comes without one (an older app version) is given the
-- call's event as it is when the row is written.
create or replace function public.import_diffs_stamp_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.entity = 'call' and new.event_id is null then
    select c.event_id into new.event_id from public.application_calls c where c.call_id = new.record_key;
  end if;
  return new;
end $$;
revoke all on function public.import_diffs_stamp_event() from public, anon, authenticated;
drop trigger if exists import_diffs_stamp_event on public.import_diffs;
create trigger import_diffs_stamp_event before insert on public.import_diffs
for each row execute function public.import_diffs_stamp_event();

-- Changes already waiting: the call's present event is recorded only where nothing says the call may have moved
-- since the change was queued (no merge into that event, no approved move of the call). The others stay without an
-- event and cannot be approved; the next import queues them again against the right event.
update public.import_diffs d set event_id = c.event_id
from public.application_calls c
where d.entity = 'call' and d.status = 'pending' and d.event_id is null and c.call_id = d.record_key
  and not exists (select 1 from public.audit_log a
    where a.action = 'event.merge' and a.resource_id = c.event_id::text and a.created_at >= d.created_at)
  and not exists (select 1 from public.import_diffs m
    where m.entity = 'call' and m.record_key = d.record_key and m.field = 'event_id' and m.status = 'accepted' and m.decided_at >= d.created_at);

-- As in 0032, with one change: a queued change to a call is applied only to the event it was queued for.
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
        -- The call moved to another event after this change was queued (finding 15). A move of the call itself is
        -- checked against its own before-value below.
        if d.field not in ('*', 'event_id') and (d.event_id is null or c.event_id is distinct from d.event_id) then return 'conflict'; end if;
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

-- Finding 22: "Keep both" is a decision about one pair of events, and is stored as one. The review flag on an event
-- is cleared only when no pair of that event is left for a curator to look at.
create table if not exists public.event_dedup_decisions (
  event_a uuid not null references public.events(id) on delete cascade,
  event_b uuid not null references public.events(id) on delete cascade,
  decision text not null default 'keep_both' check (decision in ('keep_both')),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz not null default now(),
  primary key (event_a, event_b),
  check (event_a < event_b)
);
create index if not exists event_dedup_decisions_b_idx on public.event_dedup_decisions (event_b);
alter table public.event_dedup_decisions enable row level security;
alter table public.event_dedup_decisions force row level security;
revoke all on public.event_dedup_decisions from public, anon, authenticated;
grant select on public.event_dedup_decisions to service_role;

-- True when the decision was new, or a flag was cleared. False when the pair is not there or was already decided
-- with nothing left to clear.
create or replace function public.keep_both_events(p_event uuid, p_other uuid, p_actor uuid default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare decided boolean; cleared integer;
begin
  if not (public.is_curator() or public.caller_is_server()) then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if p_event is null or p_other is null or p_event = p_other then return false; end if;
  perform 1 from public.events where id in (p_event, p_other) order by id for update;
  if (select count(*) from public.events where id in (p_event, p_other)) <> 2 then return false; end if;
  insert into public.event_dedup_decisions (event_a, event_b, decided_by)
  values (least(p_event, p_other), greatest(p_event, p_other), coalesce(p_actor, auth.uid()))
  on conflict do nothing;
  decided := found;
  update public.events e set needs_review = false
  where e.id in (p_event, p_other) and e.needs_review
    and not exists (
      select 1 from public.event_dedup_candidates(e.id) cand
      join public.events other on other.id = cand.candidate_id and not other.expired
      where not exists (select 1 from public.event_dedup_decisions k
        where k.event_a = least(e.id, cand.candidate_id) and k.event_b = greatest(e.id, cand.candidate_id)));
  get diagnostics cleared = row_count;
  if decided then
    insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (coalesce(p_actor, auth.uid()), 'curator', 'event.keep_both', 'event', p_event::text, jsonb_build_object('other', p_other, 'flags_cleared', cleared));
  end if;
  return decided or cleared > 0;
end $$;
revoke all on function public.keep_both_events(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.keep_both_events(uuid, uuid, uuid) to service_role;

-- ===================================================================================================
-- S8. Personalization (Batch B)
-- ===================================================================================================

-- Finding 25: "Keep mine" on a personalized suggestion is remembered in pitch_variants.fields->'__dismissed'.
-- The app read the whole fields object, added the key and wrote the whole object back, guarded by comparing the
-- object it had read. That comparison was sent in the request address and was left out for a personalization over
-- 6,000 characters, so two tabs dismissing different suggestions could both write from the same read and the later
-- write dropped the earlier choice.
-- This adds the one key in a single statement on the row as it is at that moment. Two calls at once queue on the row
-- and the second adds to what the first wrote, whatever the size of the personalization. The row is reached with the
-- caller's own rights (row level security), exactly as the direct update it replaces.
-- True when the personalization is the caller's (the key is then recorded, now or earlier); false when it is not there.
create or replace function public.dismiss_variant_field(p_variant uuid, p_key text) returns boolean
language plpgsql security invoker set search_path = public as $$
begin
  if p_key is null or btrim(p_key) = '' or length(p_key) > 80 or p_key = '__dismissed' then
    raise exception 'INVALID_KEY' using errcode = 'invalid_parameter_value';
  end if;
  update public.pitch_variants v
  set fields = jsonb_set(
    case when jsonb_typeof(v.fields) = 'object' then v.fields else '{}'::jsonb end,
    '{__dismissed}',
    (case when jsonb_typeof(v.fields->'__dismissed') = 'array' then v.fields->'__dismissed' else '[]'::jsonb end) || to_jsonb(p_key),
    true)
  where v.id = p_variant and v.user_id = auth.uid()
    -- coalesce: with no __dismissed key yet the test is null, and "not null" would skip the row.
    and not coalesce(jsonb_typeof(v.fields->'__dismissed') = 'array' and v.fields->'__dismissed' ? p_key, false);
  return exists (select 1 from public.pitch_variants v where v.id = p_variant and v.user_id = auth.uid());
end $$;
revoke all on function public.dismiss_variant_field(uuid, text) from public, anon;
grant execute on function public.dismiss_variant_field(uuid, text) to authenticated, service_role;
