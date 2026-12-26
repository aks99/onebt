-- Two faults from 0020 that stopped members saving Phase 2 Amplify and Write data.

-- 1. enforce_phase2_row_limit() read new.on_date in the same expression as the table-name test.
--    PL/pgSQL resolves every field in an expression before evaluating it, so on clip_plans and
--    outcomes (which have no on_date column) every insert failed with
--    'record "new" has no field "on_date"'. No outcome or clip plan could ever be saved.
--    The talk_stats branch is now nested, so the field is only read for talk_stats rows.
create or replace function public.enforce_phase2_row_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n integer; lim integer;
begin
  lim := case tg_table_name when 'clip_plans' then 50 when 'outcomes' then 500 when 'talk_stats' then 1000 else null end;
  if lim is null then return new; end if;
  if tg_table_name = 'talk_stats' then
    -- a second reading for the same day replaces the first, so it never counts against the limit
    if exists (select 1 from public.talk_stats where talk_id = new.talk_id and on_date = new.on_date) then return new; end if;
    select count(*) into n from public.talk_stats where talk_id = new.talk_id;
  elsif tg_table_name = 'clip_plans' then
    select count(*) into n from public.clip_plans where user_id = new.user_id;
  else
    select count(*) into n from public.outcomes where user_id = new.user_id;
  end if;
  if n >= lim then raise exception 'MEMBER_ROW_LIMIT:%', lim using errcode = 'check_violation'; end if;
  return new;
end $$;

-- 2. 0020 created quote_kits, pitch_articles and slides_checklists with row-level security policies
--    but without the explicit table grants every other member table has (0007, 0009, 0010, 0021).
--    Where default privileges do not add them, signed-in members could not save Pitches, quote cards
--    or the slides checklist: every save failed with "permission denied" before RLS was consulted.
--    Row-level security stays forced on all three, so members still reach only their own rows.
grant select, insert, update, delete on
  public.quote_kits,
  public.pitch_articles,
  public.slides_checklists
to authenticated;
grant all on
  public.quote_kits,
  public.pitch_articles,
  public.slides_checklists
to service_role;
revoke all on
  public.quote_kits,
  public.pitch_articles,
  public.slides_checklists
from anon;
