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
