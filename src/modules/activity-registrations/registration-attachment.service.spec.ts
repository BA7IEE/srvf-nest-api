import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PrismaService } from '../../database/prisma.service';
import type { AttachmentsService } from '../attachments/attachments.service';
import type { AuthzService } from '../authz/authz.service';
import type { AppIdentityResolver } from '../users/app-identity.resolver';
import { RegistrationAttachmentService } from './registration-attachment.service';

describe('RegistrationAttachmentService', () => {
  const user = { id: 'test-user', memberId: 'member-a' } as CurrentUserPayload;
  const self = { type: 'self' } as const;
  const reviewer = { type: 'reviewer', activityId: 'activity-a' } as const;
  const findFirst = jest.fn();
  const findMany = jest.fn<Promise<unknown[]>, [Prisma.RegistrationFormAnswerFindManyArgs]>();
  const owner = jest.fn();
  const can = jest.fn();
  const identity = jest.fn();
  const read = jest.fn();
  const service = new RegistrationAttachmentService(
    {
      activityRegistration: { findFirst },
      registrationFormAnswer: { findMany },
      activityResponsibilityAssignment: { findFirst: owner },
    } as unknown as PrismaService,
    { resolve: identity } as unknown as AppIdentityResolver,
    { can } as unknown as AuthzService,
    { readRegistrationAnswerBytesTrusted: read } as unknown as AttachmentsService,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    identity.mockResolvedValue({ canUseApp: true, member: { id: 'member-a' } });
    findFirst.mockResolvedValue({ currentRevision: 2, currentFormVersionId: 'form-a' });
    findMany.mockResolvedValue([
      {
        id: 'answer-a',
        field: { label: '材料' },
        attachment: { id: 'file-a', ownerId: 'answer-a', originalName: '凭证.jpg', size: 3 },
      },
    ]);
    read.mockResolvedValue(Buffer.from([1, 2, 3]));
    can.mockResolvedValue(true);
  });

  it('returns only safe metadata from the current revision and the true owner', async () => {
    await expect(service.list('registration-a', user, self)).resolves.toEqual([
      { id: 'answer-a', label: '材料', originalName: '凭证.jpg', sizeBytes: 3 },
    ]);
    expect(findMany.mock.lastCall?.[0]).toMatchObject({
      where: {
        registrationRevision: {
          registration: { id: 'registration-a', memberId: 'member-a' },
          revision: 2,
          formVersionId: 'form-a',
        },
        field: { formVersionId: 'form-a', typeCode: 'file' },
      },
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('passes the authorized immutable answer and attachment binding to the byte reader', async () => {
    const file = await service.download('registration-a', 'answer-a', user, self);
    expect(read).toHaveBeenCalledWith('answer-a', 'file-a');
    expect(file.getHeaders()).toMatchObject({
      type: 'application/octet-stream',
      length: 3,
    });
    expect(file.getHeaders().disposition).toContain("filename*=UTF-8''%E5");
  });

  it('never accesses storage for another member or a mismatched answer owner', async () => {
    findFirst.mockResolvedValueOnce(null);
    await expect(service.download('registration-other', 'answer-a', user, self)).rejects.toThrow();
    findMany.mockResolvedValueOnce([
      {
        id: 'answer-a',
        field: { label: '材料' },
        attachment: { ownerId: 'different-answer' },
      },
    ]);
    await expect(service.download('registration-a', 'answer-a', user, self)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it('rechecks approve authorization and filters by activity and per-field visibility', async () => {
    await service.list('registration-a', user, reviewer);
    expect(can).toHaveBeenCalledWith(user, 'activity-registration.approve.record', {
      type: 'activity_registration',
      id: 'registration-a',
    });
    expect(findMany.mock.lastCall?.[0]).toMatchObject({
      where: {
        registrationRevision: { registration: { activityId: 'activity-a' } },
        field: {
          formVersionId: 'form-a',
          typeCode: 'file',
          visibilityCode: { in: ['self_and_registration_staff'] },
        },
      },
    });

    owner.mockResolvedValueOnce({ id: 'owner-assignment' });
    await service.list('registration-a', user, reviewer);
    expect(findMany.mock.lastCall?.[0]).toMatchObject({
      where: {
        field: {
          formVersionId: 'form-a',
          typeCode: 'file',
          visibilityCode: { in: ['self_and_registration_staff', 'self_and_owner'] },
        },
      },
    });

    can.mockResolvedValueOnce(false);
    await expect(service.download('registration-a', 'answer-a', user, reviewer)).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});
