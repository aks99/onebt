-- December decisions: privacy gate, paid human reviews, organizer claims.
create or replace function public.cohort_stats_summary() returns table(cohort_key text,member_count bigint,total_applications bigint,accepted_count bigint,acceptance_rate numeric) language sql security definer set search_path=public as $$
 select coalesce(p.country_code::text,'unknown'),count(distinct a.user_id),count(*),count(*) filter(where a.status='accepted'),round(count(*) filter(where a.status='accepted')::numeric/nullif(count(*),0),4)
 from public.applications a join public.profiles p on p.user_id=a.user_id
 where public.is_admin() or (select count(*) from public.profiles)>=100
 group by coalesce(p.country_code::text,'unknown') having count(distinct a.user_id)>=20
$$;
revoke all on function public.cohort_stats_summary() from public, anon; grant execute on function public.cohort_stats_summary() to authenticated;

alter table public.reviews add column if not exists submission_notes text not null default '', add column if not exists submission_text text not null default '', add column if not exists submitted_at timestamptz;
drop trigger if exists reviews_row_size on public.reviews;
create trigger reviews_row_size before insert or update on public.reviews for each row execute function public.enforce_row_size();
alter table public.reviews enable row level security; alter table public.reviews force row level security;
drop policy if exists reviews_owner_select on public.reviews; drop policy if exists reviews_owner_update on public.reviews; drop policy if exists reviews_admin_select on public.reviews; drop policy if exists reviews_admin_update on public.reviews;
create policy reviews_owner_select on public.reviews for select to authenticated using(user_id=auth.uid() or public.is_admin());
create policy reviews_owner_update on public.reviews for update to authenticated using(user_id=auth.uid() and status='purchased' or public.is_admin()) with check(user_id=auth.uid() and status in ('purchased','in_progress') or public.is_admin());
grant select,insert,update on public.reviews to authenticated;

create table public.organizer_claims(id uuid primary key default gen_random_uuid(),event_id uuid not null references public.events(id) on delete cascade,claimant_name text not null,claimant_email text not null,claimant_role text not null default '',official_domain text not null,domain_matches_event boolean not null default false,proposed_updates jsonb not null default '{}',status text not null default 'pending' check(status in('pending','approved','rejected')),reviewed_by uuid references auth.users(id),reviewed_at timestamptz,review_note text,created_at timestamptz not null default now());
create index organizer_claims_status_created_idx on public.organizer_claims(status,created_at desc); create index organizer_claims_event_idx on public.organizer_claims(event_id);
create trigger organizer_claims_row_size before insert or update on public.organizer_claims for each row execute function public.enforce_row_size();
alter table public.organizer_claims enable row level security; alter table public.organizer_claims force row level security;
create policy organizer_claims_curator_select on public.organizer_claims for select to authenticated using(public.is_curator() or public.is_admin());
create policy organizer_claims_curator_update on public.organizer_claims for update to authenticated using(public.is_curator() or public.is_admin()) with check(public.is_curator() or public.is_admin());
grant select,update on public.organizer_claims to authenticated;
-- Publicly displayed claim targets.
alter table public.events add column if not exists public_contact_email text, add column if not exists speaker_link_on_ted_page boolean not null default false;
alter table public.events add column if not exists ted_event_url text;
update public.events set ted_event_url=event_url where ted_event_url is null and event_url is not null;
