// The five identities required by migration 155. This batch is never invoked by CI.
const owner = 'r5_boundary_owner_h7c6';
const caller = 'r5_boundary_caller_h7c6';
const writer = 'r5_mat_writer_20261029_q1';
const human = 'r5_human_queue_login_20261030_q1';
const untrusted = 'r5_untrusted_caller_login_20261030_q1';
const roles = [owner, caller, writer, human, untrusted];

export function sealedRoleSql(database: string, cluster: string, fresh: boolean): string {
  if (
    !/^app_test(?:_[a-z0-9]+)*$/.test(database) ||
    database.length > 63 ||
    !/^[1-9][0-9]{15,19}$/.test(cluster)
  )
    throw new Error('无效的专库绑定');
  const create = roles
    .map(
      (name) =>
        `CREATE ROLE "${name}" NOLOGIN ${name === human ? '' : 'NO'}INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD NULL;`,
    )
    .join('\n');
  return `BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL lock_timeout = '4s';
SELECT pg_advisory_xact_lock(hashtextextended('srvf:pg16:sealed-roles', 0));
DO $local_roles$
DECLARE
  expected text[] := ARRAY[${roles.map((r) => "'" + r + "'").join(',')}];
  ids oid[];
BEGIN
  IF current_database() <> '${database}' OR current_user <> 'postgres'
    OR inet_server_addr() IS NOT NULL OR pg_is_in_recovery()
    OR current_setting('server_version_num')::int NOT BETWEEN 160000 AND 169999
    OR (SELECT system_identifier::text FROM pg_control_system()) <> '${cluster}'
    OR NOT EXISTS (SELECT FROM pg_database WHERE datname=current_database()
                   AND datdba='postgres'::regrole AND NOT datistemplate AND datallowconn)
  THEN RAISE EXCEPTION 'wrong isolated target'; END IF;

  IF NOT EXISTS (SELECT FROM pg_authid WHERE rolname=ANY(expected)) THEN
    IF NOT ${fresh ? 'TRUE' : 'FALSE'}
      OR EXISTS (SELECT FROM pg_roles WHERE rolname <> 'postgres' AND rolname !~ '^pg_')
      OR EXISTS (SELECT FROM pg_database WHERE datname NOT IN ('template0','template1','postgres',current_database()))
      OR EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
    THEN RAISE EXCEPTION 'fresh empty isolated template required'; END IF;
    ${create}
    GRANT "${caller}" TO "${human}" WITH INHERIT TRUE;
    GRANT "${caller}" TO "${human}" WITH SET TRUE;
    GRANT "${caller}" TO "${human}" WITH ADMIN FALSE;
    GRANT "${caller}" TO "${untrusted}" WITH INHERIT FALSE;
    GRANT "${caller}" TO "${untrusted}" WITH SET TRUE;
    GRANT "${caller}" TO "${untrusted}" WITH ADMIN FALSE;
    GRANT CONNECT ON DATABASE "${database}" TO "${human}", "${untrusted}";
  END IF;

  SELECT array_agg(oid) INTO ids FROM pg_authid WHERE rolname=ANY(expected);
  IF cardinality(ids) IS DISTINCT FROM 5
    OR EXISTS (SELECT FROM pg_authid WHERE oid=ANY(ids) AND
        (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
         OR rolpassword IS NOT NULL OR rolvaliduntil IS NOT NULL OR rolconnlimit <> -1
         OR rolinherit <> (rolname='${human}')))
    OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole=ANY(ids))
    OR (SELECT count(*) FROM pg_auth_members WHERE roleid=ANY(ids) OR member=ANY(ids)) <> 2
    OR EXISTS (SELECT FROM (VALUES ('${human}'::regrole,TRUE),('${untrusted}'::regrole,FALSE)) AS required(who,inh)
      WHERE NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid='${caller}'::regrole
        AND member=required.who AND inherit_option=required.inh AND set_option AND NOT admin_option
        AND grantor='postgres'::regrole))
    OR (SELECT count(*) FROM pg_database d, LATERAL aclexplode(d.datacl) a
        WHERE d.datname=current_database() AND a.grantee=ANY(ids)) <> 2
    OR (SELECT count(DISTINCT a.grantee) FROM pg_database d, LATERAL aclexplode(d.datacl) a
        WHERE d.datname=current_database() AND a.grantee IN ('${human}'::regrole,'${untrusted}'::regrole)
          AND a.grantor='postgres'::regrole AND a.privilege_type='CONNECT' AND NOT a.is_grantable) <> 2
  THEN RAISE EXCEPTION 'sealed source role mismatch'; END IF;
END
$local_roles$;
COMMIT;
`;
}
