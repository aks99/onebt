-- Helpers for the upgrade checks. Loaded once, after the seed.
\set ON_ERROR_STOP on
create table if not exists upg.results (phase text not null, name text not null, passed boolean not null, detail text, primary key (phase, name));
-- The phase is set by the runner ("after 0038", "second run of 0039", ...), so one check reads the same in every phase.
create or replace function upg.check(p_name text, p_ok boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into upg.results values (coalesce(current_setting('upg.phase', true), 'unnamed'), p_name, coalesce(p_ok, false), p_detail)
  on conflict (phase, name) do update set passed = excluded.passed, detail = excluded.detail;
end $$;
-- The seeded rows that are gone, or that differ in a column nobody promised to change (see upg.expected).
create or replace function upg.drift() returns table (tbl text, key text, what text) language sql stable as $$
  select b.tbl, b.key, 'row is gone' from upg.before b where not exists (select 1 from upg.live l where l.tbl = b.tbl and l.key = b.key)
  union all
  select b.tbl, b.key, 'changed: ' || string_agg(k.key, ', ' order by k.key) from upg.before b join upg.live l on l.tbl = b.tbl and l.key = b.key
    cross join lateral jsonb_each(b.row) k
    where l.row->k.key is distinct from k.value
      and not exists (select 1 from upg.expected x where x.tbl = b.tbl and x.key in (b.key, '*') and k.key = any (x.cols))
    group by b.tbl, b.key
  union all
  select l.tbl, l.key, 'row appeared' from upg.live l where not exists (select 1 from upg.before b where b.tbl = l.tbl and b.key = l.key)
$$;
-- Who the brand tools let in (0041, 0042): gives a seeded member the membership named (a SET list) and the account state,
-- and asks as that member. Answers 'yes' or 'no' when the two functions, an insert and an update of a brand table agree,
-- and spells it out when they do not. Everything is rolled back, so the seeded rows stay as they are.
create or replace function upg.brand_tools(p_set text, p_access text default 'active', p_role text default 'member') returns text language plpgsql as $$
declare u uuid := upg.u(8); t uuid := upg.t(8); fn boolean; wr boolean; ins boolean := true; upd boolean := true;
begin
  begin
    execute format('update public.memberships set %s where user_id = %L', p_set, u);
    insert into public.audience_avatars (talk_id, user_id) values (t, u);
    execute format('update public.user_roles set access = %L, role = %L where user_id = %L', p_access, p_role, u);
    perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
    set local role authenticated;
    fn := public.has_paid_member_access(u); wr := public.paid_member_can_write();
    begin insert into public.talk_sentences (talk_id, user_id, key) values (t, u, 'promise'); exception when insufficient_privilege then ins := false; end;
    begin update public.audience_avatars set notes = 'x' where talk_id = t; upd := found; exception when insufficient_privilege then upd := false; end;
    raise exception 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then return 'raised: ' || sqlerrm; end if;
  end;
  if fn = wr and fn = ins and fn = upd then return case when fn then 'yes' else 'no' end; end if;
  return format('functions %s and %s, insert %s, update %s', fn, wr, ins, upd);
end $$;
