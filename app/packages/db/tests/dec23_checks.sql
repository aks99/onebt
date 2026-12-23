-- Run after migrations 0001-0022 in local Supabase/Postgres.
\set ON_ERROR_STOP on
begin;
insert into auth.users(id,email) values
 ('d2300000-0000-0000-0000-000000000001','dec23-owner@test.local'),
 ('d2300000-0000-0000-0000-000000000002','dec23-other@test.local'),
 ('d2300000-0000-0000-0000-000000000003','dec23-curator@test.local'),
 ('d2300000-0000-0000-0000-000000000004','dec23-admin@test.local') on conflict(id) do nothing;
update public.user_roles set role='curator' where user_id='d2300000-0000-0000-0000-000000000003';
update public.user_roles set role='admin' where user_id='d2300000-0000-0000-0000-000000000004';
insert into public.events(id,name,country_code,city,event_date,curator_verified,expired)
 values('d2300000-0000-0000-0000-000000000010','Dec23 check','US','Test',current_date+30,true,false);
insert into public.talks(id,user_id,title) values
 ('d2300000-0000-0000-0000-000000000040','d2300000-0000-0000-0000-000000000001','Owner talk'),
 ('d2300000-0000-0000-0000-000000000041','d2300000-0000-0000-0000-000000000002','Other talk');
insert into public.applications(id,user_id,talk_id,event_id,status) values
 ('d2300000-0000-0000-0000-000000000042','d2300000-0000-0000-0000-000000000002','d2300000-0000-0000-0000-000000000041','d2300000-0000-0000-0000-000000000010','planned');
insert into public.organizer_claims(id,event_id,claimant_email,claimant_name,claimant_role,official_domain,proposed_updates)
 values('d2300000-0000-0000-0000-000000000011','d2300000-0000-0000-0000-000000000010','owner@tedx.example','Owner','Host','tedx.example','{}');
insert into public.addon_purchases(id,user_id,kind) values('d2300000-0000-0000-0000-000000000020','d2300000-0000-0000-0000-000000000001','application_review');
insert into public.reviews(id,user_id,purchase_id,kind,status,due_at,notes)
 values('d2300000-0000-0000-0000-000000000021','d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000020','application_review','purchased',current_date+5,'{}');

-- Claim approval applies submitted form keys atomically to the event.
insert into public.organizer_claims(id,event_id,claimant_email,claimant_name,claimant_role,official_domain,proposed_updates)
 values('d2300000-0000-0000-0000-000000000012','d2300000-0000-0000-0000-000000000010','another@tedx.example','Owner','Host','tedx.example','{"call_status":"open","application_url":"https://tedx.example/apply"}');
select public.decide_organizer_claim('d2300000-0000-0000-0000-000000000012','d2300000-0000-0000-0000-000000000004','approved','checked');
do $$ begin
 if (select application_status from public.events where id='d2300000-0000-0000-0000-000000000010') <> 'open' then raise exception 'claim call_status was not applied'; end if;
 if (select form_url from public.events where id='d2300000-0000-0000-0000-000000000010') <> 'https://tedx.example/apply' then raise exception 'claim application_url was not applied'; end if;
end $$;

-- Cohort privacy behavior: isolate the role count, then exercise both sides of 100 and 20.
update public.user_roles set access='invited';
update public.user_roles set access='active' where user_id in ('d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000002','d2300000-0000-0000-0000-000000000003','d2300000-0000-0000-0000-000000000004');
set role authenticated;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000001","role":"authenticated"}',true);
update public.profiles set ui_mode='expert', expertise_line='profile policy test' where user_id='d2300000-0000-0000-0000-000000000001';
do $$ begin if not exists(select 1 from public.profiles where user_id='d2300000-0000-0000-0000-000000000001' and ui_mode='expert' and expertise_line='profile policy test') then raise exception 'active member profile update was not saved'; end if; end $$;
reset role;
select set_config('request.jwt.claims','{}',true);
insert into public.events(id,name,country_code,city,event_date,curator_verified,expired)
 values('d2300000-0000-0000-0000-000000000030','Cohort check','US','Test',current_date+30,true,false);
