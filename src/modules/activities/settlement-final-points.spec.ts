import { ValidationPipe } from '@nestjs/common';
import { Prisma, Role, UserStatus } from '@prisma/client';
import type { Request } from 'express';
import { validationException } from '../../bootstrap/validation-exception';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { AdminAttendanceSettlementsController } from './controllers/admin-attendance-settlements.controller';
import { AdminSettlementApproveCommandDto } from './dto/admin/admin-settlement-review.dto';
import {
  computeSettlementContentHash,
  SETTLEMENT_CONTENT_SCHEMA_VERSION,
} from './settlement-content-hash';
import { SettlementReviewService, type SettlementReviewInput } from './settlement-review.service';
import { rebuildServiceSegments } from './settlement-segment-projector';
import { SettlementReviewQueryService } from './settlement-review-query.service';
import { AdminSettlementReadService } from './admin-settlement-read.service';

// Jest 全局声明没有限定这些匹配器的返回类型。
const match: {
  objectContaining(sample: Record<string, unknown>): jest.AsymmetricMatcher;
  stringContaining(sample: string): jest.AsymmetricMatcher;
} = expect;

const change = {
  participationIdentityId: 'identity-a',
  recognizedContributionPoints: 0,
  reason: '终审核对凭证，核为零分',
};
const actor = {
  id: 'final',
  memberId: 'member-final',
  username: 'final',
  role: Role.USER,
  status: UserStatus.ACTIVE,
};
const meta = { requestId: 'final-points', ip: null, ua: null };
const snapshot = {
  evidenceSealId: 'seal-night',
  evidenceRevision: 2,
  populationRevision: 3,
  workflowRevision: 4,
};
const body = { ...snapshot, operationKey: 'final-points', contentHash: 'a'.repeat(64) };
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  exceptionFactory: validationException,
  transform: true,
});

async function validate(extra: object) {
  return (await pipe.transform(
    { ...body, ...extra },
    { type: 'body', metatype: AdminSettlementApproveCommandDto },
  )) as AdminSettlementApproveCommandDto;
}

