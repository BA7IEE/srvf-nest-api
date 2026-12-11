#!/usr/bin/env bash
set -euo pipefail
umask 077

[[ $# == 2 && $1 == /* && $2 == /* ]] || {
  echo "Usage: bash $0 /absolute/pg16/bin /short/private/scratch" >&2
  exit 64
}
pg=$1
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "$2/b25.XXXXXX")
echo "Evidence directory: $work"
mkdir -m 700 "$work"/{a,b}
export LC_ALL=C

pg_run() {
  local command=$1
  shift
  env -i PATH="$pg:/usr/bin:/bin" LC_ALL=C HOME="$work" TMPDIR="$work" "$pg/$command" "$@"
}
stop() {
  local rc=$? dir
  for dir in "$work/a" "$work/b"; do
    if [[ -f $dir/data/postmaster.pid ]]; then
      pg_run pg_ctl -D "$dir/data" -m fast -w stop || rc=1
    fi
  done
  exit "$rc"
}
trap stop EXIT

start() {
  local dir=$1 cluster_name=${2-}
  pg_run initdb -D "$dir/data" -U b25_setup -E UTF8 --no-locale --auth-local=trust --auth-host=reject
  # Paths arrive from CI or the authorized synthetic runner; disallow shell metacharacters.
  [[ $dir =~ ^/[a-zA-Z0-9_./-]+$ ]]
  [[ ${#dir} -lt 81 ]] || { echo "Scratch path too long for a private Unix socket" >&2; exit 64; }
  pg_run pg_ctl -D "$dir/data" -l "$dir/server.log" \
    -o "-h '' -k $dir -p 55499 -c cluster_name=$cluster_name -c log_error_verbosity=verbose" -w start
  pg_run createdb -h "$dir" -p 55499 -U b25_setup b25_synthetic
}

socket="$work/a"
login=b25_setup
sql() {
  pg_run psql -X -Atq -v ON_ERROR_STOP=1 -h "$socket" -p 55499 -d b25_synthetic -U "$login" "$@"
}
setup() { sql -f "$here/test-fixture.sql"; }
revision=34cd29a86296218d8ec201248111a2f9d2718b33
before=''
system_id=''
control_system_id() {
  pg_run pg_controldata "$1/data" | awk '/^Database system identifier:/ { print $NF }'
}
ops() {
  sql -v api_revision="$revision" -v base_role=srv92_other -v approved_before="$before" \
    -v expected_system_identifier="$system_id" -v expected_database=b25_synthetic \
    "$@" -f "$here/b25.sql"
}
deny() {
  local label=$1 pattern=$2
  shift 2
  if "$@" > "$work/$label.stdout" 2> "$work/$label.stderr"; then
    echo "Unexpected success: $label" >&2
    exit 1
  fi
  if ! grep -qF "$pattern" "$work/$label.stderr"; then
    cat "$work/$label.stderr" >&2
    exit 1
  fi
  echo "PASS $label"
}
data_snapshot() {
  sql -c 'SELECT row_to_json(f) FROM public."RegistrationFormField" f ORDER BY id'
}
acl_snapshot() {
  sql <<'SQL'
SELECT relacl::text FROM pg_class WHERE oid = 'public."RegistrationFormField"'::regclass;
SELECT attnum, attacl::text FROM pg_attribute
WHERE attrelid = 'public."RegistrationFormField"'::regclass AND attnum > 0 ORDER BY attnum;
SQL
}
deny_login_defaults() {
  local mode=$1 scope label
  for scope in 'ROLE srvf_activity_draft' 'ROLE srvf_activity_draft IN DATABASE b25_synthetic' \
               'DATABASE b25_synthetic' 'ROLE srv92_other' 'ROLE b25_setup'; do
    label="${mode}-defaults-${scope// /-}"
    sql -c "ALTER $scope SET statement_timeout = '19s'"
    deny "$label" 'unsupported login defaults' ops -v mode="$mode"
    acl_snapshot | cmp "$work/$mode-acl-before-drift.txt" -
    sql -c "ALTER $scope RESET statement_timeout"
  done
  echo "PASS $mode rejects login-default drift without changing raw table or column ACL"
}
draft_read() {
  printf '%s\n' '
    SELECT f.id, f."typeCode", f."fieldCode"
    FROM public."Activity" a
    JOIN public."RegistrationFormVersion" v ON v."activityId" = a.id
    JOIN public."RegistrationFormField" f ON f."formVersionId" = v.id
    WHERE a."deletedAt" IS NULL AND a."initiatorMemberId" = :'\''owner'\'';' |
    login=srvf_activity_draft sql -v owner="$1"
}

version=$(pg_run postgres -V)
echo "$version"
[[ $version == 'postgres (PostgreSQL) 16.'* ]]
start "$work/a"
system_id=$(control_system_id "$work/a")
[[ -n $system_id ]]
setup
data_snapshot > "$work/data-before.json"
[[ $(sql -c "SELECT current_setting('listen_addresses'), inet_server_addr() IS NULL") == '|t' ]]
deny draft-before 'permission denied for table RegistrationFormField' draft_read synthetic-owner
[[ -z $(sql -c "SELECT current_setting('cluster_name')") ]]
deny missing-system-id 'independent system identifier and database are required' \
  ops -v mode=capture -v expected_system_identifier=
deny missing-database 'independent system identifier and database are required' \
  ops -v mode=capture -v expected_database=
deny incorrect-system-id 'independently approved instance' \
  ops -v mode=capture -v expected_system_identifier=1
before=$(ops -v mode=capture)
echo 'PASS unnamed PG16 cluster confirmed from independent pg_controldata'
printf '%s\n' "$before" > "$work/approved-fixture-before.json"
[[ $(ops) == "$before" ]]
[[ $(ops -v mode=capture) == "$before" ]]
echo 'PASS default preflight is read-only; exact preimage unchanged'
acl_snapshot > "$work/apply-acl-before-drift.txt"
deny_login_defaults apply
deny wrong-revision 'unsupported action' ops -v mode=apply -v api_revision=wrong
deny wrong-base 'draft role is not an isolated login' ops -v mode=apply -v base_role=srvf_activity_draft
sql -c 'ALTER ROLE srvf_activity_draft INHERIT'
deny wrong-role-attributes 'draft role is not an isolated login' ops -v mode=apply
sql -c 'ALTER ROLE srvf_activity_draft NOINHERIT'
sql -c 'ALTER TABLE public."RegistrationFormField" ALTER COLUMN label DROP NOT NULL'
deny changed-column 'exact preimage mismatch' ops -v mode=apply
sql -c 'ALTER TABLE public."RegistrationFormField" ALTER COLUMN label SET NOT NULL'
sql -c 'GRANT SELECT (label) ON public."RegistrationFormField" TO srvf_activity_draft'
deny existing-select 'existing SELECT' ops -v mode=apply
deny partial-rollback 'exact postimage mismatch' ops -v mode=rollback
[[ $(login=srvf_activity_draft sql -c 'SELECT label FROM public."RegistrationFormField"') == 'Synthetic attachment' ]]
sql -c 'REVOKE SELECT (label) ON public."RegistrationFormField" FROM srvf_activity_draft'
[[ $(ops) == "$before" ]]

start "$work/b" b25_named
socket="$work/b" setup
other_system_id=$(control_system_id "$work/b")
[[ -n $other_system_id && $other_system_id != "$system_id" ]]
socket="$work/b" ops -v mode=capture -v expected_system_identifier="$other_system_id" >/dev/null
socket="$work/b" deny wrong-instance-preflight 'independently approved instance' ops
socket="$work/b" deny wrong-instance 'independently approved instance' ops -v mode=apply
socket="$work/b" deny wrong-instance-rollback 'independently approved instance' ops -v mode=rollback
socket="$work/b" deny foreign-approved-preimage 'approved instance, version' \
  ops -v mode=apply -v expected_system_identifier="$other_system_id"
socket="$work/b" deny wrong-instance-unchanged 'permission denied' draft_read synthetic-owner
pg_run createdb -h "$socket" -p 55499 -U b25_setup -T b25_synthetic b25_wrongdb
deny wrong-database 'independently approved instance' ops -d b25_wrongdb -v mode=apply
deny wrong-database-rollback 'independently approved instance' ops -d b25_wrongdb -v mode=rollback

ops -v mode=apply > "$work/committed-after.json"
deny repeat-apply 'existing SELECT' ops -v mode=apply
deny default-after-apply 'existing SELECT' ops
[[ $(draft_read synthetic-owner) == 'field-srv92|file|attachment' ]]
[[ -z $(draft_read synthetic-other) ]]
[[ $(login=srvf_activity_draft sql -c 'SELECT current_user = session_user, session_user') == 't|srvf_activity_draft' ]]
login=srv92_other deny base-still-denied 'permission denied' sql \
  -c 'SELECT label FROM public."RegistrationFormField"'
login=srvf_activity_draft deny timestamp-denied 'permission denied' sql \
  -c 'SELECT "createdAt", "updatedAt" FROM public."RegistrationFormField"'
login=srvf_activity_draft deny write-denied 'permission denied' sql \
  -c 'UPDATE public."RegistrationFormField" SET label = label'
sql -c '
  SELECT attname FROM pg_attribute
  WHERE attrelid = '\''public."RegistrationFormField"'\''::regclass AND attnum > 0
    AND has_column_privilege('\''srvf_activity_draft'\'', attrelid, attnum, '\''SELECT'\'')
  ORDER BY attname COLLATE "C";' > "$work/actual-acl.txt"
diff -u "$here/test-expected-acl.txt" "$work/actual-acl.txt"
echo 'PASS 21 exact effective columns; own field readback and isolation negatives'

acl_snapshot > "$work/rollback-acl-before-drift.txt"
deny_login_defaults rollback
sql -c 'GRANT SELECT ("updatedAt") ON public."RegistrationFormField" TO b25_audit'
deny changed-postimage 'exact postimage mismatch' ops -v mode=rollback
[[ $(draft_read synthetic-owner) == 'field-srv92|file|attachment' ]]
sql -c 'REVOKE SELECT ("updatedAt") ON public."RegistrationFormField" FROM b25_audit'
ops -v mode=rollback > "$work/committed-rollback.json"
cmp "$work/approved-fixture-before.json" "$work/committed-rollback.json"
[[ $(ops) == "$before" ]]
deny repeat-rollback 'exact postimage mismatch' ops -v mode=rollback
deny draft-reverted 'permission denied for table RegistrationFormField' draft_read synthetic-owner
data_snapshot > "$work/data-after.json"
cmp "$work/data-before.json" "$work/data-after.json"
grep -m 1 -E '42501: +permission denied for table RegistrationFormField' "$work/a/server.log"
echo 'PASS exact rollback, raw ACL and synthetic data unchanged'
