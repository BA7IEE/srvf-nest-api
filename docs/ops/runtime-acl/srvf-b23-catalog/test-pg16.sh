#!/usr/bin/env bash
set -euo pipefail
umask 077

here=$(cd -- "$(dirname -- "$0")" && pwd)
repo=$(git -C "$here" rev-parse --show-toplevel)
revision=34cd29a86296218d8ec201248111a2f9d2718b33
fingerprint=ee52835ca54d4043de033cc7cab2856326757a3d155c442062b08baad50d532a
candidate=$(git -C "$repo" rev-parse HEAD)
migration_image=${B23_PRISMA_IMAGE:-srvf-staging-tools:108feebb}
results=$(mktemp -d "${TMPDIR:-/tmp}/srvf-b23-fixture.XXXXXXXX")
container="srvf-b23-${results##*.}"
echo "Synthetic evidence: $results"
trap 'docker stop "$container" >/dev/null 2>&1 || true' EXIT

git -C "$repo" archive "$revision" prisma/migrations prisma/schema.prisma | tar -x -C "$results"
docker run --rm --pull never -d --name "$container" --network none \
    -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=b23_fixture postgres:16-alpine >/dev/null
db() {
    docker exec -i "$container" psql -XqAtw -v ON_ERROR_STOP=1 -d b23_fixture "$@"
}
for ((attempt=0; attempt<35; attempt++)); do
    if docker exec "$container" pg_isready -h 127.0.0.1 -d b23_fixture -U postgres >/dev/null; then break; fi
    sleep 1
done
test "$(db -U postgres -c 'show server_version_num')" = 160015
db -U postgres <<'SQL'
CREATE ROLE r5_boundary_caller_h7c6 NOLOGIN NOINHERIT;
CREATE ROLE r5_boundary_owner_h7c6 NOLOGIN NOINHERIT;
CREATE ROLE r5_human_queue_login_20261030_q1 NOLOGIN INHERIT;
CREATE ROLE r5_mat_writer_20261029_q1 NOLOGIN NOINHERIT;
CREATE ROLE r5_untrusted_caller_login_20261030_q1 NOLOGIN NOINHERIT;
GRANT r5_boundary_caller_h7c6 TO r5_human_queue_login_20261030_q1 WITH INHERIT TRUE;
GRANT r5_boundary_caller_h7c6 TO r5_untrusted_caller_login_20261030_q1 WITH INHERIT FALSE;
SQL
docker run --rm --pull never --platform linux/amd64 --network "container:$container" \
    -e DATABASE_URL=postgresql://postgres@127.0.0.1:5432/b23_fixture \
    -v "$results/prisma:/app/prisma:ro" "$migration_image" \
    /app/node_modules/.bin/prisma migrate deploy >"$results/migrate.log" 2>&1
echo 'PASS frozen Prisma deployment (160 migrations verified by the writer and reader)'

db -U postgres <<'SQL'
CREATE ROLE b23_maintenance LOGIN NOINHERIT;
CREATE ROLE b23_reader LOGIN NOINHERIT;
GRANT USAGE ON SCHEMA public TO b23_maintenance, b23_reader;
GRANT EXECUTE ON FUNCTION pg_control_system() TO b23_maintenance, b23_reader;
GRANT SELECT ON public.roles, public.role_permissions, public.permissions, public.role_bindings,
  public.organization_position_role_policies, public.audit_logs, public._prisma_migrations
  TO b23_maintenance, b23_reader;
GRANT INSERT, DELETE ON public.roles, public.role_permissions TO b23_maintenance;
GRANT INSERT ON public.audit_logs TO b23_maintenance;
INSERT INTO permissions(id,code,module,action,"resourceType","updatedAt")
SELECT 'fixture-permission-'||row_number() OVER(ORDER BY code), code,
       split_part(code,'.',1), split_part(code,'.',2), split_part(code,'.',3), now()
FROM unnest(ARRAY['attendance.read.sheet','attendance.approve.sheet','attendance.reject.sheet',
  'attendance.return.sheet','activity.settlement-first-review.record',
  'attendance.final-return.sheet','activity.settlement-final-review.record',
  'attendance.final-approve.sheet','attendance.final-reject.sheet','attendance.reopen.sheet',
  'unrelated.read.record']) AS codes(code);
