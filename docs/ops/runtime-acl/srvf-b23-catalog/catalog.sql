\set ON_ERROR_STOP on
\if :{?mode}
\else
  \set mode preflight
\endif
\if :{?api_revision}
\else
  \set api_revision ''
\endif
\if :{?expected_system_identifier}
\else
  \set expected_system_identifier ''
\endif
\if :{?expected_database}
\else
  \set expected_database ''
\endif
\if :{?expected_operator}
\else
  \set expected_operator ''
\endif
\if :{?expected_lock_holder}
\else
  \set expected_lock_holder ''
\endif
\if :{?approved_before}
\else
  \set approved_before ''
\endif
\if :{?independent_apply_receipt}
\else
  \set independent_apply_receipt ''
\endif
\if :{?expected_reader}
\else
  \set expected_reader ''
\endif

\if :{?expected_migrations}
\else
  \set expected_migrations ''
\endif
\if :{?operation_id}
\else
  \set operation_id ''
\endif
\if :{?apply_operation_id}
\else
  \set apply_operation_id ''
\endif
\if :{?artifact_commit}
\else
  \set artifact_commit ''
\endif

SELECT :'mode' IN ('apply', 'rollback') AS write_mode \gset
\if :write_mode
  BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
\if :write_mode
  SELECT session_user::text = :'expected_lock_holder'
         AND session_user::text <> :'expected_operator'
         AND current_database()::text = :'expected_database'
         AND (SELECT system_identifier::text FROM pg_control_system()) = :'expected_system_identifier'
         AS approved_lock_session \gset
  \if :approved_lock_session
    SELECT pg_try_advisory_xact_lock(hashtextextended('srvf-b23-catalog', 0)) AS catalog_locked \gset
    \if :catalog_locked
    \else
      DO $$ BEGIN RAISE EXCEPTION 'B23: catalogue writer or verifier already active'; END $$;
    \endif
    LOCK TABLE public.roles, public.role_permissions, public.audit_logs IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE public.permissions, public.role_bindings,
      public.organization_position_role_policies, public._prisma_migrations IN SHARE MODE;
    SET LOCAL ROLE :"expected_operator";
  \else
    DO $$ BEGIN RAISE EXCEPTION 'B23: approved lock session or target identity does not match'; END $$;
  \endif
\endif
SELECT set_config('srvf_b23.mode', :'mode', true),
       set_config('srvf_b23.api_revision', :'api_revision', true),
       set_config('srvf_b23.system_identifier', :'expected_system_identifier', true),
       set_config('srvf_b23.database', :'expected_database', true),
       set_config('srvf_b23.operator', :'expected_operator', true),
       set_config('srvf_b23.approved_before', :'approved_before', true),
       set_config('srvf_b23.apply_receipt', :'independent_apply_receipt', true),
       set_config('srvf_b23.expected_reader', :'expected_reader', true),
       set_config('srvf_b23.expected_migrations', :'expected_migrations', true),
       set_config('srvf_b23.operation_id', :'operation_id', true),
       set_config('srvf_b23.apply_operation_id', :'apply_operation_id', true),
       set_config('srvf_b23.artifact_commit', :'artifact_commit', true) \gset

