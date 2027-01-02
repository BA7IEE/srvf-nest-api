import { createHash } from 'node:crypto';
import type { FactoryProvider } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  isHumanCorrectionLaunchIdentity,
  isHumanCorrectionOid as validOid,
} from './human-correction-launch-identity';
import { PrismaService } from '../../database/prisma.service';
import {
  HUMAN_CORRECTION_TRUSTED_CONNECTION,
  type HumanCorrectionTrustedConnection,
} from './human-correction-item-authority';
import { HumanCorrectionAuthorityUnavailableError } from './human-correction-intent';
import {
  HUMAN_CORRECTION_BASE_CATALOG_SQL,
  HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL,
  HUMAN_CORRECTION_BASE_TABLES,
  HUMAN_CORRECTION_SUPPLEMENTAL_TABLES,
} from './human-correction-trusted-catalog';

/** Trusted bootstrap input, never HTTP/Job data. The installer supplies only a
 * successful, independently source-reviewed receipt; hashes are integrity pins,
 * not authentication. No credentials or arbitrary SQL/callbacks belong here. */
export const HUMAN_CORRECTION_INSTALLED_CONNECTION = Symbol(
  'HUMAN_CORRECTION_INSTALLED_CONNECTION',
);
export const HUMAN_CORRECTION_APPROVED_TARGET = Symbol('HUMAN_CORRECTION_APPROVED_TARGET');
type Role = { readonly name: string; readonly oid: number };
type Catalog = {
  readonly database: string;
  readonly databaseOid: number;
  readonly tables: readonly { readonly name: string }[];
  readonly functions: readonly {
    readonly signature: string;
    readonly bodyHash: string;
    readonly definer: boolean;
    readonly config: readonly string[] | null;
    readonly language: string;
    readonly kind: string;
    readonly returnType: string;
    readonly set: boolean;
  }[];
  readonly enumTypes: readonly unknown[];
  readonly namespace: unknown;
};
export interface HumanCorrectionInstalledConnection {
  readonly schema: 'srvf-r5-human-correction-installed-connection/v2';
  readonly status: 'INSTALLED_AND_SOURCE_VERIFIED';
  readonly approvalReference: string;
  readonly sourceQualificationReference: string;
  readonly installationReceipt: { readonly reference: string; readonly sha256: string };
  readonly authenticationReceipt: { readonly reference: string; readonly sha256: string };
  readonly credentialBindingReference: string;
  readonly database: Role;
  /** Required at a first-release installation, absent on the isolated P/U protocol fixture. */
  readonly ordinaryRole?: Role;
  readonly ownerRole: Role;
  readonly writerRole: Role;
  readonly sessionRole: Role;
  readonly callerRole: Role;
  readonly untrustedRole: Role;
  readonly source: {
    readonly clusterSystemIdentifier: string;
    readonly expectedCatalogSha256: string;
    readonly installedPreflightBodySha256: string;
    readonly baseCatalog: Catalog;
    readonly supplementalCatalog: Catalog;
  };
}
type Tx = Prisma.TransactionClient;
// 仅这一批受审来源具有此入口。旧版仍由各自的完整目录决定，不能混搭。
const REVIEW_SIGNATURE = 'public.r5_review_completed(text,text,text,text,jsonb)';