describe('普通终审只核贡献值', () => {
  it('终审请求保留显式零和个人理由，省略时不产生调整', async () => {
    const review = jest.fn();
    const controller = new AdminAttendanceSettlementsController({ review } as never, {} as never);
    for (const extra of [{ contributionChanges: [change] }, {}]) {
      const dto = await validate(extra);
      await controller.finalApprove(actor, { id: 'version-3' }, dto, {
        id: meta.requestId,
        headers: {},
      } as Request);
      expect(review).toHaveBeenLastCalledWith(
        'version-3',
        'final',
        'approve',
        {
          operationKey: body.operationKey,
          expectation: { ...snapshot, contentHash: body.contentHash },
          ...extra,
        },
        actor,
        meta,
      );
    }
  });

  it.each([
    { contributionChanges: null },
    { contributionChanges: [] },
    { contributionChanges: [{ ...change, reason: '  ' }] },
    { contributionChanges: [{ ...change, recognizedContributionPoints: null }] },
    { contributionChanges: [{ ...change, recognizedContributionPoints: -1 }] },
    { contributionChanges: [{ ...change, recognizedContributionPoints: 1000 }] },
    { contributionChanges: [{ ...change, recognizedContributionPoints: 1.001 }] },
    { contributionChanges: [{ ...change, recognizedServiceHours: 8 }] },
    { recognizedServiceHours: 4 },
  ])('拒绝无效调整或直接改时长 %j', async (extra) => {
    await expect(validate(extra)).rejects.toMatchObject({ status: 400 });
  });

  it.each([0, 4.25])(
    '21 点至次日 02 点，一审 3 分，终审仅核该人至 %s，新版才准入账',
    async (finalPoints) => {
      const { invoke, tx, audit, input } = finalFixture();
      const reason = finalPoints === 0 ? change.reason : '终审核对个人任务记录';
      const dto = await validate({
        contributionChanges: [{ ...change, recognizedContributionPoints: finalPoints, reason }],
      });
      input.contributionChanges = dto.contributionChanges;
      await expect(invoke()).resolves.toMatchObject({
        settlementVersionId: 'version-4',
        settlementVersion: 4,
        versionStatusAfter: 'approved',
        runStatusAfter: 'posting',
        ledgerPostingBatchStatus: 'preparing',
      });
      expect(tx.attendanceSettlementVersion.update).toHaveBeenCalledWith({
        where: { id: 'version-4' },
        data: match.objectContaining({ statusCode: 'approved' }),
      });
      expect(tx.participantSettlementResultRevision.createMany).toHaveBeenCalledWith({
        data: [finalPoints, 2].map((points, i) =>
          match.objectContaining({
            settlementVersionId: 'version-4',
            participationIdentityId: i === 0 ? change.participationIdentityId : 'identity-b',
            recognizedServiceHours: new Prisma.Decimal(5),
            calculatedContributionPoints: new Prisma.Decimal(2),
            recognizedContributionPoints: new Prisma.Decimal(points),
            adjustmentReason: i === 0 ? reason : null,
          }),
        ),
      });
      expect(tx.ledgerPostingBatch.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: match.objectContaining({ settlementVersionId: 'version-4' }),
        }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          firstReviewerUserId: 'first',
          actorUserId: 'final',
          revision: match.objectContaining({
            originalSettlementVersionId: 'version-3',
            contributionChanges: [
              {
                participationIdentityId: 'identity-a',
                calculated: '2.00',
                before: '3.00',
                after: finalPoints.toFixed(2),
                originalAdjustmentReason: '一审核三',
                reason,
              },
            ],
          }),
        }),
      );
    },
  );

  it('省略不换版，原 3 分版本进入准备', async () => {
    const { invoke, tx, input } = finalFixture();
    delete input.contributionChanges;
    await expect(invoke()).resolves.toMatchObject({ settlementVersionId: 'version-3' });
    expect(tx.attendanceSettlementVersion.create).not.toHaveBeenCalled();
    expect(tx.participantSettlementResultRevision.createMany).not.toHaveBeenCalled();
  });

  it('只允许普通考勤且一审已通过，分类结算、缺一审决定均不得换版', async () => {
    const { version, invoke, tx } = finalFixture();
    version.ordinaryKeyScope = false;
    await expect(invoke()).rejects.toMatchObject({ biz: BizCode.BAD_REQUEST });
    version.ordinaryKeyScope = true;
    tx.settlementReviewAction.findFirst.mockResolvedValue(null);
    await expect(invoke()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_REVIEW_RUN_STATUS_INVALID,
    });
    expect(tx.attendanceSettlementVersion.update).not.toHaveBeenCalled();
    expect(tx.ledgerPostingBatch.create).not.toHaveBeenCalled();
  });

  it('终审核零后按旧链接重读原决定，失权或同号异参拒绝，恢复权限后不重记', async () => {
    const { version, invoke, tx, input, audit, reauthorize } = finalFixture();
    Object.assign(version, {
      id: 'version-4',
      version: 4,
      priorVersionId: 'version-3',
      statusCode: 'approved',
    });
    tx.settlementReviewAction.findUnique.mockResolvedValue({
      id: 'decision',
      settlementVersionId: version.id,
      stageCode: 'final',
      actionCode: 'approve',
      requestHash: input.requestHash,
    });
    tx.ledgerPostingBatch.findFirst.mockResolvedValue({ id: 'batch', statusCode: 'committed' });
    reauthorize.mockRejectedValueOnce(new BizException(BizCode.RBAC_FORBIDDEN));
    await expect(invoke()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(tx.settlementReviewAction.findUnique).not.toHaveBeenCalled();
    await expect(invoke()).resolves.toMatchObject({
      replayed: true,
      reviewActionId: 'decision',
      settlementVersionId: version.id,
      ledgerPostingBatchId: 'batch',
      ledgerPostingBatchStatus: 'committed',
    });
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ firstReviewerUserId: 'first' }),
    );
    expect(tx.settlementReviewAction.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: match.objectContaining({ settlementVersionId: 'version-3' }),
      }),
    );
    input.requestHash = 'c'.repeat(64);
    await expect(invoke()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT,
    });
    expect(tx.settlementReviewAction.create).not.toHaveBeenCalled();
    expect(tx.ledgerPostingBatch.create).not.toHaveBeenCalled();
    expect(tx.attendanceSettlementVersion.update).not.toHaveBeenCalled();
  });

  it.each([true, false])('终审核分后仍可按原操作回读一审，一审有改分 %s', async (adjusted) => {
    const { service, version, tx, input } = finalFixture();
    const first = { ...actor, id: 'first' };
    const prior = { ...version, statusCode: 'voided' };
    Object.assign(version, {
      id: 'version-4',
      version: 4,
      priorVersionId: prior.id,
      statusCode: 'approved',
    });
    input.expectedSettlementVersionId = adjusted ? 'version-2' : prior.id;
    if (!adjusted) delete input.contributionChanges;
    tx.attendanceSettlementVersion.findFirst.mockResolvedValue(prior);
    tx.settlementReviewAction.findUnique.mockResolvedValueOnce({
      id: 'first-action',
      actorUserId: first.id,
      settlementVersionId: prior.id,
      stageCode: 'first',
      actionCode: 'approve',
      requestHash: input.requestHash,
    });
    const replay = () => service.firstReview(input, first, meta);
    await expect(replay()).resolves.toMatchObject({
      replayed: true,
      reviewActionId: 'first-action',
      settlementVersionId: prior.id,
      versionStatusAfter: 'voided',
    });
    input.operationKey = 'unused-key';
    await expect(replay()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH,
    });
    expect(tx.settlementReviewAction.create).not.toHaveBeenCalled();
    expect(tx.attendanceSettlementVersion.update).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    '终审核零后原分、一审分和查看者不串版，一审有改分 %s',
    async (adjusted) => {
      const { version } = finalFixture();
      const point = (settlementVersionId: string, points: number, reason: string | null) => ({
        settlementVersionId,
        participationIdentityId: change.participationIdentityId,
        recognizedContributionPoints: new Prisma.Decimal(points),
        adjustmentReason: reason,
      });
      const original = {
        ...version,
        id: 'version-2',
        version: 2,
        operationKey: 'submit',
        statusCode: 'voided',
      };
      const first = {
        ...version,
        statusCode: 'voided',
        operationKey: adjusted ? null : 'submit',
        priorVersion: adjusted ? original : null,
        reviewActions: [{ actorUserId: 'first' }],
      };
      const row = {
        ...point('version-4', 0, change.reason),
        calculatedContributionPoints: new Prisma.Decimal(2),
        recognizedServiceHours: new Prisma.Decimal(5),
        calculatedServiceHours: new Prisma.Decimal(5),
        identity: {
          member: { id: 'a', memberNo: '001', realName: '合成队员', nickname: null },
          session: { id: 's' },
        },
      };
      const db = {
        $transaction: (queries: Promise<unknown>[]) => Promise.all(queries),
        activityParticipationIdentity: { findMany: jest.fn().mockResolvedValue([]) },
        participantSettlementResultRevision: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([row])
            .mockResolvedValue(
              adjusted
                ? [point(first.id, 3, '一审核三'), point(original.id, 2, null)]
                : [point(first.id, 2, null)],
            ),
          count: jest.fn().mockResolvedValue(1),
        },
        attendanceSettlementVersion: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            ...version,
            version: 4,
            id: 'version-4',
            statusCode: 'approved',
            operationKey: null,
            priorVersion: first,
            correctionApplied: [],
            settlementTimeRevisions: [],
            settlementContributionRevisions: [],
          }),
        },
        participationTimeCorrectionManifest: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const reads = new AdminSettlementReadService(
        {
          reviewDetail: jest.fn().mockResolvedValue({
            version: { statusCode: 'approved' },
            isCurrentUserFirstReviewer: false,
          }),
        } as never,
        new SettlementReviewQueryService(db as never),
        { record: jest.fn() } as never,
      );
      const detail = await reads.reviewDetail(
        'version-4',
        { page: 1, pageSize: 20 },
        { ...actor, id: 'first' },
        meta,
      );
      expect(detail).toMatchObject({
        isCurrentUserFirstReviewer: true,
        results: {
          items: [
            {
              submittedContributionPoints: '2.00',
              firstReviewContributionPoints: adjusted ? '3.00' : null,
              firstReviewAdjustmentReason: adjusted ? '一审核三' : null,
              recognizedContributionPoints: '0.00',
              recognizedServiceHours: '5.00',
            },
          ],
        },
      });
      expect(detail).not.toHaveProperty('priorFirstReviewerId');
    },
  );

  it('锁后失权不换版，恢复后仍须重验，拒绝兼审、旧版和退回夹带改分', async () => {
    const { invoke, tx, input, reauthorize } = finalFixture();
    reauthorize.mockRejectedValueOnce(new BizException(BizCode.RBAC_FORBIDDEN));
    await expect(invoke()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    reauthorize.mockResolvedValueOnce({ ...actor, id: 'first' });
    await expect(invoke()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN,
    });
    reauthorize.mockResolvedValueOnce({ ...actor, id: 'owner' });
    await expect(invoke()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN,
    });
    input.expectedSettlementVersionId = 'version-2';
    await expect(invoke()).rejects.toMatchObject({
      biz: BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH,
    });
    input.expectedSettlementVersionId = 'version-3';
    input.actionCode = 'return';
    input.returnReason = '需要复核';
    await expect(invoke()).rejects.toMatchObject({ biz: BizCode.SETTLEMENT_REVIEW_ACTION_INVALID });
    expect(tx.attendanceSettlementVersion.update).not.toHaveBeenCalled();
    expect(tx.ledgerPostingBatch.create).not.toHaveBeenCalled();
    input.actionCode = 'approve';
    await expect(invoke()).resolves.toMatchObject({ settlementVersionId: 'version-4' });
  });
});

