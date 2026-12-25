/** Offline 169 -> 173 or 173/175 -> 178. Never connects, runs migrations or adjusts access. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  HUMAN_CORRECTION_BASE_CATALOG_SQL,
  HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL,
} from '../src/modules/activities/human-correction-trusted-catalog';
import {
  R5_CI_ROLES as roles,
  r5CiMigrationSources,
  type R5LaunchIdentity,
} from '../test/helpers/r5-ci-source-binding';
import {
  currentCorrectionTarget,
  verifyCorrectionPredecessor,
  verifyCorrectionPredecessor175,
} from './r5-correction-installation';

type Source = ReturnType<typeof verifyCorrectionPredecessor>['binding'];
type Proofs = Parameters<ReturnType<typeof currentCorrectionTarget>['installedRecord']>[0];
interface UpgradeInput {
  identity: R5LaunchIdentity;
  previous: Parameters<typeof verifyCorrectionPredecessor>[1] & { approvalReference: string };
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const json = (x: unknown) => "'" + JSON.stringify(x).replaceAll("'", "''") + "'::jsonb";
const beforeDigest = '2e0e003c93dfd0663cf3e39eabbd80574797f304512fa309973e64c70a9f17ae';
const afterDigest = '1adb80bf14355b638c2d56574cab855ef109af7e37d086ab7d0b545b3b4f2d34';

const digest175 = '80a33dc6f748ad498aa028ce6cbe10d1f1b220ac6afb20d0ff9b7b5a8082c94f';
const digest178 = '09feeca76e5414f6f358718851b9f3b0f618ca633f8400df343808c30cc643b9';

// Installation requires NOLOGIN and empty queues. A qualified live installation
// has P and U enabled. Never disable either role or clear a queue to re-run it.
function guard(
  id: R5LaunchIdentity,
  migrations: readonly { name: string; sha256: string }[],
  source: Source,
  bodySha256: string,
) {
  const n = id.ordinaryRole;
  const ids = Object.values(id.roles).join(',');
  const catalog = (collector: string, expected: unknown) => {
    if (!collector.trim().endsWith(';')) throw new Error('R5_COLLECTOR_TERMINATOR');
    return `IF (${collector.trim().slice(0, -1)}) IS DISTINCT FROM ${json(expected)}
    THEN RAISE EXCEPTION 'R5 protected catalog or privileges differ'; END IF;`;
  };
  return `DO $check$
BEGIN
  IF current_setting('server_version_num')::integer NOT BETWEEN 160000 AND 169999
    OR current_database() IS DISTINCT FROM '${id.database}'
    OR (SELECT oid FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM ${id.databaseOid}::oid
    OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM '${id.cluster}'
    OR EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
      AND pid<>pg_backend_pid() AND backend_type='client backend')
    OR EXISTS (SELECT 1 FROM pg_prepared_xacts WHERE database=current_database())
  THEN RAISE EXCEPTION 'R5 target differs or database is not quiescent'; END IF;

  IF (SELECT jsonb_object_agg(rolname,oid::bigint) FROM pg_roles
        WHERE oid IN (${ids}) AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
        AND rolcanlogin=(rolname IN ('${roles.trusted}','${roles.untrusted}'))
        AND rolinherit=(rolname='${roles.trusted}')
        AND (NOT rolcanlogin OR (rolvaliduntil IS NULL OR rolvaliduntil>clock_timestamp())))
        IS DISTINCT FROM ${json(id.roles)}
    OR (SELECT count(*) FROM pg_auth_members WHERE roleid IN (${ids}) OR member IN (${ids}))<>2
    OR NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid=${id.roles[roles.caller]}
        AND member=${id.roles[roles.trusted]} AND inherit_option AND set_option AND NOT admin_option)
    OR NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid=${id.roles[roles.caller]}
        AND member=${id.roles[roles.untrusted]} AND NOT inherit_option AND set_option AND NOT admin_option)
    OR NOT has_function_privilege(${id.roles[roles.trusted]}::oid,'pg_catalog.pg_control_system()','EXECUTE')
    OR NOT has_function_privilege(${n.oid}::oid,'pg_catalog.pg_control_system()','EXECUTE')
    OR EXISTS(SELECT 1 FROM pg_proc p WHERE p.pronamespace='public'::regnamespace
        AND p.proname IN ('r5_correction_boundary_preflight','r5_correction_begin_phase',
          'r5_correction_materialize_phase','r5_correction_seal_phase')
        AND has_function_privilege(${n.oid}::oid,p.oid,'EXECUTE'))
    OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${n.oid}::oid AND rolname='${n.name}' AND rolcanlogin
        AND (rolvaliduntil IS NULL OR rolvaliduntil>clock_timestamp())
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit)
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=${n.oid}::oid))
  THEN RAISE EXCEPTION 'R5 role or membership mismatch'; END IF;

  IF EXISTS(SELECT 1 FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NULL)
    OR (SELECT jsonb_agg(jsonb_build_object('name',migration_name,'sha256',checksum) ORDER BY migration_name COLLATE "C")
        FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NOT NULL)
       IS DISTINCT FROM ${json(migrations)}
  THEN RAISE EXCEPTION 'R5 expected exactly ${migrations.length} reviewed migrations'; END IF;

  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
       WHERE oid='public.r5_correction_boundary_preflight()'::regprocedure)
      IS DISTINCT FROM '${bodySha256}'
  THEN RAISE EXCEPTION 'R5 unexpected preflight body or already upgraded'; END IF;
  ${catalog(HUMAN_CORRECTION_BASE_CATALOG_SQL, source.base)}
  ${catalog(HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL, source.supplemental)}
END;
$check$;`;
}

const settings = `SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='45s';
SET LOCAL search_path=pg_catalog;
SET LOCAL standard_conforming_strings=on;`;
const finish = `SET LOCAL ROLE "${roles.caller}";
SELECT public.r5_correction_boundary_preflight();
COMMIT;
`;

export function compileCorrectionUpgrade({ identity, previous }: UpgradeInput) {
  const all = r5CiMigrationSources().map(({ name, sha256 }) => ({ name, sha256 }));
  const prefix = all.slice(0, 169);
  if (
    all.length !== 173 ||
    sha(JSON.stringify(prefix)) !== beforeDigest ||
    sha(JSON.stringify(all)) !== afterDigest
  )
    throw new Error('R5_UNREVIEWED_UPGRADE_PATH');
  const result = compileTransition({ identity, previous }, all, false);
  const check169 = result.check(169);
  return {
    check169,
    sql: result.sql,
    installedRecord: result.installedRecord,
    plan: {
      previousTargetSha256: previous.targetSha256,
      previousRecordSha256: previous.recordSha256,
      check169Sha256: sha(check169),
      sqlSha256: result.plan.sqlSha256,
      targetSha256: result.plan.targetSha256,
    },
  };
}

export function compileCorrectionUpgrade178({ identity, previous }: UpgradeInput) {
  const all = r5CiMigrationSources().map(({ name, sha256 }) => ({ name, sha256 }));
  if (
    all.length !== 178 ||
    sha(JSON.stringify(all.slice(0, 173))) !== afterDigest ||
    sha(JSON.stringify(all.slice(0, 175))) !== digest175 ||
    sha(JSON.stringify(all)) !== digest178
  )
    throw new Error('R5_UNREVIEWED_UPGRADE_PATH');
  const result = compileTransition({ identity, previous }, all, true);
  const check173 = result.check(173);
  const check175 = result.check(175);
  return {
    check173,
    check175,
    sql: result.sql,
    installedRecord: result.installedRecord,
    plan: { ...result.plan, check173Sha256: sha(check173), check175Sha256: sha(check175) },
  };
}

function compileTransition(
  { identity, previous }: UpgradeInput,
  all: readonly { name: string; sha256: string }[],
  to178: boolean,
) {
  if (identity.approvalReference === previous.approvalReference)
    throw new Error('R5_NEW_APPROVAL_REQUIRED');
  const verify = to178 ? verifyCorrectionPredecessor175 : verifyCorrectionPredecessor;
  const { binding: old, record } = verify(
    { ...identity, approvalReference: previous.approvalReference },
    previous,
  );
  const { binding: next, targetSha256, installedRecord: issue } = currentCorrectionTarget(identity);
  if (old.bodySha256 === next.bodySha256 || old.catalogSha256 === next.catalogSha256)
    throw new Error('R5_UNEXPECTED_UPGRADE_SOURCE');

  const tables = [
    ...new Set([...next.base.tables, ...next.supplemental.tables].map((t) => t.name)),
    '_prisma_migrations',
    ...(to178 ? ['MemberProfile', 'organization_positions', 'MemberAccountGrantItem'] : []),
  ];
  if (!tables.every((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
    throw new Error('R5_UNEXPECTED_RELATION_NAME');
  const check = (from: 169 | 173 | 175) => `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
${settings}
${guard(identity, all.slice(0, from), old, old.bodySha256)}
${finish}`;

  // The full new ledger and both new catalogs must already match, but the
  // preflight must still be the exact predecessor. Replace only that function.
  const sql = `BEGIN;
${settings}
LOCK TABLE ${tables
    .sort()
    .map((name) => `public."${name}"`)
    .join(',')} IN SHARE ROW EXCLUSIVE MODE;
${guard(identity, all, next, old.bodySha256)}
${next.ddl}
${guard(identity, all, next, next.bodySha256)}
${finish}`;
  function installedRecord(proofs: Proofs) {
    const result = issue(proofs);
    for (const oldProof of [record.installationReceipt, record.authenticationReceipt]) {
      if (
        [result.installationReceipt, result.authenticationReceipt].some(
          (p) => p.reference === oldProof.reference || p.sha256 === oldProof.sha256,
        )
      )
        throw new Error('R5_REUSED_RECEIPT');
    }
    return result;
  }
  return {
    check,
    sql,
    installedRecord,
    plan: {
      previousTargetSha256: previous.targetSha256,
      previousRecordSha256: previous.recordSha256,
      sqlSha256: sha(sql),
      targetSha256,
    },
  };
}

if (require.main === module) {
  const to178 = process.argv[2] === '178';
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as UpgradeInput & { proofs?: Proofs };
    const upgrade = to178 ? compileCorrectionUpgrade178(input) : compileCorrectionUpgrade(input);
    if (process.argv.length !== (to178 ? 4 : 3)) throw new Error();
    switch (process.argv[to178 ? 3 : 2]) {
      case 'plan':
        process.stdout.write(JSON.stringify(upgrade.plan));
        break;
      case 'check173':
        if (!('check173' in upgrade)) throw new Error();
        process.stdout.write(upgrade.check173);
        break;
      case 'check175':
        if (!('check175' in upgrade)) throw new Error();
        process.stdout.write(upgrade.check175);
        break;
      case 'check169':
        if (!('check169' in upgrade)) throw new Error();
        process.stdout.write(upgrade.check169);
        break;
      case 'sql':
        process.stdout.write(upgrade.sql);
        break;
      case 'record':
        if (!input.proofs) throw new Error();
        process.stdout.write(JSON.stringify(upgrade.installedRecord(input.proofs)));
        break;
      default:
        throw new Error();
    }
  } catch (e) {
    const reason =
      e instanceof Error && /^R5_[A-Z0-9_]+$/.test(e.message) ? e.message : 'INVALID_INPUT';
    process.stderr.write(
      `R5 ${to178 ? '173/175 -> 178' : '169 -> 173'} refused (${reason}). Verify both approvals, the original file and fresh receipts.\n`,
    );
    process.exitCode = 1;
  }
}
