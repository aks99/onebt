-- 0041: the five-stage workspace and the six speaker brand features, database part. Re-runnable, like 0038 to 0040.
-- Deploy this before the app code that uses it. Nothing in an earlier migration is edited and no existing function changes.
-- The six brand tools are for paying members only, not for a free plan inside its trial (owner decision 4A); see
-- has_paid_member_access and member_tools below.

-- ===== 1. Fill-in sentences: promise, divergent line, party version, thesis, hook, bio =====
create table if not exists public.talk_sentences (
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (key in ('promise','divergent','party','thesis','hook','bio')),
  parts jsonb not null default '{}'::jsonb check (jsonb_typeof(parts) = 'object'),
  sentence text not null default '' check (char_length(sentence) <= 1200),
  mode text not null default 'builder' check (mode in ('builder','freeform')),
  source text not null default 'member' check (source in ('system','member','polish')),
  complete boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (talk_id, key)
);
create index if not exists talk_sentences_user_idx on public.talk_sentences(user_id);

-- ===== 2. Organizer and audience avatar: one per talk =====
create table if not exists public.audience_avatars (
  talk_id uuid primary key references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  profile jsonb not null default '{}'::jsonb check (jsonb_typeof(profile) = 'object'),
  system_profile jsonb not null default '{}'::jsonb check (jsonb_typeof(system_profile) = 'object'),
  notes text not null default '' check (char_length(notes) <= 4000),
  idea_id uuid references public.ideas(id) on delete set null,
  idea_revision integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists audience_avatars_user_idx on public.audience_avatars(user_id);

-- ===== 3. Story Bank: core story type, themes, where the story came from =====
alter table public.story_bank add column if not exists story_type text;
alter table public.story_bank add column if not exists themes text[] not null default '{}';
alter table public.story_bank add column if not exists origin text not null default 'notes';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'story_bank_story_type_check' and conrelid = 'public.story_bank'::regclass) then
    alter table public.story_bank add constraint story_bank_story_type_check
      check (story_type is null or story_type in ('origin','turning_point','proof','failure_lesson','audience_win','contrarian','vision'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'story_bank_themes_check' and conrelid = 'public.story_bank'::regclass) then
    alter table public.story_bank add constraint story_bank_themes_check check (cardinality(themes) <= 5);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'story_bank_origin_check' and conrelid = 'public.story_bank'::regclass) then
    alter table public.story_bank add constraint story_bank_origin_check check (origin in ('notes','core_prompt','whats_new'));
  end if;
end $$;
create index if not exists story_bank_talk_type_idx on public.story_bank(talk_id, story_type) where story_type is not null;

