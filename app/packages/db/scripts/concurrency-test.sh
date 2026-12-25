#!/usr/bin/env bash
# Concurrency test: real overlapping sessions against a database that has every migration (scripts/local-apply.sh).
# Each round starts session A, waits until A is inside its transaction and asleep in pg_sleep with its locks held, then
# starts session B. B has to wait for A (the script sees it waiting on a lock), A commits, B finishes. The final state is
# checked, and no session may be a deadlock victim or time out. The rounds:
#   billing   a subscription update and its invoice arrive together, in both orders
#   event     a curator's edit (verify_event) and an import (apply_call_import) of the same event, in both orders
#   accept    two corrections of acceptances on one talk
#   brief     two tabs save the same revision of an idea brief: exactly one wins
# The rounds run on a copy of the database (create database ... template), dropped afterwards, so the database given is
# not changed and must have no other session connected. Takes about 12 seconds.
# Usage: PGHOST=/tmp PGPORT=5599 PGUSER=postgres scripts/concurrency-test.sh [dbname]
set -uo pipefail
SRC="${1:-obt_test}"
DB="${SRC}_conc"
HOLD=1.5   # seconds session A stays in its transaction after doing its work
export PGOPTIONS="-c client_min_messages=warning -c statement_timeout=20000 -c lock_timeout=15000 -c deadlock_timeout=200ms"
WORK="$(mktemp -d)"
fails=0
pass() { echo "  ok    $1"; }
fail() { echo "  FAIL  $1"; fails=$((fails + 1)); }
q() { psql -X -q -At -d "$DB" -c "$1"; }
check() { # check <name> <sql that returns t>
  local r; r="$(q "$2" 2>&1)"
  if [ "$r" = "t" ]; then pass "$1"; else fail "$1 (got: ${r:-nothing})"; fi
}
cleanup() { psql -X -q -d postgres -c "drop database if exists \"${DB}\" with (force)" >/dev/null 2>&1; rm -rf "$WORK"; }
trap cleanup EXIT

psql -X -q -d postgres -c "drop database if exists \"${DB}\" with (force)" -c "create database \"${DB}\" template \"${SRC}\"" \
  || { echo "cannot copy ${SRC}: is another session connected to it?"; exit 2; }

