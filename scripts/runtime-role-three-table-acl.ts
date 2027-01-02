/**
 * Offline compiler for item 76: production drill / go-live checks of the six
 * database roles (five authoritative sealed R5 roles plus the trusted review
 * executor), the three reviewed migration applications, and one-time full-table
 * DML supplementation for exactly four API-owned business tables. No datasource,
 * pg driver, env read, login, role creation or execution. It only compiles
 * review material for the confirmed production database and API account.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const CONFIRMED_PRODUCTION_TARGET = Object.freeze({
  database: 'srvf_production',
  apiRole: 'srvf_core_private_api',
});

export const R5_SEALED_ROLES = Object.freeze([
  Object.freeze({ code: 'O', name: 'r5_boundary_owner_h7c6', inherit: false }),
  Object.freeze({ code: 'C', name: 'r5_boundary_caller_h7c6', inherit: false }),
  Object.freeze({ code: 'M', name: 'r5_mat_writer_20261029_q1', inherit: false }),
  Object.freeze({ code: 'P', name: 'r5_human_queue_login_20261030_q1', inherit: true }),
  Object.freeze({ code: 'U', name: 'r5_untrusted_caller_login_20261030_q1', inherit: false }),
] as const);

export const R5_REVIEW_EXECUTOR_ROLE = Object.freeze({
  code: 'E',
  name: 'r5_review_executor_20270101',
  inherit: false,
} as const);

export const VERIFIED_ROLES = Object.freeze([...R5_SEALED_ROLES, R5_REVIEW_EXECUTOR_ROLE] as const);

export const RUNTIME_REQUIRED_MIGRATIONS = Object.freeze([
  Object.freeze({
    name: '20270101031800_completed_correction_steps',
    sha256: '6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8',
  }),
  Object.freeze({
    name: '20270101031900_trusted_correction_review',
    sha256: '385d8991883f3435edcfd57a295fa2968c6175c452fbfb38a7c9ee3dc43add09',
  }),
  Object.freeze({
    name: '20270101133500_activity_initiation_mode',
    sha256: 'ca0c41fd98023ebe2d7c9cd1ba84394d7ed0cf5aea6d3631bf8965acad9c2f09',
  }),
] as const);

export const RUNTIME_TABLES = Object.freeze([
  Object.freeze({
    name: 'UserLoginSecurity',
    columns: Object.freeze([
      'lastIssuedAt',
      'loginValidFrom',
      'phoneChangeHold',
      'userId',
    ] as const),
  }),
  Object.freeze({
    name: 'MemberAccountGrantItem',
    columns: Object.freeze([
      'actorUserId',
      'createdAt',
      'grantedUserId',
      'intentTag',
      'memberId',
      'operationHash',
      'ordinal',
      'reviewedAt',
      'stage',
      'verifiedAt',
    ] as const),
  }),
  Object.freeze({
    name: 'AttendanceSettlementWithdrawalReceipt',
    columns: Object.freeze([
      'activityId',
      'actorUserId',
      'createdAt',
      'operationKey',
      'requestHash',
      'settlementRunId',
      'settlementVersionId',
    ] as const),
  }),
  Object.freeze({
    name: 'AttendanceCorrectionStep',
    columns: Object.freeze([
      'actionCode',
      'activityId',
      'actorMemberId',
      'actorUserId',
      'baseClosureRevision',
      'baseSettlementVersionId',
      'correctionRequestId',
      'createdAt',
      'note',
      'operationHash',
      'previousAction',
      'previousVersion',
      'requestVersion',
      'runStatus',
      'settlementRunId',
      'stageCode',
    ] as const),
  }),
] as const);

export const RUNTIME_PRIVILEGES = Object.freeze(['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const);
export type RuntimePrivilege = (typeof RUNTIME_PRIVILEGES)[number];

export interface RuntimeAclIdentity {
  database: string;
  databaseOid: number;
  cluster: string;
  schema: 'public';
  apiRole: string;
  approvalReference?: string;
}

type PrivilegeFlags = Record<RuntimePrivilege, boolean>;
interface ColumnGrant {
  column: string;
  privilege: string;
  grantable: boolean;
}
interface AclTableSnapshot {
  schema: 'public';
  name: string;
  exists: boolean;
  relkind: string | null;
  owner: string | null;
  columns: string[];
  columnsMatch: boolean;
  apiRole: {
    effective: PrivilegeFlags;
    direct: PrivilegeFlags;
    grantable: PrivilegeFlags;
    otherTablePrivileges: string[];
    columnGrants: ColumnGrant[];
  };
  public: {
    direct: PrivilegeFlags;
    grantable: PrivilegeFlags;
    columnGrants: ColumnGrant[];
  };
}
interface AclRoleSnapshot {
  name: string;
  exists: boolean;
  oid: number | null;
  canLogin: boolean;
  superuser: boolean;
  createDb: boolean;
  createRole: boolean;
  replication: boolean;
  bypassRls: boolean;
  inherit: boolean;
}
interface AclMembershipSnapshot {
  role: string;
  member: string;
  inherit: boolean;
  set: boolean;
  admin: boolean;
}
interface AclMigrationEntry {
  name: string;
  checksum: string;
  finished: boolean;
  rolledBack: boolean;
  startedAt: string;
}
export interface AclSnapshot {
  schemaVersion: 1;
  database: { name: string; oid: number };
  cluster: string;
  schema: { name: string; exists: boolean; owner: string | null };
  apiRole: {
    name: string;
    exists: boolean;
    oid: number | null;
    canLogin: boolean;
    superuser: boolean;
    createDb: boolean;
    createRole: boolean;
    replication: boolean;
    bypassRls: boolean;
    inherit: boolean;
    memberOf: string[];
    membersOfApi: string[];
    ownsAnyObject: boolean;
    schemaUsage: boolean;
    schemaCreate: boolean;
    dbConnect: boolean;
    dbCreate: boolean;
    dbTemp: boolean;
  };
  sealedRoles: AclRoleSnapshot[];
  sealedMemberships: AclMembershipSnapshot[];
  tables: AclTableSnapshot[];
  migrations: {
    ledgerExists: boolean;
    unresolvedCount: number;
    entries: AclMigrationEntry[];
  };
  otherObjects: { count: number; digest: string };
  ready: boolean;
}

export interface PrivilegePlanItem {
  table: string;
  privilege: RuntimePrivilege;
}

export interface DrillResult {
  mode: 'drill';
  database: string;
  databaseOid: number;
  cluster: string;
  schema: 'public';
  apiRole: string;
  baselineSha256: string;
  ready: boolean;
  migrations: string[];
  missing: PrivilegePlanItem[];
  alreadyPresent: PrivilegePlanItem[];
  wouldAdd: PrivilegePlanItem[];
  preciseRollbackPlan: PrivilegePlanItem[];
  executableSql: null;
}

export interface LaunchResult {
  mode: 'launch';
  database: string;
  databaseOid: number;
  cluster: string;
  schema: 'public';
  apiRole: string;
  baselineSha256: string;
  ready: true;
  migrations: string[];
  missing: [];
}

export interface CompiledAclSql {
  sql: string;
  sqlSha256: string;
  baselineSha256: string;
  approvalReference: string;
  planned: PrivilegePlanItem[];
}

export interface SnapshotDiff {
  mode: 'diff';
  baselineSha256: string;
  afterSha256: string;
  added: PrivilegePlanItem[];
  removed: PrivilegePlanItem[];
  otherObjectsDigest: string;
}

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sqlString = (value: string) => `'${value.replaceAll("'", "''")}'`;
const sqlJson = (value: unknown) => `${sqlString(JSON.stringify(value))}::jsonb`;
const quoteIdent = (value: string) => `"${value.replaceAll('"', '""')}"`;
const API_ROLE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const APPROVAL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_./-]{1,127}$/;
const HEX64 = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function record(value: unknown, code: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(code);
  return value;
}
function str(value: unknown, code: string): string {
  if (typeof value !== 'string') throw new Error(code);
  return value;
}
function bool(value: unknown, code: string): boolean {
  if (typeof value !== 'boolean') throw new Error(code);
  return value;
}
function int(value: unknown, code: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error(code);
  return value;
}
function nullableInt(value: unknown, code: string): number | null {
  return value === null ? null : int(value, code, 1);
}
function nullableString(value: unknown, code: string): string | null {
  return value === null ? null : str(value, code);
}
function stringArray(value: unknown, code: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))
    throw new Error(code);
  return [...value] as string[];
}
function flags(value: unknown, code: string): PrivilegeFlags {
  const row = record(value, code);
  return Object.fromEntries(
    RUNTIME_PRIVILEGES.map((privilege) => [privilege, bool(row[privilege], code)]),
  ) as PrivilegeFlags;
}
function columnGrants(value: unknown, code: string): ColumnGrant[] {
  if (!Array.isArray(value)) throw new Error(code);
  return value.map((item) => {
    const row = record(item, code);
    return {
      column: str(row.column, code),
      privilege: str(row.privilege, code),
      grantable: bool(row.grantable, code),
    };
  });
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function snapshotSha256(value: unknown): string {
  return sha(canonicalJson(value));
}

export function validateIdentity(raw: unknown, requireApproval: boolean): RuntimeAclIdentity {
  const row = record(raw, 'RTA_IDENTITY_INVALID');
  const database = str(row.database, 'RTA_IDENTITY_INVALID');
  if (database.length < 1 || database.length > 63 || /[\0\r\n]/.test(database))
    throw new Error('RTA_IDENTITY_INVALID');
  if (database !== CONFIRMED_PRODUCTION_TARGET.database)
    throw new Error('RTA_DATABASE_NOT_CONFIRMED');
  const databaseOid = int(row.databaseOid, 'RTA_IDENTITY_INVALID', 1);
  if (databaseOid > 4294967295) throw new Error('RTA_IDENTITY_INVALID');
  const cluster = str(row.cluster, 'RTA_IDENTITY_INVALID');
  if (!/^[1-9][0-9]{0,19}$/.test(cluster)) throw new Error('RTA_IDENTITY_INVALID');
  const schema = str(row.schema, 'RTA_IDENTITY_INVALID');
  if (schema !== 'public') throw new Error('RTA_SCHEMA_UNSUPPORTED');
  const apiRole = str(row.apiRole, 'RTA_IDENTITY_INVALID');
  if (!API_ROLE_PATTERN.test(apiRole)) throw new Error('RTA_IDENTITY_INVALID');
  if (VERIFIED_ROLES.some((role) => role.name === apiRole)) throw new Error('RTA_API_ROLE_UNSAFE');
  if (apiRole !== CONFIRMED_PRODUCTION_TARGET.apiRole)
    throw new Error('RTA_API_ROLE_NOT_CONFIRMED');
  const approval = row.approvalReference;
  if (requireApproval) {
    if (approval === undefined || approval === null || approval === '')
      throw new Error('RTA_APPROVAL_REQUIRED');
    if (typeof approval !== 'string' || !APPROVAL_PATTERN.test(approval))
      throw new Error('RTA_APPROVAL_INVALID');
  } else if (
    approval !== undefined &&
    (typeof approval !== 'string' || !APPROVAL_PATTERN.test(approval))
  ) {
    throw new Error('RTA_APPROVAL_INVALID');
  }
  return {
    database,
    databaseOid,
    cluster,
    schema,
    apiRole,
    ...(typeof approval === 'string' ? { approvalReference: approval } : {}),
  };
}

function validateRole(raw: unknown, code: string): AclRoleSnapshot {
  const row = record(raw, code);
  return {
    name: str(row.name, code),
    exists: bool(row.exists, code),
    oid: nullableInt(row.oid, code),
    canLogin: bool(row.canLogin, code),
    superuser: bool(row.superuser, code),
    createDb: bool(row.createDb, code),
    createRole: bool(row.createRole, code),
    replication: bool(row.replication, code),
    bypassRls: bool(row.bypassRls, code),
    inherit: bool(row.inherit, code),
  };
}

export function validateSnapshot(identity: RuntimeAclIdentity, raw: unknown): AclSnapshot {
  const code = 'RTA_SNAPSHOT_INVALID';
  const row = record(raw, code);
  if (int(row.schemaVersion, code, 1) !== 1) throw new Error(code);
  const database = record(row.database, code);
  if (
    str(database.name, code) !== identity.database ||
    int(database.oid, code, 1) !== identity.databaseOid
  )
    throw new Error('RTA_TARGET_MISMATCH');
  if (str(row.cluster, code) !== identity.cluster) throw new Error('RTA_TARGET_MISMATCH');

  const schema = record(row.schema, code);
  const schemaName = str(schema.name, code);
  const schemaExists = bool(schema.exists, code);
  const schemaOwner = nullableString(schema.owner, code);
  if (!schemaExists || schemaName !== 'public' || schemaName !== identity.schema)
    throw new Error('RTA_SCHEMA_MISMATCH');

  const api = record(row.apiRole, code);
  if (!bool(api.exists, code)) throw new Error('RTA_API_ROLE_MISSING');
  if (str(api.name, code) !== identity.apiRole) throw new Error('RTA_API_ROLE_MISMATCH');
  const apiRole: AclSnapshot['apiRole'] = {
    name: str(api.name, code),
    exists: true,
    oid: int(api.oid, code, 1),
    canLogin: bool(api.canLogin, code),
    superuser: bool(api.superuser, code),
    createDb: bool(api.createDb, code),
    createRole: bool(api.createRole, code),
    replication: bool(api.replication, code),
    bypassRls: bool(api.bypassRls, code),
    inherit: bool(api.inherit, code),
    memberOf: stringArray(api.memberOf, code),
    membersOfApi: stringArray(api.membersOfApi, code),
    ownsAnyObject: bool(api.ownsAnyObject, code),
    schemaUsage: bool(api.schemaUsage, code),
    schemaCreate: bool(api.schemaCreate, code),
    dbConnect: bool(api.dbConnect, code),
    dbCreate: bool(api.dbCreate, code),
    dbTemp: bool(api.dbTemp, code),
  };
  if (
    !apiRole.canLogin ||
    apiRole.superuser ||
    apiRole.createDb ||
    apiRole.createRole ||
    apiRole.replication ||
    apiRole.bypassRls ||
    apiRole.ownsAnyObject ||
    apiRole.memberOf.length > 0 ||
    apiRole.membersOfApi.length > 0 ||
    !apiRole.schemaUsage ||
    apiRole.schemaCreate ||
    !apiRole.dbConnect ||
    apiRole.dbCreate
  )
    throw new Error('RTA_API_ROLE_UNSAFE');

  if (!Array.isArray(row.sealedRoles)) throw new Error(code);
  const sealedRoles = row.sealedRoles.map((item) =>
    validateRole(item, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
  );
  const sealedByName = new Map(sealedRoles.map((role) => [role.name, role]));
  const oids = new Set<number>();
  for (const expected of VERIFIED_ROLES) {
    const observed = sealedByName.get(expected.name);
    if (!observed || !observed.exists) throw new Error('RTA_ROLE_MISSING');
    if (
      observed.canLogin ||
      observed.superuser ||
      observed.createDb ||
      observed.createRole ||
      observed.replication ||
      observed.bypassRls ||
      observed.inherit !== expected.inherit ||
      observed.oid === null ||
      oids.has(observed.oid)
    )
      throw new Error('RTA_ROLE_PRIVILEGE_MISMATCH');
    oids.add(observed.oid);
  }
  if (sealedRoles.length !== VERIFIED_ROLES.length) throw new Error('RTA_ROLE_PRIVILEGE_MISMATCH');

  if (!Array.isArray(row.sealedMemberships)) throw new Error(code);
  const sealedMemberships = row.sealedMemberships.map((item) => {
    const entry = record(item, 'RTA_ROLE_PRIVILEGE_MISMATCH');
    return {
      role: str(entry.role, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
      member: str(entry.member, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
      inherit: bool(entry.inherit, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
      set: bool(entry.set, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
      admin: bool(entry.admin, 'RTA_ROLE_PRIVILEGE_MISMATCH'),
    };
  });
  const caller = R5_SEALED_ROLES.find((role) => role.code === 'C')!.name;
  const trusted = R5_SEALED_ROLES.find((role) => role.code === 'P')!.name;
  const untrusted = R5_SEALED_ROLES.find((role) => role.code === 'U')!.name;
  const expectedMembership = (entry: AclMembershipSnapshot) =>
    entry.role === caller &&
    !entry.admin &&
    ((entry.member === trusted && entry.inherit && entry.set) ||
      (entry.member === untrusted && !entry.inherit && entry.set));
  if (
    sealedMemberships.length !== 2 ||
    new Set(sealedMemberships.map((entry) => `${entry.role}|${entry.member}`)).size !== 2 ||
    !sealedMemberships.every(expectedMembership)
  )
    throw new Error('RTA_ROLE_PRIVILEGE_MISMATCH');

  if (!Array.isArray(row.tables)) throw new Error(code);
  const tables: AclTableSnapshot[] = [];
  for (const expectedTable of RUNTIME_TABLES) {
    const found = row.tables.find((item) => isRecord(item) && item.name === expectedTable.name);
    if (!found) throw new Error('RTA_TABLE_MISSING');
    const table = record(found, 'RTA_TABLE_MISSING');
    if (!bool(table.exists, 'RTA_TABLE_MISSING')) throw new Error('RTA_TABLE_MISSING');
    if (str(table.schema, code) !== 'public') throw new Error('RTA_SCHEMA_MISMATCH');
    const relkind = nullableString(table.relkind, code);
    if (relkind !== 'r' && relkind !== 'p') throw new Error('RTA_TABLE_SCHEMA_MISMATCH');
    const owner = nullableString(table.owner, code);
    if (owner === identity.apiRole) throw new Error('RTA_API_ROLE_UNSAFE');
    const columns = stringArray(table.columns, code);
    const columnsMatch = bool(table.columnsMatch, code);
    if (
      !columnsMatch ||
      JSON.stringify([...columns].sort()) !== JSON.stringify([...expectedTable.columns].sort())
    )
      throw new Error('RTA_TABLE_SCHEMA_MISMATCH');
    const apiTable = record(table.apiRole, code);
    const effective = flags(apiTable.effective, code);
    const direct = flags(apiTable.direct, code);
    const grantable = flags(apiTable.grantable, code);
    if (RUNTIME_PRIVILEGES.some((privilege) => effective[privilege] !== direct[privilege]))
      throw new Error('RTA_TABLE_PRIVILEGE_INCONSISTENT');
    const otherTablePrivileges = stringArray(apiTable.otherTablePrivileges, code);
    if (otherTablePrivileges.length > 0) throw new Error('RTA_TABLE_PRIVILEGE_CONFLICT');
    const apiColumnGrants = columnGrants(apiTable.columnGrants, code);
    if (RUNTIME_PRIVILEGES.some((privilege) => grantable[privilege]))
      throw new Error('RTA_GRANT_OPTION_PRESENT');
    for (const grant of apiColumnGrants) {
      if (grant.grantable) throw new Error('RTA_GRANT_OPTION_PRESENT');
      if (
        !['SELECT', 'INSERT', 'UPDATE'].includes(grant.privilege) ||
        !(expectedTable.columns as readonly string[]).includes(grant.column)
      )
        throw new Error('RTA_TABLE_PRIVILEGE_CONFLICT');
    }
    const publicTable = record(table.public, code);
    const publicDirect = flags(publicTable.direct, code);
    const publicGrantable = flags(publicTable.grantable, code);
    const publicColumns = columnGrants(publicTable.columnGrants, code);
    if (RUNTIME_PRIVILEGES.some((privilege) => publicGrantable[privilege]))
      throw new Error('RTA_GRANT_OPTION_PRESENT');
    if (RUNTIME_PRIVILEGES.some((privilege) => publicDirect[privilege]))
      throw new Error('RTA_PUBLIC_PRIVILEGE_PRESENT');
    if (publicColumns.length > 0) {
      if (publicColumns.some((grant) => grant.grantable))
        throw new Error('RTA_GRANT_OPTION_PRESENT');
      throw new Error('RTA_PUBLIC_PRIVILEGE_PRESENT');
    }
    tables.push({
      schema: 'public',
      name: expectedTable.name,
      exists: true,
      relkind,
      owner,
      columns,
      columnsMatch: true,
      apiRole: {
        effective,
        direct,
        grantable,
        otherTablePrivileges,
        columnGrants: apiColumnGrants,
      },
      public: {
        direct: publicDirect,
        grantable: publicGrantable,
        columnGrants: publicColumns,
      },
    });
  }
  if (row.tables.length !== RUNTIME_TABLES.length) throw new Error('RTA_TABLE_MISSING');
  const tableOrder = tables.map((table) => table.name).sort();
  if (
    JSON.stringify(tableOrder) !== JSON.stringify(RUNTIME_TABLES.map((table) => table.name).sort())
  )
    throw new Error('RTA_TABLE_MISSING');

  const migrationsRow = record(row.migrations, code);
  if (!bool(migrationsRow.ledgerExists, code)) throw new Error('RTA_MIGRATION_LEDGER_MISSING');
  if (int(migrationsRow.unresolvedCount, code) !== 0)
    throw new Error('RTA_MIGRATION_LEDGER_UNRESOLVED');
  if (!Array.isArray(migrationsRow.entries)) throw new Error(code);
  const migrationEntries: AclMigrationEntry[] = migrationsRow.entries.map((item) => {
    const entryCode = 'RTA_MIGRATION_INVALID';
    const entry = record(item, entryCode);
    return {
      name: str(entry.name, entryCode),
      checksum: str(entry.checksum, entryCode),
      finished: bool(entry.finished, entryCode),
      rolledBack: bool(entry.rolledBack, entryCode),
      startedAt: str(entry.startedAt, entryCode),
    };
  });
  const expectedMigrationNames = RUNTIME_REQUIRED_MIGRATIONS.map((migration) => migration.name);
  const observedMigrationNames = migrationEntries.map((entry) => entry.name);
  if (
    migrationEntries.length !== RUNTIME_REQUIRED_MIGRATIONS.length ||
    expectedMigrationNames.some((name) => !observedMigrationNames.includes(name))
  )
    throw new Error('RTA_MIGRATION_MISSING');
  if (JSON.stringify(observedMigrationNames) !== JSON.stringify(expectedMigrationNames))
    throw new Error('RTA_MIGRATION_ORDER');
  for (let index = 0; index < RUNTIME_REQUIRED_MIGRATIONS.length; index += 1) {
    const expected = RUNTIME_REQUIRED_MIGRATIONS[index];
    const entry = migrationEntries[index];
    if (entry.checksum !== expected.sha256) throw new Error('RTA_MIGRATION_CHECKSUM_MISMATCH');
    if (!entry.finished || entry.rolledBack) throw new Error('RTA_MIGRATION_INCOMPLETE');
  }

  const otherObjects = record(row.otherObjects, code);
  const otherCount = int(otherObjects.count, code);
  const otherDigest = str(otherObjects.digest, code);
  if (!HEX64.test(otherDigest)) throw new Error(code);
  const ready = bool(row.ready, code);

  return {
    schemaVersion: 1,
    database: { name: identity.database, oid: identity.databaseOid },
    cluster: identity.cluster,
    schema: { name: 'public', exists: true, owner: schemaOwner },
    apiRole,
    sealedRoles,
    sealedMemberships,
    tables,
    migrations: {
      ledgerExists: true,
      unresolvedCount: 0,
      entries: migrationEntries,
    },
    otherObjects: { count: otherCount, digest: otherDigest },
    ready,
  };
}

function tableSnapshot(snapshot: AclSnapshot, name: string): AclTableSnapshot {
  const table = snapshot.tables.find((item) => item.name === name);
  if (!table) throw new Error('RTA_TABLE_MISSING');
  return table;
}

export function missingPrivileges(snapshot: AclSnapshot): PrivilegePlanItem[] {
  const missing: PrivilegePlanItem[] = [];
  for (const table of RUNTIME_TABLES) {
    const observed = tableSnapshot(snapshot, table.name);
    for (const privilege of RUNTIME_PRIVILEGES) {
      if (!observed.apiRole.direct[privilege] || !observed.apiRole.effective[privilege])
        missing.push({ table: table.name, privilege });
    }
  }
  return missing;
}

export function compileDrill(identityRaw: unknown, snapshotRaw: unknown): DrillResult {
  const identity = validateIdentity(identityRaw, false);
  const snapshot = validateSnapshot(identity, snapshotRaw);
  const missing = missingPrivileges(snapshot);
  const alreadyPresent: PrivilegePlanItem[] = [];
  for (const table of RUNTIME_TABLES) {
    for (const privilege of RUNTIME_PRIVILEGES) {
      if (!missing.some((item) => item.table === table.name && item.privilege === privilege))
        alreadyPresent.push({ table: table.name, privilege });
    }
  }
  return {
    mode: 'drill',
    database: identity.database,
    databaseOid: identity.databaseOid,
    cluster: identity.cluster,
    schema: identity.schema,
    apiRole: identity.apiRole,
    baselineSha256: snapshotSha256(snapshot),
    ready: missing.length === 0 && snapshot.ready,
    migrations: snapshot.migrations.entries.map((entry) => entry.name),
    missing,
    alreadyPresent,
    wouldAdd: missing,
    preciseRollbackPlan: missing,
    executableSql: null,
  };
}

export function verifyLaunch(identityRaw: unknown, snapshotRaw: unknown): LaunchResult {
  const identity = validateIdentity(identityRaw, false);
  const snapshot = validateSnapshot(identity, snapshotRaw);
  const missing = missingPrivileges(snapshot);
  if (missing.length > 0 || !snapshot.ready) throw new Error('RTA_PRIVILEGES_MISSING');
  return {
    mode: 'launch',
    database: identity.database,
    databaseOid: identity.databaseOid,
    cluster: identity.cluster,
    schema: identity.schema,
    apiRole: identity.apiRole,
    baselineSha256: snapshotSha256(snapshot),
    ready: true,
    migrations: snapshot.migrations.entries.map((entry) => entry.name),
    missing: [],
  };
}

function readyExpressionSql(identity: RuntimeAclIdentity): string {
  const caller = R5_SEALED_ROLES.find((role) => role.code === 'C')!.name;
  const trusted = R5_SEALED_ROLES.find((role) => role.code === 'P')!.name;
  const untrusted = R5_SEALED_ROLES.find((role) => role.code === 'U')!.name;
  const expectedRoleNames = VERIFIED_ROLES.map((role) => role.name).sort();
  const expectedTableNames = RUNTIME_TABLES.map((table) => table.name).sort();
  const expectedMigrationNames = RUNTIME_REQUIRED_MIGRATIONS.map((migration) => migration.name);
  const expectedMigrationChecksums = RUNTIME_REQUIRED_MIGRATIONS.map(
    (migration) => migration.sha256,
  );
  return `(
  (s->>'schemaVersion')::integer = 1
  AND s->'database'->>'name' = ${sqlString(identity.database)}
  AND (s->'database'->>'oid')::bigint = ${identity.databaseOid}
  AND s->>'cluster' = ${sqlString(identity.cluster)}
  AND s->'schema'->>'name' = 'public'
  AND coalesce((s->'schema'->>'exists')::boolean, false)
  AND coalesce((s->'apiRole'->>'exists')::boolean, false)
  AND s->'apiRole'->>'name' = ${sqlString(identity.apiRole)}
  AND coalesce((s->'apiRole'->>'canLogin')::boolean, false)
  AND NOT coalesce((s->'apiRole'->>'superuser')::boolean, true)
  AND NOT coalesce((s->'apiRole'->>'createDb')::boolean, true)
  AND NOT coalesce((s->'apiRole'->>'createRole')::boolean, true)
  AND NOT coalesce((s->'apiRole'->>'replication')::boolean, true)
  AND NOT coalesce((s->'apiRole'->>'bypassRls')::boolean, true)
  AND NOT coalesce((s->'apiRole'->>'ownsAnyObject')::boolean, true)
  AND coalesce((s->'apiRole'->>'schemaUsage')::boolean, false)
  AND NOT coalesce((s->'apiRole'->>'schemaCreate')::boolean, true)
  AND coalesce((s->'apiRole'->>'dbConnect')::boolean, false)
  AND NOT coalesce((s->'apiRole'->>'dbCreate')::boolean, true)
  AND jsonb_array_length(s->'apiRole'->'memberOf') = 0
  AND jsonb_array_length(s->'apiRole'->'membersOfApi') = 0
  AND (SELECT jsonb_agg(e->>'name' ORDER BY e->>'name') FROM jsonb_array_elements(s->'sealedRoles') e)
      = ${sqlJson(expectedRoleNames)}
  AND (SELECT count(*) = ${VERIFIED_ROLES.length}
       AND count(DISTINCT e->>'name') = ${VERIFIED_ROLES.length}
       AND count(DISTINCT (e->>'oid')) = ${VERIFIED_ROLES.length}
       AND bool_and(
         coalesce((e->>'exists')::boolean, false)
         AND NOT coalesce((e->>'canLogin')::boolean, true)
         AND NOT coalesce((e->>'superuser')::boolean, true)
         AND NOT coalesce((e->>'createDb')::boolean, true)
         AND NOT coalesce((e->>'createRole')::boolean, true)
         AND NOT coalesce((e->>'replication')::boolean, true)
         AND NOT coalesce((e->>'bypassRls')::boolean, true)
         AND coalesce((e->>'inherit')::boolean, false) = (e->>'name' = ${sqlString(trusted)})
       )
       FROM jsonb_array_elements(s->'sealedRoles') e)
  AND (SELECT count(*) = 2
       AND count(DISTINCT coalesce(m->>'role','') || '|' || coalesce(m->>'member','')) = 2
       AND bool_and(
         coalesce(m->>'role','') = ${sqlString(caller)}
         AND (
           (coalesce(m->>'member','') = ${sqlString(trusted)}
            AND coalesce((m->>'inherit')::boolean, false)
            AND coalesce((m->>'set')::boolean, false)
            AND NOT coalesce((m->>'admin')::boolean, true))
           OR
           (coalesce(m->>'member','') = ${sqlString(untrusted)}
            AND NOT coalesce((m->>'inherit')::boolean, true)
            AND coalesce((m->>'set')::boolean, false)
            AND NOT coalesce((m->>'admin')::boolean, true))
         )
       )
       FROM jsonb_array_elements(s->'sealedMemberships') m)
  AND jsonb_array_length(s->'tables') = ${RUNTIME_TABLES.length}
  AND (SELECT jsonb_agg(t->>'name' ORDER BY t->>'name') FROM jsonb_array_elements(s->'tables') t)
      = ${sqlJson(expectedTableNames)}
  AND (SELECT bool_and(
         coalesce((t->>'exists')::boolean, false)
         AND t->>'schema' = 'public'
         AND t->>'relkind' IN ('r', 'p')
         AND coalesce((t->>'columnsMatch')::boolean, false)
         AND coalesce(t->>'owner', '') <> ${sqlString(identity.apiRole)}
         AND coalesce((t->'apiRole'->'effective'->>'SELECT')::boolean, false)
         AND coalesce((t->'apiRole'->'effective'->>'INSERT')::boolean, false)
         AND coalesce((t->'apiRole'->'effective'->>'UPDATE')::boolean, false)
         AND coalesce((t->'apiRole'->'effective'->>'DELETE')::boolean, false)
         AND coalesce((t->'apiRole'->'direct'->>'SELECT')::boolean, false)
         AND coalesce((t->'apiRole'->'direct'->>'INSERT')::boolean, false)
         AND coalesce((t->'apiRole'->'direct'->>'UPDATE')::boolean, false)
         AND coalesce((t->'apiRole'->'direct'->>'DELETE')::boolean, false)
         AND NOT coalesce((t->'apiRole'->'grantable'->>'SELECT')::boolean, true)
         AND NOT coalesce((t->'apiRole'->'grantable'->>'INSERT')::boolean, true)
         AND NOT coalesce((t->'apiRole'->'grantable'->>'UPDATE')::boolean, true)
         AND NOT coalesce((t->'apiRole'->'grantable'->>'DELETE')::boolean, true)
         AND jsonb_array_length(t->'apiRole'->'otherTablePrivileges') = 0
         AND NOT EXISTS (
           SELECT 1
           FROM jsonb_array_elements(t->'apiRole'->'columnGrants') g
           WHERE coalesce((g->>'grantable')::boolean, true)
              OR coalesce(g->>'privilege', '') NOT IN ('SELECT', 'INSERT', 'UPDATE')
         )
         AND NOT coalesce((t->'public'->'direct'->>'SELECT')::boolean, true)
         AND NOT coalesce((t->'public'->'direct'->>'INSERT')::boolean, true)
         AND NOT coalesce((t->'public'->'direct'->>'UPDATE')::boolean, true)
         AND NOT coalesce((t->'public'->'direct'->>'DELETE')::boolean, true)
         AND NOT coalesce((t->'public'->'grantable'->>'SELECT')::boolean, true)
         AND NOT coalesce((t->'public'->'grantable'->>'INSERT')::boolean, true)
         AND NOT coalesce((t->'public'->'grantable'->>'UPDATE')::boolean, true)
         AND NOT coalesce((t->'public'->'grantable'->>'DELETE')::boolean, true)
         AND jsonb_array_length(t->'public'->'columnGrants') = 0
       )
       FROM jsonb_array_elements(s->'tables') t)
  AND coalesce((s->'migrations'->>'ledgerExists')::boolean, false)
  AND (s->'migrations'->>'unresolvedCount')::integer = 0
  AND jsonb_array_length(s->'migrations'->'entries') = ${RUNTIME_REQUIRED_MIGRATIONS.length}
  AND (
       SELECT jsonb_agg(e.value->>'name' ORDER BY e.ord)
       FROM jsonb_array_elements(s->'migrations'->'entries') WITH ORDINALITY AS e(value, ord)
     ) = ${sqlJson(expectedMigrationNames)}
  AND (
       SELECT jsonb_agg(e.value->>'checksum' ORDER BY e.ord)
       FROM jsonb_array_elements(s->'migrations'->'entries') WITH ORDINALITY AS e(value, ord)
     ) = ${sqlJson(expectedMigrationChecksums)}
  AND (
       SELECT bool_and(
         coalesce((e.value->>'finished')::boolean, false)
         AND NOT coalesce((e.value->>'rolledBack')::boolean, true)
       )
       FROM jsonb_array_elements(s->'migrations'->'entries') e
     )
  AND s->'otherObjects'->>'digest' ~ '^[0-9a-f]{64}$'
)`;
}

function expectedColumnsSql(): string {
  const rows = RUNTIME_TABLES.flatMap((table) =>
    table.columns.map((column) => `(${sqlString(table.name)},${sqlString(column)})`),
  );
  return `VALUES ${rows.join(',')}`;
}

function roleValuesSql(): string {
  return VERIFIED_ROLES.map(
    (role, index) =>
      `(${index + 1},${sqlString(role.code)},${sqlString(role.name)},${role.inherit ? 'true' : 'false'})`,
  ).join(',');
}

function snapshotSelectSql(identity: RuntimeAclIdentity): string {
  const apiName = sqlString(identity.apiRole);
  const tables = RUNTIME_TABLES.map(
    (table, index) => `(${index + 1},${sqlString(table.name)})`,
  ).join(',');
  const migrations = RUNTIME_REQUIRED_MIGRATIONS.map(
    (migration, index) => `(${index + 1},${sqlString(migration.name)})`,
  ).join(',');
  return `WITH role_names(role_order, role_code, role_name, expected_inherit) AS (
  VALUES ${roleValuesSql()}
),
target_tables(table_order, table_name) AS (
  VALUES ${tables}
),
migration_names(migration_order, migration_name) AS (
  VALUES ${migrations}
),
target_columns(table_name, column_name) AS (
  ${expectedColumnsSql()}
),
expected_columns AS (
  SELECT tt.table_name,
         jsonb_agg(tc.column_name::text ORDER BY tc.column_name COLLATE "C") AS columns
  FROM target_tables tt
  JOIN target_columns tc USING (table_name)
  GROUP BY tt.table_name
),
api AS (
  SELECT r.oid, r.rolname, r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
         r.rolreplication, r.rolbypassrls, r.rolinherit
  FROM pg_roles r
  WHERE r.rolname = ${apiName}
),
schema_info AS (
  SELECT n.oid, n.nspname::text AS nspname, pg_get_userbyid(n.nspowner)::text AS owner
  FROM pg_namespace n
  WHERE n.nspname = 'public'
),
table_meta AS (
  SELECT tt.table_order, tt.table_name, c.oid AS relid, c.relkind,
         CASE WHEN c.oid IS NOT NULL THEN pg_get_userbyid(c.relowner)::text END AS owner,
         c.relacl,
         coalesce((
           SELECT jsonb_agg(a.attname::text ORDER BY a.attname COLLATE "C")
           FROM pg_attribute a
           WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
         ), '[]'::jsonb) AS columns,
         coalesce(ec.columns, '[]'::jsonb) AS expected_columns
  FROM target_tables tt
  LEFT JOIN expected_columns ec ON ec.table_name = tt.table_name
  LEFT JOIN pg_namespace n ON n.nspname = 'public'
  LEFT JOIN pg_class c
    ON c.relnamespace = n.oid AND c.relname = tt.table_name AND c.relkind IN ('r', 'p')
),
memberships AS (
  SELECT r.rolname::text AS role_name, m.rolname::text AS member_name,
         am.inherit_option, am.set_option, am.admin_option
  FROM pg_auth_members am
  JOIN pg_roles r ON r.oid = am.roleid
  JOIN pg_roles m ON m.oid = am.member
  WHERE r.rolname IN (SELECT role_name FROM role_names)
     OR m.rolname IN (SELECT role_name FROM role_names)
),
other_lines AS (
  SELECT format('r|%s|%s|%s|%s', n.nspname, c.relname, c.relkind, coalesce(c.relacl::text, '')) AS line
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    AND NOT (n.nspname = 'public' AND c.relname IN (SELECT table_name FROM target_tables)
             AND c.relkind IN ('r', 'p'))
  UNION ALL
  SELECT format('c|%s|%s|%s|%s', n.nspname, c.relname, a.attname, coalesce(a.attacl::text, ''))
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL
    AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    AND NOT (n.nspname = 'public' AND c.relname IN (SELECT table_name FROM target_tables)
             AND c.relkind IN ('r', 'p'))
  UNION ALL
  SELECT format('m|%s|%s|%s|%s|%s', r.rolname, m.rolname,
                am.inherit_option, am.set_option, am.admin_option)
  FROM pg_auth_members am
  JOIN pg_roles r ON r.oid = am.roleid
  JOIN pg_roles m ON m.oid = am.member
),
pre_snapshot AS (
SELECT jsonb_build_object(
  'schemaVersion', 1,
  'database', jsonb_build_object(
    'name', current_database(),
    'oid', (SELECT oid::bigint FROM pg_database WHERE datname = current_database())
  ),
  'cluster', (SELECT system_identifier::text FROM pg_control_system()),
  'schema', jsonb_build_object(
    'name', coalesce((SELECT nspname FROM schema_info), ''),
    'exists', EXISTS(SELECT 1 FROM schema_info),
    'owner', (SELECT owner FROM schema_info)
  ),
  'apiRole', jsonb_build_object(
    'name', ${apiName},
    'exists', EXISTS(SELECT 1 FROM api),
    'oid', (SELECT oid::bigint FROM api),
    'canLogin', coalesce((SELECT rolcanlogin FROM api), false),
    'superuser', coalesce((SELECT rolsuper FROM api), false),
    'createDb', coalesce((SELECT rolcreatedb FROM api), false),
    'createRole', coalesce((SELECT rolcreaterole FROM api), false),
    'replication', coalesce((SELECT rolreplication FROM api), false),
    'bypassRls', coalesce((SELECT rolbypassrls FROM api), false),
    'inherit', coalesce((SELECT rolinherit FROM api), false),
    'memberOf', coalesce((
      SELECT jsonb_agg(r.rolname::text ORDER BY r.rolname COLLATE "C")
      FROM pg_auth_members am
      JOIN pg_roles r ON r.oid = am.roleid
      WHERE am.member = (SELECT oid FROM api)
    ), '[]'::jsonb),
    'membersOfApi', coalesce((
      SELECT jsonb_agg(r.rolname::text ORDER BY r.rolname COLLATE "C")
      FROM pg_auth_members am
      JOIN pg_roles r ON r.oid = am.member
      WHERE am.roleid = (SELECT oid FROM api)
    ), '[]'::jsonb),
    'ownsAnyObject', coalesce(
      EXISTS(SELECT 1 FROM pg_class c WHERE c.relowner = (SELECT oid FROM api))
      OR EXISTS(SELECT 1 FROM pg_proc p WHERE p.proowner = (SELECT oid FROM api))
      OR EXISTS(SELECT 1 FROM pg_type t WHERE t.typowner = (SELECT oid FROM api))
      OR EXISTS(SELECT 1 FROM pg_namespace ns WHERE ns.nspowner = (SELECT oid FROM api)),
      false
    ),
    'schemaUsage', coalesce(
      (SELECT has_schema_privilege(api.oid, s.oid, 'USAGE') FROM api CROSS JOIN schema_info s),
      false
    ),
    'schemaCreate', coalesce(
      (SELECT has_schema_privilege(api.oid, s.oid, 'CREATE') FROM api CROSS JOIN schema_info s),
      false
    ),
    'dbConnect', coalesce(
      (SELECT has_database_privilege(api.oid, current_database(), 'CONNECT') FROM api),
      false
    ),
    'dbCreate', coalesce(
      (SELECT has_database_privilege(api.oid, current_database(), 'CREATE') FROM api),
      false
    ),
    'dbTemp', coalesce(
      (SELECT has_database_privilege(api.oid, current_database(), 'TEMP') FROM api),
      false
    )
  ),
  'sealedRoles', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'name', rn.role_name,
      'exists', r.oid IS NOT NULL,
      'oid', r.oid::bigint,
      'canLogin', coalesce(r.rolcanlogin, false),
      'superuser', coalesce(r.rolsuper, false),
      'createDb', coalesce(r.rolcreatedb, false),
      'createRole', coalesce(r.rolcreaterole, false),
      'replication', coalesce(r.rolreplication, false),
      'bypassRls', coalesce(r.rolbypassrls, false),
      'inherit', coalesce(r.rolinherit, false)
    ) ORDER BY rn.role_order)
    FROM role_names rn
    LEFT JOIN pg_roles r ON r.rolname = rn.role_name
  ), '[]'::jsonb),
  'sealedMemberships', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'role', role_name,
      'member', member_name,
      'inherit', inherit_option,
      'set', set_option,
      'admin', admin_option
    ) ORDER BY role_name COLLATE "C", member_name COLLATE "C")
    FROM memberships
  ), '[]'::jsonb),
  'tables', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'schema', 'public',
      'name', tm.table_name,
      'exists', tm.relid IS NOT NULL,
      'relkind', tm.relkind,
      'owner', tm.owner,
      'columns', tm.columns,
      'columnsMatch', tm.relid IS NOT NULL AND tm.columns = tm.expected_columns,
      'apiRole', jsonb_build_object(
        'effective', (
          SELECT jsonb_object_agg(op.privilege,
            CASE WHEN tm.relid IS NOT NULL AND EXISTS(SELECT 1 FROM api)
                 THEN coalesce(has_table_privilege((SELECT oid FROM api), tm.relid, op.privilege), false)
                 ELSE false END)
          FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) op(privilege)
        ),
        'direct', (
          SELECT jsonb_object_agg(op.privilege,
            CASE WHEN tm.relacl IS NOT NULL AND EXISTS(SELECT 1 FROM api)
                 THEN EXISTS(
                   SELECT 1 FROM aclexplode(tm.relacl) x
                   WHERE x.grantee = (SELECT oid FROM api) AND x.privilege_type = op.privilege
                 )
                 ELSE false END)
          FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) op(privilege)
        ),
        'grantable', (
          SELECT jsonb_object_agg(op.privilege,
            CASE WHEN tm.relacl IS NOT NULL AND EXISTS(SELECT 1 FROM api)
                 THEN EXISTS(
                   SELECT 1 FROM aclexplode(tm.relacl) x
                   WHERE x.grantee = (SELECT oid FROM api) AND x.privilege_type = op.privilege
                     AND x.is_grantable
                 )
                 ELSE false END)
          FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) op(privilege)
        ),
        'otherTablePrivileges', coalesce((
          SELECT jsonb_agg(op.privilege ORDER BY op.privilege)
          FROM (VALUES ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) op(privilege)
          WHERE CASE WHEN tm.relid IS NOT NULL AND EXISTS(SELECT 1 FROM api)
                     THEN coalesce(has_table_privilege((SELECT oid FROM api), tm.relid, op.privilege), false)
                     ELSE false END
        ), '[]'::jsonb),
        'columnGrants', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'column', a.attname::text,
            'privilege', x.privilege_type,
            'grantable', x.is_grantable
          ) ORDER BY a.attname COLLATE "C", x.privilege_type COLLATE "C")
          FROM pg_attribute a
          CROSS JOIN LATERAL aclexplode(coalesce(a.attacl, ARRAY[]::aclitem[])) x
          WHERE a.attrelid = tm.relid AND a.attnum > 0 AND NOT a.attisdropped
            AND x.grantee = (SELECT oid FROM api)
        ), '[]'::jsonb)
      ),
      'public', jsonb_build_object(
        'direct', (
          SELECT jsonb_object_agg(op.privilege,
            CASE WHEN tm.relacl IS NOT NULL
                 THEN EXISTS(
                   SELECT 1 FROM aclexplode(tm.relacl) x
                   WHERE x.grantee = 0 AND x.privilege_type = op.privilege
                 )
                 ELSE false END)
          FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) op(privilege)
        ),
        'grantable', (
          SELECT jsonb_object_agg(op.privilege,
            CASE WHEN tm.relacl IS NOT NULL
                 THEN EXISTS(
                   SELECT 1 FROM aclexplode(tm.relacl) x
                   WHERE x.grantee = 0 AND x.privilege_type = op.privilege AND x.is_grantable
                 )
                 ELSE false END)
          FROM (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) op(privilege)
        ),
        'columnGrants', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'column', a.attname::text,
            'privilege', x.privilege_type,
            'grantable', x.is_grantable
          ) ORDER BY a.attname COLLATE "C", x.privilege_type COLLATE "C")
          FROM pg_attribute a
          CROSS JOIN LATERAL aclexplode(coalesce(a.attacl, ARRAY[]::aclitem[])) x
          WHERE a.attrelid = tm.relid AND a.attnum > 0 AND NOT a.attisdropped
            AND x.grantee = 0
        ), '[]'::jsonb)
      )
    ) ORDER BY tm.table_order)
    FROM table_meta tm
  ), '[]'::jsonb),
  'migrations', jsonb_build_object(
    'ledgerExists', to_regclass('public."_prisma_migrations"') IS NOT NULL,
    'unresolvedCount', CASE WHEN to_regclass('public."_prisma_migrations"') IS NULL THEN 0 ELSE (
      SELECT count(*)::integer
      FROM public."_prisma_migrations"
      WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL
    ) END,
    'entries', CASE WHEN to_regclass('public."_prisma_migrations"') IS NULL THEN '[]'::jsonb ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'name', m.migration_name,
        'checksum', m.checksum,
        'finished', m.finished_at IS NOT NULL,
        'rolledBack', m.rolled_back_at IS NOT NULL,
        'startedAt', coalesce(to_char(m.started_at, 'YYYY-MM-DD"T"HH24:MI:SS.US'), '')
      ) ORDER BY m.started_at, m.id)
      FROM public."_prisma_migrations" m
      WHERE m.migration_name IN (SELECT migration_name FROM migration_names)
    ), '[]'::jsonb) END
  ),
  'otherObjects', (
    SELECT jsonb_build_object(
      'count', count(*),
      'digest', encode(sha256(convert_to(coalesce(string_agg(line, E'\\n' ORDER BY line), ''), 'UTF8')), 'hex')
    )
    FROM other_lines
  )
) AS s
),
snapshot_with_ready AS (
  SELECT s || jsonb_build_object('ready', ${readyExpressionSql(identity)}) AS s
  FROM pre_snapshot
)
SELECT s FROM snapshot_with_ready`;
}

export function compileCheckSql(identityRaw: unknown): string {
  const identity = validateIdentity(identityRaw, false);
  return `\\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL standard_conforming_strings = on;
WITH snap AS (
${snapshotSelectSql(identity)}
)
SELECT
  (s->>'ready')::boolean AS ready,
  s AS receipt
FROM snap \\gset
\\echo :receipt
\\if :ready
\\else
DO $rta$ BEGIN RAISE EXCEPTION 'RTA preflight failed: six roles, target database, schema, API role, four tables, migration order or privileges'; END $rta$;
\\endif
ROLLBACK;
`;
}

function validateTableMetadataGuard(
  targetAlias: string,
  baselineAlias: string,
  errorCode: string,
): string {
  return `  IF (${targetAlias} - 'tables' - 'ready') IS DISTINCT FROM (${baselineAlias} - 'tables' - 'ready') THEN
    RAISE EXCEPTION '${errorCode}';
  END IF;
  IF jsonb_array_length(${targetAlias}->'tables') <> jsonb_array_length(${baselineAlias}->'tables') THEN
    RAISE EXCEPTION '${errorCode}';
  END IF;
  FOR i IN 0 .. jsonb_array_length(${baselineAlias}->'tables') - 1 LOOP
    IF (((${targetAlias}->'tables')->i) - 'apiRole')
         IS DISTINCT FROM
       (((${baselineAlias}->'tables')->i) - 'apiRole')
       OR ((((${targetAlias}->'tables')->i)->'apiRole') - 'effective' - 'direct' - 'grantable')
         IS DISTINCT FROM
       ((((${baselineAlias}->'tables')->i)->'apiRole') - 'effective' - 'direct' - 'grantable')
    THEN
      RAISE EXCEPTION '${errorCode}';
    END IF;
  END LOOP;`;
}

function validatePrivilegeBaselineSql(targetAlias: string, baselineAlias: string): string {
  const field = (alias: string, kind: 'direct' | 'effective' | 'grantable') =>
    `coalesce(((((${alias}->'tables')->i)->'apiRole'->'${kind}'->>op_item.privilege)::boolean), false)`;
  return `  FOR i IN 0 .. jsonb_array_length(${baselineAlias}->'tables') - 1 LOOP
    FOR op_item IN
      SELECT value AS privilege
      FROM jsonb_array_elements_text('["SELECT","INSERT","UPDATE","DELETE"]'::jsonb)
    LOOP
      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(planned) p
        WHERE p->>'table' = (${baselineAlias}->'tables')->i->>'name'
          AND p->>'privilege' = op_item.privilege
      ) THEN
        IF NOT (
          (${field(targetAlias, 'direct')} = false AND ${field(targetAlias, 'effective')} = false)
          OR (${field(targetAlias, 'direct')} = true AND ${field(targetAlias, 'effective')} = true)
        ) OR ${field(targetAlias, 'grantable')} IS DISTINCT FROM ${field(baselineAlias, 'grantable')} THEN
          RAISE EXCEPTION 'RTA_BASELINE_PRIVILEGE_MISMATCH';
        END IF;
      ELSE
        IF ${field(targetAlias, 'direct')} IS DISTINCT FROM ${field(baselineAlias, 'direct')}
           OR ${field(targetAlias, 'effective')} IS DISTINCT FROM ${field(baselineAlias, 'effective')}
           OR ${field(targetAlias, 'grantable')} IS DISTINCT FROM ${field(baselineAlias, 'grantable')}
        THEN
          RAISE EXCEPTION 'RTA_BASELINE_PRIVILEGE_MISMATCH';
        END IF;
      END IF;
    END LOOP;
  END LOOP;`;
}

export function compileGrantSql(identityRaw: unknown, snapshotRaw: unknown): CompiledAclSql {
  const identity = validateIdentity(identityRaw, true);
  const approval = identity.approvalReference!;
  const snapshot = validateSnapshot(identity, snapshotRaw);
  const planned = missingPrivileges(snapshot);
  if (planned.length === 0) throw new Error('RTA_NO_MISSING_PRIVILEGES');
  const baselineSha = snapshotSha256(snapshot);
  const sql = `BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '45s';
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL standard_conforming_strings = on;
SELECT pg_advisory_xact_lock(hashtext('srvf-runtime-role-three-table-acl-v1'));
CREATE TEMP TABLE rta_acl_receipt (
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  planned jsonb NOT NULL,
  added jsonb NOT NULL,
  approval_reference text NOT NULL
) ON COMMIT DROP;
CREATE TEMP VIEW rta_acl_snapshot AS
${snapshotSelectSql(identity)};
DO $rta$
DECLARE
  api_oid oid;
  api_name text := ${sqlString(identity.apiRole)};
  expected_baseline jsonb := ${sqlJson(snapshot)};
  planned jsonb := ${sqlJson(planned)};
  before_state jsonb;
  after_state jsonb;
  item record;
  op_item record;
  table_state jsonb;
  planned_count integer := 0;
  present_count integer := 0;
  missing_count integer := 0;
  added jsonb := '[]'::jsonb;
BEGIN
  SELECT s INTO before_state FROM pg_temp.rta_acl_snapshot;
  SELECT oid INTO api_oid FROM pg_roles WHERE rolname = api_name;
  IF api_oid IS NULL THEN
    RAISE EXCEPTION 'RTA_API_ROLE_MISSING';
  END IF;
${validateTableMetadataGuard('before_state', 'expected_baseline', 'RTA_BASELINE_MISMATCH')}
${validatePrivilegeBaselineSql('before_state', 'expected_baseline')}
  FOR item IN
    SELECT value->>'table' AS table_name, value->>'privilege' AS privilege
    FROM jsonb_array_elements(planned)
  LOOP
    IF item.privilege NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
       OR NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(expected_baseline->'tables') t
         WHERE t->>'name' = item.table_name
       )
    THEN
      RAISE EXCEPTION 'RTA_UNEXPECTED_PRIVILEGE';
    END IF;
    planned_count := planned_count + 1;
    SELECT t INTO table_state
    FROM jsonb_array_elements(before_state->'tables') t
    WHERE t->>'name' = item.table_name;
    IF coalesce((table_state->'apiRole'->'direct'->>item.privilege)::boolean, false)
       AND coalesce((table_state->'apiRole'->'effective'->>item.privilege)::boolean, false)
    THEN
      present_count := present_count + 1;
    ELSE
      missing_count := missing_count + 1;
    END IF;
  END LOOP;
  IF present_count <> 0 AND missing_count <> 0 THEN
    RAISE EXCEPTION 'RTA_PARTIAL_OR_DRIFTED_PRIVILEGES';
  END IF;
  IF present_count = planned_count THEN
    -- Idempotent retry: every planned privilege is already present; no new grant.
    NULL;
  ELSE
${planned
  .map(
    (item) =>
      `    GRANT ${item.privilege} ON TABLE public.${quoteIdent(item.table)} TO ${quoteIdent(identity.apiRole)};`,
  )
  .join('\n')}
    added := ${sqlJson(planned)};
  END IF;
  SELECT s INTO after_state FROM pg_temp.rta_acl_snapshot;
${validateTableMetadataGuard('after_state', 'before_state', 'RTA_UNEXPECTED_STATE_CHANGE')}
  FOR item IN
    SELECT value->>'table' AS table_name, value->>'privilege' AS privilege
    FROM jsonb_array_elements(planned)
  LOOP
    SELECT t INTO table_state
    FROM jsonb_array_elements(after_state->'tables') t
    WHERE t->>'name' = item.table_name;
    IF NOT (coalesce((table_state->'apiRole'->'direct'->>item.privilege)::boolean, false)
            AND coalesce((table_state->'apiRole'->'effective'->>item.privilege)::boolean, false))
    THEN
      RAISE EXCEPTION 'RTA_GRANT_NOT_EFFECTIVE';
    END IF;
  END LOOP;
  FOR i IN 0 .. jsonb_array_length(before_state->'tables') - 1 LOOP
    FOR op_item IN
      SELECT value AS privilege
      FROM jsonb_array_elements_text('["SELECT","INSERT","UPDATE","DELETE"]'::jsonb)
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(planned) p
        WHERE p->>'table' = (before_state->'tables')->i->>'name'
          AND p->>'privilege' = op_item.privilege
      ) THEN
        IF ((after_state->'tables')->i->'apiRole'->'direct'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'direct'->>op_item.privilege)
           OR ((after_state->'tables')->i->'apiRole'->'effective'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'effective'->>op_item.privilege)
           OR ((after_state->'tables')->i->'apiRole'->'grantable'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'grantable'->>op_item.privilege)
        THEN
          RAISE EXCEPTION 'RTA_UNEXPECTED_STATE_CHANGE';
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  INSERT INTO pg_temp.rta_acl_receipt(
    before_state, after_state, planned, added, approval_reference
  ) VALUES (
    before_state, after_state, planned, added, ${sqlString(approval)}
  );
END
$rta$;
SELECT jsonb_build_object(
  'kind', 'srvf-runtime-role-three-table-acl-grant-receipt/v1',
  'approvalReference', approval_reference,
  'apiRole', ${sqlString(identity.apiRole)},
  'database', jsonb_build_object('name', ${sqlString(identity.database)}, 'oid', ${identity.databaseOid}),
  'planned', planned,
  'added', added,
  'before', before_state,
  'after', after_state
) AS receipt
FROM pg_temp.rta_acl_receipt;
COMMIT;
`;
  return {
    sql,
    sqlSha256: sha(sql),
    baselineSha256: baselineSha,
    approvalReference: approval,
    planned,
  };
}

export function compileRollbackSql(identityRaw: unknown, snapshotRaw: unknown): CompiledAclSql {
  const identity = validateIdentity(identityRaw, true);
  const approval = identity.approvalReference!;
  const snapshot = validateSnapshot(identity, snapshotRaw);
  const planned = missingPrivileges(snapshot);
  if (planned.length === 0) throw new Error('RTA_NO_APPLIED_GRANT');
  const baselineSha = snapshotSha256(snapshot);
  const sql = `BEGIN;
SET LOCAL lock_timeout = '4s';
SET LOCAL statement_timeout = '45s';
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL standard_conforming_strings = on;
SELECT pg_advisory_xact_lock(hashtext('srvf-runtime-role-three-table-acl-v1'));
CREATE TEMP TABLE rta_acl_receipt (
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  planned jsonb NOT NULL,
  revoked jsonb NOT NULL,
  approval_reference text NOT NULL
) ON COMMIT DROP;
CREATE TEMP VIEW rta_acl_snapshot AS
${snapshotSelectSql(identity)};
DO $rta$
DECLARE
  api_oid oid;
  api_name text := ${sqlString(identity.apiRole)};
  expected_baseline jsonb := ${sqlJson(snapshot)};
  planned jsonb := ${sqlJson(planned)};
  before_state jsonb;
  after_state jsonb;
  item record;
  op_item record;
  table_state jsonb;
  planned_count integer := 0;
  present_count integer := 0;
  missing_count integer := 0;
  revoked jsonb := '[]'::jsonb;
BEGIN
  SELECT s INTO before_state FROM pg_temp.rta_acl_snapshot;
  SELECT oid INTO api_oid FROM pg_roles WHERE rolname = api_name;
  IF api_oid IS NULL THEN
    RAISE EXCEPTION 'RTA_API_ROLE_MISSING';
  END IF;
${validateTableMetadataGuard('before_state', 'expected_baseline', 'RTA_BASELINE_MISMATCH')}
${validatePrivilegeBaselineSql('before_state', 'expected_baseline')}
  FOR item IN
    SELECT value->>'table' AS table_name, value->>'privilege' AS privilege
    FROM jsonb_array_elements(planned)
  LOOP
    IF item.privilege NOT IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
       OR NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(expected_baseline->'tables') t
         WHERE t->>'name' = item.table_name
       )
    THEN
      RAISE EXCEPTION 'RTA_UNEXPECTED_PRIVILEGE';
    END IF;
    planned_count := planned_count + 1;
    SELECT t INTO table_state
    FROM jsonb_array_elements(before_state->'tables') t
    WHERE t->>'name' = item.table_name;
    IF coalesce((table_state->'apiRole'->'direct'->>item.privilege)::boolean, false)
       AND coalesce((table_state->'apiRole'->'effective'->>item.privilege)::boolean, false)
    THEN
      present_count := present_count + 1;
    ELSE
      missing_count := missing_count + 1;
    END IF;
  END LOOP;
  IF present_count <> 0 AND missing_count <> 0 THEN
    RAISE EXCEPTION 'RTA_PARTIAL_OR_DRIFTED_PRIVILEGES';
  END IF;
  IF present_count = planned_count THEN
${planned
  .map(
    (item) =>
      `    REVOKE ${item.privilege} ON TABLE public.${quoteIdent(item.table)} FROM ${quoteIdent(identity.apiRole)} RESTRICT;`,
  )
  .join('\n')}
    revoked := ${sqlJson(planned)};
  ELSE
    -- Idempotent rollback retry: the exact planned privileges are already absent.
    NULL;
  END IF;
  SELECT s INTO after_state FROM pg_temp.rta_acl_snapshot;
${validateTableMetadataGuard('after_state', 'before_state', 'RTA_UNEXPECTED_STATE_CHANGE')}
  FOR item IN
    SELECT value->>'table' AS table_name, value->>'privilege' AS privilege
    FROM jsonb_array_elements(planned)
  LOOP
    SELECT t INTO table_state
    FROM jsonb_array_elements(after_state->'tables') t
    WHERE t->>'name' = item.table_name;
    IF coalesce((table_state->'apiRole'->'direct'->>item.privilege)::boolean, false)
       OR coalesce((table_state->'apiRole'->'effective'->>item.privilege)::boolean, false)
    THEN
      RAISE EXCEPTION 'RTA_ROLLBACK_NOT_EFFECTIVE';
    END IF;
  END LOOP;
  FOR i IN 0 .. jsonb_array_length(before_state->'tables') - 1 LOOP
    FOR op_item IN
      SELECT value AS privilege
      FROM jsonb_array_elements_text('["SELECT","INSERT","UPDATE","DELETE"]'::jsonb)
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(planned) p
        WHERE p->>'table' = (before_state->'tables')->i->>'name'
          AND p->>'privilege' = op_item.privilege
      ) THEN
        IF ((after_state->'tables')->i->'apiRole'->'direct'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'direct'->>op_item.privilege)
           OR ((after_state->'tables')->i->'apiRole'->'effective'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'effective'->>op_item.privilege)
           OR ((after_state->'tables')->i->'apiRole'->'grantable'->>op_item.privilege)
             IS DISTINCT FROM
           ((before_state->'tables')->i->'apiRole'->'grantable'->>op_item.privilege)
        THEN
          RAISE EXCEPTION 'RTA_UNEXPECTED_STATE_CHANGE';
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  INSERT INTO pg_temp.rta_acl_receipt(
    before_state, after_state, planned, revoked, approval_reference
  ) VALUES (
    before_state, after_state, planned, revoked, ${sqlString(approval)}
  );
END
$rta$;
SELECT jsonb_build_object(
  'kind', 'srvf-runtime-role-three-table-acl-rollback-receipt/v1',
  'approvalReference', approval_reference,
  'apiRole', ${sqlString(identity.apiRole)},
  'database', jsonb_build_object('name', ${sqlString(identity.database)}, 'oid', ${identity.databaseOid}),
  'planned', planned,
  'revoked', revoked,
  'before', before_state,
  'after', after_state
) AS receipt
FROM pg_temp.rta_acl_receipt;
COMMIT;
`;
  return {
    sql,
    sqlSha256: sha(sql),
    baselineSha256: baselineSha,
    approvalReference: approval,
    planned,
  };
}

export function diffSnapshots(
  identityRaw: unknown,
  beforeRaw: unknown,
  afterRaw: unknown,
): SnapshotDiff {
  const identity = validateIdentity(identityRaw, false);
  const before = validateSnapshot(identity, beforeRaw);
  const after = validateSnapshot(identity, afterRaw);
  if (canonicalJson(before.otherObjects) !== canonicalJson(after.otherObjects))
    throw new Error('RTA_EXTRA_OBJECTS_CHANGED');
  const beforeCore = { ...before, tables: [], ready: false };
  const afterCore = { ...after, tables: [], ready: false };
  if (canonicalJson(beforeCore) !== canonicalJson(afterCore))
    throw new Error('RTA_UNEXPECTED_STATE_CHANGE');
  const added: PrivilegePlanItem[] = [];
  const removed: PrivilegePlanItem[] = [];
  for (const expectedTable of RUNTIME_TABLES) {
    const left = tableSnapshot(before, expectedTable.name);
    const right = tableSnapshot(after, expectedTable.name);
    const metadataLeft = {
      ...left,
      apiRole: { ...left.apiRole, effective: {}, direct: {}, grantable: {} },
    };
    const metadataRight = {
      ...right,
      apiRole: { ...right.apiRole, effective: {}, direct: {}, grantable: {} },
    };
    if (canonicalJson(metadataLeft) !== canonicalJson(metadataRight))
      throw new Error('RTA_UNEXPECTED_STATE_CHANGE');
    for (const privilege of RUNTIME_PRIVILEGES) {
      if (
        left.apiRole.grantable[privilege] !== right.apiRole.grantable[privilege] ||
        left.apiRole.effective[privilege] !== right.apiRole.effective[privilege] ||
        left.apiRole.direct[privilege] !== right.apiRole.direct[privilege]
      ) {
        const wasPresent = left.apiRole.effective[privilege] && left.apiRole.direct[privilege];
        const nowPresent = right.apiRole.effective[privilege] && right.apiRole.direct[privilege];
        if (wasPresent !== nowPresent) {
          (nowPresent ? added : removed).push({ table: expectedTable.name, privilege });
          continue;
        }
        throw new Error('RTA_UNEXPECTED_STATE_CHANGE');
      }
    }
  }
  return {
    mode: 'diff',
    baselineSha256: snapshotSha256(before),
    afterSha256: snapshotSha256(after),
    added,
    removed,
    otherObjectsDigest: before.otherObjects.digest,
  };
}

function readJsonInput(): unknown {
  return JSON.parse(readFileSync(0, 'utf8')) as unknown;
}
function inputRecord(raw: unknown): Record<string, unknown> {
  return record(raw, 'RTA_INPUT_INVALID');
}

export function runCli(argv: readonly string[]): string {
  if (argv.length !== 1) throw new Error('RTA_MODE_REQUIRED');
  const mode = argv[0];
  switch (mode) {
    case 'check-sql': {
      const input = inputRecord(readJsonInput());
      return compileCheckSql(input.identity);
    }
    case 'drill': {
      const input = inputRecord(readJsonInput());
      return JSON.stringify(compileDrill(input.identity, input.snapshot), null, 2);
    }
    case 'launch': {
      const input = inputRecord(readJsonInput());
      return JSON.stringify(verifyLaunch(input.identity, input.snapshot), null, 2);
    }
    case 'grant-sql': {
      const input = inputRecord(readJsonInput());
      return compileGrantSql(input.identity, input.snapshot).sql;
    }
    case 'rollback-sql': {
      const input = inputRecord(readJsonInput());
      return compileRollbackSql(input.identity, input.snapshot).sql;
    }
    case 'diff': {
      const input = inputRecord(readJsonInput());
      return JSON.stringify(diffSnapshots(input.identity, input.before, input.after), null, 2);
    }
    default:
      throw new Error('RTA_MODE_INVALID');
  }
}

if (require.main === module) {
  try {
    process.stdout.write(runCli(process.argv.slice(2)));
  } catch (error) {
    const code =
      error instanceof Error && /^RTA_[A-Z0-9_]+$/.test(error.message)
        ? error.message
        : 'INVALID_INPUT';
    process.stderr.write(
      `Runtime role/three-table ACL offline compiler refused (${code}). No database connection was made.\n`,
    );
    process.exitCode = 1;
  }
}
