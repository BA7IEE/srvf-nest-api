-- Fresh psql -X session only; see README.md.
\set ON_ERROR_STOP on
\pset tuples_only on
\pset format unaligned
\if :{?mode}
\else
  \set mode preflight
\endif
\if :{?approved_before}
\else
  \set approved_before ''
\endif
\if :{?api_revision}
\else
  \set api_revision ''
\endif
\if :{?base_role}
\else
  \set base_role ''
\endif
\if :{?expected_system_identifier}
\else
  \set expected_system_identifier ''
\endif
\if :{?expected_database}
\else
  \set expected_database ''
\endif

SELECT :'mode' IN ('apply', 'rollback') AS b25_write \gset
\if :b25_write
  BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif
SET LOCAL search_path = pg_catalog;
SET LOCAL timezone = 'UTC';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SELECT set_config('b25.mode', :'mode', true),
       set_config('b25.approved_before', :'approved_before', true),
       set_config('b25.api_revision', :'api_revision', true),
       set_config('b25.base_role', :'base_role', true),
       set_config('b25.expected_system_identifier', :'expected_system_identifier', true),
       set_config('b25.expected_database', :'expected_database', true) \gset

DO $b25$
DECLARE
  action constant text := current_setting('b25.mode');
  revision constant text := '34cd29a86296218d8ec201248111a2f9d2718b33';
  draft_name constant name := 'srvf_activity_draft';
  wanted constant text[] := ARRAY[
    'id', 'formVersionId', 'fieldCode', 'typeCode', 'label', 'helpText',
    'required', 'visibilityCode', 'exportable', 'sortOrder',
    'minValue', 'maxValue', 'minLength', 'maxLength', 'maxSelections', 'optionsJson',
    'purposeCode', 'dataClassCode', 'retentionPolicyCode', 'maskingPolicyCode', 'prefillSourceCode'
  ];
  approved jsonb;
  expected_after jsonb;
  observed jsonb;
  target oid;
  owner_id oid;
  draft pg_roles%ROWTYPE;
  base_login pg_roles%ROWTYPE;
  actor pg_roles%ROWTYPE;
  binding jsonb;
  system_id text;
  columns_sql text;
  acl_entry jsonb;
  step integer;
  last_step integer;
  expect_postimage boolean;
