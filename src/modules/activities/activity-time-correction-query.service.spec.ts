import { Role, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { PrismaService } from '../../database/prisma.service';
import type { ActivityTimeCorrectionAccessService } from './activity-time-correction-access.service';
import { ActivityTimeCorrectionQueryService } from './activity-time-correction-query.service';
import { reviewFingerprint } from './correction-steps';

const actor: CurrentUserPayload = {
  id: 'actor-one',
  username: 'actor-one',
  role: Role.USER,
  status: UserStatus.ACTIVE,
  memberId: 'member-one',
};

const at = new Date('2026-09-16T09:00:00.000Z');

function fixture() {
  const tx = {
    $queryRaw: jest.fn(),
    attendanceSettlementVersion: { findFirst: jest.fn() },
    participantServiceSegmentRevision: { findMany: jest.fn(), count: jest.fn() },
    participantTimeAllocationRevision: { findMany: jest.fn() },
    attendanceCorrectionStep: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn() },
    correctionApplication: { findFirst: jest.fn() },
    activityParticipationIdentity: { findFirst: jest.fn() },
    attendanceCorrectionRequest: {
      findMany: jest.fn(),
      count: jest.fn(),
      findFirst: jest.fn(),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => await callback(tx)),
  };
  const access = {
    authorizeListRead: jest.fn(),
    canReadTargetLabel: jest.fn(),
    authorizeRead: jest.fn(),
    authorizeSubmission: jest.fn(),
    authorizeReview: jest.fn(),
    authorizePrepare: jest.fn(),
  };
  return {
    tx,
    prisma,
    access,
    service: new ActivityTimeCorrectionQueryService(
      prisma as unknown as PrismaService,
      access as unknown as ActivityTimeCorrectionAccessService,
    ),
  };
}

describe('M28 effective correction sources', () => {
  const selection = {
    baseSettlementVersionId: 'posted-version',
    participationIdentityId: 'identity-one',
    page: 1,
    pageSize: 10,
  };
  const unavailable = new BizException(BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE);
  function ready() {
    const f = fixture();
    f.access.authorizeRead.mockResolvedValue(actor);
    f.access.authorizeSubmission.mockResolvedValue(actor);
    f.tx.attendanceSettlementVersion.findFirst.mockResolvedValue({
      version: 3,
      settlementRun: { currentPostedVersion: 3 },
    });
    f.tx.participantServiceSegmentRevision.findMany.mockResolvedValue([]);
    f.tx.participantServiceSegmentRevision.count.mockResolvedValue(0);
    return f;
  }
  it('reads the exact current version only after V3 qualification and rechecks before return', async () => {
    const f = ready();
    await expect(f.service.sources('activity-one', selection, actor)).resolves.toEqual({
      items: [],
      total: 0,
      page: 1,
      pageSize: 10,
    });
    expect(f.access.authorizeSubmission).toHaveBeenCalledWith(f.tx, actor, 'activity-one', 3);
    expect(f.access.authorizeSubmission).toHaveBeenCalledTimes(2);
    expect(f.access.authorizeRead).toHaveBeenCalledTimes(2);
    expect(f.tx.participantServiceSegmentRevision.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          participationIdentityId: 'identity-one',
          statusCode: 'committed',
          resultCode: 'valid',
          identity: { activityId: 'activity-one' },
        },
      }),
    );
  });
  it('rejects version drift including after the read', async () => {
    const f = ready();
    f.tx.attendanceSettlementVersion.findFirst
      .mockResolvedValueOnce({ version: 3, settlementRun: { currentPostedVersion: 3 } })
      .mockResolvedValueOnce({ version: 3, settlementRun: { currentPostedVersion: 4 } });
    await expect(f.service.sources('activity-one', selection, actor)).rejects.toBeInstanceOf(
      BizException,
    );
  });
  it('the read grant alone or a reviewer losing permission cannot see allocation evidence', async () => {
    const f = ready();
    f.access.authorizeSubmission.mockRejectedValue(unavailable);
    f.access.authorizeReview.mockResolvedValueOnce(actor).mockRejectedValue(unavailable);
    await expect(f.service.sources('activity-one', selection, actor)).rejects.toBe(unavailable);
    expect(f.access.authorizeReview).toHaveBeenCalledWith(
      f.tx,
      actor,
      'activity-one',
      'posted-version',
    );
    f.tx.participantServiceSegmentRevision.findMany.mockClear();
    await expect(f.service.sources('activity-one', selection, actor)).rejects.toBe(unavailable);
    expect(f.tx.participantServiceSegmentRevision.findMany).not.toHaveBeenCalled();
  });
  it('does not silently omit a committed segment with no matched allocation', async () => {
    const f = ready();
    f.tx.participantServiceSegmentRevision.findMany.mockResolvedValue([
      {
        id: 'seg-a',
        revision: 2,
        segmentKey: '0001',
        checkInAt: at,
        checkOutAt: new Date(at.getTime() + 60000),
      },
    ]);
    f.tx.participantServiceSegmentRevision.count.mockResolvedValue(1);
    f.tx.$queryRaw.mockResolvedValue([]);
    f.tx.participantTimeAllocationRevision.findMany.mockResolvedValue([]);
    await expect(f.service.sources('activity-one', selection, actor)).rejects.toBeInstanceOf(
      BizException,
    );
  });
});

