-- Generic permission checks. Run on a database with every migration applied (after rls_and_gates.sql, or alone).
-- The rules look at the catalog, so a function or table added later is judged without anyone touching this file:
--   R1  every SECURITY DEFINER function in schema public has a pinned search_path
--   R2  every table in schema public has row level security enabled
--   R3  anon can execute only the allowlist below
--   R4  a SECURITY DEFINER function is executable by PUBLIC only if it is on the allowlist below
--   R5  a server-only function (one that checks caller_is_server and nothing a member or curator can pass) is not
--       executable by authenticated or anon. The thin wrappers that only call such a function are held to the same rule
--   R6  a SECURITY DEFINER function that a member or visitor can execute has a guard in its body (auth.uid(), is_admin,
--       is_curator, caller_may_act_for and the like), unless it is on the short list of reviewed exceptions
--   R7  anon holds no table privilege except select on public_counts
-- Trigger functions cannot be called directly (Postgres refuses), so R3 to R6 skip them; R1 does not.
-- A violation is reported with the function or table name. Everything here is rolled back or only reads.
\set ON_ERROR_STOP on
create schema if not exists tests;
create table if not exists tests.results (name text primary key, passed boolean, detail text);
create or replace function tests.check(p_name text, p_ok boolean, p_detail text default null) returns void
language plpgsql as $$
begin
  insert into tests.results values (p_name, coalesce(p_ok, false), p_detail)
  on conflict (name) do update set passed = excluded.passed, detail = excluded.detail;
end $$;

create or replace function tests.permission_violations() returns table (rule text, object text)
language sql stable as $$
  with
  -- Allowlists, by function name (every overload of a name shares its fate).
  -- Meant for visitors: the pricing page and the open calls preview.
  deliberate as (select unnest(array['founding_seats_remaining', 'public_open_calls_preview']) as name),
  -- Plain helpers with no table access of their own. They run as the caller and anon may use them in policies and checks.
  helpers as (select unnest(array['allowance_defaults', 'business_days_from', 'content_words', 'distance_km', 'first_words',
    'idea_lock_check', 'is_official_talk_url', 'monthly_value_cents', 'normalize_ws', 'research_complete', 'script_lock_check',
    'topic_overlap', 'week_start_of']) as name),
  -- Reviewed: SECURITY DEFINER, executable by members, no guard in the body. The next_* readers return a version number for an
  -- id the caller must already know; ready_applications_detail passes through ready_applications_sent, which is guarded.
  reviewed as (select unnest(array['founding_seats_remaining', 'public_open_calls_preview', 'next_outline_version',
    'next_pitch_pack_version', 'next_script_version', 'ready_applications_detail']) as name),
  fn as (
    select p.oid, p.proname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as sig, p.prosecdef,
      p.prorettype = 'trigger'::regtype as is_trigger, p.prosrc,
      p.prosrc ~* 'is_curator|is_admin|assert_admin|auth\.uid\(\)|caller_may_act_for|account_is_active|is_active_member|caller_is_server|auth\.role|auth\.jwt|has_full_catalogue_access' as guarded,
      exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as by_public,
      has_function_privilege('anon', p.oid, 'execute') as by_anon,
      has_function_privilege('authenticated', p.oid, 'execute') as by_auth, p.proconfig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind in ('f', 'p')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')   -- pgcrypto, citext, vector, pg_trgm
  ),
  server_only as (
    select * from fn where not is_trigger and proname <> 'caller_is_server' and prosrc ~* 'caller_is_server'
      and prosrc !~* 'is_curator|is_admin|assert_admin|auth\.uid\(\)|caller_may_act_for|account_is_active|is_active_member'
  ),
  wrappers as (
    select f.* from fn f where not f.is_trigger and f.oid not in (select oid from server_only) and not f.guarded
      and exists (select 1 from server_only s where f.prosrc ~* ('\m' || s.proname || '\M'))
  )
  select 'R1 SECURITY DEFINER without a pinned search_path', sig from fn
    where prosecdef and not exists (select 1 from unnest(coalesce(proconfig, '{}'::text[])) c where c like 'search_path=%')
  union all
  select 'R2 table without row level security', c.relname::text from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity
  union all
  select 'R3 anon can execute a function that is not on the allowlist', sig from fn
    where not is_trigger and by_anon and proname not in (select name from deliberate union select name from helpers)
  union all
  select 'R4 SECURITY DEFINER function executable by PUBLIC and not on the allowlist', sig from fn
    where prosecdef and not is_trigger and by_public and proname not in (select name from deliberate)
  union all
  select 'R5 server-only function executable by authenticated or anon', sig from (select * from server_only union all select * from wrappers) s
    where by_anon or by_auth
  union all
  select 'R6 SECURITY DEFINER function a member or visitor can run has no guard in its body', sig from fn
    where prosecdef and not is_trigger and (by_anon or by_auth) and not guarded and proname not in (select name from reviewed)
  union all
  select 'R7 anon holds a table privilege', table_name::text || ' (' || privilege_type || ')' from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'anon' and not (table_name = 'public_counts' and privilege_type = 'SELECT')
