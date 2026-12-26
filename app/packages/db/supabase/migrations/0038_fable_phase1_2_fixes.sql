-- 0038: Fable 5.2 Max audit, Phase 1 and Phase 2. The database part of every fix. Re-runnable, like 0032 to 0037.
--
-- Deploy this before the app code that uses it. Every RPC the deployed app calls today keeps its name, parameters and
-- return type. Nothing in an earlier migration is edited: a function that changes is defined again here in full.
--
--   P1-H1  a pause can no longer make a six- or twelve-month renewal free
--   P2-H1  members who asked to be told when an event opens are emailed once when it does
--   P2-M1  a parked application that is opened again needs a new readiness check
--   P2-M3  a new event date on an accepted application reaches the talk, and a corrected outcome is taken back
--   P2-M4  practice progress and fact-check notes follow the words of the script into a new version
--   P2-M5  the weekly sheet sync no longer puts old values back over what a curator approved
--   P2-M6  a returned review is announced once, and stays marked as new until it is read
--   P2-M7  one reader for the allowances, always this month's and always for the plan the member has now
--   P2-M8  the hidden monthly ceiling sits above everything the plan promises
--   P2-L1  one piece of work counts as one work session

-- ===================================================================================================
-- P1-H1. A pause and a prepaid renewal
-- ===================================================================================================

-- Stripe voids every invoice it raises during a pause and still moves the billing period on. For a monthly plan the
-- months locked are the months not paid. For a six- or twelve-month plan one voided invoice was the whole next period.
--   1. claim_subscription_pause refuses a pause on a prepaid plan that would cover its renewal day.
--   2. Whatever route such a renewal takes all the same (a pause set in the Stripe dashboard, a plan changed from
--      monthly to twelve months while paused), the new period does not extend the plan until it has been paid:
--        subscriptions.unpaid_period_end   the end of a period whose invoice was voided by a pause
--        subscriptions.covered_until       what had been paid for before it. The plan runs to here
--        subscriptions.unpaid_since        when that period began. A payment after this moment settles it
alter table public.subscriptions
  add column if not exists unpaid_period_end timestamptz,
  add column if not exists covered_until timestamptz,
  add column if not exists unpaid_since timestamptz;

-- A real payment for the period: made after it began, and at least a third of the price (a change of plan can credit
-- part of it). A last monthly payment can never pass for a six- or twelve-month one.
create or replace function public.period_was_paid(p_subscription text, p_since timestamptz, p_amount_cents integer) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.invoices i where i.subscription_id = p_subscription and i.paid_at >= p_since
    and i.amount_paid_cents > 0 and i.amount_paid_cents::bigint * 3 >= p_amount_cents)
$$;
revoke all on function public.period_was_paid(text, timestamptz, integer) from public, anon, authenticated;

create or replace function public.note_unpaid_renewal() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  paused_to timestamptz := greatest(old.paused_until, new.paused_until);
  began timestamptz;
begin
  if new.current_period_end is distinct from old.current_period_end or new.billing_period is distinct from old.billing_period then
    -- The renewal instant, or the moment a plan was changed part way through a period.
    began := least(old.current_period_end, coalesce(new.observed_at, now()));
    if new.billing_period <> 'monthly' and new.status in ('active', 'trialing', 'past_due')
      and new.current_period_end > old.current_period_end and paused_to > began
      and not public.period_was_paid(new.id, began, new.amount_cents) then
      new.covered_until := case when old.unpaid_period_end >= old.current_period_end then old.covered_until else old.current_period_end end;
      new.unpaid_period_end := new.current_period_end;
      new.unpaid_since := began;
      insert into public.audit_log (action, resource_type, resource_id, details)
      values ('billing.renewal_not_charged', 'subscription', new.id, jsonb_build_object('user_id', new.user_id,
        'covered_until', new.covered_until, 'period_end', new.current_period_end, 'billing_period', new.billing_period));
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

