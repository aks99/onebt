-- Check the same seeded records after both applications of 0043.
\set ON_ERROR_STOP on
select upg.check('0043: repairs a title carried over from another idea and preserves an independent title',
  (select title = 'The locked angle' and idea_id = upg.id(14, 2) from public.talks where id = upg.t(13))
  and (select title = 'An independent title' and idea_id = upg.id(14, 3) from public.talks where id = upg.t(14)));
select upg.check('0043: leaves extension grants on disk intact',
  (select extension_active and extension_until < now() from public.memberships where user_id = upg.u(8))
  and (select extension_active and extension_until is null from public.memberships where user_id = upg.u(9)));
select upg.check('0043: does not mark a saved pack stale just by installing the trigger',
  (select count(*) = 2 and bool_and(not stale) from public.pitch_packs where user_id = upg.u(10)));