BEGIN
  IF action NOT IN ('capture', 'preflight', 'apply', 'rollback')
     OR current_setting('b25.api_revision') <> revision
     OR current_setting('server_version_num')::integer / 10000 <> 16
     OR pg_is_in_recovery()
     OR current_user <> session_user THEN
    RAISE EXCEPTION 'B25: unsupported action, API revision, instance or session';
  END IF;

  -- The administrative cluster_name is optional. Pin the control-file
  -- identifier and database from independently verified target evidence.
  IF nullif(current_setting('b25.expected_system_identifier'), '') IS NULL
     OR nullif(current_setting('b25.expected_database'), '') IS NULL THEN
    RAISE EXCEPTION 'B25: independent system identifier and database are required';
  END IF;
  SELECT system_identifier::text INTO STRICT system_id FROM pg_control_system();
  IF system_id IS DISTINCT FROM current_setting('b25.expected_system_identifier')
     OR current_database()::text <> current_setting('b25.expected_database') THEN
    RAISE EXCEPTION 'B25: independently approved instance or database does not match';
  END IF;

  SELECT * INTO STRICT draft FROM pg_roles WHERE rolname = draft_name;
  SELECT * INTO STRICT base_login FROM pg_roles WHERE rolname::text = current_setting('b25.base_role');
  SELECT * INTO STRICT actor FROM pg_roles WHERE rolname = session_user;
  IF NOT draft.rolcanlogin OR draft.rolinherit OR draft.rolsuper
     OR draft.rolcreaterole OR draft.rolcreatedb OR draft.rolreplication OR draft.rolbypassrls
     OR NOT base_login.rolcanlogin OR draft.oid IN (base_login.oid, actor.oid)
     OR EXISTS (SELECT FROM pg_auth_members WHERE roleid = draft.oid OR member = draft.oid) THEN
    RAISE EXCEPTION 'B25: draft role is not an isolated login';
  END IF;

  -- Refuse overrides instead of returning setting values, which can contain secrets.
  -- Zero role/database OIDs denote all roles/databases respectively.
  IF EXISTS (
    SELECT FROM pg_db_role_setting s
    WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
      AND s.setrole IN (0, draft.oid, base_login.oid, actor.oid)
  ) THEN
    RAISE EXCEPTION 'B25: unsupported login defaults for target database or role';
  END IF;

  target := to_regclass('public."RegistrationFormField"');
  SELECT relowner INTO STRICT owner_id FROM pg_class
    WHERE oid = target AND relkind = 'r' AND relpersistence = 'p' AND NOT relispartition;
  IF draft.oid = owner_id OR NOT (actor.rolsuper OR actor.oid = owner_id) THEN
    RAISE EXCEPTION 'B25: unexpected owner or grantor';
  END IF;

  SELECT jsonb_build_object(
    'api_revision', revision,
    'system_identifier', system_id,
    'cluster_name', current_setting('cluster_name'),
    'server_version_num', current_setting('server_version_num'),
    'server_address', inet_server_addr(),
    'port', current_setting('port'),
    'database', db.datname, 'database_oid', db.oid, 'database_owner', db.datdba,
    'database_acl', db.datacl,
    'operator', actor.rolname, 'operator_oid', actor.oid,
    'draft_role', to_jsonb(draft) - ARRAY['rolpassword', 'rolconfig'],
    'base_role', to_jsonb(base_login) - ARRAY['rolpassword', 'rolconfig'],
    'schema_oid', n.oid, 'schema_owner', n.nspowner, 'schema_acl', n.nspacl,
    'relation_oid', target, 'grantor_oid', owner_id
  ) INTO STRICT binding
  FROM pg_database db CROSS JOIN pg_namespace n
  WHERE db.datname = current_database() AND n.nspname = 'public';

  IF action <> 'capture' THEN
    approved := nullif(current_setting('b25.approved_before'), '')::jsonb;
    IF approved->'identity' IS DISTINCT FROM binding THEN
      RAISE EXCEPTION 'B25: approved instance, version, database, object or role does not match';
    END IF;
    IF jsonb_typeof(approved->'columns') IS DISTINCT FROM 'array'
       OR EXISTS (SELECT FROM jsonb_array_elements(approved->'columns') AS c
                  WHERE c->'draft_select' IS DISTINCT FROM 'false'::jsonb) THEN
      RAISE EXCEPTION 'B25: invalid approved zero-SELECT preimage';
    END IF;
  END IF;

  IF action IN ('apply', 'rollback') THEN
    LOCK TABLE ONLY public."RegistrationFormField" IN ACCESS EXCLUSIVE MODE;
    SELECT string_agg(quote_ident(col), ', ' ORDER BY position) INTO columns_sql
    FROM unnest(wanted) WITH ORDINALITY AS names(col, position);
    acl_entry := to_jsonb(makeaclitem(draft.oid, owner_id, 'SELECT', false)::text);

    -- Derive the only acceptable postimage from the approved preimage.
    SELECT jsonb_set(approved, '{columns}', jsonb_agg(
      CASE WHEN c->>'name' = ANY(wanted) THEN
        c || jsonb_build_object('acl', coalesce(nullif(c->'acl', 'null'::jsonb), '[]'::jsonb)
                                || jsonb_build_array(acl_entry), 'draft_select', true)
      ELSE c END ORDER BY position
    )) INTO expected_after
    FROM jsonb_array_elements(approved->'columns') WITH ORDINALITY AS items(c, position);
  END IF;

  -- Before committing an apply, prove that the inverse restores the raw
  -- preimage, then reapply. No other session sees the intermediate states.
  last_step := CASE action WHEN 'apply' THEN 4 WHEN 'rollback' THEN 2 ELSE 1 END;
  FOR step IN 1..last_step LOOP
    -- Catalogs only: preserve raw NULL vs empty ACL, entry order and grantors.
    SELECT jsonb_build_object(
      'identity', binding,
      'relation_acl', r.relacl,
      'row_security', r.relrowsecurity,
      'force_row_security', r.relforcerowsecurity,
      'draft_schema_usage', has_schema_privilege(draft.oid, r.relnamespace, 'USAGE'),
      'draft_table_privilege', has_table_privilege(draft.oid, target,
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'),
      'draft_column_write_or_reference', has_any_column_privilege(draft.oid, target,
        'INSERT, UPDATE, REFERENCES'),
      'columns', (
        SELECT jsonb_agg(jsonb_build_object(
          'name', a.attname,
          'definition', to_jsonb(a) - ARRAY['attacl', 'attcacheoff'],
          'default', pg_get_expr(d.adbin, d.adrelid),
          'acl', a.attacl,
          'draft_select', CASE WHEN a.attisdropped THEN false
                          ELSE has_column_privilege(draft.oid, target, a.attnum, 'SELECT') END,
          'base_select', CASE WHEN a.attisdropped THEN false
                         ELSE has_column_privilege(base_login.oid, target, a.attnum, 'SELECT') END
        ) ORDER BY a.attnum)
        FROM pg_attribute a LEFT JOIN pg_attrdef d
          ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = target AND a.attnum > 0
      )
    ) INTO STRICT observed FROM pg_class r
      WHERE r.oid = target AND r.relowner = owner_id
        AND r.oid = to_regclass('public."RegistrationFormField"')
        AND r.relkind = 'r' AND r.relpersistence = 'p' AND NOT r.relispartition;

    IF observed->'draft_schema_usage' IS DISTINCT FROM 'true'::jsonb
       OR observed->'draft_table_privilege' IS DISTINCT FROM 'false'::jsonb
       OR observed->'draft_column_write_or_reference' IS DISTINCT FROM 'false'::jsonb
       OR (SELECT count(*) FROM jsonb_array_elements(observed->'columns') AS c
           WHERE c->>'name' = ANY(wanted)
             AND c->'definition'->'attisdropped' = 'false'::jsonb) <> cardinality(wanted) THEN
      RAISE EXCEPTION 'B25: target columns or effective ACL outside supported scope';
    END IF;

    expect_postimage := (action = 'rollback' AND step = 1)
                     OR (action = 'apply' AND step IN (2, 4));
    IF expect_postimage THEN
      IF observed IS DISTINCT FROM expected_after THEN
        RAISE EXCEPTION 'B25: exact postimage mismatch; no ACL change committed';
      END IF;
    ELSE
      IF EXISTS (SELECT FROM jsonb_array_elements(observed->'columns') AS c
                  WHERE c->'draft_select' IS DISTINCT FROM 'false'::jsonb) THEN
        RAISE EXCEPTION 'B25: existing SELECT; refusing to change it';
      END IF;
      IF action <> 'capture' AND observed IS DISTINCT FROM approved THEN
        RAISE EXCEPTION 'B25: exact preimage mismatch; no ACL change committed';
      END IF;
    END IF;

    IF action = 'apply' AND step IN (1, 3) THEN
      EXECUTE format('GRANT SELECT (%s) ON TABLE public."RegistrationFormField" TO %I',
                     columns_sql, draft_name);
    ELSIF (action = 'rollback' AND step = 1) OR (action = 'apply' AND step = 2) THEN
      EXECUTE format('REVOKE SELECT (%s) ON TABLE public."RegistrationFormField" FROM %I RESTRICT',
                     columns_sql, draft_name);
    END IF;
  END LOOP;

  PERFORM set_config('b25.result', observed::text, true);
END;
$b25$;
SELECT current_setting('b25.result') AS b25_result \gset
COMMIT;
\echo :b25_result
