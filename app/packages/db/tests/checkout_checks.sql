-- Run after migrations 0001-0024. One payable plan checkout per member (Codex audit C1).
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,email) values
 ('c1000000-0000-0000-0000-000000000001','c1-one@test.local'),
 ('c1000000-0000-0000-0000-000000000002','c1-two@test.local') on conflict(id) do nothing;
do $$
declare u1 uuid := 'c1000000-0000-0000-0000-000000000001'; u2 uuid := 'c1000000-0000-0000-0000-000000000002';
  t1 text; t2 text; failed boolean;
begin
  -- one claim per member; a second request gets nothing while the first is unresolved
  t1 := public.claim_plan_checkout(u1);
  if t1 is null or t1 not like 'pending:%' then raise exception 'first claim must return a pending token'; end if;
  if public.claim_plan_checkout(u1) is not null then raise exception 'second claim must be refused while the first is open'; end if;
  if public.claim_plan_checkout(u2) is null then raise exception 'another member must not be blocked'; end if;
  if not public.abandon_plan_checkout(u2, (select checkout_session_id from public.founding_seat_reservations where user_id = u2)) then raise exception 'abandon must report an owned claim'; end if;
  -- the database itself refuses a second unresolved reservation
  failed := false;
  begin insert into public.founding_seat_reservations(checkout_session_id,user_id,claimed_tier) values ('cs_c1_sneak', u1, 'regular');
  exception when unique_violation then failed := true; end;
  if not failed then raise exception 'unique index on open reservations missing'; end if;
  -- a fresh pending claim cannot be taken over; a stale one can
  if public.claim_plan_checkout(u1, t1) is not null then raise exception 'fresh pending claim was taken over'; end if;
  if (select resolution from public.founding_seat_reservations where checkout_session_id = t1) is not null then raise exception 'fresh pending claim was resolved'; end if;
  -- recording swaps the session id in and points the hold at it
  insert into public.founding_seat_holds(user_id) values (u1);
  if not public.record_plan_checkout(u1, t1, 'cs_c1_a', 'founding', true) then raise exception 'record must succeed for the owner of the claim'; end if;
  if (select checkout_session_id from public.founding_seat_holds where user_id = u1) <> 'cs_c1_a' then raise exception 'hold not tied to the session'; end if;
  if public.record_plan_checkout(u1, t1, 'cs_c1_twice', 'founding', true) then raise exception 'a used token must not record a second session'; end if;
  if public.abandon_plan_checkout(u1, 'cs_c1_a') then raise exception 'abandon must never remove a real session'; end if;
  -- still one open reservation: a new claim needs the old one replaced (the app does that only after Stripe confirms it expired)
  if public.claim_plan_checkout(u1) is not null then raise exception 'claim must be refused while a session is open'; end if;
  t2 := public.claim_plan_checkout(u1, 'cs_c1_a');
  if t2 is null then raise exception 'replace-and-claim failed'; end if;
  if (select resolution from public.founding_seat_reservations where checkout_session_id = 'cs_c1_a') <> 'released' then raise exception 'replaced session not released'; end if;
  if public.claim_plan_checkout(u1, 'cs_c1_a') is not null then raise exception 'a second replacer must lose'; end if;
  -- a stale pending claim is taken over, and the dead request can no longer record its session
  update public.founding_seat_reservations set created_at = now() - interval '3 minutes' where checkout_session_id = t2;
  t1 := public.claim_plan_checkout(u1, t2);
  if t1 is null then raise exception 'stale pending claim must be replaceable'; end if;
  if public.record_plan_checkout(u1, t2, 'cs_c1_late', 'founding', true) then raise exception 'a taken-over claim must not record'; end if;
  if not public.record_plan_checkout(u1, t1, 'cs_c1_b', 'founding', true) then raise exception 'record b failed'; end if;

  -- settlement: the replaced session is paid first, the newer one second => one plan, one duplicate
  if public.settle_plan_checkout(u1, 'cs_c1_a', now(), 'founding', 'sub_c1_a') <> 'paid' then raise exception 'first payment must be the plan'; end if;
  if public.settle_plan_checkout(u1, 'cs_c1_a', now(), 'founding', 'sub_c1_a') <> 'paid' then raise exception 'settle must be repeatable'; end if;
  if public.settle_plan_checkout(u1, 'cs_c1_b', now(), 'founding', 'sub_c1_b') <> 'duplicate' then raise exception 'second payment must be a duplicate'; end if;
  if public.settle_plan_checkout(u1, 'cs_c1_b', now(), 'founding', 'sub_c1_b') <> 'duplicate' then raise exception 'duplicate verdict must be repeatable'; end if;
  if (select subscription_id from public.founding_seat_reservations where checkout_session_id = 'cs_c1_b') <> 'sub_c1_b' then raise exception 'duplicate subscription not recorded'; end if;
  -- a paid session with no row, created while another was paid, is a duplicate and is written down
  if public.settle_plan_checkout(u1, 'cs_c1_orphan', now() - interval '1 hour', 'founding', 'sub_c1_o') <> 'duplicate' then raise exception 'unrecorded second payment must be a duplicate'; end if;
  if not exists (select 1 from public.founding_seat_reservations where checkout_session_id = 'cs_c1_orphan' and resolution = 'duplicate') then raise exception 'orphan not written down'; end if;
  -- a later purchase (claimed after the first was paid) is a normal purchase
  update public.founding_seat_reservations set resolved_at = now() - interval '40 days' where checkout_session_id = 'cs_c1_a';
  t1 := public.claim_plan_checkout(u1);
  if t1 is null then raise exception 'claim after settlement failed'; end if;
  perform public.record_plan_checkout(u1, t1, 'cs_c1_later', 'regular', false);
  if public.settle_plan_checkout(u1, 'cs_c1_later', now(), 'regular', 'sub_c1_l') <> 'paid' then raise exception 'a later purchase must not be a duplicate'; end if;
  -- another member is never affected
  if public.settle_plan_checkout(u2, 'cs_c1_u2', now() - interval '1 hour', 'regular', 'sub_c1_u2') <> 'paid' then raise exception 'members must be settled separately'; end if;
