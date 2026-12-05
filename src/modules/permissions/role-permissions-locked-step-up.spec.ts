import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { RolePermissionsService } from './role-permissions.service';

const actor = {
  id: 'actor',
  username: 'actor',
  role: 'SUPER_ADMIN',
  status: 'ACTIVE',
  memberId: null,
} as const;
const risk = 'rbac.permission.read';
function fixture(before: string[], locked: string[]) {
  const rows = (codes: string[]) =>
    codes.map((code) => ({ permissionId: code, permission: { code } }));
  const role = { code: 'fixture', deletedAt: null, permissionRevision: 1 };
  const write = jest.fn().mockReturnValue({ permissionRevision: 2 }),
    lock = jest.fn(),
    verify = jest.fn();
  const tx = {
    $queryRaw: lock,
    rbacRole: { findUnique: () => role, update: write },
    rolePermission: { findMany: () => rows(locked), deleteMany: write, createMany: write },
    auditLog: { create: write },
  };
  const prisma = {
    rbacRole: { findUnique: () => role },
    rolePermission: { findMany: () => rows(before) },
    permission: { findMany: () => [] },
    $transaction: (run: (client: typeof tx) => unknown) => run(tx),
  };
  const service = new RolePermissionsService(
    prisma as never,
    { can: () => true } as never,
    {} as never,
    { assertFinalPermissionSetEligibleForBoundServicePrincipals: jest.fn() } as never,
    { verify } as never,
  );
  const submit = (stepUpToken?: string) =>
    service['runReplaceSet'](
      actor,
      'role',
      { permissionCodes: [], expectedRevision: 1, stepUpToken },
      { requestId: 'fixture', ip: null, ua: null },
    );
  return { submit, write, lock, verify };
}
it('requires proof for high-risk removal in locked set', async () => {
  const f = fixture([], [risk]);
  await expect(f.submit()).rejects.toMatchObject({ biz: BizCode.ROLE_PERMISSION_STEP_UP_REQUIRED });
  expect(f.lock).toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});
it('does not write if proof expires before locked verification', async () => {
  const f = fixture([risk], [risk]);
  f.verify.mockImplementation(() => {
    if (f.lock.mock.calls.length) throw new BizException(BizCode.STEP_UP_PROOF_INVALID);
  });
  await expect(f.submit('fixture')).rejects.toMatchObject({ biz: BizCode.STEP_UP_PROOF_INVALID });
  expect(f.verify).toHaveBeenCalledTimes(2);
  expect(f.write).not.toHaveBeenCalled();
});
it('commits a verified high-risk removal', async () => {
  const f = fixture([risk], [risk]);
  await expect(f.submit('fixture')).resolves.toMatchObject({ removedCodes: [risk], toRevision: 2 });
  expect(f.verify).toHaveBeenCalledTimes(2);
  expect(f.write).toHaveBeenCalledTimes(3);
});
it('preserves no-op without proof or revision bump', async () => {
  const f = fixture([], []);
  await expect(f.submit()).resolves.toMatchObject({ noOp: true, toRevision: 1 });
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});
