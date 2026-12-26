#!/usr/bin/env bash
# Upgrade test: what the migrations do to records that already exist.
#   1. a fresh database with the auth shim and migrations 0001 to 0037 (the last state before the audit fixes),
#   2. tests/upgrade/01_seed.sql: realistic records made with the code of that time,
#   3. every later migration applied one at a time; after each, tests/upgrade/checks_common.sql and every
#      tests/upgrade/checks_NNNN.sql up to that migration (nothing lost or rewritten, plus what its header promises),
#   4. 0038 and every later migration applied a second time (they claim to be re-runnable), with the same checks,
#   5. tests/upgrade/90_probes.sql: the upgraded data used through the new code (rolled back).
# Usage: PGHOST=/tmp PGPORT=5599 PGUSER=postgres scripts/upgrade-test.sh [dbname]
# A new migration needs no change here. To check what it promises for the seeded records, add tests/upgrade/checks_NNNN.sql
# (and an entry in upg.expected in the seed for a column it changes on purpose).
set -euo pipefail
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"
DB="${1:-obt_upgrade}"
FIRST_UPGRADE=38   # migrations up to 0037 are the starting point
cd "$(dirname "$0")/.."
psql_db() { psql -v ON_ERROR_STOP=1 -q -X -d "$DB" "$@"; }
num() { basename "$1" | cut -c1-4 | sed 's/^0*//'; }

psql -v ON_ERROR_STOP=1 -q -X -d postgres -c "drop database if exists ${DB};" -c "create database ${DB};"
psql_db -f local/0000_local_auth_shim.sql >/dev/null
later=()
for f in supabase/migrations/*.sql; do
  if [ "$(num "$f")" -lt "$FIRST_UPGRADE" ]; then psql_db -f "$f" >/dev/null; else later+=("$f"); fi
done
echo "applied migrations before $(printf %04d "$FIRST_UPGRADE") to ${DB}; ${#later[@]} to upgrade through"
psql_db -o /dev/null -f tests/upgrade/01_seed.sql -f tests/upgrade/02_helpers.sql

run_checks() { # run_checks <phase> <migration number>
  local args=(-c "select set_config('upg.phase', '$1', false)" -f tests/upgrade/checks_common.sql)
  for c in tests/upgrade/checks_*.sql; do
    [ "$(basename "$c")" = checks_common.sql ] && continue
    [ "$(num "${c#*checks_}")" -le "$2" ] && args+=(-f "$c")
  done
  psql_db -o /dev/null "${args[@]}"
}

for pass in first second; do
  for f in "${later[@]}"; do
    n="$(num "$f")"
    echo "[$pass] applying $f"
    psql_db -f "$f"
    run_checks "$pass pass, after $(basename "$f" | cut -c1-4)" "$n"
  done
done
last="$(num "${later[${#later[@]}-1]}")"
echo "probes on the upgraded data"
psql_db -o /dev/null -c "select set_config('upg.phase', 'probes', false)" -f tests/upgrade/90_probes.sql

failed="$(psql_db -At -c "select count(*) from upg.results where not passed")"
total="$(psql_db -At -c "select count(*) from upg.results")"
if [ "$failed" != "0" ]; then
  echo "UPGRADE TEST FAILED: $failed of $total checks"
  psql_db -At -F ' | ' -c "select phase, name, coalesce(detail, '') from upg.results where not passed order by phase, name"
  exit 1
fi
echo "upgrade test passed: $total checks"