describe('D7-2 Human fact-correction query boundary', () => {
  it('lists an owner-visible activity with two bounded reads and a post-read qualification check', async () => {
    const f = fixture();
    f.access.authorizeListRead.mockResolvedValue({ actor, baseSettlementVersionId: null });
    f.tx.attendanceCorrectionRequest.findMany.mockResolvedValue([
      {
        id: 'request-one',
        version: 4,
        baseSettlementVersionId: 'base-one',
        statusCode: 'approved',
        submittedAt: at,
        reviewedAt: null,
      },
      {
        id: 'request-two',
        version: 2,
        baseSettlementVersionId: 'base-two',
        statusCode: 'returned',
        submittedAt: at,
        reviewedAt: at,
      },
    ]);
    f.tx.attendanceCorrectionRequest.count.mockResolvedValue(2);

    await expect(f.service.list('activity-one', { page: 1, pageSize: 20 }, actor)).resolves.toEqual(
      {
        items: [
          {
            requestId: 'request-one',
            requestVersion: 4,
            baseSettlementVersionId: 'base-one',
            statusCode: 'approved',
            submittedAt: at.toISOString(),
            reviewedAt: null,
          },
          {
            requestId: 'request-two',
            requestVersion: 2,
            baseSettlementVersionId: 'base-two',
            statusCode: 'returned',
            submittedAt: at.toISOString(),
            reviewedAt: at.toISOString(),
          },
        ],
        total: 2,
        page: 1,
        pageSize: 20,
      },
    );
    expect(f.tx.attendanceCorrectionRequest.findMany).toHaveBeenCalledTimes(1);
    expect(f.tx.attendanceCorrectionRequest.count).toHaveBeenCalledTimes(1);
    expect(f.access.authorizeListRead).toHaveBeenCalledTimes(2);
    expect(f.tx.attendanceCorrectionRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { activityId: 'activity-one' },
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip: 0,
        take: 20,
      }),
    );
  });

  it('filters a reviewer list to the exact base supplied to the existing read authority', async () => {
    const f = fixture();
    f.access.authorizeListRead.mockResolvedValue({ actor, baseSettlementVersionId: 'base-one' });
    f.tx.attendanceCorrectionRequest.findMany.mockResolvedValue([]);
    f.tx.attendanceCorrectionRequest.count.mockResolvedValue(0);

    await f.service.list(
      'activity-one',
      { baseSettlementVersionId: 'base-one', page: 1, pageSize: 20 },
      actor,
    );

    expect(f.tx.attendanceCorrectionRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { activityId: 'activity-one', baseSettlementVersionId: 'base-one' },
      }),
    );
    expect(f.access.authorizeListRead).toHaveBeenNthCalledWith(
      1,
      f.tx,
      actor,
      'activity-one',
      'base-one',
    );
  });

  it('returns only the immutable summary when a readable request is no longer sensitive to the caller', async () => {
    const f = fixture();
    f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
      id: 'request-one',
      version: 2,
      baseSettlementVersionId: 'base-one',
      statusCode: 'returned',
      activity: { statusCode: 'published' },
      submittedAt: at,
      reviewedAt: at,
      submittedByUserId: actor.id,
      requestTypeCode: 'time',
      requestedChangeJson: {
        schemaVersion: 2,
        results: [],
        segments: [],
        timeCorrection: {
          baseSettlementVersionId: 'base-one',
          baseTimeLedgerHash: 'a'.repeat(64),
          reason: '更正时间事实',
          items: [{ rootEntryId: 'root-entry', recognizedSeconds: 0 }],
        },
      },
      reason: '保留的敏感原因',
      attachmentIds: ['attachment-one'],
      reviewNote: '保留的审核说明',
      resubmittedFromRequestId: null,
      resubmittedSuccessor: { id: 'successor-one' },
      applications: [
        {
          timeSourceProof: {
            id: 'proof-one',
            sourceSetHash: 'a'.repeat(64),
            expectedSegmentCount: 1,
          },
        },
      ],
    });
    f.access.authorizeRead.mockResolvedValue(actor);
    f.access.authorizeSubmission.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
    f.access.authorizeReview.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));

    await expect(
      f.service.detail('activity-one', 'request-one', { page: 1, pageSize: 20 }, actor),
    ).resolves.toEqual({
      requestId: 'request-one',
      requestVersion: 2,
      baseSettlementVersionId: 'base-one',
      statusCode: 'returned',
      viewerAction: null,
      submittedAt: at.toISOString(),
      reviewedAt: at.toISOString(),
      requestTypeCode: 'time',
      requestedChangeJson: null,
      reason: null,
      attachmentIds: null,
      reviewNote: null,
      resubmittedFromRequestId: null,
      resubmittedSuccessorRequestId: 'successor-one',
      sourceProofHash: 'a'.repeat(64),
      evidenceStatusCode: 'frozen',
      sourcePage: null,
    });
    expect(f.access.authorizeRead).toHaveBeenCalledTimes(2);
    expect(f.access.authorizeSubmission).toHaveBeenCalledWith(f.tx, actor, 'activity-one', 2);
  });

  it('returns only one bounded source-proof page to a currently qualified requester', async () => {
    const f = fixture();
    f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
      id: 'request-one',
      version: 2,
      baseSettlementVersionId: 'base-one',
      statusCode: 'approved',
      activity: { statusCode: 'published' },
      submittedAt: at,
      reviewedAt: null,
      submittedByUserId: actor.id,
      requestTypeCode: 'time',
      requestedChangeJson: {
        schemaVersion: 2,
        results: [],
        segments: [],
        timeCorrection: {
          baseSettlementVersionId: 'base-one',
          baseTimeLedgerHash: 'a'.repeat(64),
          reason: '更正时间事实',
          items: [{ rootEntryId: 'root-entry', recognizedSeconds: 0 }],
        },
      },
      reason: '更正时间事实',
      attachmentIds: [],
      reviewNote: null,
      resubmittedFromRequestId: null,
      resubmittedSuccessor: null,
      applications: [
        {
          timeSourceProof: {
            id: 'proof-one',
            sourceSetHash: 'b'.repeat(64),
            expectedSegmentCount: 2,
          },
        },
      ],
    });
    f.access.authorizeRead.mockResolvedValue(actor);
    f.access.authorizeSubmission.mockResolvedValue(actor);
    f.tx.$queryRaw.mockResolvedValue([{ source: { participationIdentityId: 'identity-b' } }]);

    const detail = await f.service.detail(
      'activity-one',
      'request-one',
      { page: 2, pageSize: 1 },
      actor,
    );
    expect(detail.requestedChangeJson).toMatchObject({ schemaVersion: 2 });
    expect(detail.evidenceStatusCode).toBe('frozen');
    expect(detail.sourcePage).toEqual({
      items: [{ participationIdentityId: 'identity-b' }],
      total: 2,
      page: 2,
      pageSize: 1,
    });
    expect(f.access.authorizeReview).not.toHaveBeenCalled();
    expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);
  });
});

