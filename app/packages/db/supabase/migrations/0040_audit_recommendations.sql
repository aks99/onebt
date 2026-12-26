-- 0040: the recommendations of the four audit reports, database part. Re-runnable, like 0032 to 0039.
--
-- Deploy this before the app code that uses it. Every function the deployed app calls today keeps its name, parameters
-- and return type. Two functions are new, both for administrators only. Nothing in an earlier migration is edited.
--
--   onboarding   until the last onboarding step is done, a member can go back and choose another starting point
--   reminders    a deadline reminder that was missed on its day goes out on the next run
--   open calls   the view behind the public preview uses the same rule as the member Finder, and is no longer readable by a
--                signed-in account
--   amplify      a press kit knows when it last changed, so two open tabs cannot overwrite each other
--   visitors     older functions that only refused a visitor from the inside can no longer be called by one
--   billing      a list of money matters that wait for a person: invoices without a subscription, stuck seat holds,
--                refunds that are owed
--   operations   one overview of work that stopped halfway

-- ===================================================================================================
-- Onboarding: changing the starting point
-- ===================================================================================================

-- As in 0032 for a first call. When the member already has a talk:
--   * after onboarding is finished the talk is returned as it is, and another path is refused;
--   * before that, the talk is moved to the path that was asked for. What the earlier choice created on its own (the
--     accepted application of an invitation, the publication of a published talk) is taken back first. Anything the
--     member has built since then is a reason to refuse, never something to undo.
create or replace function public.start_onboarding_talk(
  p_path public.talk_path, p_slot integer, p_event_date date, p_event_name text, p_url text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  member uuid := auth.uid();
  t public.talks%rowtype;
  own_application uuid;                                  -- the application an invitation created here
  v_name text := nullif(btrim(p_event_name), '');
  talk_id uuid;
begin
  if member is null or not public.account_is_active() then
    raise exception 'active account required' using errcode = 'insufficient_privilege';
  end if;
  if p_path is null then raise exception 'PATH_REQUIRED' using errcode = 'invalid_parameter_value'; end if;
  perform pg_advisory_xact_lock(hashtextextended('onboarding:' || member::text, 0));
  select * into t from public.talks where user_id = member and archived_at is null order by created_at desc limit 1 for update;

  if found then
    if exists (select 1 from public.profiles where user_id = member and expectation_acknowledged_at is not null) then
      if t.path = p_path then return t.id; end if;
      raise exception 'PATH_CHANGE_NOT_ALLOWED' using errcode = 'check_violation';
    end if;
    -- An application the member logged has the day it was sent. The one made below has none.
    if t.path = 'invited' then
      select a.id into own_application from public.applications a
      where a.talk_id = t.id and a.user_id = member and a.status = 'accepted' and a.event_id is null and a.applied_at is null
      order by a.created_at limit 1;
    end if;

    if t.path <> p_path then
      if exists (select 1 from public.outlines o where o.talk_id = t.id)
        or exists (select 1 from public.scripts s where s.talk_id = t.id)
        or exists (select 1 from public.applications a where a.talk_id = t.id and a.status = 'accepted' and a.id is distinct from own_application) then
        raise exception 'PATH_CHANGE_NOT_ALLOWED' using errcode = 'check_violation';
      end if;
      if own_application is not null then
        delete from public.applications where id = own_application;
        delete from public.milestones m where m.user_id = member and m.talk_id = t.id and m.key = 'acceptance_logged';
      end if;
      if t.path = 'published' then
        delete from public.milestones m where m.user_id = member and m.talk_id = t.id and m.key = 'talk_published';
        delete from public.launch_plans l where l.talk_id = t.id and l.plan = '[]'::jsonb and l.copy_kit = '{}'::jsonb and l.upload_pack = '{}'::jsonb;
      end if;
      update public.talks set
        path = p_path,
        stage = case when p_path = 'invited' then 'write'::public.talk_stage when idea_id is not null then 'discover' else 'position' end,
        slot_minutes = case when p_path = 'invited' then coalesce(p_slot, 10) else 10 end,
        event_id = null,
        event_date = case when p_path = 'invited' then p_event_date end,
        event_name_manual = case when p_path = 'invited' then v_name end,
        publication = case when t.path = 'published' then 'not_delivered' else publication end,
        published_url = case when t.path = 'published' then null else published_url end,
        published_at = case when t.path = 'published' then null else published_at end
      where id = t.id;
      if p_path = 'published' then
        perform public.set_publication(t.id, 'published', p_url);
      elsif p_path = 'invited' and v_name is not null then
        insert into public.applications (user_id, talk_id, event_name_manual, status, outcome, event_date)
        values (member, t.id, v_name, 'accepted', 'accepted', p_event_date);
      end if;
    elsif p_path = 'invited' then
      -- The same path with corrected answers.
      if own_application is not null and v_name is not null then
        update public.applications a set event_name_manual = v_name, event_date = p_event_date where a.id = own_application;
      elsif v_name is not null then
        insert into public.applications (user_id, talk_id, event_name_manual, status, outcome, event_date)
        values (member, t.id, v_name, 'accepted', 'accepted', p_event_date);
      end if;
      update public.talks set slot_minutes = coalesce(p_slot, slot_minutes), event_date = coalesce(p_event_date, event_date),
        event_name_manual = coalesce(v_name, event_name_manual) where id = t.id;
    end if;
    return t.id;
  end if;

  insert into public.talks (user_id, path, stage, slot_minutes, event_date, event_name_manual)
  values (member, p_path, case when p_path = 'invited' then 'write'::public.talk_stage else 'position' end,
    case when p_path = 'invited' then coalesce(p_slot, 10) else 10 end,
    case when p_path = 'invited' then p_event_date end,
    case when p_path = 'invited' then v_name end)
  returning id into talk_id;
  if p_path = 'published' then
    perform public.set_publication(talk_id, 'published', p_url);
  elsif p_path = 'invited' and v_name is not null then
    insert into public.applications (user_id, talk_id, event_name_manual, status, outcome, event_date)
    values (member, talk_id, v_name, 'accepted', 'accepted', p_event_date);
  end if;
  return talk_id;
end $$;
revoke all on function public.start_onboarding_talk(public.talk_path, integer, date, text, text) from public, anon, authenticated;
grant execute on function public.start_onboarding_talk(public.talk_path, integer, date, text, text) to authenticated;

-- ===================================================================================================
-- Deadline reminders that catch up
-- ===================================================================================================

-- As in 0031, where a reminder was due only on the exact day: 14, 7, 3 or 1 days before the deadline. A day the job did
-- not run lost that reminder. Now the due reminder is the nearest of those days that has been reached, until the deadline
-- itself, so one that was missed goes out on the next run and one that was sent never goes twice. days_before is still
-- that day (it keys reminder_log), not the number of days left. An event saved after the day had passed does not get the
-- reminder of a day the member could not have seen.
create or replace function public.deadline_reminders_due(p_today date default (now() at time zone 'utc')::date)
returns table (user_id uuid, event_id uuid, event_name text, deadline date, days_before integer)
language sql stable security definer set search_path = public, pg_temp as $$
  with interested as (
    select x.user_id, x.event_id, min(x.since) as since from (
      select t.user_id, t.event_id, (t.created_at at time zone 'utc')::date as since from public.target_list t
      union all select a.user_id, a.event_id, (a.created_at at time zone 'utc')::date from public.applications a
        where a.event_id is not null and a.status in ('planned', 'researching', 'drafting', 'ready')) x
    group by x.user_id, x.event_id
  )
  select i.user_id, e.id, e.name, e.application_deadline, d.days
  from interested i
  join public.events e on e.id = i.event_id and e.curator_verified and not e.expired and e.application_deadline is not null
  join public.profiles p on p.user_id = i.user_id and p.deadline_reminders
  join lateral (select min(v.days) as days from (values (14), (7), (3), (1)) v(days) where v.days >= e.application_deadline - p_today) d
    on e.application_deadline >= p_today and d.days is not null
  where (e.application_deadline - p_today = d.days or i.since <= e.application_deadline - d.days)
    and public.has_full_catalogue_access(i.user_id)
    and not exists (select 1 from public.reminder_log r where r.user_id = i.user_id and r.event_id = e.id and r.days_before = d.days and r.deadline = e.application_deadline)
$$;
revoke all on function public.deadline_reminders_due(date) from public, anon, authenticated;
grant execute on function public.deadline_reminders_due(date) to service_role;

-- ===================================================================================================
-- The open-calls view
-- ===================================================================================================

-- One rule for an open call: call_is_accepting (0039), the member Finder and this view, which feeds the public preview and
-- the public count. The view left out calls that stay open all year ('rolling'), so the public pages said fewer calls
-- were open than a member finds. The rule is written out because a view asks the reader, not its owner, for the right to
-- call a function. tests/audit_recommendations_0040_checks.sql holds the two together.
create or replace view public.public_open_calls as
select e.id, e.name, e.city, e.country_code, e.theme, e.event_date, e.application_status, e.last_verified_at
from public.events e
where e.curator_verified and not e.expired and e.application_status in ('open', 'rolling')
  and (e.application_deadline is null or e.application_deadline >= (now() at time zone 'utc')::date)
  and (e.event_date is null or e.event_date >= (now() at time zone 'utc')::date);

-- 0037 took this view from visitors and left it to every signed-in account, a removed one included. Nobody needs it:
-- the preview function and the public count run with their owner's rights.
revoke all on public.public_open_calls from public, anon, authenticated;

-- Older functions that run with their owner's rights were never taken from PUBLIC, so a visitor could call them. Each one
-- refuses a visitor in its own body, which made that check the only thing in the way. Now a visitor cannot call them at
-- all. Whoever else could call one before still can. No policy applies to visitors, and the only two functions their
-- screens need are left alone.
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, has_function_privilege('authenticated', p.oid, 'execute') as member, has_function_privilege('service_role', p.oid, 'execute') as server
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
      and has_function_privilege('anon', p.oid, 'execute') and p.proname not in ('founding_seats_remaining', 'public_open_calls_preview')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    if f.member then execute format('grant execute on function %s to authenticated', f.sig); end if;
    if f.server then execute format('grant execute on function %s to service_role', f.sig); end if;
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
end $$;

-- Two soft limits, written down where the next person will look.
comment on function public.report_event(uuid, public.report_kind, text, text) is
  'Ten reports in 24 hours for one member, counted on the rows that exist now. Members may delete their own reports, so this is a brake on accidents and noise, not a hard limit. Curators see every report that is open.';
comment on function public.merge_events(uuid, uuid) is
  'Moves members, applications, reports and organizer requests to the event that is kept. While the applications move, the session setting app.merging_events is on so that their readiness is not reset. It is an ordinary setting and not a permission: the API gives members no way to set it, and code that lets a caller run free SQL must not be added beside it.';

-- ===================================================================================================
-- Two tabs and one press kit
-- ===================================================================================================

-- The app saves a press kit, quote kit, article draft or slides checklist only when updated_at is still what the screen
-- loaded, so a save in one tab cannot replace the work of another. The other three move that time on every change since
-- 0020. The press kit never did.
drop trigger if exists touch_updated_at on public.press_kits;
create trigger touch_updated_at before update on public.press_kits for each row execute function public.touch_updated_at();

-- ===================================================================================================
-- Billing matters that wait for a person
-- ===================================================================================================

-- Beside admin_billing (0039), which lists paid checkouts without a product, unpaid renewals and overlapping plans.
--   unmatched_invoices  an invoice that no stored subscription explains
--   stuck_seat_holds    a founding seat still held, or a checkout still open here, an hour after it should have ended
--   owed_refunds        a payment that was taken twice, with no confirmed refund on record
create or replace function public.admin_billing_open_items() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  return jsonb_build_object(
    'unmatched_invoices', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'email', u.email, 'status', i.status, 'amount_paid_cents', i.amount_paid_cents,
        'stripe_subscription_id', i.stripe_subscription_id, 'created_at', i.created_at) order by i.created_at desc), '[]')
      from (select * from public.invoices n where n.subscription_id is null and n.status <> 'refunded' and n.created_at < now() - interval '1 hour'
          and not exists (select 1 from public.founding_seat_reservations d where d.subscription_id = n.stripe_subscription_id and d.resolution = 'duplicate')
        order by n.created_at desc limit 50) i join auth.users u on u.id = i.user_id),
    'stuck_seat_holds', (select coalesce(jsonb_agg(jsonb_build_object('user_id', h.user_id, 'email', u.email, 'checkout', h.checkout, 'since', h.since) order by h.since), '[]')
      from (
        select s.user_id, s.checkout_session_id as checkout, s.held_at as since from public.founding_seat_holds s where s.held_at < now() - interval '2 hours'
        union
        select r.user_id, r.checkout_session_id, r.created_at from public.founding_seat_reservations r
        where r.resolution is null and coalesce(r.expires_at, r.created_at + interval '45 minutes') < now() - interval '1 hour'
          and not exists (select 1 from public.founding_seat_holds s where s.user_id = r.user_id and s.held_at < now() - interval '2 hours')
      ) h join auth.users u on u.id = h.user_id),
    'owed_refunds', (select coalesce(jsonb_agg(jsonb_build_object('id', r.checkout_session_id, 'email', u.email, 'subscription_id', r.subscription_id,
        'refund_status', r.refund_status, 'reason', r.refund_reason, 'since', r.resolved_at) order by r.resolved_at), '[]')
      from public.founding_seat_reservations r join auth.users u on u.id = r.user_id
      where r.resolution = 'duplicate' and r.refund_status is distinct from 'succeeded' and r.refund_reason is distinct from 'overlapping_plan_refunded'));