-- As in 0037, with one check: a period that was never charged does not extend the plan. Every path that gives a plan
-- its end date comes through here.
create or replace function public.apply_paid_plan(p_user uuid, p_plan public.plan_kind, p_period public.billing_period, p_founding boolean, p_period_end timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare covered timestamptz;
begin
  select s.covered_until into covered from public.subscriptions s
  where s.user_id = p_user and s.billing_period = p_period and s.unpaid_period_end = p_period_end
    and s.status in ('active', 'trialing', 'past_due')
    and not exists (select 1 from public.subscriptions other where other.user_id = p_user and other.id <> s.id
      and other.current_period_end = p_period_end and other.unpaid_period_end is null and other.status in ('active', 'trialing', 'past_due'))
  limit 1;
  update public.memberships set
    plan = p_plan,
    billing_period = p_period,
    founding_price = p_founding,
    plan_started_at = coalesce(plan_started_at, now()),
    plan_ends_at = coalesce(covered, p_period_end),
    updated_at = now()
  where user_id = p_user;
  perform public.ensure_allowance_row(p_user);
end $$;
revoke all on function public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_paid_plan(uuid, public.plan_kind, public.billing_period, boolean, timestamptz) to service_role;

-- The period was paid after all (the payment was reported later, or the team collected it): the plan runs to its end.
create or replace function public.settle_unpaid_renewal() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions%rowtype;
begin
  if new.subscription_id is null or coalesce(new.amount_paid_cents, 0) <= 0 or new.paid_at is null then return null; end if;
  select * into s from public.subscriptions where id = new.subscription_id and unpaid_period_end is not null for update;
  if not found or not public.period_was_paid(s.id, s.unpaid_since, s.amount_cents) then return null; end if;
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
create trigger invoices_settle_unpaid_renewal after insert or update of amount_paid_cents, paid_at, subscription_id on public.invoices
for each row execute function public.settle_unpaid_renewal();

-- As in 0037, with the prepaid rule. One more answer:
--   {"status": "RENEWAL_IN_PAUSE", "renews_at": the renewal the pause would have covered}
-- A day of slack: Stripe raises the invoice at the renewal and finalizes it within hours.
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
  if s.billing_period <> 'monthly' and (s.current_period_end is null or s.current_period_end <= p_resumes_at + interval '1 day') then
    return jsonb_build_object('status', 'RENEWAL_IN_PAUSE', 'renews_at', s.current_period_end);
  end if;
  if m.pause_claimed_at > now() - interval '2 minutes' then return jsonb_build_object('status', 'PAUSE_IN_PROGRESS'); end if;
  update public.memberships set pause_claimed_at = now() where user_id = p_user;
  return jsonb_build_object('status', 'ok');
end $$;
revoke all on function public.claim_subscription_pause(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.claim_subscription_pause(uuid, text, timestamptz) to service_role;

-- ===================================================================================================
-- P2-H1. "Tell me when it opens"
-- ===================================================================================================

-- events.call_opened_at is the last moment a member could newly apply: the call became open or rolling, the deadline
-- moved from past to future, or an open event was verified. Every writer of the event (sheet sync, curator, organizer
-- claim) goes through the trigger, so none of them has to remember it.
alter table public.events add column if not exists call_opened_at timestamptz;
alter table public.event_watches add column if not exists id uuid not null default gen_random_uuid();
create unique index if not exists event_watches_id_key on public.event_watches (id);

create or replace function public.call_is_accepting(e public.events) returns boolean
language sql stable set search_path = public as $$
  select e.curator_verified and not e.expired and e.application_status in ('open', 'rolling')
    and (e.application_deadline is null or e.application_deadline >= (now() at time zone 'utc')::date)
$$;
revoke all on function public.call_is_accepting(public.events) from public, anon, authenticated;
grant execute on function public.call_is_accepting(public.events) to service_role;

create or replace function public.stamp_call_opened() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.call_is_accepting(new) and (tg_op = 'INSERT' or not public.call_is_accepting(old)) then new.call_opened_at := now(); end if;
  return new;
end $$;
revoke all on function public.stamp_call_opened() from public, anon, authenticated;

-- Calls that are open today count as opened today, so members who have been waiting are told on the next run.
update public.events e set call_opened_at = now() where e.call_opened_at is null and public.call_is_accepting(e);
drop trigger if exists events_call_opened on public.events;
create trigger events_call_opened before insert or update on public.events
for each row execute function public.stamp_call_opened();

-- Two more kinds of member email use the claim and the log of 0034 and 0035: one send per subject and date.
alter table public.member_reminder_log drop constraint if exists member_reminder_log_kind_check;
alter table public.member_reminder_log add constraint member_reminder_log_kind_check check (kind in ('reapply', 'script_deadline', 'event_open', 'review_ready'));
alter table public.member_reminder_claims drop constraint if exists member_reminder_claims_kind_check;
alter table public.member_reminder_claims add constraint member_reminder_claims_kind_check check (kind in ('reapply', 'script_deadline', 'event_open', 'review_ready'));

-- Who is waiting for an event that has opened since they asked. The subject is the watch. An event that goes back and
-- forth (a call not checked for two weeks is marked stale, then open again) is announced at most once in 60 days.
create or replace function public.event_open_alerts_due()
returns table (user_id uuid, watch_id uuid, event_id uuid, event_name text, deadline date, opened_on date)
language sql stable security definer set search_path = public as $$
  select w.user_id, w.id, e.id, e.name, e.application_deadline, (e.call_opened_at at time zone 'utc')::date
  from public.event_watches w
  join public.events e on e.id = w.event_id and public.call_is_accepting(e) and e.call_opened_at >= w.created_at
  join public.profiles p on p.user_id = w.user_id and p.deadline_reminders
  where public.has_full_catalogue_access(w.user_id)
    and not exists (select 1 from public.member_reminder_log l where l.kind = 'event_open' and l.subject_id = w.id
      and (l.due_on = (e.call_opened_at at time zone 'utc')::date or l.sent_at > now() - interval '60 days'))
    and not exists (select 1 from public.member_reminder_claims c where c.kind = 'event_open' and c.subject_id = w.id
      and c.claimed_at > now() - interval '15 minutes')
  order by e.call_opened_at, w.created_at
$$;
revoke all on function public.event_open_alerts_due() from public, anon, authenticated;
grant execute on function public.event_open_alerts_due() to service_role;

-- ===================================================================================================
-- P2-M3 and P2-L5. An accepted application and its talk
-- ===================================================================================================

-- What the talk said before an application was accepted, so that a wrong "Accepted" can be taken back. Kept by the
-- trigger below and read by nobody else.
create table if not exists public.application_acceptances (
  application_id uuid primary key references public.applications(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  talk_id uuid not null references public.talks(id) on delete cascade,
  talk_before jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists application_acceptances_user_idx on public.application_acceptances (user_id);
create index if not exists application_acceptances_talk_idx on public.application_acceptances (talk_id);
alter table public.application_acceptances enable row level security;
alter table public.application_acceptances force row level security;
revoke all on table public.application_acceptances from public, anon, authenticated;
grant select, insert, update, delete on table public.application_acceptances to service_role;

-- The talk is for the event of this application: the same catalogue event, or the same name typed by hand.
create or replace function public.talk_is_for_application(t public.talks, a public.applications) returns boolean
language sql immutable set search_path = public as $$
  select case when a.event_id is not null then t.event_id is not distinct from a.event_id
    else t.event_id is null and lower(btrim(coalesce(t.event_name_manual, ''))) = lower(btrim(coalesce(a.event_name_manual, ''))) end
$$;
revoke all on function public.talk_is_for_application(public.talks, public.applications) from public, anon, authenticated;

-- As in 0032, and also: a date changed on an accepted application goes to the talk; an outcome corrected from accepted
-- to something else takes the milestone and the event back, unless another accepted application stands behind them.
create or replace function public.applications_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare t public.talks; undo public.application_acceptances;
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
      on conflict (application_id) do update set talk_id = excluded.talk_id, talk_before = excluded.talk_before, created_at = now();
    end if;
    update public.talks set
      event_id = case when new.event_id is null and nullif(btrim(new.event_name_manual), '') is null then event_id else new.event_id end,
      event_name_manual = case when new.event_id is not null then null
        else coalesce(nullif(btrim(new.event_name_manual), ''), event_name_manual) end,
      event_date = coalesce(new.event_date, event_date),
      stage = case when stage in ('position', 'discover', 'apply') then 'write'::public.talk_stage else stage end
      where id = new.talk_id and user_id = new.user_id;
  elsif tg_op = 'UPDATE' and new.status = 'accepted' and new.event_date is distinct from old.event_date then
    update public.talks tk set event_date = new.event_date
      where tk.id = new.talk_id and tk.user_id = new.user_id and tk.event_date is distinct from new.event_date
        and public.talk_is_for_application(tk, new);
  elsif tg_op = 'UPDATE' and old.status = 'accepted' and new.status <> 'accepted' then
    if not exists (select 1 from public.applications a where a.user_id = new.user_id and a.talk_id = new.talk_id and a.id <> new.id and a.status = 'accepted') then
      delete from public.milestones where user_id = new.user_id and talk_id = new.talk_id and key = 'acceptance_logged';
    end if;
    delete from public.application_acceptances where application_id = new.id returning * into undo;
    if found then
      update public.talks tk set
        event_id = (select e.id from public.events e where e.id = (undo.talk_before->>'event_id')::uuid),
        event_name_manual = undo.talk_before->>'event_name_manual',
        event_date = (undo.talk_before->>'event_date')::date,
        -- Back a stage only if nothing was built on it: a finalized outline is work for this stage in its own right.
        stage = case when tk.stage = 'write' and not exists (select 1 from public.outlines o join public.outline_versions v on v.outline_id = o.id
          where o.talk_id = tk.id and v.status = 'final') then (undo.talk_before->>'stage')::public.talk_stage else tk.stage end
      where tk.id = undo.talk_id and tk.user_id = new.user_id and public.talk_is_for_application(tk, new);
    end if;
  end if;
  return new;
end $$;
revoke all on function public.applications_after_change() from public, anon, authenticated;
drop trigger if exists applications_after_change on public.applications;
create trigger applications_after_change after insert or update of status, event_date on public.applications
for each row execute function public.applications_after_change();

-- The day of the talk, set by the member on the Journey page. The accepted application of the same event follows, so the
-- two never disagree.
create or replace function public.set_talk_event_date(p_talk uuid, p_date date) returns void
language plpgsql security definer set search_path = public as $$
declare t public.talks; v_user uuid := auth.uid();
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not public.account_is_active() then raise exception 'active account required' using errcode = 'insufficient_privilege'; end if;
  if p_date is not null and (p_date < date '2000-01-01' or p_date > date '2100-12-31') then raise exception 'INVALID_DATE' using errcode = 'invalid_parameter_value'; end if;
  update public.talks set event_date = p_date where id = p_talk and user_id = v_user returning * into t;
  if not found then raise exception 'NOT_FOUND' using errcode = 'no_data_found'; end if;
  update public.applications a set event_date = p_date
  where a.id = (select x.id from public.applications x where x.user_id = v_user and x.talk_id = t.id and x.status = 'accepted'
      and public.talk_is_for_application(t, x) order by x.outcome_at desc nulls last, x.updated_at desc limit 1)
    and a.event_date is distinct from p_date;
end $$;
revoke all on function public.set_talk_event_date(uuid, date) from public, anon;
grant execute on function public.set_talk_event_date(uuid, date) to authenticated, service_role;

-- Talks whose accepted application was given another date after it was accepted: brought in line once.
update public.talks t set event_date = a.event_date
from (select distinct on (x.talk_id) x.* from public.applications x where x.status = 'accepted' and x.event_date is not null
  order by x.talk_id, x.outcome_at desc nulls last, x.updated_at desc) a
where a.talk_id = t.id and a.user_id = t.user_id and t.event_date is distinct from a.event_date
  and (case when a.event_id is not null then t.event_id is not distinct from a.event_id
    else t.event_id is null and lower(btrim(coalesce(t.event_name_manual, ''))) = lower(btrim(coalesce(a.event_name_manual, ''))) end);

-- P2-M1: an application that was parked and is opened again needs a new readiness check: the event may have changed its
-- requirements in the meantime, and those changes reset only applications in progress. As in 0037 otherwise.
create or replace function public.reset_readiness_when_event_changes() returns trigger
language plpgsql set search_path = public as $$
declare
  unsent boolean := old.status in ('planned', 'researching', 'drafting', 'ready');
  reopened boolean := old.status = 'withdrawn' and new.status in ('planned', 'researching', 'drafting', 'ready');
  merging boolean := coalesce(current_setting('app.merging_events', true), '') = 'on';
begin
  if reopened or new.answers is distinct from old.answers
    or (unsent and not merging and (new.event_id, new.event_name_manual) is distinct from (old.event_id, old.event_name_manual)) then
    new.readiness_passed := false;
    new.readiness_checked_at := null;
    -- A sent application keeps the scores it was sent with.
    if unsent or reopened then
      new.readiness := null;
      if new.status = 'ready' then new.status := 'drafting'; end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.reset_readiness_when_event_changes() from public, anon, authenticated;

-- ===================================================================================================
-- P2-M4. A new version of the script keeps what was learned and what was checked
-- ===================================================================================================

-- As in 0032. The old beats of this script, in any version, are looked up by their words: a beat that reads the same
-- keeps its cue, its stage note and its place in the practice schedule. Only new or changed lines start again.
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
  -- Read before the beats of this version are replaced: building the map again keeps progress too.
  select coalesce(jsonb_object_agg(k.words, k.kept), '{}'::jsonb) into v_known from (
    select distinct on (public.normalize_ws(b.text)) public.normalize_ws(b.text) as words,
      jsonb_build_object('first_words', b.first_words, 'stage_note', b.stage_note, 'state', bp.state, 'interval_days', bp.interval_days,
        'next_review_at', bp.next_review_at, 'hits', bp.hits, 'misses', bp.misses, 'last_reviewed_at', bp.last_reviewed_at) as kept
    from public.beats b
    join public.script_versions sv on sv.id = b.script_version_id and sv.script_id = v_script.id
    left join public.beat_progress bp on bp.beat_id = b.id and bp.user_id = v_user
    where b.user_id = v_user
    order by public.normalize_ws(b.text), bp.last_reviewed_at desc nulls last, sv.version desc
  ) k;
  delete from public.beats where script_version_id = p_version and user_id = v_user;
  insert into public.beats (user_id, script_version_id, "order", section_id, text, first_words, purpose, target_seconds, stage_note)
  select v_user, p_version, (b->>'order')::int, b->>'section_id', b->>'text',
         coalesce(v_known->public.normalize_ws(b->>'text')->>'first_words', nullif(btrim(b->>'first_words'), ''), public.first_words(b->>'text')),
         left(coalesce(b->>'purpose', ''), 40), greatest(1, coalesce((b->>'target_seconds')::int, 1)),
         v_known->public.normalize_ws(b->>'text')->>'stage_note'
  from jsonb_array_elements(p_beats) b;
  get diagnostics n = row_count;
  insert into public.beat_progress (user_id, beat_id, state, interval_days, next_review_at, hits, misses, last_reviewed_at)
  select v_user, b.id, coalesce((k.kept->>'state')::public.beat_state, 'new'), coalesce((k.kept->>'interval_days')::int, 1),
    coalesce((k.kept->>'next_review_at')::date, (now() at time zone 'utc')::date), coalesce((k.kept->>'hits')::int, 0),
    coalesce((k.kept->>'misses')::int, 0), (k.kept->>'last_reviewed_at')::timestamptz
  from public.beats b cross join lateral (select v_known->public.normalize_ws(b.text) as kept) k
  where b.script_version_id = p_version and b.user_id = v_user;
  perform public.record_activity(v_user, 'beat_map_built', v_script.talk_id);
  return n;
end $$;
revoke all on function public.build_beat_map(uuid, jsonb) from public, anon;
grant execute on function public.build_beat_map(uuid, jsonb) to authenticated, service_role;

-- The words of a claim or a script, for comparing: case, punctuation and spacing do not matter.
create or replace function public.plain_words(p text) returns text
language sql immutable set search_path = public as $$
  select btrim(regexp_replace(lower(coalesce(p, '')), '[^[:alnum:]%$]+', ' ', 'g'))
$$;
revoke all on function public.plain_words(text) from public, anon;
grant execute on function public.plain_words(text) to authenticated, service_role;

-- Every new version (an edit, a pass, a restored version, a finished draft) starts with the claims of the versions
-- before it that still apply: the words of the claim are in the new text, or its section has not changed at all. The
-- member's status, source and note come with them. A claim that was cut stays with its own version, so restoring that
-- version brings it back. A member near the cap on stored claims loses only spare copies: saving a script never fails
-- because of this.
create or replace function public.carry_claims_to_new_version() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_text text; v_have integer; v_new integer; v_locked uuid; v_kept public.claims[];
begin
  if not exists (select 1 from public.claims c join public.script_versions sv on sv.id = c.script_version_id
    where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id) then return null; end if;
  select ' ' || public.plain_words(string_agg(s->>'text', ' ' order by ord)) || ' ' into v_text
    from jsonb_array_elements(case when jsonb_typeof(new.doc->'sections') = 'array' then new.doc->'sections' else '[]'::jsonb end) with ordinality as t(s, ord);
  select coalesce(array_agg(k.c), '{}') into v_kept from (
  select distinct on (public.plain_words(c.text)) c from public.claims c
  join public.script_versions sv on sv.id = c.script_version_id
  where sv.script_id = new.script_id and c.user_id = new.user_id and sv.id <> new.id and public.plain_words(c.text) <> ''
    and (position(' ' || public.plain_words(c.text) || ' ' in v_text) > 0
      or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(sv.doc->'sections') = 'array' then sv.doc->'sections' else '[]'::jsonb end) o
        join jsonb_array_elements(case when jsonb_typeof(new.doc->'sections') = 'array' then new.doc->'sections' else '[]'::jsonb end) n on n->>'id' = o->>'id'
        where o->>'id' = c.section_id and coalesce(btrim(o->>'text'), '') <> '' and public.normalize_ws(o->>'text') = public.normalize_ws(n->>'text')))
  order by public.plain_words(c.text), (c.reviewed_at is not null or c.source_url is not null) desc, sv.version desc, c.created_at
  ) k;
  v_new := cardinality(v_kept);
  if v_new = 0 then return null; end if;
  select count(*) into v_have from public.claims where user_id = new.user_id;
  if v_have + v_new > 4500 then
    select locked_version_id into v_locked from public.scripts where id = new.script_id;
    delete from public.claims c using public.script_versions sv, unnest(v_kept) k
    where sv.id = c.script_version_id and sv.script_id = new.script_id and c.user_id = new.user_id
      and sv.id <> new.id and sv.id is distinct from v_locked and public.plain_words(c.text) = public.plain_words(k.text);
    select count(*) into v_have from public.claims where user_id = new.user_id;
    if v_have + v_new > 4900 then return null; end if;
  end if;
  insert into public.claims (user_id, script_version_id, section_id, text, claim_type, risk, status, source_url, note, r5_flag, overclaim_flag, created_at, reviewed_at)
  select user_id, new.id, section_id, text, claim_type, risk, status, source_url, note, r5_flag, overclaim_flag, created_at, reviewed_at from unnest(v_kept);
  return null;
end $$;
revoke all on function public.carry_claims_to_new_version() from public, anon, authenticated;
drop trigger if exists script_versions_carry_claims on public.script_versions;
create trigger script_versions_carry_claims after insert on public.script_versions
for each row execute function public.carry_claims_to_new_version();

-- ===================================================================================================
-- P2-M5. What a person set stays set when the sheet is synced
-- ===================================================================================================

-- events.curated_overrides holds, per event column, the value a curator set or an organizer's approved claim brought:
--   {"application_deadline": {"value": "2027-03-01", "by": "organizer", "at": "...", "sheet": the sheet value refused since, if any}}
-- The import (lib/catalogue/diff.ts) leaves such a field alone while the sheet still says what it said before, and asks a
-- curator when the sheet says something new. It counts only while the event still holds that value.
alter table public.events add column if not exists curated_overrides jsonb not null default '{}'::jsonb;

-- Adds one field to the overrides when the value differs from the event or from any call the sheet brought.
create or replace function public.with_override(e public.events, p_field text, p_call_field text, p_value jsonb, p_by text) returns jsonb
language sql stable set search_path = public as $$
  select case when p_value is null or p_value = 'null'::jsonb then e.curated_overrides
    when to_jsonb(e)->p_field is distinct from p_value
      or exists (select 1 from public.application_calls c where c.event_id = e.id and to_jsonb(c)->p_call_field is distinct from p_value)
      then e.curated_overrides || jsonb_build_object(p_field, jsonb_build_object('value', p_value, 'by', p_by, 'at', now()))
    else e.curated_overrides end
$$;
revoke all on function public.with_override(public.events, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.with_override(public.events, text, text, jsonb, text) to service_role;

-- As in 0003, and what the curator set is remembered. The date as the sheet worded it goes when the date itself changes.
create or replace function public.verify_event(p_event uuid, p_status public.call_status default null, p_deadline date default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare e public.events;
begin
  if not public.is_curator() then raise exception 'permission denied'; end if;
  select * into e from public.events where id = p_event for update;
  e.curated_overrides := public.with_override(e, 'application_status', 'call_status', to_jsonb(p_status), 'curator');
  e.curated_overrides := public.with_override(e, 'application_deadline', 'deadline', to_jsonb(p_deadline), 'curator');
  update public.events set curator_verified = true, needs_review = false, verified_by = auth.uid(), last_verified_at = now(),
    application_status = coalesce(p_status, application_status), application_deadline = coalesce(p_deadline, application_deadline),
    deadline_raw = case when p_deadline is distinct from application_deadline and p_deadline is not null then null else deadline_raw end,
    status_seen_at = case when p_status is not null then now() else status_seen_at end,
    curated_overrides = coalesce(e.curated_overrides, curated_overrides)
    where id = p_event;
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (auth.uid(), 'curator', 'event.verify', 'event', p_event::text, jsonb_build_object('status', p_status, 'deadline', p_deadline, 'note', left(coalesce(p_note, ''), 300)));
end $$;
revoke all on function public.verify_event(uuid, public.call_status, date, text) from public, anon;
grant execute on function public.verify_event(uuid, public.call_status, date, text) to authenticated, service_role;

-- As in 0023, and what the organizer changed is remembered. The status and the deadline were checked today, by the
-- curator who approved them: without that date the next sync marks the call stale and hides the update again.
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
    if not found then raise exception 'CLAIM_EVENT_NOT_FOUND' using errcode = 'no_data_found'; end if;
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
  update public.organizer_claims set status = p_decision, reviewed_by = p_actor, reviewed_at = now(), review_note = p_review_note
    where id = p_claim returning * into result;
  insert into public.audit_log(actor_id, actor_role, action, resource_type, resource_id, details)
    values (p_actor, case when exists(select 1 from public.user_roles where user_id=p_actor and role='admin') then 'admin'::public.app_role else 'curator'::public.app_role end, 'organizer_claim_'||p_decision, 'organizer_claim', p_claim::text, jsonb_build_object('event_id',c.event_id,'fields',case when p_decision='approved' then (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(c.proposed_updates) k) else '[]'::jsonb end));
  return result;
end $$;
revoke all on function public.decide_organizer_claim(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.decide_organizer_claim(uuid, uuid, text, text) to service_role;

-- As in 0033, and a field whose sheet value now agrees with what a person set follows the sheet again.
create or replace function public.apply_call_import(p_call_id text, p_event uuid, p_run uuid, p_event_patch jsonb, p_call_patch jsonb, p_insert boolean)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  ev jsonb := coalesce(nullif(p_event_patch, 'null'::jsonb), '{}'::jsonb);
  ca jsonb := coalesce(nullif(p_call_patch, 'null'::jsonb), '{}'::jsonb);
  e public.events := jsonb_populate_record(null::public.events, ev);
  c public.application_calls := jsonb_populate_record(null::public.application_calls, ca);
  current_call public.application_calls;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  perform 1 from public.events where id = p_event for update;
  if not found then return 'conflict'; end if;
  select * into current_call from public.application_calls where call_id = p_call_id for update;
  if found and current_call.event_id <> p_event then return 'conflict'; end if;
  if current_call.id is null and not coalesce(p_insert, false) then return 'conflict'; end if;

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
end $function$;
revoke all on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.apply_call_import(text, uuid, uuid, jsonb, jsonb, boolean) to service_role;

-- As in 0034, and: an accepted sheet value takes the place of what a person set, and a refused one is remembered.
create or replace function public.decide_import_diff(p_diff bigint, p_accept boolean, p_actor uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
            last_seen_at = now(), curated_overrides = curated_overrides - %1$L%2$s where id = $2',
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
  -- Refused for a value a person set here: the same sheet value is not put to the curators again on the next sync.
  if not p_accept and d.entity = 'call' and d.field in ('call_status', 'deadline', 'application_form_url') then
    event_field := case d.field when 'call_status' then 'application_status' when 'deadline' then 'application_deadline' else 'form_url' end;
    update public.events set curated_overrides = jsonb_set(curated_overrides, array[event_field, 'sheet'], coalesce(d.after, 'null'::jsonb))
      where id = d.event_id and curated_overrides ? event_field;
  end if;
  update public.import_diffs set status = case when p_accept then 'accepted' else 'rejected' end,
    decided_by = p_actor, decided_at = now() where id = p_diff;
  return 'ok';
end $function$;
revoke all on function public.decide_import_diff(bigint, boolean, uuid) from public, anon, authenticated;
grant execute on function public.decide_import_diff(bigint, boolean, uuid) to service_role;

-- ===================================================================================================
-- P2-M6. A returned review is announced
-- ===================================================================================================

-- reviews.opened_at: when the member first read the returned review. Until then Today shows it as new.
alter table public.reviews add column if not exists opened_at timestamptz;

create or replace function public.mark_review_opened(p_review uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = 'insufficient_privilege'; end if;
  if not public.account_is_active() then raise exception 'active account required' using errcode = 'insufficient_privilege'; end if;
  update public.reviews set opened_at = now() where id = p_review and user_id = auth.uid() and status = 'returned' and opened_at is null;
end $$;
revoke all on function public.mark_review_opened(uuid) from public, anon;
grant execute on function public.mark_review_opened(uuid) to authenticated, service_role;

-- The email goes out when the review is returned. This is the second chance: a review of the last two weeks whose email
-- has not gone out and that has not been read yet. The daily run sends it.
create or replace function public.review_ready_notices_due()
returns table (user_id uuid, review_id uuid, kind text, returned_on date)
language sql stable security definer set search_path = public as $$
  select r.user_id, r.id, r.kind::text, (r.returned_at at time zone 'utc')::date
  from public.reviews r
  join public.user_roles ur on ur.user_id = r.user_id and ur.access <> 'removed'
  where r.status = 'returned' and r.returned_at > now() - interval '14 days' and r.opened_at is null
    and not exists (select 1 from public.member_reminder_log l where l.kind = 'review_ready' and l.subject_id = r.id)
    and not exists (select 1 from public.member_reminder_claims c where c.kind = 'review_ready' and c.subject_id = r.id and c.claimed_at > now() - interval '15 minutes')
  order by r.returned_at
$$;
revoke all on function public.review_ready_notices_due() from public, anon, authenticated;
grant execute on function public.review_ready_notices_due() to service_role;

-- ===================================================================================================
-- P2-M7. One reader for the allowances
-- ===================================================================================================

-- This month's row, made or brought in line with the plan before it is read, so a month that has just begun and a trial
-- that has just ended both show what is true now. The free plan has one set of ideas in all, not one a month, so on the
-- free plan it counts as used from the first set ever made (the same rule as trial_limit_check).
create or replace function public.my_allowances() returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); a jsonb; v_free boolean;
begin
  if v_user is null then return null; end if;
  perform public.ensure_allowance_row(v_user);
  select to_jsonb(x) - 'user_id' into a from public.allowances x
  where x.user_id = v_user and x.period_start = date_trunc('month', now() at time zone 'utc')::date;
  if a is null then return null; end if;
  v_free := public.is_spark_free(v_user);
  if v_free then
    a := a || jsonb_build_object('idea_batches_allowed', 1,
      'idea_batches_used', case when public.trial_limit_check(v_user, 'idea_batch') then 0 else 1 end);
  end if;
  return a || jsonb_build_object('free_plan', v_free);
end $$;
revoke all on function public.my_allowances() from public, anon;
grant execute on function public.my_allowances() to authenticated, service_role;

-- ===================================================================================================
-- P2-M8. The hidden monthly ceiling
-- ===================================================================================================

-- It was 1,200 credits, less than the 1,355 the five allowances on My account add up to. It guards against runaway use,
-- so it sits above everything a plan allows by name: 1,355 for the allowances and 1,400 for the fair-use limits (60
-- scorecards at 5, 60 expansions at 10, 20 framings at 5, 60 readiness reviews at 5, 10 fact-checks at 10).
create or replace function public.monthly_credit_ceiling() returns integer
language sql immutable set search_path = public as $$ select 2800 $$;
revoke all on function public.monthly_credit_ceiling() from public, anon, authenticated;
grant execute on function public.monthly_credit_ceiling() to service_role;

-- As in 0036, with the new ceiling.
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
    if used + charge > public.monthly_credit_ceiling() then raise exception 'COST_CAP_REACHED' using errcode = 'check_violation'; end if;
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

-- As in 0032, with the new ceiling.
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
  if used + p_credits > public.monthly_credit_ceiling() then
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

-- ===================================================================================================
-- P2-L1. One piece of work is one work session
-- ===================================================================================================

-- As in 0032. Every row is still written; counts_toward_week says which ones count: the first of its kind on a day (UTC,
-- like the week). A set of ideas and the scorecards that come with it are one kind.
create or replace function public.record_activity(p_user uuid, p_kind text, p_talk uuid default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_id bigint;
  v_week date := public.week_start_of();
  v_kinds text[] := case when p_kind in ('idea_batch', 'idea_scored') then array['idea_batch', 'idea_scored'] else array[p_kind] end;
  v_paused boolean;
  v_counts boolean;
begin
  insert into public.week_commitments (user_id, week_start) values (p_user, v_week) on conflict do nothing;
  -- The week's row is the lock: two saves at the same moment cannot both be the first of the day.
  select paused into v_paused from public.week_commitments where user_id = p_user and week_start = v_week for update;
  v_counts := not coalesce(v_paused, false) and not exists (select 1 from public.activity_log l
    where l.user_id = p_user and l.kind = any(v_kinds) and l.counts_toward_week
      and l.created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc');
  insert into public.activity_log (user_id, talk_id, kind, counts_toward_week) values (p_user, p_talk, p_kind, v_counts) returning id into v_id;
  if v_counts then
    update public.week_commitments set completed = completed + 1 where user_id = p_user and week_start = v_week;
  end if;
  return v_id;
end $$;
revoke all on function public.record_activity(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.record_activity(uuid, text, uuid) to service_role;
