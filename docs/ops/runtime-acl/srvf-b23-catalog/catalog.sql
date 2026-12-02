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
\if :{?approved_before}
\else
  \set approved_before ''
\endif
\if :{?committed_after}
\else
  \set committed_after ''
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
SELECT set_config('srvf_b23.mode', :'mode', true),
       set_config('srvf_b23.api_revision', :'api_revision', true),
       set_config('srvf_b23.system_identifier', :'expected_system_identifier', true),
       set_config('srvf_b23.database', :'expected_database', true),
       set_config('srvf_b23.operator', :'expected_operator', true),
       set_config('srvf_b23.approved_before', :'approved_before', true),
       set_config('srvf_b23.committed_after', :'committed_after', true) \gset

DO $b23$
DECLARE
  mode constant text := current_setting('srvf_b23.mode');
  revision constant text := '34cd29a86296218d8ec201248111a2f9d2718b33';
  expected_roles constant jsonb := $roles${"attendance-first-reviewer":{"label":"考勤一审员","description":"经显式 RoleBinding 配置的考勤一审角色；零默认持有人、零 PositionRolePolicy。","permissions":["attendance.read.sheet","attendance.approve.sheet","attendance.reject.sheet","attendance.return.sheet","activity.settlement-first-review.record"]},"attendance-final-reviewer":{"label":"考勤终审员","description":"考勤终审中枢角色(冻结稿场景 4 / BD-2):经显式 RoleBinding(标准形态 POSITION_ASSIGNMENT 主体 + ORGANIZATION_TREE@root)持有,行使 attendance.final-approve.sheet / final-reject.sheet / reopen.sheet + final-return.sheet + read.sheet;不随职务自动推导(零 PositionRolePolicy 行),换届撤任职即失权。自审禁止(SUPER_ADMIN 亦拒)与一级同人默认禁止由 authz ActionConstraint 承载,不在角色码集内。seed 零持有;绑定经 role-bindings CRUD 显式建(PR11 公告导入后运营挂)。","permissions":["attendance.read.sheet","attendance.final-return.sheet","activity.settlement-final-review.record","attendance.final-approve.sheet","attendance.final-reject.sheet","attendance.reopen.sheet"]}}$roles$::jsonb;
  expected_codes text[];
  expected_permissions text[];
  system_id text;
  identity jsonb;
  before_state jsonb;
  after_state jsonb;
  observed jsonb;
  step integer;
  changed integer;
BEGIN
  IF mode NOT IN ('capture', 'preflight', 'apply', 'rollback')
    OR current_setting('srvf_b23.api_revision') <> revision
    OR current_setting('server_version_num')::integer / 10000 <> 16
    OR pg_is_in_recovery()
    OR current_user <> session_user
    OR current_user::text <> current_setting('srvf_b23.operator')
    OR current_database()::text <> current_setting('srvf_b23.database')
    OR current_setting('srvf_b23.system_identifier') = '' THEN
    RAISE EXCEPTION 'B23: unsupported mode or target identity';
  END IF;
  SELECT system_identifier::text INTO STRICT system_id FROM pg_control_system();
  IF system_id <> current_setting('srvf_b23.system_identifier') THEN
    RAISE EXCEPTION 'B23: independent system identifier does not match';
  END IF;

  SELECT array_agg(code ORDER BY code)
    INTO expected_codes FROM jsonb_object_keys(expected_roles) AS codes(code);
  SELECT array_agg(DISTINCT permission ORDER BY permission)
    INTO expected_permissions
    FROM jsonb_each(expected_roles) AS role
    CROSS JOIN LATERAL jsonb_array_elements_text(role.value->'permissions') AS entries(permission);

  IF mode IN ('apply', 'rollback') THEN
    -- Keep the five observed relations stable from the identity read through commit.
    LOCK TABLE public.roles, public.role_permissions IN SHARE ROW EXCLUSIVE MODE;
    LOCK TABLE public.permissions, public.role_bindings,
      public.organization_position_role_policies IN SHARE MODE;
  END IF;

  SELECT jsonb_build_object(
    'api_revision', revision,
    'system_identifier', system_id,
    'database', current_database(),
    'database_oid', db.oid,
    'database_owner', db.datdba,
    'operator', current_user,
    'operator_oid', (SELECT oid FROM pg_roles WHERE rolname = session_user),
    'cluster_name', current_setting('cluster_name'),
    'server_version', current_setting('server_version_num'),
    'server_address', inet_server_addr(),
    'port', current_setting('port'),
    'tables', (
      SELECT jsonb_object_agg(c.relname, jsonb_build_object('oid', c.oid, 'owner', c.relowner))
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relpersistence = 'p'
      AND c.relname = ANY(ARRAY['roles', 'role_permissions', 'permissions', 'role_bindings',
                            'organization_position_role_policies'])
    )
  ) INTO STRICT identity FROM pg_database db WHERE db.datname = current_database();

  IF identity->'tables' IS NULL OR jsonb_typeof(identity->'tables') <> 'object'
     OR (SELECT count(*) FROM jsonb_object_keys(identity->'tables')) <> 5 THEN
    RAISE EXCEPTION 'B23: expected database relations are missing or changed';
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
    after_state := nullif(current_setting('srvf_b23.committed_after'), '')::jsonb;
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
      DELETE FROM public.role_permissions m USING public.roles r
        WHERE m."roleId" = r.id AND r.code = ANY(expected_codes);
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 11 THEN RAISE EXCEPTION 'B23: unexpected mapping rollback count'; END IF;
      DELETE FROM public.roles WHERE code = ANY(expected_codes);
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF changed <> 2 THEN RAISE EXCEPTION 'B23: unexpected role rollback count'; END IF;
    END IF;
  END LOOP;
  PERFORM set_config('srvf_b23.receipt', observed::text, false);
END
$b23$;
COMMIT;
SELECT current_setting('srvf_b23.receipt');
