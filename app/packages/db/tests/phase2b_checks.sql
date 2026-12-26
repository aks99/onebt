\set ON_ERROR_STOP on
-- Phase 2B RLS behavior. Run after migrations in a disposable test database.
begin;
do $$ declare t text; begin foreach t in array array['story_bank','title_workshops','interview_preps','organizer_research','speaker_one_sheets','stage_ladder_plans','celebration_dismissals'] loop if to_regclass('public.'||t) is null then raise exception 'missing table %',t; end if; if not (select relrowsecurity and relforcerowsecurity from pg_class where oid=('public.'||t)::regclass) then raise exception 'RLS not forced on %',t; end if; end loop; end $$;

-- Stable fixtures are rolled back with the checks.
insert into auth.users(id,email) values
 ('e2b00000-0000-0000-0000-000000000001','phase2b-owner@test.local'),
 ('e2b00000-0000-0000-0000-000000000002','phase2b-other@test.local'),
 ('e2b00000-0000-0000-0000-000000000003','phase2b-admin@test.local');
update public.user_roles set role='admin' where user_id='e2b00000-0000-0000-0000-000000000003';
insert into public.talks(id,user_id,title) values
 ('e2b10000-0000-0000-0000-000000000001','e2b00000-0000-0000-0000-000000000001','Phase2B owner talk'),
 ('e2b10000-0000-0000-0000-000000000002','e2b00000-0000-0000-0000-000000000002','Phase2B other talk');

set role authenticated;
select set_config('request.jwt.claims','{"sub":"e2b00000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ declare n int; t text; begin
 insert into public.story_bank(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 insert into public.title_workshops(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 insert into public.interview_preps(user_id,talk_id,question) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001','Q?');
 insert into public.organizer_research(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 insert into public.speaker_one_sheets(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 insert into public.stage_ladder_plans(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 insert into public.celebration_dismissals(user_id,talk_id,milestone_key) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001','idea_locked');
 foreach t in array array['story_bank','title_workshops','interview_preps','organizer_research','speaker_one_sheets','stage_ladder_plans','celebration_dismissals'] loop
  execute format('select count(*) from public.%I where user_id=auth.uid()',t) into n; if n<>1 then raise exception 'owner SELECT failed on %',t; end if;
  execute format('update public.%I set user_id=user_id where user_id=auth.uid()',t);
  execute format('delete from public.%I where user_id=auth.uid()',t);
 end loop;
 insert into public.story_bank(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000001');
 begin insert into public.story_bank(user_id,talk_id) values ('e2b00000-0000-0000-0000-000000000001','e2b10000-0000-0000-0000-000000000002'); raise exception 'cross-talk INSERT unexpectedly succeeded'; exception when insufficient_privilege then if sqlerrm not like '%row-level security%' and sqlerrm not like '%talk does not belong%' then raise; end if; end;
 begin perform public.admin_reports_v2(); raise exception 'member admin_reports_v2 unexpectedly succeeded'; exception when others then if sqlerrm not like '%FORBIDDEN%' then raise; end if; end;
end $$;

select set_config('request.jwt.claims','{"sub":"e2b00000-0000-0000-0000-000000000002","role":"authenticated"}',true);
do $$ declare n int; begin select count(*) into n from public.story_bank; if n<>0 then raise exception 'cross-tenant SELECT returned % rows',n; end if; end $$;
select set_config('request.jwt.claims','{"sub":"e2b00000-0000-0000-0000-000000000003","role":"authenticated"}',true);
do $$ declare report jsonb; begin report:=public.admin_reports_v2(); if jsonb_typeof(report->'funnel')<>'object' or jsonb_typeof(report->'ai_usage')<>'object' or jsonb_typeof(report->'cohorts')<>'array' then raise exception 'admin report JSON shape invalid: %',report; end if; end $$;
reset role;
rollback;
