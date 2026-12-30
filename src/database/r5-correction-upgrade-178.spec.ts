import { createHash } from 'node:crypto';
import { withHistorical178 } from '../../test/helpers/r5-historical-178';
import { currentCorrectionTarget } from '../../scripts/r5-correction-installation';
import { compileCorrectionUpgrade178 } from '../../scripts/r5-correction-upgrade';
import {
  correctionPredecessor175,
  R5_CI_ROLES,
  type R5LaunchIdentity,
} from '../../test/helpers/r5-ci-source-binding';
import { humanCorrectionTargetSha256 } from '../modules/activities/human-correction-trusted-connection';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const original: R5LaunchIdentity = {
  database: 'reviewed_launch',
  databaseOid: 108,
  cluster: '23501932',
  roles: Object.fromEntries(Object.values(R5_CI_ROLES).map((name, i) => [name, i + 20])),
  ordinaryRole: { name: 'ordinary_api', oid: 101 },
  approvalReference: 'test/approval-173',
};
const identity = { ...original, approvalReference: 'test/approval-178' };
const old = correctionPredecessor175(original);
const next = withHistorical178(() => currentCorrectionTarget(identity));
const proof = (name: string, targetSha256 = next.targetSha256) => ({
  reference: 'test/' + name,
  sha256: sha(name),
  targetSha256,
});
const record = {
  ...next.installedRecord({
    installation: proof('install173'),
    authentication: proof('auth173'),
    credentialBindingReference: 'test/qualified-only',
  }),
  approvalReference: original.approvalReference,
  source: {
    clusterSystemIdentifier: original.cluster,
    expectedCatalogSha256: old.catalogSha256,
    installedPreflightBodySha256: old.bodySha256,
    baseCatalog: old.base,
    supplementalCatalog: old.supplemental,
  },
};
// Both independent historical compilers (c74bc7c10 and 47d40e1fe) produced the same bytes.
const previous = {
  approvalReference: original.approvalReference,
  recordJson: JSON.stringify(record),
  recordSha256: '6ba7b9e828062485ea9032c4f21bfbedb4ce46131ee89637c1f44e718e64687e',
  targetSha256: '7ed5ec6f38b5b24defbdacfbe96ab3e9c2c49db39dcea01b45d0c6322c66e0f7',
};
function compileHistorical(input: Parameters<typeof compileCorrectionUpgrade178>[0]) {
  return withHistorical178(() => compileCorrectionUpgrade178(input));
}
const plan = compileHistorical({ identity, previous });

it('第 179 份不属于已批准的 178 升级路径，两版回执不得互换', () => {
  expect(() => compileCorrectionUpgrade178({ identity, previous })).toThrow(
    'R5_UNREVIEWED_UPGRADE_PATH',
  );
  const live = currentCorrectionTarget(identity);
  expect(live.targetSha256).not.toBe(next.targetSha256);
  const receipts = (target: string) => ({
    installation: proof('install', target),
    authentication: proof('auth', target),
    credentialBindingReference: 'test/separate',
  });
  expect(() => live.installedRecord(receipts(next.targetSha256))).toThrow(
    'R5_TARGET_RECEIPT_REQUIRED',
  );
  expect(() => next.installedRecord(receipts(live.targetSha256))).toThrow(
    'R5_TARGET_RECEIPT_REQUIRED',
  );
});