// The two frozen catalogs do not list Member, Organization, memberships or
// the new evidence relation. Check effective rights and the immutable gates
// in the same transaction. No runtime values are used to derive expected ACLs.
async function assertReviewBoundary(tx: Tx) {
  const rows = await tx.$queryRaw<{ safe: boolean }[]>`/* human-correction-trust:review */
    WITH executor AS (
      SELECT oid FROM pg_catalog.pg_roles WHERE rolname='r5_review_executor_20270101'
        AND NOT (rolsuper OR rolcanlogin OR rolinherit OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
    ), client AS (
      SELECT oid,rolname FROM pg_catalog.pg_roles WHERE rolname IN (
        'r5_boundary_caller_h7c6','r5_human_queue_login_20261030_q1','r5_untrusted_caller_login_20261030_q1')
    ), limits(relation, readable) AS (VALUES
      ('Member', ARRAY['id','status','deletedAt']),
      ('User', ARRAY['id','memberId','status','deletedAt']),
      ('Organization', ARRAY['id','status','deletedAt']),
      ('member_organization_memberships', ARRAY['memberId','organizationId','membershipType','status','deletedAt','startedAt','endedAt']),
      ('AttendanceCorrectionStep', ARRAY['correctionRequestId','baseSettlementVersionId','activityId','settlementRunId',
        'baseClosureRevision','requestVersion','previousVersion','previousAction','stageCode','actionCode',
        'runStatus','actorUserId','actorMemberId','operationHash','note','createdAt'])
    ), projections AS (
      SELECT t.oid,t.relowner,t.relname,t.relacl,t.reloptions
      FROM pg_catalog.pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind='v'
        AND t.relname IN ('r5_review_lookup','r5_review_append')
    ), relations AS (
      SELECT t.oid,t.relname,t.relrowsecurity,t.relforcerowsecurity,t.relowner,l.readable
      FROM pg_catalog.pg_class t LEFT JOIN limits l ON t.relname=l.relation
      WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','v','m','p','f')
    )
    SELECT session_user='r5_human_queue_login_20261030_q1' AND current_user='r5_boundary_caller_h7c6'
      AND (SELECT count(*) FROM client)=3
      AND f.proowner='postgres'::regrole AND NOT f.prosecdef
      AND NOT pg_catalog.has_function_privilege(x.oid,f.oid,'EXECUTE')
      AND (SELECT count(*) FROM projections WHERE relowner=x.oid)=2
      AND NOT EXISTS (SELECT 1 FROM projections v WHERE
        NOT coalesce(v.reloptions @> ARRAY['security_barrier=true'],false)
        OR (v.relname='r5_review_append' AND NOT coalesce(v.reloptions @> ARRAY['check_option=local'],false))
        OR coalesce(pg_catalog.cardinality(v.relacl),0)<>1
        OR NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(v.relacl) g
          WHERE g.grantee='r5_human_queue_login_20261030_q1'::regrole AND g.grantor=x.oid
            AND NOT g.is_grantable AND g.privilege_type=CASE v.relname
              WHEN 'r5_review_lookup' THEN 'SELECT' ELSE 'INSERT' END)
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=v.oid AND a.attnum>0
            AND (a.attisdropped OR a.attacl IS NOT NULL))
        OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=v.oid)
        OR (SELECT count(*) FROM pg_catalog.pg_rewrite w WHERE w.ev_class=v.oid)<>1)
      AND NOT EXISTS (SELECT 1 FROM projections v CROSS JOIN client c WHERE
        pg_catalog.has_any_column_privilege(c.oid,v.oid,'SELECT') IS DISTINCT FROM
          (v.relname='r5_review_lookup' AND c.rolname='r5_human_queue_login_20261030_q1')
        OR pg_catalog.has_any_column_privilege(c.oid,v.oid,'INSERT') IS DISTINCT FROM
          (v.relname='r5_review_append' AND c.rolname='r5_human_queue_login_20261030_q1')
        OR pg_catalog.has_any_column_privilege(c.oid,v.oid,'UPDATE,REFERENCES')
        OR pg_catalog.has_table_privilege(c.oid,v.oid,'DELETE,TRUNCATE,TRIGGER'))
      AND NOT pg_catalog.has_schema_privilege(x.oid,'public','CREATE')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=x.oid OR roleid=x.oid)
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_shdepend d WHERE d.refclassid='pg_authid'::regclass
        AND d.refobjid=x.oid AND d.deptype='o' AND NOT (d.classid='pg_class'::regclass
          AND d.dbid=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
          AND d.objid IN (SELECT oid FROM projections)))
      AND NOT EXISTS (SELECT 1 FROM client c WHERE
        pg_catalog.has_function_privilege(c.oid,f.oid,'EXECUTE')
          IS DISTINCT FROM (c.rolname='r5_human_queue_login_20261030_q1')
        OR pg_catalog.pg_has_role(c.oid,x.oid,'SET')
        OR pg_catalog.has_any_column_privilege(c.oid,'public."AttendanceCorrectionStep"','SELECT,INSERT,UPDATE,REFERENCES')
        OR pg_catalog.has_table_privilege(c.oid,'public."AttendanceCorrectionStep"','DELETE,TRUNCATE,TRIGGER')
        OR pg_catalog.has_any_column_privilege(c.oid,'public.member_organization_memberships','SELECT,INSERT,UPDATE,REFERENCES')
        OR pg_catalog.has_any_column_privilege(c.oid,'public."Member"','UPDATE')
        OR pg_catalog.has_any_column_privilege(c.oid,'public."Organization"','UPDATE')
        OR pg_catalog.has_any_column_privilege(c.oid,'public."User"','UPDATE'))
      AND (SELECT count(*) FROM relations WHERE readable IS NOT NULL)=5
      AND NOT EXISTS (SELECT 1 FROM relations t WHERE
        pg_catalog.has_table_privilege(x.oid,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
        OR (t.readable IS NULL AND pg_catalog.has_any_column_privilege(x.oid,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
        OR (t.readable IS NOT NULL AND (t.relrowsecurity OR t.relforcerowsecurity OR t.relowner=x.oid
          OR (SELECT count(*) FROM pg_catalog.pg_attribute a WHERE a.attrelid=t.oid
            AND a.attnum>0 AND NOT a.attisdropped AND a.attname=ANY(t.readable))<>cardinality(t.readable)
          OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=t.oid
            AND a.attnum>0 AND NOT a.attisdropped AND (
              pg_catalog.has_column_privilege(x.oid,t.oid,a.attnum,'SELECT') IS DISTINCT FROM (a.attname=ANY(t.readable))
              OR pg_catalog.has_column_privilege(x.oid,t.oid,a.attnum,'INSERT') IS DISTINCT FROM
                (t.relname='AttendanceCorrectionStep' AND a.attname=ANY(t.readable))
              OR pg_catalog.has_column_privilege(x.oid,t.oid,a.attnum,'UPDATE') IS DISTINCT FROM
                (t.relname IN ('Member','Organization','User') AND a.attname='id')
              OR pg_catalog.has_column_privilege(x.oid,t.oid,a.attnum,'REFERENCES')
              OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(a.attacl) g
                WHERE g.grantee=x.oid AND g.is_grantable))))))
      AND (SELECT count(*)=3 AND bool_and(tgenabled='O' AND tgqual IS NULL AND tgnargs=0 AND
          ((tgname='acs_anchor' AND tgtype=7 AND tgfoid='public.check_correction_step_anchor()'::regprocedure)
          OR (tgname='acs_immutable' AND tgtype=26 AND tgfoid='public.deny_correction_step_mutation()'::regprocedure)
          OR (tgname='acs_no_truncate' AND tgtype=34 AND tgfoid='public.deny_correction_step_mutation()'::regprocedure)))
        FROM pg_catalog.pg_trigger WHERE tgrelid='public."AttendanceCorrectionStep"'::regclass AND NOT tgisinternal)
      AS safe
    FROM executor x JOIN pg_catalog.pg_proc f ON f.oid=pg_catalog.to_regprocedure(${REVIEW_SIGNATURE})`;
  if (rows.length !== 1 || rows[0]?.safe !== true) return fail('LIVE_REVIEW_BOUNDARY');
}