INSERT INTO roles(id,code,"displayName","updatedAt")
VALUES ('fixture-unrelated-role','fixture-unrelated','Unrelated fixture role',now());
INSERT INTO role_permissions(id,"roleId","permissionId")
SELECT 'fixture-unrelated-link','fixture-unrelated-role',id
FROM permissions WHERE code='unrelated.read.record';
SQL

instance=$(db -U postgres -c 'select system_identifier from pg_control_system()')
writer_args=(-v "api_revision=$revision" -v "expected_system_identifier=$instance"
    -v expected_database=b23_fixture -v expected_operator=b23_maintenance
    -v "expected_migrations=$fingerprint" -v "artifact_commit=$candidate")
apply=srvf-b23-11111111-1111-1111-1111-111111111111
rollback=srvf-b23-22222222-2222-2222-2222-222222222222
probe=srvf-b23-33333333-3333-3333-3333-333333333333

db -U b23_maintenance "${writer_args[@]}" -v mode=capture < "$here/catalog.sql" > "$results/approved.json"
approved=$(cat "$results/approved.json")
db -U b23_maintenance "${writer_args[@]}" -v approved_before="$approved" < "$here/catalog.sql" > "$results/preflight.json"
cmp "$results/approved.json" "$results/preflight.json"
observe() {
    local operation=$1
    shift
    db -U b23_reader -v "approved_before=$approved" -v "operation_id=$operation" \
        -v expected_reader=b23_reader -v expected_lock_holder=postgres -v "artifact_commit=$candidate" \
        "$@" < "$here/inspect.sql"
}
write_catalog() {
    local operation=$1
    shift
    docker exec -i -e "PGAPPNAME=$operation" "$container" psql \
        -XqAtw -v ON_ERROR_STOP=1 -d b23_fixture -U postgres "${writer_args[@]}" \
        -v expected_lock_holder=postgres -v "approved_before=$approved" -v "operation_id=$operation" \
        "$@" < "${B23_FIXTURE_WRITE_SQL:-$here/catalog.sql}"
}
expect_refusal() {
    local name=$1 wanted=$2
    shift 2
    if write_catalog "$@" > "$results/$name.stdout" 2> "$results/$name.log"; then
        echo "FAIL unexpectedly committed: $name" >&2
        exit 1
    fi
    grep -F "$wanted" "$results/$name.log" >/dev/null
    test ! -s "$results/$name.stdout"
    echo "PASS refused $name"
}
same_outside() {
    diff -u <(jq -Sc .outside "$1") <(jq -Sc .outside "$2")
}
unchanged() {
    observe "$probe" > "$results/$1.json"
    jq -e '.disposition == "unchanged_no_journal"' "$results/$1.json" >/dev/null
    diff -u "$results/before.json" "$results/$1.json"
}
observe "$probe" > "$results/before.json"
jq -e '.disposition == "unchanged_no_journal"' "$results/before.json" >/dev/null

expect_refusal wrong_instance 'approved lock session or target identity' "$probe" -v mode=apply -v expected_system_identifier=0
expect_refusal wrong_database 'approved lock session or target identity' "$probe" -v mode=apply -v expected_database=other
expect_refusal wrong_holder 'approved lock session or target identity' "$probe" -v mode=apply -v expected_lock_holder=b23_reader
expect_refusal wrong_migrations 'deployed migrations have not matched' "$probe" -v mode=apply -v expected_migrations=bad
expect_refusal no_approval 'approval must contain' "$probe" -v mode=apply -v approved_before=
unchanged identity-refusals

db -U postgres -c "REVOKE INSERT ON audit_logs FROM b23_maintenance"
expect_refusal audit_failure 'permission denied for table audit_logs' "$probe" -v mode=apply
db -U postgres -c "GRANT INSERT ON audit_logs TO b23_maintenance"
unchanged audit-failure-atomic

soft_delete="INSERT INTO roles(id,code,\"displayName\",\"updatedAt\",\"deletedAt\") VALUES ('fixture-soft','attendance-first-reviewer','Historical role',clock_timestamp(),clock_timestamp())"
db -U postgres -c "$soft_delete"
observe "$probe" > "$results/soft-delete-before.json"
expect_refusal soft_deleted_role 'expected both standard roles to be absent' "$probe" -v mode=apply
observe "$probe" > "$results/soft-delete-after.json"
cmp "$results/soft-delete-before.json" "$results/soft-delete-after.json"
db -U postgres -c "DELETE FROM roles WHERE id='fixture-soft'"
unchanged soft-delete-clean

