-- 0042: the six speaker brand tools are also for members on the 100-applications access extension (owner decision 2A).
-- Re-runnable, like 0038 to 0041. Nothing in an earlier migration is edited and no row is changed.
--
-- 0041 let in a paid plan that is not paused, and staff (decision 4A). The legal page promises a member who holds the
-- extension "continued free access to the software while you keep applying", so once their plan has ended the extension
-- opens the same tools. The extension is read as has_member_access reads it: active, with no end date or one still ahead.
--
-- Still refused: a free plan inside its trial, an extension that has run out, a paused plan, and an account that is
-- paused or removed.
--
-- A paused plan is refused even with an extension on top. The extension is for a plan that has ended, and a paused plan
-- has not: the Plan page says the member tools are locked until it is resumed. (has_member_access does say yes to that
-- pair, because its extension branch does not look at the pause. It is left as it is.) paused_until counts only while there is
-- a paid plan to pause, as in the app, so a date left on a membership whose plan has ended does not block the extension.
--
-- Only this function changes. paid_member_can_write() calls it by name, and the policies of the seven member tables call
-- paid_member_can_write(), so both follow without being made again.
-- 0041 defines this function too: whoever runs 0041 again has to run 0042 after it.
create or replace function public.has_paid_member_access(p_user uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select public.caller_may_act_for(p_user) and (
    coalesce((select role in ('curator','admin') and access = 'active' from public.user_roles where user_id = p_user), false)
    or coalesce((
      select coalesce(ur.access::text, 'active') not in ('paused', 'removed') and case
        when public.has_paid_plan(p_user) then m.paused_until is null or m.paused_until < now()
        else m.extension_active and (m.extension_until is null or m.extension_until > now())
      end
      from public.memberships m left join public.user_roles ur on ur.user_id = m.user_id where m.user_id = p_user
    ), false))
$$;
revoke all on function public.has_paid_member_access(uuid) from public, anon, authenticated;
grant execute on function public.has_paid_member_access(uuid) to authenticated, service_role;
