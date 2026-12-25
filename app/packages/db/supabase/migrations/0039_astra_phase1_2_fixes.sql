-- 0039: Astra 6.3 High audit, Phase 1 and Phase 2. The database part of every fix. Re-runnable, like 0032 to 0038.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters and
-- return type. Where a call needs one more parameter, a second function with that parameter (and no defaults) stands
-- beside the first, so a call by parameter names always finds exactly one. Nothing in an earlier migration is edited.
-- No foreign key is added between two tables the app already embeds: a second path would make those reads ambiguous.
--
--   A1-H1  a prepaid renewal is judged by its own invoice, so a pause nobody here saw cannot make it free
--   A1-H2  only the invoice of that period settles an unpaid renewal, and a refunded or disputed one does not
--   A1-H3  a paid checkout whose price is not recognised is kept on a list for the team
--   A1-H4  the storage limit for applications is far above the 100 of the extension
--   A1-H5  saving a script never deletes a claim a person has reviewed
--   A1-M2  an invoice that arrives before its subscription is attached when the subscription arrives
--   A1-M6  the additional tools no longer use up the room of the named allowances
--   A1-M11 a corrected acceptance goes back to the acceptance that is still valid
--   A1-M12 a merge of two events takes the talks and the acceptance history along
--   A1-M13 a line that is said twice keeps two separate practice records
--   A1-M14 an import that began before a curator's correction does not replace it
--   A2-H1, A2-M2, A2-M3  the Idea Brief has a revision, its feedback belongs to one revision, and spaces do not count
--   A2-H3, A2-M5  a script draft remembers the outline it was started from, and an empty section is refused
--   A2-M1  an idea score belongs to the text that was scored
--   A2-M4  an outline without content cannot be finalized
--   A2-M11 the filming kit moves into a new Pitch Pack version
--   A2-M14, A2-M15  parking is a state of its own, and a sent application keeps its sent date
--   A2-M18 a timed run is saved for the version that was practiced
--   A2-M19, A2-M20  launch copy and bio lines are saved apart, onto the latest record
--   A2-M22 the free plan has one bio rewrite
--   A2-M25 past events are not open calls
--   A2-M26 a curator can clear a deadline
--   A2-M27, A2-M28  a merged event stays retired, and its pending organizer requests move to the event that was kept

-- ===================================================================================================
-- A1-H1, A1-H2, A1-M2. Prepaid renewals and their invoices
-- ===================================================================================================

-- stripe_subscription_id: the subscription Stripe names on the invoice, kept whether or not it is stored here yet.
-- period_start, period_end: what the invoice pays for (its subscription line), not the invoice's own window.
-- An invoice without a period was recorded before this migration, or by the app of before it.
alter table public.invoices
  add column if not exists stripe_subscription_id text,
  add column if not exists period_start timestamptz,
  add column if not exists period_end timestamptz;
create index if not exists invoices_stripe_subscription_idx on public.invoices (stripe_subscription_id) where stripe_subscription_id is not null;
update public.invoices set stripe_subscription_id = subscription_id where stripe_subscription_id is null and subscription_id is not null;

-- The invoice of the period that ends at p_period_end was really paid and the money is still here. An invoice whose
-- period is not known counts by the rule of 0038: paid after the period began, and at least a third of the price.
create or replace function public.renewal_was_paid(p_subscription text, p_period_end timestamptz, p_since timestamptz, p_amount_cents integer) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.invoices i
    where (i.subscription_id = p_subscription or i.stripe_subscription_id = p_subscription)
      and i.paid_at is not null and i.status = 'paid'
      and case when i.period_end is not null then i.period_end between p_period_end - interval '1 day' and p_period_end + interval '1 day'
        else i.paid_at >= p_since and i.amount_paid_cents > 0 and i.amount_paid_cents::bigint * 3 >= p_amount_cents end)
$$;
revoke all on function public.renewal_was_paid(text, timestamptz, timestamptz, integer) from public, anon, authenticated;

-- The invoice of that period when Stripe gave up on it: voided (what a pause does) or written off. Null when there is none.
create or replace function public.renewal_given_up(p_subscription text, p_period_end timestamptz) returns public.invoices
language sql stable security definer set search_path = public as $$
  select i from public.invoices i
  where (i.subscription_id = p_subscription or i.stripe_subscription_id = p_subscription)
    and i.paid_at is null and i.status in ('void', 'uncollectible')
    and i.period_end between p_period_end - interval '1 day' and p_period_end + interval '1 day'
  order by i.last_event_created desc nulls last, i.id limit 1
$$;
revoke all on function public.renewal_given_up(text, timestamptz) from public, anon, authenticated;

-- What was paid for before a period that was given up. Two unpaid periods in a row lead back to the last paid one.
create or replace function public.covered_before(p_subscription text, p_from timestamptz, p_amount_cents integer) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare edge timestamptz := p_from; earlier public.invoices;
begin
  for i in 1..24 loop
    earlier := public.renewal_given_up(p_subscription, edge);
    exit when earlier.id is null or earlier.period_start is null or earlier.period_start >= edge
      or public.renewal_was_paid(p_subscription, edge, earlier.period_start, p_amount_cents);
    edge := earlier.period_start;
  end loop;
  return edge;
end $$;
revoke all on function public.covered_before(text, timestamptz, integer) from public, anon, authenticated;

-- As in 0038, and also when the invoice of the new period is on record as given up, whether or not a pause was ever seen.
create or replace function public.note_unpaid_renewal() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  paused_to timestamptz := greatest(old.paused_until, new.paused_until);
  began timestamptz;
  given_up public.invoices;
begin
  if new.current_period_end is distinct from old.current_period_end or new.billing_period is distinct from old.billing_period then
    -- The renewal instant, or the moment a plan was changed part way through a period.
    began := least(old.current_period_end, coalesce(new.observed_at, now()));
    given_up := public.renewal_given_up(new.id, new.current_period_end);
    if new.billing_period <> 'monthly' and new.status in ('active', 'trialing', 'past_due')
      and (given_up.id is not null or (new.current_period_end > old.current_period_end and paused_to > began))
      and not public.renewal_was_paid(new.id, new.current_period_end, began, new.amount_cents) then
      new.covered_until := case
        when old.unpaid_period_end >= old.current_period_end then old.covered_until
        when new.current_period_end > old.current_period_end then old.current_period_end
        else coalesce(given_up.period_start, old.current_period_end) end;
      new.unpaid_period_end := new.current_period_end;
      new.unpaid_since := began;
      insert into public.audit_log (action, resource_type, resource_id, details)
      values ('billing.renewal_not_charged', 'subscription', new.id, jsonb_build_object('user_id', new.user_id,
        'covered_until', new.covered_until, 'period_end', new.current_period_end, 'billing_period', new.billing_period, 'invoice', given_up.id));
    elsif new.unpaid_period_end is not null then
      -- A later period that was charged as usual, or a change back to a monthly plan.
      new.unpaid_period_end := null; new.covered_until := null; new.unpaid_since := null;
    end if;
  end if;
  if new.unpaid_period_end is not null then new.paid_through := least(new.paid_through, new.covered_until); end if;
  return new;
end $$;
revoke all on function public.note_unpaid_renewal() from public, anon, authenticated;
drop trigger if exists subscriptions_unpaid_renewal on public.subscriptions;
create trigger subscriptions_unpaid_renewal before update on public.subscriptions
for each row execute function public.note_unpaid_renewal();

-- The news that a renewal was given up can come after the subscription has moved on. Then the period is taken back here.
create or replace function public.withdraw_unpaid_renewal(p_subscription text) returns void
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; given_up public.invoices; covered timestamptz;
begin
  select * into s from public.subscriptions where id = p_subscription for update;
  if not found or s.billing_period = 'monthly' or s.status not in ('active', 'trialing', 'past_due')
    or s.unpaid_period_end = s.current_period_end then return; end if;
  given_up := public.renewal_given_up(s.id, s.current_period_end);
  if given_up.id is null or given_up.period_start is null
    or public.renewal_was_paid(s.id, s.current_period_end, given_up.period_start, s.amount_cents) then return; end if;
  covered := public.covered_before(s.id, given_up.period_start, s.amount_cents);
  update public.subscriptions set unpaid_period_end = s.current_period_end, covered_until = covered, unpaid_since = given_up.period_start where id = s.id;
  if public.is_projected_subscription(s.user_id, s.id) then
    update public.memberships set plan_ends_at = covered
    where user_id = s.user_id and plan in ('founding', 'regular') and plan_ends_at = s.current_period_end;
  end if;
  insert into public.audit_log (action, resource_type, resource_id, details)
  values ('billing.renewal_not_charged', 'subscription', s.id, jsonb_build_object('user_id', s.user_id,
    'covered_until', covered, 'period_end', s.current_period_end, 'billing_period', s.billing_period, 'invoice', given_up.id));
end $$;
revoke all on function public.withdraw_unpaid_renewal(text) from public, anon, authenticated;

-- As in 0038, with two changes: only the invoice of the unpaid period settles it, and an invoice that was given up
-- takes its period back. While an invoice is being written (record_invoice_event) this waits for its final status.
create or replace function public.settle_unpaid_renewal() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype; v_subscription text := coalesce(new.subscription_id, new.stripe_subscription_id);
begin
  if v_subscription is null or coalesce(current_setting('app.writing_invoice', true), '') = 'on' then return null; end if;
  if new.paid_at is null then
    if new.status in ('void', 'uncollectible') then perform public.withdraw_unpaid_renewal(v_subscription); end if;
    return null;
  end if;
  select * into s from public.subscriptions where id = v_subscription and unpaid_period_end is not null for update;
  if not found or not public.renewal_was_paid(s.id, s.unpaid_period_end, s.unpaid_since, s.amount_cents) then return null; end if;
  update public.subscriptions set unpaid_period_end = null, covered_until = null, unpaid_since = null,
    paid_through = case when status in ('active', 'trialing') then current_period_end else paid_through end where id = s.id;
  if s.status in ('active', 'trialing') and public.is_projected_subscription(s.user_id, s.id) then
    update public.memberships set plan_ends_at = s.current_period_end
    where user_id = s.user_id and plan in ('founding', 'regular') and plan_ends_at = s.covered_until;
  end if;
  return null;
end $$;
revoke all on function public.settle_unpaid_renewal() from public, anon, authenticated;
drop trigger if exists invoices_settle_unpaid_renewal on public.invoices;
create trigger invoices_settle_unpaid_renewal after insert or update of amount_paid_cents, paid_at, subscription_id, stripe_subscription_id, period_end, status on public.invoices
for each row execute function public.settle_unpaid_renewal();

-- A subscription that has just been stored picks up the invoices that came before it. The payment lock is the one
-- record_invoice_event holds, so an invoice being written at the same moment is not missed by both.
create or replace function public.adopt_early_invoices() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  if not exists (select 1 from public.founding_seat_reservations r where r.subscription_id = new.id and r.resolution = 'duplicate') then
    update public.invoices set subscription_id = new.id
    where stripe_subscription_id = new.id and subscription_id is null and user_id = new.user_id;
    perform public.withdraw_unpaid_renewal(new.id);
  end if;
  return null;
end $$;
revoke all on function public.adopt_early_invoices() from public, anon, authenticated;
drop trigger if exists subscriptions_adopt_invoices on public.subscriptions;
create trigger subscriptions_adopt_invoices after insert on public.subscriptions
for each row execute function public.adopt_early_invoices();