# Hold an ordinary writer lock and verify the candidate aborts without applying.
db -U postgres -c "BEGIN; LOCK TABLE public.roles IN ROW EXCLUSIVE MODE; SELECT pg_sleep(4.5); COMMIT" \
    > "$results/holder.log" &
holder=$!
for ((attempt=0; attempt<30; attempt++)); do
    locked=$(db -U postgres -c "select count(*) from pg_locks where relation='public.roles'::regclass and mode='RowExclusiveLock' and granted")
    if [[ $locked = 1 ]]; then break; fi
    sleep .1
done
test "$locked" = 1
expect_refusal concurrent_write 'lock timeout' "$probe" -v mode=apply
wait "$holder"
unchanged lock-refusal

docker exec -e "PGAPPNAME=$probe" "$container" psql -XqAtw -U postgres -d b23_fixture \
    -c 'SELECT pg_sleep(2)' > "$results/active-holder.log" &
holder=$!
for ((attempt=0; attempt<30; attempt++)); do
    observe "$probe" > "$results/active.json"
    if jq -e '.live_attempts == 1 and .disposition == "unknown"' "$results/active.json" >/dev/null; then break; fi
    sleep .05
done
jq -e '.live_attempts == 1 and .disposition == "unknown"' "$results/active.json" >/dev/null
wait "$holder"
unchanged stopped-operator
echo 'PASS independent reader detects an in-flight operation and withholds a verdict'

# Commit a deliberate fixture drift while the candidate waits for the read-set lock.
db -U postgres -c "BEGIN; UPDATE permissions SET description='fixture drift' WHERE code='attendance.read.sheet'; SELECT pg_sleep(2); COMMIT" \
    > "$results/drift-holder.log" &
holder=$!
for ((attempt=0; attempt<30; attempt++)); do
    locked=$(db -U postgres -c "select count(*) from pg_locks where relation='public.permissions'::regclass and mode='RowExclusiveLock' and granted")
    if [[ $locked = 1 ]]; then break; fi
    sleep .05
done
test "$locked" = 1
expect_refusal wait_then_drift 'current state is different from the approved preimage' "$probe" -v mode=apply
wait "$holder"
observe "$probe" > "$results/observed-drift.json"
jq -e '.disposition == "unknown" and .journal == [] and .state.roles == []' "$results/observed-drift.json" >/dev/null
db -U postgres -c "UPDATE permissions SET description=NULL WHERE code='attendance.read.sheet'"
unchanged drift-restored

# Hold the actual candidate immediately before COMMIT. A separate verifier
# must see unknown here, then take a new snapshot after the writer exits.
awk '/^COMMIT;$/ {print "SELECT pg_sleep(2) AS fixture_hold \\gset"} {print}' \
    "$here/catalog.sql" > "$results/apply-held-before-commit.sql"
B23_FIXTURE_WRITE_SQL="$results/apply-held-before-commit.sql" write_catalog "$apply" -v mode=apply > /dev/null &
writer=$!
for ((attempt=0; attempt<40; attempt++)); do
    sleeping=$(db -U postgres -c "SELECT count(*) FROM pg_stat_activity WHERE application_name='$apply' AND wait_event='PgSleep'")
    if [[ $sleeping = 1 ]]; then break; fi
    sleep .04
done
test "$sleeping" = 1
observe "$apply" > "$results/apply-before-commit.json"
jq -e '.disposition=="unknown" and .reason=="catalogue_write_in_progress"' "$results/apply-before-commit.json" >/dev/null
wait "$writer"
echo 'PASS verifier withheld a verdict while the actual writer was about to commit'
# The writer output is unavailable. Reopen an independent snapshot after it exits.
observe "$apply" > "$results/applied.json"
jq -e '.disposition == "apply_committed" and (.journal|length)==2 and (.state.roles|length)==2 and (.state.mappings|length)==11' \
    "$results/applied.json" >/dev/null