describe('time correction action for this viewer', () => {
  it.each(['调离', '换绑'] as const)(
    '读取完结更正证明期间%s，仍有摘要权也不能带出原文或办理入口',
    async (change) => {
      const f = fixture();
      f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
        id: 'request',
        activityId: 'activity',
        version: 3,
        baseSettlementVersionId: 'base',
        activity: { statusCode: 'completed' },
        statusCode: 'applied',
        submittedByUserId: 'other',
        submittedAt: at,
        reviewedAt: at,
        reviewNote: '核准',
        reason: '原始说明',
        requestedChangeJson: { schemaVersion: 3 },
        requestTypeCode: 'time',
        attachmentIds: ['evidence'],
        applications: [
          {
            timeSourceProof: {
              id: 'proof',
              sourceSetHash: 'a'.repeat(64),
              expectedSegmentCount: 1,
            },
          },
        ],
      });
      f.access.authorizeRead.mockResolvedValue(actor);
      f.access.authorizeReview.mockResolvedValue(actor);
      f.tx.$queryRaw.mockImplementationOnce(() => {
        if (change === '调离')
          f.access.authorizeReview.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
        else f.access.authorizeRead.mockResolvedValue({ ...actor, memberId: 'replacement-member' });
        return Promise.resolve([{ source: { participationIdentityId: 'identity' } }]);
      });
      const result = await f.service.detail(
        'activity',
        'request',
        { page: 1, pageSize: 10 },
        actor,
      );
      expect(f.tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(f.access.authorizeReview).toHaveBeenLastCalledWith(f.tx, actor, 'activity', 'base');
      expect(result).toMatchObject({
        statusCode: 'applied',
        viewerAction: null,
        sourcePage: null,
        requestedChangeJson: null,
        reason: null,
        reviewNote: null,
        attachmentIds: null,
      });
    },
  );

  it('只向当前阶段的审核员提示办理，换绑或失权后不再显示动作和受限内容', async () => {
    const f = fixture();
    const source = {
      activityId: 'activity',
      settlementRunId: 'run',
      baseSettlementVersionId: 'base',
      baseClosureRevision: 1,
    };
    const submit = {
      ...source,
      correctionRequestId: 'request',
      actorUserId: 'author',
      actorMemberId: 'original',
      requestVersion: 0,
      previousVersion: null,
      previousAction: null,
      stageCode: 'submit',
      actionCode: 'submit',
      note: null,
      operationHash: 'input',
    };
    const first = {
      ...source,
      correctionRequestId: 'request',
      actorUserId: 'first',
      actorMemberId: 'first-member',
      requestVersion: 1,
      previousVersion: 0,
      previousAction: 'submit',
      stageCode: 'first',
      actionCode: 'approve',
      note: '一审意见',
      operationHash: reviewFingerprint('first', 'activity', 'request', 0, 'approve', '一审意见'),
    };
    f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
      ...source,
      id: 'request',
      version: 1,
      requestHash: 'input',
      activity: { statusCode: 'completed' },
      statusCode: 'pending',
      submittedAt: at,
      reviewedAt: at,
      submittedByUserId: 'author',
      reviewedByUserId: 'first',
      reviewNote: first.note,
      applications: [],
      reason: '需要核实',
      requestTypeCode: 'time',
      requestedChangeJson: { schemaVersion: 3 },
      attachmentIds: [],
      resubmittedSuccessor: null,
    });
    f.tx.attendanceCorrectionStep.findMany.mockResolvedValue([submit, first]);
    f.access.authorizeRead.mockResolvedValue(actor);
    f.access.authorizeReview.mockResolvedValue(actor);
    const detail = () => f.service.detail('activity', 'request', { page: 1, pageSize: 20 }, actor);
    const next = await detail();
    expect(next).toMatchObject({ statusCode: 'pending', viewerAction: 'review', reviewNote: null });
    expect(next).not.toHaveProperty('reviewedByUserId');
    expect(f.access.authorizeReview).toHaveBeenLastCalledWith(
      f.tx,
      actor,
      'activity',
      'base',
      'final',
    );
    f.access.authorizeRead.mockResolvedValue({ ...actor, memberId: first.actorMemberId });
    await expect(detail()).resolves.toMatchObject({ viewerAction: null });
    f.access.authorizeRead.mockResolvedValue({ ...actor, id: 'author', memberId: 'rebound' });
    f.access.authorizeReview.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
    await expect(detail()).resolves.toMatchObject({
      viewerAction: null,
      requestedChangeJson: null,
      reason: null,
      reviewNote: null,
    });
    expect(f.access.authorizeSubmission).not.toHaveBeenCalled();
  });

  it.each([
    [true, true],
    [true, false],
    [false, false],
  ])(
    'limits the target label to an authorized reviewer with continuous attendance access %s/%s',
    async (start, end) => {
      const f = fixture();
      f.access.authorizeRead.mockResolvedValue(actor);
      f.access.authorizeReview.mockResolvedValue(actor);
      f.access.canReadTargetLabel.mockResolvedValueOnce(start).mockResolvedValue(end);
      f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
        id: 'request',
        version: 1,
        activityId: 'activity',
        statusCode: 'pending',
        activity: { statusCode: 'published' },
        submittedByUserId: 'other',
        submittedAt: at,
        reviewedAt: null,
        baseSettlementVersionId: 'base',
        participationIdentityId: 'identity',
        requestTypeCode: 'time',
        requestedChangeJson: { schemaVersion: 3 },
        applications: [],
        attachmentIds: [],
        resubmittedSuccessor: null,
      });
      f.tx.activityParticipationIdentity.findFirst.mockResolvedValue({
        member: { memberNo: 'TEST', realName: '甲', nickname: null },
        sessionId: 'primary-session-76543210',
      });
      const result = await f.service.detail(
        'activity',
        'request',
        { page: 1, pageSize: 10 },
        actor,
      );
      if (start && end)
        expect(result).toHaveProperty('reviewTargetLabel', 'TEST · 甲 · 场次尾号 76543210');
      else expect(result).not.toHaveProperty('reviewTargetLabel');
      if (start)
        expect(f.tx.activityParticipationIdentity.findFirst).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              id: 'identity',
              activityId: 'activity',
              settlementResultRevisions: { some: { settlementVersionId: 'base' } },
            },
            select: {
              member: { select: { memberNo: true, realName: true, nickname: true } },
              sessionId: true,
            },
          }),
        );
      else expect(f.tx.activityParticipationIdentity.findFirst).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['pending', 'author', null],
    ['pending', 'summary', null],
    ['pending', 'reviewer', 'review'],
    ['returned', 'author', 'resubmit'],
    ['returned', 'reviewer', null],
    ['approved', 'author', null],
    ['approved', 'reviewer', 'prepare'],
    ['applying', 'otherReviewer', null],
    ['applying', 'reviewer', 'resume'],
    ['applied', 'reviewer', null],
  ] as const)('projects %s for %s without actor identifiers', async (stage, who, action) => {
    const f = fixture();
    const request = {
      id: 'request-one',
      version: 3,
      baseSettlementVersionId: 'base-one',
      statusCode: stage,
      activity: { statusCode: 'published' },
      submittedAt: at,
      reviewedAt: null,
      requestTypeCode: 'time',
      submittedByUserId: who === 'author' ? actor.id : 'other-user',
      requestedChangeJson: {
        schemaVersion: 2,
        results: [],
        segments: [],
        timeCorrection: {
          baseSettlementVersionId: 'base-one',
          baseTimeLedgerHash: 'a'.repeat(64),
          reason: '更正说明',
          items: [{ rootEntryId: 'root-entry', recognizedSeconds: 3540 }],
        },
      },
      reason: '更正',
      attachmentIds: [],
      reviewNote: null,
      resubmittedFromRequestId: null,
      resubmittedSuccessor: null,
      applications: [],
    };
    f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue(request);
    f.access.authorizeRead.mockResolvedValue(actor);
    f.access.authorizeSubmission.mockResolvedValue(actor);
    if (who === 'author' || who === 'summary') {
      f.access.authorizePrepare.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
      f.access.authorizeReview.mockRejectedValue(new BizException(BizCode.RBAC_FORBIDDEN));
    } else {
      f.access.authorizeReview.mockResolvedValue(actor);
      f.access.authorizePrepare.mockResolvedValue(actor);
    }
    f.tx.correctionApplication.findFirst.mockResolvedValue({
      newPostingBatch: { preparedByUserId: who === 'otherReviewer' ? 'prior-actor' : actor.id },
    });
    const answer = await f.service.detail(
      'activity-one',
      'request-one',
      { page: 1, pageSize: 20 },
      actor,
    );
    expect(answer).toHaveProperty('viewerAction', action);
    expect(answer).not.toHaveProperty('submittedByUserId');
    expect(answer).not.toHaveProperty('preparedByUserId');
    expect(f.access.authorizeRead).toHaveBeenCalledTimes(2);
    if (who === 'summary') expect(answer.requestedChangeJson).toBeNull();
    if (action !== null) {
      f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
        ...request,
        activity: { statusCode: 'completed' },
      });
      const completed = await f.service.detail(
        'activity-one',
        'request-one',
        { page: 1, pageSize: 20 },
        actor,
      );
      // 缺少当时队员凭据的旧单可追溯，不能替它补认审核或发起人身份。
      expect(completed).toEqual({
        ...answer,
        viewerAction: null,
      });
    }
    if (stage === 'returned' && who === 'author') {
      f.tx.attendanceCorrectionRequest.findFirst.mockResolvedValue({
        ...request,
        resubmittedSuccessor: { id: 'subsequent' },
      });
      const old = await f.service.detail(
        'activity-one',
        'request-one',
        { page: 1, pageSize: 20 },
        actor,
      );
      expect(old).toHaveProperty('viewerAction', null);
    }
  });
});
