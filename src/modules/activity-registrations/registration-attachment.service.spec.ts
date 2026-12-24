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
  const findRevision = jest.fn();
  const findMany = jest.fn<Promise<unknown[]>, [Prisma.RegistrationFormAnswerFindManyArgs]>();
  const owner = jest.fn();
  const can = jest.fn();
  const identity = jest.fn();
  const read = jest.fn();
  const service = new RegistrationAttachmentService(
    {
      activityRegistration: { findFirst },
      activityRegistrationRevision: { findFirst: findRevision },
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

  it('跨场补录只读最近一次有效报名并复核报名头，不能扩大附件可见范围', async () => {
    findFirst.mockResolvedValue({
      currentRevision: 4,
      currentFormVersionId: 'form-a',
      sourceCode: 'onsite',
    });
    findRevision.mockResolvedValue({
      revision: 2,
      formVersionId: 'form-a',
      sourceCode: 'invitation',
      answersHash: 'filled',
    });
    await service.list('registration-a', user, reviewer);
    expect(findRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          registrationId: 'registration-a',
          revision: { lte: 4 },
          sourceCode: { not: 'onsite' },
        },
        orderBy: { revision: 'desc' },
      }),
    );
    expect(findMany.mock.lastCall?.[0]).toMatchObject({
      where: {
        registrationRevision: {
          revision: 2,
          formVersionId: 'form-a',
          registration: {
            id: 'registration-a',
            activityId: 'activity-a',
            currentRevision: 4,
            currentFormVersionId: 'form-a',
          },
        },
        field: { visibilityCode: { in: ['self_and_registration_staff'] } },
      },
    });
  });

  it.each([
    null,
    { sourceCode: 'self', formVersionId: 'old-form', answersHash: 'filled' },
    { sourceCode: 'self', formVersionId: 'form-a', answersHash: null },
    { sourceCode: 'cancel', formVersionId: 'form-a', answersHash: 'filled' },
  ])('补录不回溯换表、取消或缺失的答卷 %#', async (latest) => {
    findFirst.mockResolvedValue({
      currentRevision: 4,
      currentFormVersionId: 'form-a',
      sourceCode: 'onsite',
    });
    findRevision.mockResolvedValue(latest);
    await expect(service.download('registration-a', 'answer-a', user, self)).rejects.toThrow();
    expect(findMany).not.toHaveBeenCalled();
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

  it.each(['owner', 'collaborator'])(
    'restricts ordinary answers to current form, revision and active %s',
    async (responsibilityType) => {
      can.mockResolvedValue(true);
      owner.mockResolvedValue({ id: 'assignment', responsibilityType });
      const optionsJson = [{ value: 'code', label: '选项' }];
      findMany.mockResolvedValue([
        { field: { label: '题目', typeCode: 'short_text' }, valueText: '回答' },
        { field: { label: '确认', typeCode: 'confirmation' }, valueJson: false },
        { field: { label: '选项题', typeCode: 'multi_choice', optionsJson }, valueJson: ['code'] },
        {
          field: { label: '异常', typeCode: 'single_choice', optionsJson },
          valueJson: { raw: 'no' },
        },
      ]);
      expect(await service.managedAnswers('activity-a', 'registration-a', user)).toEqual([
        { label: '题目', displayValue: '回答' },
        { label: '确认', displayValue: '否' },
        { label: '选项题', displayValue: '选项' },
      ]);
      const where = findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        attachmentId: null,
        registrationRevision: {
          revision: 2,
          formVersionId: 'form-a',
          registration: {
            activityId: 'activity-a',
            id: 'registration-a',
            currentRevision: 2,
            currentFormVersionId: 'form-a',
            activity: {
              responsibilityAssignments: {
                some: {
                  memberId: 'member-a',
                  status: 'active',
                  canManageRegistrations: true,
                  responsibilityType,
                },
              },
            },
          },
        },
        field: {
          formVersionId: 'form-a',
          prefillSourceCode: null,
          visibilityCode: {
            in:
              responsibilityType === 'owner'
                ? ['self_and_registration_staff', 'self_and_owner']
                : ['self_and_registration_staff'],
          },
          OR: [
            {
              dataClassCode: null,
              maskingPolicyCode: null,
              purposeCode: null,
              retentionPolicyCode: null,
            },
            { dataClassCode: 'ordinary', maskingPolicyCode: 'none', exportable: false },
          ],
        },
      });
    },
  );
  it('does not read answers without both scoped permission and active assignment', async () => {
    can.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    owner.mockResolvedValue(null);
    for (let i = 0; i < 2; i++)
      await expect(service.managedAnswers('activity-a', 'registration-a', user)).rejects.toThrow();
    expect(findMany).not.toHaveBeenCalled();
  });
});