same_outside "$results/before.json" "$results/applied.json"
applied_receipt=$(cat "$results/applied.json")
echo 'PASS lost output recovery: independent read of two roles, eleven mappings and two committed audit entries'
expect_refusal duplicate_operation 'operation id is already present' "$apply" -v mode=apply
expect_refusal duplicate_apply 'expected both standard roles to be absent' "$probe" -v mode=apply
rollback_args=(-v mode=rollback -v "apply_operation_id=$apply" -v expected_reader=b23_reader
    -v "independent_apply_receipt=$applied_receipt")
refuse_rollback_unchanged() {
    local name=$1 message=$2
    shift 2
    observe "$apply" > "$results/$name-original-before.json"
    observe "$probe" > "$results/$name-attempt-before.json"
    expect_refusal "$name" "$message" "$probe" "${rollback_args[@]}" "$@"
    observe "$apply" > "$results/$name-original-after.json"
    observe "$probe" > "$results/$name-attempt-after.json"
    cmp "$results/$name-original-before.json" "$results/$name-original-after.json"
    cmp "$results/$name-attempt-before.json" "$results/$name-attempt-after.json"
    jq -e '.journal == []' "$results/$name-attempt-after.json" >/dev/null
}

refuse_rollback_unchanged missing_apply_receipt 'complete independent apply receipt required' -v independent_apply_receipt=
refuse_rollback_unchanged wrong_apply_operation 'complete independent apply receipt required' -v "apply_operation_id=$rollback"
refuse_rollback_unchanged wrong_reader 'complete independent apply receipt required' -v expected_reader=postgres
incomplete=$(jq -c 'del(.outside.bindings)' "$results/applied.json")
refuse_rollback_unchanged missing_outside_digest 'complete independent apply receipt required' -v "independent_apply_receipt=$incomplete"
malformed=$(jq -c '.outside.bindings="bad-digest"' "$results/applied.json")
refuse_rollback_unchanged malformed_outside_digest 'complete independent apply receipt required' -v "independent_apply_receipt=$malformed"
for field in other_roles other_mappings all_permissions bindings position_policies; do
    wrong_digest=$(jq -c --arg field "$field" '.outside[$field] |= ((if startswith("0") then "1" else "0" end) + .[1:])' "$results/applied.json")
    refuse_rollback_unchanged "forged_digest_$field" 'current outside scope differs' -v "independent_apply_receipt=$wrong_digest"
done

# Only an unrelated row changes: the independently signed target and the original audit remain exactly intact.
db -U postgres -c "UPDATE roles SET description='unrelated committed drift' WHERE id='fixture-unrelated-role'"
refuse_rollback_unchanged persisted_outside_drift 'current outside scope differs'
db -U postgres -c "UPDATE roles SET description=NULL WHERE id='fixture-unrelated-role'"
observe "$apply" > "$results/outside-restored.json"
cmp "$results/applied.json" "$results/outside-restored.json"
tampered=$(jq -c '.journal[0].context.extra.mappingIds=["fixture-wrong-mapping"]' "$results/applied.json")
refuse_rollback_unchanged tampered_input_audit 'original apply journal' -v "independent_apply_receipt=$tampered"

# Simulate corrupted durable data in this disposable fixture. Restore the
# original bytes before the successful rollback. Catalogue permissions stay restricted.
audit_id=$(jq -r '.journal[0].id' "$results/applied.json")
audit_context=$(jq -c '.journal[0].context' "$results/applied.json")
db -U postgres -v "fixture_id=$audit_id" <<'SQL'
SET session_replication_role = replica;
UPDATE audit_logs SET context=jsonb_set(context, '{extra,mappingIds}', '["fixture-wrong-mapping"]')
WHERE id=:'fixture_id';
SQL
observe "$apply" > "$results/tampered-persistent.json"
jq -e '.disposition=="unknown" and (.state.roles|length)==2' "$results/tampered-persistent.json" >/dev/null
refuse_rollback_unchanged tampered_persistent_audit 'original apply journal'
refuse_rollback_unchanged matching_tampered_audits 'original apply journal' -v "independent_apply_receipt=$tampered"
db -U postgres -v "fixture_id=$audit_id" -v "context=$audit_context" <<'SQL'
SET session_replication_role = replica;
UPDATE audit_logs SET context=:'context'::jsonb #- '{extra,transactionId}' WHERE id=:'fixture_id';
SQL
missing_transaction=$(jq -c 'del(.journal[0].context.extra.transactionId)' "$results/applied.json")
refuse_rollback_unchanged matching_missing_transaction 'original apply journal' -v "independent_apply_receipt=$missing_transaction"
jq -e '.disposition=="unknown"' "$results/matching_missing_transaction-original-before.json" >/dev/null
db -U postgres -v "fixture_id=$audit_id" -v "context=$audit_context" <<'SQL'
SET session_replication_role = replica;
UPDATE audit_logs SET context=:'context'::jsonb WHERE id=:'fixture_id';
SQL
observe "$apply" > "$results/persistent-restored.json"
cmp "$results/applied.json" "$results/persistent-restored.json"

