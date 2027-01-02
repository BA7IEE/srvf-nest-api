import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONFIRMED_PRODUCTION_TARGET,
  RUNTIME_PRIVILEGES,
  RUNTIME_REQUIRED_MIGRATIONS,
  RUNTIME_TABLES,
  R5_REVIEW_EXECUTOR_ROLE,
  R5_SEALED_ROLES,
  VERIFIED_ROLES,
  canonicalJson,
  compileCheckSql,
  compileDrill,
  compileGrantSql,
  compileRollbackSql,
  diffSnapshots,
  runCli,
  verifyLaunch,
  type AclSnapshot,
  type PrivilegePlanItem,
  type RuntimeAclIdentity,
} from '../../scripts/runtime-role-three-table-acl';
import { R5_CI_ROLES } from '../../test/helpers/r5-ci-source-binding';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const identity: RuntimeAclIdentity = {
  database: 'srvf_production',
  databaseOid: 4242,
  cluster: '1234567890123456789',
  schema: 'public',
  apiRole: 'srvf_core_private_api',
  approvalReference: 'approval/item76-demo-001',
};
const flags = () => ({ SELECT: false, INSERT: false, UPDATE: false, DELETE: false });

function baselineSnapshot(): AclSnapshot {
  const roles = VERIFIED_ROLES.map((role, index) => ({
    name: role.name,
    exists: true,
    oid: 2001 + index,
    canLogin: false,
    superuser: false,
    createDb: false,
    createRole: false,
    replication: false,
    bypassRls: false,
    inherit: role.inherit,
  }));
  return {
    schemaVersion: 1,
    database: { name: identity.database, oid: identity.databaseOid },
    cluster: identity.cluster,
    schema: { name: 'public', exists: true, owner: 'postgres' },
    apiRole: {
      name: identity.apiRole,
      exists: true,
      oid: 4100,
      canLogin: true,
      superuser: false,
      createDb: false,
      createRole: false,
      replication: false,
      bypassRls: false,
      inherit: false,
      memberOf: [],
      membersOfApi: [],
      ownsAnyObject: false,
      schemaUsage: true,
      schemaCreate: false,
      dbConnect: true,
      dbCreate: false,
      dbTemp: false,
    },
    sealedRoles: roles,
    sealedMemberships: [
      {
        role: 'r5_boundary_caller_h7c6',
        member: 'r5_human_queue_login_20261030_q1',
        inherit: true,
        set: true,
        admin: false,
      },
      {
        role: 'r5_boundary_caller_h7c6',
        member: 'r5_untrusted_caller_login_20261030_q1',
        inherit: false,
        set: true,
        admin: false,
      },
    ],
    tables: RUNTIME_TABLES.map((table) => ({
      schema: 'public',
      name: table.name,
      exists: true,
      relkind: 'r',
      owner: 'postgres',
      columns: [...table.columns],
      columnsMatch: true,
      apiRole: {
        effective: flags(),
        direct: flags(),
        grantable: flags(),
        otherTablePrivileges: [],
        columnGrants: [],
      },
      public: {
        direct: flags(),
        grantable: flags(),
        columnGrants: [],
      },
    })),
    migrations: {
      ledgerExists: true,
      unresolvedCount: 0,
      entries: RUNTIME_REQUIRED_MIGRATIONS.map((migration, index) => ({
        name: migration.name,
        checksum: migration.sha256,
        finished: true,
        rolledBack: false,
        startedAt: `2027-01-02T00:00:0${index}.000000`,
      })),
    },
    otherObjects: {
      count: 17,
      digest: createHash('sha256').update('synthetic-extra-objects').digest('hex'),
    },
    ready: false,
  };
}

function recomputeSnapshotReady(snapshot: AclSnapshot): AclSnapshot {
  snapshot.ready = RUNTIME_TABLES.every((table) => {
    const row = snapshot.tables.find((item) => item.name === table.name)!;
    return RUNTIME_PRIVILEGES.every(
      (privilege) => row.apiRole.effective[privilege] && row.apiRole.direct[privilege],
    );
  });
  return snapshot;
}

