#!/usr/bin/env bash
# Apply all migrations to a fresh database and run the complete SQL regression suite.
set -euo pipefail
cd "$(dirname "$0")/.."
DB="${1:-obt_test}"
scripts/local-apply.sh "$DB" >/dev/null
for test_file in tests/rls_and_gates.sql tests/dec23_checks.sql tests/phase2_checks.sql tests/phase2b_checks.sql tests/checkout_checks.sql tests/recheck_pass_2a.sql tests/recheck_pass_2b.sql tests/astra_audit_checks.sql tests/codex_integrated_audit_checks.sql tests/codex_batch_b_checks.sql tests/loop3_codex_recheck_checks.sql tests/loop3b_gemini_regression_checks.sql tests/fable_audit_0037_checks.sql tests/fable_audit_0038_checks.sql tests/astra_audit_0039_checks.sql tests/audit_recommendations_0040_checks.sql tests/workspace_0041_checks.sql tests/permission_checks.sql; do
  echo "Running $test_file"
  psql -v ON_ERROR_STOP=1 -q -d "$DB" -f "$test_file"
done
# Existing records through the newest migrations (applied twice), then pairs of changes that arrive at the same moment.
# Both work on databases of their own and drop them.
scripts/upgrade-test.sh "${DB}_upgrade"
psql -v ON_ERROR_STOP=1 -q -X -d postgres -c "drop database if exists ${DB}_upgrade;"
scripts/concurrency-test.sh "$DB"
