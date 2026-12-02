#!/usr/bin/env bash
set -euo pipefail
kit=$(cd "$(dirname "$0")" && pwd)
image=${1:-postgres:16-alpine}
temp=$(mktemp -d)
pg="srvf-b23-catalog-review-$(date +%s)-$$"
cleanup() {
  docker stop -t 5 "$pg" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker run --pull never --rm -d --network none --memory 384m --cpus 1 \
  --name "$pg" --env POSTGRES_HOST_AUTH_METHOD=trust "$image" >/dev/null
for try in {1..15}; do
  if docker exec "$pg" pg_isready -U postgres -d postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
run() { docker exec -i "$pg" psql -XqAt -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
run <<'SQL'
CREATE TABLE roles (id text PRIMARY KEY, code text UNIQUE NOT NULL, "displayName" text NOT NULL, description text, "deletedAt" timestamp, "createdAt" timestamp NOT NULL, "updatedAt" timestamp NOT NULL,"permissionRevision" integer NOT NULL DEFAULT 0);
CREATE TABLE permissions (id text PRIMARY KEY, code text UNIQUE NOT NULL, description text);
CREATE TABLE role_permissions (id text PRIMARY KEY, "roleId" text NOT NULL REFERENCES roles(id) ON DELETE CASCADE, "permissionId" text NOT NULL REFERENCES permissions(id), "createdAt" timestamp NOT NULL, UNIQUE ("roleId","permissionId"));
CREATE TABLE role_bindings ("roleId" text NOT NULL REFERENCES roles(id) ON DELETE RESTRICT);
CREATE TABLE organization_position_role_policies ("roleId" text NOT NULL REFERENCES roles(id) ON DELETE RESTRICT);
INSERT INTO permissions SELECT 'fixture-'||row_number() OVER (), code, 'fixture'
FROM unnest(ARRAY['attendance.read.sheet','attendance.approve.sheet','attendance.reject.sheet',
  'attendance.return.sheet','activity.settlement-first-review.record','attendance.final-approve.sheet',
  'attendance.final-reject.sheet','attendance.reopen.sheet','attendance.final-return.sheet',
  'activity.settlement-final-review.record','unrelated.read.record']) AS codes(code);
INSERT INTO roles VALUES ('unrelated','unrelated-role','合成其他角色',NULL,NULL,now(),now(),0);
INSERT INTO role_permissions SELECT 'unrelated', 'unrelated', id, now()
  FROM permissions WHERE code='unrelated.read.record';
SQL
system_id=$(run -c "select system_identifier from pg_control_system()")
b23() {
  run -v api_revision=34cd29a86296218d8ec201248111a2f9d2718b33 \
    -v expected_system_identifier="$system_id" -v expected_database=postgres \
    -v expected_operator=postgres "$@" < "$kit/catalog.sql"
}
reject() {
  local label=$1 expect=$2
  shift 2
  local result=0
  b23 "$@" > "$temp/reject-$label.out" 2> "$temp/reject-$label.log" || result=$?
  [[ $result == 3 && ! -s "$temp/reject-$label.out" ]]
  grep -Fq "$expect" "$temp/reject-$label.log"
  printf '%s rejected as expected\n' "$label"
}
count() { [[ $(run -c "$1") == "$2" ]]; }
approved="$temp/before.json"
after="$temp/after.json"
before_unrelated=$(run -c "select to_jsonb(r) from roles r where id='unrelated'")
b23 -v mode=capture > "$approved"
before=$(cat "$approved")
b23 -v approved_before="$before" > "$temp/preflight.json"
cmp "$approved" "$temp/preflight.json"
count 'select count(*) from roles' 1
reject identity 'independent system identifier does not match' -v mode=apply -v approved_before="$before" -v expected_system_identifier=1
reject database 'unsupported mode or target identity' -v mode=apply -v approved_before="$before" -v expected_database=wrong
reject operator 'unsupported mode or target identity' -v mode=apply -v approved_before="$before" -v expected_operator=wrong
reject no_preimage 'approval must contain the original empty role preimage' -v mode=apply
run -c "update permissions set description='drift' where code='attendance.read.sheet'"
reject stale_preimage 'different from the approved preimage' -v mode=apply -v approved_before="$before"
run -c "update permissions set description='fixture' where code='attendance.read.sheet'"
b23 -v mode=apply -v approved_before="$before" > "$after"
after_json=$(cat "$after")
count 'select count(*) from roles' 3
count 'select count(*) from role_permissions' 12
count 'select count(*) from role_bindings' 0
reject duplicate 'expected both standard roles to be absent' -v mode=apply -v approved_before="$before"
run -c "insert into role_bindings select id from roles where code='attendance-first-reviewer'"
reject downstream_reference 'outside the recovery scope' -v mode=rollback -v approved_before="$before" -v committed_after="$after_json"
run -c 'delete from role_bindings'
run -c "update roles set \"displayName\"='drift' where code='attendance-first-reviewer'"
reject stale_postimage 'outside the recovery scope' -v mode=rollback -v approved_before="$before" -v committed_after="$after_json"
run -c "update roles set \"displayName\"='考勤一审员' where code='attendance-first-reviewer'"
b23 -v mode=rollback -v approved_before="$before" -v committed_after="$after_json" > "$temp/rollback.json"
cmp "$approved" "$temp/rollback.json"
count 'select count(*) from roles' 1
count 'select count(*) from role_permissions' 1
count "select to_jsonb(r) from roles r where id='unrelated'" "$before_unrelated"
run -c "delete from permissions where code='attendance.final-return.sheet'"
reject missing_permission 'a required standard permission is absent' -v mode=apply -v approved_before="$before"
count 'select count(*) from roles' 1
printf 'PG%s capture, preflight, apply, exact rollback and unrelated row passed\n' "$(run -c 'show server_version')"
