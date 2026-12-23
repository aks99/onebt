-- Phase 2B member writing surfaces.
create table public.story_bank (id uuid primary key default gen_random_uuid(), talk_id uuid not null references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, prompt_key text not null default 'custom', raw_notes text not null default '', title text not null default '', moment text not null default '', turning_point text not null default '', takeaway text not null default '', placement text not null default 'middle' check (placement in ('hook','middle','close','backup')), created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index story_bank_talk_created_idx on public.story_bank(talk_id, created_at desc);
create table public.title_workshops (talk_id uuid primary key references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, candidates jsonb not null default '[]', winner_title text not null default '', winner_catchphrase text not null default '', updated_at timestamptz not null default now());
create table public.interview_preps (id uuid primary key default gen_random_uuid(), talk_id uuid not null references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, application_id uuid references public.applications(id) on delete set null, question text not null, answer text not null default '', feedback jsonb not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.organizer_research (id uuid primary key default gen_random_uuid(), talk_id uuid not null references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, event_id uuid references public.events(id) on delete set null, application_id uuid references public.applications(id) on delete set null, event_name text not null default '', theme text not null default '', organizer_names text not null default '', past_talks_notes text not null default '', audience_profile text not null default '', angle_fit text not null default '', source_url text not null default '', created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table public.speaker_one_sheets (talk_id uuid primary key references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, content jsonb not null default '{}', updated_at timestamptz not null default now());
create table public.stage_ladder_plans (talk_id uuid primary key references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, steps jsonb not null default '[]', updated_at timestamptz not null default now());
create table public.celebration_dismissals (user_id uuid not null references auth.users(id) on delete cascade, talk_id uuid not null references public.talks(id) on delete cascade, milestone_key text not null check (milestone_key in ('idea_locked','first_application','script_locked','talk_published')), dismissed_at timestamptz not null default now(), primary key(user_id,talk_id,milestone_key));

do $$ declare t text; begin
 foreach t in array array['story_bank','title_workshops','interview_preps','organizer_research','speaker_one_sheets','stage_ladder_plans','celebration_dismissals'] loop
  execute format('alter table public.%I enable row level security',t); execute format('alter table public.%I force row level security',t);
  execute format('create policy %I on public.%I for select to authenticated using (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) or public.is_admin())',t||'_owner_select',t);
  execute format('create policy %I on public.%I for insert to authenticated with check (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()))',t||'_owner_insert',t);
  execute format('create policy %I on public.%I for update to authenticated using (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) or public.is_admin()) with check ((user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())',t||'_owner_update',t);
  execute format('create policy %I on public.%I for delete to authenticated using (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) or public.is_admin())',t||'_owner_delete',t);
  execute format('create trigger %I before insert or update on public.%I for each row execute function public.enforce_row_size()',t||'_row_size',t);
  if t in ('story_bank','title_workshops','interview_preps','organizer_research','speaker_one_sheets','stage_ladder_plans') then execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()',t||'_touch',t); end if;
 end loop;
end $$;
-- Optional application references are checked in the same owner policies as talk ownership.
drop policy interview_preps_owner_insert on public.interview_preps;
drop policy interview_preps_owner_update on public.interview_preps;
create policy interview_preps_owner_insert on public.interview_preps for insert to authenticated with check (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid())));
create policy interview_preps_owner_update on public.interview_preps for update to authenticated using (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) or public.is_admin()) with check ((user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid()))) or public.is_admin());
drop policy organizer_research_owner_insert on public.organizer_research;
drop policy organizer_research_owner_update on public.organizer_research;
create policy organizer_research_owner_insert on public.organizer_research for insert to authenticated with check (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid())));
create policy organizer_research_owner_update on public.organizer_research for update to authenticated using (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) or public.is_admin()) with check ((user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()) and (application_id is null or exists(select 1 from public.applications a where a.id=application_id and a.user_id=auth.uid()))) or public.is_admin());
create or replace function public.enforce_phase2b_row_limit() returns trigger language plpgsql security definer set search_path=public as $$ declare n integer; lim integer; begin
 lim:=case tg_table_name when 'story_bank' then 100 when 'interview_preps' then 150 when 'organizer_research' then 200 else null end;
 if lim is null then return new; end if; execute format('select count(*) from public.%I where user_id=$1',tg_table_name) into n using new.user_id;
 if n>=lim then raise exception 'ROW_LIMIT_REACHED' using errcode='check_violation'; end if; return new; end $$;
create trigger story_bank_limit before insert on public.story_bank for each row execute function public.enforce_phase2b_row_limit();
create trigger interview_preps_limit before insert on public.interview_preps for each row execute function public.enforce_phase2b_row_limit();
create trigger organizer_research_limit before insert on public.organizer_research for each row execute function public.enforce_phase2b_row_limit();
create or replace function public.admin_reports_v2() returns jsonb language plpgsql security definer set search_path=public as $$ begin
 if not public.is_admin() then raise exception 'FORBIDDEN'; end if;
 return jsonb_build_object(
 'funnel',jsonb_build_object('total_members',(select count(*) from public.profiles),'onboarded_talks',(select count(*) from public.talks),'ideas_locked',(select count(distinct user_id) from public.ideas where status='locked'),'applied_members',(select count(distinct user_id) from public.applications where applied_at is not null),'scripts_locked',(select count(distinct user_id) from public.scripts where locked_at is not null),'published_talks',(select count(*) from public.talks where published_at is not null)),
 'ai_usage',(select jsonb_build_object('calls_30d',(select count(*) from public.llm_calls where created_at>=now()-interval '30 days'),'total_tokens_30d',(select coalesce(sum(input_tokens+output_tokens+cache_read_tokens),0) from public.llm_calls where created_at>=now()-interval '30 days'),'estimated_cost_usd_30d',(select coalesce(round(sum(cost_usd),4),0) from public.llm_calls where created_at>=now()-interval '30 days'),'by_action',(select coalesce(jsonb_agg(jsonb_build_object('action',action_key,'calls',calls,'cost_usd',cost_usd)),'[]'::jsonb) from (select action_key,count(*) calls,round(sum(cost_usd),4) cost_usd from public.llm_calls where created_at>=now()-interval '30 days' group by action_key) q))),
 'cohorts',coalesce((select jsonb_agg(to_jsonb(c)) from public.cohort_stats_summary() c),'[]'::jsonb),'generated_at',now()); end $$;
revoke all on function public.admin_reports_v2() from public, anon; grant execute on function public.admin_reports_v2() to authenticated;

-- Seed and enable Phase 2B AI action kill-switch flags
insert into public.feature_flags (key, enabled, note) values
  ('story_extract', true, 'F2.6 Story Extraction AI action'),
  ('title_workshop', true, 'F2.14 Catchphrase & Title Workshop AI action'),
  ('interview_feedback', true, 'F1.3.8 Interview & Audition Prep AI action'),
  ('stage_ladder', true, 'F1.5.4 Stage Ladder Suggestions AI action')
on conflict (key) do update set enabled = excluded.enabled, note = excluded.note, updated_at = now();

-- Table-level grants for authenticated role (RLS policies enforce row-level ownership)
grant select, insert, update, delete on
  public.story_bank,
  public.title_workshops,
  public.interview_preps,
  public.organizer_research,
  public.speaker_one_sheets,
  public.stage_ladder_plans,
  public.celebration_dismissals
to authenticated;
