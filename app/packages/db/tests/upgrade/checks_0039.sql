-- What 0039 promises for the seeded records. After a migration later than 0039 these are still expected to hold.
\set ON_ERROR_STOP on
-- A1-M2: an invoice with no subscription is attached when the member has had exactly one subscription, and not otherwise.
select upg.check('0039 A1-M2: the invoice of a member with one subscription is attached to it',
  (select subscription_id = 'sub_upg_one' and stripe_subscription_id = 'sub_upg_one' from public.invoices where id = 'in_upg_orphan'));
select upg.check('0039 A1-M2: the invoice of a member with two subscriptions is not guessed',
  (select subscription_id is null from public.invoices where id = 'in_upg_orphan_two'));
select upg.check('0039 A1-H1: invoices that were stored with a subscription name it as Stripe does',
  (select count(*) = 5 from public.invoices where id like 'in_upg_%' and stripe_subscription_id = subscription_id and subscription_id is not null));
select upg.check('0039 A1-H1: no seeded subscription is marked as an unpaid renewal by the migration',
  (select count(*) = 0 from public.subscriptions where id like 'sub_upg_%' and (unpaid_period_end is not null or covered_until is not null or unpaid_since is not null)));
-- A2-M3: spaces do not count. The words, the feedback and the version stay.
select upg.check('0039 A2-M3: the brief that reached 500 characters on spaces alone is a draft again, its words and feedback kept',
  (select is_draft and answers = jsonb_build_object('idea', repeat('abcd', 60) || repeat(E'\n', 300) || 'end') and completeness = '{"note": "needs more"}'::jsonb and char_count = 244 and revision = 1 from public.idea_briefs where id = upg.id(11, 10)));
select upg.check('0039 A2-M3: the real brief stays final with its feedback',
  (select not is_draft and completeness = '{"note": "good"}'::jsonb and char_count = 650 and revision = 1 from public.idea_briefs where id = upg.id(11, 11)));
-- A2-H3: a draft in progress remembers the outline it stands on.
select upg.check('0039 A2-H3: the draft in progress is known to be from the outline it stands on',
  (select draft_outline_version_id = outline_version_id from public.scripts where id = upg.id(7, 9)));
select upg.check('0039 A2-H3: a script without a draft has no draft origin', (select draft_outline_version_id is null from public.scripts where id = upg.id(7, 8)));
-- A2-M11: the filming kit comes forward.
select upg.check('0039 A2-M11: the filming kit of version 1 is on version 2, and version 1 keeps it',
  (select pitch_kit = '{"filming": "Use daylight"}'::jsonb from public.pitch_packs where id = upg.id(12, 2))
  and (select pitch_kit = '{"filming": "Use daylight"}'::jsonb from public.pitch_packs where id = upg.id(12, 1)));
-- A1-M12, A2-M27, A2-M28: merges made before are marked from the audit log, and what was left behind follows.
select upg.check('0039 A2-M27: the event merged before is marked with the one it went into',
  (select merged_into = upg.e(2) and expired from public.events where id = upg.e(3)) and (select merged_into is null from public.events where id = upg.e(2)));
select upg.check('0039 A1-M12: the talk that was set to the merged event is set to the one that was kept',
  (select event_id = upg.e(2) from public.talks where id = upg.t(12)));
select upg.check('0039 A2-M28: the waiting request moved with its words and its place in the queue',
  (select event_id = upg.e(2) and status = 'pending' from public.organizer_claims where id = upg.id(13, 1)));
-- A1-H5: the reviewed claims are reviewed in the sense of the new rule.
select upg.check('0039 A1-H5: all three reviewed claims count as reviewed', (select count(*) = 3 from public.claims c where c.script_version_id = upg.id(8, 81) and public.claim_is_reviewed(c)));
