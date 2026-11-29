#!/usr/bin/env bash
# Must only run in the private cluster created by run_account_count.sh.
set -euo pipefail
if [[ -z ${REPAIR_ACCOUNT_TEST_DIR:-} || ${PGHOST:-} != "$REPAIR_ACCOUNT_TEST_DIR/socket" || ! -f "$REPAIR_ACCOUNT_TEST_DIR/data/PG_VERSION" || ! -S "$PGHOST/.s.PGSQL.${PGPORT:-}" ]]; then
  echo 'Refusing to run outside the disposable account test cluster.' >&2; exit 1
fi
TMP=$(mktemp -d "${TMPDIR:-/tmp}/repair-account-race.XXXXXXXX")
a_pid=''; b_pid=''
cleanup() { [[ -z "$a_pid" ]] || kill "$a_pid" 2>/dev/null || true; [[ -z "$b_pid" ]] || kill "$b_pid" 2>/dev/null || true; rm -rf "$TMP"; }
trap cleanup EXIT
sql() { psql -XqAt -v ON_ERROR_STOP=1 -c "$1"; }
wait_for() {
  local app="$1" cond="$2"
  for _ in $(seq 1 120); do
    [[ $(sql "select count(*) from pg_stat_activity where application_name='$app' and $cond") == 1 ]] && return
    sleep .05
  done
  echo "FAIL: $app did not reach $cond" >&2; return 1
}
expect_failure() {
  local pid="$1" file="$2" label="$3"
  if wait "$pid"; then cat "$file" >&2; echo "FAIL: $label unexpectedly succeeded" >&2; exit 1; fi
  if ! grep -Eiq 'could not serialize|pairing changed|account unavailable|invalid or expired|foreign key' "$file"; then
    cat "$file" >&2; echo "FAIL: unexpected $label error" >&2; exit 1
  fi
  echo "ok - $label safely fails or retries"
}
a=00000000-0000-0000-0000-000000000301
b=00000000-0000-0000-0000-000000000302
c=00000000-0000-0000-0000-000000000303
d=00000000-0000-0000-0000-000000000304
e=00000000-0000-0000-0000-000000000305
f=00000000-0000-0000-0000-000000000306
g=00000000-0000-0000-0000-000000000307
sql "insert into auth.users(id) values ('$a'),('$b'),('$c'),('$d'),('$e'),('$f'),('$g')"
invite() { sql "set request.jwt.claim.sub='$1'; set role authenticated; select public.create_pair_invite()"; }
code=$(invite "$a")
# Prepare holds both the user lock and version write; the stale RR invitation
# acceptor must not create a pair after the marker commits.
PGAPPNAME=repair_delete_wins psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local statement_timeout='10s'; select public.prepare_account_deletion('$a'); select pg_sleep(2); commit" >"$TMP/a" 2>&1 & a_pid=$!
wait_for repair_delete_wins "wait_event='PgSleep'"
PGAPPNAME=repair_accept_loses psql -XqAt -v ON_ERROR_STOP=1 -c "begin isolation level repeatable read; set local statement_timeout='10s'; set local request.jwt.claim.sub='$b'; set local role authenticated; select public.accept_pair_invite('$code'); commit" >"$TMP/b" 2>&1 & b_pid=$!
wait_for repair_accept_loses "wait_event_type='Lock'"
wait "$a_pid" || { cat "$TMP/a" >&2; exit 1; }; a_pid=''
expect_failure "$b_pid" "$TMP/b" 'pair acceptance racing prepared deletion'; b_pid=''
[[ $(sql "select count(*) from public.active_couple_members where user_id in ('$a','$b')") == 0 ]] || { echo 'FAIL: deleted user paired' >&2; exit 1; }

# When acceptance wins, preparation starts with the old unpaired snapshot and
# must retry rather than leave the survivor's active membership behind.
code=$(invite "$c")
PGAPPNAME=repair_accept_wins psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local statement_timeout='10s'; set local request.jwt.claim.sub='$d'; set local role authenticated; select public.accept_pair_invite('$code'); select pg_sleep(2); commit" >"$TMP/c" 2>&1 & a_pid=$!
wait_for repair_accept_wins "wait_event='PgSleep'"
PGAPPNAME=repair_delete_loses psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local statement_timeout='10s'; select public.prepare_account_deletion('$c'); commit" >"$TMP/d" 2>&1 & b_pid=$!
wait_for repair_delete_loses "wait_event_type='Lock'"
wait "$a_pid" || { cat "$TMP/c" >&2; exit 1; }; a_pid=''
expect_failure "$b_pid" "$TMP/d" 'deletion racing successful pairing'; b_pid=''
sql "select public.prepare_account_deletion('$c')" >/dev/null
[[ $(sql "select count(*) from public.active_couple_members where user_id in ('$c','$d')") == 0 ]] || { echo 'FAIL: survivor trapped after deletion retry' >&2; exit 1; }

