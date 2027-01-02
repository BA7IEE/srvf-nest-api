import { Prisma, Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CreateAttendanceCorrectionRequestInput } from '../attendances/attendance-correction-write.service';
import {
  CorrectionApplicationService,
  type CorrectionReviewAction,
} from './correction-application.service';
import {
  approvedTrail,
  pendingStage,
  readCorrectionSteps,
  returnedTo,
  reviewFingerprint,
} from './correction-steps';

const actor = {
  id: 'reviewer',
  memberId: 'reviewer-member',
  username: 'reviewer',
  role: Role.USER,
  status: UserStatus.ACTIVE,
};
const meta = { requestId: 'readback', ip: null, ua: null };
const human = {
  human: true as const,
  expectedActivityId: 'activity',
  expectedBaseSettlementVersionId: 'base',
  expectedCorrectionApplicationId: 'application',
  expectedPostingBatchId: 'batch',
};
const apply = { correctionRequestId: 'request', requestHash: 'hash', operationKey: 'key' };

// 复用业务写核。锁和写入为单测替身，不能代替事务、任职或账目实测。
function fixture(legacy = false) {
  const activity = { title: '更正', statusCode: 'completed' };
  const request = {
    id: 'request',
    activityId: 'activity',
    participationIdentityId: 'person',
    settlementRunId: 'run',
    baseSettlementVersionId: 'base',
    baseClosureRevision: 1,
    requestTypeCode: 'time',
    requestHash: 'original',
    statusCode: 'pending',
    version: 0,
    submittedByUserId: 'author',
    reviewedByUserId: null as string | null,
    reviewNote: null as string | null,
    requestedChangeJson: {
      schemaVersion: legacy ? 2 : 3,
      results: [],
      segments: legacy
        ? []
        : [
            {
              participationIdentityId: 'person',
              segmentKey: 'segment',
              checkInAt: '2026-03-01T11:00:00.000Z',
              checkOutAt: '2026-03-01T18:00:00.000Z',
              resultCode: 'valid',
              serviceHours: '7.00',
            },
          ],
      ...(legacy
        ? {}
        : {
            allocations: [
              {
                participationIdentityId: 'person',
                segmentKey: 'segment',
                baseSegmentRevisionId: 'old-segment',
                baseAllocationRevisionId: 'old-allocation',
                recognitionModeCode: 'automatic',
                manualReason: null,
                slices: [],
                evidenceAttachmentIds: [],
              },
            ],
          }),
      timeCorrection: {
        baseSettlementVersionId: 'base',
        baseTimeLedgerHash: 'a'.repeat(64),
        reason: '核对原账',
        items: [{ rootEntryId: 'entry', recognizedSeconds: 25200 }],
      },
    },
  };
  const application = {
    id: 'application',
    statusCode: 'preparing',
    newSettlementVersionId: 'next',
    newPostingBatchId: 'batch',
    preparedByUserId: actor.id,
    batchStatus: 'ready',
  };
  const submission = {
    correctionRequestId: 'request',
    baseSettlementVersionId: 'base',
    activityId: 'activity',
    settlementRunId: 'run',
    baseClosureRevision: 1,
    requestVersion: 0,
    previousVersion: null,
    previousAction: null,
    actorUserId: 'author',
    actorMemberId: 'original-member',
    stageCode: 'submit',
    actionCode: 'submit',
    runStatus: 'correction_open',
    note: null,
    operationHash: request.requestHash,
  };
  const steps: Array<Record<string, unknown>> = [submission];
  const days = [
    { memberId: 'member', ledgerDate: '2026-03-01', credited: '1.20', version: 1 },
    { memberId: 'member', ledgerDate: '2026-03-02', credited: '0.80', version: 1 },
  ];
  const segment = {
    allocationId: 'old-allocation',
    segmentId: 'old-segment',
    participationIdentityId: 'person',
    segmentKey: 'segment',
    lateFlag: false,
    earlyLeaveFlag: false,
    checkInAt: new Date('2026-03-01T13:00:00Z'),
    checkOutAt: new Date('2026-03-01T18:00:00Z'),
    startAt: new Date('2026-03-01T13:00:00Z'),
    endAt: new Date('2026-03-01T18:00:00Z'),
    lateGraceMinutes: 15 as number | null,
    earlyLeaveThresholdMinutes: 15 as number | null,
  };
  const tx = {
    participantServiceSegmentRevision: {
      findMany: jest.fn().mockResolvedValue([
        {
          participationIdentityId: 'person',
          segmentKey: 'segment',
          resultCode: 'valid',
          checkInAt: new Date('2026-03-01T13:00:00Z'),
          checkOutAt: new Date('2026-03-01T18:00:00Z'),
        },
      ]),
    },
    $executeRawUnsafe: jest.fn(),
    member: { findFirst: jest.fn().mockResolvedValue({ id: 'original-member', status: 'ACTIVE' }) },
    $queryRaw: jest.fn((parts: TemplateStringsArray | Prisma.Sql) => {
      const sql = 'sql' in parts ? parts.sql : parts.join('?');
      if (sql.includes('FROM "ParticipantTimeAllocationRevision" a')) return [segment];
      if (sql.includes('SELECT title FROM "Activity"')) {
        expect(sql).toContain('FOR UPDATE');
        return [activity];
      }
      if (sql.includes('FROM "AttendanceSettlementRun"')) {
        expect(sql).toContain('AS "activityStatusCode"');
        return [
          {
            id: 'run',
            currentPostedVersion: 1,
            statusCode: 'correction_open',
            activityStatusCode: activity.statusCode,
          },
        ];
      }
      if (sql.includes('FROM "AttendanceCorrectionRequest"')) return [{ ...request }];
      if (sql.includes('FROM "AttendanceSettlementVersion"'))
        return [{ id: 'base', contributionRegimeCode: 'legacy' }];
      if (sql.includes('FROM "CorrectionApplication"')) return [application];
      if (sql.includes('FROM "Member"')) return [{ id: 'original-member' }];
      if (sql.includes('FROM "User"')) return [{ id: 'author' }];
      if (sql.includes('FROM "ParticipationLedgerEntry" e'))
        return ['1.20', '0.80'].map((amount, index) => ({
          id: 'credit-' + index,
          participationIdentityId: 'person',
          memberId: 'member',
          ledgerDate: days[index].ledgerDate,
          entryTypeCode: 'contribution_credit',
          recognizedPointsDelta: amount,
          creditedPointsDelta: amount,
        }));
      if (sql.includes('FROM "MemberContributionDayState"')) return days;
      if (sql.includes('AS resolved')) return [{ resolved: 1 }];
      throw new Error('unexpected SQL');
    }),
    attendanceCorrectionRequest: { findFirst: jest.fn().mockResolvedValue(null) },
    participantSettlementResultRevision: {
      findUnique: jest.fn().mockResolvedValue({ id: 'result' }),
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'result',
          participationIdentityId: 'person',
          resultCode: 'present',
          calculatedServiceHours: new Prisma.Decimal(5),
          calculatedContributionPoints: new Prisma.Decimal(2),
          exceptionFlagsJson: null,
          recognizedServiceHours: new Prisma.Decimal(5),
          recognizedContributionPoints: new Prisma.Decimal(2),
          adjustmentReason: null,
          lateFlag: false,
          earlyLeaveFlag: false,
          identity: { memberId: 'member', sessionId: 'session' },
        },
      ]),
    },
    attendanceCorrectionStep: {
      findMany: jest.fn(({ where }: { where: { correctionRequestId: string } }) =>
        steps.filter((step) => step.correctionRequestId === where.correctionRequestId),
      ),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => steps.push(data)),
    },
    activitySettlementClosureRevision: { findFirst: jest.fn().mockResolvedValue({ revision: 1 }) },
    correctionSegmentPreparationReceipt: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ schemaVersion: 1, preparedSegmentCount: legacy ? 0 : 1 }),
    },
    correctionApplication: { findFirst: jest.fn() },
  };
  const prisma = {
    attendanceCorrectionRequest: {
      findUnique: jest.fn().mockResolvedValue({ activityId: 'activity' }),
    },
    $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
  };
  const writes = {
    reviewRequest: jest.fn((_tx: unknown, input: Record<string, unknown>) => {
      Object.assign(request, input, { version: request.version + 1 });
    }),
    createApplication: jest.fn(),
    createRequest: jest.fn((_tx: unknown, data: CreateAttendanceCorrectionRequestInput) => ({
      ...data,
      id: 'successor',
      statusCode: 'pending',
      version: 0,
      reviewNote: null,
      reviewedByUserId: null,
    })),
    voidRequest: jest.fn(() => {
      request.statusCode = 'voided';
      request.version++;
    }),
  };
  const audit = {
    logReview: jest.fn(),
    logResubmit: jest.fn(),
    logPrepare: jest.fn(),
    logCommit: jest.fn(),
  };
  const access = {
    authorizeSubmission: jest
      .fn()
      .mockImplementation((_client: unknown, user: typeof actor) => user),
    authorizeReview: jest.fn().mockImplementation((_client: unknown, user: typeof actor) => user),
    authorizePrepare: jest.fn().mockResolvedValue(actor),
    authorizeCommit: jest.fn().mockResolvedValue(actor),
  };
  const ledger = { commitBatchWithin: jest.fn().mockResolvedValue({ replayed: true }) };
  const outbox = { enqueueMany: jest.fn() };
  const source = jest.fn().mockResolvedValue({ changed: true, entries: [] });
  const args = [
    prisma,
    ledger,
    {},
    audit,
    { assertV11WriteAllowed: jest.fn() },
    {},
    {
      assertComplete: jest.fn(),
      source,
      rethrowConstraint(error: unknown): never {
        throw error;
      },
    },
    {
      prevalidateFrozenSourceProof: jest.fn(),
      completedHours: jest.fn().mockResolvedValue(new Map([['person', 7]])),
    },
    writes,
    access,
    {},
    {},
    undefined,
    undefined,
    undefined,
    outbox,
  ] as unknown as ConstructorParameters<typeof CorrectionApplicationService>;
  const service = new CorrectionApplicationService(...args);
  const review = (
    actionCode: CorrectionReviewAction = 'approve',
    expectedRequestVersion = 0,
    user = actor,
    note = '复核',
  ) =>
    service.review(
      {
        correctionRequestId: request.id,
        actionCode,
        note,
        operationHash: reviewFingerprint(
          user.id,
          request.activityId,
          request.id,
          expectedRequestVersion,
          actionCode,
          note,
        ),
      },
      user,
      meta,
      { ...human, expectedRequestVersion },
    );
  const trail = () => readCorrectionSteps(tx as unknown as Prisma.TransactionClient, request);
  return {
    tx,
    days,
    activity,
    request,
    application,
    service,
    review,
    access,
    writes,
    audit,
    ledger,
    outbox,
    source,
    segment,
    steps,
    trail,
  };
}