describe('普通结算审核等锁期间的人员变动', () => {
  it.each([
    ['first', 'approve'],
    ['first', 'return'],
    ['final', 'approve'],
    ['final', 'return'],
  ] as const)('%s-%s 账号换绑后不能借新队员的授权办理原请求', async (stage, action) => {
    const { input, invoke, tx, audit, notifications, reauthorize } = finalFixture(stage);
    input.actionCode = action;
    if (action === 'return') {
      delete input.contributionChanges;
      input.returnReason = '请核对原单';
    }
    reauthorize.mockResolvedValueOnce({ ...actor, memberId: 'replacement' });
    await expect(invoke()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({
        sql: match.stringContaining('FROM "Member"'),
        values: [actor.memberId],
      }),
    );
    expect(tx.$queryRaw).toHaveBeenNthCalledWith(
      5,
      expect.objectContaining({ sql: match.stringContaining('FROM "User"'), values: [actor.id] }),
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[4]).toBeLessThan(
      reauthorize.mock.invocationCallOrder[0],
    );
    expect(tx.settlementReviewAction.findUnique).not.toHaveBeenCalled();
    expect(tx.settlementReviewAction.create).not.toHaveBeenCalled();
    expect(tx.attendanceSettlementVersion.update).not.toHaveBeenCalled();
    expect(tx.attendanceSettlementVersion.create).not.toHaveBeenCalled();
    expect(tx.attendanceSettlementRun.update).not.toHaveBeenCalled();
    expect(tx.ledgerPostingBatch.create).not.toHaveBeenCalled();
    expect(notifications.enqueueReviewed).not.toHaveBeenCalled();
    expect(audit.log).not.toHaveBeenCalled();
  });

  it.each([null, { id: actor.memberId, status: 'INACTIVE' }])(
    '原队员已删除或离队时，原操作号不能回读或留下成功审计 %j',
    async (member) => {
      const { invoke, input, tx, version, audit } = finalFixture();
      delete input.contributionChanges;
      tx.member.findFirst.mockResolvedValueOnce(member);
      tx.settlementReviewAction.findUnique.mockResolvedValue({
        id: 'decision',
        settlementVersionId: version.id,
        stageCode: 'final',
        actionCode: 'approve',
        requestHash: input.requestHash,
      });
      await expect(invoke()).rejects.toMatchObject({ biz: BizCode.RBAC_FORBIDDEN });
      expect(tx.settlementReviewAction.findUnique).not.toHaveBeenCalled();
      expect(audit.log).not.toHaveBeenCalled();
      await expect(invoke()).resolves.toMatchObject({ replayed: true, reviewActionId: 'decision' });
      expect(tx.settlementReviewAction.create).not.toHaveBeenCalled();
      expect(tx.ledgerPostingBatch.create).not.toHaveBeenCalled();
    },
  );
});

