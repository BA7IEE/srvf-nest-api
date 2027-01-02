import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Prisma, Role } from '@prisma/client';
import request from 'supertest';

import type { AppSettlementDraftConfirmationDto } from '../../src/modules/activities/dto/app/app-settlement-workbench.dto';
import { ordinaryWithdrawalQuery } from '../../src/modules/activities/settlement-withdrawal';
import { SettlementReviewAuditRecorder } from '../../src/modules/activities/settlement-review-audit-recorder';
import { LedgerPreparationService } from '../../src/modules/activities/ledger-preparation.service';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import { SettlementSubmitAuditRecorder } from '../../src/modules/activities/settlement-submit-audit-recorder';
import { SettlementSubmitService } from '../../src/modules/activities/settlement-submit.service';
import { PrismaService } from '../../src/database/prisma.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { ActivityResponsibilityGrantProjector } from '../../src/modules/activities/activity-responsibility-grant-projector';
import { waitFor } from '../helpers/wait-for';
import { createTestApp } from '../setup/test-app';
import {
  designateReviewDepartment,
  enrollReviewer,
  grantReview,
} from './ordinary-settlement-review.setup';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';

// ===== 第 2 批第 ⑨a 刀：负责人结算工作台 =====
//
// 这份 spec 的红集按不变量拆开：每次变异只应打红自己的集合。尤其 PATCH 的
// `SettlementVersion` 写计数是 transaction client 上的运行时 spy，不以「字段没变」
// 这种易随实现漂移的行为断言代替结构判据。

const SESSION_START = new Date('2020-03-01T00:00:00.000Z');
const SESSION_END = new Date('2020-03-01T04:00:00.000Z');
const SETTLEMENT_DRAFT_UPDATE_EXPECTED_DRAFT_VERSION_MISMATCH = 20119;
const SETTLEMENT_DRAFT_UPDATE_RUN_STATUS_INVALID = 20128;

interface FixtureParticipant {
  identityId: string;
  memberId: string;
  sessionId: string;
  memberNo: string;
}

interface SettlementFixture {
  activityId: string;
  draftVersionId: string;
  draftVersion: number;
  evidenceSealId: string;
  participants: FixtureParticipant[];
  submittedVersionId: string | null;
}

const SETTLEMENT_VERSION_WRITE_METHODS = new Set([
  'create',
  'createMany',
  'delete',
  'deleteMany',
  'update',
  'updateMany',
  'upsert',
]);

