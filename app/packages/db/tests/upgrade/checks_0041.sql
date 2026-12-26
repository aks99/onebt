-- What 0041 promises for the seeded records: the story cards keep their words, and the new columns hold their defaults.
\set ON_ERROR_STOP on
select upg.check('0041: the new tables exist and are empty, with row security forced',
  (select count(*) = 9 and bool_and(c.relrowsecurity and c.relforcerowsecurity) from pg_class c where c.relnamespace = 'public'::regnamespace
    and c.relname in ('talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists','field_versions','workspace_step_marks'))
  and not exists (select 1 from public.talk_sentences) and not exists (select 1 from public.field_versions) and not exists (select 1 from public.stage_plans));
select upg.check('0041: every seeded story card keeps its text and holds the defaults for the new columns',
  (select count(*) = 1 and bool_and(title = 'The empty chair' and moment = 'Nobody spoke for a minute.' and story_type is null and themes = '{}' and origin = 'notes') from public.story_bank));
select upg.check('0041: the story constraints exist once each',
  (select count(*) = 3 from pg_constraint where conrelid = 'public.story_bank'::regclass and conname in ('story_bank_story_type_check', 'story_bank_themes_check', 'story_bank_origin_check')));
select upg.check('0041: the workspace flag is there',
  exists (select 1 from public.feature_flags where key = 'workspace_v2'));
select upg.check('0041: the two trigger functions are closed to members and anon',
  not has_function_privilege('anon', 'public.prune_field_versions()', 'execute') and not has_function_privilege('authenticated', 'public.enforce_workspace_row_limit()', 'execute'));
select upg.check('0041: the brand tools ask for a paid plan, not only for member access',
  (select count(*) = 13 from pg_policies where schemaname = 'public' and with_check like '%paid_member_can_write%')
  and not exists (select 1 from pg_policies where schemaname = 'public' and with_check like '%member_can_write%' and with_check not like '%paid_member_can_write%'
    and tablename in ('talk_sentences','audience_avatars','whats_new_items','readiness_scorecards','visibility_checks','stage_plans','workspace_checklists')));
-- 0041 alone: an extension does not open the tools yet. 0042 changes that, so this is asked only right after 0041.
select upg.check('0041: before 0042 an access extension with no paid plan is refused', x = 'no', x)
  from upg.brand_tools($s$plan_ends_at = now() - interval '2 days', extension_active = true, extension_until = now() + interval '30 days'$s$) x
  where current_setting('upg.phase') like '%after 0041';