DO $b23$
DECLARE
  mode constant text := current_setting('srvf_b23.mode');
  revision constant text := '34cd29a86296218d8ec201248111a2f9d2718b33';
  expected_roles constant jsonb := $roles${"attendance-first-reviewer":{"label":"考勤一审员","description":"经显式 RoleBinding 配置的考勤一审角色；零默认持有人、零 PositionRolePolicy。","permissions":["attendance.read.sheet","attendance.approve.sheet","attendance.reject.sheet","attendance.return.sheet","activity.settlement-first-review.record"]},"attendance-final-reviewer":{"label":"考勤终审员","description":"考勤终审中枢角色(冻结稿场景 4 / BD-2):经显式 RoleBinding(标准形态 POSITION_ASSIGNMENT 主体 + ORGANIZATION_TREE@root)持有,行使 attendance.final-approve.sheet / final-reject.sheet / reopen.sheet + final-return.sheet + read.sheet;不随职务自动推导(零 PositionRolePolicy 行),换届撤任职即失权。自审禁止(SUPER_ADMIN 亦拒)与一级同人默认禁止由 authz ActionConstraint 承载,不在角色码集内。seed 零持有;绑定经 role-bindings CRUD 显式建(PR11 公告导入后运营挂)。","permissions":["attendance.read.sheet","attendance.final-return.sheet","activity.settlement-final-review.record","attendance.final-approve.sheet","attendance.final-reject.sheet","attendance.reopen.sheet"]}}$roles$::jsonb;
  expected_codes text[];
  expected_permissions text[];
  system_id text;
  migration_digest text;
  migration_count integer;
  operation_id text := current_setting('srvf_b23.operation_id');
  apply_operation_id text := current_setting('srvf_b23.apply_operation_id');
  artifact_commit text := current_setting('srvf_b23.artifact_commit');
  audit_roles jsonb;
  apply_receipt jsonb;
  apply_journal jsonb;
  before_digest text;
  applied_digest text;
  identity jsonb;
  before_state jsonb;
  after_state jsonb;
  observed jsonb;
  rollback_outside_scope jsonb;
  step integer;
  changed integer;
