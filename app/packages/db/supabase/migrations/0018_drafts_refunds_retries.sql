-- One Big Talk: migration 18
-- Fixes from the 16 Nov 2026 review (build step 15; blueprint v1.19, Appendix C).
--   1. A script draft is saved on the server section by section, so closing the tab loses nothing.
--   2. One script draft uses one "script draft" from the monthly allowance, however many sections it has.
--   3. A generation that fails gives the allowance back.
--   4. A retry of a finished script section returns the saved result instead of calling the model again.

-- ---------------------------------------------------------------
-- 1. The draft in progress lives on the script row until its last section is written.
-- ---------------------------------------------------------------
alter table public.scripts add column if not exists draft_doc jsonb;
alter table public.scripts add column if not exists draft_id uuid;
alter table public.scripts add column if not exists draft_started_at timestamptz;

-- ---------------------------------------------------------------
-- 2. Allowance used once per piece of work (a script draft), not once per model call.
-- ---------------------------------------------------------------
create table if not exists public.allowance_scopes (
  user_id uuid not null references auth.users(id) on delete cascade,
  allowance_key text not null,
  scope_id text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, allowance_key, scope_id)
);
alter table public.allowance_scopes enable row level security;
alter table public.allowance_scopes force row level security;
create policy allowance_scopes_admin_read on public.allowance_scopes for select to authenticated using (public.is_admin());

-- True when the allowance was used now; false when this piece of work was already paid for.
-- Raises ALLOWANCE_EXHAUSTED like consume_allowance, and then records nothing.
create or replace function public.consume_allowance_once(p_user uuid, p_key text, p_scope text) returns boolean
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.allowance_scopes (user_id, allowance_key, scope_id) values (p_user, p_key, left(p_scope, 200))
  on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then return false; end if;
  perform public.consume_allowance(p_user, p_key);
  return true;
end $$;

-- ---------------------------------------------------------------
-- 3. Give an allowance or a fair-use count back after a failed generation. Never below zero.
-- ---------------------------------------------------------------
create or replace function public.refund_allowance(p_user uuid, p_key text, p_scope text default null) returns void
language plpgsql security definer set search_path = public as $$
declare ps date := date_trunc('month', now() at time zone 'utc')::date; col text;
begin
  col := case p_key
    when 'idea_batch' then 'idea_batches_used'
    when 'tailored_application' then 'tailored_applications_used'
    when 'outline' then 'outlines_used'
    when 'script_draft' then 'script_drafts_used'
    when 'editing_pass' then 'editing_passes_used'
    else null end;
  if col is null then raise exception 'UNKNOWN_ALLOWANCE: %', p_key using errcode = 'invalid_parameter_value'; end if;
  execute format('update public.allowances set %I = greatest(%I - 1, 0) where user_id = $1 and period_start = $2', col, col) using p_user, ps;
  if p_scope is not null then
    delete from public.allowance_scopes where user_id = p_user and allowance_key = p_key and scope_id = left(p_scope, 200);
  end if;
end $$;

create or replace function public.refund_fair_use(p_user uuid, p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare ps date := date_trunc('month', now() at time zone 'utc')::date; col text;
begin
  if p_key !~ '^[a-z_]+$' then raise exception 'UNKNOWN_FAIR_USE: %', p_key using errcode = 'invalid_parameter_value'; end if;
  col := 'fair_use_' || p_key || '_used';
  execute format('update public.allowances set %I = greatest(%I - 1, 0) where user_id = $1 and period_start = $2', col, col) using p_user, ps;
end $$;

-- ---------------------------------------------------------------
-- 4. Saved results for retries. Kept two days, then removed. Service role only.
-- ---------------------------------------------------------------
create table if not exists public.ai_results (
  user_id uuid not null references auth.users(id) on delete cascade,
  idempotency_key text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, idempotency_key)
);
alter table public.ai_results enable row level security;
alter table public.ai_results force row level security;

create or replace function public.ai_result_put(p_user uuid, p_key text, p_result jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.ai_results (user_id, idempotency_key, result) values (p_user, left(p_key, 200), p_result)
  on conflict (user_id, idempotency_key) do nothing;
  if random() < 0.05 then delete from public.ai_results where created_at < now() - interval '2 days'; end if;
end $$;

create or replace function public.ai_result_get(p_user uuid, p_key text) returns jsonb
language sql stable security definer set search_path = public as $$
  select result from public.ai_results
  where user_id = p_user and idempotency_key = left(p_key, 200) and created_at > now() - interval '2 days'
$$;

-- Everything here that moves an allowance or reads a saved result is for the server only.
revoke execute on function public.consume_allowance_once(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.refund_allowance(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.refund_fair_use(uuid, text) from public, anon, authenticated;
revoke execute on function public.ai_result_put(uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.ai_result_get(uuid, text) from public, anon, authenticated;
grant execute on function public.consume_allowance_once(uuid, text, text), public.refund_allowance(uuid, text, text),
  public.refund_fair_use(uuid, text), public.ai_result_put(uuid, text, jsonb), public.ai_result_get(uuid, text) to service_role;