type Profile = {
  sessionUser: string;
  currentUser: string;
  databaseName: string;
  databaseOid: string;
  sessionOid: string;
  callerOid: string;
  untrustedOid: string;
  ownerOid: string;
  writerOid: string;
  ownersQualified: boolean;
  trustedQualified: boolean;
  untrustedQualified: boolean;
  canReadClusterAsSession: boolean;
  preflightBodySha256: string;
  searchPath: string;
};
export class HumanCorrectionQualificationError extends HumanCorrectionAuthorityUnavailableError {
  constructor(readonly stage: string) {
    super();
  }
}
const fail = (stage: string): never => {
  throw new HumanCorrectionQualificationError(stage);
};
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const digest = (value: unknown): string => hash(canonical(value));
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  // Prisma JSON and injected JSON may cross a VM realm (e.g. Nest's test
  // runner); canonical bytes must not depend on that realm's Object prototype.
  if (
    value &&
    typeof value === 'object' &&
    Object.prototype.toString.call(value) === '[object Object]'
  )
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key))}`)
      .join(',')}}`;
  return fail('NON_CANONICAL_BINDING');
}
export function humanCorrectionCatalogSha256(base: unknown, supplemental: unknown) {
  return digest({ base, supplemental });
}
const validHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validReference = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

/** Compile this pin offline from the separately reviewed target and source.
 * The runtime compares it to the installation. It never obtains the expected
 * value from that installation or by observing the connected database. */