do $$ declare i int; uid uuid; talk_id uuid; begin
 for i in 1..39 loop
  uid:=('d2310000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid;
  insert into auth.users(id,email) values(uid,'dec23-cohort-'||i||'@test.local');
  update public.profiles set country_code=case when i<=20 then 'US' else 'GB' end where user_id=uid;
  insert into public.talks(user_id,title) values(uid,'Cohort talk') returning id into talk_id;
  insert into public.applications(user_id,talk_id,event_id,status) values(uid,talk_id,'d2300000-0000-0000-0000-000000000030','planned');
 end loop;
end $$;
set role authenticated;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ begin if exists(select 1 from public.cohort_stats_summary()) then raise exception 'non-admin under 100 received cohorts'; end if; end $$;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000004","role":"authenticated"}',true);
do $$ begin if not exists(select 1 from public.cohort_stats_summary() where cohort_key='US' and member_count>=20) then raise exception 'admin under 100 missed eligible cohort'; end if; end $$;
reset role;
do $$ declare i int; uid uuid; begin
 for i in 40..100 loop uid:=('d2310000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid; insert into auth.users(id,email) values(uid,'dec23-cohort-'||i||'@test.local'); end loop;
end $$;
set role authenticated;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ begin
 if not exists(select 1 from public.cohort_stats_summary() where cohort_key='US' and member_count=20) then raise exception 'non-admin at 100 missed eligible cohort'; end if;
 if exists(select 1 from public.cohort_stats_summary() where cohort_key='GB') then raise exception 'non-admin at 100 saw cohort under 20'; end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000001","role":"authenticated"}',true);
do $$ begin
 begin insert into public.interview_preps(user_id,talk_id,application_id,question) values('d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000040','d2300000-0000-0000-0000-000000000042','Question'); raise exception 'interview prep accepted another member application'; exception when insufficient_privilege then null; end;
 begin insert into public.organizer_research(user_id,talk_id,application_id) values('d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000040','d2300000-0000-0000-0000-000000000042'); raise exception 'organizer research accepted another member application'; exception when insufficient_privilege then null; end;
 insert into public.interview_preps(id,user_id,talk_id,question) values('d2300000-0000-0000-0000-000000000043','d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000040','Question');
 insert into public.organizer_research(id,user_id,talk_id) values('d2300000-0000-0000-0000-000000000044','d2300000-0000-0000-0000-000000000001','d2300000-0000-0000-0000-000000000040');
 begin update public.interview_preps set application_id='d2300000-0000-0000-0000-000000000042' where id='d2300000-0000-0000-0000-000000000043'; raise exception 'interview prep update accepted another member application'; exception when insufficient_privilege then null; end;
 begin update public.organizer_research set application_id='d2300000-0000-0000-0000-000000000042' where id='d2300000-0000-0000-0000-000000000044'; raise exception 'organizer research update accepted another member application'; exception when insufficient_privilege then null; end;
 if (select count(*) from public.organizer_claims)<>0 then raise exception 'member read organizer_claims'; end if;
 if (select count(*) from public.reviews where id='d2300000-0000-0000-0000-000000000021')<>1 then raise exception 'owner cannot read review'; end if;
 if (select count(*) from public.reviews where user_id='d2300000-0000-0000-0000-000000000002')<>0 then raise exception 'member read another review'; end if;
 begin update public.reviews set status='returned' where id='d2300000-0000-0000-0000-000000000021'; raise exception 'member changed review status'; exception when insufficient_privilege then null; end;
 begin update public.reviews set due_at=current_date where id='d2300000-0000-0000-0000-000000000021'; raise exception 'member changed review due_at'; exception when insufficient_privilege then null; end;
 begin update public.reviews set notes='{}' where id='d2300000-0000-0000-0000-000000000021'; raise exception 'member changed review notes'; exception when insufficient_privilege then null; end;
 declare n int; begin update public.organizer_claims set status='approved' where id='d2300000-0000-0000-0000-000000000011'; get diagnostics n = row_count; if n <> 0 then raise exception 'member updated organizer claim'; end if; end;
end $$;
reset role;
set role anon;
do $$ begin begin if (select count(*) from public.organizer_claims)<>0 then raise exception 'anon read organizer_claims'; end if; exception when insufficient_privilege then null; end; end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claims','{"sub":"d2300000-0000-0000-0000-000000000003","role":"authenticated"}',true);
do $$ begin
 if (select count(*) from public.organizer_claims where id='d2300000-0000-0000-0000-000000000011')<>1 then raise exception 'curator cannot read claim'; end if;
 update public.organizer_claims set status='approved',review_note='ok' where id='d2300000-0000-0000-0000-000000000011';
 begin update public.organizer_claims set claimant_email='tampered@x.test' where id='d2300000-0000-0000-0000-000000000011'; raise exception 'curator changed claimant_email'; exception when insufficient_privilege then null; end;
 begin update public.organizer_claims set proposed_updates='{"x":true}' where id='d2300000-0000-0000-0000-000000000011'; raise exception 'curator changed proposed_updates'; exception when insufficient_privilege then null; end;
 begin update public.organizer_claims set event_id='d2300000-0000-0000-0000-000000000010' where id='d2300000-0000-0000-0000-000000000011'; raise exception 'curator changed event_id'; exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ declare def text; begin
 select pg_get_functiondef('public.cohort_stats_summary()'::regprocedure) into def;
 if position('from public.user_roles where access' in def)=0 or position('>=100' in replace(def,' ',''))=0 then raise exception 'active user role privacy gate missing'; end if;
 if position('>=20' in replace(def,' ',''))=0 then raise exception '20 member floor missing'; end if;
end $$;
rollback;
