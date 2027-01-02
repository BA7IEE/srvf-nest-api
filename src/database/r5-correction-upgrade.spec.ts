import * as inventory from '../../test/helpers/migration-inventory';
import { withHistorical178 } from '../../test/helpers/r5-historical-178';
import { createHash } from 'node:crypto';
import { compileCorrectionInstallation } from '../../scripts/r5-correction-installation';
import { compileCorrectionUpgrade } from '../../scripts/r5-correction-upgrade';
import {
  correctionPredecessor169,
  R5_CI_ROLES,
  r5LaunchSourceBinding,
  type R5LaunchIdentity,
} from '../../test/helpers/r5-ci-source-binding';
import { humanCorrectionTargetSha256 } from '../modules/activities/human-correction-trusted-connection';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const identity: R5LaunchIdentity = {
  database: 'reviewed_launch',
  databaseOid: 108,
  cluster: '23501932',
  roles: Object.fromEntries(Object.values(R5_CI_ROLES).map((name, i) => [name, i + 20])),
  ordinaryRole: { name: 'ordinary_api', oid: 101 },
  approvalReference: 'test/approval-173',
};
const approvalReference = 'test/approval-169';
const proof = (name: string, targetSha256: string) => ({
  reference: 'test/' + name,
  sha256: sha(name),
  targetSha256,
});
const fresh = withHistorical173(() => compileCorrectionInstallation(identity));
const receipts = {
  installation: proof('install173', fresh.targetSha256),
  authentication: proof('auth173', fresh.targetSha256),
  credentialBindingReference: 'test/qualified-only',
};
const before = correctionPredecessor169({ ...identity, approvalReference });
const after = withHistorical173(() => r5LaunchSourceBinding(identity));
// Synthetic input only. The two pins were generated with the independent
// 76a87d4a offline compiler, not by the implementation under test.
const old = {
  ...fresh.installedRecord(receipts),
  approvalReference,
  source: {
    clusterSystemIdentifier: identity.cluster,
    expectedCatalogSha256: before.catalogSha256,
    installedPreflightBodySha256: before.bodySha256,
    baseCatalog: before.base,
    supplementalCatalog: before.supplemental,
  },
  installationReceipt: { reference: 'test/install169', sha256: sha('install169') },
  authenticationReceipt: { reference: 'test/auth169', sha256: sha('auth169') },
};
const previous = {
  approvalReference,
  recordJson: JSON.stringify(old),
  recordSha256: '1874a7f1d946e33d8389d0e4e237eed3033de2c923b0ee3be41f9b20aa370711',
  targetSha256: 'b58cc105a7939fa8153c0d31a1315141326c005702c430eab3e414fe801ed397',
};
// 校验整个当前目录后，仅在旧离线工具的历史用例中重建被批准的 173 份清单。
// 编译器本身仍会核对 169 / 173 的精确摘要，绝不对现有新版目录放行。
function withHistorical173<T>(compile: () => T): T {
  const full = inventory.currentMigrationInventory();
  const migrations = inventory.historicalMigrationSources(
    full,
    '20261222113000_activity_department_visibility',
  );
  const historical = jest.spyOn(inventory, 'currentMigrationInventory').mockReturnValue({
    names: migrations.map((migration) => migration.name),
    count: migrations.length,
    migrations,
  });
  try {
    return compile();
  } finally {
    historical.mockRestore();
  }
}

function compileHistorical(input: Parameters<typeof compileCorrectionUpgrade>[0]) {
  return withHistorical173(() => compileCorrectionUpgrade(input));
}

const upgrade = compileHistorical({ identity, previous });