-- ===== 4. What's new inbox =====
create table if not exists public.whats_new_items (
  id uuid primary key default gen_random_uuid(),
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null default 'update' check (kind in ('update','win','media','other')),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  link text check (link is null or (char_length(link) <= 500 and link ~* '^https?://')),
  happened_on date,
  status text not null default 'new' check (status in ('new','drafted','saved','archived')),
  draft jsonb check (draft is null or jsonb_typeof(draft) = 'object'),
  story_id uuid references public.story_bank(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists whats_new_items_talk_idx on public.whats_new_items(talk_id, status, created_at desc);
create index if not exists whats_new_items_user_idx on public.whats_new_items(user_id);

-- ===== 5. Readiness scorecards: one row per run, never updated =====
create table if not exists public.readiness_scorecards (
  id uuid primary key default gen_random_uuid(),
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  method text not null check (method in ('system','rules')),
  overall integer not null check (overall between 0 and 100),
  lowest_dimension text not null check (lowest_dimension in ('idea_originality','hook_clarity','story_strength','bio_authority','video_presence','target_fit','pitch_sharpness','stage_readiness')),
  dimensions jsonb not null check (jsonb_typeof(dimensions) = 'array' and jsonb_array_length(dimensions) = 8),
  top_fixes jsonb not null default '[]'::jsonb check (jsonb_typeof(top_fixes) = 'array' and jsonb_array_length(top_fixes) <= 3),
  evidence_hash text not null check (char_length(evidence_hash) <= 64),
  llm_call_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists readiness_scorecards_talk_idx on public.readiness_scorecards(talk_id, created_at desc);
create index if not exists readiness_scorecards_user_idx on public.readiness_scorecards(user_id);

-- ===== 6. Visibility check: one per talk, with a short score history =====
create table if not exists public.visibility_checks (
  talk_id uuid primary key references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  links jsonb not null default '{}'::jsonb check (jsonb_typeof(links) = 'object'),
  automated jsonb not null default '{}'::jsonb check (jsonb_typeof(automated) = 'object'),
  self_audit jsonb not null default '{}'::jsonb check (jsonb_typeof(self_audit) = 'object'),
  pillars jsonb not null default '{}'::jsonb check (jsonb_typeof(pillars) = 'object'),
  score integer check (score is null or score between 0 and 100),
  review jsonb check (review is null or jsonb_typeof(review) = 'object'),
  checked_at timestamptz,
  history jsonb not null default '[]'::jsonb check (jsonb_typeof(history) = 'array' and jsonb_array_length(history) <= 24),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists visibility_checks_user_idx on public.visibility_checks(user_id);

-- ===== 7. 30-Day Stage Plans: one active per talk, older ones archived =====
create table if not exists public.stage_plans (
  id uuid primary key default gen_random_uuid(),
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'active' check (status in ('active','archived')),
  anchor_dimension text not null check (anchor_dimension in ('idea_originality','hook_clarity','story_strength','bio_authority','video_presence','target_fit','pitch_sharpness','stage_readiness')),
  anchor_source text not null check (anchor_source in ('scorecard','workspace','member')),
  scorecard_id uuid references public.readiness_scorecards(id) on delete set null,
  starts_on date not null default (now() at time zone 'utc')::date,
  where_start text not null default '' check (char_length(where_start) <= 2000),
  weeks jsonb not null check (jsonb_typeof(weeks) = 'array' and jsonb_array_length(weeks) = 4),
  actions_total integer not null default 12 check (actions_total between 1 and 40),
  actions_done integer not null default 0,
  tailored boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stage_plans_done_range check (actions_done between 0 and actions_total)
);
create unique index if not exists stage_plans_one_active on public.stage_plans(talk_id) where status = 'active';
create index if not exists stage_plans_talk_idx on public.stage_plans(talk_id, created_at desc);
create index if not exists stage_plans_user_idx on public.stage_plans(user_id);

-- ===== 8. Reusable checklists ("Before your next pitch") =====
create table if not exists public.workspace_checklists (
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null check (key in ('before_pitch')),
  ticks jsonb not null default '{}'::jsonb check (jsonb_typeof(ticks) = 'object'),
  runs integer not null default 0 check (runs >= 0),
  last_reset_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (talk_id, key)
);

-- ===== 9. Previous versions of key text boxes: insert only, newest 20 kept per box =====
create table if not exists public.field_versions (
  id uuid primary key default gen_random_uuid(),
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The boxes the app has (apps/web/lib/workspace/fields.ts; a test compares the two). The idea sentence is kept per idea.
  field_key text not null constraint field_versions_field_key_check check (field_key ~ ('^('
    || 'sentence\.(promise|divergent|party|thesis|hook|bio)'
    || '|pitch\.(one_sentence|idea_statement|why_now|why_you|accomplishment|bio_150|bio_250|youtube_bio)'
    || '|idea\.throughline\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
    || '|avatar\.notes|plan\.where_start)$')),
  value text not null check (char_length(value) <= 20000),
  source text not null check (source in ('system','member','polish')),
  llm_call_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists field_versions_field_idx on public.field_versions(talk_id, field_key, created_at desc, id desc);
create index if not exists field_versions_user_idx on public.field_versions(user_id);

-- ===== 10. "Not now" on an inserted next step =====
create table if not exists public.workspace_step_marks (
  talk_id uuid not null references public.talks(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  step_key text not null check (step_key ~ '^[a-z][a-z0-9_]{1,30}$'),
  skipped_at timestamptz not null default now(),
  primary key (talk_id, step_key)
);

-- ===== Who the brand tools are for =====
-- has_member_access also says yes to a free plan inside its trial, and to an access extension. Owner decision 4A is
-- paying members only, so this asks for a paid plan that is not paused. Staff keep access, as they do everywhere.
create or replace function public.has_paid_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.caller_may_act_for(p_user) and (
    coalesce((select role in ('curator','admin') and access = 'active' from public.user_roles where user_id = p_user), false)
    or coalesce((
      select coalesce(ur.access::text, 'active') not in ('paused', 'removed')
        and public.has_paid_plan(p_user) and (m.paused_until is null or m.paused_until < now())
      from public.memberships m left join public.user_roles ur on ur.user_id = m.user_id where m.user_id = p_user
    ), false))
$$;
revoke all on function public.has_paid_member_access(uuid) from public, anon, authenticated;
grant execute on function public.has_paid_member_access(uuid) to authenticated, service_role;

create or replace function public.paid_member_can_write() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.account_is_active() and public.has_paid_member_access(auth.uid())
$$;
revoke all on function public.paid_member_can_write() from public, anon, authenticated;
grant execute on function public.paid_member_can_write() to authenticated, service_role;

-- ===== Row security, triggers and grants =====
-- member_tools: written only with a paid plan (paid_member_can_write). A member whose plan lapsed can still read and
--   delete their rows, but not insert or update.
-- Open to any active account: field_versions, because it also backs up text that free members own (an idea sentence,
--   a Pitch Pack), and workspace_step_marks, because "Not now" is a navigation choice, not a feature.
-- no_update: history tables. A row is written once.
do $$
declare
  t text; own text; chk text;
  all_tables text[] := array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'];
  member_tools text[] := array['talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists'];
  no_update text[] := array['readiness_scorecards','field_versions'];
  touched text[] := array['talk_sentences','audience_avatars','whats_new_items','visibility_checks','stage_plans','workspace_checklists'];
begin
  foreach t in array all_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    own := format('user_id = auth.uid() and public.account_is_active() and exists (select 1 from public.talks x where x.id = %I.talk_id and x.user_id = auth.uid())', t);
    chk := own || case when t = any (member_tools) then ' and (select public.paid_member_can_write())' else '' end;
    execute format('drop policy if exists %I on public.%I', t || '_owner_select', t);
    execute format('create policy %I on public.%I for select to authenticated using ((%s) or public.is_admin())', t || '_owner_select', t, own);
    execute format('drop policy if exists %I on public.%I', t || '_owner_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', t || '_owner_insert', t, chk);
    execute format('drop policy if exists %I on public.%I', t || '_owner_update', t);
    if not (t = any (no_update)) then
      execute format('create policy %I on public.%I for update to authenticated using ((%s) or public.is_admin()) with check ((%s) or public.is_admin())', t || '_owner_update', t, own, chk);
    end if;
    execute format('drop policy if exists %I on public.%I', t || '_owner_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using ((%s) or public.is_admin())', t || '_owner_delete', t, own);

    execute format('drop trigger if exists %I on public.%I', t || '_row_size', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.enforce_row_size()', t || '_row_size', t);
    execute format('drop trigger if exists %I on public.%I', t || '_talk_owner', t);
    execute format('create trigger %I before insert or update of talk_id on public.%I for each row execute function public.check_child_talk_owner()', t || '_talk_owner', t);
    if t = any (touched) then
      execute format('drop trigger if exists %I on public.%I', t || '_touch', t);
      execute format('create trigger %I before update on public.%I for each row execute function public.touch_updated_at()', t || '_touch', t);
    end if;

    execute format('revoke all on public.%I from public, anon', t);
    execute format('grant select, insert, delete on public.%I to authenticated', t);
    if not (t = any (no_update)) then execute format('grant update on public.%I to authenticated', t); end if;
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- A ceiling, per talk, on everything a member can add without end.
--   whats_new_items       300 that are not archived. Archiving frees room, and taking one out of the archive needs room.
--                         The screens never show an archived one again, so the newest 1,000 of those are kept.
--   readiness_scorecards  the newest 100. The oldest goes when one more is saved, so a member is never locked out.
--   stage_plans           60. The oldest archived plan goes when one more is started. The active plan is never removed,
--                         nor the one furthest along, which the progress bar counts (workspace_facts).
--   field_versions        the newest 1,000 over all boxes (one box keeps 20, see prune_field_versions).
--   workspace_step_marks  40, more than there are steps. Marking a step again is not a new row.
-- The lock makes two additions at the same moment count one after the other. A row for someone else's talk is refused by
-- row security after this runs, and that error takes back whatever was removed here.
create or replace function public.enforce_workspace_row_limit() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare n integer;
begin
  if tg_table_name = 'whats_new_items' and tg_op = 'UPDATE' then
    if new.status = 'archived' or old.status <> 'archived' then return new; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('workspace_rows:' || tg_table_name || ':' || new.talk_id::text, 0));
  if tg_table_name = 'whats_new_items' then
    if new.status <> 'archived' then
      select count(*) into n from public.whats_new_items w where w.talk_id = new.talk_id and w.status <> 'archived';
      if n >= 300 then raise exception 'ROW_LIMIT_REACHED' using errcode = 'check_violation'; end if;
    end if;
    if tg_op = 'INSERT' then
      delete from public.whats_new_items where id in (select w.id from public.whats_new_items w
        where w.talk_id = new.talk_id and w.status = 'archived' order by w.created_at desc, w.id desc offset 999);
    end if;
  elsif tg_table_name = 'readiness_scorecards' then
    delete from public.readiness_scorecards where id in (select r.id from public.readiness_scorecards r
      where r.talk_id = new.talk_id order by r.created_at desc, r.id desc offset 99);
  elsif tg_table_name = 'stage_plans' then
    select count(*) into n from public.stage_plans p where p.talk_id = new.talk_id;
    if n >= 60 then
      delete from public.stage_plans where id in (select p.id from public.stage_plans p
        where p.talk_id = new.talk_id and p.status = 'archived'
          and p.id <> (select f.id from public.stage_plans f where f.talk_id = new.talk_id
                       order by (f.actions_done::numeric / greatest(f.actions_total, 1)) desc, f.created_at desc limit 1)
        order by p.created_at, p.id limit n - 59);
    end if;
  elsif tg_table_name = 'field_versions' then
    delete from public.field_versions where id in (select v.id from public.field_versions v
      where v.talk_id = new.talk_id order by v.created_at desc, v.id desc offset 999);
  elsif tg_table_name = 'workspace_step_marks' then
    select count(*) into n from public.workspace_step_marks m where m.talk_id = new.talk_id;
    if n >= 40 and not exists (select 1 from public.workspace_step_marks m where m.talk_id = new.talk_id and m.step_key = new.step_key) then
      raise exception 'ROW_LIMIT_REACHED' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.enforce_workspace_row_limit() from public, anon, authenticated;
drop trigger if exists whats_new_items_limit on public.whats_new_items;
create trigger whats_new_items_limit before insert or update of status on public.whats_new_items for each row execute function public.enforce_workspace_row_limit();
drop trigger if exists readiness_scorecards_limit on public.readiness_scorecards;
create trigger readiness_scorecards_limit before insert on public.readiness_scorecards for each row execute function public.enforce_workspace_row_limit();
drop trigger if exists stage_plans_limit on public.stage_plans;
create trigger stage_plans_limit before insert on public.stage_plans for each row execute function public.enforce_workspace_row_limit();
drop trigger if exists field_versions_limit on public.field_versions;
create trigger field_versions_limit before insert on public.field_versions for each row execute function public.enforce_workspace_row_limit();
drop trigger if exists workspace_step_marks_limit on public.workspace_step_marks;
create trigger workspace_step_marks_limit before insert on public.workspace_step_marks for each row execute function public.enforce_workspace_row_limit();

-- The newest 20 versions of one text box are kept.
create or replace function public.prune_field_versions() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.field_versions v
  where v.talk_id = new.talk_id and v.field_key = new.field_key
    and v.id not in (select k.id from public.field_versions k where k.talk_id = new.talk_id and k.field_key = new.field_key
                     order by k.created_at desc, k.id desc limit 20);
  return null;
end $$;
revoke all on function public.prune_field_versions() from public, anon, authenticated;
drop trigger if exists field_versions_prune on public.field_versions;
create trigger field_versions_prune after insert on public.field_versions for each row execute function public.prune_field_versions();

-- Everything the progress bar needs to know about the new features, in one round trip. Runs with the caller's rights,
-- so row security applies. Null when the talk is not the caller's.
create or replace function public.workspace_facts(p_talk uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when not exists (select 1 from public.talks t where t.id = p_talk and t.user_id = auth.uid()) then null
  else jsonb_build_object(
    'sentences', (select coalesce(jsonb_object_agg(s.key, s.complete), '{}'::jsonb) from public.talk_sentences s where s.talk_id = p_talk),
    'core_story_types', (select coalesce(jsonb_agg(distinct b.story_type), '[]'::jsonb) from public.story_bank b
        where b.talk_id = p_talk and b.story_type is not null and btrim(b.title) <> '' and btrim(b.moment) <> ''),
    'avatar', exists (select 1 from public.audience_avatars a where a.talk_id = p_talk and a.profile <> '{}'::jsonb),
    'pitch_pack', exists (select 1 from public.pitch_packs p where p.talk_id = p_talk),
    'scorecards', (select count(*) from public.readiness_scorecards r where r.talk_id = p_talk),
    'latest_scorecard', (select jsonb_build_object('id', r.id, 'overall', r.overall, 'lowest', r.lowest_dimension, 'created_at', r.created_at)
        from public.readiness_scorecards r where r.talk_id = p_talk order by r.created_at desc limit 1),
    'visibility_score', (select v.score from public.visibility_checks v where v.talk_id = p_talk),
    'plan', (select jsonb_build_object('id', p.id, 'done', p.actions_done, 'total', p.actions_total, 'status', p.status)
        from public.stage_plans p where p.talk_id = p_talk
        order by (p.actions_done::numeric / greatest(p.actions_total, 1)) desc, p.created_at desc limit 1),
    'whats_new_open', (select count(*) from public.whats_new_items w where w.talk_id = p_talk and w.status = 'new'),
    'skipped', (select coalesce(jsonb_agg(m.step_key), '[]'::jsonb) from public.workspace_step_marks m where m.talk_id = p_talk)
  ) end
$$;
revoke all on function public.workspace_facts(uuid) from public, anon;
grant execute on function public.workspace_facts(uuid) to authenticated, service_role;

-- One switch for the whole change.
insert into public.feature_flags (key, enabled, note)
values ('workspace_v2', true, 'Five-stage workspace shell and the speaker brand features (0041)')
on conflict (key) do nothing;