# ---------------------------------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------------------------------
psql -X -q -v ON_ERROR_STOP=1 -d "$DB" <<'SQL' >/dev/null || { echo "fixtures failed"; exit 2; }
create schema conc;
create function conc.u(n int) returns uuid language sql immutable as $$ select ('c0c00000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function conc.e(n int) returns uuid language sql immutable as $$ select ('c0c00001-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
create function conc.t(n int) returns uuid language sql immutable as $$ select ('c0c00002-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
grant usage on schema conc to authenticated;
create table conc.k as select date_trunc('second', now() + interval '10 days') as ends;
create function conc.sub(p_id text, p_user uuid, p_end timestamptz) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_customer_id', 'cus_' || p_id, 'status', 'active', 'plan', 'founding',
    'billing_period', 'twelve_month', 'founding_price', true, 'price_id', 'price_conc', 'amount_cents', 14700,
    'current_period_end', p_end, 'observed_at', clock_timestamp(), 'last_event_created', clock_timestamp())
$$;
create function conc.inv(p_id text, p_user uuid, p_sub text, p_from timestamptz, p_to timestamptz) returns jsonb language sql as $$
  select jsonb_build_object('id', p_id, 'user_id', p_user, 'stripe_subscription_id', p_sub, 'status', 'paid', 'amount_paid_cents', 14700,
    'tax_cents', 0, 'paid_at', clock_timestamp(), 'period_start', p_from, 'period_end', p_to, 'last_event_created', clock_timestamp())
$$;
insert into auth.users (id, email) select conc.u(n), 'conc-' || n || '@test.local' from generate_series(1, 8) n;
update public.user_roles set role = 'curator' where user_id = conc.u(3);
update public.memberships set trial_ends_at = now() - interval '1 day', plan = 'regular', billing_period = 'monthly',
  plan_started_at = now() - interval '30 days', plan_ends_at = now() + interval '60 days' where user_id in (conc.u(5), conc.u(6));
-- billing: two members, each with a twelve-month plan that renews in ten days
select public.project_subscription_snapshot(conc.sub('sub_conc_1', conc.u(1), (select ends from conc.k)));
select public.project_subscription_snapshot(conc.sub('sub_conc_2', conc.u(2), (select ends from conc.k)));
-- events: two open calls, each with an imported call row
insert into public.events (id, tedx_event_id, name, name_key, city, country_code, event_date, event_type, application_status, application_deadline, curator_verified, last_verified_at) values
  (conc.e(1), 'tedx-conc-1', 'TEDxConcOne', 'conc1', 'Leeds', 'GB', current_date + 150, 'standard', 'open', current_date + 90, true, now()),
  (conc.e(2), 'tedx-conc-2', 'TEDxConcTwo', 'conc2', 'Bath', 'GB', current_date + 150, 'standard', 'open', current_date + 90, true, now()),
  (conc.e(3), 'tedx-conc-3', 'TEDxConcThree', 'conc3', 'York', 'GB', current_date + 150, 'standard', 'open', current_date + 90, true, now()),
  (conc.e(4), 'tedx-conc-4', 'TEDxConcFour', 'conc4', 'Hull', 'GB', current_date + 150, 'standard', 'open', current_date + 90, true, now());
select public.apply_call_import('call-conc-1', conc.e(1), null, '{}', jsonb_build_object('call_status', 'open', 'deadline', current_date + 90), true);
select public.apply_call_import('call-conc-2', conc.e(2), null, '{}', jsonb_build_object('call_status', 'open', 'deadline', current_date + 90), true);
-- acceptances: a talk set to "Plans" with two accepted applications
insert into public.talks (id, user_id, title, stage, event_name_manual) values (conc.t(1), conc.u(5), 'Two acceptances', 'apply', 'Plans');
insert into public.applications (id, user_id, talk_id, event_id, status, applied_at, event_date) select conc.t(10 + n), conc.u(5), conc.t(1), conc.e(2 + n), 'applied', current_date - 20, current_date + 200 + n from generate_series(1, 2) n;
update public.applications set status = 'accepted' where id = conc.t(11);
update public.applications set status = 'accepted' where id = conc.t(12);
-- brief: a talk with one saved brief (revision 1)
insert into public.talks (id, user_id, title) values (conc.t(2), conc.u(6), 'Two tabs');
insert into public.idea_briefs (id, user_id, talk_id, version, answers, is_draft) values (conc.t(20), conc.u(6), conc.t(2), 1, '{"idea": "start"}', true);
grant execute on all functions in schema conc to authenticated;
grant select on conc.k to authenticated;
SQL

# ---------------------------------------------------------------------------------------------------
# One round
# ---------------------------------------------------------------------------------------------------
# round <tag> <A sql> <B sql>: A runs "begin; <A sql>; pg_sleep; commit", B runs "begin; <B sql>; commit" once A sleeps.
# Output lines starting with RESULT go to $WORK/<tag>.A and $WORK/<tag>.B.
BLOCKED=0
round() {
  local tag="$1" a="$2" b="$3" i pidA pidB state
  printf 'begin;\n%s\nselect pg_sleep(%s);\ncommit;\n' "$a" "$HOLD" > "$WORK/$tag.A.sql"
  printf 'begin;\n%s\ncommit;\n' "$b" > "$WORK/$tag.B.sql"
  PGAPPNAME="conc_${tag}_A" psql -X -q -At -d "$DB" -f "$WORK/$tag.A.sql" > "$WORK/$tag.A" 2>&1 & pidA=$!
  for i in $(seq 1 200); do
    state="$(q "select count(*) from pg_stat_activity where application_name = 'conc_${tag}_A' and wait_event = 'PgSleep'")"
    [ "$state" = "1" ] && break
    kill -0 "$pidA" 2>/dev/null || break
    sleep 0.05
  done
  if [ "$state" != "1" ]; then fail "$tag: session A never reached its sleep (see $WORK/$tag.A)"; cat "$WORK/$tag.A"; wait "$pidA"; BLOCKED=0; return 1; fi
  PGAPPNAME="conc_${tag}_B" psql -X -q -At -d "$DB" -f "$WORK/$tag.B.sql" > "$WORK/$tag.B" 2>&1 & pidB=$!
  BLOCKED=0
  while kill -0 "$pidB" 2>/dev/null; do
    [ "$(q "select count(*) from pg_stat_activity where application_name = 'conc_${tag}_B' and wait_event_type = 'Lock'")" = "1" ] && BLOCKED=1
    sleep 0.05
  done
  wait "$pidA"; wait "$pidB"
  if grep -qi "deadlock\|canceling statement\|lock timeout" "$WORK/$tag.A" "$WORK/$tag.B"; then
    fail "$tag: a session was cancelled"; cat "$WORK/$tag.A" "$WORK/$tag.B"
  else
    pass "$tag: no deadlock, no timeout"
  fi
  if [ "$BLOCKED" = "1" ]; then pass "$tag: B waited for A's lock, so the two sessions really overlapped"; else fail "$tag: B was never seen waiting on a lock (the two sessions did not serialize)"; fi
}
result() { grep '^RESULT' "$WORK/$1" | head -1 | sed 's/^RESULT|//'; }
member() { printf "do \$\$ begin perform set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true); end \$\$;\nset local role authenticated;\n" "$1"; }

# ---------------------------------------------------------------------------------------------------
# billing: the subscription moves to its next period and the invoice that pays for it arrives
# ---------------------------------------------------------------------------------------------------
echo "billing: subscription update first, invoice behind it"
round bill1 \
  "select 'RESULT|' || (public.project_subscription_snapshot(conc.sub('sub_conc_1', conc.u(1), (select ends + interval '1 year' from conc.k)))->>'accepted');" \
  "select 'RESULT|' || public.record_invoice_event(conc.inv('in_conc_1', conc.u(1), 'sub_conc_1', (select ends from conc.k), (select ends + interval '1 year' from conc.k)));"
echo "billing: invoice first, subscription update behind it"
round bill2 \
  "select 'RESULT|' || public.record_invoice_event(conc.inv('in_conc_2', conc.u(2), 'sub_conc_2', (select ends from conc.k), (select ends + interval '1 year' from conc.k)));" \
  "select 'RESULT|' || (public.project_subscription_snapshot(conc.sub('sub_conc_2', conc.u(2), (select ends + interval '1 year' from conc.k)))->>'accepted');"
for n in 1 2; do
  check "billing $n: the plan runs to the end of the paid period" "select plan_ends_at = (select ends + interval '1 year' from conc.k) from public.memberships where user_id = conc.u($n)"
  check "billing $n: nothing is left marked as an unpaid renewal, and paid_through is the new end" "select unpaid_period_end is null and covered_until is null and paid_through = (select ends + interval '1 year' from conc.k) from public.subscriptions where id = 'sub_conc_$n'"
  check "billing $n: the invoice is stored once, paid, and attached to the subscription" "select count(*) = 1 and bool_and(status = 'paid' and subscription_id = 'sub_conc_$n') from public.invoices where id = 'in_conc_$n'"
done
[ "$(result bill1.A)" = "true" ] && [ "$(result bill2.B)" = "true" ] && pass "billing: both subscription updates were accepted" || fail "billing: a subscription update was not accepted (A: $(result bill1.A), B: $(result bill2.B))"

# ---------------------------------------------------------------------------------------------------
# event: a curator's edit and an import of the same event
# ---------------------------------------------------------------------------------------------------
# The import read the event before the curator's edit: it passes what it read, and must be refused once the edit is in.
SEEN1="jsonb_build_object('event', jsonb_build_object('application_deadline', to_jsonb(current_date + 90)), 'call', jsonb_build_object('deadline', to_jsonb(current_date + 90)), 'overrides', '{}'::jsonb)"
echo "event: the curator's edit first, an import that read the old date behind it"
round ev1 \
  "$(member "$(q "select conc.u(3)")")
select 'RESULT|edited' from (select public.verify_event(conc.e(1), null, current_date + 60, 'checked by phone')) x;" \
  "select 'RESULT|' || public.apply_call_import('call-conc-1', conc.e(1), null, jsonb_build_object('application_deadline', current_date + 95), jsonb_build_object('deadline', current_date + 95), false, $SEEN1);"
check "event 1: the import that began before the edit was refused" "select '$(result ev1.B)' = 'conflict'"
check "event 1: the curator's date stands, on the event and as the curator's own value" "select application_deadline = current_date + 60 and curated_overrides->'application_deadline'->>'by' = 'curator' from public.events where id = conc.e(1)"
check "event 1: the stored call was not changed by the refused import" "select deadline = current_date + 90 from public.application_calls where call_id = 'call-conc-1'"

echo "event: an import first, the curator's edit behind it"
SEEN2="jsonb_build_object('event', jsonb_build_object('application_deadline', to_jsonb(current_date + 90)), 'call', jsonb_build_object('deadline', to_jsonb(current_date + 90)), 'overrides', '{}'::jsonb)"
round ev2 \
  "select 'RESULT|' || public.apply_call_import('call-conc-2', conc.e(2), null, jsonb_build_object('application_deadline', current_date + 95), jsonb_build_object('deadline', current_date + 95), false, $SEEN2);" \
  "$(member "$(q "select conc.u(3)")")
select 'RESULT|edited' from (select public.verify_event(conc.e(2), null, current_date + 60, 'checked by phone')) x;"
check "event 2: the import that came first was applied" "select '$(result ev2.A)' = 'ok'"
check "event 2: the curator's edit, made after it, is what stands" "select application_deadline = current_date + 60 and curated_overrides->'application_deadline'->>'by' = 'curator' from public.events where id = conc.e(2)"
check "event 2: the import's call row has its own date" "select deadline = current_date + 95 from public.application_calls where call_id = 'call-conc-2'"

# ---------------------------------------------------------------------------------------------------
# accept: two accepted applications on one talk are both corrected at the same time
# ---------------------------------------------------------------------------------------------------
echo "accept: two corrections on one talk"
round acc \
  "update public.applications set status = 'declined' where id = conc.t(11);" \
  "update public.applications set status = 'declined' where id = conc.t(12);"
check "accept: both applications are declined" "select count(*) = 2 from public.applications where talk_id = conc.t(1) and status = 'declined'"
check "accept: the talk is back to what it said before any acceptance" "select event_id is null and event_name_manual = 'Plans' and stage = 'apply' from public.talks where id = conc.t(1)"
check "accept: the acceptance is taken back from the journey, and no saved state is left over" "select not exists (select 1 from public.milestones where talk_id = conc.t(1) and key = 'acceptance_logged') and not exists (select 1 from public.application_acceptances where talk_id = conc.t(1))"

# ---------------------------------------------------------------------------------------------------
# brief: two tabs save the same revision
# ---------------------------------------------------------------------------------------------------
echo "brief: two tabs, one revision"
BRIEF_CALL() { printf "select 'RESULT|' || (public.save_idea_brief(conc.t(2), conc.t(20), 1, jsonb_build_object('idea', '%s'), false)->>'status');" "$1"; }
round brief \
  "$(member "$(q "select conc.u(6)")")
$(BRIEF_CALL "written in tab one")" \
  "$(member "$(q "select conc.u(6)")")
$(BRIEF_CALL "written in tab two")"
check "brief: exactly one tab saved and the other was told of a conflict" "select '$(result brief.A) $(result brief.B)' in ('saved conflict', 'conflict saved')"
check "brief: the stored answer is the winner's, and the revision went up once" "select answers->>'idea' = 'written in tab one' and revision = 2 from public.idea_briefs where id = conc.t(20)"
check "brief: there is still one brief, not two" "select count(*) = 1 from public.idea_briefs where talk_id = conc.t(2)"

echo
if [ "$fails" = "0" ]; then echo "concurrency test passed"; else echo "CONCURRENCY TEST FAILED: $fails checks"; exit 1; fi
