-- Step 15: post-trial Spark caps and generous per-member row ceilings.
create or replace function public.is_spark_free(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.caller_may_act_for(p_user) and not public.has_member_access(p_user) and coalesce((select m.plan = 'spark' from public.memberships m where m.user_id = p_user), false)
$$;

create or replace function public.trial_limit_check(p_user uuid, p_kind text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare n integer;
begin
  if not public.caller_may_act_for(p_user) then return false; end if;
  if not public.is_trial_active(p_user) and not public.is_spark_free(p_user) then return true; end if;
  if p_kind = 'lock_idea' then
    select count(*) into n from public.ideas where user_id = p_user and status = 'locked'; return n < 1;
  elsif p_kind = 'idea_batch' then
    if public.is_trial_active(p_user) then return true; end if;
    select count(distinct coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)) into n from public.ideas where user_id = p_user; return n < 1;
  elsif p_kind = 'application' then
    if public.is_trial_active(p_user) then return true; end if;
    select count(*) into n from public.applications where user_id = p_user; return n < 1;
  elsif p_kind = 'track_event' then
    select count(distinct event_id) into n from (select event_id from public.target_list where user_id = p_user union select event_id from public.applications where user_id = p_user and event_id is not null) x;
    return n < 3;
  end if;
  return true;
end $$;

-- Enforce low-cost, generous ceilings at the database boundary. Friendly errors are mapped by server actions.
create or replace function public.enforce_member_row_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer; lim integer; uid uuid := coalesce((to_jsonb(new)->>'user_id')::uuid, (to_jsonb(new)->>'owner_id')::uuid);
begin
  if uid is null then return new; end if;
  if not public.caller_may_act_for(uid) then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  lim := case tg_table_name
    when 'talks' then 50 when 'ideas' then 500 when 'idea_dossiers' then 20 when 'idea_expansions' then 500
    when 'idea_briefs' then 100 when 'outlines' then 100 when 'prior_stages' then 100 when 'writing_samples' then 20
    when 'applications' then 100 when 'target_list' then 50 when 'scripts' then 50
    when 'script_versions' then 500 when 'outline_versions' then 300 when 'pitch_packs' then 100
    when 'pitch_variants' then 300 when 'claims' then 5000 else null end;
  if lim is null then return new; end if;
  execute format('select count(*) from public.%I where user_id = $1', tg_table_name) into n using uid;
  if n >= lim then raise exception 'MEMBER_ROW_LIMIT:%', lim using errcode = 'check_violation'; end if;
  return new;
end $$;

do $$ declare t text; begin
  foreach t in array array['talks','ideas','idea_dossiers','idea_expansions','idea_briefs','outlines','prior_stages','writing_samples','applications','target_list','scripts','script_versions','outline_versions','pitch_packs','pitch_variants','claims'] loop
    execute format('drop trigger if exists member_row_limit on public.%I', t);
    execute format('create trigger member_row_limit before insert on public.%I for each row execute function public.enforce_member_row_limit()', t);
  end loop;
end $$;

-- Backstop the post-trial caps for writes that bypass the server action pre-checks.
create or replace function public.enforce_spark_write_limits() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not public.caller_may_act_for(new.user_id) then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  if tg_table_name = 'applications' and public.is_spark_free(new.user_id) then
    select count(*) into n from public.applications where user_id = new.user_id;
    if n >= 1 then raise exception 'SPARK_APPLICATION_LIMIT' using errcode = 'check_violation'; end if;
  elsif tg_table_name = 'ideas' and public.is_spark_free(new.user_id) then
    select count(distinct coalesce(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)) into n from public.ideas where user_id = new.user_id;
    if n >= 1 and not exists (select 1 from public.ideas where user_id = new.user_id and batch_id = new.batch_id) then
      raise exception 'SPARK_IDEA_BATCH_LIMIT' using errcode = 'check_violation';
    end if;
  elsif tg_table_name = 'target_list' and public.is_spark_free(new.user_id) then
    if not exists (select 1 from public.target_list where user_id = new.user_id and event_id = new.event_id)
      and not exists (select 1 from public.applications where user_id = new.user_id and event_id = new.event_id)
      and not public.trial_limit_check(new.user_id, 'track_event') then
      raise exception 'SPARK_EVENT_LIMIT' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger spark_application_limit before insert on public.applications for each row execute function public.enforce_spark_write_limits();
create trigger spark_idea_batch_limit before insert on public.ideas for each row execute function public.enforce_spark_write_limits();
create trigger spark_target_limit before insert on public.target_list for each row execute function public.enforce_spark_write_limits();

-- Atomic claim per member and deterministic action key. Expired claims recover from crashed workers.
create table if not exists public.ai_action_claims (
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null,
  claimed_at timestamptz not null default now(),
  primary key (user_id, idempotency_key)
);
alter table public.ai_action_claims enable row level security;
alter table public.ai_action_claims force row level security;
create or replace function public.ai_action_claim(p_user uuid, p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
declare inserted integer;
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  delete from public.ai_action_claims where user_id = p_user and idempotency_key = left(p_key, 200) and claimed_at < now() - interval '10 minutes';
  insert into public.ai_action_claims(user_id, idempotency_key) values (p_user, left(p_key, 200)) on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted = 1;
end $$;
create or replace function public.ai_action_release(p_user uuid, p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.caller_is_server() then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  delete from public.ai_action_claims where user_id = p_user and idempotency_key = left(p_key, 200);
end $$;
revoke all on function public.is_spark_free(uuid), public.trial_limit_check(uuid,text), public.enforce_member_row_limit(), public.enforce_spark_write_limits(), public.ai_action_claim(uuid,text), public.ai_action_release(uuid,text) from public, anon, authenticated;
grant execute on function public.is_spark_free(uuid), public.trial_limit_check(uuid,text) to authenticated, service_role;
grant execute on function public.ai_action_claim(uuid,text), public.ai_action_release(uuid,text) to service_role;

create or replace function public.reserve_credits(p_user uuid, p_action text, p_credits integer, p_idempotency_key text, p_talk uuid default null)
returns public.credits_ledger language plpgsql security definer set search_path = public as $$
declare row public.credits_ledger%rowtype;
begin
  if not public.caller_may_act_for(p_user) then raise exception 'permission denied' using errcode = 'insufficient_privilege'; end if;
  select * into row from public.credits_ledger where user_id = p_user and idempotency_key = p_idempotency_key for update;
  if found and row.status = 'released' then
    update public.credits_ledger set status = 'reserved', credits = p_credits, settled_at = null, note = null, talk_id = p_talk, action_key = p_action where id = row.id returning * into row;
    return row;
  end if;
  if found then return row; end if;
  insert into public.credits_ledger (user_id, talk_id, action_key, credits, status, idempotency_key) values (p_user, p_talk, p_action, p_credits, 'reserved', p_idempotency_key) returning * into row;
  return row;
end $$;
revoke all on function public.reserve_credits(uuid,text,integer,text,uuid) from public, anon, authenticated;
grant execute on function public.reserve_credits(uuid,text,integer,text,uuid) to service_role;

alter table public.ideas add column if not exists batch_position integer;
create unique index if not exists ideas_user_batch_position_unique on public.ideas(user_id, batch_id, batch_position) where batch_id is not null and batch_position is not null;
