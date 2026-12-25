/** Offline compiler only. No datasource, pg driver, login change or execution.
 * Expected definitions always come from checksum-pinned source, never pg_dump. */
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  HUMAN_CORRECTION_BASE_CATALOG_SQL,
  HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL,
} from '../src/modules/activities/human-correction-trusted-catalog';
import {
  humanCorrectionTargetSha256,
  type HumanCorrectionInstalledConnection,
} from '../src/modules/activities/human-correction-trusted-connection';
import {
  R5_CI_ROLES as roles,
  r5CiMigrationSources,
  correctionPredecessor169,
  correctionPredecessor175,
  r5LaunchSourceBinding,
  type R5LaunchIdentity,
} from '../test/helpers/r5-ci-source-binding';

type Receipt = { reference: string; sha256: string; targetSha256: string };
interface Proofs {
  readonly installation: Receipt;
  readonly authentication: Receipt;
  readonly credentialBindingReference: string;
}
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
const reference = (value: string) =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./-]{1,127}$/.test(value);
const json = (value: unknown) => "'" + JSON.stringify(value).replaceAll("'", "''") + "'::jsonb";

// Shared v2 receipt format. This pure helper never chooses an installation mode.
function receiptCompiler(
  identity: R5LaunchIdentity,
  b: Pick<
    ReturnType<typeof r5LaunchSourceBinding>,
    'base' | 'supplemental' | 'bodySha256' | 'catalogSha256'
  >,
) {
  const role = (name: string) => ({ name, oid: identity.roles[name] });
  const target = {
    approvalReference: identity.approvalReference,
    database: { name: identity.database, oid: identity.databaseOid },
    ordinaryRole: identity.ordinaryRole,
    ownerRole: role(roles.owner),
    writerRole: role(roles.writer),
    sessionRole: role(roles.trusted),
    callerRole: role(roles.caller),
    untrustedRole: role(roles.untrusted),
    source: {
      clusterSystemIdentifier: identity.cluster,
      expectedCatalogSha256: b.catalogSha256,
      installedPreflightBodySha256: b.bodySha256,
      baseCatalog: b.base,
      supplementalCatalog: b.supplemental,
    },
  };
  const targetSha256 = humanCorrectionTargetSha256(target);
  function installedRecord(proofs: Proofs): HumanCorrectionInstalledConnection {
    const receipt = (v: Receipt) => {
      if (
        v.targetSha256 !== targetSha256 ||
        !reference(v.reference) ||
        typeof v.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(v.sha256)
      )
        throw new Error('R5_TARGET_RECEIPT_REQUIRED');
      return { reference: v.reference, sha256: v.sha256 };
    };
    if (
      !proofs?.installation ||
      !proofs.authentication ||
      !reference(proofs.credentialBindingReference) ||
      proofs.installation.reference === proofs.authentication.reference ||
      proofs.installation.sha256 === proofs.authentication.sha256
    )
      throw new Error('R5_DISTINCT_RECEIPTS_REQUIRED');
    return {
      schema: 'srvf-r5-human-correction-installed-connection/v2',
      status: 'INSTALLED_AND_SOURCE_VERIFIED',
      ...target,
      sourceQualificationReference: 'pinned-migrations-and-reviewed-launch-acl',
      installationReceipt: receipt(proofs.installation),
      authenticationReceipt: receipt(proofs.authentication),
      credentialBindingReference: proofs.credentialBindingReference,
    };
  }
  return { targetSha256, installedRecord };
}

/** Validate an independently pinned predecessor. Only the current target can issue records. */
type PreviousRecord = { recordJson: string; recordSha256: string; targetSha256: string };

export function verifyCorrectionPredecessor(identity: R5LaunchIdentity, previous: PreviousRecord) {
  return verifyPrevious(identity, previous, correctionPredecessor169);
}

export function verifyCorrectionPredecessor175(
  identity: R5LaunchIdentity,
  previous: PreviousRecord,
) {
  return verifyPrevious(identity, previous, correctionPredecessor175);
}