describe('已安装的 173 或 175 独占升级到 178', () => {
  it('精确复现旧记录，档案触发器同时改变两份目录和预检正文', () => {
    expect(sha(previous.recordJson)).toBe(previous.recordSha256);
    expect(humanCorrectionTargetSha256(record)).toBe(previous.targetSha256);
    expect(old.bodySha256).toBe('6bec6f0d2a3ed2f49ca70b79d99747bbe7fc2488e9ef29f2b0c586c3dd68ca71');
    expect(next.binding.bodySha256).toBe(
      '66720ac8eb03f33bbf68d4f8b57ff3550e8cf075e47ea3acf29719cc24df0f73',
    );
    expect(plan.plan.targetSha256).toBe(
      '212abea17a822e98257aa65a73755615d4f588672a443c98ba231825d560b397',
    );
    for (const k of ['base', 'supplemental'] as const) {
      const source = next.binding[k];
      const fn = source.functions.filter(
        (x) => x.signature === 'public.srvf_advance_member_profile_revision()',
      );
      expect(fn).toHaveLength(1);
      expect(fn[0].bodyHash).toBe(
        '2403dd69e84b5b55fe0d8ac77939e35de9281377a01367fa9e6123dac0ff9b97',
      );
      expect({ ...source, functions: source.functions.filter((x) => x !== fn[0]) }).toEqual(old[k]);
    }
  });
  it('两种只读检查不能混用，且在改动前实际执行原预检', () => {
    for (const n of [173, 175] as const) {
      const check = n === 173 ? plan.check173 : plan.check175;
      expect(check).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;');
      expect(check).toContain('R5 expected exactly ' + n + ' reviewed migrations');
      expect(check).toContain(old.bodySha256);
      expect(check.includes('20261224160000_member_login_protection')).toBe(n === 175);
      expect(check).not.toContain('20261225010000_member_profile_revision');
      expect(check).toContain('SELECT public.r5_correction_boundary_preflight();');
      expect(check).not.toMatch(/CREATE OR REPLACE|ALTER ROLE|REVOKE |GRANT /);
      expect(sha(check)).toBe(n === 173 ? plan.plan.check173Sha256 : plan.plan.check175Sha256);
    }
  });
  it('仅替换一次原函数，前后复核新目录、权限、迁移和运行身份', () => {
    const sql = plan.sql;
    const [left, right, ...rest] = sql.split(next.binding.ddl);
    expect(rest).toEqual([]);
    expect(sql.match(/CREATE OR REPLACE FUNCTION /g)).toHaveLength(1);
    expect(left).toContain(old.bodySha256);
    expect(left).toContain('IN SHARE ROW EXCLUSIVE MODE');
    expect(left).toContain('public."MemberProfile"');
    for (const side of [left, right]) {
      expect(side).toContain('R5 expected exactly 178 reviewed migrations');
      expect(side).toContain('20261225030000_member_account_grant_item');
      expect(side).toContain('pg_prepared_xacts');
      expect(side).toContain('R5 role or membership mismatch');
      expect(side.match(/R5 protected catalog or privileges differ/g)).toHaveLength(2);
      expect(side).toContain('public.srvf_advance_member_profile_revision()');
    }
    expect(right).toContain(next.binding.bodySha256);
    expect(right).toContain('SET LOCAL ROLE "' + R5_CI_ROLES.caller + '";');
    expect(right).toMatch(/SELECT public.r5_correction_boundary_preflight\(\);\nCOMMIT;\n$/);
    expect(sql).not.toMatch(
      /^\s*(?:ALTER ROLE|GRANT|REVOKE|TRUNCATE|DELETE|INSERT|UPDATE|DROP)\b/im,
    );
    expect(sha(sql)).toBe(plan.plan.sqlSha256);
  });
  it('拒绝错误旧版、跨库、被替换的记录、复用审批和旧回执', () => {
    expect(() => compileHistorical({ identity: original, previous })).toThrow(
      'R5_NEW_APPROVAL_REQUIRED',
    );
    expect(() =>
      compileHistorical({ identity: { ...identity, databaseOid: 111 }, previous }),
    ).toThrow('R5_PREDECESSOR_TARGET_MISMATCH');
    expect(() =>
      compileHistorical({
        identity,
        previous: { ...previous, recordJson: previous.recordJson + '\n' },
      }),
    ).toThrow('R5_PREDECESSOR_FILE_MISMATCH');
    const recordJson = JSON.stringify({
      ...record,
      source: { ...record.source, baseCatalog: next.binding.base },
    });
    expect(() =>
      compileHistorical({
        identity,
        previous: { ...previous, recordJson, recordSha256: sha(recordJson) },
      }),
    ).toThrow('R5_PREDECESSOR_TARGET_MISMATCH');
    const proofs = {
      installation: proof('install178'),
      authentication: proof('auth178'),
      credentialBindingReference: 'test/fresh',
    };
    expect(() => plan.installedRecord({ ...proofs, installation: proof('auth173') })).toThrow(
      'R5_REUSED_RECEIPT',
    );
    expect(() =>
      plan.installedRecord({ ...proofs, authentication: proof('auth178', previous.targetSha256) }),
    ).toThrow('R5_TARGET_RECEIPT_REQUIRED');
    expect(humanCorrectionTargetSha256(plan.installedRecord(proofs))).toBe(next.targetSha256);
  });
});
