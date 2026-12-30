import type { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import type { PrismaService } from '../../database/prisma.service';
import { Role } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { ActivityOutcomeAccessService } from './activity-outcome-access.service';
import type { AuthzService } from '../authz/authz.service';
import type { ActivityArchiveService } from './activity-archive.service';
import { ActivityClosurePolicy } from './activity-closure-policy';
import { ActivityImageSigningService } from './activity-image-signing.service';
import { ActivityWorkflowQueryService } from './activity-workflow-query.service';
import { memberIdentityData } from '../../../test/helpers/member-identity.fixture';
import { submissionAudit } from '../../../test/helpers/activity-review-visibility.fixture';

// P2-14 刀 A:签名层 stub。返回 key 派生值而不是定值 —— 定值会让「读出侧到底走没走签名」
// 在单测里不可观测。真链路(含过期附件 → null)由 e2e 负责。
const imagesStub = {
  signCover: jest.fn((row: { coverImageKey: string | null }) =>
    Promise.resolve({
      coverImageUrl: row.coverImageKey === null ? null : `/uploads/${row.coverImageKey}?sig=stub`,
    }),
  ),
  signCovers: jest.fn((rows: Array<{ coverImageKey: string | null }>) =>
    Promise.resolve(
      rows.map((row) => ({
        coverImageUrl: row.coverImageKey === null ? null : `/uploads/${row.coverImageKey}?sig=stub`,
      })),
    ),
  ),
  markdownImageUrls: jest.fn().mockResolvedValue(new Map()),
  signImages: jest.fn((row: { coverImageKey: string | null; galleryImageKeys: string[] }) =>
    Promise.resolve({
      coverImageUrl: row.coverImageKey === null ? null : `/uploads/${row.coverImageKey}?sig=stub`,
      galleryImageUrls: row.galleryImageKeys.map((key) => `/uploads/${key}?sig=stub`),
    }),
  ),
} as unknown as ActivityImageSigningService;

describe('ActivityWorkflowQueryService', () => {
  it('aggregates one page with two bulk groupBy queries instead of per-row reads', async () => {
    const rows = Array.from({ length: 25 }, (_, index) => ({
      id: `activity-${index}`,
      title: `Activity ${index}`,
      activityTypeCode: 'training',
      organizationId: 'org-1',
      startAt: new Date('2026-07-24T01:00:00.000Z'),
      endAt: new Date('2026-07-24T02:00:00.000Z'),
      location: '深圳',
      description: null,
      capacity: null,
      statusCode: 'completed',
      workflowRevision: 1,
      requiresInsurance: false,
      isPublicRegistration: true,
      currentClosureRevision: null,
      createdAt: new Date('2026-07-20T00:00:00.000Z'),
      updatedAt: new Date('2026-07-24T03:00:00.000Z'),
      initiator: null,
      responsibilityAssignments: [
        {
          memberId: 'member-1',
          responsibilityType: 'owner',
          canManageRegistrations: true,
          canManageAttendance: true,
          member: {
            id: 'member-1',
            memberNo: 'M001',
            ...memberIdentityData('Owner'),
            gradeCode: 'level-3',
          },
        },
      ],
      publishReviews: [],
      _count: { registrations: 0 },
    }));
    const activityFindMany = jest.fn().mockResolvedValue(rows);
    const activityCount = jest.fn().mockResolvedValue(rows.length);
    const registrationGroupBy = jest.fn().mockResolvedValue([
      {
        activityId: 'activity-0',
        statusCode: 'pending',
        _count: { _all: 2 },
      },
    ]);
    const attendanceGroupBy = jest.fn().mockResolvedValue([
      {
        activityId: 'activity-0',
        statusCode: 'returned',
        _count: { _all: 1 },
      },
    ]);
    const prisma = {
      activity: { findMany: activityFindMany, count: activityCount },
      activityRegistration: { groupBy: registrationGroupBy },
      attendanceSheet: { groupBy: attendanceGroupBy },
      $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
    } as unknown as PrismaService;
    const authz = {} as AuthzService;
    const service = new ActivityWorkflowQueryService(
      prisma,
      authz,
      new ActivityClosurePolicy(),
      imagesStub,
      {} as ActivityArchiveService,
      {} as ActivityOutcomeAccessService,
      {
        isV11Enabled: () => true,
        isReadonlyMaintenance: () => false,
      } as unknown as ActivityWorkflowGate,
    );

    const result = await service.list('member-1', { page: 1, pageSize: 25 });

    expect(result.items).toHaveLength(25);
    expect(result.items[0]).not.toHaveProperty('unresolvedAttendanceSheets');
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        pendingRegistrations: 2,
        nextAction: '处理活动结算',
      }),
    );
    expect(registrationGroupBy).toHaveBeenCalledTimes(1);
    expect(attendanceGroupBy).not.toHaveBeenCalled();
    expect(activityFindMany).toHaveBeenCalledTimes(1);
    expect(activityCount).toHaveBeenCalledTimes(1);
    // Assignment rows must never widen draft scope, even before mapping relationship.
    const filter = {
      where: {
        AND: {
          OR: [
            { statusCode: { notIn: ['draft', 'archived', 'cancelled'] } },
            { statusCode: 'archived', archivedFromStatusCode: { not: 'draft' } },
            { statusCode: 'cancelled', publishedAt: { not: null } },
            { initiatorMemberId: 'member-1' },
          ],
        },
      },
    };
    expect(activityFindMany.mock.calls[0]).toMatchObject([filter]);
    expect(activityCount.mock.calls[0]).toMatchObject([filter]);
  });

  // ===== 归档默认不显示(2026-08-25 拍板②)=====
  //
  // 🔴 判据形状:断言的是**交给 Prisma 的 `where`**,不是返回的行。
  //    mock 恒定返回固定行 ⇒ 用返回值断言的话,「查询被收窄」整类变异会被藏住
  //    (把 where 里的排除删掉,mock 照样吐同一批行,断言照样绿)。
  // 🔴 三格**各自成 `it`**:jest 首个失败即停,合并一格会让后两条在变异下根本不执行。
  describe('list — 归档默认不显示', () => {
    function makeListPrisma() {
      const activityFindMany = jest.fn().mockResolvedValue([]);
      const activityCount = jest.fn().mockResolvedValue(0);
      const prisma = {
        activity: { findMany: activityFindMany, count: activityCount },
        activityRegistration: { groupBy: jest.fn().mockResolvedValue([]) },
        attendanceSheet: { groupBy: jest.fn().mockResolvedValue([]) },
        $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
      } as unknown as PrismaService;
      const service = new ActivityWorkflowQueryService(
        prisma,
        {} as AuthzService,
        new ActivityClosurePolicy(),
        imagesStub,
        {} as ActivityArchiveService,
        {} as ActivityOutcomeAccessService,
        {
          isV11Enabled: () => true,
          isReadonlyMaintenance: () => false,
        } as unknown as ActivityWorkflowGate,
      );
      return { service, activityFindMany, activityCount };
    }

    function capturedWhere(fn: jest.Mock): { statusCode?: unknown } {
      const calls = fn.mock.calls as Array<[{ where: { statusCode?: unknown } }]>;
      const first = calls[0];
      if (first === undefined) throw new Error('activity 查询从未被调用');
      return first[0].where;
    }

    it('不传 statusCode → where 排除 archived', async () => {
      const { service, activityFindMany } = makeListPrisma();

      await service.list('member-1', { page: 1, pageSize: 20 });

      expect(capturedWhere(activityFindMany).statusCode).toEqual({ not: 'archived' });
    });

    it('count 与 findMany 共用同一份 where(否则 total 会把已归档算进去)', async () => {
      const { service, activityFindMany, activityCount } = makeListPrisma();

      await service.list('member-1', { page: 1, pageSize: 20 });

      expect(capturedWhere(activityCount)).toEqual(capturedWhere(activityFindMany));
      expect(capturedWhere(activityCount).statusCode).toEqual({ not: 'archived' });
    });

    it('includeArchived=true → 不加 statusCode 过滤(勾了「显示已归档」)', async () => {
      const { service, activityFindMany } = makeListPrisma();

      await service.list('member-1', { page: 1, pageSize: 20, includeArchived: true });

      expect(capturedWhere(activityFindMany).statusCode).toBeUndefined();
    });

    it('statusCode=archived → 按入参走,不被默认排除顶掉(「只看已归档」视图)', async () => {
      const { service, activityFindMany } = makeListPrisma();

      await service.list('member-1', { page: 1, pageSize: 20, statusCode: 'archived' });

      expect(capturedWhere(activityFindMany).statusCode).toBe('archived');
    });

    it('statusCode=draft → 按入参走(既有行为一格未动)', async () => {
      const { service, activityFindMany } = makeListPrisma();

      await service.list('member-1', { page: 1, pageSize: 20, statusCode: 'draft' });

      expect(capturedWhere(activityFindMany).statusCode).toBe('draft');
    });
  });

  describe('list — AC-004 长期未处理草稿在工作台提示', () => {
    function listWithRow(row: Record<string, unknown>) {
      const prisma = {
        activity: {
          findMany: jest.fn().mockResolvedValue([row]),
          count: jest.fn().mockResolvedValue(1),
        },
        activityRegistration: { groupBy: jest.fn().mockResolvedValue([]) },
        attendanceSheet: { groupBy: jest.fn().mockResolvedValue([]) },
        $transaction: jest.fn((queries: Promise<unknown>[]) => Promise.all(queries)),
      } as unknown as PrismaService;
      return new ActivityWorkflowQueryService(
        prisma,
        {} as AuthzService,
        new ActivityClosurePolicy(),
        imagesStub,
        {} as ActivityArchiveService,
        {} as ActivityOutcomeAccessService,
        {
          isV11Enabled: () => true,
          isReadonlyMaintenance: () => false,
        } as unknown as ActivityWorkflowGate,
      ).list('member-1', { page: 1, pageSize: 20 });
    }

    function draftRow(updatedAt: Date, statusCode = 'draft') {
      return {
        id: 'activity-stale',
        title: 'Stale draft',
        activityTypeCode: 'training',
        organizationId: 'org-1',
        startAt: new Date('2026-07-24T01:00:00.000Z'),
        endAt: new Date('2026-07-24T02:00:00.000Z'),
        location: '深圳',
        description: null,
        capacity: null,
        statusCode,
        workflowRevision: 1,
        requiresInsurance: false,
        isPublicRegistration: true,
        currentClosureRevision: null,
        createdAt: new Date('2020-01-01T00:00:00.000Z'),
        updatedAt,
        initiator: null,
        responsibilityAssignments: [],
        publishReviews: [],
        _count: { registrations: 0 },
      };
    }

    it('闲置超过阈值的草稿 ⇒ staleDraft=true', async () => {
      const result = await listWithRow(draftRow(new Date('2020-01-01T00:00:00.000Z')));
      expect(result.items[0]?.staleDraft).toBe(true);
    });

    it('刚刚碰过的草稿 ⇒ staleDraft=false', async () => {
      const result = await listWithRow(draftRow(new Date()));
      expect(result.items[0]?.staleDraft).toBe(false);
    });

    it('非草稿(published)即使很久没碰也恒 false', async () => {
      const result = await listWithRow(draftRow(new Date('2020-01-01T00:00:00.000Z'), 'published'));
      expect(result.items[0]?.staleDraft).toBe(false);
    });
  });

  it('closure policy 把 archived 显示成 archived,而不是掉进「等待考勤声明」', () => {
    // 状态闭集扩张最典型的漏接:新值掉进 if 链末尾的兜底分支,把归档了的活动
    // 显示成「等待活动完结」还催人干活。这条钉住它。
    expect(
      new ActivityClosurePolicy().decide({
        statusCode: 'archived',
        endAt: new Date('2020-01-01T00:00:00.000Z'),
        currentClosureRevision: null,
        latestPublishReviewStatus: null,
      }),
    ).toEqual({ status: 'archived', nextAction: null });
  });

  it('returns allocation mode in the managed activity detail projection', async () => {
    const registrationGroupBy = jest.fn().mockResolvedValue([]);
    const viewer = { id: 'user-1', memberId: 'member-1', role: Role.USER } as CurrentUserPayload;
    const prisma = {
      user: { findFirst: jest.fn().mockResolvedValue(viewer) },
      $transaction: (fn: (client: PrismaService) => Promise<unknown>) => fn(prisma),
      activityQualificationRuleSet: { findMany: jest.fn().mockResolvedValue([]) },
      activityRegistration: { groupBy: registrationGroupBy },
    } as unknown as PrismaService;
    const readSettledReadiness = jest.fn().mockResolvedValue('waiting');
    const service = new ActivityWorkflowQueryService(
      prisma,
      {} as AuthzService,
      new ActivityClosurePolicy(),
      imagesStub,
      { readSettledReadiness } as unknown as ActivityArchiveService,
      { authorize: jest.fn().mockResolvedValue({}) } as unknown as ActivityOutcomeAccessService,
      {
        isV11Enabled: () => true,
        isReadonlyMaintenance: () => false,
      } as unknown as ActivityWorkflowGate,
    );
    const row = {
      id: 'activity-1',
      title: 'Allocation detail',
      selectedTemplateVersionId: null,
      creationCommandReceipts: [],
      emergencyInitiation: null,
      activityTypeCode: 'training',
      allocationModeCode: 'lottery',
      organizationId: 'org-1',
      startAt: new Date('2026-07-24T01:00:00.000Z'),
      endAt: new Date('2026-07-24T02:00:00.000Z'),
      location: '深圳',
      isOnline: false,
      locationSupplement: null,
      description: null,
      content: { format: 'markdown', body: '![正文图](attachment:sample123)' },
      genderRequirementCode: null,
      registrationDeadline: null,
      registrationNotes: '报名说明',
      locationLongitude: null,
      locationLatitude: null,
      capacity: null,
      statusCode: 'draft',
      workflowRevision: 1,
      requiresInsurance: false,
      isPublicRegistration: true,
      registrationModeCode: 'open_apply',
      visibilityCode: 'internal',
      defaultCheckInRadiusMeters: null,
      defaultLocationRequired: false,
      archiveWaitingDays: 0,
      // P2-14 刀 A:附件制两列(真实 Prisma 行恒有,数组列有 DB 默认值 `{}`)。
      coverImageKey: null,
      galleryImageKeys: [],
      galleryAttachmentIds: [],
      coverAttachmentId: null,
      currentClosureRevision: null,
      createdAt: new Date('2026-07-20T00:00:00.000Z'),
      updatedAt: new Date('2026-07-24T03:00:00.000Z'),
      initiator: null,
      responsibilityAssignments: [],
      publishReviews: [],
      _count: { registrations: 0, sessions: 101 },
    } as Awaited<ReturnType<typeof service.loadManaged>>;
    const loadManaged = jest.spyOn(service, 'loadManaged').mockResolvedValue(row);
    const emergency = { ...row, emergencyInitiation: { id: 'emergency-1' } };
    loadManaged.mockResolvedValueOnce(emergency);
    const drill = await service.detail('activity-1', 'member-1', {
      ...viewer,
      role: Role.SUPER_ADMIN,
    });
    expect(drill.publishReview).toMatchObject({ emergencyDraft: true, canDirectPublish: false });
    expect(drill.closure).toMatchObject({
      status: 'draft',
      nextAction: '完善应急草稿（不可发布）',
    });

    const result = await service.detail('activity-1', 'member-1', viewer);

    expect(result.activity).toMatchObject({
      allocationModeCode: 'lottery',
      registrationNotes: '报名说明',
      content: { format: 'markdown', body: '![正文图](attachment:sample123)' },
    });
    expect(result.counts.sessions).toBe(101);
    expect(result.publishReview).not.toHaveProperty('emergencyDraft');
    expect(result.closure.nextAction).toBe('提交发布审核');
    expect(result).not.toHaveProperty('settledArchiveReadiness');
    expect(readSettledReadiness).not.toHaveBeenCalled();

    const assignment = {
      memberId: 'member-1',
      responsibilityType: 'collaborator',
      canManageRegistrations: false,
      canManageAttendance: false,
      member: {
        id: 'member-1',
        memberNo: 'M001',
        realName: 'Archive owner',
        nickname: null,
        gradeCode: 'level-3',
      },
    };
    const closedRow = { ...row, statusCode: 'published', currentClosureRevision: 1 };
    loadManaged.mockResolvedValue({ ...closedRow, responsibilityAssignments: [assignment] });
    const collaborator = await service.detail('activity-1', 'member-1', viewer);
    expect(collaborator).not.toHaveProperty('editableCoverAttachmentId');
    expect(collaborator).not.toHaveProperty('editableGalleryAttachmentIds');
    expect(collaborator.closure).toEqual({ status: 'closed', nextAction: null });
    expect(collaborator.closure).not.toHaveProperty('attendanceDeclaredCompleteAt');
    expect(collaborator).not.toHaveProperty('settledArchiveReadiness');
    expect(readSettledReadiness).not.toHaveBeenCalled();

    loadManaged.mockResolvedValue({
      ...closedRow,
      responsibilityAssignments: [{ ...assignment, responsibilityType: 'owner' }],
    });
    const owner = await service.detail('activity-1', 'member-1', viewer);
    expect(owner.settledArchiveReadiness).toBe('waiting');
    expect(readSettledReadiness).toHaveBeenCalledTimes(1);
  });

  describe('detail read access', () => {
    const user = { id: 'user-1', memberId: 'm1', role: Role.USER } as CurrentUserPayload;
    const ref = { type: 'activity', id: 'a1' };
    function fixture(responsible: boolean) {
      const confirm = jest.fn().mockResolvedValue({
        hash: 'a'.repeat(64),
        sessions: [{ sessionId: 's' }],
        positions: [],
        registrationForm: null,
      });
      const audits = jest.fn().mockResolvedValue([]);
      const live = jest.fn().mockResolvedValue(user);
      const prisma = {
        user: { findFirst: live },
        auditLog: { findMany: audits },
        $transaction: (fn: (client: PrismaService) => Promise<unknown>) => fn(prisma),
        activityQualificationRuleSet: { findMany: jest.fn().mockResolvedValue([]) },
        activityRegistration: { groupBy: jest.fn().mockResolvedValue([]) },
      } as unknown as PrismaService;
      const can = jest.fn().mockResolvedValue(false);
      const authorize = jest.fn().mockResolvedValue({});
      const service = new ActivityWorkflowQueryService(
        prisma,
        { can } as unknown as AuthzService,
        new ActivityClosurePolicy(),
        imagesStub,
        {} as ActivityArchiveService,
        { authorize } as unknown as ActivityOutcomeAccessService,
        {
          isV11Enabled: () => true,
          isReadonlyMaintenance: () => false,
        } as unknown as ActivityWorkflowGate,
        { read: confirm } as never,
      );
      const activity = {
        id: 'a1',
        statusCode: responsible ? 'published' : 'draft',
        initiator: null,
        emergencyInitiation: null,
        responsibilityAssignments: responsible
          ? [
              {
                memberId: user.memberId,
                responsibilityType: 'collaborator',
                canManageRegistrations: true,
              },
            ]
          : [],
        publishReviews: [],
        startAt: new Date(0),
        endAt: new Date(1),
        createdAt: new Date(0),
        updatedAt: new Date(0),
        galleryImageKeys: [],
        galleryAttachmentIds: [],
        coverAttachmentId: null,
        coverImageKey: null,
        currentClosureRevision: null,
        _count: { sessions: 1, registrations: 0 },
      } as unknown as Awaited<ReturnType<typeof service.loadManaged>>;
      jest.spyOn(service, 'loadManaged').mockResolvedValue(activity);
      return {
        activity,
        can,
        authorize,
        prisma,
        audits,
        live,
        confirm,
        read: (include = false) => service.detail('a1', 'm1', user, undefined, include),
      };
    }

    it('only adds the complete same-transaction confirmation to the requesting initiator draft', async () => {
      const f = fixture(false);
      expect((await f.read(true)).initialDraftConfirmation).toBeUndefined();
      Object.assign(f.activity, {
        initiator: { id: 'm1', memberNo: '1', realName: '姓名', nickname: null, gradeCode: null },
      });
      expect((await f.read()).initialDraftConfirmation).toBeUndefined();
      expect(f.confirm).not.toHaveBeenCalled();
      expect((await f.read(true)).initialDraftConfirmation).toMatchObject({
        hash: 'a'.repeat(64),
        sessions: [{ sessionId: 's' }],
      });
      expect(f.confirm).toHaveBeenCalledWith(f.prisma, 'a1', user);
      Object.assign(f.activity, { statusCode: 'published' });
      expect((await f.read(true)).initialDraftConfirmation).toBeUndefined();
      expect(f.confirm).toHaveBeenCalledTimes(1);
    });

    it('checks the account binding even when the recovered draft has no initial review', async () => {
      const f = fixture(false);
      f.live.mockResolvedValue(null);
      await expect(f.read()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_NOT_FOUND });
      expect(f.authorize).not.toHaveBeenCalled();
    });

    it.each(['returned', 'withdrawn', 'cancelled'])(
      'keeps %s initial requests with the submitting account after draft transfer',
      async (status) => {
        const f = fixture(false);
        f.activity.initiator = {
          id: 'm1',
          memberNo: '001',
          realName: '本人',
          nickname: null,
          gradeCode: null,
        };
        const review = {
          id: 'previous',
          activityId: 'a1',
          requestVersion: 1,
          directPublish: false,
          requestType: 'initial',
          status,
          reviewNote: '原申请说明',
          submittedByUserId: 'previous-user',
        };
        f.activity.publishReviews = [review];
        expect((await f.read()).publishReview).toMatchObject({
          latestRequestId: null,
          requestType: null,
          status: null,
          reviewNote: null,
        });
        review.submittedByUserId = user.id;
        f.audits.mockResolvedValue([submissionAudit(review, 'm1')]);
        expect((await f.read()).publishReview).toMatchObject({
          latestRequestId: review.id,
          requestType: 'initial',
          status,
          reviewNote: review.reviewNote,
        });
        f.audits.mockResolvedValue([submissionAudit(review, 'someone-else')]);
        expect((await f.read()).publishReview).toEqual({
          latestRequestId: null,
          requestType: null,
          status: null,
          reviewNote: null,
          canDirectPublish: false,
        });
        f.audits.mockResolvedValue([]);
        expect((await f.read()).publishReview.latestRequestId).toBeNull();
        f.live.mockResolvedValue(null);
        await expect(f.read()).rejects.toMatchObject({ biz: BizCode.ACTIVITY_NOT_FOUND });
      },
    );

    it('keeps outcome access separate from the active registration duty', async () => {
      const f = fixture(false);
      await expect(f.read()).resolves.toMatchObject({
        canReadRegistrations: false,
        canReadEndingWorkbench: true,
      });
      expect(f.can).not.toHaveBeenCalled();
      expect(f.authorize).toHaveBeenCalledWith(f.prisma, user, 'a1', 'activity.outcome.read');
    });

    it('requires registration read access on this activity and rechecks both on each read', async () => {
      const f = fixture(true);
      f.can.mockResolvedValueOnce(true);
      f.authorize.mockRejectedValueOnce(
        new BizException(BizCode.ACTIVITY_OUTCOME_REFERENCE_UNAVAILABLE),
      );
      await expect(f.read()).resolves.toMatchObject({
        canReadRegistrations: true,
        canReadEndingWorkbench: false,
        canAddOnsiteParticipation: false,
      });
      expect(f.can).toHaveBeenCalledWith(user, 'activity-registration.read.record', ref);
      await expect(f.read()).resolves.toMatchObject({
        canReadRegistrations: false,
        canReadEndingWorkbench: true,
      });
      expect(f.can.mock.calls).toEqual([
        [user, 'activity-registration.read.record', ref],
        [user, 'activity-registration.create.record', ref],
        [user, 'activity-registration.read.record', ref],
      ]);
      expect(f.authorize).toHaveBeenCalledTimes(2);
    });

    it('does not disguise identity or infrastructure failures as missing access', async () => {
      const f = fixture(false);
      for (const error of [new BizException(BizCode.UNAUTHORIZED), new Error('query failed')]) {
        f.authorize.mockRejectedValueOnce(error);
        await expect(f.read()).rejects.toBe(error);
      }
    });
  });
});