export function humanCorrectionTargetSha256(
  input: Pick<
    HumanCorrectionInstalledConnection,
    | 'approvalReference'
    | 'database'
    | 'ordinaryRole'
    | 'ownerRole'
    | 'writerRole'
    | 'sessionRole'
    | 'callerRole'
    | 'untrustedRole'
  > & {
    readonly source: Pick<
      HumanCorrectionInstalledConnection['source'],
      'clusterSystemIdentifier' | 'expectedCatalogSha256' | 'installedPreflightBodySha256'
    >;
  },
) {
  return digest({
    schema: 'srvf-r5-correction-target/v2',
    approvalReference: input.approvalReference,
    database: input.database,
    ordinary: input.ordinaryRole ?? null,
    owner: input.ownerRole,
    writer: input.writerRole,
    session: input.sessionRole,
    caller: input.callerRole,
    untrusted: input.untrustedRole,
    cluster: input.source.clusterSystemIdentifier,
    catalog: input.source.expectedCatalogSha256,
    preflight: input.source.installedPreflightBodySha256,
  });
}

function frozenInstallation(
  input: HumanCorrectionInstalledConnection,
  approvedTargetSha256: string | null,
) {
  // Detach the reviewed record: later mutation of an injected object cannot
  // change expected roles, catalog or receipt while a worker is running.
  let r: HumanCorrectionInstalledConnection;
  try {
    r = JSON.parse(canonical(input)) as HumanCorrectionInstalledConnection;
    const roles = [r.ownerRole, r.writerRole, r.sessionRole, r.callerRole, r.untrustedRole];
    if (
      r.schema !== 'srvf-r5-human-correction-installed-connection/v2' ||
      r.status !== 'INSTALLED_AND_SOURCE_VERIFIED' ||
      !validReference(r.approvalReference) ||
      !validReference(r.sourceQualificationReference) ||
      !validReference(r.credentialBindingReference) ||
      !validReference(r.installationReceipt.reference) ||
      !validHash(r.installationReceipt.sha256) ||
      !validReference(r.authenticationReceipt.reference) ||
      !validHash(r.authenticationReceipt.sha256) ||
      r.installationReceipt.reference === r.authenticationReceipt.reference ||
      r.installationReceipt.sha256 === r.authenticationReceipt.sha256 ||
      typeof r.database.name !== 'string' ||
      !/^[a-z][a-z0-9_]{0,62}$/.test(r.database.name) ||
      !validHash(approvedTargetSha256) ||
      humanCorrectionTargetSha256(r) !== approvedTargetSha256 ||
      (r.ordinaryRole !== undefined &&
        (!isHumanCorrectionLaunchIdentity(r.database.name, r.ordinaryRole) ||
          roles.some((role) => role.oid === r.ordinaryRole?.oid))) ||
      r.ownerRole.name !== 'r5_boundary_owner_h7c6' ||
      r.writerRole.name !== 'r5_mat_writer_20261029_q1' ||
      r.sessionRole.name !== 'r5_human_queue_login_20261030_q1' ||
      r.callerRole.name !== 'r5_boundary_caller_h7c6' ||
      r.untrustedRole.name !== 'r5_untrusted_caller_login_20261030_q1' ||
      [r.database, ...roles].some((role) => !validOid(role.oid)) ||
      new Set(roles.map((role) => role.oid)).size !== roles.length ||
      typeof r.source.clusterSystemIdentifier !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(r.source.clusterSystemIdentifier) ||
      !validHash(r.source.expectedCatalogSha256) ||
      !validHash(r.source.installedPreflightBodySha256)
    )
      return fail('INSTALLATION_RECORD');
    for (const [catalog, tables] of [
      [r.source.baseCatalog, HUMAN_CORRECTION_BASE_TABLES],
      [r.source.supplementalCatalog, HUMAN_CORRECTION_SUPPLEMENTAL_TABLES],
    ] as const) {
      if (
        catalog.database !== r.database.name ||
        catalog.databaseOid !== r.database.oid ||
        !Array.isArray(catalog.tables) ||
        !Array.isArray(catalog.functions) ||
        !Array.isArray(catalog.enumTypes) ||
        !catalog.namespace ||
        canonical(catalog.tables.map((x: Catalog['tables'][number]) => x.name).sort()) !==
          canonical([...tables].sort()) ||
        new Set(catalog.functions.map((f: Catalog['functions'][number]) => f.signature)).size !==
          catalog.functions.length ||
        catalog.functions.filter(
          (f: Catalog['functions'][number]) =>
            f.signature === 'public.r5_correction_boundary_preflight()' &&
            f.bodyHash === 'INSTALLER_SOURCE_PIN' &&
            f.definer === false &&
            canonical(f.config) === canonical(['search_path=pg_catalog']) &&
            f.language === 'plpgsql' &&
            f.kind === 'f' &&
            f.returnType === 'void' &&
            f.set === false,
        ).length !== 1
      )
        return fail('SOURCE_CATALOG_RECORD');
    }
    if (
      canonical(r.source.baseCatalog.functions) !==
        canonical(r.source.supplementalCatalog.functions) ||
      canonical(r.source.baseCatalog.namespace) !==
        canonical(r.source.supplementalCatalog.namespace) ||
      humanCorrectionCatalogSha256(r.source.baseCatalog, r.source.supplementalCatalog) !==
        r.source.expectedCatalogSha256
    )
      return fail('SOURCE_CATALOG_DIGEST');
  } catch {
    return fail('INSTALLATION_RECORD');
  }
  return r;
}