end $$;
-- B2: ending a plan as of the kept subscription's end sets the founding flag outright and keeps that end date
do $$
declare u1 uuid := 'c1000000-0000-0000-0000-000000000001'; m public.memberships%rowtype; ended timestamptz := now() - interval '40 days';
begin
  perform public.apply_paid_plan(u1, 'founding', 'twelve_month', true, now() + interval '300 days');   -- what a duplicate left behind
  perform public.end_plan_as_of(u1, false, ended);
  select * into m from public.memberships where user_id = u1;
  if m.plan <> 'spark' or m.billing_period is not null or m.founding_price or m.plan_ends_at <> ended then raise exception 'plan must end as of the given date without the founding price'; end if;
  perform public.apply_paid_plan(u1, 'regular', 'monthly', false, now() + interval '20 days');
  perform public.end_plan_as_of(u1, true, now() - interval '5 days');
  select * into m from public.memberships where user_id = u1;
  if m.plan <> 'spark' or not m.founding_price or m.plan_ends_at > now() - interval '5 days' then raise exception 'founding price must be put back inside the 30 days'; end if;
  perform public.end_plan_as_of(u1, true, now() + interval '10 days');
  select * into m from public.memberships where user_id = u1;
  if m.plan_ends_at > now() then raise exception 'an ended plan must not end in the future'; end if;
end $$;
-- members and visitors cannot call any of it
do $$
declare fn text;
begin
  foreach fn in array array['claim_plan_checkout(uuid,text)','record_plan_checkout(uuid,text,text,public.plan_kind,boolean)','abandon_plan_checkout(uuid,text)','settle_plan_checkout(uuid,text,timestamptz,public.plan_kind,text)','end_plan_as_of(uuid,boolean,timestamptz)'] loop
    if has_function_privilege('authenticated', ('public.' || fn)::regprocedure, 'execute') or has_function_privilege('anon', ('public.' || fn)::regprocedure, 'execute') then
      raise exception '% is open to members or visitors', fn; end if;
    if not has_function_privilege('service_role', ('public.' || fn)::regprocedure, 'execute') then raise exception '% is closed to the server', fn; end if;
  end loop;
end $$;
-- Fable audit: Stripe statuses and invoice subscription references must tolerate arrival order.
do $$
declare u uuid := 'c1000000-0000-0000-0000-000000000001'; s text; failed boolean := false;
begin
  foreach s in array array['incomplete','unpaid','incomplete_expired'] loop
    insert into public.subscriptions(id,user_id,stripe_customer_id,status,plan,billing_period,price_id,amount_cents)
      values ('sub_status_'||s,u,'cus_fable',s::public.subscription_status,'regular','monthly','price_regular',9700);
  end loop;
  if (select count(*) from public.subscriptions where id like 'sub_status_%') <> 3 then raise exception 'all Stripe subscription statuses must be storable'; end if;
  insert into public.invoices(id,user_id,subscription_id,amount_paid_cents,status)
    values ('in_fable_orphan',u,null,9700,'paid');
  if not exists(select 1 from public.invoices where id='in_fable_orphan' and subscription_id is null) then raise exception 'invoice without stored subscription must be storable'; end if;
  begin
    insert into public.invoices(id,user_id,subscription_id,amount_paid_cents,status)
      values ('in_fable_bad_fk',u,'sub_not_stored',9700,'paid');
  exception when foreign_key_violation then failed := true; end;
  if not failed then raise exception 'invoice FK must still reject a non-null unknown subscription'; end if;
end $$;
rollback;