-- As in 0033, with the subscription Stripe names and the period the invoice pays for. p_invoice also takes:
--   stripe_subscription_id, period_start, period_end, and the status "void" or "uncollectible" (without paid_at)
-- The member's plan lock is taken first, then the payment lock: the order in which a subscription update takes them.
create or replace function public.record_invoice_event(p_invoice jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  incoming public.invoices%rowtype := jsonb_populate_record(null::public.invoices, p_invoice);
  previous public.invoices%rowtype;
  incoming_paid boolean := incoming.paid_at is not null;
begin
  perform pg_advisory_xact_lock(hashtextextended('plan_checkout:' || incoming.user_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('stripe_payment_projection', 0));
  perform public.save_invoice_payment_links(p_invoice->'payment_links');
  select * into previous from public.invoices where id = incoming.id for update;
  if not incoming_paid and (previous.paid_at is not null or previous.status in ('paid', 'refunded', 'disputed')) then
    perform public.reconcile_invoice_payments(incoming.id);
    return false;
  end if;
  if previous.last_event_created > incoming.last_event_created
     and (not incoming_paid or previous.paid_at is not null) then
    perform public.reconcile_invoice_payments(incoming.id);
    return false;
  end if;

  incoming.stripe_payment_intent_id := coalesce(incoming.stripe_payment_intent_id, previous.stripe_payment_intent_id);
  incoming.stripe_subscription_id := coalesce(incoming.stripe_subscription_id, previous.stripe_subscription_id, incoming.subscription_id, previous.subscription_id);
  incoming.subscription_id := coalesce(incoming.subscription_id, previous.subscription_id, (select s.id from public.subscriptions s
    where s.id = incoming.stripe_subscription_id and s.user_id = incoming.user_id
      and not exists (select 1 from public.founding_seat_reservations r where r.subscription_id = s.id and r.resolution = 'duplicate')));
  perform set_config('app.writing_invoice', 'on', true);
  insert into public.invoices (id, user_id, subscription_id, stripe_payment_intent_id, amount_paid_cents, tax_cents,
    status, hosted_invoice_url, paid_at, refunded_cents, last_event_created, stripe_subscription_id, period_start, period_end)
  values (incoming.id, incoming.user_id, incoming.subscription_id,
    incoming.stripe_payment_intent_id, incoming.amount_paid_cents, incoming.tax_cents,
    case when incoming_paid then 'paid' else incoming.status end,
    coalesce(incoming.hosted_invoice_url, previous.hosted_invoice_url), coalesce(previous.paid_at, incoming.paid_at),
    0, greatest(incoming.last_event_created, previous.last_event_created), incoming.stripe_subscription_id,
    coalesce(incoming.period_start, previous.period_start), coalesce(incoming.period_end, previous.period_end))
  on conflict (id) do update set
    subscription_id = excluded.subscription_id, stripe_payment_intent_id = excluded.stripe_payment_intent_id,
    amount_paid_cents = excluded.amount_paid_cents, tax_cents = excluded.tax_cents, status = excluded.status,
    hosted_invoice_url = excluded.hosted_invoice_url, paid_at = excluded.paid_at, refunded_cents = excluded.refunded_cents,
    last_event_created = excluded.last_event_created, stripe_subscription_id = excluded.stripe_subscription_id,
    period_start = excluded.period_start, period_end = excluded.period_end;
  perform set_config('app.writing_invoice', 'off', true);

  if incoming.stripe_payment_intent_id is not null and incoming.amount_paid_cents > 0
    and not exists (select 1 from public.stripe_invoice_payments where invoice_id = incoming.id) then
    insert into public.stripe_invoice_payments values (incoming.id, incoming.stripe_payment_intent_id, incoming.amount_paid_cents)
    on conflict do nothing;
  end if;
  -- Writes the final status (paid, refunded or disputed). The renewal is judged on that write.
  perform public.reconcile_invoice_payments(incoming.id);

  -- This projection uses open for a failed invoice. Email only the first transition into that state.
  return not incoming_paid and incoming.status = 'open' and previous.status is distinct from 'open' and (select refunded_cents = 0 from public.invoices where id = incoming.id);
end $$;
revoke all on function public.record_invoice_event(jsonb) from public, anon, authenticated;
grant execute on function public.record_invoice_event(jsonb) to service_role;

-- Invoices already stored without a subscription. Every invoice here is a subscription's, so when the member has had
-- exactly one subscription and never a refunded duplicate, there is no doubt which one it is.
update public.invoices i set subscription_id = s.id, stripe_subscription_id = s.id
from public.subscriptions s
where i.subscription_id is null and i.stripe_subscription_id is null and s.user_id = i.user_id
  and (select count(*) from public.subscriptions o where o.user_id = i.user_id) = 1
  and not exists (select 1 from public.founding_seat_reservations r where r.user_id = i.user_id and r.resolution = 'duplicate');

-- ===================================================================================================
-- A1-H3. A paid checkout nobody can match to a product
-- ===================================================================================================

-- One row per Stripe checkout (or subscription) that was made by this app, is paid, and whose price is not one the app
-- knows. The webhook fails on it, so Stripe sends it again. The row stays for the team until it is matched.
create table if not exists public.unmatched_checkouts (
  id text primary key,                             -- the Stripe checkout session, or the subscription
  kind text not null check (kind in ('checkout', 'subscription')),
  user_id uuid references auth.users(id) on delete set null,
  event_id text,
  price_id text,
  amount_cents integer,
  subscription_id text,
  payment_intent_id text,
  attempts integer not null default 1,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz
);
alter table public.unmatched_checkouts enable row level security;
alter table public.unmatched_checkouts force row level security;
revoke all on table public.unmatched_checkouts from public, anon, authenticated;
grant select, insert, update, delete on table public.unmatched_checkouts to service_role;

-- True the first time (or when it is back after being matched), so the team is alerted once and not on every retry.
create or replace function public.note_unmatched_checkout(p_checkout jsonb) returns boolean
language plpgsql security definer set search_path = public as $$
declare c public.unmatched_checkouts := jsonb_populate_record(null::public.unmatched_checkouts, p_checkout - 'user_id'); was public.unmatched_checkouts;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if nullif(c.id, '') is null or c.kind is null then raise exception 'INVALID_CHECKOUT' using errcode = 'invalid_parameter_value'; end if;
  perform pg_advisory_xact_lock(hashtextextended('unmatched_checkout:' || c.id, 0));
  select * into was from public.unmatched_checkouts where id = c.id;
  insert into public.unmatched_checkouts as u (id, kind, user_id, event_id, price_id, amount_cents, subscription_id, payment_intent_id)
  values (c.id, c.kind, (select a.id from auth.users a where a.id::text = p_checkout->>'user_id'), c.event_id, c.price_id, c.amount_cents, c.subscription_id, c.payment_intent_id)
  on conflict (id) do update set event_id = excluded.event_id, price_id = excluded.price_id, amount_cents = coalesce(excluded.amount_cents, u.amount_cents),
    subscription_id = coalesce(excluded.subscription_id, u.subscription_id), payment_intent_id = coalesce(excluded.payment_intent_id, u.payment_intent_id),
    attempts = u.attempts + 1, last_seen_at = now(), resolved_at = null;
  return was.id is null or was.resolved_at is not null;
end $$;
revoke all on function public.note_unmatched_checkout(jsonb) from public, anon, authenticated;
grant execute on function public.note_unmatched_checkout(jsonb) to service_role;

create or replace function public.resolve_unmatched_checkout(p_id text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  update public.unmatched_checkouts set resolved_at = now() where id = p_id and resolved_at is null;
  return found;
end $$;
revoke all on function public.resolve_unmatched_checkout(text) from public, anon, authenticated;
grant execute on function public.resolve_unmatched_checkout(text) to service_role;

-- As in 0033, and two lists for the team: 'unmatched_checkouts' (still open) and 'unpaid_renewals'.
create or replace function public.admin_billing() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  perform public.assert_admin();
  select jsonb_build_object(
    'founding_seats_remaining', public.founding_seats_remaining(),
    'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'email', u.email, 'status', s.status, 'plan', s.plan, 'period', s.billing_period, 'founding', s.founding_price,
        'amount_cents', s.amount_cents, 'monthly_cents', public.monthly_value_cents(s.amount_cents, s.billing_period), 'period_end', s.current_period_end, 'cancel_at', s.cancel_at, 'canceled_at', s.canceled_at) order by s.created_at desc), '[]')
      from (select * from public.subscriptions order by created_at desc limit 200) s join auth.users u on u.id = s.user_id),
    -- Members Stripe is charging for more than one plan: [{user_id, email, subscriptions: [id, ...]}]
    'overlapping_subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('user_id', o.user_id, 'email', u.email, 'subscriptions', o.ids) order by u.email), '[]')
      from (select s.user_id, jsonb_agg(s.id order by s.created_at, s.id) as ids from public.subscriptions s
        where s.status in ('active', 'trialing', 'past_due')
          and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = s.id and d.resolution = 'duplicate')
        group by s.user_id having count(*) > 1) o join auth.users u on u.id = o.user_id),
    'unmatched_checkouts', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'kind', c.kind, 'email', u.email, 'price_id', c.price_id, 'amount_cents', c.amount_cents,
        'attempts', c.attempts, 'first_seen_at', c.first_seen_at, 'last_seen_at', c.last_seen_at) order by c.first_seen_at desc), '[]')
      from public.unmatched_checkouts c left join auth.users u on u.id = c.user_id where c.resolved_at is null),
    'unpaid_renewals', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'email', u.email, 'status', s.status, 'period', s.billing_period,
        'covered_until', s.covered_until, 'unpaid_period_end', s.unpaid_period_end) order by s.covered_until), '[]')
      from public.subscriptions s join auth.users u on u.id = s.user_id where s.unpaid_period_end is not null and s.status in ('active', 'trialing', 'past_due')),
    'invoices', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', u.email, 'amount_paid_cents', i.amount_paid_cents, 'tax_cents', i.tax_cents, 'refunded_cents', i.refunded_cents, 'disputed_cents', i.disputed_cents, 'status', i.status, 'paid_at', i.paid_at, 'url', i.hosted_invoice_url) order by i.created_at desc), '[]')
      from (select * from public.invoices order by created_at desc limit 100) i join auth.users u on u.id = i.user_id),
    'addons', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'email', u.email, 'kind', a.kind, 'amount_cents', a.amount_cents, 'purchased_at', a.purchased_at, 'refunded_at', a.refunded_at,
        'review_status', (select r.status from public.reviews r where r.purchase_id = a.id limit 1), 'due_at', (select r.due_at from public.reviews r where r.purchase_id = a.id limit 1)) order by a.purchased_at desc), '[]')
      from public.addon_purchases a join auth.users u on u.id = a.user_id),
    'revenue_this_month_cents', (select coalesce(sum(greatest(amount_paid_cents - refunded_cents - disputed_cents, 0)), 0) from public.invoices where paid_at >= date_trunc('month', now())),
    'tax_this_month_cents', (select coalesce(sum(tax_cents), 0) from public.invoices where paid_at >= date_trunc('month', now())),
    -- An older entry keyed by invoice repeats the entry keyed by that invoice's payment; count the payment's.
    'refunds_this_month_cents', (select coalesce(sum(f.delta_cents), 0) from public.stripe_refund_flows f
      where f.refunded_at >= date_trunc('month', now()) and not exists (
        select 1 from public.stripe_invoice_payments p join public.stripe_refund_flows paid on paid.object_id = p.payment_id
        where p.invoice_id = f.object_id and p.payment_id <> f.object_id)),
    'disputes_this_month_cents', (select coalesce(sum(amount_cents), 0) from public.stripe_payment_disputes
      where state in ('withdrawn', 'lost') and event_created >= date_trunc('month', now()))
  ) into v;
  return v;
