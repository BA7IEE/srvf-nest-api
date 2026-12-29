import { Prisma, Role, UserStatus } from '@prisma/client';
import { submissionAudit } from '../../../test/helpers/activity-review-visibility.fixture';
import type { ConfigType } from '@nestjs/config';
import type appConfig from '../../config/app.config';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import { ActivitySimpleDraftService } from './activity-simple-draft.service';
import { computeActivityTemplateDefinitionHash } from './activity-template-definition';
import type { ActivityAccessService } from './activity-access.service';
import type { ActivityCreationService } from './activity-creation.service';
import type { ActivityMetricSelectionAccess } from './activity-metric-selection-access';
import type { ActivityInitiationPolicy } from './activity-initiation-policy';
import type { ActivityFromTemplateService } from './activity-from-template.service';
import type { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import type { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import type { ActivityContributionPolicySelectionAccess } from './activity-contribution-policy-selection-access';
import type { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';
import type { ActivityDraftAuditRecorder } from './activity-draft-audit-recorder';
import type { AppManagedActivitiesService } from './app-managed-activities.service';
import type { ActivityPublishReviewSubmitService } from './activity-publish-review-submit.service';

const actor: CurrentUserPayload = {
  id: 'actor-0001',
  username: 'publisher',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member-0001',
};
const meta = { requestId: 'simple-draft-test', ip: null, ua: null };
function fixture(explicitPosition = false) {
  const startAt = new Date('2099-09-01T00:00:00Z'),
    endAt = new Date('2099-09-01T02:00:00Z');
  const definition = {
    activity: { allocationModeCode: 'first_come', capacity: 2 },
    sessions: [
      {
        code: 'main',
        name: '场次',
        startOffsetMinutes: 0,
        endOffsetMinutes: 120,
        locationText: '地点',
        capacity: 2,
        checkInOpenOffsetMinutes: 0,
        checkInCloseOffsetMinutes: 10,
        checkOutOpenOffsetMinutes: -10,
        checkOutCloseOffsetMinutes: 0,
        locationRequired: false,
        lateGraceMinutes: 0,
        earlyLeaveThresholdMinutes: 0,
        sortOrder: 0,
        positions: [
          {
            code: 'participant',
            name: '参与',
            attendanceRoleCode: 'volunteer',
            ...(explicitPosition ? { startOffsetMinutes: 0, endOffsetMinutes: 120 } : {}),
            capacity: 2,
            sortOrder: 0,
          },
        ],
      },
    ],
  };
  const template = {
    id: 'template-0001',
    familyId: 'family-0001',
    schemaVersion: 1,
    statusCode: 'active',
    definitionJson: definition,
    definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion: 1, definition }),
    family: {
      id: 'family-0001',
      statusCode: 'active',
      scopeTypeCode: 'global',
      ownerOrganizationId: null,
    },
  };
  const activity = {
    id: 'activity-0001',
    title: '原草稿',
    organizationId: 'organization-0001',
    activityTypeCode: 'training',
    startAt,
    endAt,
    location: '地点',
    capacity: 2,
    description: null,
    registrationNotes: null,
    registrationDeadline: null,
    statusCode: 'draft',
    initiatorMemberId: actor.memberId,
    selectedTemplateVersionId: template.id,
    allocationModeCode: 'first_come',
    timePolicySelectionRevision: 0,
    currentTimePolicySelectionRevisionId: null,
    contributionPolicySelectionRevision: 0,
    currentContributionPolicySelectionRevisionId: null,
    metricRequirementCode: null,
    updatedAt: startAt,
  };
  const session = {
    id: 'session-0001',
    activityId: activity.id,
    code: 'main',
    name: '场次',
    startAt,
    endAt,
    locationText: '地点',
    capacity: 2,
    statusCode: 'scheduled',
    deletedAt: null,
    checkInOpenAt: startAt,
    checkInCloseAt: new Date(startAt.getTime() + 10 * 60000),
    checkOutOpenAt: new Date(endAt.getTime() - 10 * 60000),
    checkOutCloseAt: endAt,
    preparationStartAt: null,
  };
  const position = {
    id: 'position-0001',
    activityId: activity.id,
    sessionId: session.id,
    code: 'participant',
    name: '参与',
    attendanceRoleCode: 'volunteer',
    capacity: 2,
    startAt: explicitPosition ? startAt : null,
    endAt: explicitPosition ? endAt : null,
    qualificationRuleSetId: null,
    deletedAt: null,
  };
  const places = [null, session.id].map((sessionId, index) => ({
    id: `place-000${index}`,
    activityId: activity.id,
    sessionId,
    roleCode: 'primary',
    visibilityCode: 'staff',
    name: '地点',
    addressText: '地点',
    instruction: null,
    longitude: null,
    latitude: null,
    coordinateSystemCode: null,
    providerCode: null,
    providerPlaceId: null,
    checkInEligible: false,
    radiusMeters: null,
    sourcePresetId: null,
    workflowRevision: 0,
  }));
  let review: { id: string; status: string; requestType: string } | null = null;
  const update = <T extends object>(target: T) =>
    jest.fn(({ data }: { data: Partial<T> }) => {
      Object.assign(target, data);
      return Promise.resolve({ ...target });
    });
  const tx = {
    auditLog: {
      findFirst: jest.fn().mockResolvedValue({ id: 'creation-audit' }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    activityCreationCommandReceipt: { findUnique: jest.fn() },
    activityQualificationRuleSet: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn(() =>
      Promise.resolve([{ id: activity.id, organizationId: activity.organizationId }]),
    ),
    activity: {
      findFirst: jest.fn(() => Promise.resolve({ ...activity })),
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ ...activity, sessions: [{ ...session, positions: [position] }] }),
      ),
      update: update(activity),
    },
    activityTemplate: { findFirst: jest.fn(() => Promise.resolve(template)) },
    activitySession: {
      findMany: jest.fn(() => Promise.resolve([{ ...session }])),
      update: update(session),
    },
    activitySessionPosition: {
      findMany: jest.fn(() => Promise.resolve([{ ...position }])),
      update: update(position),
    },
    activityPlace: {
      findMany: jest.fn(() => Promise.resolve(places.map((p) => ({ ...p })))),
      update: jest.fn(
        ({
          where,
          data,
        }: {
          where: { id: string };
          data: { longitude?: Prisma.Decimal.Value | null; latitude?: Prisma.Decimal.Value | null };
        }) => {
          const place = places.find((p) => p.id === where.id)!;
          Object.assign(place, data, {
            longitude: data.longitude == null ? null : new Prisma.Decimal(data.longitude),
            latitude: data.latitude == null ? null : new Prisma.Decimal(data.latitude),
          });
          return Promise.resolve({ ...place });
        },
      ),
    },
    registrationFormVersion: { findMany: jest.fn(() => Promise.resolve([])) },
    activityPublishReview: {
      findFirst: jest.fn(
        ({
          where,
          select,
        }: {
          where: { status?: string };
          select: Record<string, boolean>;
          orderBy?: unknown;
        }) => {
          if (!review || (where.status && where.status !== review.status))
            return Promise.resolve(null);
          return Promise.resolve(
            Object.fromEntries(Object.entries(review).filter(([key]) => select[key])),
          );
        },
      ),
    },
  };
  const prisma = {
    $transaction: jest.fn((callback: (value: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  const identities = { current: jest.fn(() => Promise.resolve(actor)) };
  const access = {
    canCreateInOrganization: jest.fn().mockResolvedValue(false),
    assertCanOrThrow: jest.fn(() => Promise.resolve(undefined)),
    assertStartEndValid: jest.fn(),
    assertRegistrationDeadlineValid: jest.fn(),
  };
  const initiation = { resolveInitiator: jest.fn(() => Promise.resolve(actor.memberId!)) };
  const templates = {
    simpleDraftTemplateWithinTransaction: jest.fn(
      async (_tx: unknown, _id: unknown, revalidate: () => Promise<void>) => {
        await revalidate();
        return { definition, definitionHash: template.definitionHash };
      },
    ),
  };
  const time = {
    assertCurrentForDraftWithinTransaction: jest.fn(
      (_tx: unknown, _activity: unknown, revalidate: () => Promise<void>) => revalidate(),
    ),
  };
  const contribution = {
    assertCurrentForDraftWithinTransaction: jest.fn(
      (_tx: unknown, _activity: unknown, revalidate: () => Promise<void>) => revalidate(),
    ),
  };
  const audit = { log: jest.fn(() => Promise.resolve(undefined)) };
  const timeAccess = { authorize: jest.fn() };
  const contributionAccess = { authorize: jest.fn() };
  const service = new ActivitySimpleDraftService(
    prisma as unknown as PrismaService,
    {} as ActivityCreationService,
    access as unknown as ActivityAccessService,
    identities as unknown as ActivityMetricSelectionAccess,
    initiation as unknown as ActivityInitiationPolicy,
    templates as unknown as ActivityFromTemplateService,
    timeAccess as unknown as ActivityTimePolicySelectionAccess,
    time as unknown as ActivityTimePolicySelectionService,
    contributionAccess as unknown as ActivityContributionPolicySelectionAccess,
    contribution as unknown as ActivityContributionPolicySelectionService,
    audit as unknown as ActivityDraftAuditRecorder,
    {} as AppManagedActivitiesService,
    {} as ActivityPublishReviewSubmitService,
    { activityResponsibilityWorkflow: { enabled: true } } as ConfigType<typeof appConfig>,
    { setDraftGrades: jest.fn() } as never,
  );
  const input = async () => ({
    title: '新安排',
    organizationId: activity.organizationId,
    startAt: '2099-09-02T00:00:00Z',
    endAt: '2099-09-02T03:00:00Z',
    location: '新地点',
    expectedDraftHash: ((await service.get(activity.id, actor)) as { draftHash: string }).draftHash,
    instance: {
      capacity: 4,
      registrationDeadline: null,
      description: '本次说明',
      registrationNotes: null,
    },
    places: [
      {
        roleCode: 'primary' as const,
        visibilityCode: 'staff' as const,
        inline: {
          name: '新地点',
          addressText: '新地点',
          checkInEligible: false,
          coordinate: { longitude: 114, latitude: 22.5, coordinateSystemCode: 'wgs84' as const },
        },
      },
    ],
  });
  return {
    service,
    input,
    tx,
    prisma,
    activity,
    session,
    position,
    places,
    identities,
    audit,
    access,
    timeAccess,
    contributionAccess,
    time,
    templates,
    setReview: (value: typeof review) => {
      const row = value && {
        ...value,
        activityId: activity.id,
        requestVersion: 1,
        submittedByUserId: actor.id,
        directPublish: false,
      };
      review = row;
      tx.auditLog.findMany.mockResolvedValue(row ? [submissionAudit(row, actor.memberId!)] : []);
    },
  };
}

describe('simple draft root transaction and authorization boundaries (no database)', () => {
  it.each(['returned', 'withdrawn', 'cancelled'])(
    'keeps %s history with the submitting member on GET and PUT',
    async (status) => {
      for (const same of [false, true]) {
        const h = fixture();
        const shape = { id: 'prior-review', status, requestType: 'initial' };
        h.setReview(shape);
        const row = {
          ...shape,
          activityId: h.activity.id,
          requestVersion: 1,
          submittedByUserId: actor.id,
        };
        h.tx.auditLog.findMany.mockResolvedValue([
          submissionAudit(row, same ? actor.memberId! : 'former-member'),
        ]);
        const before = await h.service.get(h.activity.id, actor);
        expect(before.review).toEqual(same ? shape : null);
        if (status === 'returned')
          expect(before.draftHash).toBe(
            'ed8455568d69ebe958382c1b85e817e21cbd5311a37983ac4e464552a09296a3',
          );
        const saved = await h.service.save(h.activity.id, await h.input(), actor, meta);
        expect(saved.review).toEqual(same ? shape : null);
        expect(saved.editable).toBe(true);
        expect(saved.draftHash).toBe((await h.service.get(h.activity.id, actor)).draftHash);
      }
    },
  );
  it('rejects stale credentials even when the current link now matches the new initiator', async () => {
    const h = fixture();
    const input = await h.input();
    const stale = { ...actor, memberId: 'previous-member' };
    await expect(h.service.get(h.activity.id, stale)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_NOT_FOUND,
    });
    await expect(h.service.save(h.activity.id, input, stale, meta)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_NOT_FOUND,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('uses requestVersion for display and pending freeze without changing the legacy draft hash', async () => {
    const h = fixture();
    const first = { id: 'prior-review', status: 'returned', requestType: 'initial' };
    const latest = {
      ...first,
      id: 'a-new',
      status: 'pending',
      activityId: h.activity.id,
      submittedByUserId: actor.id,
      requestVersion: 2,
      directPublish: false,
    };
    h.tx.activityPublishReview.findFirst.mockImplementation(({ where, orderBy, select }) => {
      const row =
        where.status === 'pending' || JSON.stringify(orderBy).includes('requestVersion')
          ? latest
          : first;
      return Promise.resolve(Object.fromEntries(Object.entries(row).filter(([k]) => select[k])));
    });
    h.tx.auditLog.findMany.mockResolvedValue([submissionAudit(latest, actor.memberId!)]);
    expect(await h.service.get(h.activity.id, actor)).toMatchObject({
      review: { id: 'a-new', status: 'pending' },
      editable: false,
      draftHash: 'ed8455568d69ebe958382c1b85e817e21cbd5311a37983ac4e464552a09296a3',
    });
    await expect(h.service.save(h.activity.id, await h.input(), actor, meta)).rejects.toMatchObject(
      { biz: BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING },
    );
    expect(h.tx.activity.update).not.toHaveBeenCalled();
  });
  it('hides unverified review data without unfreezing or silently accepting a stale draft', async () => {
    const h = fixture();
    const input = await h.input();
    h.setReview({ id: 'r1', status: 'returned', requestType: 'initial' });
    h.tx.auditLog.findMany.mockResolvedValue([]);
    expect((await h.service.get(h.activity.id, actor)).review).toBeNull();
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    });
    h.setReview({ id: 'r2', status: 'pending', requestType: 'initial' });
    h.tx.auditLog.findMany.mockResolvedValue([]);
    expect(await h.service.get(h.activity.id, actor)).toMatchObject({
      review: null,
      editable: false,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
  });
  it('本人在原组织持创建权即可保存，等锁后复核组织授权', async () => {
    const h = fixture();
    h.access.canCreateInOrganization.mockResolvedValue(true);
    h.access.assertCanOrThrow.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
    const input = await h.input();
    h.access.canCreateInOrganization.mockClear();
    await expect(h.service.save(h.activity.id, input, actor, meta)).resolves.toMatchObject({
      title: input.title,
    });
    expect(h.access.canCreateInOrganization).toHaveBeenCalledWith(
      actor,
      h.activity.organizationId,
      h.tx,
    );
    expect(h.access.canCreateInOrganization.mock.calls.length).toBeGreaterThan(1);
    expect(h.tx.auditLog.findFirst).toHaveBeenCalledWith({
      where: {
        event: 'activity.publish',
        resourceType: 'activity',
        resourceId: h.activity.id,
        success: true,
        actorUserId: actor.id,
        OR: [
          { context: { path: ['extra', 'operation'], equals: 'create_quick' } },
          { context: { path: ['extra', 'operation'], equals: 'create_from_template' } },
        ],
      },
      select: { id: true },
    });
    expect(h.access.assertCanOrThrow).not.toHaveBeenCalled();
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });

  it.each(['缺少本人模板创建记录', '直接创建人已移交', '缺少直接创建回执'] as const)(
    '%s时，当前发起人仍须具备更新权',
    async (reason) => {
      const h = fixture();
      const input = await h.input();
      h.access.canCreateInOrganization.mockResolvedValue(true);
      h.access.assertCanOrThrow.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
      if (reason === '缺少本人模板创建记录') {
        h.tx.auditLog.findFirst.mockResolvedValue(null);
      } else {
        Object.assign(h.activity, { selectedTemplateVersionId: null });
        h.tx.activityCreationCommandReceipt.findUnique.mockResolvedValue(
          reason === '直接创建人已移交'
            ? { commandCode: 'create_simple_direct', actorUserId: 'someone-else' }
            : null,
        );
      }
      await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
        biz: BizCode.RBAC_FORBIDDEN,
      });
      expect(h.access.assertCanOrThrow).toHaveBeenCalledWith(
        actor,
        'activity.update.record',
        { type: 'activity', id: h.activity.id },
        h.tx,
      );
      expect(h.tx.activity.update).not.toHaveBeenCalled();
    },
  );

  it.each(['他人草稿', '已发布', '待审核', '更换组织', '锁后撤权'] as const)(
    '只有创建权不能保存%s',
    async (reason) => {
      const h = fixture();
      const input = await h.input();
      h.access.canCreateInOrganization.mockResolvedValue(true);
      h.access.assertCanOrThrow.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
      if (reason === '他人草稿') h.activity.initiatorMemberId = 'another-member';
      if (reason === '已发布') h.activity.statusCode = 'published';
      if (reason === '待审核')
        h.setReview({ id: 'review-1', status: 'pending', requestType: 'initial' });
      if (reason === '更换组织') input.organizationId = 'organization-other';
      if (reason === '锁后撤权')
        h.access.canCreateInOrganization.mockResolvedValueOnce(true).mockResolvedValue(false);
      await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
        biz: reason === '他人草稿' ? BizCode.ACTIVITY_NOT_FOUND : BizCode.RBAC_FORBIDDEN,
      });
      if (reason !== '他人草稿') {
        expect(h.access.assertCanOrThrow).toHaveBeenCalledWith(
          actor,
          'activity.update.record',
          { type: 'activity', id: h.activity.id },
          h.tx,
        );
      }
      expect(h.tx.activity.update).not.toHaveBeenCalled();
      expect(h.audit.log).not.toHaveBeenCalled();
    },
  );

  it('改派组织写入后仍按更新权复核，目标组织的创建权不能替代更新权', async () => {
    const h = fixture();
    const input = { ...(await h.input()), organizationId: 'organization-other' };
    h.access.canCreateInOrganization.mockResolvedValue(true);
    h.access.assertCanOrThrow.mockImplementation(() => {
      if (h.activity.organizationId === input.organizationId)
        return Promise.reject(new BizException(BizCode.RBAC_FORBIDDEN));
      return Promise.resolve(undefined);
    });
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    expect(h.tx.activity.update.mock.calls.map(([{ data }]) => data.organizationId)).toContain(
      input.organizationId,
    );
    expect(h.access.canCreateInOrganization).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it.each(['time', 'contribution'] as const)('独立改选过的 %s 政策仍需专门授权', async (kind) => {
    const h = fixture();
    const input = await h.input();
    h.access.canCreateInOrganization.mockResolvedValue(true);
    const gate = kind === 'time' ? h.timeAccess : h.contributionAccess;
    const prefix = kind === 'time' ? 'Time' : 'Contribution';
    Object.assign(h.activity, {
      [`${kind}PolicySelectionRevision`]: 2,
      [`current${prefix}PolicySelectionRevision`]: {
        originCode: 'select',
        templateId: h.activity.selectedTemplateVersionId,
        createdByUserId: actor.id,
      },
    });
    gate.authorize
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new BizException(BizCode.FORBIDDEN));
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.FORBIDDEN,
    });
    expect(gate.authorize).toHaveBeenLastCalledWith(
      h.tx,
      actor,
      'admin',
      h.activity.id,
      `activity.${kind}-policy.select`,
    );
    expect(h.tx.activity.update).not.toHaveBeenCalled();
  });

  it('keeps an approved explicit full-session duty explicit when the whole simple schedule moves', async () => {
    const h = fixture(true),
      input = await h.input();
    await h.service.save(h.activity.id, input, actor, meta);
    expect(h.position.startAt?.toISOString()).toBe('2099-09-02T00:00:00.000Z');
    expect(h.position.endAt?.toISOString()).toBe('2099-09-02T03:00:00.000Z');
  });

  it.each([
    [
      'shortened duty',
      (h: ReturnType<typeof fixture>) => {
        Object.assign(h.position, {
          startAt: new Date('2099-09-01T00:30:00Z'),
          endAt: new Date('2099-09-01T01:30:00Z'),
        });
      },
    ],
    [
      'changed inheritance',
      (h: ReturnType<typeof fixture>) => {
        Object.assign(h.position, { startAt: h.activity.startAt, endAt: h.activity.endAt });
      },
    ],
  ] as const)('rejects current professional %s without overwriting it', async (_label, change) => {
    const h = fixture(),
      input = await h.input();
    change(h);
    await expect(h.service.get(h.activity.id, actor)).rejects.toMatchObject({
      biz: BizCode.BAD_REQUEST,
    });
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.BAD_REQUEST,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
    expect(h.tx.activitySession.update).not.toHaveBeenCalled();
    expect(h.tx.activitySessionPosition.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it('allows editing a simple draft and preserves all four stored punch times', async () => {
    const h = fixture();
    const punchTimes = {
      checkInOpenAt: new Date('2099-09-01T00:05:00Z'),
      checkInCloseAt: new Date('2099-09-01T00:25:00Z'),
      checkOutOpenAt: new Date('2099-09-01T01:30:00Z'),
      checkOutCloseAt: new Date('2099-09-01T01:55:00Z'),
    };
    Object.assign(h.session, punchTimes);

    const input = await h.input();
    await h.service.save(h.activity.id, input, actor, meta);

    expect(h.session).toMatchObject({
      ...punchTimes,
      startAt: new Date(input.startAt),
      endAt: new Date(input.endAt),
    });
  });

  it('编辑历史草稿时省略地点可见范围，主地点与场次都保留原 staff 限制', async () => {
    const h = fixture();
    const input = await h.input();
    const [{ roleCode, inline }] = input.places;
    await h.service.save(h.activity.id, { ...input, places: [{ roleCode, inline }] }, actor, meta);
    expect(h.places.map((place) => [place.addressText, place.visibilityCode])).toEqual([
      ['新地点', 'staff'],
      ['新地点', 'staff'],
    ]);
  });

  it('uses the same tx for parent, child, places, interval checks and audit; returns final facts', async () => {
    const h = fixture(),
      input = await h.input();
    h.prisma.$transaction.mockClear();
    const result = (await h.service.save(h.activity.id, input, actor, meta)) as {
      title: string;
      instance: { capacity: number };
      session: { endAt: string };
      draftHash: string;
    };
    expect(h.prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(result.title).toBe('新安排');
    expect(result.instance.capacity).toBe(4);
    expect(result.session.endAt).toBe('2099-09-02T03:00:00.000Z');
    expect(result.draftHash).not.toBe(input.expectedDraftHash);
    expect(h.time.assertCurrentForDraftWithinTransaction.mock.calls[0][0]).toBe(h.tx);
    expect(h.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: h.tx,
        operation: 'simple-draft-update',
        actorUserId: actor.id,
      }),
    );
    expect(h.places.map((p) => p.addressText)).toEqual(['新地点', '新地点']);
  });
  it('rejects a concurrent child edit before any business write', async () => {
    const h = fixture(),
      input = await h.input();
    h.position.name = '另一人修改';
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });
  it('freezes pending reviews without relying on a UI or workflow revision', async () => {
    const h = fixture(),
      input = await h.input();
    h.setReview({ id: 'review-0001', status: 'pending', requestType: 'initial' });
    expect(await h.service.get(h.activity.id, actor)).toMatchObject({
      editable: false,
      review: { status: 'pending' },
    });
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
  });
  it('rechecks current authorization after waiting on child locks', async () => {
    const h = fixture(),
      input = await h.input();
    h.identities.current.mockClear();
    h.identities.current
      .mockResolvedValueOnce(actor)
      .mockRejectedValueOnce(new BizException(BizCode.UNAUTHORIZED));
    await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.UNAUTHORIZED,
    });
    expect(h.tx.activity.update).not.toHaveBeenCalled();
  });
  it('cannot use SUPER_ADMIN to impersonate the draft initiator', async () => {
    const h = fixture();
    h.identities.current.mockResolvedValue({
      ...actor,
      role: Role.SUPER_ADMIN,
      memberId: 'member-other',
    });
    await expect(h.service.get(h.activity.id, actor)).rejects.toMatchObject({
      biz: BizCode.ACTIVITY_NOT_FOUND,
    });
  });
  it('propagates retained-policy and audit failures out of the root transaction', async () => {
    for (const boundary of ['policy', 'audit']) {
      const h = fixture(),
        input = await h.input(),
        error = new Error(boundary);
      if (boundary === 'policy')
        h.time.assertCurrentForDraftWithinTransaction.mockRejectedValueOnce(error);
      else h.audit.log.mockRejectedValueOnce(error);
      await expect(h.service.save(h.activity.id, input, actor, meta)).rejects.toBe(error);
      if (boundary === 'policy') expect(h.audit.log).not.toHaveBeenCalled();
    }
  });
});