$$;

-- The rules must catch what they are for. Each offender is created inside a block that is then rolled back, and its name
-- must come back with the right rule.
do $$
declare found_rules text; msg text;
begin
  begin
    create table public.zz_perm_no_rls (id int);
    create function public.zz_perm_no_path() returns int language sql security definer as $f$ select 1 $f$;
    create function public.zz_perm_anon() returns int language sql security invoker as $f$ select 1 $f$;
    revoke all on function public.zz_perm_anon() from public; grant execute on function public.zz_perm_anon() to anon;
    create function public.zz_perm_public_secdef() returns int language sql security definer set search_path = public as $f$ select (auth.uid() is null)::int $f$;
    create function public.zz_perm_server_only() returns int language plpgsql security definer set search_path = public as $f$
      begin if not public.caller_is_server() then raise exception 'no'; end if; return 1; end $f$;
    revoke all on function public.zz_perm_server_only() from public; grant execute on function public.zz_perm_server_only() to authenticated;
    create function public.zz_perm_server_wrapper() returns int language sql security definer set search_path = public as $f$ select public.zz_perm_server_only() $f$;
    revoke all on function public.zz_perm_server_wrapper() from public; grant execute on function public.zz_perm_server_wrapper() to authenticated;
    create function public.zz_perm_unguarded() returns int language sql security definer set search_path = public as $f$ select count(*)::int from public.profiles $f$;
    revoke all on function public.zz_perm_unguarded() from public; grant execute on function public.zz_perm_unguarded() to authenticated;
    grant select on public.zz_perm_no_rls to anon;
    select string_agg(rule || ' <- ' || object, E'\n' order by rule, object) into found_rules from tests.permission_violations();
    raise exception 'SELFTEST%', E'\n' || coalesce(found_rules, '');
  exception when others then
    if sqlerrm not like 'SELFTEST%' then raise; end if;
    msg := sqlerrm;
  end;
  perform tests.check('PERM self-test R1 finds a SECURITY DEFINER function without search_path', msg like '%R1 %<- zz_perm_no_path()%');
  perform tests.check('PERM self-test R2 finds a table without RLS', msg ~ 'R2 [^\n]*<- zz_perm_no_rls(\n|$)');
  perform tests.check('PERM self-test R3 finds an anon grant', msg like '%R3 %<- zz_perm_anon()%');
  perform tests.check('PERM self-test R4 finds a PUBLIC SECURITY DEFINER function', msg like '%R4 %<- zz_perm_public_secdef()%' and msg like '%R4 %<- zz_perm_no_path()%');
  perform tests.check('PERM self-test R5 finds a server-only function and its wrapper exposed', msg like '%R5 %<- zz_perm_server_only()%' and msg like '%R5 %<- zz_perm_server_wrapper()%');
  perform tests.check('PERM self-test R6 finds an unguarded function', msg like '%R6 %<- zz_perm_unguarded()%');
  perform tests.check('PERM self-test R7 finds an anon table grant', msg like '%R7 %<- zz_perm_no_rls (SELECT)%');
  perform tests.check('PERM self-test: the offenders are gone again', not exists (select 1 from pg_proc where proname like 'zz\_perm\_%') and to_regclass('public.zz_perm_no_rls') is null);
end $$;

-- The database as it is.
do $$
declare r record;
begin
  for r in select k.rule, array_agg(v.object order by v.object) as objs
    from (values ('R1 SECURITY DEFINER without a pinned search_path'), ('R2 table without row level security'),
      ('R3 anon can execute a function that is not on the allowlist'), ('R4 SECURITY DEFINER function executable by PUBLIC and not on the allowlist'),
      ('R5 server-only function executable by authenticated or anon'), ('R6 SECURITY DEFINER function a member or visitor can run has no guard in its body'),
      ('R7 anon holds a table privilege')) k(rule)
    left join tests.permission_violations() v on v.rule = k.rule group by k.rule
  loop
    perform tests.check('PERM ' || r.rule, r.objs = array[null]::text[], array_to_string(r.objs, ', '));
  end loop;
end $$;
-- Sanity: the rules actually look at something.
select tests.check('PERM the catalog has functions and tables to judge', (select count(*) > 100 from pg_proc where pronamespace = 'public'::regnamespace) and (select count(*) > 40 from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'));

select name, detail from tests.results where name like 'PERM%' and not passed order by name;
select count(*) filter (where passed) as perm_passed, count(*) filter (where not passed) as perm_failed from tests.results where name like 'PERM%';
do $$ begin
  if exists (select 1 from tests.results where name like 'PERM%' and not passed) then
    raise exception E'Permission checks failed:\n%', (select string_agg(name || ': ' || coalesce(detail, ''), E'\n' order by name) from tests.results where name like 'PERM%' and not passed);
  end if;
end $$;
