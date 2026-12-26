begin;

-- BUG-5: the talk title follows the locked idea.

create or replace function public.lock_idea(p_idea uuid, p_override_reason text default null) returns public.ideas
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_idea public.ideas; v_check text; v_profile jsonb; v_existing uuid;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED'; end if;
  select * into v_idea from public.ideas where id = p_idea and user_id = v_user for update;
  if v_idea.id is null then raise exception 'NOT_FOUND'; end if;
  if v_idea.status = 'locked' then return v_idea; end if;
  if v_idea.status = 'archived' then raise exception 'IDEA_ARCHIVED'; end if;
  select id into v_existing from public.ideas where talk_id = v_idea.talk_id and status = 'locked';
  if v_existing is not null then raise exception 'ANOTHER_IDEA_LOCKED'; end if;
  if not public.trial_limit_check(v_user, 'lock_idea') then raise exception 'TRIAL_LIMIT'; end if;
  v_check := public.idea_lock_check(v_idea.score, p_override_reason);
  if v_check <> 'OK' then raise exception '%', v_check; end if;
  select to_jsonb(p) - 'headshot_path' into v_profile from public.profiles p where p.user_id = v_user;
  update public.ideas set status = 'locked', locked_at = now() where id = p_idea returning * into v_idea;
  update public.talks set idea_id = p_idea, profile_snapshot = v_profile,
    title = v_idea.title_working,
    stage = case when stage = 'position' then 'discover'::public.talk_stage else stage end
    where id = v_idea.talk_id;
  perform public.award_milestone(v_user, v_idea.talk_id, 'idea_locked', jsonb_build_object('idea_id', p_idea, 'override', p_override_reason is not null));
  perform public.record_activity(v_user, 'idea_locked', v_idea.talk_id);
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (v_user, 'member', 'idea.lock', 'idea', p_idea::text, jsonb_build_object('override_reason', p_override_reason));
  return v_idea;
end $$;

create or replace function public.unlock_idea(p_talk uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_user uuid := auth.uid(); v_idea uuid;
begin
  if v_user is null then raise exception 'NOT_AUTHENTICATED'; end if;
  if coalesce(char_length(trim(p_reason)), 0) < 10 then raise exception 'REASON_REQUIRED'; end if;
  select id into v_idea from public.ideas where talk_id = p_talk and user_id = v_user and status = 'locked';
  if v_idea is null then raise exception 'NOTHING_LOCKED'; end if;
  update public.ideas set status = 'candidate', locked_at = null where id = v_idea;
  update public.talks set idea_id = null, title = null, stage = 'position' where id = p_talk and user_id = v_user;
  update public.pitch_packs set stale = true where user_id = v_user and talk_id = p_talk;
  update public.applications set stale = true where user_id = v_user and talk_id = p_talk and status in ('planned', 'researching', 'drafting', 'ready');
  insert into public.audit_log (actor_id, actor_role, action, resource_type, resource_id, details)
    values (v_user, 'member', 'idea.unlock', 'idea', v_idea::text, jsonb_build_object('reason', left(p_reason, 300)));
end $$;

-- Repair titles that can be traced to a different idea on the same talk. Preserve other titles.
update public.talks t
set title = locked.title_working
from public.ideas locked
where locked.id = t.idea_id and locked.talk_id = t.id and locked.user_id = t.user_id
  and locked.status = 'locked' and locked.title_working is distinct from t.title
  and exists (
    select 1 from public.ideas other
    where other.talk_id = t.id and other.user_id = t.user_id
      and other.id <> locked.id and other.title_working = t.title
  );

-- BUG-8: keep the admin RPC shape and report whether the extension is current.

create or replace function public.admin_members(p_query text default null, p_limit integer default 100)
returns table (user_id uuid, email text, display_name text, role text, access text, plan text, billing_period text, founding_price boolean, trial_ends_at timestamptz,
               plan_ends_at timestamptz, extension_active boolean, region text, stage text, path text, ideas_locked integer, prior_stages integer,
               applications_sent integer, ready_applications integer, credits_this_month bigint, last_activity_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare v_month date := date_trunc('month', now() at time zone 'utc')::date;
begin
  perform public.assert_admin();
  return query
  select u.id, u.email::text, p.display_name, r.role::text, r.access::text, m.plan::text, m.billing_period::text, m.founding_price, m.trial_ends_at,
         m.plan_ends_at, (m.extension_active and (m.extension_until is null or m.extension_until > now())),
         coalesce(m.region, p.country_code::text),
         (select t.stage::text from public.talks t where t.user_id = u.id and t.archived_at is null order by t.created_at desc limit 1),
         (select t.path::text from public.talks t where t.user_id = u.id and t.archived_at is null order by t.created_at desc limit 1),
         (select count(*)::int from public.ideas i where i.user_id = u.id and i.status = 'locked'),
         (select count(*)::int from public.prior_stages s where s.user_id = u.id),
         (select count(*)::int from public.applications a where a.user_id = u.id and a.applied_at is not null),
         public.ready_applications_sent(u.id),
         (select coalesce(sum(l.credits), 0) from public.credits_ledger l where l.user_id = u.id and l.status = 'settled' and l.created_at >= v_month),
         (select max(al.created_at) from public.activity_log al where al.user_id = u.id),
         u.created_at
  from auth.users u
  left join public.profiles p on p.user_id = u.id
  left join public.user_roles r on r.user_id = u.id
  left join public.memberships m on m.user_id = u.id
  where p_query is null or btrim(p_query) = '' or u.email ilike '%' || p_query || '%' or p.display_name ilike '%' || p_query || '%'
  order by u.created_at desc limit greatest(1, least(p_limit, 500));
end $$;

-- BUG-9: removing a prior stage invalidates the same work as adding or editing one.

create or replace function public.mark_downstream_stale() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_talk uuid; v_user uuid;
begin
  if tg_table_name = 'ideas' then
    if new.status <> 'locked' then return new; end if;
    v_talk := new.talk_id; v_user := new.user_id;
  elsif tg_table_name = 'idea_briefs' then
    if new.is_draft then return new; end if;
    v_talk := new.talk_id; v_user := new.user_id;
  elsif tg_table_name = 'prior_stages' then
    v_user := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
    v_talk := null;
  end if;
  update public.pitch_packs set stale = true where user_id = v_user and (v_talk is null or talk_id = v_talk);
  update public.applications set stale = true where user_id = v_user and (v_talk is null or talk_id = v_talk)
    and status in ('planned', 'researching', 'drafting', 'ready');
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists prior_stages_stale on public.prior_stages;
create trigger prior_stages_stale after insert or update or delete on public.prior_stages
  for each row execute function public.mark_downstream_stale();

commit;