/** Builds no client, opens no connection and never changes pool settings. P's
 * reviewed credentials/startup role C must already belong to this exact client. */
export function createHumanCorrectionTrustedConnection(
  client: PrismaService,
  installed: HumanCorrectionInstalledConnection | null | undefined,
  approvedTargetSha256: string | null,
): HumanCorrectionTrustedConnection | null {
  if (installed == null) return null;
  const r = frozenInstallation(installed, approvedTargetSha256);
  const reviewSource = r.source.baseCatalog.functions.some((f) => f.signature === REVIEW_SIGNATURE);
  const profile = async (tx: Tx, current: string) => {
    const rows = await tx.$queryRaw<Profile[]>`/* human-correction-trust:profile */
      SELECT session_user::text AS "sessionUser",current_user::text AS "currentUser",
        current_database() AS "databaseName",d.oid::text AS "databaseOid",
        o.oid::text AS "ownerOid", w.oid::text AS "writerOid",
        (NOT(o.rolsuper OR o.rolcanlogin OR o.rolinherit OR o.rolcreatedb OR o.rolcreaterole OR o.rolbypassrls OR o.rolreplication)
          AND NOT(w.rolsuper OR w.rolcanlogin OR w.rolinherit OR w.rolcreatedb OR w.rolcreaterole OR w.rolbypassrls OR w.rolreplication)
          AND (SELECT count(*) FROM pg_catalog.pg_auth_members m
               WHERE m.roleid IN (o.oid,w.oid,c.oid,p.oid,u.oid)
                  OR m.member IN (o.oid,w.oid,c.oid,p.oid,u.oid))=2
        ) AS "ownersQualified",
        p.oid::text AS "sessionOid",c.oid::text AS "callerOid",u.oid::text AS "untrustedOid",
        (p.rolcanlogin AND p.rolinherit AND NOT c.rolcanlogin AND NOT c.rolinherit AND p.oid<>c.oid
          AND NOT(p.rolsuper OR p.rolcreatedb OR p.rolcreaterole OR p.rolbypassrls OR p.rolreplication)
          AND NOT(c.rolsuper OR c.rolcreatedb OR c.rolcreaterole OR c.rolbypassrls OR c.rolreplication)
          AND (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member=p.oid)=1
          AND EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=p.oid AND roleid=c.oid
            AND set_option AND inherit_option AND NOT admin_option)
          AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=c.oid)
          AND NOT pg_catalog.pg_has_role(c.oid,p.oid,'SET')
        ) AS "trustedQualified",
        (u.rolcanlogin AND NOT u.rolinherit
          AND NOT(u.rolsuper OR u.rolcreatedb OR u.rolcreaterole OR u.rolbypassrls OR u.rolreplication)
          AND (SELECT count(*) FROM pg_catalog.pg_auth_members WHERE member=u.oid)=1
          AND EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=u.oid AND roleid=c.oid
            AND set_option AND NOT inherit_option AND NOT admin_option)
          AND NOT pg_catalog.pg_has_role(u.oid,p.oid,'SET')
          AND NOT pg_catalog.has_any_column_privilege(u.oid,'public."ActivityBatchJobItem"','SELECT,INSERT,UPDATE,REFERENCES')
          AND NOT pg_catalog.has_table_privilege(u.oid,'public."ActivityBatchJobItem"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          AND NOT pg_catalog.has_any_column_privilege(u.oid,'public."HumanCorrectionJobItem"','SELECT,INSERT,UPDATE,REFERENCES')
          AND NOT pg_catalog.has_table_privilege(u.oid,'public."HumanCorrectionJobItem"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
        ) AS "untrustedQualified",
        pg_catalog.has_function_privilege(p.oid,'pg_catalog.pg_control_system()','EXECUTE') AS "canReadClusterAsSession",
        (SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(prosrc,'UTF8')),'hex')
          FROM pg_catalog.pg_proc WHERE oid='public.r5_correction_boundary_preflight()'::regprocedure) AS "preflightBodySha256",
        pg_catalog.current_setting('search_path') AS "searchPath"
      FROM pg_catalog.pg_roles p CROSS JOIN pg_catalog.pg_roles c CROSS JOIN pg_catalog.pg_roles u
        CROSS JOIN pg_catalog.pg_roles o CROSS JOIN pg_catalog.pg_roles w
        CROSS JOIN pg_catalog.pg_database d
      WHERE p.rolname=session_user AND c.rolname=${r.callerRole.name}
        AND o.rolname=${r.ownerRole.name} AND w.rolname=${r.writerRole.name}
        AND u.rolname=${r.untrustedRole.name} AND d.datname=current_database()`;
    const row = rows[0];
    if (
      rows.length !== 1 ||
      !row ||
      row.sessionUser !== r.sessionRole.name ||
      row.currentUser !== current ||
      row.databaseName !== r.database.name ||
      row.databaseOid !== String(r.database.oid) ||
      row.sessionOid !== String(r.sessionRole.oid) ||
      row.callerOid !== String(r.callerRole.oid) ||
      row.ownerOid !== String(r.ownerRole.oid) ||
      row.writerOid !== String(r.writerRole.oid) ||
      row.ownersQualified !== true ||
      row.untrustedOid !== String(r.untrustedRole.oid) ||
      row.trustedQualified !== true ||
      row.untrustedQualified !== true ||
      row.preflightBodySha256 !== r.source.installedPreflightBodySha256 ||
      typeof row.searchPath !== 'string'
    )
      return fail('LIVE_IDENTITY_OR_PREFLIGHT');
    return row;
  };
  return Object.freeze({
    client,
    approvalReference: r.approvalReference,
    sourceQualificationReference: r.sourceQualificationReference,
    database: Object.freeze(r.database),
    ordinaryRole: r.ordinaryRole && Object.freeze(r.ordinaryRole),
    sessionRole: Object.freeze(r.sessionRole),
    callerRole: Object.freeze(r.callerRole),
    source: Object.freeze({
      clusterSystemIdentifier: r.source.clusterSystemIdentifier,
      expectedCatalogSha256: r.source.expectedCatalogSha256,
      installedPreflightBodySha256: r.source.installedPreflightBodySha256,
    }),
    async qualifyInTx(tx: Tx) {
      try {
        const before = await profile(tx, r.callerRole.name);
        // This permission is NOT assumed or granted by the provider. If P has
        // no approved existing read, activation stays closed; no expected value
        // or privileged observer is substituted for the live cluster read.
        if (before.canReadClusterAsSession !== true) return fail('CLUSTER_READ_UNAVAILABLE');
        await tx.$executeRaw`SET LOCAL ROLE NONE`;
        let cluster: string;
        try {
          await profile(tx, r.sessionRole.name);
          const rows = await tx.$queryRaw<
            { systemIdentifier: string }[]
          >`/* human-correction-trust:cluster */
            SELECT system_identifier::text AS "systemIdentifier" FROM pg_catalog.pg_control_system()`;
          if (
            rows.length !== 1 ||
            !rows[0] ||
            rows[0].systemIdentifier !== r.source.clusterSystemIdentifier
          )
            return fail('LIVE_CLUSTER');
          cluster = rows[0].systemIdentifier;
        } finally {
          await tx.$queryRaw`SELECT pg_catalog.set_config('role',${r.callerRole.name},true)`;
        }
        await profile(tx, r.callerRole.name);
        await tx.$queryRaw`SELECT pg_catalog.set_config('search_path','pg_catalog',true)`;
        try {
          const baseRows = await tx.$queryRaw<Record<string, unknown>[]>(
            Prisma.raw(HUMAN_CORRECTION_BASE_CATALOG_SQL),
          );
          const supplementalRows = await tx.$queryRaw<Record<string, unknown>[]>(
            Prisma.raw(HUMAN_CORRECTION_SUPPLEMENTAL_CATALOG_SQL),
          );
          if (
            baseRows.length !== 1 ||
            supplementalRows.length !== 1 ||
            Object.keys(baseRows[0] ?? {}).length !== 1 ||
            Object.keys(supplementalRows[0] ?? {}).length !== 1
          )
            return fail('LIVE_CATALOG_SHAPE');
          const base = Object.values(baseRows[0])[0],
            supplemental = Object.values(supplementalRows[0])[0];
          const actualHash = humanCorrectionCatalogSha256(base, supplemental);
          if (
            canonical(base) !== canonical(r.source.baseCatalog) ||
            canonical(supplemental) !== canonical(r.source.supplementalCatalog) ||
            actualHash !== r.source.expectedCatalogSha256
          )
            return fail('LIVE_CATALOG');
          if (reviewSource) await assertReviewBoundary(tx);
          // Body and all metadata were matched BEFORE executing this installed
          // INVOKER guard. Its original checks remain under C on the same tx.
          await tx.$queryRaw`/* human-correction-trust:preflight */ SELECT public.r5_correction_boundary_preflight()::text AS validated`;
          const after = await profile(tx, r.callerRole.name);
          return {
            databaseName: after.databaseName,
            databaseOid: after.databaseOid,
            clusterSystemIdentifier: cluster,
            expectedCatalogSha256: actualHash,
            installedPreflightBodySha256: after.preflightBodySha256,
          };
        } finally {
          await tx.$queryRaw`SELECT pg_catalog.set_config('search_path',${before.searchPath},true)`;
        }
      } catch (error) {
        if (error instanceof HumanCorrectionQualificationError) throw error;
        // No SQL, URL, credentials or arbitrary upstream exception in outward errors.
        throw new HumanCorrectionQualificationError('LIVE_QUALIFICATION_FAILED');
      }
    },
  });
}

export const humanCorrectionTrustedConnectionProvider: FactoryProvider<HumanCorrectionTrustedConnection | null> =
  {
    provide: HUMAN_CORRECTION_TRUSTED_CONNECTION,
    inject: [
      PrismaService,
      HUMAN_CORRECTION_INSTALLED_CONNECTION,
      HUMAN_CORRECTION_APPROVED_TARGET,
    ],
    useFactory: createHumanCorrectionTrustedConnection,
  };
export const humanCorrectionTrustedConnectionProviders = [
  { provide: HUMAN_CORRECTION_INSTALLED_CONNECTION, useValue: null },
  { provide: HUMAN_CORRECTION_APPROVED_TARGET, useValue: null },
  humanCorrectionTrustedConnectionProvider,
];