# A stale REPEATABLE READ snapshot cannot read the pre-withdrawal count after
# withdrawal commits: the version-row write forces serialization failure.
code=$(invite "$e")
pair=$(sql "set request.jwt.claim.sub='$f'; set role authenticated; select public.accept_pair_invite('$code')")
sql "set request.jwt.claim.sub='$e'; set role authenticated; select public.share_completed_count(42, '$pair')" >/dev/null
PGAPPNAME=repair_withdraw_wins psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local statement_timeout='10s'; set local request.jwt.claim.sub='$e'; set local role authenticated; select public.withdraw_completed_count('$pair'); select pg_sleep(2); commit" >"$TMP/e" 2>&1 & a_pid=$!
wait_for repair_withdraw_wins "wait_event='PgSleep'"
PGAPPNAME=repair_read_loses psql -XqAt -v ON_ERROR_STOP=1 -c "begin isolation level repeatable read; set local statement_timeout='10s'; set local request.jwt.claim.sub='$f'; set local role authenticated; select * from public.couple_completed_counts(); commit" >"$TMP/f" 2>&1 & b_pid=$!
wait_for repair_read_loses "wait_event_type='Lock'"
wait "$a_pid" || { cat "$TMP/e" >&2; exit 1; }; a_pid=''
expect_failure "$b_pid" "$TMP/f" 'stale aggregate read racing withdrawal'; b_pid=''
[[ $(sql "set request.jwt.claim.sub='$f'; set role authenticated; select count(*) from public.couple_completed_counts()") == 0 ]] || { echo 'FAIL: withdrawn count still visible' >&2; exit 1; }
# Each stale request starts while a transaction has unlinked e/f and re-paired
# e/g but not committed. It sees the old pair, waits on the SAME locks, and
# must never mutate the new pair after the transaction commits. Exercise both
# READ COMMITTED and stale REPEATABLE READ snapshots for all three operations.
for isolation in 'read committed' 'repeatable read'; do
  for operation in share withdraw unlink; do
    current=$(sql "set request.jwt.claim.sub='$e'; set role authenticated; select public.my_couple_id()")
    [[ -z "$current" ]] || sql "set request.jwt.claim.sub='$e'; set role authenticated; select public.unlink_couple('$current')" >/dev/null
    code=$(invite "$e")
    old=$(sql "set request.jwt.claim.sub='$f'; set role authenticated; select public.accept_pair_invite('$code')")
    PGAPPNAME=repair_repair_wins psql -XqAt -v ON_ERROR_STOP=1 >"$TMP/winner" 2>&1 <<SQL &
begin;
set local statement_timeout='10s';
set local request.jwt.claim.sub='$e'; set local role authenticated;
select public.unlink_couple('$old');
select public.create_pair_invite() as invite_code \gset
set local request.jwt.claim.sub='$g';
select public.accept_pair_invite(:'invite_code') as new_pair \gset
select public.share_completed_count(70, :'new_pair');
set local request.jwt.claim.sub='$e';
select public.share_completed_count(60, :'new_pair');
select pg_sleep(2);
commit;
SQL
    a_pid=$!
    wait_for repair_repair_wins "wait_event='PgSleep'"
    case "$operation" in
      share) mutation="select public.share_completed_count(999, '$old')" ;;
      withdraw) mutation="select public.withdraw_completed_count('$old')" ;;
      unlink) mutation="select public.unlink_couple('$old')" ;;
    esac
    PGAPPNAME=repair_stale_loses psql -XqAt -v ON_ERROR_STOP=1 -c "begin isolation level $isolation; set local statement_timeout='10s'; set local request.jwt.claim.sub='$e'; set local role authenticated; $mutation; commit" >"$TMP/loser" 2>&1 & b_pid=$!
    wait_for repair_stale_loses "wait_event_type='Lock'"
    wait "$a_pid" || { cat "$TMP/winner" >&2; exit 1; }; a_pid=''
    expect_failure "$b_pid" "$TMP/loser" "stale $operation racing re-pair ($isolation)"; b_pid=''
    [[ $(sql "select count(*) from public.active_couple_members where user_id in ('$e','$g') and couple_id=(select couple_id from public.active_couple_members where user_id='$e')") == 2 ]] || { echo 'FAIL: new pair changed' >&2; exit 1; }
    [[ $(sql "set request.jwt.claim.sub='$e'; set role authenticated; select count(*)::text || ':' || sum(completed_count)::text from public.couple_completed_counts()") == '2:130' ]] || { echo 'FAIL: new shares changed' >&2; exit 1; }
  done
done

# In the opposite ordering the reviewed share is allowed to commit for the old
# pair, while unlink and re-pair wait. It must not follow into the new pair.
old=$(sql "set request.jwt.claim.sub='$e'; set role authenticated; select public.my_couple_id()")
PGAPPNAME=repair_share_wins psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local statement_timeout='10s'; set local request.jwt.claim.sub='$e'; set local role authenticated; select public.share_completed_count(55, '$old'); select pg_sleep(2); commit" >"$TMP/share-wins" 2>&1 & a_pid=$!
wait_for repair_share_wins "wait_event='PgSleep'"
PGAPPNAME=repair_transition_waits psql -XqAt -v ON_ERROR_STOP=1 >"$TMP/transition" 2>&1 <<SQL &
begin;
set local statement_timeout='10s';
set local request.jwt.claim.sub='$e'; set local role authenticated;
select public.unlink_couple('$old');
select public.create_pair_invite() as invite_code \gset
set local request.jwt.claim.sub='$f';
select public.accept_pair_invite(:'invite_code');
commit;
SQL
b_pid=$!
wait_for repair_transition_waits "wait_event_type='Lock'"
wait "$a_pid" || { cat "$TMP/share-wins" >&2; exit 1; }; a_pid=''
wait "$b_pid" || { cat "$TMP/transition" >&2; exit 1; }; b_pid=''
[[ $(sql "set request.jwt.claim.sub='$e'; set role authenticated; select count(*) from public.couple_completed_counts()") == 0 ]] || { echo 'FAIL: old share followed into new pair' >&2; exit 1; }
echo 'ok - share completes before re-pair without carrying consent forward'
echo 'Account/count concurrency tests passed.'