const finalReviewer = { ...actor, id: 'final-user', memberId: 'final-member' };
const statusError = { biz: BizCode.CORRECTION_REVIEW_STATUS_INVALID };
const selfError = { biz: BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN };
const applyError = { biz: BizCode.CORRECTION_APPLY_STATUS_INVALID };

describe('完结后的更正逐级留证', () => {
  it.each([
    { label: '原段迟到', source: { lateFlag: true } },
    { label: '原段早退', source: { earlyLeaveFlag: true } },
    { label: '内移签到超过宽限', at: '2026-03-01T13:16:00.000Z' },
    { label: '内移离场超过阈值', out: '2026-03-01T17:44:00.000Z' },
    { label: '缺少宽限依据', at: '2026-03-01T13:01:00.000Z', source: { lateGraceMinutes: null } },
    {
      label: '阈值越界',
      out: '2026-03-01T17:59:00.000Z',
      source: { earlyLeaveThresholdMinutes: 61 },
    },
    {
      label: '多场次无法证明签到安全',
      at: '2026-03-01T13:01:00.000Z',
      source: { startAt: new Date('2026-03-01T08:00:00Z') },
    },
  ])('未生效的更正不得批准 $label', async ({ source, at, out }) => {
    const f = fixture();
    Object.assign(f.segment, source);
    const [edit] = f.request.requestedChangeJson.segments;
    edit.checkInAt = at ?? edit.checkInAt;
    edit.checkOutAt = out ?? edit.checkOutAt;
    edit.serviceHours = (
      (Date.parse(edit.checkOutAt) - Date.parse(edit.checkInAt)) /
      3600000
    ).toFixed(2);
    const before = structuredClone({ request: f.request, steps: f.steps });
    await expect(f.review()).rejects.toMatchObject({ biz: BizCode.CORRECTION_CHANGE_SET_INVALID });
    expect({ request: f.request, steps: f.steps }).toEqual(before);
    expect(f.writes.reviewRequest).not.toHaveBeenCalled();
    expect(f.audit.logReview).not.toHaveBeenCalled();
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('签到和签退恰在冻结的宽限边界，或仅向外延长且无原标记，均可一审', async () => {
    const f = fixture();
    const [edit] = f.request.requestedChangeJson.segments;
    edit.checkInAt = '2026-03-01T13:15:00.000Z';
    edit.checkOutAt = '2026-03-01T17:45:00.000Z';
    edit.serviceHours = '4.50';
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'pending' });
    const outward = fixture();
    outward.segment.lateGraceMinutes = null;
    outward.segment.earlyLeaveThresholdMinutes = null;
    await expect(outward.review()).resolves.toMatchObject({ statusCode: 'pending' });
  });

  it('旧单即使已有两审和待入账批次，原段有标记仍不能生效', async () => {
    const f = fixture();
    await f.review();
    await f.review('approve', 1, finalReviewer);
    Object.assign(f.request, { statusCode: 'applying', version: 3 });
    expect(approvedTrail(f.request, await f.trail())).toBe(true);
    f.segment.earlyLeaveFlag = true;
    const before = structuredClone({
      request: f.request,
      steps: f.steps,
      application: f.application,
    });
    await expect(f.service.commit(apply, actor, meta, human)).rejects.toMatchObject({
      biz: BizCode.CORRECTION_CHANGE_SET_INVALID,
    });
    expect({ request: f.request, steps: f.steps, application: f.application }).toEqual(before);
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    expect(f.audit.logCommit).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('完结后时间申请须由真人提交，超管没有队员身份也不能发起', async () => {
    const f = fixture();
    const input = {
      activityId: 'activity',
      participationIdentityId: 'person',
      requestTypeCode: 'time' as const,
      requestedChangeJson: f.request.requestedChangeJson,
      operationKey: 'submit',
      requestHash: 'hash',
      reason: '核对实际签到',
    };
    await expect(f.service.submit(input, actor, meta)).rejects.toMatchObject({
      biz: BizCode.RBAC_FORBIDDEN,
    });
    await expect(
      f.service.submit(input, { ...actor, role: Role.SUPER_ADMIN, memberId: null }, meta, human),
    ).rejects.toMatchObject({ biz: BizCode.FORBIDDEN });
    expect(f.access.authorizeSubmission).not.toHaveBeenCalled();
    expect(f.writes.createRequest).not.toHaveBeenCalled();
    expect(f.steps).toHaveLength(1);
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it.each(['time', 'points'])(
    '完结后 V2 原时长改分即使有审核权也不能按 %s 重提',
    async (requestTypeCode) => {
      const f = fixture();
      await f.review('return', 0, actor, '请核对到离');
      f.source.mockResolvedValue({ changed: false, entries: [] });
      const before = structuredClone({ request: f.request, steps: f.steps });
      await expect(
        f.service.resubmit(
          {
            activityId: 'activity',
            resubmittedFromRequestId: 'request',
            participationIdentityId: 'person',
            requestTypeCode,
            reason: '只改分',
            operationKey: 'resubmit',
            requestHash: 'hash',
            requestedChangeJson: {
              schemaVersion: 2,
              segments: [],
              timeCorrection: {
                ...f.request.requestedChangeJson.timeCorrection,
                items: [{ rootEntryId: 'entry', recognizedSeconds: 18000 }],
              },
              results: [
                {
                  participationIdentityId: 'person',
                  resultCode: 'present',
                  recognizedServiceHours: '5.00',
                  recognizedContributionPoints: '1.20',
                  adjustmentReason: '改分',
                  lateFlag: false,
                  earlyLeaveFlag: false,
                },
              ],
            },
          },
          { ...actor, id: 'author', memberId: 'original-member' },
          meta,
          human,
        ),
      ).rejects.toMatchObject({ biz: BizCode.CORRECTION_CHANGE_SET_INVALID });
      expect({ request: f.request, steps: f.steps }).toEqual(before);
      expect(f.writes.voidRequest).not.toHaveBeenCalled();
      expect(f.writes.createRequest).not.toHaveBeenCalled();
      expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
      expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
    },
  );

  it('前夜已满，5→7 跨日重拆会少记贡献分，退回重提时保留原单', async () => {
    const f = fixture();
    await f.review('return', 0, actor, '请核对到离');
    // 首日另有 1.80，加上原本的 1.20 已满。延长后首日需记 1.43。
    f.days[0].credited = '3.00';
    const before = structuredClone({ request: f.request, steps: f.steps, days: f.days });
    await expect(
      f.service.resubmit(
        {
          activityId: 'activity',
          resubmittedFromRequestId: 'request',
          participationIdentityId: 'person',
          requestedChangeJson: f.request.requestedChangeJson,
          requestTypeCode: 'time',
          operationKey: 'resubmit',
          requestHash: 'server-derived',
          reason: '更正实际到离',
        },
        { ...actor, id: 'author', memberId: 'original-member' },
        meta,
        human,
      ),
    ).rejects.toMatchObject({
      biz: BizCode.CORRECTION_CHANGE_SET_INVALID,
    });
    expect({ request: f.request, steps: f.steps, days: f.days }).toEqual(before);
    expect(f.writes.voidRequest).not.toHaveBeenCalled();
    expect(f.writes.createRequest).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it.each(
    [
      { prior: '3.00', original: '2.00', rejected: true },
      { prior: '2.50', original: '2.00', rejected: true },
      { prior: '0.00', original: '1.00', rejected: true },
      { prior: '0.00', original: '2.00', rejected: false },
    ].flatMap((example) => ['legacy', 'policy_v1'].map((regime) => ({ ...example, regime }))),
  )(
    '$regime 北京 00–02 更正为前夜 22–02，前日已有 $prior 分、原实记 $original 分时按日复算，禁止增扣分',
    async ({ prior, original, rejected, regime }) => {
      const f = fixture();
      const segment = {
        participationIdentityId: 'person',
        segmentKey: 'segment',
        revision: 1,
        resultCode: 'valid',
        checkInAt: new Date('2026-03-01T16:00:00Z'),
        checkOutAt: new Date('2026-03-01T18:00:00Z'),
      };
      const tx = {
        participantServiceSegmentRevision: { findMany: jest.fn().mockResolvedValue([segment]) },
        $queryRaw: jest.fn().mockResolvedValue([
          { memberId: 'member', ledgerDate: '2026-03-01', credited: prior, version: 1 },
          // 原核定 2 分却只实记 1 分的情形，次日另有 2 分已占额度。
          {
            memberId: 'member',
            ledgerDate: '2026-03-02',
            credited: original === '1.00' ? '3.00' : original,
            version: 2,
          },
        ]),
      } as unknown as Prisma.TransactionClient;
      const base = {
        id: 'entry',
        memberId: 'member',
        sessionId: 'session',
        participationIdentityId: 'person',
        resultRevisionId: 'original',
        ledgerDate: '2026-03-02',
        entryTypeCode: 'contribution_credit',
        serviceHoursDelta: '0.00',
        recognizedPointsDelta: '2.00',
        creditedPointsDelta: original,
        cappedOutPointsDelta: original === '1.00' ? '1.00' : '0.00',
      };
      const result = {
        participationIdentityId: 'person',
        memberId: 'member',
        sessionId: 'session',
        baseResultRevisionId: 'original',
        baseRevision: 1,
        resultCode: 'present',
        lateFlag: false,
        earlyLeaveFlag: false,
        exceptionFlagsJson: null,
        recognizedServiceHours: 4,
        recognizedContributionPoints: 2,
        calculatedServiceHours: '4.00',
        calculatedContributionPoints: '2.00',
        adjustmentReason: null,
        newResultRevisionId: 'new',
      };
      const changes = {
        schemaVersion: 3 as const,
        results: [],
        segments: [{ ...segment, checkInAt: new Date('2026-03-01T14:00:00Z'), serviceHours: 4 }],
      };
      const build = f.service['buildReplacementDayRows'].bind(f.service);
      const nativeDays =
        regime === 'policy_v1'
          ? new Map([
              [
                'person',
                [
                  {
                    ledgerDate: new Date('2026-03-01'),
                    sequenceStartAt: changes.segments[0].checkInAt,
                    recognizedPoints: '1.00',
                  },
                  {
                    ledgerDate: new Date('2026-03-02'),
                    sequenceStartAt: segment.checkInAt,
                    recognizedPoints: '1.00',
                  },
                ],
              ],
            ])
          : undefined;
      const prepared = build(tx, [result], changes, [base], nativeDays, true);
      if (rejected) {
        await expect(prepared).rejects.toMatchObject({
          biz: BizCode.CORRECTION_CHANGE_SET_INVALID,
        });
        return;
      }
      const { rows, baseline } = await prepared;
      expect(Object.values(baseline)).toHaveLength(2);
      expect(rows).toMatchObject([
        {
          ledgerDate: '2026-03-01',
          serviceHours: 2,
          recognizedPoints: 1,
          creditedPoints: 1,
          cappedOutPoints: 0,
        },
        {
          ledgerDate: '2026-03-02',
          serviceHours: 2,
          recognizedPoints: 1,
          creditedPoints: 1,
          cappedOutPoints: 0,
        },
      ]);
    },
  );

  it('一审仍待审，终审后保留两次意见，分别按原版本重放不再写入', async () => {
    const f = fixture();
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'pending', replayed: false });
    expect(f.access.authorizeReview).toHaveBeenLastCalledWith(
      f.tx,
      actor,
      'activity',
      'base',
      'first',
    );
    expect(f.request).toMatchObject({ statusCode: 'pending', version: 1 });
    expect(pendingStage(f.request, await f.trail())).toBe('final');
    expect(approvedTrail(f.request, await f.trail())).toBe(false);
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'pending', replayed: true });
    await expect(f.review('approve', 0, actor, '另一个意见')).rejects.toMatchObject(statusError);
    await expect(f.service.prepare(apply, actor, meta, human)).rejects.toMatchObject(applyError);
    expect(f.writes.createApplication).not.toHaveBeenCalled();

    const approve = () => f.review('approve', 1, finalReviewer, '核准补记');
    await expect(approve()).resolves.toMatchObject({ statusCode: 'approved', replayed: false });
    expect(f.access.authorizeReview).toHaveBeenLastCalledWith(
      f.tx,
      finalReviewer,
      'activity',
      'base',
      'final',
    );
    expect(f.request).toMatchObject({ statusCode: 'approved', version: 2, reviewNote: '核准补记' });
    expect(approvedTrail(f.request, await f.trail())).toBe(true);
    await expect(approve()).resolves.toMatchObject({ statusCode: 'approved', replayed: true });
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'pending', replayed: true });
    expect(f.steps).toMatchObject([
      { stageCode: 'submit', actorMemberId: 'original-member' },
      { stageCode: 'first', previousVersion: 0, note: '复核', actorMemberId: actor.memberId },
      {
        stageCode: 'final',
        previousVersion: 1,
        note: '核准补记',
        actorMemberId: finalReviewer.memberId,
      },
    ]);
    expect(f.writes.reviewRequest).toHaveBeenCalledTimes(2);
    expect(f.audit.logReview).toHaveBeenCalledTimes(2);
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
  });

  it('退回须写原因，保留原意见，旧单不能再走下一步', async () => {
    const f = fixture();
    await expect(f.review('return', 0, actor, '  ')).rejects.toMatchObject({
      biz: BizCode.CORRECTION_CHANGE_SET_INVALID,
    });
    expect(f.steps).toHaveLength(1);
    await expect(f.review('return', 0, actor, '请核签到')).resolves.toMatchObject({
      statusCode: 'returned',
    });
    await expect(f.review('approve', 1, finalReviewer)).rejects.toMatchObject(statusError);
    expect(f.steps[1]).toMatchObject({ actionCode: 'return', note: '请核签到' });
    const applicant = { ...actor, id: 'author', memberId: 'original-member' };
    const trail = await f.trail();
    expect(returnedTo(f.request, trail, applicant)).toBe(true);
    expect(returnedTo(f.request, trail, { ...applicant, memberId: 'other' })).toBe(false);
    expect(returnedTo(f.request, trail, { ...applicant, id: 'other' })).toBe(false);
    expect(pendingStage(f.request, trail)).toBeNull();
  });

  it('终审退回保留两次意见，旧版不能补批，新申请须从一审开始', async () => {
    const f = fixture();
    await f.review();
    await f.review('return', 1, finalReviewer, '还需签到依据');
    const old = await f.trail();
    expect(old?.first?.note).toBe('复核');
    expect(old?.final?.note).toBe('还需签到依据');
    expect(pendingStage(f.request, old)).toBeNull();
    expect(approvedTrail(f.request, old)).toBe(false);
    await expect(f.review('approve', 2, finalReviewer)).rejects.toMatchObject(statusError);
    const applicant = { ...actor, id: 'author', memberId: 'original-member' };
    const resubmit = (user = applicant, reason = '补充签到依据') =>
      f.service.resubmit(
        {
          activityId: 'activity',
          resubmittedFromRequestId: 'request',
          participationIdentityId: 'person',
          requestedChangeJson: f.request.requestedChangeJson,
          requestTypeCode: 'time',
          operationKey: 'resubmit',
          requestHash: 'server-derived',
          reason,
        },
        user,
        meta,
        human,
      );
    await expect(resubmit({ ...applicant, memberId: 'rebound' })).rejects.toMatchObject(
      statusError,
    );
    expect(f.writes.voidRequest).not.toHaveBeenCalled();
    const receipt = await resubmit();
    expect(receipt).toMatchObject({
      correctionRequestId: 'successor',
      requestVersion: 0,
      statusCode: 'pending',
      replayed: false,
    });
    expect(f.request).toMatchObject({ statusCode: 'voided', reviewNote: '还需签到依据' });
    expect(f.steps[3]).toMatchObject({
      correctionRequestId: 'successor',
      requestVersion: 0,
      previousVersion: null,
      stageCode: 'submit',
      actorMemberId: applicant.memberId,
    });
    const created = f.writes.createRequest.mock.results[0];
    if (created.type !== 'return') throw new Error('重提没有返回新申请');
    const successor = created.value;
    expect(successor.resubmittedFromRequestId).toBe(f.request.id);
    const trail = await readCorrectionSteps(f.tx as unknown as Prisma.TransactionClient, successor);
    expect(pendingStage(successor, trail)).toBe('first');
    f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue(successor);
    await expect(resubmit()).resolves.toEqual({ ...receipt, replayed: true });
    await expect(resubmit(applicant, '改用另一份说明')).rejects.toMatchObject({
      biz: BizCode.CORRECTION_OPERATION_KEY_CONFLICT,
    });
    expect(f.writes.createRequest).toHaveBeenCalledTimes(1);
    expect(f.audit.logResubmit).toHaveBeenCalledTimes(1);
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
  });

  it.each([
    { label: '省略人员结果不得把正时长记在仍判缺席的队员名下', base: 'absent', results: [] },
    { label: '不得随到离修改原核定贡献值', base: 'present', results: ['1.20'] },
  ])('V3 退回重提 $label', async ({ base, results }) => {
    const f = fixture();
    await f.review('return', 0, actor, '请复核出勤依据');
    const before = structuredClone({ request: f.request, steps: f.steps });
    if (base === 'absent')
      f.tx.participantSettlementResultRevision.findMany.mockResolvedValue([
        {
          id: 'result',
          participationIdentityId: 'person',
          resultCode: 'absent',
          recognizedServiceHours: new Prisma.Decimal(0),
          recognizedContributionPoints: new Prisma.Decimal(0),
          adjustmentReason: null,
          lateFlag: false,
          earlyLeaveFlag: false,
          identity: { memberId: 'member', sessionId: 'session' },
        },
      ]);
    await expect(
      f.service.resubmit(
        {
          activityId: 'activity',
          resubmittedFromRequestId: 'request',
          participationIdentityId: 'person',
          requestedChangeJson: {
            ...f.request.requestedChangeJson,
            results: results.map((recognizedContributionPoints) => ({
              participationIdentityId: 'person',
              resultCode: 'present',
              recognizedServiceHours: '7.00',
              recognizedContributionPoints,
              adjustmentReason: null,
              lateFlag: false,
              earlyLeaveFlag: false,
            })),
          },
          requestTypeCode: 'time',
          operationKey: 'resubmit',
          requestHash: 'server-derived',
          reason: '核对实际到离',
        },
        { ...actor, id: 'author', memberId: 'original-member' },
        meta,
        human,
      ),
    ).rejects.toMatchObject({ biz: BizCode.CORRECTION_CHANGE_SET_INVALID });
    expect({ request: f.request, steps: f.steps }).toEqual(before);
    expect(f.writes.voidRequest).not.toHaveBeenCalled();
    expect(f.writes.createRequest).not.toHaveBeenCalled();
    expect(f.audit.logResubmit).not.toHaveBeenCalled();
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('步骤写入失败原样抛出，外层事务不能收到成功回执或成功审计', async () => {
    const f = fixture();
    const conflict = new Error('step conflict');
    f.tx.attendanceCorrectionStep.create.mockImplementationOnce(() => {
      throw conflict;
    });
    await expect(f.review()).rejects.toBe(conflict);
    expect(f.audit.logReview).not.toHaveBeenCalled();
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
  });

  it.each(['approve', 'return', 'reject'] as const)('旧单缺证不能 %s', async (action) => {
    const f = fixture();
    f.steps.length = 0;
    await expect(f.review(action)).rejects.toMatchObject(statusError);
    expect(f.writes.reviewRequest).not.toHaveBeenCalled();
    expect(f.writes.voidRequest).not.toHaveBeenCalled();
    expect(f.audit.logReview).not.toHaveBeenCalled();
  });

  it('同一队员换号不能自审，换版本也不能兼任两审', async () => {
    const f = fixture();
    await expect(
      f.review('approve', 0, { ...actor, memberId: 'original-member' }),
    ).rejects.toMatchObject(selfError);
    f.tx.attendanceCorrectionStep.findFirst.mockResolvedValueOnce({ requestVersion: 2 });
    await expect(f.review()).rejects.toMatchObject(selfError);
    expect(f.tx.attendanceCorrectionStep.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          activityId: 'activity',
          stageCode: 'final',
          OR: [{ actorMemberId: actor.memberId }, { actorUserId: actor.id }],
        },
      }),
    );
    expect(f.steps).toHaveLength(1);
    await f.review();
    await expect(
      f.review('approve', 1, { ...finalReviewer, memberId: 'original-member' }),
    ).rejects.toMatchObject(selfError);
    f.tx.attendanceCorrectionStep.findFirst.mockResolvedValueOnce({ requestVersion: 1 });
    await expect(
      f.review('approve', 1, { ...finalReviewer, memberId: actor.memberId }),
    ).rejects.toMatchObject(selfError);
    expect(f.steps).toHaveLength(2);
  });

  it('残留审核人与版本不能代替本次一审凭据，前驱错误也不能继续', async () => {
    const f = fixture();
    f.request.version = 1;
    f.request.reviewedByUserId = 'previous-user';
    f.request.reviewNote = '原意见';
    await expect(f.review('approve', 1)).rejects.toMatchObject(statusError);
    f.steps.push({
      ...f.steps[0],
      requestVersion: 1,
      previousVersion: 0,
      previousAction: 'return',
    });
    await expect(f.review('approve', 1)).rejects.toMatchObject(statusError);
    expect(f.writes.reviewRequest).not.toHaveBeenCalled();
  });

  it('拒绝跨版本审和锁后失权，重放也需复权', async () => {
    const f = fixture();
    await expect(f.review('approve', 1)).rejects.toMatchObject(statusError);
    const lost = new BizException(BizCode.RBAC_FORBIDDEN);
    f.access.authorizeReview.mockResolvedValueOnce(actor).mockRejectedValueOnce(lost);
    await expect(f.review()).rejects.toBe(lost);
    expect(f.steps).toHaveLength(1);
    await f.review();
    f.access.authorizeReview.mockRejectedValueOnce(lost);
    await expect(f.review()).rejects.toBe(lost);
    expect(f.audit.logReview).toHaveBeenCalledTimes(1);
  });

  it('未完结的原审核不新增步骤', async () => {
    const f = fixture();
    f.steps.length = 0;
    f.activity.statusCode = 'published';
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'approved', replayed: false });
    expect(f.tx.attendanceCorrectionStep.findMany).not.toHaveBeenCalled();
    expect(f.writes.reviewRequest).toHaveBeenCalledTimes(1);
    expect(f.steps).toHaveLength(0);
  });

  it('终审等锁后失权保留一审，同一版本由合资格的另一人办理，不能冒认旧人重放', async () => {
    const f = fixture();
    await f.review();
    const before = structuredClone({ request: f.request, steps: f.steps });
    const lost = new BizException(BizCode.RBAC_FORBIDDEN);
    f.access.authorizeReview.mockResolvedValueOnce(finalReviewer).mockRejectedValueOnce(lost);
    await expect(f.review('approve', 1, finalReviewer)).rejects.toBe(lost);
    expect({ request: f.request, steps: f.steps }).toEqual(before);
    expect(f.access.authorizeReview).toHaveBeenLastCalledWith(
      f.tx,
      finalReviewer,
      'activity',
      'base',
      'final',
    );
    expect(f.writes.reviewRequest).toHaveBeenCalledTimes(1);
    expect(f.audit.logReview).toHaveBeenCalledTimes(1);
    const substitute = { ...actor, id: 'replacement', memberId: 'replacement-member' };
    const decide = () => f.review('approve', 1, substitute);
    await expect(decide()).resolves.toMatchObject({ statusCode: 'approved', replayed: false });
    await expect(decide()).resolves.toMatchObject({ statusCode: 'approved', replayed: true });
    await expect(f.review('approve', 1, finalReviewer)).rejects.toMatchObject(statusError);
    expect(f.steps).toHaveLength(3);
    expect(f.steps[2]).toMatchObject({
      stageCode: 'final',
      previousVersion: 1,
      actorUserId: substitute.id,
      actorMemberId: substitute.memberId,
    });
    expect(f.audit.logReview).toHaveBeenCalledTimes(2);
    expect(f.writes.createApplication).not.toHaveBeenCalled();
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('核对既有批次期间失权，不返回成功重放，不改旧账或重发通知', async () => {
    const f = fixture(true);
    f.steps.length = 0;
    f.request.statusCode = 'applied';
    Object.assign(f.application, { statusCode: 'committed', batchStatus: 'committed' });
    const before = structuredClone({ request: f.request, application: f.application });
    const lost = new BizException(BizCode.RBAC_FORBIDDEN);
    f.ledger.commitBatchWithin.mockImplementationOnce(() => {
      f.access.authorizeCommit.mockRejectedValue(lost);
      return Promise.resolve({ replayed: true });
    });
    await expect(f.service.commit(apply, actor, meta, human)).rejects.toBe(lost);
    expect(f.access.authorizeCommit).toHaveBeenCalledTimes(2);
    expect(f.access.authorizeCommit).toHaveBeenLastCalledWith(f.tx, actor, 'activity', 'base');
    expect({ request: f.request, application: f.application }).toEqual(before);
    expect(f.steps).toEqual([]);
    expect(f.audit.logCommit).not.toHaveBeenCalled();
    expect(f.outbox.enqueueMany).not.toHaveBeenCalled();
  });

  it('旧历史可原样核对，但不能据此准备', async () => {
    const f = fixture();
    f.steps.length = 0;
    Object.assign(f.request, {
      statusCode: 'approved',
      reviewedByUserId: actor.id,
      reviewNote: '复核',
      version: 1,
    });
    await expect(f.review()).resolves.toMatchObject({ statusCode: 'approved', replayed: true });
    await expect(f.service.prepare(apply, actor, meta, human)).rejects.toMatchObject(applyError);
    expect(f.tx.correctionApplication.findFirst).not.toHaveBeenCalled();
    expect(f.writes.reviewRequest).not.toHaveBeenCalled();
    expect(f.audit.logReview).not.toHaveBeenCalled();
  });

  it('旧待提交单不得入账，只有已生效的原批次可核对回执', async () => {
    const f = fixture(true);
    f.steps.length = 0;
    f.request.statusCode = 'applying';
    const commit = () => f.service.commit(apply, actor, meta, human);
    await expect(commit()).rejects.toMatchObject(applyError);
    f.application.statusCode = 'committed';
    await expect(commit()).rejects.toMatchObject(applyError);
    f.request.statusCode = 'applied';
    await expect(commit()).rejects.toMatchObject(applyError);
    expect(f.ledger.commitBatchWithin).not.toHaveBeenCalled();
    f.application.batchStatus = 'committed';
    await expect(commit()).resolves.toMatchObject({
      correctionStatus: 'applied',
      applicationStatus: 'committed',
      replayed: true,
    });
    expect(f.ledger.commitBatchWithin).toHaveBeenCalledTimes(1);
    expect(f.audit.logCommit).not.toHaveBeenCalled();
  });
});