BEGIN
  IF mode NOT IN ('capture', 'preflight', 'apply', 'rollback')
    OR current_setting('srvf_b23.api_revision') <> revision
    OR current_setting('server_version_num')::integer / 10000 <> 16
    OR pg_is_in_recovery()
    OR (mode IN ('capture','preflight') AND current_user <> session_user)
    OR current_user::text <> current_setting('srvf_b23.operator')
    OR current_database()::text <> current_setting('srvf_b23.database')
    OR current_setting('srvf_b23.system_identifier') = '' THEN
    RAISE EXCEPTION 'B23: unsupported mode or target identity';
  END IF;
  SELECT system_identifier::text INTO STRICT system_id FROM pg_control_system();
  IF system_id <> current_setting('srvf_b23.system_identifier') THEN
    RAISE EXCEPTION 'B23: independent system identifier does not match';
  END IF;

  IF EXISTS (SELECT FROM pg_roles WHERE rolname = current_user
             AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'B23: the maintenance principal must be restricted';
  END IF;
  IF mode IN ('apply','rollback') AND EXISTS (
    SELECT FROM unnest(ARRAY['public.permissions', 'public.role_bindings',
      'public.organization_position_role_policies','public.audit_logs','public._prisma_migrations']) AS inputs(rel)
    WHERE has_table_privilege(current_user, rel, 'UPDATE, DELETE, TRUNCATE')
       OR (rel <> 'public.audit_logs' AND has_table_privilege(current_user, rel, 'INSERT'))
  ) THEN
    RAISE EXCEPTION 'B23: the maintenance role can modify the read set or existing audit history';
  END IF;
  IF mode IN ('apply','rollback') AND
    (operation_id !~ '^srvf-b23-[0-9a-f-]{36}$' OR artifact_commit !~ '^[0-9a-f]{40}$'
      OR current_setting('application_name') <> operation_id
      OR (mode = 'rollback' AND
        (apply_operation_id !~ '^srvf-b23-[0-9a-f-]{36}$' OR apply_operation_id = operation_id))) THEN
    RAISE EXCEPTION 'B23: approved operation and artifact identifiers required';
  END IF;

  SELECT array_agg(code ORDER BY code)
    INTO expected_codes FROM jsonb_object_keys(expected_roles) AS codes(code);
  SELECT array_agg(DISTINCT permission ORDER BY permission)
    INTO expected_permissions
    FROM jsonb_each(expected_roles) AS role
    CROSS JOIN LATERAL jsonb_array_elements_text(role.value->'permissions') AS entries(permission);

  SELECT count(*), encode(sha256(convert_to(
    string_agg(migration_name || ':' || checksum, E'\n' ORDER BY migration_name),
    'UTF8'
  )), 'hex') INTO migration_count, migration_digest
  FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
  IF migration_count <> 160 OR migration_digest IS DISTINCT FROM current_setting('srvf_b23.expected_migrations')
     OR migration_digest IS DISTINCT FROM 'ee52835ca54d4043de033cc7cab2856326757a3d155c442062b08baad50d532a'
     OR EXISTS (SELECT FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) THEN
    RAISE EXCEPTION 'B23: deployed migrations have not matched the frozen baseline';
  END IF;

  IF EXISTS (
    SELECT FROM pg_class c WHERE c.oid IN ('public.roles'::regclass, 'public.role_permissions'::regclass,
       'public.permissions'::regclass, 'public.role_bindings'::regclass,
       'public.organization_position_role_policies'::regclass, 'public.audit_logs'::regclass)
    AND (c.relrowsecurity OR c.relforcerowsecurity)
  ) OR (SELECT encode(sha256(convert_to(string_agg(
      t.tgrelid::regclass::text||':'||t.tgname||':'||t.tgenabled::text||':'||
      pg_get_triggerdef(t.oid)||E'\n'||pg_get_functiondef(t.tgfoid),
      E'\n' ORDER BY t.tgrelid::regclass::text,t.tgname),'UTF8')),'hex')
    FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgrelid IN
      ('public.roles'::regclass,'public.role_permissions'::regclass,'public.audit_logs'::regclass))
    IS DISTINCT FROM 'f3e583689f86b7c920f8559fa52d6e170db23c5018dcc33702ab4d2327dad086' THEN
    RAISE EXCEPTION 'B23: unexpected catalogue policy or write trigger';
  END IF;

  SELECT jsonb_build_object(
    'api_revision', revision,
    'system_identifier', system_id,
    'migration_fingerprint', migration_digest,
    'database', current_database(),
    'database_oid', db.oid,
    'database_owner', db.datdba,
    'operator', current_user,
    'operator_oid', (SELECT oid FROM pg_roles WHERE rolname = current_user),
    'cluster_name', current_setting('cluster_name'),
    'server_version', current_setting('server_version_num'),
    'server_address', inet_server_addr(),
    'port', current_setting('port'),
    'tables', (
      SELECT jsonb_object_agg(c.relname, jsonb_build_object('oid', c.oid, 'owner', c.relowner))
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relname = ANY(ARRAY['roles', 'role_permissions', 'permissions', 'role_bindings',
                            'organization_position_role_policies', 'audit_logs', '_prisma_migrations'])
    )
  ) INTO STRICT identity FROM pg_database db WHERE db.datname = current_database();

  IF identity->'tables' IS NULL OR jsonb_typeof(identity->'tables') <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(identity->'tables')) <> 7 THEN
    RAISE EXCEPTION 'B23: expected database relations are missing or changed';
  END IF;

  IF mode IN ('apply', 'rollback') AND EXISTS (
    SELECT FROM public.audit_logs a WHERE a.context->>'requestId' = operation_id
  ) THEN
    RAISE EXCEPTION 'B23: operation id is already present; inspect the original receipt';
  END IF;

  IF mode <> 'capture' THEN
    before_state := nullif(current_setting('srvf_b23.approved_before'), '')::jsonb;
    IF before_state->'identity' IS DISTINCT FROM identity
       OR before_state->'roles' IS DISTINCT FROM '[]'::jsonb
       OR before_state->'mappings' IS DISTINCT FROM '[]'::jsonb
       OR before_state->'bindings' IS DISTINCT FROM '0'::jsonb
       OR before_state->'position_policies' IS DISTINCT FROM '0'::jsonb THEN
      RAISE EXCEPTION 'B23: approval must contain the original empty role preimage';
    END IF;
  END IF;
  IF mode = 'rollback' THEN
    apply_receipt := nullif(current_setting('srvf_b23.apply_receipt'), '')::jsonb;
    IF apply_receipt->>'disposition' IS DISTINCT FROM 'apply_committed'
       OR apply_receipt->>'operation_id' IS DISTINCT FROM apply_operation_id
       OR apply_receipt->>'artifact_commit' IS DISTINCT FROM artifact_commit
       OR apply_receipt->>'reader' IS DISTINCT FROM current_setting('srvf_b23.expected_reader')
       OR apply_receipt->>'reader' IN (current_user, session_user)
       OR apply_receipt->'live_attempts' IS DISTINCT FROM '0'::jsonb
       OR jsonb_typeof(apply_receipt->'outside') IS DISTINCT FROM 'object'
       OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(apply_receipt->'outside') fields(key))
          IS DISTINCT FROM ARRAY['all_permissions','bindings','other_mappings','other_roles','position_policies']
       OR EXISTS (SELECT FROM jsonb_each_text(apply_receipt->'outside') fields(key,digest)
                    WHERE digest IS NULL OR digest !~ '^[0-9a-f]{64}$')
       OR NOT EXISTS (SELECT FROM pg_roles d WHERE d.rolname=apply_receipt->>'reader'
            AND NOT (d.rolsuper OR d.rolcreatedb OR d.rolcreaterole OR d.rolreplication OR d.rolbypassrls))
       OR EXISTS (SELECT FROM jsonb_object_keys(identity->'tables') read_set(rel)
         WHERE has_table_privilege(apply_receipt->>'reader', 'public.'||quote_ident(rel),
                                   'INSERT,UPDATE,DELETE,TRUNCATE')) THEN
      RAISE EXCEPTION 'B23: complete independent apply receipt required before rollback';
    END IF;

    after_state := apply_receipt->'state';
    IF after_state->'identity' IS DISTINCT FROM identity
       OR after_state->'permissions' IS DISTINCT FROM before_state->'permissions'
       OR after_state->'bindings' IS DISTINCT FROM '0'::jsonb
       OR after_state->'position_policies' IS DISTINCT FROM '0'::jsonb
       OR (SELECT array_agg(row->>'code' ORDER BY row->>'code')
           FROM jsonb_array_elements(after_state->'roles') AS items(row))
          IS DISTINCT FROM expected_codes
       OR jsonb_array_length(after_state->'mappings') IS DISTINCT FROM 11 THEN
      RAISE EXCEPTION 'B23: committed recovery receipt missing or invalid';
    END IF;

    before_digest := encode(sha256(convert_to(before_state::text, 'UTF8')), 'hex');
    applied_digest := encode(sha256(convert_to(after_state::text, 'UTF8')), 'hex');
    SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a."resourceId"), '[]') INTO apply_journal
    FROM public.audit_logs a WHERE a.context->>'requestId' = apply_operation_id;

    IF jsonb_array_length(apply_journal)<>2
       OR apply_journal IS DISTINCT FROM apply_receipt->'journal'
       OR (SELECT count(DISTINCT a->'context'->'extra'->>'transactionId')
           FROM jsonb_array_elements(apply_journal) a)<>1
       OR (SELECT array_agg(a->>'resourceId' ORDER BY a->>'resourceId') FROM jsonb_array_elements(apply_journal) a)
          IS DISTINCT FROM (SELECT array_agg(r->>'id' ORDER BY r->>'id') FROM jsonb_array_elements(after_state->'roles') r)
       OR EXISTS (
          SELECT FROM jsonb_array_elements(apply_journal) a
          JOIN jsonb_array_elements(after_state->'roles') r ON r->>'id'=a->>'resourceId'
          WHERE coalesce(a->'context'->'extra'->>'transactionId','') !~ '^[1-9][0-9]*$'
             OR a->>'event' IS DISTINCT FROM 'rbac-role.create'
             OR a->>'resourceType' IS DISTINCT FROM 'rbac_role'
             OR a->>'actorUserId' IS NOT NULL
             OR a->'context'->'after' IS DISTINCT FROM jsonb_build_object('code',r->>'code','displayName',r->>'displayName')
             OR a->'context'->'extra'->>'source' IS DISTINCT FROM 'isolated-b23-catalog'
             OR a->'context'->'extra'->>'mode' IS DISTINCT FROM 'apply'
             OR a->'context'->'extra'->>'applyOperationId' IS NOT NULL
             OR a->'context'->'extra'->>'databaseOperator' IS DISTINCT FROM current_user
             OR a->'context'->'extra'->>'lockHolder' IS DISTINCT FROM session_user
             OR a->'context'->'extra'->>'apiRevision' IS DISTINCT FROM revision
             OR a->'context'->'extra'->>'migrationFingerprint' IS DISTINCT FROM migration_digest
             OR a->'context'->'extra'->>'artifactCommit' IS DISTINCT FROM artifact_commit
             OR a->'context'->'extra'->>'beforeDigest' IS DISTINCT FROM before_digest
             OR a->'context'->'extra'->>'resultDigest' IS DISTINCT FROM applied_digest
             OR a->'context'->'extra'->'mappingIds' IS DISTINCT FROM (
                SELECT jsonb_agg(m->>'id' ORDER BY m->>'id') FROM jsonb_array_elements(after_state->'mappings') m
                WHERE m->>'roleId'=r->>'id')
       ) THEN
      RAISE EXCEPTION 'B23: original apply journal does not match the committed recovery receipt';
    END IF;
    audit_roles := after_state->'roles';
  END IF;

  FOR step IN 1..(CASE WHEN mode IN ('apply', 'rollback') THEN 2 ELSE 1 END) LOOP
    WITH target_roles AS (
      SELECT r.* FROM public.roles r WHERE r.code = ANY(expected_codes)
    )
    SELECT jsonb_build_object(
      'identity', identity,
      'permissions', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.code), '[]')
                      FROM public.permissions p WHERE p.code = ANY(expected_permissions)),
      'roles', (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.code), '[]') FROM target_roles r),
      'mappings', (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m."roleId", m."permissionId"), '[]')
                   FROM public.role_permissions m JOIN target_roles r ON r.id = m."roleId"),
      'bindings', (SELECT count(*) FROM public.role_bindings b JOIN target_roles r ON r.id = b."roleId"),
      'position_policies', (SELECT count(*) FROM public.organization_position_role_policies p
                            JOIN target_roles r ON r.id = p."roleId")
    ) INTO observed;
    IF jsonb_array_length(observed->'permissions') <> cardinality(expected_permissions) THEN
      RAISE EXCEPTION 'B23: a required standard permission is absent';
    END IF;

    IF (step = 1 AND mode IN ('capture','preflight','apply')) OR (step = 2 AND mode = 'rollback') THEN
      IF observed->'roles' <> '[]'::jsonb OR observed->'mappings' <> '[]'::jsonb THEN
        RAISE EXCEPTION 'B23: expected both standard roles to be absent, including deleted rows';
      END IF;
      IF mode <> 'capture' AND observed IS DISTINCT FROM before_state THEN
        RAISE EXCEPTION 'B23: current state is different from the approved preimage';
      END IF;
    END IF;

    IF (step = 1 AND mode = 'rollback') OR (step = 2 AND mode = 'apply') THEN
      IF observed->'permissions' IS DISTINCT FROM before_state->'permissions'
         OR observed->'bindings' <> '0'::jsonb OR observed->'position_policies' <> '0'::jsonb
         OR jsonb_array_length(observed->'roles') <> 2 OR jsonb_array_length(observed->'mappings') <> 11
         OR EXISTS (
              SELECT 1 FROM jsonb_each(expected_roles) AS spec
              JOIN public.roles r ON r.code = spec.key
              WHERE r."deletedAt" IS NOT NULL OR r."permissionRevision" <> 0
                OR r."displayName" <> spec.value->>'label'
                OR r.description IS DISTINCT FROM spec.value->>'description'
                OR ARRAY(SELECT p.code FROM public.role_permissions m
                         JOIN public.permissions p ON p.id = m."permissionId"
                         WHERE m."roleId" = r.id ORDER BY p.code)
                   IS DISTINCT FROM ARRAY(SELECT p FROM jsonb_array_elements_text(spec.value->'permissions') p ORDER BY p)
            ) THEN
        RAISE EXCEPTION 'B23: role metadata, mapping, binding or policy is outside the recovery scope';
      END IF;
      IF mode = 'rollback' AND observed IS DISTINCT FROM after_state THEN
        RAISE EXCEPTION 'B23: current state is different from the committed recovery receipt';
      END IF;
    END IF;

    IF step = 1 AND mode = 'apply' THEN
      INSERT INTO public.roles (id, code, "displayName", description, "createdAt", "updatedAt")
      SELECT 'c' || left(replace(gen_random_uuid()::text, '-', ''), 24),
             spec.key, spec.value->>'label', spec.value->>'description', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM jsonb_each(expected_roles) AS spec ORDER BY spec.key;

      INSERT INTO public.role_permissions (id, "roleId", "permissionId", "createdAt")
      SELECT 'c' || left(replace(gen_random_uuid()::text, '-', ''), 24), r.id, p.id, CURRENT_TIMESTAMP
      FROM jsonb_each(expected_roles) AS spec
      JOIN public.roles r ON r.code = spec.key
      CROSS JOIN LATERAL jsonb_array_elements_text(spec.value->'permissions') AS perms(code)
      JOIN public.permissions p ON p.code = perms.code ORDER BY r.code, p.code;
    ELSIF step = 1 AND mode = 'rollback' THEN
      -- Compare the same five projections as inspect.sql, under the write locks.
      SELECT jsonb_build_object(
        'other_roles', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]')::text,'UTF8')),'hex')
          FROM public.roles r WHERE NOT (r.code=ANY(expected_codes))),
        'other_mappings', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]')::text,'UTF8')),'hex')
          FROM public.role_permissions m JOIN public.roles r ON r.id=m."roleId" WHERE NOT (r.code=ANY(expected_codes))),
        'all_permissions', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]')::text,'UTF8')),'hex')
          FROM public.permissions p),
        'bindings', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.id),'[]')::text,'UTF8')),'hex')
          FROM public.role_bindings b),
        'position_policies', (SELECT encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id),'[]')::text,'UTF8')),'hex')
          FROM public.organization_position_role_policies p)
      ) INTO STRICT rollback_outside_scope;
      IF rollback_outside_scope IS DISTINCT FROM apply_receipt->'outside' THEN
        RAISE EXCEPTION 'B23: current outside scope differs from the independent apply receipt';
      END IF;
      DELETE FROM public.role_permissions m USING public.roles r
        WHERE m."roleId" = r.id AND r.code = ANY(expected_codes);
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 11 THEN RAISE EXCEPTION 'B23: unexpected mapping rollback count'; END IF;
      DELETE FROM public.roles WHERE code = ANY(expected_codes);
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 2 THEN RAISE EXCEPTION 'B23: unexpected role rollback count'; END IF;
    END IF;
  END LOOP;
  IF mode IN ('apply', 'rollback') THEN
    audit_roles := coalesce(audit_roles, observed->'roles');
    INSERT INTO public.audit_logs (id, "createdAt", "resourceType", "resourceId", event, context)
    SELECT 'c' || left(replace(gen_random_uuid()::text, '-', ''), 24),
           CURRENT_TIMESTAMP, 'rbac_role', item->>'id',
           CASE mode WHEN 'apply' THEN 'rbac-role.create' ELSE 'rbac-role.delete' END,
           jsonb_build_object(
             'requestId', operation_id, 'ip', NULL, 'ua', NULL,
             CASE mode WHEN 'apply' THEN 'after' ELSE 'before' END,
             jsonb_build_object('code', item->>'code', 'displayName', item->>'displayName'),
             'extra', jsonb_build_object(
               'source', 'isolated-b23-catalog', 'mode', mode,
               'transactionId', pg_current_xact_id()::text, 'databaseOperator', current_user,
               'lockHolder', session_user,
               'artifactCommit', artifact_commit, 'apiRevision', revision,
               'migrationFingerprint', migration_digest,
               'applyOperationId', nullif(apply_operation_id, ''),
               'beforeDigest', encode(sha256(convert_to(before_state::text, 'UTF8')), 'hex'),
               'resultDigest', encode(sha256(convert_to(observed::text, 'UTF8')), 'hex'),
               'mappingIds', (SELECT jsonb_agg(link->>'id' ORDER BY link->>'id')
                 FROM jsonb_array_elements(CASE mode WHEN 'apply' THEN observed->'mappings'
                                                    ELSE after_state->'mappings' END) link
                 WHERE link->>'roleId' = item->>'id')
             )
           )
    FROM jsonb_array_elements(audit_roles) item;
  END IF;
  PERFORM set_config('srvf_b23.receipt', observed::text, false);
END
$b23$;
COMMIT;
SELECT current_setting('srvf_b23.receipt');
