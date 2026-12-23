-- Fable recheck follow-ups: review SLA counting and race-safe Stripe subscription mirroring.

create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb; v_month date := date_trunc('month', now() at time zone 'utc')::date;
begin
  perform public.assert_admin();
  select jsonb_build_object(
    'members_by_plan', (select coalesce(jsonb_object_agg(plan, n), '{}') from (select plan::text, count(*) n from public.memberships group by plan) m),
    'trials_active', (select count(*) from public.memberships where plan = 'spark' and trial_ends_at > now()),
    'active_subscriptions', (select count(*) from public.subscriptions where status in ('active', 'trialing', 'past_due')),
    'mrr_cents', (select coalesce(sum(public.monthly_value_cents(amount_cents, billing_period)), 0) from public.subscriptions where status in ('active', 'past_due')),
    'past_due', (select count(*) from public.subscriptions where status = 'past_due'),
    'founding_seats_remaining', public.founding_seats_remaining(),
    'founding_active', (select count(*) from public.memberships where founding_price and plan <> 'spark'),
    'allowances_this_month', (select jsonb_build_object(
        'idea_batches', coalesce(sum(idea_batches_used), 0), 'tailored_applications', coalesce(sum(tailored_applications_used), 0),
        'outlines', coalesce(sum(outlines_used), 0), 'script_drafts', coalesce(sum(script_drafts_used), 0), 'editing_passes', coalesce(sum(editing_passes_used), 0))
      from public.allowances where period_start = v_month),
    'ai_cost_this_month', (select coalesce(jsonb_agg(jsonb_build_object('action', action_key, 'calls', calls, 'cost_usd', cost, 'errors', errors) order by cost desc), '[]')
      from (select action_key, count(*) calls, round(sum(cost_usd)::numeric, 4) cost, count(*) filter (where status <> 'ok') errors
            from public.llm_calls where created_at >= v_month group by action_key) c),
    'ai_cost_total_usd', (select coalesce(round(sum(cost_usd)::numeric, 2), 0) from public.llm_calls where created_at >= v_month),
    'credits_settled_this_month', (select coalesce(sum(credits), 0) from public.credits_ledger where status = 'settled' and created_at >= v_month),
    'reviews_open', (select count(*) from public.reviews where status in ('purchased', 'assigned', 'in_progress')),
    -- The SLA begins when a member submits; a purchased review has no SLA yet.
    'reviews_overdue', (select count(*) from public.reviews where status in ('assigned', 'in_progress') and due_at < (now() at time zone 'utc')::date),
    'events_total', (select count(*) from public.events),
    'events_verified', (select count(*) from public.events where last_verified_at is not null),
    'events_with_deadline', (select count(*) from public.events where application_deadline is not null)
  ) into v;
  return v;
end $$;

-- When this subscription's end last took the member's plan away. Null while it has not, and cleared
-- again whenever the subscription returns to a held status, so a later end counts as a new lapse.
alter table public.subscriptions add column if not exists plan_lapsed_at timestamptz;

-- Writes a subscription mirror and applies the event ordering in the same statement. The conflict
-- branch locks the row, so two events handled at once are judged one after the other:
--  * an event older than the stored one is refused;
--  * an incomplete event that is not strictly newer cannot replace a held status (a late
--    customer.subscription.created carrying the same Stripe second as the activating update).
-- Returns true when the mirror was written.
create or replace function public.upsert_subscription_event(p_subscription jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; n integer;
begin
  s := jsonb_populate_record(null::public.subscriptions, p_subscription);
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
revoke execute on function public.upsert_subscription_event(jsonb) from public, authenticated, anon;
grant execute on function public.upsert_subscription_event(jsonb) to service_role;

-- Ends the member's plan because this subscription ended, at most once per end of the subscription.
-- Stripe keeps sending events for a subscription that stays unpaid, and sends the deletion after it;
-- without this each of them lapsed the plan again, which restarted the 30-day founding grace
-- (plan_ends_at = now) and sent another "plan ended" email. Returns true only when the plan was ended
-- by this call. The claim and the lapse are one transaction, so a failure leaves the claim open for the retry.
create or replace function public.lapse_plan_once(p_subscription text, p_user uuid, p_keep_founding boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_lapsed timestamptz; v_found boolean; v_plan public.plan_kind;
begin
  select plan_lapsed_at, true into v_lapsed, v_found from public.subscriptions where id = p_subscription for update;
  if coalesce(v_found, false) and v_lapsed is not null then return false; end if;
  update public.subscriptions set plan_lapsed_at = now() where id = p_subscription;
  -- A member already back on the free plan has nothing left to end: an earlier lapse (this subscription's
  -- or another one's) set the end date, and the grace keeps running from that first lapse.
  select plan into v_plan from public.memberships where user_id = p_user for update;
  if v_plan = 'spark' then return false; end if;
  perform public.lapse_plan(p_user, p_keep_founding);
  return true;
end $$;
revoke execute on function public.lapse_plan_once(text, uuid, boolean) from public, authenticated, anon;
grant execute on function public.lapse_plan_once(text, uuid, boolean) to service_role;