function applyGrants(snapshot: AclSnapshot, items: readonly PrivilegePlanItem[]): AclSnapshot {
  const next = clone(snapshot);
  for (const item of items) {
    const row = next.tables.find((table) => table.name === item.table)!;
    row.apiRole.effective[item.privilege] = true;
    row.apiRole.direct[item.privilege] = true;
  }
  return recomputeSnapshotReady(next);
}

function allPrivileges(): PrivilegePlanItem[] {
  return RUNTIME_TABLES.flatMap((table) =>
    RUNTIME_PRIVILEGES.map((privilege) => ({
      table: table.name,
      privilege,
    })),
  );
}

describe('item 76 offline runtime role and three-table ACL material', () => {
  it('pins the confirmed production target, six roles, four tables and three ordered migrations', () => {
    expect(CONFIRMED_PRODUCTION_TARGET).toEqual({
      database: 'srvf_production',
      apiRole: 'srvf_core_private_api',
    });
    expect(R5_SEALED_ROLES).toHaveLength(5);
    expect(new Set(R5_SEALED_ROLES.map((role) => role.name)).size).toBe(5);
    expect(new Set(Object.values(R5_CI_ROLES))).toEqual(
      new Set(R5_SEALED_ROLES.map((role) => role.name)),
    );
    expect(R5_SEALED_ROLES.find((role) => role.code === 'C')?.name).toBe('r5_boundary_caller_h7c6');
    expect(R5_REVIEW_EXECUTOR_ROLE).toEqual({
      code: 'E',
      name: 'r5_review_executor_20270101',
      inherit: false,
    });
    expect(VERIFIED_ROLES).toHaveLength(6);
    expect(new Set(VERIFIED_ROLES.map((role) => role.name)).size).toBe(6);
    expect(RUNTIME_REQUIRED_MIGRATIONS).toEqual([
      {
        name: '20270101031800_completed_correction_steps',
        sha256: '6c4486a865268530cc08cd0f18bf8ec6548ba7475cf8a42299fc3a9b201f22c8',
      },
      {
        name: '20270101031900_trusted_correction_review',
        sha256: 'c8590597a13a0a1fd57b2ecdf8e8d762dfbbc49473a3833f87dd9e5576d85773',
      },
      {
        name: '20270101133500_activity_initiation_mode',
        sha256: 'ca0c41fd98023ebe2d7c9cd1ba84394d7ed0cf5aea6d3631bf8965acad9c2f09',
      },
    ]);
    const r5Migration = readFileSync(
      'prisma/migrations/20261031223000_r5_correction_set_materialization/migration.sql',
      'utf8',
    );
    const r5Doc = readFileSync('docs/ops/r5-human-correction-installation.md', 'utf8');
    for (const role of R5_SEALED_ROLES) {
      expect(r5Migration).toContain(role.name);
      expect(r5Doc).toContain(role.name);
    }
    expect(RUNTIME_TABLES.map((table) => table.name)).toEqual([
      'UserLoginSecurity',
      'MemberAccountGrantItem',
      'AttendanceSettlementWithdrawalReceipt',
      'AttendanceCorrectionStep',
    ]);
    expect(
      RUNTIME_TABLES.find((table) => table.name === 'AttendanceCorrectionStep')?.columns,
    ).toEqual([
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
    ]);
    expect([...RUNTIME_PRIVILEGES]).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    const mergedMigrationNames = [
      '20261224160000_member_login_protection',
      '20261225030000_member_account_grant_item',
      '20261231140000_ordinary_settlement_withdrawal',
      '20270101031800_completed_correction_steps',
      '20270101031900_trusted_correction_review',
      '20270101133500_activity_initiation_mode',
    ];
    const migrationSql = [
      'prisma/migrations/20261224160000_member_login_protection/migration.sql',
      'prisma/migrations/20261225030000_member_account_grant_item/migration.sql',
      'prisma/migrations/20261231140000_ordinary_settlement_withdrawal/migration.sql',
      'prisma/migrations/20270101031800_completed_correction_steps/migration.sql',
      'prisma/migrations/20270101031900_trusted_correction_review/migration.sql',
      'prisma/migrations/20270101133500_activity_initiation_mode/migration.sql',
    ]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    for (const table of RUNTIME_TABLES) {
      expect(schema).toContain(`model ${table.name} {`);
      expect(migrationSql).toContain(`CREATE TABLE "${table.name}"`);
      for (const column of table.columns) expect(migrationSql).toContain(`"${column}"`);
    }
    for (const migration of RUNTIME_REQUIRED_MIGRATIONS.filter((item) =>
      mergedMigrationNames.includes(item.name),
    )) {
      const sql = readFileSync(`prisma/migrations/${migration.name}/migration.sql`, 'utf8');
      expect(createHash('sha256').update(sql).digest('hex')).toBe(migration.sha256);
    }
    expect(migrationSql).toContain('r5_review_executor_20270101');
    const script = readFileSync('scripts/runtime-role-three-table-acl.ts', 'utf8');
    expect(script).toContain('srvf_production');
    expect(script).toContain('srvf_core_private_api');
    expect(script).toContain('r5_review_executor_20270101');
    expect(script).toContain('AttendanceCorrectionStep');
    for (const migration of RUNTIME_REQUIRED_MIGRATIONS) {
      expect(script).toContain(migration.name);
      expect(script).toContain(migration.sha256);
    }
    expect(script).not.toMatch(
      /@prisma\/client|from 'pg'|require\('pg'\)|DATABASE_URL|process\.env/,
    );
    expect(script).not.toContain('t63_api');
    expect(script).not.toContain('srvf_dp_acceptance_runtime');
  });

  it('compiles read-only preflight SQL that verifies roles, target, schema, API account, tables, migrations and privileges', () => {
    const sql = compileCheckSql(identity);
    expect(sql).toContain('\\set ON_ERROR_STOP on');
    expect(sql).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;');
    expect(sql.trimEnd().endsWith('ROLLBACK;')).toBe(true);
    expect(sql).toContain(identity.database);
    expect(sql).toContain(String(identity.databaseOid));
    expect(sql).toContain(identity.cluster);
    expect(sql).toContain(identity.apiRole);
    expect(sql).toContain('pg_control_system()');
    expect(sql).toContain("n.nspname = 'public'");
    expect(sql).toContain('pg_auth_members');
    expect(sql).toContain('has_table_privilege');
    expect(sql).toContain('aclexplode');
    expect(sql).toContain('public."_prisma_migrations"');
    expect(sql).toContain('\\gset');
    expect(sql).toContain('\\echo :receipt');
    expect(sql).toContain('\\if :ready');
    expect(sql).toContain("'ready'");
    expect(sql).toContain("jsonb_array_length(s->'tables') = 4");
    expect(sql).toContain('count(*) = 6');
    for (const role of VERIFIED_ROLES) expect(sql).toContain(role.name);
    for (const migration of RUNTIME_REQUIRED_MIGRATIONS) {
      expect(sql).toContain(migration.name);
      expect(sql).toContain(migration.sha256);
    }
    for (const table of RUNTIME_TABLES) {
      expect(sql).toContain(table.name);
      for (const column of table.columns) expect(sql).toContain(column);
    }
    expect(sql).not.toMatch(/^\s*(GRANT|REVOKE|CREATE\s+ROLE|ALTER\s+ROLE|DROP\s+ROLE)\b/im);
    expect(sql).not.toMatch(/\b(PUBLIC|SUPERUSER|GRANT\s+OPTION)\b/);
    expect(() => compileCheckSql({ ...identity, schema: 'private' })).toThrow(
      'RTA_SCHEMA_UNSUPPORTED',
    );
    expect(() => compileCheckSql({ ...identity, apiRole: 'r5_boundary_caller_h7c6' })).toThrow(
      'RTA_API_ROLE_UNSAFE',
    );
    expect(() => compileCheckSql({ ...identity, apiRole: 'some_other_api' })).toThrow(
      'RTA_API_ROLE_NOT_CONFIRMED',
    );
    expect(() => compileCheckSql({ ...identity, database: 'other_database' })).toThrow(
      'RTA_DATABASE_NOT_CONFIRMED',
    );
    expect(() => compileCheckSql({ ...identity, cluster: '1 or 2' })).toThrow(
      'RTA_IDENTITY_INVALID',
    );
  });

  it('drill only reports differences while launch requires all sixteen table privileges', () => {
    const baseline = recomputeSnapshotReady(baselineSnapshot());
    const drill = compileDrill(identity, baseline);
    expect(drill.mode).toBe('drill');
    expect(drill.executableSql).toBeNull();
    expect(drill.ready).toBe(false);
    expect(drill.missing).toEqual(allPrivileges());
    expect(drill.wouldAdd).toEqual(allPrivileges());
    expect(drill.preciseRollbackPlan).toEqual(allPrivileges());
    expect(drill.alreadyPresent).toEqual([]);
    expect(drill.migrations).toEqual(
      RUNTIME_REQUIRED_MIGRATIONS.map((migration) => migration.name),
    );
    expect(drill.baselineSha256).toBe(
      createHash('sha256').update(canonicalJson(baseline)).digest('hex'),
    );
    expect(() => verifyLaunch(identity, baseline)).toThrow('RTA_PRIVILEGES_MISSING');
    expect(() => compileGrantSql(identity, baseline)).not.toThrow();
    expect(() => compileGrantSql(identity, applyGrants(baseline, allPrivileges()))).toThrow(
      'RTA_NO_MISSING_PRIVILEGES',
    );
    const after = applyGrants(baseline, allPrivileges());
    const afterDrill = compileDrill(identity, after);
    expect(afterDrill.ready).toBe(true);
    expect(afterDrill.missing).toEqual([]);
    expect(afterDrill.alreadyPresent).toHaveLength(allPrivileges().length);
    const launch = verifyLaunch(identity, after);
    expect(launch).toMatchObject({
      mode: 'launch',
      ready: true,
      missing: [],
      migrations: RUNTIME_REQUIRED_MIGRATIONS.map((migration) => migration.name),
    });
  });

  it.each([
    [
      'missing role',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles = snapshot.sealedRoles.filter(
          (role) => role.name !== 'r5_boundary_caller_h7c6',
        );
      },
      'RTA_ROLE_MISSING',
    ],
    [
      'non-existent sealed role',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles[0].exists = false;
      },
      'RTA_ROLE_MISSING',
    ],
    [
      'missing review executor role',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles = snapshot.sealedRoles.filter(
          (role) => role.name !== 'r5_review_executor_20270101',
        );
      },
      'RTA_ROLE_MISSING',
    ],
    [
      'wrong inheritance on P',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles.find(
          (role) => role.name === 'r5_human_queue_login_20261030_q1',
        )!.inherit = false;
      },
      'RTA_ROLE_PRIVILEGE_MISMATCH',
    ],
    [
      'review executor inherits',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles.find((role) => role.name === 'r5_review_executor_20270101')!.inherit =
          true;
      },
      'RTA_ROLE_PRIVILEGE_MISMATCH',
    ],
    [
      'review executor has role membership',
      (snapshot: AclSnapshot) => {
        snapshot.sealedMemberships.push({
          role: 'r5_boundary_caller_h7c6',
          member: 'r5_review_executor_20270101',
          inherit: false,
          set: true,
          admin: false,
        });
      },
      'RTA_ROLE_PRIVILEGE_MISMATCH',
    ],
    [
      'extra sealed membership',
      (snapshot: AclSnapshot) => {
        snapshot.sealedMemberships.push({
          role: 'r5_boundary_caller_h7c6',
          member: 'r5_mat_writer_20261029_q1',
          inherit: false,
          set: true,
          admin: false,
        });
      },
      'RTA_ROLE_PRIVILEGE_MISMATCH',
    ],
    [
      'admin option on sealed membership',
      (snapshot: AclSnapshot) => {
        snapshot.sealedMemberships[0].admin = true;
      },
      'RTA_ROLE_PRIVILEGE_MISMATCH',
    ],
    [
      'wrong API account name',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.name = 'another_api';
      },
      'RTA_API_ROLE_MISMATCH',
    ],
    [
      'missing API account',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.exists = false;
      },
      'RTA_API_ROLE_MISSING',
    ],
    [
      'superuser API account',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.superuser = true;
      },
      'RTA_API_ROLE_UNSAFE',
    ],
    [
      'API account with role membership',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.memberOf = ['some_role'];
      },
      'RTA_API_ROLE_UNSAFE',
    ],
    [
      'API account owning objects',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.ownsAnyObject = true;
      },
      'RTA_API_ROLE_UNSAFE',
    ],
    [
      'API account with schema CREATE',
      (snapshot: AclSnapshot) => {
        snapshot.apiRole.schemaCreate = true;
      },
      'RTA_API_ROLE_UNSAFE',
    ],
    [
      'wrong database name',
      (snapshot: AclSnapshot) => {
        snapshot.database.name = 'other_database';
      },
      'RTA_TARGET_MISMATCH',
    ],
    [
      'wrong database OID',
      (snapshot: AclSnapshot) => {
        snapshot.database.oid = 9999;
      },
      'RTA_TARGET_MISMATCH',
    ],
    [
      'wrong cluster',
      (snapshot: AclSnapshot) => {
        snapshot.cluster = '999999';
      },
      'RTA_TARGET_MISMATCH',
    ],
    [
      'wrong schema',
      (snapshot: AclSnapshot) => {
        snapshot.schema.name = 'private';
      },
      'RTA_SCHEMA_MISMATCH',
    ],
    [
      'missing public schema',
      (snapshot: AclSnapshot) => {
        snapshot.schema.exists = false;
      },
      'RTA_SCHEMA_MISMATCH',
    ],
    [
      'table in wrong schema',
      (snapshot: AclSnapshot) => {
        (snapshot.tables[0] as { schema: string }).schema = 'private';
      },
      'RTA_SCHEMA_MISMATCH',
    ],
    [
      'missing table',
      (snapshot: AclSnapshot) => {
        snapshot.tables = snapshot.tables.filter(
          (table) => table.name !== 'MemberAccountGrantItem',
        );
      },
      'RTA_TABLE_MISSING',
    ],
    [
      'non-existent table',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].exists = false;
      },
      'RTA_TABLE_MISSING',
    ],
    [
      'missing AttendanceCorrectionStep table',
      (snapshot: AclSnapshot) => {
        snapshot.tables = snapshot.tables.filter(
          (table) => table.name !== 'AttendanceCorrectionStep',
        );
      },
      'RTA_TABLE_MISSING',
    ],
    [
      'wrong table columns',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].columns = ['userId'];
      },
      'RTA_TABLE_SCHEMA_MISMATCH',
    ],
    [
      'wrong AttendanceCorrectionStep columns',
      (snapshot: AclSnapshot) => {
        snapshot.tables.find((table) => table.name === 'AttendanceCorrectionStep')!.columns = [
          'actionCode',
        ];
      },
      'RTA_TABLE_SCHEMA_MISMATCH',
    ],
    [
      'columnsMatch false',
      (snapshot: AclSnapshot) => {
        snapshot.tables[1].columnsMatch = false;
      },
      'RTA_TABLE_SCHEMA_MISMATCH',
    ],
    [
      'table is a view',
      (snapshot: AclSnapshot) => {
        snapshot.tables[2].relkind = 'v';
      },
      'RTA_TABLE_SCHEMA_MISMATCH',
    ],
    [
      'grant option exists',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].apiRole.grantable.SELECT = true;
      },
      'RTA_GRANT_OPTION_PRESENT',
    ],
    [
      'public privilege exists',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].public.direct.SELECT = true;
      },
      'RTA_PUBLIC_PRIVILEGE_PRESENT',
    ],
    [
      'unexpected table privilege exists',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].apiRole.otherTablePrivileges = ['TRUNCATE'];
      },
      'RTA_TABLE_PRIVILEGE_CONFLICT',
    ],
    [
      'grantable column grant exists',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].apiRole.columnGrants = [
          { column: 'userId', privilege: 'SELECT', grantable: true },
        ];
      },
      'RTA_GRANT_OPTION_PRESENT',
    ],
    [
      'effective and direct privilege flags differ',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].apiRole.effective.SELECT = true;
      },
      'RTA_TABLE_PRIVILEGE_INCONSISTENT',
    ],
    [
      'migration ledger missing',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.ledgerExists = false;
      },
      'RTA_MIGRATION_LEDGER_MISSING',
    ],
    [
      'migration ledger unresolved',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.unresolvedCount = 1;
      },
      'RTA_MIGRATION_LEDGER_UNRESOLVED',
    ],
    [
      'missing required migration entry',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.entries.pop();
      },
      'RTA_MIGRATION_MISSING',
    ],
    [
      'reordered required migrations',
      (snapshot: AclSnapshot) => {
        const last = snapshot.migrations.entries.pop()!;
        snapshot.migrations.entries.splice(1, 0, last);
      },
      'RTA_MIGRATION_ORDER',
    ],
    [
      'wrong migration checksum',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.entries[0].checksum = '0'.repeat(64);
      },
      'RTA_MIGRATION_CHECKSUM_MISMATCH',
    ],
    [
      'unfinished migration',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.entries[1].finished = false;
      },
      'RTA_MIGRATION_INCOMPLETE',
    ],
    [
      'rolled back migration',
      (snapshot: AclSnapshot) => {
        snapshot.migrations.entries[1].rolledBack = true;
      },
      'RTA_MIGRATION_INCOMPLETE',
    ],
  ])('rejects %s before any write SQL can be generated', (_name, mutate, code) => {
    const snapshot = baselineSnapshot();
    mutate(snapshot);
    expect(() => compileDrill(identity, snapshot)).toThrow(code);
    expect(() => verifyLaunch(identity, snapshot)).toThrow(code);
    expect(() => compileGrantSql(identity, snapshot)).toThrow(code);
    expect(() => compileRollbackSql(identity, snapshot)).toThrow(code);
  });

  it('compiles an explicitly approved, guarded, idempotent grant limited to four tables and four privileges', () => {
    const baseline = recomputeSnapshotReady(baselineSnapshot());
    const withoutApproval = { ...identity };
    delete withoutApproval.approvalReference;
    expect(() => compileGrantSql(withoutApproval, baseline)).toThrow('RTA_APPROVAL_REQUIRED');
    expect(() => compileGrantSql({ ...identity, approvalReference: 'x' }, baseline)).toThrow(
      'RTA_APPROVAL_INVALID',
    );
    const compiled = compileGrantSql(identity, baseline);
    expect(compiled.approvalReference).toBe(identity.approvalReference);
    expect(compiled.planned).toEqual(allPrivileges());
    expect(compiled.sqlSha256).toBe(createHash('sha256').update(compiled.sql).digest('hex'));
    expect(compiled.sql.startsWith('BEGIN;')).toBe(true);
    expect(compiled.sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(compiled.sql).toContain('pg_advisory_xact_lock');
    expect(compiled.sql).toContain('RTA_BASELINE_MISMATCH');
    expect(compiled.sql).toContain('RTA_BASELINE_PRIVILEGE_MISMATCH');
    expect(compiled.sql).toContain('RTA_PARTIAL_OR_DRIFTED_PRIVILEGES');
    expect(compiled.sql).toContain('RTA_UNEXPECTED_STATE_CHANGE');
    expect(compiled.sql).toContain('RTA_GRANT_NOT_EFFECTIVE');
    expect(compiled.sql).toContain('srvf-runtime-role-three-table-acl-grant-receipt/v1');
    expect(compiled.sql).toContain('Idempotent retry');
    expect(compiled.sql).toContain(identity.approvalReference!);
    expect(compiled.sql).toContain('"otherObjects"');
    expect(compiled.sql).toContain('CREATE TEMP VIEW rta_acl_snapshot AS');
    expect(compiled.sql).toContain("jsonb_build_object('ready'");
    const grantLines = compiled.sql.split('\n').filter((line) => /^\s*GRANT\b/.test(line));
    expect(grantLines).toHaveLength(allPrivileges().length);
    for (const line of grantLines) {
      expect(line).toMatch(
        /^\s*GRANT (SELECT|INSERT|UPDATE|DELETE) ON TABLE public\."(UserLoginSecurity|MemberAccountGrantItem|AttendanceSettlementWithdrawalReceipt|AttendanceCorrectionStep)" TO "srvf_core_private_api";$/,
      );
    }
    expect(compiled.sql).not.toMatch(/GRANT\s+OPTION/i);
    expect(compiled.sql).not.toMatch(/\bPUBLIC\b/);
    expect(compiled.sql).not.toMatch(/\bSUPERUSER\b/);
    expect(compiled.sql).not.toMatch(
      /\b(ALL\s+TABLES|CREATE\s+ROLE|ALTER\s+ROLE|DROP\s+ROLE|ALTER\s+DEFAULT\s+PRIVILEGES|REVOKE)\b/i,
    );
    expect(compiled.sql).not.toContain('OtherTable');
    expect(compiled.sql).not.toContain('AuditLog');
  });

  it('keeps existing privileges, computes precise rollback and treats retry as no-op', () => {
    const baseline = recomputeSnapshotReady(baselineSnapshot());
    const pre = clone(baseline);
    const userLogin = pre.tables.find((table) => table.name === 'UserLoginSecurity')!;
    const existing: PrivilegePlanItem = { table: 'UserLoginSecurity', privilege: 'SELECT' };
    userLogin.apiRole.effective.SELECT = true;
    userLogin.apiRole.direct.SELECT = true;
    recomputeSnapshotReady(pre);

    const drill = compileDrill(identity, pre);
    expect(drill.missing).toHaveLength(allPrivileges().length - 1);
    expect(drill.missing).not.toContainEqual(existing);
    expect(drill.preciseRollbackPlan).toEqual(drill.missing);
    const grant = compileGrantSql(identity, pre);
    expect(grant.planned).toEqual(drill.missing);
    const grantLines = grant.sql.split('\n').filter((line) => /^\s*GRANT\b/.test(line));
    expect(grantLines).toHaveLength(allPrivileges().length - 1);
    expect(grantLines).not.toContain(
      'GRANT SELECT ON TABLE public."UserLoginSecurity" TO "srvf_core_private_api";',
    );

    const withoutApproval = { ...identity };
    delete withoutApproval.approvalReference;
    expect(() => compileRollbackSql(withoutApproval, pre)).toThrow('RTA_APPROVAL_REQUIRED');
    const rollback = compileRollbackSql(identity, pre);
    expect(rollback.planned).toEqual(drill.missing);
    expect(rollback.sql.startsWith('BEGIN;')).toBe(true);
    expect(rollback.sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(rollback.sql).toContain('RTA_BASELINE_PRIVILEGE_MISMATCH');
    expect(rollback.sql).toContain('RTA_ROLLBACK_NOT_EFFECTIVE');
    expect(rollback.sql).toContain('RTA_PARTIAL_OR_DRIFTED_PRIVILEGES');
    expect(rollback.sql).toContain('srvf-runtime-role-three-table-acl-rollback-receipt/v1');
    expect(rollback.sql).toContain('Idempotent rollback retry');
    expect(rollback.sql).not.toMatch(/^\s*GRANT\b/im);
    expect(rollback.sql).not.toMatch(/\bGRANT\s+OPTION\b/i);
    expect(rollback.sql).not.toMatch(/\bPUBLIC\b/);
    expect(rollback.sql).not.toMatch(/\bSUPERUSER\b/);
    expect(rollback.sql).not.toMatch(/\bCASCADE\b/);
    expect(rollback.sql).not.toMatch(
      /\b(ALL\s+TABLES|CREATE\s+ROLE|ALTER\s+ROLE|DROP\s+ROLE|ALTER\s+DEFAULT\s+PRIVILEGES)\b/i,
    );
    const rollbackLines = rollback.sql.split('\n').filter((line) => /^\s*REVOKE\b/.test(line));
    expect(rollbackLines).toHaveLength(allPrivileges().length - 1);
    for (const line of rollbackLines) {
      expect(line).toMatch(
        /^\s*REVOKE (SELECT|INSERT|UPDATE|DELETE) ON TABLE public\."(UserLoginSecurity|MemberAccountGrantItem|AttendanceSettlementWithdrawalReceipt|AttendanceCorrectionStep)" FROM "srvf_core_private_api" RESTRICT;$/,
      );
    }
    expect(rollbackLines).not.toContain(
      'REVOKE SELECT ON TABLE public."UserLoginSecurity" FROM "srvf_core_private_api" RESTRICT;',
    );
    expect(() => compileRollbackSql(identity, applyGrants(pre, drill.missing))).toThrow(
      'RTA_NO_APPLIED_GRANT',
    );

    const after = applyGrants(pre, drill.missing);
    const added = diffSnapshots(identity, pre, after);
    expect(added.added).toEqual(drill.missing);
    expect(added.removed).toEqual([]);
    expect(added.otherObjectsDigest).toBe(pre.otherObjects.digest);
    const restored = clone(after);
    for (const item of rollback.planned) {
      const row = restored.tables.find((table) => table.name === item.table)!;
      row.apiRole.effective[item.privilege] = false;
      row.apiRole.direct[item.privilege] = false;
    }
    recomputeSnapshotReady(restored);
    const removed = diffSnapshots(identity, after, restored);
    expect(removed.added).toEqual([]);
    expect(removed.removed).toEqual(drill.missing);
    expect(canonicalJson(restored.tables)).toBe(canonicalJson(pre.tables));
  });

  it('keeps ready in every snapshot query so check/grant receipts pass directly into diff', () => {
    const baseline = baselineSnapshot();
    const after = applyGrants(baseline, allPrivileges());
    expect(() => diffSnapshots(identity, baseline, after)).not.toThrow();
    const checkSql = compileCheckSql(identity);
    expect(checkSql).toContain("jsonb_build_object('ready'");
    const grantSql = compileGrantSql(identity, baseline).sql;
    const rollbackSql = compileRollbackSql(identity, baseline).sql;
    for (const sql of [grantSql, rollbackSql]) {
      expect(sql).toContain('CREATE TEMP VIEW rta_acl_snapshot AS');
      expect(sql).toContain("jsonb_build_object('ready'");
      expect(sql).toContain('RTA_BASELINE_PRIVILEGE_MISMATCH');
    }
    const missingReady = clone(baseline) as Partial<AclSnapshot>;
    delete missingReady.ready;
    expect(() => diffSnapshots(identity, missingReady, after)).toThrow('RTA_SNAPSHOT_INVALID');
  });

  it('detects extra-object changes and refuses anything outside the four-table scope', () => {
    const baseline = recomputeSnapshotReady(baselineSnapshot());
    const after = applyGrants(baseline, allPrivileges());
    const extraChanged = clone(after);
    extraChanged.otherObjects.digest = 'f'.repeat(64);
    expect(() => diffSnapshots(identity, baseline, extraChanged)).toThrow(
      'RTA_EXTRA_OBJECTS_CHANGED',
    );
    const otherPrivilegeChanged = clone(after);
    otherPrivilegeChanged.tables[0].apiRole.otherTablePrivileges = ['TRUNCATE'];
    expect(() => diffSnapshots(identity, baseline, otherPrivilegeChanged)).toThrow(
      'RTA_TABLE_PRIVILEGE_CONFLICT',
    );
    const publicChanged = clone(after);
    publicChanged.tables[0].public.direct.SELECT = true;
    expect(() => diffSnapshots(identity, baseline, publicChanged)).toThrow(
      'RTA_PUBLIC_PRIVILEGE_PRESENT',
    );
    expect(() => compileGrantSql(identity, { ...baseline, ready: 'true' })).toThrow(
      'RTA_SNAPSHOT_INVALID',
    );
  });

  it('does not expose an apply mode or any database access', () => {
    expect(() => runCli([])).toThrow('RTA_MODE_REQUIRED');
    expect(() => runCli(['apply'])).toThrow('RTA_MODE_INVALID');
    const script = readFileSync('scripts/runtime-role-three-table-acl.ts', 'utf8');
    expect(script).not.toMatch(
      /PrismaClient|@prisma\/client|from ['"]pg['"]|require\(['"]pg['"]\)/,
    );
    expect(script).not.toContain('process.env');
    expect(script).not.toContain('--apply');
  });
});
