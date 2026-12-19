import { createHash } from 'node:crypto';
import { compileCorrectionInstallation } from '../../scripts/r5-correction-installation';
import {
  createHumanCorrectionTrustedConnection,
  humanCorrectionTargetSha256,
} from '../modules/activities/human-correction-trusted-connection';
import {
  assertR5AsyncCatalogPair,
  R5_ASYNC_SCOPE,
} from '../../test/helpers/r5-human-correction-async';
import type { PrismaService } from './prisma.service';
import {
  r5CiSourceBinding,
  R5_CI_DATABASE,
  R5_CI_ROLES,
  r5LaunchSourceBinding,
  type R5LaunchIdentity,
} from '../../test/helpers/r5-ci-source-binding';

const identity: R5LaunchIdentity = {
  database: 'reviewed_launch',
  databaseOid: 108,
  cluster: '23501932',
  roles: Object.fromEntries(Object.values(R5_CI_ROLES).map((name, i) => [name, i + 20])),
  ordinaryRole: { name: 'ordinary_api', oid: 101 },
  approvalReference: 'test/non-authoritative',
};
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const compiled = compileCorrectionInstallation(identity);
const evidence = {
  installation: {
    reference: 'test/install',
    sha256: digest('installation'),
    targetSha256: compiled.targetSha256,
  },
  authentication: {
    reference: 'test/auth',
    sha256: digest('auth'),
    targetSha256: compiled.targetSha256,
  },
  credentialBindingReference: 'test/no-credential',
};

describe('first installation compiler (synthetic offline inputs only)', () => {
  it('retains the NULL source guard until the explicit, source-pinned binding transaction', () => {
    const { sql, sqlSha256, installedRecord, targetSha256 } = compiled;
    const expected = r5LaunchSourceBinding(identity);
    expect(sqlSha256).toBe(digest(sql));
    expect(sql.startsWith('BEGIN;')).toBe(true);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql).not.toContain(R5_CI_DATABASE);
    expect(sql).toContain(expected.unboundBodySha256);
    expect(sql).toContain(expected.bodySha256);
    expect(sql).toContain("current_database() IS DISTINCT FROM (expected_catalog->>'database')");
    expect(sql).toContain('20261220004500_isolate_human_correction_items');
    expect(sql).not.toMatch(/^\s*(?:ALTER ROLE|CREATE ROLE|GRANT|ALTER DEFAULT PRIVILEGES)\b/im);
    const r = installedRecord(evidence);
    expect(r.ordinaryRole).toEqual(identity.ordinaryRole);
    expect(r.database).toEqual({ name: identity.database, oid: identity.databaseOid });
    expect(r.source.expectedCatalogSha256).toBe(expected.catalogSha256);
    expect(humanCorrectionTargetSha256(r)).toEqual(targetSha256);
    expect(
      createHumanCorrectionTrustedConnection({} as PrismaService, r, targetSha256),
    ).not.toBeNull();
  });
  it('never treats the installed record or the new target as its own reviewed pin', () => {
    const plan = compileCorrectionInstallation({ ...identity, databaseOid: 109 });
    expect(plan.targetSha256).not.toBe(compiled.targetSha256);
    expect(() => plan.installedRecord(evidence)).toThrow('R5_TARGET_RECEIPT_REQUIRED');
    expect(() =>
      createHumanCorrectionTrustedConnection(
        {} as PrismaService,
        compiled.installedRecord(evidence),
        plan.targetSha256,
      ),
    ).toThrow();
    expect(() =>
      compiled.installedRecord({ ...evidence, authentication: evidence.installation }),
    ).toThrow('R5_DISTINCT_RECEIPTS_REQUIRED');
    expect(() =>
      compiled.installedRecord({
        ...evidence,
        authentication: { ...evidence.authentication, sha256: 'not-a-hash' },
      }),
    ).toThrow();
  });
  it.each(Object.values(R5_CI_ROLES))('invalidates old receipts when %s is recreated', (name) => {
    const alternate = compileCorrectionInstallation({
      ...identity,
      roles: { ...identity.roles, [name]: 765 },
    });
    expect(alternate.sqlSha256).not.toBe(compiled.sqlSha256);
    expect(alternate.targetSha256).not.toBe(compiled.targetSha256);
    expect(() => alternate.installedRecord(evidence)).toThrow('R5_TARGET_RECEIPT_REQUIRED');
  });
  it('compares the independent async scope with the actual compiled pair, requiring both item tables', () => {
    const { base, supplemental } = r5CiSourceBinding({
      ...identity,
      database: R5_ASYNC_SCOPE.database,
      databaseOid: R5_ASYNC_SCOPE.databaseOid,
    });
    expect(() => assertR5AsyncCatalogPair(base, supplemental)).not.toThrow();
    for (const excluded of ['ActivityBatchJobItem', 'HumanCorrectionJobItem']) {
      const dropped = {
        ...supplemental,
        tables: supplemental.tables.filter((t) => t.name !== excluded),
      };
      expect(() => assertR5AsyncCatalogPair(base, dropped)).toThrow();
    }
  });
  it('assigns the original exact per-column capability only to the protected item', () => {
    const launch = r5LaunchSourceBinding(identity);
    const test = r5CiSourceBinding({ ...identity, database: R5_CI_DATABASE });
    const get = (tables: readonly { name: string }[], name: string) =>
      JSON.stringify(tables.find((t) => t.name === name));
    for (const v of [launch, test]) {
      const old = get(v.supplemental.tables, 'ActivityBatchJobItem');
      const protectedItem = get(v.supplemental.tables, 'HumanCorrectionJobItem');
      expect(protectedItem).not.toContain(identity.ordinaryRole.name);
      expect(protectedItem.split(R5_CI_ROLES.trusted)).toHaveLength(14);
      expect(old).not.toContain(R5_CI_ROLES.trusted);
      expect(protectedItem).toContain('ON UPDATE RESTRICT');
      expect(protectedItem).toContain('human-correction-commit:v2');
    }
    expect(get(launch.supplemental.tables, 'ActivityBatchJobItem')).toContain('ordinary_api=arwd/');
    expect(get(test.supplemental.tables, 'ActivityBatchJobItem')).not.toContain('ordinary_api');
    expect(() => r5CiSourceBinding(identity)).toThrow();
  });
  it.each([
    { database: R5_CI_DATABASE },
    { database: 'postgres' },
    { database: 'app_smoke' },
    { database: 'template1' },
    { database: "malformed'--" },
    { databaseOid: 0 },
    { databaseOid: 4294967296 },
    { cluster: '1 or 2' },
    { roles: { ...identity.roles, other: 400 } },
    { ordinaryRole: { name: R5_CI_ROLES.caller, oid: 46 } },
    { ordinaryRole: { name: 'postgres', oid: 46 } },
    { ordinaryRole: { name: 'ordinary', oid: identity.roles[R5_CI_ROLES.trusted] } },
    { ordinaryRole: { name: 'ordinary', oid: 0 } },
    { approvalReference: 'disposable-ci-authentication-only' },
  ])('rejects invalid or ambiguous target %#', (delta) => {
    expect(() => compileCorrectionInstallation({ ...identity, ...delta })).toThrow();
  });
});