function observeSettlementVersionWrites(
  tx: Prisma.TransactionClient,
  onWrite: () => void,
): Prisma.TransactionClient {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property === 'attendanceSettlementVersion') {
        return new Proxy(target.attendanceSettlementVersion, {
          get(delegate, method, delegateReceiver) {
            const value = Reflect.get(delegate, method, delegateReceiver);
            if (typeof method === 'string' && SETTLEMENT_VERSION_WRITE_METHODS.has(method)) {
              return (...args: unknown[]) => {
                onWrite();
                return Reflect.apply(value as (...callArgs: unknown[]) => unknown, delegate, args);
              };
            }
            return typeof value === 'function' ? value.bind(delegate) : value;
          },
        });
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('第 2 批第 ⑨a 刀 —— App 负责人结算工作台', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reviewDepartmentId: string;
  let organizationId: string;
  let actorAuthHeader: string;
  let actorUserId: string;
  let actorMemberId: string;
  let sequence = 0;

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    reviewDepartmentId = await designateReviewDepartment(app);

    const organization = await prisma.organization.create({
      data: { name: '第 ⑨a 刀结算工作台组织', nodeTypeCode: 'activity-batch2-9a-team' },
      select: { id: true },
    });
    organizationId = organization.id;

    const actor = await createTestUser(app, {
      username: 'activity-batch2-9a-owner',
      role: Role.SUPER_ADMIN,
    });
    const actorMember = await prisma.member.create({
      data: {
        memberNo: 'activity-batch2-9a-owner-member',
        ...memberIdentityData('第 ⑨a 刀负责人'),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({ where: { id: actor.id }, data: { memberId: actorMember.id } });
    actorUserId = actor.id;
    actorMemberId = actorMember.id;
    actorAuthHeader = (await loginAs(app, actor.username)).authHeader;
  });

  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    await app.close();
  });

  async function createSettlementFixture(
    options: {
      runStatus?: string;
      widePunchWindow?: boolean;
      overnight?: boolean;
      submittedStatus?: 'submitted' | 'returned';
      participants?: ReadonlyArray<{
        sessionKey: string;
        resultCode: string;
        memberNo: string;
        realName: string;
        recognizedServiceHours?: number;
        recognizedContributionPoints?: number;
      }>;
    } = {},
  ): Promise<SettlementFixture> {
    sequence += 1;
    const tag = `batch2-9a-${sequence}`;
    const participants = options.participants ?? [
      {
        sessionKey: 's1',
        resultCode: 'present',
        memberNo: `${tag}-member-1`,
        ...memberIdentityData(`${tag} 队员一`),
      },
    ];

    const start = options.overnight ? new Date('2020-03-01T11:00:00Z') : SESSION_START;
    const end = options.overnight ? new Date('2020-03-01T18:00:00Z') : SESSION_END;
    const deadline = new Date(end.getTime() + 4 * 3600_000);
    const activity = await prisma.activity.create({
      data: {
        title: `第 ⑨a 刀结算活动 ${sequence}`,
        activityTypeCode: `${tag}-type`,
        organizationId,
        startAt: start,
        endAt: end,
        location: '深圳',
        statusCode: 'published',
      },
      select: { id: true },
    });

    const sessions = new Map<string, string>();
    for (const participant of participants) {
      if (sessions.has(participant.sessionKey)) continue;
      const session = await prisma.activitySession.create({
        data: {
          activityId: activity.id,
          code: `${tag}-${participant.sessionKey}`,
          name: `${tag} ${participant.sessionKey}`,
          startAt: start,
          endAt: end,
          locationText: '深圳',
          checkInOpenAt: new Date(start.getTime() - 3600_000),
          checkInCloseAt: options.widePunchWindow ? end : new Date(start.getTime() + 3600_000),
          checkOutOpenAt: options.widePunchWindow
            ? start
            : new Date(start.getTime() + 2 * 3600_000),
          checkOutCloseAt: deadline,
          locationRequired: false,
          locationPolicySourceCode: 'session',
          statusCode: 'scheduled',
          sortOrder: sessions.size,
        },
        select: { id: true },
      });
      sessions.set(participant.sessionKey, session.id);
    }

    const seal = await prisma.evidenceSeal.create({
      data: {
        activityId: activity.id,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: deadline,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: participants.length,
        populationCountBySession: {},
        contentHash: `${tag}-seal`,
        statusCode: 'active',
        sealedByUserId: actorUserId,
        sealedAt: new Date(deadline.getTime() + 3600_000),
      },
      select: { id: true },
    });

    const run = await prisma.attendanceSettlementRun.create({
      data: {
        activityId: activity.id,
        statusCode: options.runStatus ?? 'drafting',
        currentDraftVersion: 1,
        currentSubmittedVersion: options.submittedStatus === undefined ? null : 2,
      },
      select: { id: true },
    });
    const draft = await prisma.attendanceSettlementVersion.create({
      data: {
        settlementRunId: run.id,
        version: 1,
        evidenceSealId: seal.id,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        contentHash: `${tag}-draft`,
        personCount: participants.length,
        sessionParticipationCount: participants.length,
        serviceSegmentCount: 0,
        createdByUserId: actorUserId,
        statusCode: 'draft',
      },
      select: { id: true, version: true },
    });

    const fixtureParticipants: FixtureParticipant[] = [];
    for (const participant of participants) {
      const member = await prisma.member.create({
        data: {
          memberNo: participant.memberNo,
          ...memberIdentityData(participant.realName),
          gradeCode: 'level-2',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      });
      const registration = await prisma.activityRegistration.create({
        data: { activityId: activity.id, memberId: member.id, statusCode: 'approved' },
        select: { id: true },
      });
      const identity = await prisma.activityParticipationIdentity.create({
        data: {
          activityId: activity.id,
          sessionId: sessions.get(participant.sessionKey)!,
          registrationId: registration.id,
          memberId: member.id,
          currentStatusCode: 'pass',
          populationIncluded: true,
        },
        select: { id: true },
      });
      const recognizedServiceHours = participant.recognizedServiceHours ?? 2;
      const recognizedContributionPoints = participant.recognizedContributionPoints ?? 3;
      await prisma.participantSettlementResultRevision.create({
        data: {
          settlementVersionId: draft.id,
          participationIdentityId: identity.id,
          revision: 1,
          resultCode: participant.resultCode,
          recognizedServiceHours,
          recognizedContributionPoints,
          calculatedServiceHours: recognizedServiceHours,
          calculatedContributionPoints: recognizedContributionPoints,
          statusCode: 'draft',
        },
      });
      fixtureParticipants.push({
        identityId: identity.id,
        memberId: member.id,
        sessionId: sessions.get(participant.sessionKey)!,
        memberNo: participant.memberNo,
      });
    }

    const submitted =
      options.submittedStatus === undefined
        ? null
        : await prisma.attendanceSettlementVersion.create({
            data: {
              settlementRunId: run.id,
              version: 2,
              evidenceSealId: seal.id,
              evidenceRevision: 0,
              populationRevision: 0,
              workflowRevision: 0,
              contentHash: `${tag}-submitted`,
              personCount: participants.length,
              sessionParticipationCount: participants.length,
              serviceSegmentCount: 0,
              createdByUserId: actorUserId,
              submittedAt: new Date('2020-03-01T09:30:00.000Z'),
              statusCode: options.submittedStatus,
              returnFromStage: options.submittedStatus === 'returned' ? 'first' : null,
              returnReason: options.submittedStatus === 'returned' ? '请补正明细' : null,
            },
            select: { id: true },
          });

    return {
      activityId: activity.id,
      draftVersionId: draft.id,
      draftVersion: draft.version,
      evidenceSealId: seal.id,
      participants: fixtureParticipants,
      submittedVersionId: submitted?.id ?? null,
    };
  }

  async function countSettlementVersionWrites<T>(
    operation: () => Promise<T>,
  ): Promise<{ result: T; writes: number }> {
    type TransactionInvoker = <Result>(
      callback: (tx: Prisma.TransactionClient) => Promise<Result>,
      options?: unknown,
    ) => Promise<Result>;
    const holder = prisma as unknown as { $transaction: TransactionInvoker };
    const original = holder.$transaction;
    const invokeOriginal = original.bind(prisma);
    let writes = 0;
    holder.$transaction = async <Result>(
      callback: (tx: Prisma.TransactionClient) => Promise<Result>,
      options?: unknown,
    ): Promise<Result> =>
      await invokeOriginal(
        async (tx) => callback(observeSettlementVersionWrites(tx, () => (writes += 1))),
        options,
      );
    try {
      return { result: await operation(), writes };
    } finally {
      holder.$transaction = original;
    }
  }

  function patchDraftItem(
    fixture: SettlementFixture,
    identityId: string,
    expectedDraftVersion = fixture.draftVersion,
    overrides: {
      recognizedServiceHours?: number;
      recognizedContributionPoints?: number;
      resultCode?: string;
      reason?: string;
    } = {},
  ) {
    return request(httpServer(app))
      .patch(
        `/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/items/${identityId}`,
      )
      .set('Authorization', actorAuthHeader)
      .send({
        expectedDraftVersion,
        resultCode: 'present',
        recognizedServiceHours: 1,
        recognizedContributionPoints: 2,
        reason: '负责人核对后的调整',
        ...overrides,
      });
  }

  async function addHoursEvidence(
    fixture: SettlementFixture,
    spans: readonly [string, string][],
    participant = 0,
  ): Promise<void> {
    const person = fixture.participants[participant];
    await prisma.attendancePunchEvent.createMany({
      data: spans.flatMap(([start, end], index) =>
        (
          [
            ['check_in', start],
            ['check_out', end],
          ] as const
        ).map(([eventTypeCode, time]) => ({
          activityId: fixture.activityId,
          sessionId: person.sessionId,
          participationIdentityId: person.identityId,
          memberId: person.memberId,
          eventTypeCode,
          sourceCode: 'staff_scan',
          occurredAt: new Date(`2020-03-01T${time}Z`),
          receivedAt: new Date(`2020-03-01T${time}Z`),
          operatorUserId: actorUserId,
          eventKey: `${fixture.activityId}:${person.identityId}:${index}:${eventTypeCode}`,
          requestHash: `${fixture.activityId}:${person.identityId}:${index}:${eventTypeCode}`,
          evidenceRevision: 0,
        })),
      ),
    });
  }

  async function appointSubmitter(activityId: string) {
    return prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: actorMemberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: actorUserId,
        source: 'publish',
      },
    });
  }

  async function hoursWriteState(fixture: SettlementFixture) {
    return {
      results: await prisma.participantSettlementResultRevision.findMany({
        where: { settlementVersionId: fixture.draftVersionId },
        orderBy: { id: 'asc' },
      }),
      version: await prisma.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id: fixture.draftVersionId },
      }),
      events: await prisma.attendancePunchEvent.findMany({
        where: { activityId: fixture.activityId },
        orderBy: { id: 'asc' },
      }),
      auditCount: await prisma.auditLog.count(),
      outboxCount: await prisma.notificationOutboxIntent.count(),
    };
  }

  it.each([
    ['absent', 1, 0],
    ['absent', 0, 1],
    ['leave', 1, 0],
    ['exempt', 0, 1],
  ] as const)(
    'AUD-0076 %s 携带时长 %s 或贡献 %s 时拒绝且草稿原样',
    async (resultCode, recognizedServiceHours, recognizedContributionPoints) => {
      const fixture = await createSettlementFixture({ widePunchWindow: true });
      await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
      const before = await hoursWriteState(fixture);
      const response = await patchDraftItem(
        fixture,
        fixture.participants[0].identityId,
        fixture.draftVersion,
        {
          resultCode,
          recognizedServiceHours,
          recognizedContributionPoints,
        },
      );
      expect({
        status: response.status,
        code: response.body.code,
        stateUnchanged: JSON.stringify(await hoursWriteState(fixture)) === JSON.stringify(before),
      }).toEqual({ status: 400, code: BizCode.BAD_REQUEST.code, stateUnchanged: true });
    },
  );

  it('批量认定在同一草稿内逐人检查，后面的错误也会撤销前一项的写入', async () => {
    const fixture = await createSettlementFixture({
      widePunchWindow: true,
      participants: ['一', '二', '三'].map((suffix) => ({
        sessionKey: 's1',
        resultCode: 'present',
        memberNo: `batch-hours-${suffix}`,
        realName: `合成队员${suffix}`,
      })),
    });
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']], 1);
    const { activityTypeCode } = await prisma.activity.findUniqueOrThrow({
      where: { id: fixture.activityId },
    });
    await prisma.contributionRule.create({
      data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 1, status: 'ACTIVE' },
    });
    const [first, second, third] = fixture.participants.map(({ identityId }) => ({
      identityId,
      resultCode: 'present',
      recognizedServiceHours: 2,
      recognizedContributionPoints: 1,
    }));
    const send = (
      items: unknown[],
      expectedDraftVersion = fixture.draftVersion,
      reason = '纸质资料已核实',
    ) =>
      request(httpServer(app))
        .patch(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/items`)
        .set('Authorization', actorAuthHeader)
        .send({ expectedDraftVersion, reason, items });
    const before = await hoursWriteState(fixture);
    const bad = await send([
      second,
      { ...first, recognizedServiceHours: 2.01 },
      { ...third, resultCode: 'absent' },
    ]);
    expect(bad.body.code).toBe(BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN.code);
    expect(bad.body.message).toContain('第2项');
    expect(bad.body.message).toContain('第3项');
    expect((await send([first, first])).body.message).toContain('第2项');
    expect((await send([first], fixture.draftVersion + 1)).body.code).toBe(
      SETTLEMENT_DRAFT_UPDATE_EXPECTED_DRAFT_VERSION_MISMATCH,
    );
    await send([first], fixture.draftVersion, '  ').expect(400);
    await send([{ ...first, recognizedServiceHours: null }]).expect(400);
    await send([{ ...first, recognizedContributionPoints: false }]).expect(400);
    await send([]).expect(400);
    await send([[]]).expect(400);
    expect(await hoursWriteState(fixture)).toEqual(before);
    for (const resultCode of ['absent', 'leave']) {
      const conflict = await send([
        first,
        { ...second, resultCode, recognizedServiceHours: 0, recognizedContributionPoints: 0 },
      ]);
      expect(conflict.status).toBe(400);
      expect(conflict.body.message).toContain('第2项');
      expect(conflict.body.message).toContain('更正打卡');
      expect(await hoursWriteState(fixture)).toEqual(before);
    }
    const good = await send([
      first,
      second,
      {
        ...third,
        resultCode: 'absent',
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
      },
    ]).expect(200);
    expect(good.body.data.items).toMatchObject([
      first,
      second,
      {
        identityId: third.identityId,
        resultCode: 'absent',
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
      },
    ]);
    expect(
      (await hoursWriteState(fixture)).results.every(
        (r) => r.adjustmentReason === '纸质资料已核实',
      ),
    ).toBe(true);
  });

  it('AUD-0076 App 送审拒绝已存在的非出席非零草稿，返回针对性提示', async () => {
    const fixture = await createSettlementFixture();
    await prisma.participantSettlementResultRevision.updateMany({
      where: { settlementVersionId: fixture.draftVersionId },
      data: { resultCode: 'leave' },
    });
    await appointSubmitter(fixture.activityId);
    const before = await hoursWriteState(fixture);
    const response = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/submit`)
      .set('Authorization', actorAuthHeader)
      .send({
        operationKey: `aud0076-submit-${fixture.activityId}`,
        expectedDraftVersion: fixture.draftVersion,
        evidenceSealId: before.version.evidenceSealId,
        confirmation: true,
      });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: BizCode.SETTLEMENT_RESULT_TOTALS_INCONSISTENT.code,
      message: expect.stringContaining('非出席'),
    });
    expect(await hoursWriteState(fixture)).toEqual(before);
    expect(
      await prisma.attendanceSettlementVersion.count({
        where: { settlementRun: { activityId: fixture.activityId } },
      }),
    ).toBe(1);
  });

  it('跨夜实际到离是唯一时长来源，第二人填错时整批回滚，重读不采信请求分数', async () => {
    const fixture = await createSettlementFixture({
      widePunchWindow: true,
      overnight: true,
      participants: [7, 5, 4, 0].map((hours, i) => ({
        sessionKey: 's1',
        resultCode: hours ? 'present' : 'leave',
        memberNo: 'night-facts-' + i,
        realName: '现场队员' + i,
        recognizedServiceHours: hours,
        recognizedContributionPoints: hours ? 2 : 0,
      })),
    });
    await addHoursEvidence(fixture, [['11:00:00', '18:00:00']]);
    await addHoursEvidence(fixture, [['13:00:00', '18:00:00']], 1);
    await addHoursEvidence(fixture, [['11:00:00', '15:00:00']], 2);
    const { activityTypeCode } = await prisma.activity.findUniqueOrThrow({
      where: { id: fixture.activityId },
    });
    await prisma.contributionRule.create({
      data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 2, status: 'ACTIVE' },
    });
    const base = '/api/app/v1/my/managed-activities/' + fixture.activityId + '/settlement/items';
    const [first, second] = fixture.participants;
    const common = { expectedDraftVersion: fixture.draftVersion, reason: '复核跨夜签到' };
    const send = (batch: boolean, hours: unknown, points: number) => {
      const row = {
        resultCode: 'present',
        recognizedServiceHours: hours,
        recognizedContributionPoints: points,
      };
      return request(httpServer(app))
        .patch(batch ? base : base + '/' + second.identityId)
        .set('Authorization', actorAuthHeader)
        .send(
          batch
            ? {
                ...common,
                items: [
                  {
                    ...row,
                    identityId: first.identityId,
                    recognizedServiceHours: 7,
                    recognizedContributionPoints: 2,
                  },
                  { ...row, identityId: second.identityId },
                ],
              }
            : { ...common, ...row },
        );
    };
    for (const batch of [false, true]) {
      const before = await hoursWriteState(fixture);
      for (const hours of [0, 4, 8, '', ' ', null]) {
        const refused = await send(batch, hours, 2);
        expect(refused.status).toBe(400);
        if (typeof hours === 'number') {
          expect(refused.body.message).toContain('刷新');
          if (batch) expect(refused.body.message).toContain('第2项');
        }
        expect(await hoursWriteState(fixture)).toEqual(before);
      }
      await send(batch, 5, batch ? 9 : 0).expect(200);
      const page = await request(httpServer(app))
        .get(base)
        .set('Authorization', actorAuthHeader)
        .expect(200);
      const rows = page.body.data.items as {
        identityId: string;
        recognizedServiceHours: number;
        recognizedContributionPoints: number;
      }[];
      expect(rows.find((row) => row.identityId === second.identityId)).toMatchObject({
        recognizedServiceHours: 5,
        recognizedContributionPoints: 2,
        adjustmentReason: common.reason,
      });
      expect(rows.reduce((sum, row) => sum + row.recognizedServiceHours, 0)).toBe(16);
      expect((await hoursWriteState(fixture)).events).toEqual(before.events);
    }
  });

  it('AUD-0076 有有效出勤时不能借缺席或请假清零，无打卡时可明确选择', async () => {
    const fixture = await createSettlementFixture({ widePunchWindow: true });
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    const identityId = fixture.participants[0].identityId;
    const before = await hoursWriteState(fixture);
    const base = '/api/app/v1/my/managed-activities/' + fixture.activityId + '/settlement/items';
    for (const resultCode of ['absent', 'leave']) {
      for (const recognizedServiceHours of [0, 2]) {
        const decision = { resultCode, recognizedServiceHours, recognizedContributionPoints: 0 };
        const response = await patchDraftItem(fixture, identityId, fixture.draftVersion, decision);
        expect(response.status).toBe(400);
        expect(response.body.message).toContain('更正打卡');
        expect(await hoursWriteState(fixture)).toEqual(before);
      }
      const missing = await createSettlementFixture();
      const response = await patchDraftItem(
        missing,
        missing.participants[0].identityId,
        missing.draftVersion,
        {
          resultCode,
          recognizedServiceHours: 0,
          recognizedContributionPoints: 0,
        },
      );
      expect(response.status).toBe(200);
      expect(response.body.data).toMatchObject({
        resultCode,
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
      });
    }
    const current = await request(httpServer(app))
      .get(base)
      .set('Authorization', actorAuthHeader)
      .expect(200);
    expect(current.body.data.items[0]).toMatchObject({
      identityId,
      resultCode: 'present',
      recognizedServiceHours: 2,
      recognizedContributionPoints: 3,
    });
  });

  it('A6：分段合计不允许独立调低或清零；保留冻结计算值、类型、原因和原始证据', async () => {
    const fixture = await createSettlementFixture({ widePunchWindow: true });
    const identityId = fixture.participants[0].identityId;
    await addHoursEvidence(fixture, [
      ['00:00:00', '01:00:00'],
      ['03:00:00', '04:00:00'],
    ]);
    const initial = await hoursWriteState(fixture);
    for (const recognizedServiceHours of [0, 1, 1.99]) {
      const response = await patchDraftItem(fixture, identityId, fixture.draftVersion, {
        recognizedServiceHours,
        reason: '办理说明不能改写有效时长',
      });
      expect(response.status).toBe(400);
      expect(response.body.message).toContain('刷新');
      expect(await hoursWriteState(fixture)).toEqual(initial);
    }
    for (const recognizedServiceHours of [2.01, 4, 6]) {
      const before = await hoursWriteState(fixture);
      const response = await patchDraftItem(fixture, identityId, fixture.draftVersion, {
        recognizedServiceHours,
      });
      expect(response.status).toBe(BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN.httpStatus);
      expect(response.body.code).toBe(BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN.code);
      expect(await hoursWriteState(fixture)).toEqual(before);
    }
    expect(
      (
        await patchDraftItem(fixture, identityId, fixture.draftVersion, {
          recognizedServiceHours: 2,
        })
      ).status,
    ).toBe(200);
  });

  it('A6：完整四小时证据允许高于冻结计算值，不能仅凭原因认五小时', async () => {
    const fixture = await createSettlementFixture({
      participants: [
        {
          sessionKey: 's1',
          resultCode: 'present',
          memberNo: `hours-machine-${sequence}`,
          ...memberIdentityData('冻结计算值与证据跨度'),
          recognizedServiceHours: 3,
        },
      ],
    });
    await addHoursEvidence(fixture, [['00:00:00', '04:00:00']]);
    const identityId = fixture.participants[0].identityId;
    expect(
      (
        await patchDraftItem(fixture, identityId, fixture.draftVersion, {
          recognizedServiceHours: 4,
        })
      ).status,
    ).toBe(200);
    const before = await hoursWriteState(fixture);
    expect(before.results[0].calculatedServiceHours.toFixed(2)).toBe('3.00');
    const response = await patchDraftItem(fixture, identityId, fixture.draftVersion, {
      recognizedServiceHours: 5,
      reason: '填写原因不能替代新增证据',
    });
    expect(response.body.code).toBe(BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN.code);
    expect(await hoursWriteState(fixture)).toEqual(before);
  });

  it('A6：两位小数半入边界；无理由、匿名和无权限不能写入', async () => {
    const fixture = await createSettlementFixture({ widePunchWindow: true });
    await addHoursEvidence(fixture, [['00:00:00', '01:00:18']]);
    const identityId = fixture.participants[0].identityId;
    expect(
      (
        await patchDraftItem(fixture, identityId, fixture.draftVersion, {
          recognizedServiceHours: 1.01,
        })
      ).status,
    ).toBe(200);
    const denied = await createTestUser(app, {
      username: `hours-denied-${sequence}`,
      role: Role.USER,
    });
    const member = await prisma.member.create({
      data: {
        memberNo: `hours-denied-${sequence}`,
        ...memberIdentityData('无结算权限'),
        status: MemberStatus.ACTIVE,
        gradeCode: 'level-2',
      },
    });
    await prisma.user.update({ where: { id: denied.id }, data: { memberId: member.id } });
    const deniedAuth = (await loginAs(app, denied.username)).authHeader;
    const before = await hoursWriteState(fixture);
    expect(
      (
        await patchDraftItem(fixture, identityId, fixture.draftVersion, {
          recognizedServiceHours: 0,
          reason: ' ',
        })
      ).status,
    ).toBe(400);
    expect((await patchDraftItem(fixture, identityId).unset('Authorization')).status).toBe(401);
    const forbidden = await patchDraftItem(fixture, identityId).set('Authorization', deniedAuth);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe(30100);
    expect(await hoursWriteState(fixture)).toEqual(before);
  });

  async function createFilterFixture(): Promise<SettlementFixture> {
    const tag = `filter-${sequence + 1}`;
    return await createSettlementFixture({
      participants: [
        {
          sessionKey: 'session-a',
          resultCode: 'present',
          memberNo: `${tag}-session-only`,
          realName: 'Session Filter',
        },
        {
          sessionKey: 'session-b',
          resultCode: 'leave',
          memberNo: `${tag}-result-only`,
          realName: 'Result Filter',
        },
        {
          sessionKey: 'session-c',
          resultCode: 'absent',
          memberNo: `${tag}-query-only`,
          realName: 'Query Filter',
        },
      ],
    });
  }

  it('GET settlement 返回 run、seal、当前版本指针和缺口摘要', async () => {
    const fixture = await createSettlementFixture({ submittedStatus: 'returned' });

    const response = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement`)
      .set('Authorization', actorAuthHeader);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      activityId: fixture.activityId,
      run: { currentDraftVersion: fixture.draftVersion },
      seal: { id: fixture.evidenceSealId, statusCode: 'active' },
      draft: { id: fixture.draftVersionId, statusCode: 'draft' },
      submitted: { id: fixture.submittedVersionId, statusCode: 'returned' },
      posted: null,
      closure: null,
      gaps: expect.any(Array),
    });
  });

  it.each(['核分', '送审', '队员停用', '仍有权'] as const)(
    '负责人等待活动锁后复核当前身份和权限（%s）',
    async (scenario) => {
      const fixture = await createSettlementFixture();
      await addHoursEvidence(fixture, [['00:00:00', '01:00:00']]);
      const { activityId } = fixture;
      const user = await createTestUser(app, { username: 'workbench-owner-' + sequence });
      const member = await prisma.member.create({
        data: {
          memberNo: 'workbench-owner-' + sequence,
          ...memberIdentityData('临时负责人'),
          gradeCode: 'level-2',
          status: MemberStatus.ACTIVE,
        },
      });
      await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
      const resourceType = scenario === '送审' ? 'settlement-submit' : 'settlement-update-draft';
      const code = 'activity.' + resourceType + '.record';
      const permission = await prisma.permission.upsert({
        where: { code },
        update: {},
        create: { code, module: 'activity', resourceType, action: 'record' },
      });
      const role = await prisma.rbacRole.upsert({
        where: { code: 'activity-owner' },
        update: {},
        create: { code: 'activity-owner', displayName: '本场负责人' },
      });
      await prisma.rolePermission.createMany({
        data: [{ roleId: role.id, permissionId: permission.id }],
        skipDuplicates: true,
      });
      const grant = app.get(ActivityResponsibilityGrantProjector);
      const owner = {
        activityId,
        memberId: member.id,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
      };
      const assignment = await prisma.activityResponsibilityAssignment.create({
        data: { ...owner, status: 'active', assignedByUserId: actorUserId, source: 'publish' },
      });
      await prisma.$transaction((tx) =>
        grant.projectOwner({
          tx,
          ...owner,
          assignmentId: assignment.id,
          actorUserId,
          now: new Date(),
        }),
      );
      const { authHeader } = await loginAs(app, user.username);
      const before = await hoursWriteState(fixture);
      const url = '/api/app/v1/my/managed-activities/' + activityId + '/settlement';
      const command =
        scenario === '送审'
          ? request(httpServer(app))
              .post(url + '/submit')
              .set('Authorization', authHeader)
              .send({
                operationKey: 'locked-submit-' + activityId,
                expectedDraftVersion: fixture.draftVersion,
                evidenceSealId: fixture.evidenceSealId,
                confirmation: true,
              })
          : patchDraftItem(fixture, fixture.participants[0].identityId).set(
              'Authorization',
              authHeader,
            );
      let attempt!: Promise<request.Response>;
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE`;
          const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          attempt = command.then((response) => response);
          await waitFor(
            async () =>
              (
                await tx.$queryRaw<{ waiting: boolean }[]>`
                  SELECT EXISTS (SELECT 1 FROM pg_locks
                  WHERE NOT granted AND ${pid}=ANY(pg_blocking_pids(pid))) AS waiting`
              )[0].waiting,
            { timeoutMs: 3000, message: '结算请求未进入活动锁等待' },
          );
          if (scenario === '仍有权') return;
          if (scenario === '队员停用') {
            await tx.member.update({
              where: { id: member.id },
              data: { status: MemberStatus.INACTIVE },
            });
            return;
          }
          const now = new Date();
          await tx.activityResponsibilityAssignment.update({
            where: { id: assignment.id },
            data: { status: 'revoked', endedAt: now, endedByUserId: actorUserId },
          });
          expect(await grant.endAssignmentBindings({ tx, ...owner, now })).toBe(1);
        },
        { timeout: 10000 },
      );
      const result = await attempt;
      if (scenario === '仍有权') {
        expect(result.status).toBe(200);
        expect((await hoursWriteState(fixture)).results[0].adjustmentReason).toBe(
          '负责人核对后的调整',
        );
        return;
      }
      expect(result.status).toBe(403);
      expect(result.body.code).toBe(
        scenario === '队员停用' ? BizCode.FORBIDDEN.code : BizCode.RBAC_FORBIDDEN.code,
      );
      expect(await hoursWriteState(fixture)).toEqual(before);
      expect(
        await prisma.attendanceSettlementVersion.count({
          where: { settlementRun: { activityId } },
        }),
      ).toBe(1);
    },
  );

  it('PATCH working item 的 transaction 内 SettlementVersion 写次数恒为 0', async () => {
    const fixture = await createSettlementFixture({ submittedStatus: 'submitted' });
    await addHoursEvidence(fixture, [['00:00:00', '01:00:00']]);
    const submittedBefore = await prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: fixture.submittedVersionId! },
      select: { id: true, statusCode: true, contentHash: true, updatedAt: true },
    });

    const measured = await countSettlementVersionWrites(() =>
      patchDraftItem(fixture, fixture.participants[0].identityId),
    );

    expect(measured.result.status).toBe(200);
    expect(measured.writes).toBe(0);
    await expect(
      prisma.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id: fixture.submittedVersionId! },
        select: { id: true, statusCode: true, contentHash: true, updatedAt: true },
      }),
    ).resolves.toEqual(submittedBefore);
  });

  it.each(['submitted', 'posted', 'closed'] as const)(
    'PATCH 在下游态 %s 被明确锁定',
    async (runStatus) => {
      const fixture = await createSettlementFixture({ runStatus });

      const response = await patchDraftItem(fixture, fixture.participants[0].identityId);

      expect(response.status).toBe(409);
      expect(response.body.code).toBe(SETTLEMENT_DRAFT_UPDATE_RUN_STATUS_INVALID);
    },
  );

  it('PATCH 的 expectedDraftVersion 不匹配返回专属 CAS 冲突码', async () => {
    const fixture = await createSettlementFixture();

    const response = await patchDraftItem(
      fixture,
      fixture.participants[0].identityId,
      fixture.draftVersion + 1,
    );

    expect(response.status).toBe(409);
    expect(response.body.code).toBe(SETTLEMENT_DRAFT_UPDATE_EXPECTED_DRAFT_VERSION_MISMATCH);
  });

  it('items 的 session 过滤器只命中 session 红集', async () => {
    const fixture = await createFilterFixture();
    const sessionOnly = fixture.participants[0];

    const response = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/items`)
      .query({ page: 1, pageSize: 20, session: sessionOnly.sessionId })
      .set('Authorization', actorAuthHeader);

    expect(response.status).toBe(200);
    expect(response.body.data.items.map((item: { identityId: string }) => item.identityId)).toEqual(
      [sessionOnly.identityId],
    );
  });

  it('items 的 result 过滤器只命中 result 红集', async () => {
    const fixture = await createFilterFixture();
    const resultOnly = fixture.participants[1];

    const response = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/items`)
      .query({ page: 1, pageSize: 20, result: 'leave' })
      .set('Authorization', actorAuthHeader);

    expect(response.status).toBe(200);
    expect(response.body.data.items.map((item: { identityId: string }) => item.identityId)).toEqual(
      [resultOnly.identityId],
    );
  });

  it('items 的 q 过滤器只命中 q 红集', async () => {
    const fixture = await createFilterFixture();
    const queryOnly = fixture.participants[2];

    const response = await request(httpServer(app))
      .get(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/items`)
      .query({ page: 1, pageSize: 20, q: queryOnly.memberNo })
      .set('Authorization', actorAuthHeader);

    expect(response.status).toBe(200);
    expect(response.body.data.items.map((item: { identityId: string }) => item.identityId)).toEqual(
      [queryOnly.identityId],
    );
  });

  it('GET immutable version 返回详情、差异和 seal revisions', async () => {
    const fixture = await createSettlementFixture({ submittedStatus: 'returned' });

    const response = await request(httpServer(app))
      .get(
        `/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/versions/${fixture.submittedVersionId}`,
      )
      .set('Authorization', actorAuthHeader);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      version: { id: fixture.submittedVersionId, statusCode: 'returned' },
      diff: expect.anything(),
      sealRevisions: [expect.objectContaining({ id: fixture.evidenceSealId, sealRevision: 1 })],
    });
  });

  async function transferWhileWaiting(
    fixture: SettlementFixture,
    assignment: { id: string },
    attempt: () => PromiseLike<request.Response>,
  ) {
    const { activityId } = fixture;
    let waiting!: Promise<request.Response>;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE`;
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        waiting = Promise.resolve(attempt());
        await waitFor(
          async () =>
            (
              await tx.$queryRaw<
                { waiting: boolean }[]
              >`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE NOT granted AND ${pid}=ANY(pg_blocking_pids(pid))) AS waiting`
            )[0].waiting,
          { timeoutMs: 3000, message: '重放未进入活动锁等待' },
        );
        await tx.activityResponsibilityAssignment.update({
          where: { id: assignment.id },
          data: { status: 'revoked', endedAt: new Date(), endedByUserId: actorUserId },
        });
        await tx.activityResponsibilityAssignment.createMany({
          data: [
            {
              activityId,
              memberId: fixture.participants[0].memberId,
              responsibilityType: 'owner',
              canManageRegistrations: true,
              canManageAttendance: true,
              status: 'active',
              assignedByUserId: actorUserId,
              source: 'transfer',
            },
            {
              activityId,
              memberId: actorMemberId,
              responsibilityType: 'collaborator',
              canManageRegistrations: false,
              canManageAttendance: true,
              status: 'active',
              assignedByUserId: actorUserId,
              source: 'transfer',
            },
          ],
        });
      },
      { timeout: 10000 },
    );
    return waiting;
  }

  it.each(['submit', 'resubmit'] as const)(
    '%s 整批核对旧稿，拒绝后同键可重新确认并仅复制一次',
    async (kind) => {
      const fixture = await createSettlementFixture({
        submittedStatus: kind === 'resubmit' ? 'returned' : undefined,
        participants: ['甲', '乙'].map((suffix) => ({
          sessionKey: 's1',
          memberNo: 'legacy-' + kind + '-' + suffix,
          realName: '合成' + suffix,
          resultCode: 'present',
        })),
      });
      const { activityId, draftVersionId, evidenceSealId, draftVersion } = fixture;
      await appointSubmitter(activityId);
      for (const i of [0, 1]) await addHoursEvidence(fixture, [['00:00:00', '02:00:00']], i);
      const second = fixture.participants[1].identityId;
      const where = { settlementVersionId: draftVersionId, participationIdentityId: second };
      const url =
        '/api/app/v1/my/managed-activities/' +
        activityId +
        '/settlement/' +
        (kind === 'submit' ? 'submit' : 'versions/' + fixture.submittedVersionId + '/resubmit');
      const send = () =>
        request(httpServer(app))
          .post(url)
          .set('Authorization', actorAuthHeader)
          .send({
            confirmation: true,
            expectedDraftVersion: draftVersion,
            evidenceSealId,
            operationKey: 'legacy-' + activityId,
          });
      const state = async () => ({
        ...(await hoursWriteState(fixture)),
        versions: await prisma.attendanceSettlementVersion.findMany({
          where: { settlementRun: { activityId } },
          orderBy: { version: 'asc' },
          include: { resultRevisions: { orderBy: { id: 'asc' } } },
        }),
      });
      for (const [resultCode, hours, points, code] of [
        ['present', 1, 3, 22071],
        ['present', 3, 3, 22071],
        ['leave', 0, 0, 40000],
        ['absent', 0, 0, 40000],
        ['present', 2, 0, 20056],
        ['present', 2, 9, 20056],
      ] as const) {
        await prisma.participantSettlementResultRevision.updateMany({
          where,
          data: {
            resultCode,
            recognizedServiceHours: hours,
            recognizedContributionPoints: points,
            adjustmentReason: '合成旧稿',
          },
        });
        const before = await state();
        expect((await send()).body.code).toBe(code);
        expect(await state()).toEqual(before);
      }
      const { activityTypeCode } = await prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
      });
      await prisma.contributionRule.create({
        data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 3, status: 'ACTIVE' },
      });
      await patchDraftItem(fixture, second, draftVersion, {
        recognizedServiceHours: 2,
        recognizedContributionPoints: 9,
      }).expect(200);
      const ready = await state();
      expect(ready.results.map((r) => r.recognizedContributionPoints.toNumber())).toEqual([3, 3]);
      const accepted = (await send().expect(200)).body.data as { settlementVersionId: string };
      const replay = (await send().expect(200)).body.data;
      expect(replay).toMatchObject({
        settlementVersionId: accepted.settlementVersionId,
        replayed: true,
      });
      const after = await state();
      expect(after.results).toEqual(ready.results);
      expect(after.events).toEqual(ready.events);
      expect(after.versions).toHaveLength(ready.versions.length + 1);
      const copy = after.versions.at(-1)!;
      expect(copy.id).toBe(accepted.settlementVersionId);
      expect(copy.resultRevisions).toHaveLength(2);
      for (const original of ready.results) {
        expect(
          copy.resultRevisions.find((r) => r.baseResultRevisionId === original.id),
        ).toMatchObject({
          participationIdentityId: original.participationIdentityId,
          recognizedServiceHours: original.recognizedServiceHours,
          recognizedContributionPoints: original.recognizedContributionPoints,
          adjustmentReason: original.adjustmentReason,
        });
      }
      expect(after.outboxCount).toBe(ready.outboxCount + 1);
    },
  );

  it.each(['submit', 'resubmit'] as const)(
    '即使持有全局权限，移交后保留协办也不能办理或重放 %s',
    async (kind) => {
      const fixture = await createSettlementFixture(
        kind === 'resubmit' ? { submittedStatus: 'returned' } : {},
      );
      const { activityId } = fixture;
      await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
      const assignment = await appointSubmitter(activityId);
      const url =
        '/api/app/v1/my/managed-activities/' +
        activityId +
        '/settlement/' +
        (kind === 'resubmit' ? 'versions/' + fixture.submittedVersionId + '/resubmit' : 'submit');
      const send = (key: string) =>
        request(httpServer(app)).post(url).set('Authorization', actorAuthHeader).send({
          operationKey: key,
          expectedDraftVersion: fixture.draftVersion,
          evidenceSealId: fixture.evidenceSealId,
          confirmation: true,
        });
      const key = 'before-transfer-' + activityId;
      const accepted = await send(key).expect(200);
      const replay = await send(key).expect(200);
      expect(replay.body.data.settlementVersionId).toBe(accepted.body.data.settlementVersionId);
      const state = async () => ({
        ...(await hoursWriteState(fixture)),
        run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
          where: { activityId },
          include: { versions: { orderBy: { version: 'asc' } } },
        }),
      });
      const before = await state();
      const waiting = await transferWhileWaiting(fixture, assignment, () => send(key));
      for (const response of [waiting, await send(key), await send('new-' + activityId)]) {
        expect(response.status).toBe(403);
        expect(response.body.code).toBe(BizCode.RBAC_FORBIDDEN.code);
      }
      expect(await state()).toEqual(before);
    },
  );

  const reviewerAuth = async (label: string, activityId: string, stage: 'first' | 'final') => {
    const reviewer = await createTestUser(app, {
      username: label,
      role: Role.SUPER_ADMIN,
    });
    const member = await prisma.member.create({
      data: {
        memberNo: label,
        ...memberIdentityData('退回复核'),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
    });
    await prisma.user.update({ where: { id: reviewer.id }, data: { memberId: member.id } });
    await grantReview(app, reviewDepartmentId, activityId, reviewer.id, stage);
    const reviewAuth = (await loginAs(app, reviewer.username)).authHeader;
    return reviewAuth;
  };
  const submitForWithdrawal = (
    { activityId, draftVersion, evidenceSealId }: SettlementFixture,
    operationKey: string,
  ) =>
    request(httpServer(app))
      .post('/api/app/v1/my/managed-activities/' + activityId + '/settlement/submit')
      .set('Authorization', actorAuthHeader)
      .send({
        expectedDraftVersion: draftVersion,
        evidenceSealId,
        operationKey,
        confirmation: true,
      });
  const withdrawalSnapshot = (id: string) =>
    prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id },
      select: {
        evidenceSealId: true,
        contentHash: true,
        evidenceRevision: true,
        populationRevision: true,
        workflowRevision: true,
      },
    });

  // The version and audit are distinct writes. Their timestamps are not an identity.
  async function expectBeforeTimeCutover(fixture: SettlementFixture, id: string) {
    const { activityId, draftVersionId } = fixture;
    expect(await prisma.activityTimeCutoverReceipt.count()).toBe(0);
    expect(
      await prisma.activitySettlementTimeRevision.count({ where: { settlementVersionId: id } }),
    ).toBe(0);
    const version = await prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id } });
    const audit = await prisma.auditLog.findMany({
      where: {
        resourceType: 'activity',
        resourceId: activityId,
        actorUserId,
        event: 'activity.publish',
        success: true,
        context: { path: ['extra', 'settlementVersionId'], equals: id },
      },
      select: { createdAt: true, context: true },
    });
    expect(audit).toContainEqual({
      createdAt: expect.any(Date),
      context: expect.objectContaining({
        extra: expect.objectContaining({
          operation: 'settlement-submit',
          replayed: false,
          settlementRunId: version.settlementRunId,
          settlementVersionId: id,
          draftVersionId,
          contentHash: version.contentHash,
          operationKey: version.operationKey,
          requestHash: version.requestHash,
        }),
      }),
    });
    const board = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/' + activityId + '/settlement')
      .set('Authorization', actorAuthHeader)
      .expect(200);
    expect(board.body.data).toMatchObject({ withdrawableVersionId: id, submitted: { id } });
    return version;
  }

  async function measureSourceLookups(
    hit: Prisma.Sql,
    miss: Prisma.Sql,
    hitActivity: string,
    missActivity: string,
  ) {
    type Plan = {
      'Node Type': string;
      'Relation Name'?: string;
      'Actual Rows': number;
      'Actual Loops': number;
      'Actual Total Time': number;
      'Rows Removed by Filter'?: number;
      'Rows Removed by Index Recheck'?: number;
      Plans?: Plan[];
    };
    const flatten = (node: Plan): Plan[] => [node, ...(node.Plans ?? []).flatMap(flatten)];
    const rollback = new Error('discard synthetic audit volume');
    await expect(
      prisma.$transaction(async (tx) => {
        // No forced plan or timing gate. Hold the cross-activity background fixed
        // while growing both relevant histories. Unsuccessful EXISTS must exhaust
        // this activity's candidates, not issue a query for each participant.
        for (const local of [32, 512]) {
          const background = local === 32 ? 12000 : 0;
          const delta = local === 32 ? local : local - 32;
          const inserted = await tx.$executeRaw`
          INSERT INTO audit_logs (id, "actorUserId", "resourceType", "resourceId", event, context)
          SELECT 'withdraw-audit-' || ${local}::int || '-' || n, ${actorUserId}, 'activity',
            CASE WHEN n <= ${delta}::int THEN ${hitActivity}
                 WHEN n <= ${2 * delta}::int THEN ${missActivity}
                 ELSE 'background-' || (n % 600) END, 'activity.publish',
            '{"extra":{"operation":"settlement-submit","replayed":false}}'::jsonb
          FROM generate_series(1, ${2 * delta + background}::int) n`;
          expect(inserted).toBe(2 * delta + background);
          await tx.$executeRaw`ANALYZE audit_logs`;
          for (const [query, expected] of [
            [hit, 1],
            [miss, 0],
          ] as const) {
            const [result] = await tx.$queryRaw<
              Array<{ 'QUERY PLAN': Array<{ Plan: Plan; 'Execution Time': number }> }>
            >`
            EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query}`;
            const report = result['QUERY PLAN'][0];
            const nodes = flatten(report.Plan);
            const scans = nodes.filter((node) => node['Relation Name'] === 'audit_logs');
            expect(scans).toHaveLength(1);
            const [scan] = scans;
            const examined =
              (scan['Actual Rows'] +
                (scan['Rows Removed by Filter'] ?? 0) +
                (scan['Rows Removed by Index Recheck'] ?? 0)) *
              scan['Actual Loops'];
            const bitmapRows = flatten(scan)
              .filter((node) => node['Node Type'] === 'Bitmap Index Scan')
              .reduce((sum, node) => sum + node['Actual Rows'] * node['Actual Loops'], 0);
            console.info('ordinary withdrawal audit plan', {
              background: 12000,
              local,
              expected,
              node: scan['Node Type'],
              loops: scan['Actual Loops'],
              examined,
              bitmapRows,
              scanMs: scan['Actual Total Time'],
              executionMs: report['Execution Time'],
            });
            expect(report.Plan['Actual Rows']).toBe(expected);
            expect(scan['Actual Loops']).toBe(1);
            expect(examined).toBeGreaterThanOrEqual(expected ? 1 : local);
            expect(
              nodes.some((node) => node['Relation Name'] === 'ActivityParticipationIdentity'),
            ).toBe(false);
          }
        }
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  }

  it('切换前真实送审与同人同毫秒的别单严格区分，撤回回执受复合外键及不可改删保护', async () => {
    const good = await createSettlementFixture();
    await appointSubmitter(good.activityId);
    await addHoursEvidence(good, [['00:00:00', '02:00:00']]);
    const sent = await submitForWithdrawal(good, 'ordinary-pg-' + good.activityId).expect(200);
    const version = await expectBeforeTimeCutover(
      good,
      sent.body.data.settlementVersionId as string,
    );
    const query = ordinaryWithdrawalQuery(
      good.activityId,
      version.settlementRunId,
      version.id,
      actorMemberId,
    );
    const [result] = await prisma.$queryRaw<
      Array<{ 'QUERY PLAN': Array<{ Plan: { 'Actual Rows': number } }> }>
    >`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`;
    const plan = result['QUERY PLAN'][0].Plan;
    expect(plan['Actual Rows']).toBe(1);
    expect(JSON.stringify(plan)).toContain('"Relation Name":"audit_logs"');
    // No audit belongs to this second synthetic activity. Give its version the same
    // actor, timestamp and content hash without modifying either original row.
    const other = await createSettlementFixture({ submittedStatus: 'returned' });
    await appointSubmitter(other.activityId);
    const run = await prisma.attendanceSettlementRun.update({
      where: { activityId: other.activityId },
      data: { statusCode: 'pending_first_review', currentSubmittedVersion: 3 },
    });
    const unrelated = await prisma.attendanceSettlementVersion.create({
      data: {
        settlementRunId: run.id,
        version: 3,
        priorVersionId: other.submittedVersionId,
        evidenceSealId: other.evidenceSealId,
        createdAt: version.createdAt,
        submittedAt: version.submittedAt,
        createdByUserId: actorUserId,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        statusCode: 'submitted',
        contentHash: version.contentHash,
        personCount: 1,
        sessionParticipationCount: 1,
        serviceSegmentCount: 0,
        operationKey: 'unrelated-' + other.activityId,
        requestHash: version.requestHash,
      },
    });
    const proof = {
      operation: 'settlement-submit',
      replayed: false,
      settlementRunId: run.id,
      settlementVersionId: unrelated.id,
      settlementVersion: unrelated.version,
      draftVersionId: other.draftVersionId,
      evidenceSealId: other.evidenceSealId,
      contentHash: unrelated.contentHash,
      operationKey: unrelated.operationKey,
      requestHash: unrelated.requestHash,
    };
    const event = {
      actorUserId,
      resourceType: 'activity',
      resourceId: other.activityId,
      event: 'activity.publish',
      createdAt: version.createdAt,
      context: { extra: proof },
    };
    await prisma.auditLog.createMany({
      data: [
        { ...event, resourceId: good.activityId },
        { ...event, success: false },
        { ...event, actorUserId: null },
        ...[
          { settlementVersionId: other.submittedVersionId, settlementVersion: 2 },
          { settlementVersionId: other.submittedVersionId },
          { settlementRunId: version.settlementRunId },
          { draftVersionId: good.draftVersionId },
          { operationKey: 'other-key' },
          { requestHash: 'other-request' },
          { contentHash: 'other-content' },
          { replayed: true },
          { operation: 'settlement-withdraw' },
        ].map((change) => ({ ...event, context: { extra: { ...proof, ...change } } })),
      ],
    });
    await measureSourceLookups(
      query,
      ordinaryWithdrawalQuery(other.activityId, run.id, unrelated.id, actorMemberId),
      good.activityId,
      other.activityId,
    );
    const board = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/' + other.activityId + '/settlement')
      .set('Authorization', actorAuthHeader)
      .expect(200);
    expect(board.body.data.submitted.id).toBe(unrelated.id);
    expect(board.body.data).not.toHaveProperty('withdrawableVersionId');
    const cancel = async (activity: string, id: string) =>
      request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activity +
            '/settlement/versions/' +
            id +
            '/withdraw',
        )
        .set('Authorization', actorAuthHeader)
        .send({ ...(await withdrawalSnapshot(id)), operationKey: 'cancel-' + id });
    const state = async () => ({
      ...(await hoursWriteState(other)),
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { id: run.id },
        include: { versions: { orderBy: { version: 'asc' } } },
      }),
      receipts: await prisma.attendanceSettlementWithdrawalReceipt.count({
        where: { activityId: other.activityId },
      }),
    });
    const before = await state();
    expect((await cancel(other.activityId, unrelated.id)).status).toBe(409);
    expect(await state()).toEqual(before);
    expect((await cancel(good.activityId, version.id)).status).toBe(200);
    const where = { settlementVersionId: version.id };
    const saved = await prisma.attendanceSettlementWithdrawalReceipt.findUniqueOrThrow({ where });
    for (const [activity, root, constraint] of [
      [good.activityId, run.id, 'aswr_run_fk'],
      [good.activityId, version.settlementRunId, 'aswr_version_fk'],
    ] as const) {
      await expect(prisma.$executeRaw`
        INSERT INTO "AttendanceSettlementWithdrawalReceipt"
          ("activityId","settlementRunId","settlementVersionId","actorUserId","operationKey","requestHash")
        VALUES (${activity},${root},${unrelated.id},${actorUserId},${constraint},${saved.requestHash})
      `).rejects.toMatchObject({
        code: 'P2010',
        meta: { code: '23503', message: expect.stringContaining(constraint) },
      });
    }
    await expect(prisma.$executeRaw`UPDATE "AttendanceSettlementWithdrawalReceipt"
      SET "operationKey" = 'mutated' WHERE "settlementVersionId" = ${version.id}`).rejects.toMatchObject(
      { code: 'P2010', meta: { code: '23514' } },
    );
    await expect(prisma.$executeRaw`DELETE FROM "AttendanceSettlementWithdrawalReceipt"
      WHERE "settlementVersionId" = ${version.id}`).rejects.toMatchObject({
      code: 'P2010',
      meta: { code: '23514' },
    });
    expect(await prisma.attendanceSettlementWithdrawalReceipt.findUniqueOrThrow({ where })).toEqual(
      saved,
    );
    expect(
      await prisma.attendanceSettlementWithdrawalReceipt.count({
        where: { activityId: other.activityId },
      }),
    ).toBe(0);
    // A distinct time is intentional and deterministic. This is an additional
    // synthetic event, leaving the original version and all near misses intact.
    const exact = await prisma.auditLog.create({
      data: { ...event, createdAt: new Date(version.createdAt.getTime() + 8) },
    });
    expect(exact.createdAt.getTime() - unrelated.createdAt.getTime()).toBe(8);
    const recognized = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/' + other.activityId + '/settlement')
      .set('Authorization', actorAuthHeader)
      .expect(200);
    expect(recognized.body.data.withdrawableVersionId).toBe(unrelated.id);
    expect((await cancel(other.activityId, unrelated.id)).status).toBe(200);
  });

  // Pause the real winner inside its last write, before COMMIT. A second
  // connection must be blocked on that exact transaction, not merely scheduled.
  async function orderedContention(
    withdrawWins: boolean,
    withdraw: () => PromiseLike<request.Response>,
    approve: () => PromiseLike<request.Response>,
  ) {
    let second: Promise<request.Response> | undefined;
    const order: string[] = [];
    async function hold(tx: Prisma.TransactionClient) {
      const [holder] = await tx.$queryRaw<{ pid: number; xid: string }[]>`
        SELECT pg_backend_pid() AS pid, pg_current_xact_id()::text AS xid`;
      order.push('winner wrote');
      second = Promise.resolve(withdrawWins ? approve() : withdraw()).then(async (response) => {
        const [finished] = await prisma.$queryRaw<{ status: string }[]>`
          SELECT pg_xact_status(${holder.xid}::xid8) AS status`;
        order.push(finished.status, 'loser returned');
        return response;
      });
      await waitFor(
        async () => {
          const rows = await tx.$queryRaw<{ pid: number }[]>`
          SELECT DISTINCT pid FROM pg_locks
           WHERE NOT granted AND pid <> pg_backend_pid()
             AND locktype = 'transactionid' AND ${holder.pid} = ANY(pg_blocking_pids(pid))
             AND transactionid::text = ${holder.xid}`;
          return rows.length === 1 && rows[0].pid !== holder.pid;
        },
        { timeoutMs: 3000, message: '未观察到第二连接等待胜方事务' },
      );
      order.push('loser blocked');
    }
    const submitAudit = app.get(SettlementSubmitAuditRecorder);
    const reviewAudit = app.get(SettlementReviewAuditRecorder);
    const originalWithdraw = submitAudit.withdrawal.bind(submitAudit);
    const originalReview = reviewAudit.log.bind(reviewAudit);
    const hook = withdrawWins
      ? jest.spyOn(submitAudit, 'withdrawal').mockImplementationOnce(async (...args) => {
          await originalWithdraw(...args);
          await hold(args[0]);
        })
      : jest.spyOn(reviewAudit, 'log').mockImplementationOnce(async (args) => {
          await originalReview(args);
          await hold(args.tx);
        });
    try {
      const first = await (withdrawWins ? withdraw() : approve());
      const loser = await second;
      expect(first.status).toBe(200);
      expect(loser?.status).toBe(409);
      expect(order).toEqual(['winner wrote', 'loser blocked', 'committed', 'loser returned']);
      expect(hook).toHaveBeenCalledTimes(1);
    } finally {
      hook.mockRestore();
      await second;
    }
  }

  it.each(['withdraw', 'approve', 'return', 'race', 'withdraw-first', 'approve-first'])(
    '普通撤回与一审仅一方生效 %s',
    async (order) => {
      const fixture = await createSettlementFixture();
      const { activityId } = fixture;
      await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
      await appointSubmitter(activityId);
      const reviewAuth = await reviewerAuth('withdraw-' + order, activityId, 'first');
      const state = async () => ({
        ...(await hoursWriteState(fixture)),
        run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
          where: { activityId },
          include: {
            versions: {
              orderBy: { version: 'asc' },
              include: { resultRevisions: { orderBy: { id: 'asc' } } },
            },
          },
        }),
      });
      const initial = (
        await submitForWithdrawal(fixture, 'submit-initial-' + activityId).expect(200)
      ).body.data.settlementVersionId as string;
      const snapshot = await withdrawalSnapshot(initial);
      const withdraw = (key = 'withdraw-' + initial, hash = snapshot.contentHash) =>
        request(httpServer(app))
          .post(
            '/api/app/v1/my/managed-activities/' +
              activityId +
              '/settlement/versions/' +
              initial +
              '/withdraw',
          )
          .set('Authorization', actorAuthHeader)
          .send({ ...snapshot, contentHash: hash, operationKey: key });
      const review = () =>
        request(httpServer(app))
          .post(
            '/api/admin/v1/attendance-settlements/' +
              initial +
              (order === 'return' ? '/first-return' : '/first-approve'),
          )
          .set('Authorization', reviewAuth)
          .send({ ...snapshot, operationKey: 'first-' + initial, note: '核对本场名单' });
      const board = async () =>
        (
          await request(httpServer(app))
            .get('/api/app/v1/my/managed-activities/' + activityId + '/settlement')
            .set('Authorization', actorAuthHeader)
            .expect(200)
        ).body.data;
      const open = await board();
      expect(open).toMatchObject({ withdrawableVersionId: initial, submitted: { id: initial } });
      expect(open).not.toHaveProperty('withdrawnVersionId');
      const other = await createSettlementFixture();
      await appointSubmitter(other.activityId);
      const before = await state();
      await withdraw('submit-initial-' + activityId).expect(409);
      const cross = await request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            other.activityId +
            '/settlement/versions/' +
            initial +
            '/withdraw',
        )
        .set('Authorization', actorAuthHeader)
        .send({ ...snapshot, operationKey: 'cross-' + initial });
      expect([404, 409]).toContain(cross.status);
      expect(await state()).toEqual(before);
      const wrong = (snapshot.contentHash[0] === 'a' ? 'b' : 'a') + snapshot.contentHash.slice(1);
      await withdraw('wrong-' + initial, wrong).expect(409);
      expect(await state()).toEqual(before);
      const controlled = order === 'withdraw-first' || order === 'approve-first';
      if (controlled) {
        await orderedContention(order === 'withdraw-first', withdraw, review);
        order = order === 'withdraw-first' ? 'withdraw' : 'approve';
      } else if (order === 'race') {
        const pair = await Promise.all([withdraw(), review()]);
        expect(pair.map((r) => r.status).sort()).toEqual([200, 409]);
        order = pair[0].status === 200 ? 'withdraw' : 'approve';
      } else if (order === 'withdraw') {
        const audit = jest
          .spyOn(app.get(SettlementSubmitAuditRecorder), 'withdrawal')
          .mockRejectedValueOnce(new Error('rollback after pointer change'));
        try {
          await withdraw().expect(500);
          expect(audit).toHaveBeenCalledTimes(1);
        } finally {
          audit.mockRestore();
        }
        expect(await state()).toEqual(before);
        expect(
          await prisma.attendanceSettlementWithdrawalReceipt.count({ where: { activityId } }),
        ).toBe(0);
        const pair = await Promise.all([withdraw().expect(200), withdraw().expect(200)]);
        expect(pair.map((r) => r.body.data.replayed).sort()).toEqual([false, true]);
        expect(pair[0].body.data.withdrawnAt).toEqual(pair[1].body.data.withdrawnAt);
      } else {
        await review().expect(200);
      }
      const after = await state();
      if (controlled) {
        const recalled = order === 'withdraw';
        expect(after.run.version).toBe(before.run.version + 1);
        expect(after.run.statusCode).toBe(recalled ? 'drafting' : 'pending_final_review');
        expect(after.run.versions).toHaveLength(before.run.versions.length);
        expect(after.run.versions.find((v) => v.id === initial)?.statusCode).toBe(
          recalled ? 'voided' : 'submitted',
        );
        expect(after.results).toEqual(before.results);
        expect(after.events).toEqual(before.events);
        expect(after.auditCount).toBe(before.auditCount + 1);
        const audits = await prisma.auditLog.findMany({
          where: {
            resourceId: activityId,
            resourceType: 'activity',
            event: 'activity.publish',
            context: { path: ['extra', 'settlementVersionId'], equals: initial },
          },
          select: { context: true, success: true },
        });
        expect(audits).toHaveLength(2);
        expect(audits).toContainEqual(
          expect.objectContaining({
            success: true,
            context: expect.objectContaining({
              extra: expect.objectContaining({
                operation: recalled ? 'settlement-withdraw' : 'settlement-first-review',
                replayed: false,
              }),
            }),
          }),
        );
        expect(
          await prisma.attendanceSettlementWithdrawalReceipt.findMany({
            where: { activityId },
            select: { settlementVersionId: true, operationKey: true },
          }),
        ).toEqual(
          recalled ? [{ settlementVersionId: initial, operationKey: 'withdraw-' + initial }] : [],
        );
        expect(
          await prisma.settlementReviewAction.findMany({
            where: { settlementVersionId: initial },
            select: { operationKey: true, stageCode: true, actionCode: true },
          }),
        ).toEqual(
          recalled
            ? []
            : [{ operationKey: 'first-' + initial, stageCode: 'first', actionCode: 'approve' }],
        );
        expect(
          await prisma.notificationOutboxIntent.findMany({
            where: { eventKey: 'settlement-review:' + initial + ':first' },
            select: { aggregateId: true, destinationRef: true },
          }),
        ).toEqual(recalled ? [] : [{ aggregateId: activityId, destinationRef: actorMemberId }]);
      }
      expect(after.outboxCount).toBe(before.outboxCount + (order === 'withdraw' ? 0 : 1));
      expect(
        await prisma.settlementReviewAction.count({ where: { settlementVersionId: initial } }),
      ).toBe(order === 'withdraw' ? 0 : 1);
      expect(
        await prisma.ledgerPostingBatch.count({ where: { settlementRunId: after.run.id } }),
      ).toBe(0);
      expect(
        await prisma.attendanceSettlementWithdrawalReceipt.count({ where: { activityId } }),
      ).toBe(order === 'withdraw' ? 1 : 0);
      const changed = await board();
      expect(changed).not.toHaveProperty('withdrawableVersionId');
      if (order !== 'withdraw') {
        expect(changed).not.toHaveProperty('withdrawnVersionId');
        await withdraw().expect(409);
        expect(await state()).toEqual(after);
        return;
      }
      expect(changed).toMatchObject({
        withdrawnVersionId: initial,
        submitted: { id: initial, statusCode: 'voided' },
      });
      expect(after.run.statusCode).toBe('drafting');
      expect(after.results).toEqual(before.results);
      expect(after.events).toEqual(before.events);
      expect(after.run.versions.find((v) => v.id === initial)).toMatchObject({
        ...before.run.versions.find((v) => v.id === initial),
        updatedAt: expect.any(Date),
        statusCode: 'voided',
      });
      expect((await withdraw().expect(200)).body.data.replayed).toBe(true);
      await withdraw('withdraw-' + initial, wrong).expect(409);
      await review().expect(409);
      expect(await state()).toEqual(after);
      const next = (await submitForWithdrawal(fixture, 'new-' + initial).expect(200)).body.data
        .settlementVersionId;
      expect(next).not.toBe(initial);
      const again = await state();
      expect(again.run.statusCode).toBe('pending_first_review');
      expect(again.run.versions.at(-1)).toMatchObject({ id: next, priorVersionId: initial });
      await review().expect(409);
      await withdraw('stale-' + initial).expect(409);
      expect((await withdraw().expect(200)).body.data.replayed).toBe(true);
      expect(await state()).toEqual(again);
      const reopened = await board();
      expect(reopened.withdrawableVersionId).toBe(next);
      expect(reopened).not.toHaveProperty('withdrawnVersionId');
      const {
        evidenceSealId: nextSeal,
        contentHash,
        evidenceRevision,
        populationRevision,
        workflowRevision,
      } = (
        await request(httpServer(app))
          .get('/api/app/v1/my/managed-activities/' + activityId + '/settlement/versions/' + next)
          .set('Authorization', actorAuthHeader)
          .expect(200)
      ).body.data.version;
      await request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activityId +
            '/settlement/versions/' +
            next +
            '/withdraw',
        )
        .set('Authorization', actorAuthHeader)
        .send({
          evidenceSealId: nextSeal,
          contentHash,
          evidenceRevision,
          populationRevision,
          workflowRevision,
          operationKey: 'again-' + next,
        })
        .expect(200);
      expect((await withdraw().expect(200)).body.data.replayed).toBe(true);
      const twice = await board();
      expect(twice.withdrawnVersionId).toBe(next);
      expect(
        await prisma.attendanceSettlementWithdrawalReceipt.count({ where: { activityId } }),
      ).toBe(2);
      expect(twice).not.toHaveProperty('withdrawableVersionId');
    },
  );

  async function pointsReviewer(label: string, canFirstReview: boolean) {
    const user = await createTestUser(app, { username: label });
    const member = await prisma.member.create({
      data: {
        memberNo: label,
        ...memberIdentityData('考勤核分员'),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await enrollReviewer(app, reviewDepartmentId, user.id);
    const codes = ['attendance.read.sheet', 'activity.settlement-final-review.record'];
    if (canFirstReview) codes.push('activity.settlement-first-review.record');
    const role = await prisma.rbacRole.create({ data: { code: label, displayName: label } });
    for (const code of codes) {
      const [resourceType, action] = code.split('.');
      const permission = await prisma.permission.upsert({
        where: { code },
        create: { code, module: resourceType, action, resourceType },
        update: {},
      });
      await prisma.rolePermission.create({
        data: { roleId: role.id, permissionId: permission.id },
      });
    }
    const binding = await prisma.roleBinding.create({
      data: { principalType: 'USER', principalId: user.id, roleId: role.id, scopeType: 'GLOBAL' },
    });
    return {
      id: user.id,
      auth: (await loginAs(app, label)).authHeader,
      allow: (active: boolean) =>
        prisma.roleBinding.update({
          where: { id: binding.id },
          data: { status: active ? 'ACTIVE' : 'SUSPENDED' },
        }),
    };
  }

  it.each([0, undefined])(
    '普通跨夜核分，21 点到次日 02 点，参考 2 分、一审 3 分、终审 %s，按终版入账一次',
    async (points) => {
      const label = points === 0 ? 'night-zero' : 'night-keep';
      const fixture = await createSettlementFixture({
        overnight: true,
        widePunchWindow: true,
        participants: [1, 2].map((i) => ({
          sessionKey: 's1',
          resultCode: 'present',
          memberNo: label + '-' + i,
          realName: '跨夜队员' + i,
        })),
      });
      const { activityId, participants } = fixture;
      const [target, neighbor] = participants;
      const { activityTypeCode } = await prisma.activity.findUniqueOrThrow({
        where: { id: activityId },
      });
      await prisma.contributionRule.create({
        data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 2, status: 'ACTIVE' },
      });
      await appointSubmitter(activityId);
      // UTC 13:00–18:00 is 21:00–02:00 in Beijing. Generate from punches, never send hours.
      await addHoursEvidence(fixture, [['13:00:00', '18:00:00']]);
      await addHoursEvidence(fixture, [['11:00:00', '15:00:00']], 1);
      const original = await hoursWriteState(fixture);
      const first = await pointsReviewer(label + '-first', true);
      const final = await pointsReviewer(label + '-final', false);
      const draft = await request(httpServer(app))
        .post('/api/app/v1/my/managed-activities/' + activityId + '/settlement/generate')
        .set('Authorization', actorAuthHeader)
        .send({ operationKey: label + '-generate' })
        .expect(200);
      const submitted = await submitForWithdrawal(
        { ...fixture, draftVersion: draft.body.data.settlementVersion as number },
        label + '-submit',
      ).expect(200);
      const initialId = submitted.body.data.settlementVersionId as string;
      const admin = '/api/admin/v1/attendance-settlements/';
      const review = (id: string, stage: string, auth: string, body: object) =>
        request(httpServer(app))
          .post(admin + id + '/' + stage + '-approve')
          .set('Authorization', auth)
          .send(body);
      const read = async (id: string) =>
        prisma.participantSettlementResultRevision.findMany({
          where: { settlementVersionId: id },
          orderBy: { participationIdentityId: 'asc' },
        });
      const initial = await read(initialId);
      const value = (rows: typeof initial, identityId: string) => {
        const row = rows.find((r) => r.participationIdentityId === identityId)!;
        return [
          row.recognizedServiceHours.toFixed(2),
          row.calculatedContributionPoints.toFixed(2),
          row.recognizedContributionPoints.toFixed(2),
          row.adjustmentReason,
        ];
      };
      expect(value(initial, target.identityId)).toEqual(['5.00', '2.00', '2.00', null]);
      expect(value(initial, neighbor.identityId)).toEqual(['4.00', '2.00', '2.00', null]);
      const change = (recognizedContributionPoints: number, reason: string) => ({
        participationIdentityId: target.identityId,
        recognizedContributionPoints,
        reason,
      });
      const firstBody = {
        ...(await withdrawalSnapshot(initialId)),
        operationKey: label + '-approve-first',
        contributionChanges: [change(3, '一审核三')],
      };
      await review(initialId, 'first', final.auth, firstBody).expect(403);
      const approved = await review(initialId, 'first', first.auth, firstBody).expect(200);
      const firstId = approved.body.data.settlementVersionId as string;
      expect(firstId).not.toBe(initialId);
      const reviewed = await read(firstId);
      expect(value(reviewed, target.identityId)).toEqual(['5.00', '2.00', '3.00', '一审核三']);
      const snapshot = await withdrawalSnapshot(firstId);
      const finalBody = {
        ...snapshot,
        operationKey: label + '-approve-final',
        ...(points === undefined ? {} : { contributionChanges: [change(points, '终审核零')] }),
      };
      const approve = (extra: object = {}, auth = final.auth) =>
        review(firstId, 'final', auth, { ...finalBody, ...extra });
      const state = async () => ({
        run: await prisma.attendanceSettlementRun.findUniqueOrThrow({ where: { activityId } }),
        versions: await prisma.attendanceSettlementVersion.count({
          where: { settlementRun: { activityId } },
        }),
        votes: await prisma.settlementReviewAction.count({
          where: { settlementVersion: { settlementRun: { activityId } } },
        }),
        batches: await prisma.ledgerPostingBatch.count({
          where: { settlementRun: { activityId } },
        }),
        entries: await prisma.participationLedgerEntry.count({ where: { activityId } }),
      });
      const before = await state();
      expect(before).toMatchObject({
        run: { statusCode: 'pending_final_review' },
        votes: 1,
        batches: 0,
        entries: 0,
      });
      if (points === 0) {
        expect((await approve({}, actorAuthHeader)).body.code).toBe(
          BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN.code,
        );
        expect((await approve({}, first.auth)).body.code).toBe(
          BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN.code,
        );
        expect((await approve({ contentHash: firstBody.contentHash })).body.code).toBe(
          BizCode.SETTLEMENT_REVIEW_CONTENT_HASH_CHANGED.code,
        );
        expect((await review(initialId, 'final', final.auth, finalBody)).body.code).toBe(
          BizCode.SETTLEMENT_REVIEW_EXPECTED_VERSION_MISMATCH.code,
        );
        await approve({ contributionChanges: [change(0, '  ')] }).expect(400);
        await approve({ recognizedServiceHours: 8 }).expect(400);
        await approve({
          contributionChanges: [{ ...change(0, '改时长'), recognizedServiceHours: 4 }],
        }).expect(400);
        await final.allow(false);
        await approve().expect(403);
        await final.allow(true);
        expect(await state()).toEqual(before);
      }

      const result = await approve();
      if (result.status !== 200) {
        expect(await state()).toEqual(before);
        expect(await read(firstId)).toEqual(reviewed);
      }
      expect({ status: result.status, code: result.body.code }).toEqual({ status: 200, code: 0 });
      const id = result.body.data.settlementVersionId as string;
      const batch = result.body.data.ledgerPostingBatchId as string;
      expect(result.body.data).toMatchObject({
        stageCode: 'final',
        versionStatusAfter: 'approved',
        runStatusAfter: 'posting',
        ledgerPostingBatchStatus: 'preparing',
        replayed: false,
      });
      const effective = await read(id);
      expect(value(effective, target.identityId)).toEqual([
        '5.00',
        '2.00',
        points === 0 ? '0.00' : '3.00',
        points === 0 ? '终审核零' : '一审核三',
      ]);
      expect(value(effective, neighbor.identityId)).toEqual(value(initial, neighbor.identityId));
      expect(await read(initialId)).toEqual(initial);
      expect(await read(firstId)).toEqual(reviewed);
      const version = await prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id } });
      expect(version).toMatchObject({ statusCode: 'approved', createdByUserId: actorUserId });
      expect(await state()).toMatchObject({
        run: { statusCode: 'posting', currentSubmittedVersion: version.version },
        versions: before.versions + (points === 0 ? 1 : 0),
        votes: 2,
        batches: 1,
        entries: 0,
      });
      if (points === 0) {
        expect(id).not.toBe(firstId);
        expect(version.priorVersionId).toBe(firstId);
        expect(version.contentHash).not.toBe(snapshot.contentHash);
        const audit = await prisma.auditLog.findFirstOrThrow({
          where: {
            resourceId: activityId,
            actorUserId: final.id,
            event: 'activity.publish',
            context: { path: ['extra', 'originalSettlementVersionId'], equals: firstId },
          },
        });
        expect(audit.context).toMatchObject({
          extra: {
            operation: 'settlement-final-review',
            settlementVersionId: id,
            firstReviewerUserId: first.id,
            originalContentHash: snapshot.contentHash,
            contentHash: version.contentHash,
            replayed: false,
            contributionChanges: [
              {
                participationIdentityId: target.identityId,
                calculated: '2.00',
                before: '3.00',
                after: '0.00',
                originalAdjustmentReason: '一审核三',
                reason: '终审核零',
              },
            ],
          },
        });
        await final.allow(false);
        await approve().expect(403);
        await final.allow(true);
        expect((await approve({ contributionChanges: [change(0, '理由已变')] })).body.code).toBe(
          BizCode.SETTLEMENT_REVIEW_OPERATION_KEY_CONFLICT.code,
        );
      } else expect(id).toBe(firstId);
      const detail = await request(httpServer(app))
        .get(admin + id + '/review-detail')
        .set('Authorization', first.auth)
        .expect(200);
      expect(detail.body.data).toMatchObject({
        isCurrentUserFirstReviewer: true,
        results: {
          items: expect.arrayContaining([
            expect.objectContaining({
              participationIdentityId: target.identityId,
              submittedContributionPoints: '2.00',
              firstReviewContributionPoints: '3.00',
              firstReviewAdjustmentReason: '一审核三',
              recognizedContributionPoints: points === 0 ? '0.00' : '3.00',
              recognizedServiceHours: '5.00',
            }),
          ]),
        },
      });
      const replay = async () => {
        const res = await approve().expect(200);
        expect(res.body.data).toMatchObject({
          replayed: true,
          reviewActionId: result.body.data.reviewActionId,
          settlementVersionId: id,
          ledgerPostingBatchId: batch,
        });
      };
      await replay();
      const firstReplay = await review(initialId, 'first', first.auth, firstBody).expect(200);
      expect(firstReplay.body.data).toMatchObject({
        settlementVersionId: firstId,
        reviewActionId: approved.body.data.reviewActionId,
        replayed: true,
        runStatusAfter: 'posting',
      });
      await review(initialId, 'first', first.auth, {
        ...firstBody,
        operationKey: label + '-stale-first',
      }).expect(409);
      const preparation = app.get(LedgerPreparationService);
      const job = await preparation.ensurePrepareJob(batch);
      for (const item of await prisma.activityBatchJobItem.findMany({
        where: { jobId: job.jobId },
      }))
        await preparation.prepareChunk(job.jobId, item.id);
      expect(await preparation.finalize(job.jobId)).toMatchObject({ batchStatus: 'ready' });
      const committer = app.get(LedgerReadyBatchCommitter);
      expect(await committer.commitReadyBatch(batch)).toMatchObject({ replayed: false });
      const postedRows = async () => {
        const posting = await prisma.ledgerPostingBatch.findUniqueOrThrow({
          where: { id: batch },
          select: {
            statusCode: true,
            settlementVersionId: true,
            settlementRun: { select: { activityId: true } },
          },
        });
        expect(posting).toEqual({
          statusCode: 'committed',
          settlementVersionId: id,
          settlementRun: { activityId },
        });
        const rows = await prisma.participationLedgerEntry.findMany({
          where: { OR: [{ activityId }, { postingBatchId: batch }] },
          orderBy: { id: 'asc' },
        });
        for (const person of participants) {
          expect(rows.some((row) => row.participationIdentityId === person.identityId)).toBe(true);
        }
        for (const row of rows) {
          const person = participants.find((p) => p.identityId === row.participationIdentityId);
          const voted = effective.find(
            (r) => r.participationIdentityId === row.participationIdentityId,
          );
          expect(person).toBeDefined();
          expect(voted).toBeDefined();
          expect(row).toMatchObject({
            activityId,
            postingBatchId: batch,
            memberId: person?.memberId,
            resultRevisionId: voted?.id,
          });
        }
        const history = await read(firstId);
        expect(history.map((r) => [r.id, r.participationIdentityId, r.revision])).toEqual(
          reviewed.map((r) => [r.id, r.participationIdentityId, r.revision]),
        );
        for (const person of participants) {
          expect(value(history, person.identityId)).toEqual(value(reviewed, person.identityId));
        }
        return rows;
      };
      const posted = await postedRows();
      expect(await committer.commitReadyBatch(batch)).toMatchObject({ replayed: true });
      expect(await postedRows()).toEqual(posted);
      await replay();
      expect(await postedRows()).toEqual(posted);
      expect(await state()).toMatchObject({
        run: { statusCode: 'posted', currentPostedVersion: version.version },
        votes: 2,
        batches: 1,
      });
      const entries = await prisma.participationLedgerEntry.findMany({ where: { activityId } });
      for (const person of participants) {
        const rows = entries.filter((row) => row.participationIdentityId === person.identityId);
        const voted = effective.find((row) => row.participationIdentityId === person.identityId)!;
        expect(rows.length).toBeGreaterThan(0);
        expect(
          rows.every((row) => row.resultRevisionId === voted.id && row.postingBatchId === batch),
        ).toBe(true);
        const total = (
          key: 'serviceHoursDelta' | 'recognizedPointsDelta' | 'creditedPointsDelta',
        ) => rows.reduce((sum, row) => sum.plus(row[key]), new Prisma.Decimal(0));
        expect(total('serviceHoursDelta').eq(voted.recognizedServiceHours)).toBe(true);
        expect(total('recognizedPointsDelta').eq(voted.recognizedContributionPoints)).toBe(true);
        expect(total('creditedPointsDelta').eq(voted.recognizedContributionPoints)).toBe(true);
      }
      expect((await hoursWriteState(fixture)).events).toEqual(original.events);
    },
  );

  it('核零终退后只认本轮原因，撤回再送保留核分来源和原单，三人分离', async () => {
    const fixture = await createSettlementFixture();
    const { activityId, draftVersion, evidenceSealId } = fixture;
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    await appointSubmitter(activityId);
    const first = await reviewerAuth('withdraw-zero-first', activityId, 'first');
    const final = await reviewerAuth('withdraw-zero-final', activityId, 'final');
    const base = '/api/app/v1/my/managed-activities/' + activityId + '/settlement';
    const read = async (id: string, confirm = false) =>
      (
        await request(httpServer(app))
          .get(base + '/versions/' + id + (confirm ? '?includeDraftConfirmation=true' : ''))
          .set('Authorization', actorAuthHeader)
          .expect(200)
      ).body.data;
    const paper = async (): Promise<AppSettlementDraftConfirmationDto> =>
      (await read(fixture.draftVersionId, true)).draftConfirmation;
    const submit = async (key: string, hash: string, id?: string) =>
      request(httpServer(app))
        .post(base + (id ? '/versions/' + id + '/resubmit' : '/submit'))
        .set('Authorization', actorAuthHeader)
        .send({
          expectedDraftVersion: draftVersion,
          evidenceSealId,
          confirmation: true,
          operationKey: key,
          expectedDraftHash: hash,
        });
    const review = async (id: string, auth: string, action: string, extra: object = {}) => {
      const {
        evidenceSealId,
        evidenceRevision,
        workflowRevision,
        populationRevision,
        contentHash,
      } = (await read(id)).version;
      return request(httpServer(app))
        .post('/api/admin/v1/attendance-settlements/' + id + '/' + action)
        .set('Authorization', auth)
        .send({
          evidenceSealId,
          evidenceRevision,
          workflowRevision,
          populationRevision,
          contentHash,
          operationKey:
            action + '-' + id + '-' + (auth === first ? 'a' : auth === final ? 'b' : 'c'),
          ...extra,
        });
    };
    const accepted = (
      response: Awaited<ReturnType<typeof submit>>,
      key: string,
      replayed = false,
    ) => {
      const { status, body } = response;
      expect({ key, status, code: body.code }).toEqual({ key, status: 200, code: 0 });
      expect(body.data).toMatchObject({
        activityId,
        evidenceSealId,
        settlementVersionId: expect.stringMatching(/\S/),
        replayed,
      });
      return body.data.settlementVersionId as string;
    };
    const initial = accepted(await submit('zero-init', (await paper()).hash), 'zero-init');
    const approved = await review(initial, first, 'first-approve', {
      contributionChanges: [
        {
          participationIdentityId: fixture.participants[0].identityId,
          recognizedContributionPoints: 0,
          reason: '一审核零',
        },
      ],
    });
    expect(approved.status).toBe(200);
    expect(approved.body.code).toBe(0);
    expect(approved.body.data).toMatchObject({
      activityId,
      settlementVersionId: expect.stringMatching(/\S/),
      replayed: false,
    });
    const adjusted = approved.body.data.settlementVersionId as string;
    expect(adjusted).not.toBe(initial);
    expect((await review(adjusted, first, 'final-return', { note: '不能兼审' })).body.code).toBe(
      20064,
    );
    expect(
      (await review(adjusted, actorAuthHeader, 'final-return', { note: '不可自审' })).body.code,
    ).toBe(20063);
    expect((await review(adjusted, final, 'final-return', { note: '本轮请核到离' })).status).toBe(
      200,
    );
    const frozen = await read(adjusted);
    const returned = await paper();
    expect(returned).toMatchObject({ returnedVersionId: adjusted, returnReason: '本轮请核到离' });
    const second = accepted(await submit('zero-again', returned.hash, adjusted), 'zero-again');
    expect((await review(second, first, 'first-return', { note: '最新请核名单' })).status).toBe(
      200,
    );
    const latest = await paper();
    expect(latest).toMatchObject({ returnedVersionId: second, returnReason: '最新请核名单' });
    expect((await submit('zero-old', returned.hash, adjusted)).status).toBe(409);
    expect((await submit('zero-old-hash', returned.hash, second)).status).toBe(409);
    const pending = accepted(await submit('zero-current', latest.hash, second), 'zero-current');
    const workbench = async () =>
      (await request(httpServer(app)).get(base).set('Authorization', actorAuthHeader).expect(200))
        .body.data;
    await expectBeforeTimeCutover(fixture, pending);
    expect((await workbench()).submitted.id).toBe(pending);
    const { contentHash, evidenceRevision, populationRevision, workflowRevision } = (
      await read(pending)
    ).version;
    const cancel = () =>
      request(httpServer(app))
        .post(base + '/versions/' + pending + '/withdraw')
        .set('Authorization', actorAuthHeader)
        .send({
          operationKey: 'withdraw-zero',
          contentHash,
          evidenceSealId,
          evidenceRevision,
          populationRevision,
          workflowRevision,
        });
    await cancel().expect(200);
    expect(await workbench()).toMatchObject({
      run: { statusCode: 'drafting' },
      withdrawnVersionId: pending,
      draft: { id: fixture.draftVersionId },
    });
    const fresh = await paper();
    expect(fresh).toMatchObject({ returnedVersionId: null, returnReason: null });
    expect(fresh.hash).not.toBe(latest.hash);
    expect(fresh.items[0]).toMatchObject({
      recognizedContributionPoints: 0,
      adjustmentReason: '一审核零',
    });
    expect((await submit('zero-stale', latest.hash)).status).toBe(409);
    const edited = await patchDraftItem(fixture, fixture.participants[0].identityId, draftVersion, {
      recognizedServiceHours: 2,
      recognizedContributionPoints: 0,
      reason: '再次核对到离',
    });
    expect(edited.status).toBe(200);
    const confirmed = await paper();
    expect(confirmed.items[0].recognizedContributionPoints).toBe(0);
    expect((await cancel().expect(200)).body.data.replayed).toBe(true);
    expect(await paper()).toEqual(confirmed);
    const state = async () => ({
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { activityId },
        include: {
          versions: {
            orderBy: { version: 'asc' },
            include: { resultRevisions: { orderBy: { id: 'asc' } } },
          },
        },
      }),
      receipts: await prisma.attendanceSettlementWithdrawalReceipt.findMany({
        where: { activityId },
        select: { settlementVersionId: true, operationKey: true },
      }),
      audits: await prisma.auditLog.findMany({
        where: { resourceType: 'activity', resourceId: activityId },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
      intents: await prisma.notificationOutboxIntent.findMany({
        where: { aggregateId: activityId },
        select: { id: true },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await state();
    expect(before.receipts).toEqual([
      { settlementVersionId: pending, operationKey: 'withdraw-zero' },
    ]);
    for (const [key, expectedCode] of [
      ['withdraw-zero', 20061],
      ['zero-new', 20060],
    ] as const) {
      const { status, body } = await submit(key, confirmed.hash);
      const outcome = { key, status, code: body.code, empty: body.data === null };
      console.info('withdrawal submit rejection', outcome);
      expect(outcome).toEqual({ key, status: 409, code: expectedCode, empty: true });
      expect(await state()).toEqual(before);
    }

    const draft = before.run.versions.find((v) => v.id === fixture.draftVersionId)!;
    expect(draft.resultRevisions[0].exceptionFlagsJson).toMatchObject({
      blockers: ['contribution_points_zero_no_effective_rule'],
    });
    expect(before.run.versions.some((v) => v.operationKey === 'zero-new')).toBe(false);
    // 拒绝未产生提交版本。补规则后重新编辑、重新确认，另起操作号，只重放成功请求。
    const { activityTypeCode } = await prisma.activity.findUniqueOrThrow({
      where: { id: activityId },
    });
    await prisma.contributionRule.create({
      data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 3, status: 'ACTIVE' },
    });
    await patchDraftItem(fixture, fixture.participants[0].identityId, draftVersion, {
      recognizedServiceHours: 2,
      recognizedContributionPoints: 9,
      reason: '补齐规则后再次核对到离',
    }).expect(200);
    const ready = await paper();
    expect(ready.hash).not.toBe(confirmed.hash);
    expect(ready.items[0].recognizedContributionPoints).toBe(0);
    const key = 'zero-after-rule';
    const next = accepted(await submit(key, ready.hash), key);
    expect(next).not.toBe(pending);
    expect(accepted(await submit(key, ready.hash), key, true)).toBe(next);
    expect((await read(next)).version.priorVersionId).toBe(pending);
    const selfReview = await review(next, actorAuthHeader, 'first-approve');
    expect(selfReview.status).toBe(409);
    expect(selfReview.body.code).toBe(20062);
    expect((await cancel().expect(200)).body.data.replayed).toBe(true);
    expect((await workbench()).submitted.id).toBe(next);
    expect((await read(adjusted)).version).toEqual(frozen.version);
    const result = await prisma.participantSettlementResultRevision.findFirstOrThrow({
      where: {
        settlementVersionId: next,
        participationIdentityId: fixture.participants[0].identityId,
      },
    });
    expect(result.recognizedContributionPoints.toNumber()).toBe(0);
    expect(result.adjustmentReason).toBe(ready.items[0].adjustmentReason);
  });

  it.each(['fresh', 'replay'])('等活动锁后已移交给别人，原负责人协办不得撤回 %s', async (kind) => {
    const fixture = await createSettlementFixture();
    const { activityId } = fixture;
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    const assignment = await appointSubmitter(activityId);
    const initial = (await submitForWithdrawal(fixture, 'transfer-' + activityId).expect(200)).body
      .data.settlementVersionId as string;
    const context = await withdrawalSnapshot(initial);
    const key = 'withdraw-' + initial;
    const cancel = (operationKey: string) =>
      request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activityId +
            '/settlement/versions/' +
            initial +
            '/withdraw',
        )
        .set('Authorization', actorAuthHeader)
        .send({ ...context, operationKey });
    if (kind === 'replay') await cancel(key).expect(200);
    const state = async () => ({
      ...(await hoursWriteState(fixture)),
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { activityId },
        include: { versions: { orderBy: { version: 'asc' } } },
      }),
    });
    const before = await state();
    const waiting = await transferWhileWaiting(fixture, assignment, () => cancel(key));
    const former = (
      await request(httpServer(app))
        .get('/api/app/v1/my/managed-activities/' + activityId + '/settlement')
        .set('Authorization', actorAuthHeader)
        .expect(200)
    ).body.data;
    expect(former.submitted.id).toBe(initial);
    expect(former).not.toHaveProperty('withdrawableVersionId');
    for (const response of [waiting, await cancel(key), await cancel('new-' + activityId)]) {
      expect(response.status).toBe(403);
      expect(response.body.code).toBe(BizCode.RBAC_FORBIDDEN.code);
    }
    expect(await state()).toEqual(before);
  });

  it.each(['closed', 'posted', 'posting', 'pending_final_review', 'correction_open'])(
    '非待一审 %s 即使存在提交指针也不撤回',
    async (runStatus) => {
      const fixture = await createSettlementFixture({ runStatus, submittedStatus: 'submitted' });
      const { activityId, submittedVersionId, evidenceSealId } = fixture;
      await appointSubmitter(activityId);
      const state = async () => ({
        ...(await hoursWriteState(fixture)),
        run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
          where: { activityId },
          include: { versions: { orderBy: { version: 'asc' } } },
        }),
      });
      const before = await state();
      expect(before.run.statusCode).toBe(runStatus);
      await request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activityId +
            '/settlement/versions/' +
            submittedVersionId +
            '/withdraw',
        )
        .set('Authorization', actorAuthHeader)
        .send({
          operationKey: 'terminal-' + activityId,
          evidenceSealId,
          contentHash: before.run.versions.at(-1)!.contentHash,
          evidenceRevision: 0,
          populationRevision: 0,
          workflowRevision: 0,
        })
        .expect(409);
      expect(await state()).toEqual(before);
    },
  );

  it('两轮退回没有改稿或重封时，仅最新轮的新确认可送审，同轮丢回执不重复办理', async () => {
    const fixture = await createSettlementFixture();
    const { activityId, draftVersion, evidenceSealId } = fixture;
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    await appointSubmitter(activityId);
    const reviewer = await createTestUser(app, {
      username: 'return-round-reviewer',
      role: Role.SUPER_ADMIN,
    });
    const member = await prisma.member.create({
      data: {
        memberNo: 'return-round-reviewer',
        ...memberIdentityData('退回复核'),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
    });
    await prisma.user.update({ where: { id: reviewer.id }, data: { memberId: member.id } });
    await grantReview(app, reviewDepartmentId, activityId, reviewer.id, 'first');
    const reviewAuth = (await loginAs(app, reviewer.username)).authHeader;
    const send = (returned: string | null, operationKey: string) =>
      request(httpServer(app))
        .post(
          '/api/app/v1/my/managed-activities/' +
            activityId +
            '/settlement/' +
            (returned ? 'versions/' + returned + '/resubmit' : 'submit'),
        )
        .set('Authorization', actorAuthHeader)
        .send({
          expectedDraftVersion: draftVersion,
          evidenceSealId,
          operationKey,
          confirmation: true,
        });
    const sendBack = async (id: string, note: string) => {
      const snapshot = await prisma.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id },
        select: {
          evidenceSealId: true,
          contentHash: true,
          evidenceRevision: true,
          populationRevision: true,
          workflowRevision: true,
        },
      });
      await request(httpServer(app))
        .post('/api/admin/v1/attendance-settlements/' + id + '/first-return')
        .set('Authorization', reviewAuth)
        .send({ ...snapshot, operationKey: 'return-' + id, note })
        .expect(200);
    };
    const state = async () => ({
      ...(await hoursWriteState(fixture)),
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { activityId },
        include: {
          versions: {
            orderBy: { version: 'asc' },
            include: { resultRevisions: { orderBy: { id: 'asc' } } },
          },
        },
      }),
    });
    const initial = (await send(null, 'submit-initial').expect(200)).body.data
      .settlementVersionId as string;
    await sendBack(initial, '核对本场名单');
    const retry = async (id: string, key: string) => {
      const before = await state();
      const responses = await Promise.all([send(id, key).expect(200), send(id, key).expect(200)]);
      const after = await state();
      expect(responses.map((r) => r.body.data.replayed).sort()).toEqual([false, true]);
      const accepted = responses[0].body.data.settlementVersionId as string;
      expect(responses[1].body.data.settlementVersionId).toBe(accepted);
      expect(after.run.versions).toHaveLength(before.run.versions.length + 1);
      expect(after.run.statusCode).toBe('pending_first_review');
      expect(after.run.versions.at(-1)).toMatchObject({
        id: accepted,
        priorVersionId: id,
        statusCode: 'submitted',
      });
      expect(after.run.versions.at(-1)?.resultRevisions).toHaveLength(before.results.length);
      return accepted;
    };
    // 先停在旧页已过入口检查、尚未取得活动锁的位置。第一台随后受理，
    // 新的退回在下方先排队。只注入请求时序，数据库和业务调用仍走原路径。
    const submitter = app.get(SettlementSubmitService);
    const submit = submitter.submit.bind(submitter);
    let release!: () => void;
    const latch = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    const gate = jest.spyOn(submitter, 'submit').mockImplementationOnce(async (...args) => {
      entered = true;
      await latch;
      return submit(...args);
    });
    const stale = send(initial, 'submit-wait-stale').then((r) => r);
    let second!: string;
    try {
      await waitFor(() => Promise.resolve(entered), {
        timeoutMs: 3000,
        message: '旧页没有通过重提入口',
      });
      second = await retry(initial, 'submit-round-one');
      // 先让本轮退回排在活动锁上，再让仍打开上一轮的负责人排在退回之后。
      // 两个请求都经过真实入口，只有前一个能结束本轮，后一个必须读到新的指针。
      let returning!: Promise<void>;
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE`;
          const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          const waiter = async (blockingPid: number) =>
            (
              await tx.$queryRaw<{ pid: number }[]>`
        SELECT pid FROM pg_locks WHERE NOT granted AND ${blockingPid}=ANY(pg_blocking_pids(pid))
      `
            )[0]?.pid;
          returning = sendBack(second, '再次核对岗位');
          await waitFor(async () => !!(await waiter(pid)), {
            timeoutMs: 3000,
            message: '退回未等待活动锁',
          });
          const reviewerPid = await waiter(pid);
          release();
          await waitFor(async () => !!(await waiter(reviewerPid)), {
            timeoutMs: 3000,
            message: '旧页重提未排在新退回之后',
          });
        },
        { timeout: 10000 },
      );
      await returning;
    } finally {
      release();
      gate.mockRestore();
    }
    const late = await stale;
    expect(late.status).toBe(409);
    expect(late.body.code).toBe(BizCode.SETTLEMENT_RESUBMIT_VERSION_NOT_RETURNED.code);
    const replay = await send(initial, 'submit-round-one').expect(200);
    expect(replay.body.data).toMatchObject({ settlementVersionId: second, replayed: true });
    const before = await state();
    expect(before.run.versions.at(-1)?.returnReason).toBe('再次核对岗位');
    for (const [id, key, code] of [
      [second, 'submit-round-one', BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT],
      [null, 'submit-round-one', BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT],
      [initial, 'submit-initial', BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT],
      [null, 'submit-bypass', BizCode.SETTLEMENT_SUBMIT_RUN_STATUS_INVALID],
      [initial, 'submit-stale', BizCode.SETTLEMENT_RESUBMIT_VERSION_NOT_RETURNED],
    ] as const) {
      const denied = await send(id, key).expect(409);
      expect(denied.body.code).toBe(code.code);
    }
    expect(await state()).toEqual(before);
    const audit = jest
      .spyOn(app.get(SettlementSubmitAuditRecorder), 'log')
      .mockRejectedValueOnce(new Error('fail after enqueue'));
    try {
      await send(second, 'submit-round-two').expect(500);
      expect(audit).toHaveBeenCalledTimes(1);
    } finally {
      audit.mockRestore();
    }
    expect(await state()).toEqual(before);
    const third = await retry(second, 'submit-round-two');
    await sendBack(third, '本场名单另一处需核对');
    const beforeRace = await state();
    // 失败不占用操作号，两台设备不同号同轮确认只能办理一次。
    const race = await Promise.all([
      send(third, 'submit-round-three'),
      send(third, 'submit-other-device'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(race.find((r) => r.status === 409)?.body.code).toBe(
      BizCode.SETTLEMENT_SUBMIT_RUN_STATUS_INVALID.code,
    );
    const accepted = race.find((r) => r.status === 200)!.body.data;
    const after = await state();
    expect(after.run.versions).toHaveLength(beforeRace.run.versions.length + 1);
    expect(after.run.versions.at(-1)).toMatchObject({
      id: accepted.settlementVersionId,
      priorVersionId: third,
      statusCode: 'submitted',
    });
    expect(
      after.run.versions
        .at(-1)
        ?.resultRevisions.map((r) => r.baseResultRevisionId)
        .sort(),
    ).toEqual(beforeRace.results.map((r) => r.id).sort());
    expect(after.outboxCount).toBe(beforeRace.outboxCount + 1);
    expect(
      await prisma.notificationOutboxIntent.count({
        where: {
          aggregateId: activityId,
          eventKey: 'settlement-submit:' + accepted.settlementVersionId,
        },
      }),
    ).toBe(1);
  });

  it('resubmit 在 returned 后创建新的 SettlementVersion，而不是复活旧版', async () => {
    const fixture = await createSettlementFixture({ submittedStatus: 'returned' });
    await addHoursEvidence(fixture, [['00:00:00', '02:00:00']]);
    await appointSubmitter(fixture.activityId);
    const before = await prisma.attendanceSettlementVersion.count({
      where: { settlementRun: { activityId: fixture.activityId } },
    });

    const response = await request(httpServer(app))
      .post(
        `/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/versions/${fixture.submittedVersionId}/resubmit`,
      )
      .set('Authorization', actorAuthHeader)
      .send({
        operationKey: `batch2-9a-resubmit-${sequence}`,
        expectedDraftVersion: fixture.draftVersion,
        evidenceSealId: fixture.evidenceSealId,
        confirmation: true,
      });

    expect(response.status).toBe(200);
    expect(response.body.data.settlementVersionId).not.toBe(fixture.submittedVersionId);
    await expect(
      prisma.attendanceSettlementVersion.count({
        where: { settlementRun: { activityId: fixture.activityId } },
      }),
    ).resolves.toBe(before + 1);
  });
});