end $$;
revoke all on function public.admin_billing() from public, anon;
grant execute on function public.admin_billing() to authenticated, service_role;

-- ===================================================================================================
-- A1-H4. Room for applications
-- ===================================================================================================

-- As in 0019, with 1,000 applications instead of 100. The extension counts 100 applications that were ready when they
-- were sent; parked, declined and past ones are kept too and must never stop a member before that count.
create or replace function public.enforce_member_row_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer; lim integer; uid uuid := coalesce((to_jsonb(new)->>'user_id')::uuid, (to_jsonb(new)->>'owner_id')::uuid);
begin
  if uid is null then return new; end if;
  if not public.caller_may_act_for(uid) then return new; end if; -- let RLS WITH CHECK reject cross-user inserts
  lim := case tg_table_name
    when 'talks' then 50 when 'ideas' then 500 when 'idea_dossiers' then 20 when 'idea_expansions' then 500
    when 'idea_briefs' then 100 when 'outlines' then 100 when 'prior_stages' then 100 when 'writing_samples' then 20
    when 'applications' then 1000 when 'target_list' then 50 when 'scripts' then 50
    when 'script_versions' then 500 when 'outline_versions' then 300 when 'pitch_packs' then 100
    when 'pitch_variants' then 1000 when 'claims' then 5000 else null end;
  if lim is null then return new; end if;
  execute format('select count(*) from public.%I where user_id = $1', tg_table_name) into n using uid;
  if n >= lim then raise exception 'MEMBER_ROW_LIMIT:%', lim using errcode = 'check_violation'; end if;
  return new;
end $$;
revoke all on function public.enforce_member_row_limit() from public, anon, authenticated;

-- ===================================================================================================
-- A1-H5. Reviewed claims are never deleted by a save
-- ===================================================================================================

-- Touched by a person: a status, a source or a note was set. The same rule as in replace_factcheck_claims.
create or replace function public.claim_is_reviewed(c public.claims) returns boolean
language sql immutable set search_path = public as $$
  select c.reviewed_at is not null
    or not (c.source_url is null and (c.status = 'needs_source' or (c.status = 'firsthand_account' and c.claim_type is not distinct from 'firsthand')))
$$;
revoke all on function public.claim_is_reviewed(public.claims) from public, anon, authenticated;
grant execute on function public.claim_is_reviewed(public.claims) to authenticated, service_role;

-- As in 0038, with three changes. For each wording the claims come from one version: the newest one a person reviewed
-- it in, else the newest. All different reviews of that wording in that version come along. And near the cap on stored
-- claims, room is counted first and made only from spare copies nobody has reviewed. A claim that still does not fit
-- stays with its own version, where the next save finds it again. Saving a script never fails because of this.
create or replace function public.carry_claims_to_new_version() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_text text; v_have integer; v_locked uuid; v_kept public.claims[]; v_placed text[] := '{}'; k public.claims; v_freed integer;
begin
  if not exists (select 1 from public.claims c join public.script_versions sv on sv.id = c.script_version_id
    where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id) then return null; end if;
  select ' ' || public.plain_words(string_agg(s->>'text', ' ' order by ord)) || ' ' into v_text
    from jsonb_array_elements(case when jsonb_typeof(new.doc->'sections') = 'array' then new.doc->'sections' else '[]'::jsonb end) with ordinality as t(s, ord);
  with fits as (
    select c, public.plain_words(c.text) as words, public.claim_is_reviewed(c) as reviewed, sv.version
    from public.claims c join public.script_versions sv on sv.id = c.script_version_id
    where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id and public.plain_words(c.text) <> ''
      and (position(' ' || public.plain_words(c.text) || ' ' in v_text) > 0
        or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(sv.doc->'sections') = 'array' then sv.doc->'sections' else '[]'::jsonb end) o
          join jsonb_array_elements(case when jsonb_typeof(new.doc->'sections') = 'array' then new.doc->'sections' else '[]'::jsonb end) n on n->>'id' = o->>'id'
          where o->>'id' = c.section_id and coalesce(btrim(o->>'text'), '') <> '' and public.normalize_ws(o->>'text') = public.normalize_ws(n->>'text')))
  ), best as (
    select distinct on (words) words, version, reviewed from fits order by words, reviewed desc, version desc
  ), chosen as (
    select distinct on (f.words, case when f.reviewed then concat_ws(E'\x1f', (f.c).section_id, (f.c).status::text, (f.c).source_url, (f.c).note) end) f.c, f.words, f.reviewed
    from fits f join best b on b.words = f.words and b.version = f.version and b.reviewed = f.reviewed
    order by f.words, case when f.reviewed then concat_ws(E'\x1f', (f.c).section_id, (f.c).status::text, (f.c).source_url, (f.c).note) end, (f.c).created_at, (f.c).id
  )
  select coalesce(array_agg(chosen.c order by chosen.reviewed desc, chosen.words, (chosen.c).created_at), '{}') into v_kept from chosen;
  if cardinality(v_kept) = 0 then return null; end if;
  select count(*) into v_have from public.claims where user_id = new.user_id;
  select locked_version_id into v_locked from public.scripts where id = new.script_id;

  foreach k in array v_kept loop
    if v_have >= 4900 then
      -- Full: this claim takes the place of one spare copy of itself, or waits in its own version.
      delete from public.claims where id = (select c.id from public.claims c join public.script_versions sv on sv.id = c.script_version_id
        where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id and sv.id is distinct from v_locked
          and not public.claim_is_reviewed(c) and public.plain_words(c.text) = public.plain_words(k.text) order by sv.version, c.id limit 1);
      continue when not found;
      v_have := v_have - 1;
    end if;
    insert into public.claims (user_id, script_version_id, section_id, text, claim_type, risk, status, source_url, note, r5_flag, overclaim_flag, created_at, reviewed_at)
    values (k.user_id, new.id, k.section_id, k.text, k.claim_type, k.risk, k.status, k.source_url, k.note, k.r5_flag, k.overclaim_flag, k.created_at, k.reviewed_at);
    v_have := v_have + 1;
    v_placed := v_placed || public.plain_words(k.text);
  end loop;

  -- Close to the cap: the oldest spare copies of what was just written go, as many as needed.
  if v_have > 4500 then
    delete from public.claims where id in (select c.id from public.claims c join public.script_versions sv on sv.id = c.script_version_id
      where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id and sv.id is distinct from v_locked
        and not public.claim_is_reviewed(c) and public.plain_words(c.text) = any(v_placed) order by sv.version, c.id limit v_have - 4500);
  end if;
  return null;
end $$;
revoke all on function public.carry_claims_to_new_version() from public, anon, authenticated;

-- ===================================================================================================
-- A1-M13. Lines that are said more than once
-- ===================================================================================================

