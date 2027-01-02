import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  RUNTIME_PRIVILEGES,
  RUNTIME_TABLES,
  R5_SEALED_ROLES,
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
  database: 'reviewed_production_like',
  databaseOid: 4242,
  cluster: '1234567890123456789',
  schema: 'public',
  apiRole: 'srvf_controlled_api',
  approvalReference: 'approval/item76-demo-001',
};
const flags = () => ({ SELECT: false, INSERT: false, UPDATE: false, DELETE: false });

function baselineSnapshot(): AclSnapshot {
  const roles = R5_SEALED_ROLES.map((role, index) => ({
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
    otherObjects: {
      count: 17,
      digest: createHash('sha256').update('synthetic-extra-objects').digest('hex'),
    },
    ready: false,
  };
}

function refreshReady(snapshot: AclSnapshot): AclSnapshot {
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
  return refreshReady(next);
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
  it('pins the five authoritative sealed roles from tracked R5 migration/docs and only the three named tables', () => {
    expect(R5_SEALED_ROLES).toHaveLength(5);
    expect(new Set(R5_SEALED_ROLES.map((role) => role.name)).size).toBe(5);
    expect(new Set(Object.values(R5_CI_ROLES))).toEqual(
      new Set(R5_SEALED_ROLES.map((role) => role.name)),
    );
    expect(R5_SEALED_ROLES.find((role) => role.code === 'C')?.name).toBe('r5_boundary_caller_h7c6');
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
    ]);
    expect([...RUNTIME_PRIVILEGES]).toEqual(['SELECT', 'INSERT', 'UPDATE', 'DELETE']);
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    const migrations = [
      'prisma/migrations/20261224160000_member_login_protection/migration.sql',
      'prisma/migrations/20261225030000_member_account_grant_item/migration.sql',
      'prisma/migrations/20261231140000_ordinary_settlement_withdrawal/migration.sql',
    ]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n');
    for (const table of RUNTIME_TABLES) {
      expect(schema).toContain(`model ${table.name} {`);
      expect(migrations).toContain(`CREATE TABLE "${table.name}"`);
      for (const column of table.columns) expect(migrations).toContain(`"${column}"`);
    }
    const script = readFileSync('scripts/runtime-role-three-table-acl.ts', 'utf8');
    expect(script).not.toMatch(
      /@prisma\/client|from 'pg'|require\('pg'\)|DATABASE_URL|process\.env/,
    );
    expect(script).not.toContain('t63_api');
    expect(script).not.toContain('srvf_dp_acceptance_runtime');
  });

  it('compiles read-only preflight SQL that verifies roles, target, schema, API account, tables and privileges', () => {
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
    expect(sql).toContain('\\gset');
    expect(sql).toContain('\\echo :receipt');
    expect(sql).toContain('\\if :ready');
    for (const role of R5_SEALED_ROLES) expect(sql).toContain(role.name);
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
    expect(() => compileCheckSql({ ...identity, cluster: '1 or 2' })).toThrow(
      'RTA_IDENTITY_INVALID',
    );
  });

  it('drill only reports differences while launch requires all twelve table privileges', () => {
    const baseline = refreshReady(baselineSnapshot());
    const drill = compileDrill(identity, baseline);
    expect(drill.mode).toBe('drill');
    expect(drill.executableSql).toBeNull();
    expect(drill.ready).toBe(false);
    expect(drill.missing).toEqual(allPrivileges());
    expect(drill.wouldAdd).toEqual(allPrivileges());
    expect(drill.preciseRollbackPlan).toEqual(allPrivileges());
    expect(drill.alreadyPresent).toEqual([]);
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
    expect(afterDrill.alreadyPresent).toHaveLength(12);
    const launch = verifyLaunch(identity, after);
    expect(launch).toMatchObject({ mode: 'launch', ready: true, missing: [] });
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
      'wrong inheritance on P',
      (snapshot: AclSnapshot) => {
        snapshot.sealedRoles.find(
          (role) => role.name === 'r5_human_queue_login_20261030_q1',
        )!.inherit = false;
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
      'wrong table columns',
      (snapshot: AclSnapshot) => {
        snapshot.tables[0].columns = ['userId'];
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
  ])('rejects %s before any write SQL can be generated', (_name, mutate, code) => {
    const snapshot = baselineSnapshot();
    mutate(snapshot);
    expect(() => compileDrill(identity, snapshot)).toThrow(code);
    expect(() => verifyLaunch(identity, snapshot)).toThrow(code);
    expect(() => compileGrantSql(identity, snapshot)).toThrow(code);
    expect(() => compileRollbackSql(identity, snapshot)).toThrow(code);
  });

  it('compiles an explicitly approved, guarded, idempotent grant limited to three tables and four privileges', () => {
    const baseline = refreshReady(baselineSnapshot());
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
    expect(compiled.sql).toContain('RTA_PARTIAL_OR_DRIFTED_PRIVILEGES');
    expect(compiled.sql).toContain('RTA_UNEXPECTED_STATE_CHANGE');
    expect(compiled.sql).toContain('RTA_GRANT_NOT_EFFECTIVE');
    expect(compiled.sql).toContain('srvf-runtime-role-three-table-acl-grant-receipt/v1');
    expect(compiled.sql).toContain('Idempotent retry');
    expect(compiled.sql).toContain(identity.approvalReference!);
    expect(compiled.sql).toContain('"otherObjects"');
    expect(compiled.sql).toContain('CREATE TEMP VIEW rta_acl_snapshot AS');
    const grantLines = compiled.sql.split('\n').filter((line) => /^\s*GRANT\b/.test(line));
    expect(grantLines).toHaveLength(12);
    for (const line of grantLines) {
      expect(line).toMatch(
        /^\s*GRANT (SELECT|INSERT|UPDATE|DELETE) ON TABLE public\."(UserLoginSecurity|MemberAccountGrantItem|AttendanceSettlementWithdrawalReceipt)" TO "srvf_controlled_api";$/,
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
    const baseline = refreshReady(baselineSnapshot());
    const pre = clone(baseline);
    const userLogin = pre.tables.find((table) => table.name === 'UserLoginSecurity')!;
    const existing: PrivilegePlanItem = { table: 'UserLoginSecurity', privilege: 'SELECT' };
    userLogin.apiRole.effective.SELECT = true;
    userLogin.apiRole.direct.SELECT = true;
    refreshReady(pre);

    const drill = compileDrill(identity, pre);
    expect(drill.missing).toHaveLength(11);
    expect(drill.missing).not.toContainEqual(existing);
    expect(drill.preciseRollbackPlan).toEqual(drill.missing);
    const grant = compileGrantSql(identity, pre);
    expect(grant.planned).toEqual(drill.missing);
    const grantLines = grant.sql.split('\n').filter((line) => /^\s*GRANT\b/.test(line));
    expect(grantLines).toHaveLength(11);
    expect(grantLines).not.toContain(
      'GRANT SELECT ON TABLE public."UserLoginSecurity" TO "srvf_controlled_api";',
    );

    const withoutApproval = { ...identity };
    delete withoutApproval.approvalReference;
    expect(() => compileRollbackSql(withoutApproval, pre)).toThrow('RTA_APPROVAL_REQUIRED');
    const rollback = compileRollbackSql(identity, pre);
    expect(rollback.planned).toEqual(drill.missing);
    expect(rollback.sql.startsWith('BEGIN;')).toBe(true);
    expect(rollback.sql.trimEnd().endsWith('COMMIT;')).toBe(true);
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
    expect(rollbackLines).toHaveLength(11);
    for (const line of rollbackLines) {
      expect(line).toMatch(
        /^\s*REVOKE (SELECT|INSERT|UPDATE|DELETE) ON TABLE public\."(UserLoginSecurity|MemberAccountGrantItem|AttendanceSettlementWithdrawalReceipt)" FROM "srvf_controlled_api" RESTRICT;$/,
      );
    }
    expect(rollbackLines).not.toContain(
      'REVOKE SELECT ON TABLE public."UserLoginSecurity" FROM "srvf_controlled_api" RESTRICT;',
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
    refreshReady(restored);
    const removed = diffSnapshots(identity, after, restored);
    expect(removed.added).toEqual([]);
    expect(removed.removed).toEqual(drill.missing);
    expect(canonicalJson(restored.tables)).toBe(canonicalJson(pre.tables));
  });

  it('detects extra-object changes and refuses anything outside the three-table scope', () => {
    const baseline = refreshReady(baselineSnapshot());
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
