-- What 0042 promises: the 100-applications access extension opens the brand tools once the paid plan has ended (owner
-- decision 2A), and nobody else gains or loses them. The policies are those of 0041; only the function they reach changed.
\set ON_ERROR_STOP on
select upg.check('0042: brand tools: ' || who, answer = expected, answer) from (
  select who, expected, upg.brand_tools(membership, access, role) as answer from (values
    ('extension, plan ended', 'yes', $s$plan_ends_at = now() - interval '2 days', extension_active = true, extension_until = now() + interval '30 days'$s$, 'active', 'member'),
    ('extension with no end date, free plan', 'yes', $s$plan = 'spark', plan_ends_at = null, extension_active = true, extension_until = null$s$, 'active', 'member'),
    ('extension that has run out', 'no', $s$plan_ends_at = now() - interval '2 days', extension_active = true, extension_until = now() - interval '1 minute'$s$, 'active', 'member'),
    ('extension switched off', 'no', $s$plan_ends_at = now() - interval '2 days', extension_active = false, extension_until = now() + interval '30 days'$s$, 'active', 'member'),
    ('plan ended, no extension', 'no', $s$plan_ends_at = now() - interval '2 days'$s$, 'active', 'member'),
    ('free plan inside its trial', 'no', $s$plan = 'spark', plan_ends_at = null, trial_ends_at = now() + interval '3 days'$s$, 'active', 'member'),
    ('active paid plan', 'yes', $s$plan_ends_at = now() + interval '20 days'$s$, 'active', 'member'),
    ('paused plan', 'no', $s$paused_until = now() + interval '20 days'$s$, 'active', 'member'),
    ('paused plan with an extension', 'no', $s$paused_until = now() + interval '20 days', extension_active = true, extension_until = null$s$, 'active', 'member'),
    ('removed account with an extension', 'no', $s$plan_ends_at = now() - interval '2 days', extension_active = true, extension_until = null$s$, 'removed', 'member'),
    ('staff on the free plan', 'yes', $s$plan = 'spark', plan_ends_at = null$s$, 'active', 'admin')
  ) as v(who, expected, membership, access, role)) x;
select upg.check('0042: the function is still a definer with its search path, for members and the server only',
  (select prosecdef and proconfig = array['search_path=public, pg_temp'] from pg_proc where oid = 'public.has_paid_member_access(uuid)'::regprocedure)
  and has_function_privilege('authenticated', 'public.has_paid_member_access(uuid)', 'execute') and has_function_privilege('service_role', 'public.has_paid_member_access(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.has_paid_member_access(uuid)', 'execute'));