end $$;
revoke all on function public.admin_billing_open_items() from public, anon, authenticated;
grant execute on function public.admin_billing_open_items() to authenticated, service_role;

-- ===================================================================================================
-- Work that stopped halfway
-- ===================================================================================================

-- Counts, ages and labels for the admin home page. Never what a member wrote, and no member is named.
create or replace function public.admin_workflow_health() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.assert_admin();
  return jsonb_build_object(
    'interrupted_script_drafts', (select jsonb_build_object('count', count(*), 'oldest', min(s.draft_started_at)) from public.scripts s
      where s.draft_id is not null and s.draft_started_at < now() - interval '1 day'),
    'ai_refusals_7d', (select coalesce(jsonb_agg(jsonb_build_object('action', x.action_key, 'code', x.error_code, 'times', x.times, 'members', x.members) order by x.times desc, x.action_key), '[]')
      from (select l.action_key, coalesce(l.error_code, l.status) as error_code, count(*) as times, count(distinct l.user_id) as members from public.llm_calls l
        where l.status <> 'ok' and l.created_at > now() - interval '7 days' group by 1, 2 order by count(*) desc limit 10) x),
    'imports', jsonb_build_object(
      'unfinished', (select count(*) from public.crawler_runs r where r.finished_at is null and r.started_at between now() - interval '30 days' and now() - interval '1 hour'),
      'last_sheet_sync', (select max(r.finished_at) from public.crawler_runs r where r.kind = 'google_sheet')),
    'organizer_requests', (select jsonb_build_object('count', count(*), 'oldest', min(c.created_at)) from public.organizer_claims c where c.status = 'pending'),
    'event_reports', (select jsonb_build_object('count', count(*), 'oldest', min(r.created_at)) from public.event_reports r where r.status = 'open'),
    'reviews', jsonb_build_object(
      'waiting_for_material', (select count(*) from public.reviews r where r.status in ('purchased', 'assigned') and r.submitted_at is null and r.created_at < now() - interval '3 days'),
      'overdue', (select count(*) from public.reviews r where r.status = 'in_progress' and r.due_at < (now() at time zone 'utc')::date),
      'returned_not_told', (select count(*) from public.reviews r where r.status = 'returned' and r.returned_at < now() - interval '1 day' and r.opened_at is null
        and not exists (select 1 from public.member_reminder_log l where l.kind = 'review_ready' and l.subject_id = r.id))),
    'failed_emails_7d', (select coalesce(jsonb_agg(jsonb_build_object('template', x.template, 'times', x.times) order by x.times desc, x.template), '[]')
      from (select m.template, count(*) as times from public.email_log m where m.status like 'failed%' and m.created_at > now() - interval '7 days' group by 1 order by count(*) desc limit 10) x));
end $$;
revoke all on function public.admin_workflow_health() from public, anon, authenticated;
grant execute on function public.admin_workflow_health() to authenticated, service_role;
