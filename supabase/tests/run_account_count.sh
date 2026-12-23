#!/usr/bin/env bash
# New, independent test runner. Never connects to an existing database.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v initdb >/dev/null 2>&1 && command -v pg_config >/dev/null 2>&1; then
  PATH="$(pg_config --bindir):$PATH"
fi
export PATH
for program in initdb pg_ctl psql createdb node; do
  command -v "$program" >/dev/null 2>&1 || { echo "Missing $program" >&2; exit 1; }
done
[[ $(id -u) -ne 0 ]] || { echo 'Run as an unprivileged user.' >&2; exit 1; }
unset DATABASE_URL PGHOSTADDR PGSERVICE PGSERVICEFILE PGDATABASE PGPASSWORD PGOPTIONS PGPASSFILE PGSSLMODE PGREQUIREAUTH || true
TMPDIR_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/repair-account-test.XXXXXXXX")
mkdir "$TMPDIR_ROOT/socket"
export REPAIR_ACCOUNT_TEST_DIR="$TMPDIR_ROOT" PGHOST="$TMPDIR_ROOT/socket" PGPORT=55433 PGUSER="$(id -un)"
cleanup() {
  pg_ctl -D "$TMPDIR_ROOT/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$TMPDIR_ROOT"
}
trap cleanup EXIT
initdb -D "$TMPDIR_ROOT/data" --auth=trust --no-instructions >/dev/null
pg_ctl -D "$TMPDIR_ROOT/data" -l "$TMPDIR_ROOT/server.log" -o "-F -c listen_addresses='' -k $PGHOST -p $PGPORT" -w start >/dev/null
createdb --no-password repair_account_test
export PGDATABASE=repair_account_test
psql -Xq -v ON_ERROR_STOP=1 -f tests/auth_stub.sql
for f in migrations/*.sql; do psql -Xq -v ON_ERROR_STOP=1 -f "$f"; done
psql -Xq -v ON_ERROR_STOP=1 -f tests/account_count_test.sql
bash tests/account_count_concurrency.sh
node --test tests/delete_account_handler.test.mjs
echo 'All independent account/count tests passed.'
