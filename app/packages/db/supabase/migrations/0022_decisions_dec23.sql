-- December decisions: privacy gate, paid human reviews, organizer claims.
create or replace function public.cohort_stats_summary() returns table(cohort_key text,member_count bigint,total_applications bigint,accepted_count bigint,acceptance_rate numeric) language sql security definer set search_path=public as $$
 select coalesce(p.country_code::text,'unknown'),count(distinct a.user_id),count(*),count(*) filter(where a.status='accepted'),round(count(*) filter(where a.status='accepted')::numeric/nullif(count(*),0),4)
 from public.applications a join public.profiles p on p.user_id=a.user_id
 where public.is_admin() or (select count(*) from public.user_roles where access='active')>=100
 group by coalesce(p.country_code::text,'unknown') having count(distinct a.user_id)>=20
$$;
revoke all on function public.cohort_stats_summary() from public, anon; grant execute on function public.cohort_stats_summary() to authenticated;

alter table public.reviews add column if not exists submission_notes text not null default '', add column if not exists submission_text text not null default '', add column if not exists submitted_at timestamptz;
drop trigger if exists reviews_row_size on public.reviews;
create trigger reviews_row_size before insert or update on public.reviews for each row execute function public.enforce_row_size();
alter table public.reviews enable row level security; alter table public.reviews force row level security;
drop policy if exists reviews_owner_select on public.reviews; drop policy if exists reviews_own_select on public.reviews; drop policy if exists reviews_owner_update on public.reviews; drop policy if exists reviews_admin_select on public.reviews; drop policy if exists reviews_admin_update on public.reviews;
create policy reviews_owner_select on public.reviews for select to authenticated using(user_id=auth.uid() or public.is_admin());
revoke insert,update on public.reviews from authenticated;
grant select on public.reviews to authenticated;

alter table public.organizer_claims add column if not exists claimant_name text, add column if not exists claimant_email citext, add column if not exists claimant_role text not null default '', add column if not exists official_domain text, add column if not exists domain_matches_event boolean not null default false, add column if not exists proposed_updates jsonb not null default '{}', add column if not exists reviewed_by uuid references auth.users(id), add column if not exists reviewed_at timestamptz, add column if not exists review_note text;
alter table public.organizer_claims alter column event_id drop not null, alter column claimant_email drop not null, alter column claimant_email set default '';
alter table public.organizer_claims drop constraint if exists organizer_claims_status_check;
alter table public.organizer_claims add constraint organizer_claims_status_check check(status in('pending','approved','verified','rejected'));
create index if not exists organizer_claims_status_created_idx on public.organizer_claims(status,created_at desc); create index if not exists organizer_claims_event_idx on public.organizer_claims(event_id);
drop trigger if exists organizer_claims_row_size on public.organizer_claims;
create trigger organizer_claims_row_size before insert or update on public.organizer_claims for each row execute function public.enforce_row_size();
alter table public.organizer_claims enable row level security; alter table public.organizer_claims force row level security;
drop policy if exists organizer_claims_curator_only on public.organizer_claims;
drop policy if exists organizer_claims_curator_select on public.organizer_claims;
drop policy if exists organizer_claims_curator_update on public.organizer_claims;
create policy organizer_claims_curator_select on public.organizer_claims for select to authenticated using(public.is_curator() or public.is_admin());
create policy organizer_claims_curator_update on public.organizer_claims for update to authenticated using(public.is_curator() or public.is_admin()) with check(public.is_curator() or public.is_admin());
revoke all on public.organizer_claims from anon,authenticated;
grant select on public.organizer_claims to authenticated;
grant update(status,reviewed_by,reviewed_at,review_note) on public.organizer_claims to authenticated;
create unique index if not exists organizer_claims_one_pending_email_idx on public.organizer_claims(event_id,claimant_email) where status='pending';
-- Publicly displayed claim targets.
alter table public.events add column if not exists public_contact_email text, add column if not exists speaker_link_on_ted_page boolean not null default false;
alter table public.events add column if not exists ted_event_url text;
update public.events set ted_event_url=event_url where ted_event_url is null and event_url is not null;