describe('qualified correction installations, 169 to 173 only', () => {
  it('refuses the live inventory including all subsequent migrations', () => {
    withHistorical178(() => {
      expect(inventory.currentMigrationInventory().names.slice(173)).toEqual([
        '20261224120000_member_profile_optional',
        '20261224160000_member_login_protection',
        '20261225010000_member_profile_revision',
        '20261225020100_position_org_scope',
        '20261225030000_member_account_grant_item',
      ]);
      expect(() => compileCorrectionUpgrade({ identity, previous })).toThrow(
        'R5_UNREVIEWED_UPGRADE_PATH',
      );
    });
    const live = inventory.currentMigrationInventory();
    expect(live.count).toBe(183);
    expect(live.migrations.slice(-2)).toEqual([
      inventory.TRUSTED_CORRECTION_REVIEW_MIGRATION,
      inventory.ACTIVITY_INITIATION_MODE_MIGRATION,
    ]);
    expect(live.names.slice(173)).toEqual([
      '20261224120000_member_profile_optional',
      '20261224160000_member_login_protection',
      '20261225010000_member_profile_revision',
      '20261225020100_position_org_scope',
      '20261225030000_member_account_grant_item',
      '20261230031000_activity_participation_intent_and_recruitment',
      '20261231140000_ordinary_settlement_withdrawal',
      '20270101031800_completed_correction_steps',
      '20270101031900_trusted_correction_review',
      '20270101133500_activity_initiation_mode',
    ]);
    expect(() => compileCorrectionUpgrade({ identity, previous })).toThrow(
      'R5_UNREVIEWED_UPGRADE_PATH',
    );
  });
  it('reproduces the old record exactly and checks the old catalog before any migration', () => {
    const profileGuard = 'public.srvf_advance_member_profile_revision()';
    expect(before.base.functions.some((row) => row.signature === profileGuard)).toBe(false);
    expect(after.base.functions.some((row) => row.signature === profileGuard)).toBe(false);
    expect(
      r5LaunchSourceBinding(identity).base.functions.some((row) => row.signature === profileGuard),
    ).toBe(true);
    expect(sha(previous.recordJson)).toBe(previous.recordSha256);
    expect(humanCorrectionTargetSha256(old)).toBe(previous.targetSha256);
    expect(sha(upgrade.check169)).toBe(upgrade.plan.check169Sha256);
    expect(upgrade.check169).toMatch(/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;/);
    expect(upgrade.check169).toContain(before.bodySha256);
    expect(upgrade.check169).not.toContain('CREATE OR REPLACE');
    expect(upgrade.check169).not.toContain('activity_department_visibility');
    expect(upgrade.check169).toContain('169 reviewed migrations');
    expect(upgrade.check169).toContain('SELECT public.r5_correction_boundary_preflight();');
  });
  it('pins both inventories and replaces only the old body once with no ACL or row edits', () => {
    const { sql, plan } = upgrade;
    expect(sha(sql)).toBe(plan.sqlSha256);
    expect(plan.targetSha256).toBe(fresh.targetSha256);
    expect(sql.startsWith('BEGIN;')).toBe(true);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    expect(sql).not.toMatch(/^\s*(?:ALTER|DROP|GRANT|REVOKE|UPDATE|DELETE|INSERT|TRUNCATE)\b/im);
    expect(sql).not.toContain('OR EXISTS(SELECT 1 FROM public."AttendanceCorrectionRequest")');
    expect(sql).not.toContain(after.unboundBodySha256);
    const [left, right] = sql.split(after.ddl);
    expect(left).toContain(before.bodySha256);
    expect(right).toContain(after.bodySha256);
    for (const side of [left, right]) {
      expect(side).toContain('173 reviewed migrations');
      expect(side).toContain('activity_department_visibility');
      expect(side).toContain('locationSupplement');
      expect(side).toContain('pg_auth_members');
      expect(side).toContain('pg_stat_activity');
      for (const oid of [identity.ordinaryRole.oid, identity.roles[R5_CI_ROLES.trusted]]) {
        expect(side).toContain(
          `has_function_privilege(${oid}::oid,'pg_catalog.pg_control_system()','EXECUTE')`,
        );
      }
      expect(side).toContain(
        'AND has_function_privilege(' + identity.ordinaryRole.oid + "::oid,p.oid,'EXECUTE')",
      );

      expect(side.match(/protected catalog or privileges differ/g)).toHaveLength(2);
    }
    expect(right).toContain('SELECT public.r5_correction_boundary_preflight();');
    expect(fresh.sql).toContain(after.unboundBodySha256);
    expect(fresh.sql).not.toContain(before.bodySha256);
  });
  it('issues the current full runtime record only for two distinct new receipts', () => {
    expect(upgrade.installedRecord(receipts)).toEqual(fresh.installedRecord(receipts));
    for (const installation of [
      { ...old.authenticationReceipt, targetSha256: fresh.targetSha256 },
      { ...receipts.installation, reference: old.installationReceipt.reference },
      { ...receipts.installation, sha256: old.authenticationReceipt.sha256 },
      { ...receipts.installation, targetSha256: previous.targetSha256 },
      receipts.authentication,
    ])
      expect(() => upgrade.installedRecord({ ...receipts, installation })).toThrow();
  });
  it.each([
    { cluster: '123456' },
    { databaseOid: 109 },
    { database: 'alternate' },
    { roles: { ...identity.roles, [R5_CI_ROLES.trusted]: 91 } },
    { ordinaryRole: { name: 'ordinary_api', oid: 90 } },
    { approvalReference },
  ])('rejects rebinding to a different identity or the same approval %#', (delta) => {
    expect(() => compileHistorical({ identity: { ...identity, ...delta }, previous })).toThrow();
  });
  it('rejects modified bytes, a different approved pin and a re-hashed catalog supplied as evidence', () => {
    for (const delta of [
      { recordJson: previous.recordJson + ' ' },
      { targetSha256: fresh.targetSha256 },
      { approvalReference: 'test/wrong' },
    ])
      expect(() => compileHistorical({ identity, previous: { ...previous, ...delta } })).toThrow();
    for (const source of [
      fresh.installedRecord(receipts).source,
      { ...old.source, supplementalCatalog: after.supplemental },
    ]) {
      const recordJson = JSON.stringify({ ...old, source });
      expect(() =>
        compileHistorical({
          identity,
          previous: { ...previous, recordJson, recordSha256: sha(recordJson) },
        }),
      ).toThrow('R5_PREDECESSOR_TARGET_MISMATCH');
    }
  });
});
