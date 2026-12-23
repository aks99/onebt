-- Phase 2A write surfaces and privacy-safe cohort aggregates.
create policy talk_stats_owner_insert on public.talk_stats for insert to authenticated with check (exists (select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));
create policy talk_stats_owner_update on public.talk_stats for update to authenticated using (exists (select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid())) with check (exists (select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));
create policy talk_stats_owner_delete on public.talk_stats for delete to authenticated using (exists (select 1 from public.talks t where t.id=talk_stats.talk_id and t.user_id=auth.uid()));

do $$ declare t text; begin
 foreach t in array array['quote_kits','pitch_articles','slides_checklists'] loop
 execute format('create table public.%I (talk_id uuid primary key references public.talks(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, updated_at timestamptz not null default now())',t);
 execute format('alter table public.%I enable row level security',t); execute format('alter table public.%I force row level security',t);
 execute format('create policy %I on public.%I for select to authenticated using (user_id=auth.uid() or public.is_admin())',t||'_owner_select',t);
 execute format('create policy %I on public.%I for insert to authenticated with check (user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid()))',t||'_owner_insert',t);
 execute format('create policy %I on public.%I for update to authenticated using (user_id=auth.uid() or public.is_admin()) with check ((user_id=auth.uid() and exists(select 1 from public.talks x where x.id=talk_id and x.user_id=auth.uid())) or public.is_admin())',t||'_owner_update',t);
 execute format('create policy %I on public.%I for delete to authenticated using (user_id=auth.uid() or public.is_admin())',t||'_owner_delete',t);
 execute format('create trigger touch_updated_at before update on public.%I for each row execute function public.touch_updated_at()',t);
 execute format('create trigger %I before insert or update on public.%I for each row execute function public.enforce_row_size()',t||'_row_size',t);
 end loop; end $$;
alter table public.quote_kits add column quotes jsonb not null default '[]', add column carousel jsonb not null default '[]';
alter table public.pitch_articles add column article_title text not null default '', add column article_body text not null default '', add column podcast_pitches jsonb not null default '[]';
alter table public.slides_checklists add column items jsonb not null default '[]', add column notes text not null default '';
alter table public.profiles add column if not exists ui_mode text not null default 'guided' check (ui_mode in ('guided','expert'));
create or replace function public.enforce_phase2_row_limit() returns trigger language plpgsql security definer set search_path=public as $$ declare n integer; lim integer; begin
 lim:=case tg_table_name when 'clip_plans' then 50 when 'outcomes' then 500 when 'talk_stats' then 1000 else null end;
 if lim is null then return new; end if;
 if tg_table_name='talk_stats' and exists(select 1 from public.talk_stats where talk_id=new.talk_id and on_date=new.on_date) then return new; end if;
 if tg_table_name='talk_stats' then select count(*) into n from public.talk_stats where talk_id=new.talk_id; elsif tg_table_name='clip_plans' then select count(*) into n from public.clip_plans where user_id=new.user_id; else select count(*) into n from public.outcomes where user_id=new.user_id; end if;
 if n>=lim then raise exception 'MEMBER_ROW_LIMIT:%',lim using errcode='check_violation'; end if; return new; end $$;
create trigger clip_plans_phase2_limit before insert on public.clip_plans for each row execute function public.enforce_phase2_row_limit();
create trigger outcomes_phase2_limit before insert on public.outcomes for each row execute function public.enforce_phase2_row_limit();
create trigger talk_stats_phase2_limit before insert on public.talk_stats for each row execute function public.enforce_phase2_row_limit();
create or replace function public.cohort_stats_summary() returns table(cohort_key text,member_count bigint,total_applications bigint,accepted_count bigint,acceptance_rate numeric) language sql security definer set search_path=public as $$
 select coalesce(p.country_code::text,'unknown'),count(distinct a.user_id),count(*),count(*) filter(where a.status='accepted'),round(count(*) filter(where a.status='accepted')::numeric/nullif(count(*),0),4)
 from public.applications a join public.profiles p on p.user_id=a.user_id group by coalesce(p.country_code::text,'unknown') having count(distinct a.user_id)>=20
$$;
revoke all on function public.cohort_stats_summary() from public,anon; grant execute on function public.cohort_stats_summary() to authenticated;