// Real projection, frozen content validation, revision and approval. Only persistence is simulated.
function finalFixture(stage: 'first' | 'final' = 'final') {
  const start = new Date('2026-12-26T21:00:00+08:00');
  const end = new Date('2026-12-27T02:00:00+08:00');
  const punchEvents = [
    { id: 'in', eventTypeCode: 'check_in', occurredAt: start, supersedesEventId: null },
    { id: 'out', eventTypeCode: 'check_out', occurredAt: end, supersedesEventId: null },
  ];
  const { segments } = rebuildServiceSegments(punchEvents, {
    sessionStartAt: start,
    sessionEndAt: end,
    lateGraceMinutes: 0,
    earlyLeaveThresholdMinutes: 0,
  });
  const hours = segments[0].serviceHours!.toFixed(2);
  const anchors = {
    ...snapshot,
    settlementRunId: 'run',
    personCount: 2,
    sessionParticipationCount: 2,
    serviceSegmentCount: 2,
  };
  const items = ['identity-a', 'identity-b'].map((participationIdentityId, i) => ({
    participationIdentityId,
    resultCode: 'present',
    lateFlag: false,
    earlyLeaveFlag: false,
    exceptionFlags: null,
    calculatedServiceHours: hours,
    recognizedServiceHours: hours,
    calculatedContributionPoints: '2.00',
    recognizedContributionPoints: i === 0 ? '3.00' : '2.00',
    adjustmentReason: i === 0 ? '一审核三' : null,
  }));
  const contentHash = computeSettlementContentHash({
    ...anchors,
    schemaVersion: SETTLEMENT_CONTENT_SCHEMA_VERSION,
    activityId: 'activity',
    sealRevision: 1,
    items,
  });
  const version = {
    ...anchors,
    id: 'version-3',
    version: 3,
    priorVersionId: 'version-2',
    createdByUserId: 'owner',
    statusCode: 'submitted',
    contributionRegimeCode: 'legacy',
    ordinaryKeyScope: true,
    submittedAt: end,
    contentHash,
  };
  const tx = {
    activityParticipationIdentity: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: change.participationIdentityId,
          memberId: 'member-a',
          session: {
            startAt: start,
            endAt: end,
            lateGraceMinutes: 0,
            earlyLeaveThresholdMinutes: 0,
          },
          punchEvents,
        },
      ]),
    },
    member: { findFirst: jest.fn().mockResolvedValue({ id: actor.memberId, status: 'ACTIVE' }) },
    $queryRaw: jest.fn((parts: TemplateStringsArray | Prisma.Sql) => {
      if ('sql' in parts) {
        if (parts.sql.includes('FROM "Member"')) return Promise.resolve([{ id: actor.memberId }]);
        if (parts.sql.includes('FROM "User"')) return Promise.resolve([{ id: actor.id }]);
        throw new Error('Unexpected identity query');
      }
      const query = parts.join('');
      if (query.includes('FROM "Activity"')) return Promise.resolve([{ workflowRevision: 4 }]);
      if (query.includes('FROM "AttendanceSettlementRun"'))
        return Promise.resolve([
          { id: 'run', currentSubmittedVersion: 3, statusCode: `pending_${stage}_review` },
        ]);
      if (query.includes('FROM "AttendanceSettlementVersion"')) return Promise.resolve([version]);
      throw new Error('Unexpected query');
    }),
    $executeRaw: jest.fn(),
    attendanceSettlementWithdrawalReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
    settlementReviewAction: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn(({ orderBy }: { orderBy?: unknown }) =>
        Promise.resolve(orderBy && stage === 'final' ? { actorUserId: 'first' } : null),
      ),
      create: jest.fn().mockResolvedValue({ id: 'decision' }),
    },
    evidenceSeal: { findFirst: jest.fn().mockResolvedValue({ id: snapshot.evidenceSealId }) },
    activityEvidenceState: { findUnique: jest.fn().mockResolvedValue(snapshot) },
    attendanceSettlementVersion: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        ...version,
        evidenceSeal: { sealRevision: 1 },
        settlementTimeRevisions: [],
        postingBatches: [],
        resultRevisions: items.map((row) => ({
          ...row,
          id: 'row-' + row.participationIdentityId,
          revision: 2,
          exceptionFlagsJson: null,
          calculatedServiceHours: new Prisma.Decimal(hours),
          recognizedServiceHours: new Prisma.Decimal(hours),
          calculatedContributionPoints: new Prisma.Decimal(row.calculatedContributionPoints),
          recognizedContributionPoints: new Prisma.Decimal(row.recognizedContributionPoints),
        })),
      }),
      aggregate: jest.fn().mockResolvedValue({ _max: { version: 3 } }),
      update: jest.fn(),
      create: jest.fn(({ data }: { data: object }) =>
        Promise.resolve({ ...data, id: 'version-4' }),
      ),
    },
    participantSettlementResultRevision: { createMany: jest.fn() },
    activityTimeCutoverReceipt: { findUnique: jest.fn().mockResolvedValue(null) },
    attendanceSettlementRun: { update: jest.fn() },
    ledgerPostingBatch: {
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest.fn().mockResolvedValue({ _max: { batchRevision: null } }),
      create: jest.fn().mockResolvedValue({ id: 'batch', statusCode: 'preparing' }),
    },
    activityResponsibilityAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
    notificationOutboxIntent: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const audit = { log: jest.fn() };
  const notifications = { enqueueReviewed: jest.fn() };
  const service = new SettlementReviewService(
    { $transaction: (run: (client: typeof tx) => Promise<unknown>) => run(tx) } as never,
    audit as never,
    notifications as never,
    { assertV11WriteAllowed: jest.fn() } as never,
    { sourceKind: jest.fn().mockResolvedValue(null) } as never,
    {} as never,
  );
  const input: SettlementReviewInput = {
    activityId: 'activity',
    expectedSettlementVersionId: version.id,
    actionCode: 'approve',
    operationKey: body.operationKey,
    requestHash: 'b'.repeat(64),
    expectation: { ...snapshot, contentHash },
    contributionChanges: [change],
  };
  const reauthorize = jest.fn().mockResolvedValue(actor);
  const invoke = () =>
    stage === 'first'
      ? service.firstReview(input, actor, meta, reauthorize)
      : service.finalReview(input, actor, meta, reauthorize);
  return { input, invoke, reauthorize, tx, audit, version, service, notifications };
}