-- As in 0038. An old beat is now the same beat when its words, its section and its place among equal lines of that
-- section are the same. Lines left over on both sides (a section was moved or renamed) are paired in their order. One
-- old beat therefore never gives its progress to two lines of the new map.
create or replace function public.build_beat_map(p_version uuid, p_beats jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_script public.scripts%rowtype; v_doc jsonb; v_script_text text; v_beats_text text; n integer; v_known jsonb;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select s.* into v_script from public.scripts s join public.script_versions sv on sv.script_id = s.id
    where sv.id = p_version and s.user_id = v_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.require_member_access(v_user);
  if v_script.locked_version_id is distinct from p_version then
    raise exception 'SCRIPT_NOT_LOCKED: the beat map is built from the locked version' using errcode = 'check_violation';
  end if;
  if p_beats is null or jsonb_typeof(p_beats) <> 'array' or jsonb_array_length(p_beats) = 0 then
    raise exception 'BEATS_EMPTY' using errcode = 'invalid_parameter_value';
  end if;
  select doc into v_doc from public.script_versions where id = p_version;
  select public.normalize_ws(string_agg(s->>'text', ' ' order by ord)) into v_script_text
    from jsonb_array_elements(v_doc->'sections') with ordinality as t(s, ord);
  select public.normalize_ws(string_agg(b->>'text', ' ' order by (b->>'order')::int)) into v_beats_text
    from jsonb_array_elements(p_beats) b;
  if v_script_text is distinct from v_beats_text then
    raise exception 'BEATS_MISMATCH: the beats must reproduce the script word for word' using errcode = 'check_violation';
  end if;
  -- Read before the beats of this version are replaced: building the map again keeps progress too. The result is keyed
  -- by the order of the new beat.
  with old_beats as (
    select sv.version, b."order" as spot, public.normalize_ws(b.text) as words, coalesce(b.section_id, '') as section,
      row_number() over (partition by b.script_version_id, public.normalize_ws(b.text), coalesce(b.section_id, '') order by b."order") as nth,
      bp.last_reviewed_at,
      jsonb_build_object('first_words', b.first_words, 'stage_note', b.stage_note, 'state', bp.state, 'interval_days', bp.interval_days,
        'next_review_at', bp.next_review_at, 'hits', bp.hits, 'misses', bp.misses, 'last_reviewed_at', bp.last_reviewed_at) as kept
    from public.beats b
    join public.script_versions sv on sv.id = b.script_version_id and sv.script_id = v_script.id
    left join public.beat_progress bp on bp.beat_id = b.id and bp.user_id = v_user
    where b.user_id = v_user
  ), new_beats as (
    select (b->>'order')::int as spot, public.normalize_ws(b->>'text') as words, coalesce(b->>'section_id', '') as section,
      row_number() over (partition by public.normalize_ws(b->>'text'), coalesce(b->>'section_id', '') order by (b->>'order')::int) as nth
    from jsonb_array_elements(p_beats) b
  ), same_place as (
    select distinct on (n.spot) n.spot, o.kept from new_beats n join old_beats o using (words, section, nth)
    order by n.spot, o.last_reviewed_at desc nulls last, o.version desc
  ), new_left as (
    select n.spot, n.words, row_number() over (partition by n.words order by n.spot) as nth
    from new_beats n where not exists (select 1 from same_place p where p.spot = n.spot)
  ), old_left as (
    select o.version, o.words, o.last_reviewed_at, o.kept, row_number() over (partition by o.version, o.words order by o.spot) as nth
    from old_beats o where not exists (select 1 from new_beats n where (n.words, n.section, n.nth) = (o.words, o.section, o.nth))
  ), moved as (
    select distinct on (n.spot) n.spot, o.kept from new_left n join old_left o using (words, nth)
    order by n.spot, o.last_reviewed_at desc nulls last, o.version desc
  )
  select coalesce(jsonb_object_agg(k.spot::text, k.kept), '{}'::jsonb) into v_known
    from (select * from same_place union all select * from moved) k;
  delete from public.beats where script_version_id = p_version and user_id = v_user;
  insert into public.beats (user_id, script_version_id, "order", section_id, text, first_words, purpose, target_seconds, stage_note)
  select v_user, p_version, (b->>'order')::int, b->>'section_id', b->>'text',
         coalesce(v_known->(b->>'order')->>'first_words', nullif(btrim(b->>'first_words'), ''), public.first_words(b->>'text')),
         left(coalesce(b->>'purpose', ''), 40), greatest(1, coalesce((b->>'target_seconds')::int, 1)),
         v_known->(b->>'order')->>'stage_note'
  from jsonb_array_elements(p_beats) b;
  get diagnostics n = row_count;
  insert into public.beat_progress (user_id, beat_id, state, interval_days, next_review_at, hits, misses, last_reviewed_at)
  select v_user, b.id, coalesce((k.kept->>'state')::public.beat_state, 'new'), coalesce((k.kept->>'interval_days')::int, 1),
    coalesce((k.kept->>'next_review_at')::date, (now() at time zone 'utc')::date), coalesce((k.kept->>'hits')::int, 0),
    coalesce((k.kept->>'misses')::int, 0), (k.kept->>'last_reviewed_at')::timestamptz
  from public.beats b cross join lateral (select v_known->(b."order"::text) as kept) k
  where b.script_version_id = p_version and b.user_id = v_user;
  perform public.record_activity(v_user, 'beat_map_built', v_script.talk_id);
  return n;
end $$;
revoke all on function public.build_beat_map(uuid, jsonb) from public, anon;
grant execute on function public.build_beat_map(uuid, jsonb) to authenticated, service_role;

-- ===================================================================================================
-- A2-H1, A2-M2, A2-M3. The Idea Brief
-- ===================================================================================================

-- The characters that say something: every run of white space counts as one, and none at the ends. The app counts the
-- same way (briefChars in lib/write/rules.ts).
create or replace function public.meaningful_chars(p text) returns integer
language sql immutable set search_path = public as $$
  select char_length(btrim(regexp_replace(coalesce(p, ''), '\s+', ' ', 'g')))
$$;
revoke all on function public.meaningful_chars(text) from public, anon;
grant execute on function public.meaningful_chars(text) to authenticated, service_role;

-- revision goes up whenever the answers change. Feedback on the old answers goes with them.
alter table public.idea_briefs add column if not exists revision integer not null default 1;

create or replace function public.idea_brief_count() returns trigger
language plpgsql set search_path = public as $$
begin
  new.char_count := coalesce((select sum(public.meaningful_chars(a.value #>> '{}')) from jsonb_each(coalesce(new.answers, '{}'::jsonb)) a), 0);
  if tg_op = 'UPDATE' then
    new.revision := old.revision;
    if new.answers is distinct from old.answers then
      new.revision := old.revision + 1;
      new.completeness := null;
    end if;
  end if;
  return new;
end $$;

-- Saved briefs that reach 500 characters only with spaces go back to draft; the words are untouched. Counts follow.
update public.idea_briefs b set is_draft = true
where not b.is_draft and (select coalesce(sum(public.meaningful_chars(a.value #>> '{}')), 0) from jsonb_each(b.answers) a) < 500;
update public.idea_briefs b set char_count = 0
where b.char_count is distinct from (select coalesce(sum(public.meaningful_chars(a.value #>> '{}')), 0) from jsonb_each(b.answers) a);

-- One save of the brief. The caller names the brief and the revision its screen was made from (both null when there was
-- none). Answers:
--   {"status": "saved", id, version, revision, is_draft, char_count}
--   {"status": "conflict", id, version, revision, is_draft, char_count, answers}   nothing was written; this is what is stored
-- A final save under 500 characters is refused by the table (idea_brief_minimum). Runs as the member, with RLS.
create or replace function public.save_idea_brief(p_talk uuid, p_brief uuid, p_revision integer, p_answers jsonb, p_final boolean) returns jsonb
language plpgsql set search_path = public as $$
declare b public.idea_briefs; v_final boolean := coalesce(p_final, false);
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'INVALID_ANSWERS' using errcode = 'invalid_parameter_value'; end if;
  -- The talk's row is the lock, also for the first brief of a talk.
  perform 1 from public.talks where id = p_talk and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  select * into b from public.idea_briefs where talk_id = p_talk and user_id = auth.uid() order by version desc limit 1;
  if b.id is distinct from p_brief or (b.id is not null and b.revision is distinct from p_revision) then
    -- The same answers saved again (a lost reply) are not a conflict.
    if b.id is null or b.answers is distinct from p_answers or b.is_draft is distinct from not v_final then
      return jsonb_build_object('status', 'conflict', 'id', b.id, 'version', b.version, 'revision', b.revision, 'is_draft', b.is_draft,
        'char_count', coalesce(b.char_count, 0), 'answers', coalesce(b.answers, '{}'::jsonb));
    end if;
  elsif b.id is null or (not b.is_draft and v_final and b.answers is distinct from p_answers) then
    insert into public.idea_briefs (user_id, talk_id, version, answers, is_draft)
    values (auth.uid(), p_talk, coalesce(b.version, 0) + 1, p_answers, not v_final) returning * into b;
  elsif b.answers is distinct from p_answers or b.is_draft is distinct from not v_final then
    update public.idea_briefs set answers = p_answers, is_draft = not v_final where id = b.id returning * into b;
  end if;
  return jsonb_build_object('status', 'saved', 'id', b.id, 'version', b.version, 'revision', b.revision, 'is_draft', b.is_draft, 'char_count', b.char_count);
end $$;
revoke all on function public.save_idea_brief(uuid, uuid, integer, jsonb, boolean) from public, anon;
grant execute on function public.save_idea_brief(uuid, uuid, integer, jsonb, boolean) to authenticated, service_role;

-- Feedback is stored only for the revision it was made from. False: the answers have changed since, nothing was stored.
create or replace function public.save_brief_completeness(p_brief uuid, p_revision integer, p_completeness jsonb) returns boolean
language plpgsql set search_path = public as $$
begin
  update public.idea_briefs set completeness = p_completeness where id = p_brief and user_id = auth.uid() and revision = p_revision;
  return found;
end $$;
revoke all on function public.save_brief_completeness(uuid, integer, jsonb) from public, anon;
grant execute on function public.save_brief_completeness(uuid, integer, jsonb) to authenticated, service_role;

-- ===================================================================================================
-- A2-M1. An idea score and the text it is about
-- ===================================================================================================

-- revision goes up when scored text changes, and the assessment goes: only who wrote each field (field_sources) stays.
-- An assessment made for another revision (score.idea_revision) is not stored either, whoever writes it. Scores from
-- before this migration are kept as they are.
alter table public.ideas add column if not exists revision integer not null default 1;

create or replace function public.keep_idea_score_current() returns trigger
language plpgsql set search_path = public as $$
begin
  new.revision := old.revision;
  if (new.title_working, new.throughline, new.belief_challenged, new.antagonist, new.evidence_notes, new.audience_action, new.why_this_speaker, new.talk_type)
    is distinct from (old.title_working, old.throughline, old.belief_challenged, old.antagonist, old.evidence_notes, old.audience_action, old.why_this_speaker, old.talk_type) then
    new.revision := old.revision + 1;
  end if;
  if jsonb_typeof(new.score) = 'object' and (new.revision <> old.revision
      or (new.score ? 'idea_revision' and new.score->>'idea_revision' is distinct from new.revision::text)) then
    new.score := case when jsonb_typeof(new.score->'field_sources') = 'object' then jsonb_build_object('field_sources', new.score->'field_sources') end;
  end if;
  return new;
end $$;
revoke all on function public.keep_idea_score_current() from public, anon, authenticated;
drop trigger if exists ideas_score_current on public.ideas;
create trigger ideas_score_current before update on public.ideas
for each row execute function public.keep_idea_score_current();

-- 'saved', or 'changed' when the idea was edited after it was read for scoring (nothing is stored).
create or replace function public.save_idea_score(p_idea uuid, p_revision integer, p_score jsonb) returns text
language plpgsql set search_path = public as $$
declare i public.ideas;
begin
  if p_score is null or jsonb_typeof(p_score) <> 'object' then raise exception 'INVALID_SCORE' using errcode = 'invalid_parameter_value'; end if;
  select * into i from public.ideas where id = p_idea and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if i.revision is distinct from p_revision then return 'changed'; end if;
  update public.ideas set score = (p_score - 'field_sources') || jsonb_build_object('idea_revision', i.revision)
    || case when jsonb_typeof(i.score->'field_sources') = 'object' then jsonb_build_object('field_sources', i.score->'field_sources') else '{}'::jsonb end
  where id = i.id;
  return 'saved';
end $$;
revoke all on function public.save_idea_score(uuid, integer, jsonb) from public, anon;
grant execute on function public.save_idea_score(uuid, integer, jsonb) to authenticated, service_role;

-- ===================================================================================================
-- A2-M4, A2-H3, A2-M5. The outline and the draft written from it
-- ===================================================================================================

-- A section is usable when it has a purpose or at least one talking point with words in it.
create or replace function public.outline_has_content(p_doc jsonb) returns boolean
language sql immutable set search_path = public as $$
  select exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p_doc->'sections') = 'array' then p_doc->'sections' else '[]'::jsonb end) s
    where public.meaningful_chars(s->>'purpose') > 0
      or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(s->'talking_points') = 'array' then s->'talking_points' else '[]'::jsonb end) p
        where public.meaningful_chars(p->>'text') > 0))
$$;
revoke all on function public.outline_has_content(jsonb) from public, anon;
grant execute on function public.outline_has_content(jsonb) to authenticated, service_role;

-- As in 0035, and an outline with nothing in it is refused (OUTLINE_EMPTY).
create or replace function public.finalize_outline(p_version uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_outline uuid; v_talk uuid; v_doc jsonb;
begin
  select o.id, o.talk_id into v_outline, v_talk from public.outline_versions ov
    join public.outlines o on o.id = ov.outline_id join public.talks t on t.id = o.talk_id
    where ov.id = p_version and ov.user_id = auth.uid() and o.user_id = auth.uid() and t.user_id = auth.uid()
    for update of o;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform 1 from public.outline_versions
    where id = p_version and outline_id = v_outline and user_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select doc into v_doc from public.outline_versions where id = p_version;
  if not public.outline_has_content(v_doc) then
    raise exception 'OUTLINE_EMPTY: add at least one section with a purpose or a talking point' using errcode = 'check_violation';
  end if;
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

-- scripts.draft_outline_version_id: the outline version the draft in progress was started from. A draft may only be
-- continued or finished while the script still stands on that version. Null while there is a draft means "not known",
-- which counts as different. Not a foreign key on purpose (see the top of this file).
do $$ begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.scripts'::regclass and attname = 'draft_outline_version_id' and not attisdropped) then
    alter table public.scripts add column draft_outline_version_id uuid;
    -- A draft that is older than the outline version it stands on was started from another one.
    update public.scripts s set draft_outline_version_id = s.outline_version_id
    from public.outline_versions v where v.id = s.outline_version_id and s.draft_id is not null and coalesce(s.draft_started_at, now()) >= v.created_at;
  end if;
end $$;

-- A new draft id is a new draft: it starts from the script's outline, unless the writer names another version (putting an
-- earlier draft back). For the same draft the origin never changes.
create or replace function public.keep_draft_origin() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.draft_id is null then new.draft_outline_version_id := null;
  elsif tg_op = 'INSERT' then new.draft_outline_version_id := coalesce(new.draft_outline_version_id, new.outline_version_id);
  elsif new.draft_id is not distinct from old.draft_id then new.draft_outline_version_id := old.draft_outline_version_id;
  elsif new.draft_outline_version_id is not distinct from old.draft_outline_version_id then new.draft_outline_version_id := new.outline_version_id;
  end if;
  return new;
end $$;
revoke all on function public.keep_draft_origin() from public, anon, authenticated;
drop trigger if exists scripts_draft_origin on public.scripts;
create trigger scripts_draft_origin before insert or update on public.scripts
for each row execute function public.keep_draft_origin();

-- As in 0033, and: the draft must be from the script's own outline (SCRIPT_OUTLINE_CHANGED), and a section without
-- words is not saved as written (SECTION_EMPTY).
create or replace function public.save_script_section(p_script uuid, p_draft uuid, p_section text, p_patch jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s public.scripts;
  spot integer;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid()
    and exists (select 1 from public.talks t where t.id = scripts.talk_id and t.user_id = auth.uid()) for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft then raise exception 'SCRIPT_DRAFT_CHANGED'; end if;
  if s.draft_outline_version_id is distinct from s.outline_version_id then raise exception 'SCRIPT_OUTLINE_CHANGED'; end if;
  if public.meaningful_chars(p_patch->>'text') = 0 then raise exception 'SECTION_EMPTY' using errcode = 'invalid_parameter_value'; end if;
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

create or replace function public.finish_script_draft(p_script uuid, p_draft uuid, p_revision bigint, p_metrics jsonb) returns jsonb
language plpgsql set search_path = public as $$
declare
  s public.scripts;
  v public.script_versions;
begin
  select * into s from public.scripts where id = p_script and user_id = auth.uid()
    and exists (select 1 from public.talks t where t.id = scripts.talk_id and t.user_id = auth.uid()) for update;
  if not found or p_draft is null or s.draft_id is distinct from p_draft or s.draft_revision is distinct from p_revision then
    raise exception 'SCRIPT_DRAFT_CHANGED';
  end if;
  if s.draft_outline_version_id is distinct from s.outline_version_id then raise exception 'SCRIPT_OUTLINE_CHANGED'; end if;
  if coalesce(jsonb_array_length(s.draft_doc->'sections'), 0) = 0 or exists (
    select 1 from jsonb_array_elements(s.draft_doc->'sections') part where public.meaningful_chars(part->>'text') = 0
  ) then raise exception 'SCRIPT_DRAFT_INCOMPLETE'; end if;
  perform 1 from public.outline_versions where id = s.outline_version_id and user_id = auth.uid() and status = 'final' for share;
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

-- ===================================================================================================
-- A2-M14, A2-M15. Parked, sent, and the date in between
-- ===================================================================================================

-- applications.parked_at: set aside before it was ever sent. Written only by the trigger below. A withdrawn application
-- without it was sent first. The backfill reads the state the way the app did, and also finds the ones that were parked
-- with a typed "Applied on" date. A sent application that lost its date gets the day its send was logged.
do $$ begin
  if not exists (select 1 from pg_attribute where attrelid = 'public.applications'::regclass and attname = 'parked_at' and not attisdropped) then
    alter table public.applications add column parked_at timestamptz;
    alter table public.applications disable trigger applications_touch;
    update public.applications set parked_at = updated_at
    where status = 'withdrawn' and send_logged_at is null and (applied_at is null or outcome is null);
    update public.applications set applied_at = (send_logged_at at time zone 'utc')::date
    where applied_at is null and send_logged_at is not null and status in ('applied', 'follow_up_due', 'interview', 'accepted', 'declined', 'reapply');
    alter table public.applications enable trigger applications_touch;
  end if;
end $$;

create or replace function public.applications_sent_state() returns trigger
language plpgsql set search_path = public as $$
declare unsent constant public.pipeline_status[] := array['planned', 'researching', 'drafting', 'ready'];
begin
  if tg_op = 'INSERT' then
    new.parked_at := case when new.status = 'withdrawn' and new.applied_at is null then now() end;
    return new;
  end if;
  new.parked_at := case when new.status <> 'withdrawn' then null
    when old.status = 'withdrawn' then old.parked_at
    when old.status = any (unsent) and old.send_logged_at is null then now() end;
  -- Opened again: a date typed before it was parked is not a sent date.
  if old.parked_at is not null and new.status = any (unsent) then new.applied_at := null; end if;
  if new.applied_at is distinct from old.applied_at then
    if new.applied_at is not null and (new.status = any (unsent) or new.parked_at is not null) then
      raise exception 'APPLIED_DATE_UNSENT: this application has not been sent' using errcode = 'check_violation';
    elsif new.applied_at is null and not (new.status = any (unsent)) and new.parked_at is null then
      raise exception 'APPLIED_DATE_REQUIRED: a sent application needs the date it was sent' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.applications_sent_state() from public, anon, authenticated;
-- After applications_gates, which fills the date when an application is marked sent.
drop trigger if exists applications_parked on public.applications;
create trigger applications_parked before insert or update on public.applications
for each row execute function public.applications_sent_state();

-- As in 0031, and without a sent date the two weeks cannot be counted: 'NO_SENT_DATE'.
create or replace function public.application_follow_up_verdict(a public.applications) returns text
language plpgsql stable set search_path = public as $$
declare today date := (now() at time zone 'utc')::date;
begin
  if a.status not in ('applied', 'follow_up_due') then return 'NOT_APPLIED'; end if;
  if a.follow_up_sent_at is not null then return 'ALREADY_SENT'; end if;
  if a.no_enquiries then return 'ORGANIZER_SAYS_NO'; end if;
  if a.decision_date >= today then return 'BEFORE_DECISION_DATE'; end if;
  if not public.has_full_catalogue_access(a.user_id) or not exists (
    select 1 from public.events e where e.id = a.event_id and e.curator_verified and nullif(btrim(e.form_url), '') is not null
  ) then return 'NO_PUBLIC_FORM'; end if;
  if a.applied_at is null then return 'NO_SENT_DATE'; end if;
  if a.applied_at > today - 14 then return 'TOO_EARLY'; end if;
  return 'OK';
end $$;
revoke all on function public.application_follow_up_verdict(public.applications) from public, anon, authenticated;

-- ===================================================================================================
-- A1-M11, A1-M12. An accepted application and its talk
-- ===================================================================================================

-- Accepted in the order it happened, also within one transaction.
alter table public.application_acceptances alter column created_at set default clock_timestamp();

-- The event a saved talk state names is the event of this application.
create or replace function public.saved_talk_is_for_application(p_talk jsonb, a public.applications) returns boolean
language sql immutable set search_path = public as $$
  select case when a.event_id is not null then p_talk->>'event_id' is not distinct from a.event_id::text
    else p_talk->>'event_id' is null and lower(btrim(coalesce(p_talk->>'event_name_manual', ''))) = lower(btrim(coalesce(a.event_name_manual, ''))) end
$$;
revoke all on function public.saved_talk_is_for_application(jsonb, public.applications) from public, anon, authenticated;

-- As in 0038, with these changes:
--   * a corrected acceptance leaves the talk with the latest application that is still accepted, read from that
--     application as it is now. Only when none is left does the talk go back to what it said before the first one;
--   * each acceptance kept the state before it. When one in the middle is corrected, the next one takes over its state,
--     so an event that was taken back can never return from a later correction;
--   * the event of an accepted application can change too (two events were merged), and the talk follows.
create or replace function public.applications_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.talks; undo public.application_acceptances; still public.applications; back jsonb;
begin
  if new.status = 'applied' and (tg_op = 'INSERT' or old.status is distinct from 'applied') then
    perform public.award_milestone(new.user_id, new.talk_id, 'first_application_sent', jsonb_build_object('application_id', new.id));
    if tg_op = 'INSERT' or new.send_logged_at is distinct from old.send_logged_at then
      perform public.record_activity(new.user_id, 'application_sent', new.talk_id);
    end if;
  end if;
  if new.status = 'accepted' and (tg_op = 'INSERT' or old.status is distinct from 'accepted') then
    perform public.award_milestone(new.user_id, new.talk_id, 'acceptance_logged', jsonb_build_object('application_id', new.id));
    select * into t from public.talks where id = new.talk_id and user_id = new.user_id for update;
    if found then
      insert into public.application_acceptances (application_id, user_id, talk_id, talk_before)
      values (new.id, new.user_id, new.talk_id, jsonb_build_object('event_id', t.event_id, 'event_name_manual', t.event_name_manual, 'event_date', t.event_date, 'stage', t.stage))
      on conflict (application_id) do update set talk_id = excluded.talk_id, talk_before = excluded.talk_before, created_at = clock_timestamp();
    end if;
    update public.talks set
      event_id = case when new.event_id is null and nullif(btrim(new.event_name_manual), '') is null then event_id else new.event_id end,
      event_name_manual = case when new.event_id is not null then null
        else coalesce(nullif(btrim(new.event_name_manual), ''), event_name_manual) end,
      event_date = coalesce(new.event_date, event_date),
      stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
      where id = new.talk_id and user_id = new.user_id;
  elsif tg_op = 'UPDATE' and new.status = 'accepted'
    and (new.event_date, new.event_id, new.event_name_manual) is distinct from (old.event_date, old.event_id, old.event_name_manual) then
    update public.talks tk set
      event_id = new.event_id, event_name_manual = case when new.event_id is null then new.event_name_manual end,
      event_date = case when new.event_date is distinct from old.event_date then new.event_date else tk.event_date end
      where tk.id = new.talk_id and tk.user_id = new.user_id
        and (public.talk_is_for_application(tk, old) or public.talk_is_for_application(tk, new));
  elsif tg_op = 'UPDATE' and old.status = 'accepted' and new.status <> 'accepted' then
    perform 1 from public.talks where id = new.talk_id and user_id = new.user_id for update;
    select a.* into still from public.applications a left join public.application_acceptances s on s.application_id = a.id
      where a.user_id = new.user_id and a.talk_id = new.talk_id and a.id <> new.id and a.status = 'accepted'
      order by s.created_at desc nulls last, a.outcome_at desc nulls last, a.updated_at desc, a.id limit 1;
    if still.id is null then
      delete from public.milestones where user_id = new.user_id and talk_id = new.talk_id and key = 'acceptance_logged';
    end if;
    delete from public.application_acceptances where application_id = new.id returning * into undo;
    if undo.application_id is not null then
      update public.application_acceptances set talk_before = undo.talk_before
      where application_id = (select s.application_id from public.application_acceptances s
        where s.user_id = undo.user_id and s.talk_id = undo.talk_id and s.created_at > undo.created_at order by s.created_at limit 1);
    end if;
    if still.id is not null then
      update public.talks tk set event_id = still.event_id, event_name_manual = case when still.event_id is null then still.event_name_manual end, event_date = still.event_date
      where tk.id = new.talk_id and tk.user_id = new.user_id and public.talk_is_for_application(tk, new);
    elsif undo.application_id is not null then
      -- A saved state can itself name an event whose application is no longer accepted (this one, when the talk was set
      -- up with it, or one corrected before 0039). That event does not come back.
      back := undo.talk_before;
      if exists (select 1 from public.applications a where a.user_id = new.user_id and a.talk_id = undo.talk_id and a.status in ('declined', 'withdrawn')
          and public.saved_talk_is_for_application(back, a)) then
        back := back || '{"event_id": null, "event_name_manual": null, "event_date": null}'::jsonb;
      end if;
      update public.talks tk set
        event_id = (select e.id from public.events e where e.id = (back->>'event_id')::uuid),
        event_name_manual = back->>'event_name_manual',
        event_date = (back->>'event_date')::date,
        -- Back a stage only if nothing was built on it: a finalized outline is work for this stage in its own right.
        stage = case when tk.stage = 'write' and not exists (select 1 from public.outlines o join public.outline_versions v on v.outline_id = o.id
          where o.talk_id = tk.id and v.status = 'final') then (back->>'stage')::public.talk_stage else tk.stage end
      where tk.id = undo.talk_id and tk.user_id = new.user_id and public.talk_is_for_application(tk, new);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.applications_after_change() from public, anon, authenticated;
drop trigger if exists applications_after_change on public.applications;
create trigger applications_after_change after insert or update of status, event_date, event_id, event_name_manual on public.applications
for each row execute function public.applications_after_change();

-- ===================================================================================================
-- A1-M12, A2-M27, A2-M28. Merging two events
-- ===================================================================================================

-- events.merged_into: the event that was kept when this one was merged as a duplicate. It is permanent: such an event
-- stays expired whatever a sheet or an import says.
alter table public.events add column if not exists merged_into uuid references public.events(id) on delete set null;
create index if not exists events_merged_into_idx on public.events (merged_into) where merged_into is not null;

create or replace function public.keep_merged_event_retired() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.merged_into is not null then
    new.expired := true;
    new.expired_at := coalesce(new.expired_at, old.expired_at, now());
    new.needs_review := false;
  end if;
  return new;
end $$;
revoke all on function public.keep_merged_event_retired() from public, anon, authenticated;
-- Named to run before the other triggers of the table, so they see the event as retired.
drop trigger if exists events_a_merged_stays_retired on public.events;
create trigger events_a_merged_stays_retired before update on public.events
for each row execute function public.keep_merged_event_retired();

-- The event a merged one lives on in, through any number of merges. The event itself when it was never merged.
create or replace function public.surviving_event(p_event uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare v_id uuid := p_event; v_next uuid;
begin
  for i in 1..20 loop
    select merged_into into v_next from public.events where id = v_id;
    exit when v_next is null;
    v_id := v_next;
  end loop;
  return v_id;
end $$;
revoke all on function public.surviving_event(uuid) from public, anon, authenticated;
grant execute on function public.surviving_event(uuid) to service_role;

-- What a merge moves besides the lists of 0037: talks, saved acceptance states and pending organizer requests.
create or replace function public.move_event_references(p_from uuid, p_to uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- A talk stays with its accepted application when that one could not move (the member had an application for both).
  update public.talks t set event_id = p_to where t.event_id = p_from
    and not exists (select 1 from public.applications a where a.talk_id = t.id and a.event_id = p_from and a.status = 'accepted');
  update public.application_acceptances set talk_before = talk_before || jsonb_build_object('event_id', p_to) where talk_before->>'event_id' = p_from::text;
  -- The same person asked for both events: one request stays, with the newer value of each field.
  update public.organizer_claims k set proposed_updates = case when d.created_at > k.created_at then k.proposed_updates || d.proposed_updates else d.proposed_updates || k.proposed_updates end
  from public.organizer_claims d where k.event_id = p_to and k.status = 'pending' and d.event_id = p_from and d.status = 'pending' and d.claimant_email = k.claimant_email;
  update public.organizer_claims d set status = 'rejected', reviewed_at = now(), review_note = 'Joined with the same person''s request for the event this one was merged into.'
  where d.event_id = p_from and d.status = 'pending' and exists (select 1 from public.organizer_claims k where k.event_id = p_to and k.status = 'pending' and k.claimant_email = d.claimant_email);
  update public.organizer_claims set event_id = p_to where event_id = p_from and status = 'pending';
end $$;
revoke all on function public.move_event_references(uuid, uuid) from public, anon, authenticated;

create or replace function public.merge_events(p_keep uuid, p_dup uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_dup public.events; v_keep public.events;
begin
  if not public.is_curator() then raise exception 'permission denied'; end if;
  if p_keep = p_dup then raise exception 'SAME_EVENT'; end if;
  perform 1 from public.events where id in (p_keep, p_dup) order by id for update;
  select * into v_keep from public.events where id = p_keep;
  select * into v_dup from public.events where id = p_dup;
  if v_keep.id is null or v_dup.id is null then raise exception 'EVENT_NOT_FOUND' using errcode = 'no_data_found'; end if;
  if v_keep.merged_into is not null or v_dup.merged_into is not null then
    raise exception 'EVENT_ALREADY_MERGED: one of these events was merged before' using errcode = 'check_violation';
  end if;
  update public.event_watches w set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.event_watches x where x.user_id = w.user_id and x.event_id = p_keep);
  delete from public.event_watches where event_id = p_dup;
  update public.target_list t set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.target_list x where x.user_id = t.user_id and x.event_id = p_keep);
  delete from public.target_list where event_id = p_dup;
  perform set_config('app.merging_events', 'on', true);
  update public.applications a set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.applications x where x.user_id = a.user_id and x.event_id = p_keep and x.cycle_year = a.cycle_year);
  perform set_config('app.merging_events', 'off', true);
  perform public.move_event_references(p_dup, p_keep);
  update public.application_calls set event_id = p_keep where event_id = p_dup;
  update public.event_topics et set event_id = p_keep where event_id = p_dup and not exists (select 1 from public.event_topics x where x.event_id = p_keep and x.tag = et.tag);
  delete from public.event_topics where event_id = p_dup;
  -- Changes the sheet proposed for the duplicate have nothing left to change.
  update public.import_diffs set status = 'rejected', decided_by = auth.uid(), decided_at = now()
    where entity = 'event' and record_key = v_dup.tedx_event_id and status = 'pending';
  update public.events set merged_into = p_keep, expired = true, expired_at = now(), needs_review = false where id = p_dup;
  update public.events set merged_into = p_keep where merged_into = p_dup;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'curator', 'event.merge', 'event', p_keep::text, jsonb_build_object('duplicate', p_dup));
end $$;
revoke all on function public.merge_events(uuid, uuid) from public, anon;
grant execute on function public.merge_events(uuid, uuid) to authenticated, service_role;

-- Merges made before this migration, from the audit log: the duplicate is marked, and what was left behind follows.
do $$
declare m record; v_keep uuid;
begin
  for m in select l.resource_id::uuid as keep, (l.details->>'duplicate')::uuid as dup from public.audit_log l
    where l.action = 'event.merge' and l.resource_id ~ '^[0-9a-f-]{36}$' and l.details->>'duplicate' ~ '^[0-9a-f-]{36}$' order by l.created_at, l.id loop
    continue when not exists (select 1 from public.events where id = m.dup and merged_into is null) or not exists (select 1 from public.events where id = m.keep);
    v_keep := public.surviving_event(m.keep);
    continue when v_keep = m.dup;
    update public.events set merged_into = v_keep where id = m.dup;
    perform public.move_event_references(m.dup, v_keep);
  end loop;
end $$;

-- As in 0038, and a request for an event that was merged in the meantime is applied to the event that was kept.
create or replace function public.decide_organizer_claim(p_claim uuid, p_actor uuid, p_decision text, p_review_note text) returns public.organizer_claims
language plpgsql security definer set search_path = public as $$
declare c public.organizer_claims; result public.organizer_claims; e public.events; v_status public.call_status; v_deadline date; v_form text;
begin
  if not public.caller_is_server() then raise exception 'server only' using errcode = 'insufficient_privilege'; end if;
  if p_decision not in ('approved','rejected') then raise exception 'invalid decision' using errcode = 'check_violation'; end if;
  select * into c from public.organizer_claims where id = p_claim for update;
  if not found then raise exception 'CLAIM_NOT_FOUND' using errcode = 'no_data_found'; end if;
  if c.status <> 'pending' then raise exception 'CLAIM_ALREADY_DECIDED' using errcode = 'check_violation'; end if;
  if p_decision = 'approved' and c.event_id is null then raise exception 'CLAIM_EVENT_REQUIRED' using errcode = 'check_violation'; end if;
  if p_decision = 'approved' then
    select * into e from public.events where id = c.event_id for update;
    if e.merged_into is not null then
      c.event_id := public.surviving_event(c.event_id);
      select * into e from public.events where id = c.event_id for update;
    end if;
    if e.id is null then raise exception 'CLAIM_EVENT_NOT_FOUND' using errcode = 'no_data_found'; end if;
    v_status := (c.proposed_updates->>'call_status')::public.call_status;
    v_deadline := (c.proposed_updates->>'application_deadline')::date;
    v_form := c.proposed_updates->>'application_url';
    e.curated_overrides := public.with_override(e, 'application_status', 'call_status', to_jsonb(v_status), 'organizer');
    e.curated_overrides := public.with_override(e, 'application_deadline', 'deadline', to_jsonb(v_deadline), 'organizer');
    e.curated_overrides := public.with_override(e, 'form_url', 'application_form_url', to_jsonb(v_form), 'organizer');
    update public.events set
      application_status = coalesce(v_status, application_status),
      application_deadline = coalesce(v_deadline, application_deadline),
      deadline_raw = case when v_deadline is distinct from application_deadline and v_deadline is not null then null else deadline_raw end,
      form_url = coalesce(v_form, form_url),
      public_contact_email = coalesce(c.proposed_updates->>'public_contact_email', public_contact_email),
      status_seen_at = case when v_status is not null then now() else status_seen_at end,
      last_verified_at = case when v_status is not null or v_deadline is not null then now() else last_verified_at end,
      curated_overrides = e.curated_overrides
    where id = c.event_id;
  end if;
  update public.organizer_claims set status = p_decision, event_id = c.event_id, reviewed_by = p_actor, reviewed_at = now(), review_note = p_review_note
    where id = p_claim returning * into result;
  insert into public.audit_log(actor_id, actor_role, action, resource_type, resource_id, details)
    values (p_actor, case when exists(select 1 from public.user_roles where user_id=p_actor and role='admin') then 'admin'::public.app_role else 'curator'::public.app_role end, 'organizer_claim_'||p_decision, 'organizer_claim', p_claim::text, jsonb_build_object('event_id',c.event_id,'fields',case when p_decision='approved' then (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(c.proposed_updates) k) else '[]'::jsonb end));
  return result;
end $$;
revoke all on function public.decide_organizer_claim(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.decide_organizer_claim(uuid, uuid, text, text) to service_role;

-- ===================================================================================================
-- A2-M26. Clearing a deadline
-- ===================================================================================================

-- The five-parameter call. p_clear_deadline removes the date and everything that worded it, and remembers "no date" as
-- the curator's value, so the sheet's old date does not come back. p_deadline null without it still means "leave it".
create or replace function public.verify_event(p_event uuid, p_status public.call_status, p_deadline date, p_note text, p_clear_deadline boolean) returns void
language plpgsql security definer set search_path = public as $$
declare e public.events; v_clear boolean := coalesce(p_clear_deadline, false);
begin
  if not public.is_curator() then raise exception 'permission denied'; end if;
  if v_clear and p_deadline is not null then raise exception 'DEADLINE_AND_CLEAR' using errcode = 'invalid_parameter_value'; end if;
  select * into e from public.events where id = p_event for update;
  if e.merged_into is not null then raise exception 'EVENT_MERGED: this event was merged into another one' using errcode = 'check_violation'; end if;
  e.curated_overrides := public.with_override(e, 'application_status', 'call_status', to_jsonb(p_status), 'curator');
  e.curated_overrides := public.with_override(e, 'application_deadline', 'deadline', to_jsonb(p_deadline), 'curator');
  if v_clear then
    e.curated_overrides := coalesce(e.curated_overrides, '{}'::jsonb) || jsonb_build_object('application_deadline', jsonb_build_object('value', null, 'by', 'curator', 'at', now()));
  end if;
  update public.events set curator_verified = true, needs_review = false, verified_by = auth.uid(), last_verified_at = now(),
    application_status = coalesce(p_status, application_status),
    application_deadline = case when v_clear then null else coalesce(p_deadline, application_deadline) end,
    deadline_time = case when v_clear then null else deadline_time end,
    deadline_raw = case when v_clear or (p_deadline is distinct from application_deadline and p_deadline is not null) then null else deadline_raw end,
    status_seen_at = case when p_status is not null then now() else status_seen_at end,
    curated_overrides = coalesce(e.curated_overrides, curated_overrides)
    where id = p_event;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'curator', 'event.verify', 'event', p_event::text, jsonb_build_object('status', p_status, 'deadline', p_deadline, 'deadline_cleared', v_clear, 'note', left(coalesce(p_note, ''), 300)));
end $$;
revoke all on function public.verify_event(uuid, public.call_status, date, text, boolean) from public, anon;
grant execute on function public.verify_event(uuid, public.call_status, date, text, boolean) to authenticated, service_role;

create or replace function public.verify_event(p_event uuid, p_status public.call_status default null, p_deadline date default null, p_note text default null) returns void
language sql security invoker set search_path = public as $$
  select public.verify_event(p_event, p_status, p_deadline, p_note, false)
$$;
revoke all on function public.verify_event(uuid, public.call_status, date, text) from public, anon;
grant execute on function public.verify_event(uuid, public.call_status, date, text) to authenticated, service_role;

-- ===================================================================================================
-- A1-M14. An import and a correction made while it ran
-- ===================================================================================================

-- The seven-parameter call. p_expected is what the import read before it worked out its changes:
--   {"event": {column: value, ...}, "call": {column: value, ...}, "overrides": {...}}   each part may be absent
-- Under the lock every named value must still be the same, else nothing is written and the answer is 'conflict'.
create or replace function public.apply_call_import(p_call_id text, p_event uuid, p_run uuid, p_event_patch jsonb, p_call_patch jsonb, p_insert boolean, p_expected jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare
  ev jsonb := coalesce(nullif(p_event_patch, 'null'::jsonb), '{}'::jsonb);
  ca jsonb := coalesce(nullif(p_call_patch, 'null'::jsonb), '{}'::jsonb);
  e public.events := jsonb_populate_record(null::public.events, ev);
  c public.application_calls := jsonb_populate_record(null::public.application_calls, ca);
  current_event public.events;
  current_call public.application_calls;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  select * into current_event from public.events where id = p_event for update;
  if not found or current_event.merged_into is not null then return 'conflict'; end if;
  select * into current_call from public.application_calls where call_id = p_call_id for update;
  if found and current_call.event_id <> p_event then return 'conflict'; end if;
  if current_call.id is null and not coalesce(p_insert, false) then return 'conflict'; end if;
  if jsonb_typeof(p_expected->'event') = 'object' and exists (select 1 from jsonb_each(p_expected->'event') x
    where coalesce(to_jsonb(current_event)->x.key, 'null'::jsonb) is distinct from x.value) then return 'conflict'; end if;
  if jsonb_typeof(p_expected->'overrides') = 'object' and current_event.curated_overrides is distinct from p_expected->'overrides' then return 'conflict'; end if;
  if jsonb_typeof(p_expected->'call') = 'object' and current_call.id is not null and exists (select 1 from jsonb_each(p_expected->'call') x
    where coalesce(to_jsonb(current_call)->x.key, 'null'::jsonb) is distinct from x.value) then return 'conflict'; end if;

  if current_call.id is null then
    insert into public.application_calls (call_id, event_id, crawler_run_id, edition_year, call_status, call_opens_on, status_evidence,
      status_source_url, status_seen_at, application_form_url, form_type, deadline, deadline_timezone, deadline_raw, criteria_snippet,
      slot_lengths, video_required, requirements_notes, past_speakers_url, ai_policy, ai_policy_snippet, ai_policy_source_url, confidence, needs_review)
    values (p_call_id, p_event, p_run, c.edition_year, coalesce(c.call_status, 'unknown'), c.call_opens_on, c.status_evidence,
      c.status_source_url, c.status_seen_at, c.application_form_url, c.form_type, c.deadline, c.deadline_timezone, c.deadline_raw, c.criteria_snippet,
      c.slot_lengths, c.video_required, c.requirements_notes, c.past_speakers_url, coalesce(c.ai_policy, 'unknown'), c.ai_policy_snippet,
      c.ai_policy_source_url, c.confidence, coalesce(c.needs_review, false))
    on conflict (call_id) do nothing;
    if not found then return 'conflict'; end if;   -- another import added it a moment ago
  elsif ca <> '{}'::jsonb then
    update public.application_calls k set
      crawler_run_id = coalesce(p_run, k.crawler_run_id),
      edition_year = case when ca ? 'edition_year' then c.edition_year else k.edition_year end,
      call_status = case when ca ? 'call_status' then c.call_status else k.call_status end,
      call_opens_on = case when ca ? 'call_opens_on' then c.call_opens_on else k.call_opens_on end,
      status_evidence = case when ca ? 'status_evidence' then c.status_evidence else k.status_evidence end,
      status_source_url = case when ca ? 'status_source_url' then c.status_source_url else k.status_source_url end,
      status_seen_at = case when ca ? 'status_seen_at' then c.status_seen_at else k.status_seen_at end,
      application_form_url = case when ca ? 'application_form_url' then c.application_form_url else k.application_form_url end,
      form_type = case when ca ? 'form_type' then c.form_type else k.form_type end,
      deadline = case when ca ? 'deadline' then c.deadline else k.deadline end,
      deadline_timezone = case when ca ? 'deadline_timezone' then c.deadline_timezone else k.deadline_timezone end,
      deadline_raw = case when ca ? 'deadline_raw' then c.deadline_raw else k.deadline_raw end,
      criteria_snippet = case when ca ? 'criteria_snippet' then c.criteria_snippet else k.criteria_snippet end,
      slot_lengths = case when ca ? 'slot_lengths' then c.slot_lengths else k.slot_lengths end,
      video_required = case when ca ? 'video_required' then c.video_required else k.video_required end,
      requirements_notes = case when ca ? 'requirements_notes' then c.requirements_notes else k.requirements_notes end,
      past_speakers_url = case when ca ? 'past_speakers_url' then c.past_speakers_url else k.past_speakers_url end,
      ai_policy = case when ca ? 'ai_policy' then c.ai_policy else k.ai_policy end,
      ai_policy_snippet = case when ca ? 'ai_policy_snippet' then c.ai_policy_snippet else k.ai_policy_snippet end,
      ai_policy_source_url = case when ca ? 'ai_policy_source_url' then c.ai_policy_source_url else k.ai_policy_source_url end,
      confidence = case when ca ? 'confidence' then c.confidence else k.confidence end,
      needs_review = case when ca ? 'needs_review' then c.needs_review else k.needs_review end
    where k.id = current_call.id;
  end if;

  if ev <> '{}'::jsonb then
    update public.events t set
      application_status = case when ev ? 'application_status' then e.application_status else t.application_status end,
      application_deadline = case when ev ? 'application_deadline' then e.application_deadline else t.application_deadline end,
      form_url = case when ev ? 'form_url' then e.form_url else t.form_url end,
      pitch_video_required = case when ev ? 'pitch_video_required' then e.pitch_video_required else t.pitch_video_required end,
      talk_length_target = case when ev ? 'talk_length_target' then e.talk_length_target else t.talk_length_target end,
      form_type = case when ev ? 'form_type' then e.form_type else t.form_type end,
      call_opens_on = case when ev ? 'call_opens_on' then e.call_opens_on else t.call_opens_on end,
      status_evidence = case when ev ? 'status_evidence' then e.status_evidence else t.status_evidence end,
      status_source_url = case when ev ? 'status_source_url' then e.status_source_url else t.status_source_url end,
      status_seen_at = case when ev ? 'status_seen_at' then e.status_seen_at else t.status_seen_at end,
      deadline_timezone = case when ev ? 'deadline_timezone' then e.deadline_timezone else t.deadline_timezone end,
      deadline_timezone_status = case when ev ? 'deadline_timezone_status' then e.deadline_timezone_status else t.deadline_timezone_status end,
      deadline_raw = case when ev ? 'deadline_raw' then e.deadline_raw else t.deadline_raw end,
      criteria_snippet = case when ev ? 'criteria_snippet' then e.criteria_snippet else t.criteria_snippet end,
      ai_policy = case when ev ? 'ai_policy' then e.ai_policy else t.ai_policy end,
      ai_policy_snippet = case when ev ? 'ai_policy_snippet' then e.ai_policy_snippet else t.ai_policy_snippet end,
      ai_policy_source_url = case when ev ? 'ai_policy_source_url' then e.ai_policy_source_url else t.ai_policy_source_url end,
      past_speakers_url = case when ev ? 'past_speakers_url' then e.past_speakers_url else t.past_speakers_url end,
      curator_verified = case when ev ? 'curator_verified' then e.curator_verified else t.curator_verified end,
      needs_review = case when ev ? 'needs_review' then e.needs_review else t.needs_review end,
      last_verified_at = case when ev ? 'last_verified_at' then e.last_verified_at else t.last_verified_at end,
      last_seen_at = case when ev ? 'last_seen_at' then e.last_seen_at else t.last_seen_at end
    where t.id = p_event;
  end if;
  -- The sheet has caught up with what a person set here: from now on it is followed as before.
  update public.events t set curated_overrides = t.curated_overrides - coalesce((
      select array_agg(f.on_event) from (values ('application_status', 'call_status'), ('application_deadline', 'deadline'), ('form_url', 'application_form_url')) f(on_event, on_call)
      cross join lateral (select to_jsonb(k) as call from public.application_calls k where k.call_id = p_call_id) k
      where t.curated_overrides ? f.on_event and to_jsonb(t)->f.on_event = t.curated_overrides->f.on_event->'value'
        and k.call->f.on_call = to_jsonb(t)->f.on_event), '{}'::text[])
  where t.id = p_event and t.curated_overrides <> '{}'::jsonb;
  return 'ok';
end $$;
revoke all on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean, jsonb) to service_role;

create or replace function public.apply_call_import(p_call_id text, p_event uuid, p_run uuid, p_event_patch jsonb, p_call_patch jsonb, p_insert boolean) returns text
language sql security definer set search_path = public as $$
  select public.apply_call_import(p_call_id, p_event, p_run, p_event_patch, p_call_patch, p_insert, null::jsonb)
$$;
revoke all on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) to service_role;

-- ===================================================================================================
-- A2-M25. An event that has taken place is not an open call
-- ===================================================================================================

-- The same rule as the member Finder, for the public preview, the public count and the "it is open" emails.
create or replace function public.call_is_accepting(e public.events) returns boolean
language sql stable set search_path = public as $$
  select e.curator_verified and not e.expired and e.application_status in ('open', 'rolling')
    and (e.application_deadline is null or e.application_deadline >= (now() at time zone 'utc')::date)
    and (e.event_date is null or e.event_date >= (now() at time zone 'utc')::date)
$$;
revoke all on function public.call_is_accepting(public.events) from public, anon, authenticated;
grant execute on function public.call_is_accepting(public.events) to service_role;

create or replace view public.public_open_calls as
select e.id, e.name, e.city, e.country_code, e.theme, e.event_date, e.application_status, e.last_verified_at
from public.events e
where e.curator_verified and not e.expired and e.application_status = 'open'
  and (e.application_deadline is null or e.application_deadline >= (now() at time zone 'utc')::date)
  and (e.event_date is null or e.event_date >= (now() at time zone 'utc')::date);
create or replace view public.public_counts as
select (select count(*) from public.public_open_calls) as open_calls,
       (select public.founding_seats_remaining()) as founding_seats_remaining;

-- ===================================================================================================
-- A2-M11. The filming kit and a new Pitch Pack
-- ===================================================================================================

-- The kit (checklist, length, self-review, video link) is the member's work, not the model's. A new version starts with
-- the kit of the newest version there is at that moment, unless it brings one.
create or replace function public.carry_pitch_kit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.pitch_kit, '{}'::jsonb) = '{}'::jsonb then
    new.pitch_kit := coalesce((select p.pitch_kit from public.pitch_packs p where p.talk_id = new.talk_id and p.user_id = new.user_id
      and p.pitch_kit <> '{}'::jsonb order by p.version desc limit 1), '{}'::jsonb);
  end if;
  return new;
end $$;
revoke all on function public.carry_pitch_kit() from public, anon, authenticated;
drop trigger if exists pitch_packs_carry_kit on public.pitch_packs;
create trigger pitch_packs_carry_kit before insert on public.pitch_packs
for each row execute function public.carry_pitch_kit();
-- Kits already hidden behind a newer version come forward.
update public.pitch_packs p set pitch_kit = k.pitch_kit
from (select distinct on (talk_id) talk_id, version, pitch_kit from public.pitch_packs where pitch_kit <> '{}'::jsonb order by talk_id, version desc) k
where p.talk_id = k.talk_id and p.version > k.version and p.pitch_kit = '{}'::jsonb
  and p.version = (select max(x.version) from public.pitch_packs x where x.talk_id = p.talk_id);

-- ===================================================================================================
-- A2-M18. The version that was practiced
-- ===================================================================================================

-- The five-parameter call: p_script_version is the version on the timer when the run began, null when the talk was timed
-- without a locked script. The run, its word count and its pace belong to that version. The milestone needs it to be the
-- version that is locked now. A version that is not of this talk is refused (VERSION_NOT_FOUND).
create or replace function public.save_timed_run(p_talk uuid, p_duration_s integer, p_beat_reached integer, p_mode text, p_script_version uuid) returns public.timed_runs
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_talk public.talks%rowtype; v_words integer; r public.timed_runs%rowtype;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  select * into v_talk from public.talks where id = p_talk and user_id = v_user;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  perform public.require_member_access(v_user);
  if p_duration_s is null or p_duration_s <= 0 then raise exception 'RUN_NEEDS_DURATION: a run is saved with its duration' using errcode = 'check_violation'; end if;
  if p_mode is null or p_mode not in ('timer', 'prompter') then raise exception 'BAD_MODE' using errcode = 'invalid_parameter_value'; end if;
  if p_mode = 'prompter' and not exists (select 1 from public.feature_flags where key = 'prompter' and enabled) then
    raise exception 'FEATURE_OFF: the prompter arrives after launch' using errcode = 'check_violation';
  end if;
  if p_script_version is not null then
    select sv.word_count into v_words from public.script_versions sv join public.scripts s on s.id = sv.script_id
      where sv.id = p_script_version and s.talk_id = p_talk and s.user_id = v_user;
    if not found then raise exception 'VERSION_NOT_FOUND' using errcode = 'no_data_found'; end if;
  end if;
  insert into public.timed_runs (user_id, talk_id, script_version_id, mode, duration_s, beat_reached, word_count)
    values (v_user, p_talk, p_script_version, p_mode::public.run_mode, p_duration_s, p_beat_reached, v_words) returning * into r;
  perform public.record_activity(v_user, 'timed_run', p_talk);
  -- 30 seconds is the floor for a run-through (the same floor run_pace_wpm uses for a measurable pace).
  if p_duration_s >= 30 and p_duration_s <= v_talk.slot_minutes * 60 and p_script_version is not null
    and exists (select 1 from public.scripts s where s.talk_id = p_talk and s.user_id = v_user and s.locked_version_id = p_script_version) then
    perform public.award_milestone(v_user, p_talk, 'first_run_under_time', jsonb_build_object('duration_s', p_duration_s, 'slot_minutes', v_talk.slot_minutes));
  end if;
  return r;
end $$;
revoke all on function public.save_timed_run(uuid, integer, integer, text, uuid) from public, anon;
grant execute on function public.save_timed_run(uuid, integer, integer, text, uuid) to authenticated, service_role;

-- ===================================================================================================
-- A2-M19, A2-M20. Launch copy and bio lines
-- ===================================================================================================

-- Both live in launch_plans.copy_kit. Each save writes only its own part onto the record as it is now:
--   p_part 'copy'  the copy blocks and applied_url of p_value; the stored bio lines stay
--   p_part 'bio'   p_value is the bio lines ({linkedin_about, website_bio, signature_line}); the stored copy stays
--   p_part 'kit'   all of p_value
-- p_link: the official link p_value was prepared with (null when the talk has none). For 'copy' and 'kit' the answer is
--   'link_changed' and nothing is written when the published link is another one: put the link in again, then save again.
-- p_seen: when given, the copy_kit p_value was worked out from. If the stored one is different: 'changed', nothing written.
-- Otherwise 'saved'.
create or replace function public.save_launch_kit(p_talk uuid, p_part text, p_value jsonb, p_link text, p_seen jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); t public.talks; v_link text; v_kit jsonb;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not public.account_is_active() then raise exception 'active account required' using errcode = 'insufficient_privilege'; end if;
  if p_part is null or p_part not in ('copy', 'bio', 'kit') then raise exception 'BAD_KIND' using errcode = 'invalid_parameter_value'; end if;
  if p_value is null or jsonb_typeof(p_value) <> 'object' then raise exception 'INVALID_VALUE' using errcode = 'invalid_parameter_value'; end if;
  select * into t from public.talks where id = p_talk and user_id = v_user for update;   -- set_publication takes the same lock
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  if t.publication = 'published' and public.is_official_talk_url(t.published_url) then v_link := btrim(t.published_url); end if;
  if p_part <> 'bio' and v_link is distinct from nullif(btrim(p_link), '') then return 'link_changed'; end if;
  insert into public.launch_plans (talk_id, user_id) values (p_talk, v_user) on conflict (talk_id) do nothing;
  select case when jsonb_typeof(copy_kit) = 'object' then copy_kit else '{}'::jsonb end into v_kit from public.launch_plans where talk_id = p_talk for update;
  if p_seen is not null and jsonb_typeof(p_seen) = 'object' and v_kit is distinct from p_seen then return 'changed'; end if;
  update public.launch_plans set copy_kit = case p_part when 'kit' then p_value
      when 'bio' then v_kit || jsonb_build_object('bio_updates', p_value)
      else (p_value - 'bio_updates') || case when v_kit ? 'bio_updates' then jsonb_build_object('bio_updates', v_kit->'bio_updates') else '{}'::jsonb end end
  where talk_id = p_talk;
  return 'saved';
end $$;
revoke all on function public.save_launch_kit(uuid, text, jsonb, text, jsonb) from public, anon;
grant execute on function public.save_launch_kit(uuid, text, jsonb, text, jsonb) to authenticated, service_role;

-- ===================================================================================================
-- A1-M6, A2-M22. Two pools of credits, and the free plan's bio rewrite
-- ===================================================================================================

-- The ceiling of 0038 (2,800) covers everything the plan counts by name: 1,355 for the allowances and 1,400 for the
-- fair-use limits. The additional tools (Pitch Pack, launch copy, clips, titles and so on) have no count of their own
-- and used up the same room. They now have their own guard, so they can never make a named allowance unavailable, and
-- the other way round. Actions are listed as in packages/prompts/registry.json: the ones with an allowance or a
-- fair-use limit. A test in the web app compares the two lists.
create or replace function public.uses_named_allowance(p_action text, p_allowance_key text, p_fair_use_key text) returns boolean
language sql immutable set search_path = public as $$
  select p_allowance_key is not null or p_fair_use_key is not null or p_action = any (array[
    'idea_generator', 'idea_scorecard', 'idea_expansion', 'throughline_refine', 'prior_stages_framing', 'experience_summary',
    'readiness_review', 'script_rubric', 'personalization', 'outline', 'script_section', 'editing_pass', 'factcheck'])
$$;
revoke all on function public.uses_named_allowance(text, text, text) from public, anon, authenticated;
grant execute on function public.uses_named_allowance(text, text, text) to service_role;

create or replace function public.monthly_extra_credit_ceiling() returns integer
language sql immutable set search_path = public as $$ select 1200 $$;
revoke all on function public.monthly_extra_credit_ceiling() from public, anon, authenticated;
grant execute on function public.monthly_extra_credit_ceiling() to service_role;

-- As in 0038, with the two pools, and the free plan's one bio rewrite.
create or replace function public.reserve_ai_usage(p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid DEFAULT NULL::uuid, p_allowance_key text DEFAULT NULL::text, p_allowance_scope text DEFAULT NULL::text, p_fair_use_key text DEFAULT NULL::text, p_fair_use_cap integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  entry public.credits_ledger%rowtype;
  charge integer := coalesce(p_credits, 0);
  scope text := left(p_allowance_scope, 200);
  allowance_used boolean := false;
  fair_used boolean := p_fair_use_key is not null;
  named boolean;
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

  -- A2-M22: the free plan includes one bio rewrite in all. One that is being written or was delivered counts. A retry of
  -- the same rewrite is answered from the saved result and never gets here; one that failed was released.
  if p_action = 'bio_updater' and not public.has_member_access(p_user) and exists (
    select 1 from public.credits_ledger where user_id = p_user and action_key = 'bio_updater' and status in ('reserved', 'settled')
  ) then
    raise exception 'SPARK_BIO_LIMIT: the free plan includes one bio rewrite' using errcode = 'check_violation';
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
    named := public.uses_named_allowance(p_action, p_allowance_key, p_fair_use_key);
    select coalesce(sum(credits), 0) into used from public.credits_ledger
    where user_id = p_user and status in ('reserved', 'settled') and created_at >= date_trunc('month', reserved_at, 'UTC')
      and public.uses_named_allowance(action_key, allowance_key, fair_use_key) = named;
    if used + charge > (case when named then public.monthly_credit_ceiling() else public.monthly_extra_credit_ceiling() end) then
      raise exception 'COST_CAP_REACHED' using errcode = 'check_violation';
    end if;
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
end $function$;
revoke all on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) from public, anon, authenticated;
grant execute on function public.reserve_ai_usage(uuid, text, integer, text, uuid, text, text, text, integer) to service_role;

-- As in 0038, with the two pools.
create or replace function public.reserve_credits(p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid DEFAULT NULL::uuid)
 RETURNS credits_ledger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  entry public.credits_ledger%rowtype;
  used bigint;
  reserved_at timestamptz;
  month_start timestamptz;
  named boolean := public.uses_named_allowance(p_action, null, null);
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
  where user_id = p_user and status in ('reserved', 'settled') and created_at >= month_start
    and public.uses_named_allowance(action_key, allowance_key, fair_use_key) = named;
  if used + p_credits > (case when named then public.monthly_credit_ceiling() else public.monthly_extra_credit_ceiling() end) then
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
end $function$;
revoke all on function public.reserve_credits(uuid, text, integer, text, uuid) from public, anon, authenticated;
grant execute on function public.reserve_credits(uuid, text, integer, text, uuid) to service_role;
