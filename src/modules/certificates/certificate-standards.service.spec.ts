import { Test } from '@nestjs/testing';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { RbacService } from '../permissions/rbac.service';
import { CertificateStandardAuditRecorder } from './certificate-standard-audit-recorder';
import { CertificateStandardsService } from './certificate-standards.service';

const actor = { id: 'org-staff' } as CurrentUserPayload;
async function fixture(code: string, orgs: string[], global = false) {
  const findMany = jest.fn().mockResolvedValue([]);
  const can = jest.fn((_user: CurrentUserPayload, action: string) =>
    Promise.resolve(global && action === code),
  );
  const scope = jest.fn((_user: CurrentUserPayload, action: string) =>
    Promise.resolve({
      hasPermission: action === code,
      global: false,
      organizationIds: action === code ? orgs : [],
    }),
  );
  const mod = await Test.createTestingModule({
    providers: [
      CertificateStandardsService,
      { provide: RbacService, useValue: { can } },
      { provide: PrismaService, useValue: { certificateStandard: { findMany } } },
      { provide: CertificateStandardAuditRecorder, useValue: {} },
      { provide: AuthzService, useValue: { getVisibleOrganizationScope: scope } },
    ],
  }).compile();
  return { service: mod.get(CertificateStandardsService), findMany, scope };
}

describe('certificate options for an effective organization duty', () => {
  it.each([
    'certificate.create.record',
    'certificate.verify.record',
    'recruitment-application.review.certificate',
  ])(
    'allows the selector for %s without granting access to standard administration',
    async (code) => {
      const { service, findMany, scope } = await fixture(code, ['org-b']);
      await expect(service.options(actor, { recognizedOnly: true })).resolves.toEqual({
        items: [],
      });
      expect(scope).toHaveBeenCalledWith(actor, code);
      expect(findMany.mock.calls).toMatchObject([
        [
          {
            where: {
              kind: 'CREDENTIAL',
              status: 'ACTIVE',
              policies: { some: { status: 'ACTIVE', deletedAt: null } },
            },
          },
        ],
      ]);
      await expect(service.findOne(actor, 'one')).rejects.toEqual(
        new BizException(BizCode.RBAC_FORBIDDEN),
      );
    },
  );
  it.each([
    ['certificate.read.record', ['org-b']],
    ['certificate-standard.read.record', ['org-b']],
    ['certificate.create.record', []],
    ['certificate.verify.record', []],
    ['recruitment-application.review.certificate', []],
  ] as const)('rejects ineffective or unrelated %s', async (code, orgs) => {
    const { service, findMany } = await fixture(code, [...orgs]);
    await expect(service.options(actor, {})).rejects.toEqual(
      new BizException(BizCode.RBAC_FORBIDDEN),
    );
    expect(findMany).not.toHaveBeenCalled();
  });
  it('checks revocation on the next read', async () => {
    const orgs = ['org-b'];
    const { service, findMany } = await fixture('certificate.create.record', orgs);
    await service.options(actor, {});
    orgs.pop();
    await expect(service.options(actor, {})).rejects.toEqual(
      new BizException(BizCode.RBAC_FORBIDDEN),
    );
    expect(findMany).toHaveBeenCalledTimes(1);
  });
  it('keeps the original global selector path', async () => {
    const { service, scope } = await fixture('certificate-standard.read.record', [], true);
    await expect(service.options(actor, {})).resolves.toEqual({ items: [] });
    expect(scope).not.toHaveBeenCalled();
  });
});