set_old_timestamp=$(jq -r '.state.roles[] | select(.code=="attendance-first-reviewer") | .updatedAt' "$results/applied.json")
db -U postgres -c "UPDATE roles SET \"updatedAt\" = \"updatedAt\" + interval '1 second' WHERE code='attendance-first-reviewer'"
refuse_rollback_unchanged changed_postimage 'current state is different from the committed recovery receipt'
db -U postgres -v "previous=$set_old_timestamp" <<'SQL'
UPDATE roles SET "updatedAt"=:'previous'::timestamp WHERE code='attendance-first-reviewer';
SQL

db -U postgres <<'SQL'
INSERT INTO role_bindings(id,"principalType","roleId","scopeType","updatedAt")
SELECT 'fixture-binding','SYSTEM',id,'GLOBAL',now()
FROM roles WHERE code='attendance-first-reviewer';
SQL
refuse_rollback_unchanged existing_binding 'role metadata, mapping, binding or policy'
db -U postgres <<'SQL'
DELETE FROM role_bindings WHERE id='fixture-binding';
INSERT INTO organization_positions(id,code,name,"categoryCode","updatedAt")
VALUES ('fixture-position','fixture-position','Synthetic position',enum_first(NULL::"PositionCategory"),now());
INSERT INTO organization_position_role_policies(id,"positionId","roleId","updatedAt")
SELECT 'fixture-policy','fixture-position',id,now() FROM roles WHERE code='attendance-first-reviewer';
SQL
refuse_rollback_unchanged existing_policy 'role metadata, mapping, binding or policy'
db -U postgres <<'SQL'
DELETE FROM organization_position_role_policies WHERE id='fixture-policy';
DELETE FROM organization_positions WHERE id='fixture-position';
SQL

write_catalog "$rollback" "${rollback_args[@]}" > /dev/null
observe "$rollback" > "$results/rollback-unbound.json"
jq -e '.disposition=="unknown"' "$results/rollback-unbound.json" >/dev/null
observe "$rollback" -v "apply_operation_id=$probe" -v "independent_apply_receipt=$(cat "$results/applied.json")" \
    > "$results/rollback-wrong-original.json"
jq -e '.disposition=="unknown"' "$results/rollback-wrong-original.json" >/dev/null
observe "$rollback" -v "apply_operation_id=$apply" -v "independent_apply_receipt=$tampered" > "$results/rollback-tampered.json"
jq -e '.disposition=="unknown"' "$results/rollback-tampered.json" >/dev/null
observe "$rollback" -v "apply_operation_id=$apply" -v "independent_apply_receipt=$(cat "$results/applied.json")" \
    > "$results/rollback.json"
jq -e '.disposition=="rollback_committed" and (.journal|length)==2' "$results/rollback.json" >/dev/null
diff -u <(jq -Sc .journal "$results/applied.json") <(jq -Sc .original_apply_journal "$results/rollback.json")
echo 'PASS rollback verdict requires the authorized original operation and exact saved audit'
diff -u <(jq -Sc '.state,.outside' "$results/before.json") <(jq -Sc '.state,.outside' "$results/rollback.json")
observe "$apply" > "$results/preserved-apply-journal.json"
diff -u <(jq -Sc .journal "$results/applied.json") <(jq -Sc .journal "$results/preserved-apply-journal.json")
echo 'PASS exact rollback, unrelated state unchanged, apply journal retained'
