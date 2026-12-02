\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL statement_timeout = '15s';

SELECT set_config('b23_reader.before', :'approved_before', true),
       set_config('b23_reader.operation', :'operation_id', true),
       set_config('b23_reader.login', :'expected_reader', true),
       set_config('b23_reader.candidate', :'artifact_commit', true),
       set_config('b23_reader.lock_holder', :'expected_lock_holder', true) \gset

DO $verify$
DECLARE
  approved jsonb := current_setting('b23_reader.before')::jsonb;
  target jsonb := approved->'identity';
  operation_id text := current_setting('b23_reader.operation');
  artifact text := current_setting('b23_reader.candidate');
  system_id text;
  migration_digest text;
  migrate_count integer;
  relation_identity jsonb;
  relation_names constant text[] := ARRAY['roles', 'role_permissions', 'permissions',
    'role_bindings', 'organization_position_role_policies', 'audit_logs', '_prisma_migrations'];
  target_codes constant text[] := ARRAY['attendance-first-reviewer','attendance-final-reviewer'];
  state jsonb;
  journal jsonb;
  outside_scope jsonb;
  attempt_sessions integer;
  before_digest text;
  state_digest text;
  disposition text := 'unknown';
BEGIN
  IF current_user <> session_user OR current_user = target->>'operator'
     OR current_user <> current_setting('b23_reader.login')
     OR operation_id !~ '^srvf-b23-[0-9a-f-]{36}$' OR artifact !~ '^[0-9a-f]{40}$'
     OR pg_is_in_recovery()
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname = session_user
            AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls))
     OR EXISTS (SELECT FROM unnest(relation_names) n
       WHERE has_table_privilege(session_user, ('public.' || quote_ident(n)),
                                 'INSERT,UPDATE,DELETE,TRUNCATE')) THEN
    RAISE EXCEPTION 'B23: separate read-only verification identity required';
  END IF;

  SELECT system_identifier::text INTO STRICT system_id FROM pg_control_system();
  SELECT count(*), encode(sha256(convert_to(
      string_agg(migration_name || ':' || checksum, E'\n' ORDER BY migration_name),
      'UTF8')), 'hex')
    INTO migrate_count, migration_digest
    FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
  SELECT jsonb_object_agg(c.relname, jsonb_build_object('oid', c.oid, 'owner', c.relowner))
    INTO relation_identity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relname = ANY(relation_names);

  IF system_id IS DISTINCT FROM target->>'system_identifier'
     OR current_database() IS DISTINCT FROM target->>'database'
     OR NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database()
        AND oid::text=target->>'database_oid' AND datdba::text=target->>'database_owner')
     OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname=target->>'operator'
        AND oid::text=target->>'operator_oid')
     OR current_setting('server_version_num') IS DISTINCT FROM target->>'server_version'
     OR current_setting('port') IS DISTINCT FROM target->>'port'
     OR coalesce(to_jsonb(inet_server_addr()),'null') IS DISTINCT FROM target->'server_address'
     OR current_setting('cluster_name') IS DISTINCT FROM target->>'cluster_name'
     OR relation_identity IS DISTINCT FROM target->'tables'
     OR migrate_count <> 160 OR migration_digest IS DISTINCT FROM target->>'migration_fingerprint'
     OR EXISTS (SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) THEN
    RAISE EXCEPTION 'B23: verifier connection does not match the approved target';
  END IF;

  -- Read actual persistent rows without using the writing command or its output.
  WITH selected AS (SELECT r.* FROM public.roles r WHERE r.code=ANY(target_codes)),
  permissions AS (
    SELECT p.* FROM public.permissions p
    JOIN jsonb_array_elements(approved->'permissions') expected ON expected->>'code'=p.code
  ),
  mappings AS (SELECT m.* FROM public.role_permissions m JOIN selected r ON m."roleId"=r.id)
  SELECT jsonb_build_object('identity', target,
           'permissions', coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.code) FROM permissions p),'[]'),
           'roles', coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.code) FROM selected r),'[]'),
           'mappings', coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY m."roleId",m."permissionId") FROM mappings m),'[]'),
           'bindings', (SELECT count(*) FROM public.role_bindings b JOIN selected r ON b."roleId"=r.id),
           'position_policies', (SELECT count(*) FROM public.organization_position_role_policies p
                                 JOIN selected r ON p."roleId"=r.id))
    INTO STRICT state;

  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a."resourceId"), '[]')
    INTO journal FROM public.audit_logs a WHERE a.context->>'requestId'=operation_id;
  SELECT count(*) INTO attempt_sessions FROM pg_stat_activity
    WHERE datname=current_database() AND usename=current_setting('b23_reader.lock_holder') AND application_name=operation_id;
  before_digest := encode(sha256(convert_to(approved::text, 'UTF8')), 'hex');
  state_digest := encode(sha256(convert_to(state::text, 'UTF8')), 'hex');

  IF attempt_sessions = 0 AND journal='[]'::jsonb AND state=approved THEN
    disposition := 'unchanged_no_journal';
  ELSIF attempt_sessions = 0 AND jsonb_array_length(journal)=2
     AND (SELECT count(DISTINCT a->'context'->'extra'->>'transactionId') FROM jsonb_array_elements(journal) a)=1
     AND NOT EXISTS (SELECT FROM jsonb_array_elements(journal) a
       WHERE a->>'resourceType' IS DISTINCT FROM 'rbac_role' OR a->>'actorUserId' IS NOT NULL
          OR a->'context'->'extra'->>'source' IS DISTINCT FROM 'isolated-b23-catalog'
          OR a->'context'->'extra'->>'artifactCommit' IS DISTINCT FROM artifact
          OR a->'context'->'extra'->>'databaseOperator' IS DISTINCT FROM target->>'operator'
          OR a->'context'->'extra'->>'lockHolder' IS DISTINCT FROM current_setting('b23_reader.lock_holder')
          OR a->'context'->'extra'->>'apiRevision' IS DISTINCT FROM target->>'api_revision'
          OR a->'context'->'extra'->>'migrationFingerprint' IS DISTINCT FROM migration_digest
          OR a->'context'->'extra'->>'beforeDigest' IS DISTINCT FROM before_digest
          OR a->'context'->'extra'->>'resultDigest' IS DISTINCT FROM state_digest) THEN
    IF state=approved AND (SELECT bool_and(a->>'event'='rbac-role.delete'
        AND a->'context'->'extra'->>'mode'='rollback'
        AND a->'context'->'extra'->>'applyOperationId' ~ '^srvf-b23-[0-9a-f-]{36}$'
        AND a->'context'->'extra'->>'applyOperationId' <> operation_id) FROM jsonb_array_elements(journal) a) THEN
      disposition := 'rollback_committed';
    ELSIF jsonb_array_length(state->'roles')=2 AND jsonb_array_length(state->'mappings')=11
       AND state->'bindings'='0'::jsonb AND state->'position_policies'='0'::jsonb
       AND state->'permissions'=approved->'permissions'
       AND (SELECT array_agg(a->>'resourceId' ORDER BY a->>'resourceId') FROM jsonb_array_elements(journal) a)
           = (SELECT array_agg(r->>'id' ORDER BY r->>'id') FROM jsonb_array_elements(state->'roles') r)
       AND NOT EXISTS (SELECT FROM jsonb_array_elements(journal) a
            WHERE a->>'event' IS DISTINCT FROM 'rbac-role.create'
            OR a->'context'->'extra'->>'mode' IS DISTINCT FROM 'apply'
            OR a->'context'->'extra'->>'applyOperationId' IS NOT NULL
            OR a->'context'->'extra'->'mappingIds' IS DISTINCT FROM (
              SELECT jsonb_agg(m->>'id' ORDER BY m->>'id') FROM jsonb_array_elements(state->'mappings') m
              WHERE m->>'roleId'=a->>'resourceId')) THEN
      disposition := 'apply_committed';
    END IF;
  END IF;

  SELECT jsonb_build_object(
    'other_roles', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]')::text,'UTF8')),'hex')
      FROM public.roles r WHERE NOT (r.code=ANY(target_codes))),
    'other_mappings', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]')::text,'UTF8')),'hex')
      FROM public.role_permissions m JOIN public.roles r ON r.id=m."roleId" WHERE NOT (r.code=ANY(target_codes))),
    'all_permissions', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]')::text,'UTF8')),'hex')
      FROM public.permissions p),
    'bindings', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]')::text,'UTF8')),'hex')
      FROM public.role_bindings b),
    'position_policies', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]')::text,'UTF8')),'hex')
      FROM public.organization_position_role_policies p)
  ) INTO STRICT outside_scope;

  PERFORM set_config('b23_reader.result', jsonb_build_object(
    'state', state, 'outside', outside_scope, 'journal', journal, 'live_attempts', attempt_sessions,
    'disposition', disposition, 'reader', current_user)::text, false);
END
$verify$;
COMMIT;
SELECT current_setting('b23_reader.result');