function verifyPrevious(
  identity: R5LaunchIdentity,
  previous: PreviousRecord,
  historical: typeof correctionPredecessor169,
) {
  if (
    typeof previous.recordJson !== 'string' ||
    Buffer.byteLength(previous.recordJson) > 2 * 1024 * 1024 ||
    sha(previous.recordJson) !== previous.recordSha256
  )
    throw new Error('R5_PREDECESSOR_FILE_MISMATCH');
  const record = JSON.parse(previous.recordJson) as HumanCorrectionInstalledConnection;
  const binding = historical(identity);
  const { targetSha256, installedRecord } = receiptCompiler(identity, binding);
  if (
    targetSha256 !== previous.targetSha256 ||
    !isDeepStrictEqual(
      record,
      installedRecord({
        installation: { ...record.installationReceipt, targetSha256 },
        authentication: { ...record.authenticationReceipt, targetSha256 },
        credentialBindingReference: record.credentialBindingReference,
      }),
    )
  )
    throw new Error('R5_PREDECESSOR_TARGET_MISMATCH');
  return { record, binding };
}

export function currentCorrectionTarget(identity: R5LaunchIdentity) {
  const binding = r5LaunchSourceBinding(identity);
  return { binding, ...receiptCompiler(identity, binding) };
}

export function compileCorrectionInstallation(identity: R5LaunchIdentity) {
  const { binding: b, targetSha256, installedRecord } = currentCorrectionTarget(identity);
  const normal = identity.ordinaryRole;
  const migrations = r5CiMigrationSources().map(({ name, sha256 }) => ({ name, sha256 }));
  // Only fixed identifiers from the checked-in catalog, never a user-supplied list.
  const names = [...b.base.tables, ...b.supplemental.tables]
    .map((t) => t.name)
    .filter((n) => n !== 'HumanCorrectionJobItem');
  const bodyHash = `(SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
      WHERE oid='public.r5_correction_boundary_preflight()'::regprocedure)`;
  const check = (
    collector: string,
    expected: unknown,
  ) => `IF (${collector.trim().slice(0, -1)}) IS DISTINCT FROM ${json(expected)}
      THEN RAISE EXCEPTION 'R5 catalog differs from approved source'; END IF;`;
  // Executed separately by the installation owner, only after review. The
  // transaction checks the exact target and original NULL guard before any DDL.
  const sql = `BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL search_path=pg_catalog;
SET LOCAL standard_conforming_strings=on;
LOCK TABLE public."AttendanceCorrectionRequest",public."HumanCorrectionJobItem" IN SHARE ROW EXCLUSIVE MODE;
DO $verify$
DECLARE tab text; redundant text;
BEGIN
  IF current_database() IS DISTINCT FROM '${identity.database}'
    OR (SELECT oid FROM pg_database WHERE datname=current_database()) IS DISTINCT FROM ${identity.databaseOid}::oid
    OR (SELECT system_identifier::text FROM pg_control_system()) IS DISTINCT FROM '${identity.cluster}'
    OR (SELECT jsonb_object_agg(rolname,oid::bigint) FROM pg_roles WHERE rolname IN
        ('${Object.values(roles).join("','")}') AND NOT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication)
        AND rolinherit=(rolname='${roles.trusted}')) IS DISTINCT FROM ${json(identity.roles)}
    OR (SELECT count(*) FROM pg_auth_members
        WHERE roleid IN (${Object.values(identity.roles).join(',')})
           OR member IN (${Object.values(identity.roles).join(',')}))<>2
    OR NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid=${identity.roles[roles.caller]}
        AND member=${identity.roles[roles.trusted]} AND inherit_option AND set_option AND NOT admin_option)
    OR NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE roleid=${identity.roles[roles.caller]}
        AND member=${identity.roles[roles.untrusted]} AND NOT inherit_option AND set_option AND NOT admin_option)
    OR NOT EXISTS(SELECT 1 FROM pg_roles WHERE oid=${normal.oid}::oid AND rolname='${normal.name}' AND rolcanlogin
        AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication OR rolinherit)
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=${normal.oid}::oid))
    OR ${bodyHash} IS DISTINCT FROM '${b.unboundBodySha256}'
    OR EXISTS(SELECT 1 FROM public."AttendanceCorrectionRequest")
    OR EXISTS(SELECT 1 FROM public."HumanCorrectionJobItem")
    OR EXISTS(SELECT 1 FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NULL)
    OR (SELECT jsonb_agg(jsonb_build_object('name',migration_name,'sha256',checksum) ORDER BY migration_name COLLATE "C")
        FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NOT NULL) IS DISTINCT FROM ${json(migrations)}
  THEN RAISE EXCEPTION 'R5 initial installation target, ledger or seal mismatch'; END IF;

  -- Remove only duplicate N grants already covered by whole-table privileges.
  -- No GRANT, default ACL mutation, membership, login or table-data changes.
  IF NOT EXISTS(SELECT 1 FROM pg_namespace n, LATERAL aclexplode(n.nspacl) a
                WHERE n.nspname='public' AND a.grantee=0 AND a.privilege_type='USAGE')
    THEN RAISE EXCEPTION 'R5 schema USAGE source mismatch'; END IF;
  IF EXISTS(SELECT 1 FROM pg_namespace n, LATERAL aclexplode(n.nspacl) a
            WHERE n.nspname='public' AND a.grantee=${normal.oid}::oid
            AND (a.is_grantable OR a.privilege_type<>'USAGE'))
    THEN RAISE EXCEPTION 'R5 unexpected ordinary schema privileges'; END IF;
  REVOKE USAGE ON SCHEMA public FROM "${normal.name}" RESTRICT;
  FOREACH tab IN ARRAY ARRAY['${names.join("','")}'] LOOP
    IF EXISTS(SELECT 1 FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
        WHERE NOT has_table_privilege(${normal.oid}::oid,format('public.%I',tab),p)
        OR has_table_privilege(${normal.oid}::oid,format('public.%I',tab),p||' WITH GRANT OPTION'))
      OR EXISTS(SELECT 1 FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
        WHERE c.attrelid=format('public.%I',tab)::regclass AND c.attnum>0 AND NOT c.attisdropped
        AND a.grantee=${normal.oid}::oid AND (a.is_grantable OR a.privilege_type NOT IN ('SELECT','INSERT','UPDATE')))
      THEN RAISE EXCEPTION 'R5 ordinary table ACL differs'; END IF;
    SELECT string_agg(DISTINCT quote_ident(c.attname),',') INTO redundant
      FROM pg_attribute c, LATERAL aclexplode(c.attacl) a
      WHERE c.attrelid=format('public.%I',tab)::regclass AND c.attnum>0 AND NOT c.attisdropped
        AND a.grantee=${normal.oid}::oid AND a.privilege_type IN ('SELECT','INSERT','UPDATE')
        AND NOT a.is_grantable;
    IF redundant IS NOT NULL THEN
      EXECUTE format('REVOKE SELECT (%1$s),INSERT (%1$s),UPDATE (%1$s) ON public.%2$I FROM %3$I RESTRICT',
                    redundant,tab,'${normal.name}');
    END IF;
  END LOOP;
  ${check(HUMAN_CORRECTION_BASE_CATALOG_SQL, b.base)}
  ${check(HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL, b.supplemental)}
END;
$verify$;
${b.ddl}
DO $bound$
BEGIN
  IF ${bodyHash} IS DISTINCT FROM '${b.bodySha256}' THEN RAISE EXCEPTION 'R5 installed preflight source mismatch'; END IF;
END;
$bound$;
SET LOCAL ROLE "${roles.caller}";
SELECT public.r5_correction_boundary_preflight();
COMMIT;
`;
  return { sql, sqlSha256: sha(sql), targetSha256, installedRecord };
}

if (require.main === module) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8')) as {
      identity: R5LaunchIdentity;
      proofs?: Proofs;
    };
    const plan = compileCorrectionInstallation(input.identity);
    switch (process.argv[2]) {
      case 'plan':
        process.stdout.write(
          JSON.stringify({ targetSha256: plan.targetSha256, sqlSha256: plan.sqlSha256 }),
        );
        break;
      case 'sql':
        process.stdout.write(plan.sql);
        break;
      case 'record':
        if (!input.proofs) throw new Error();
        process.stdout.write(JSON.stringify(plan.installedRecord(input.proofs)));
        break;
      default:
        throw new Error();
    }
  } catch {
    process.stderr.write(
      'R5 offline compiler refused input. Check plan, target, source and two independent receipts.\n',
    );
    process.exitCode = 1;
  }
}
