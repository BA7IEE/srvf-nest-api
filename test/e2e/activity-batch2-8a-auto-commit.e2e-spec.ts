import { randomUUID } from 'node:crypto';

import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MemberStatus, Role, UserStatus } from '@prisma/client';
import request from 'supertest';

import type { CurrentUserPayload } from '../../src/common/decorators/current-user.decorator';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { BizException } from '../../src/common/exceptions/biz.exception';
import { PrismaService } from '../../src/database/prisma.service';
import {
  ACTIVITY_BATCH_RETRY_BACKOFF_MS,
  ActivityBatchWorker,
} from '../../src/modules/activities/activity-batch.worker';
import { ActivityBatchWorkerModule } from '../../src/modules/activities/activity-batch-worker.module';
import { LedgerPreparationService } from '../../src/modules/activities/ledger-preparation.service';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { SettlementDraftDispatchService } from '../../src/modules/activities/settlement-draft-dispatch.service';
import type { SettlementReviewExpectation } from '../../src/modules/activities/settlement-review-comparison';
import { StorageConsistencyWorkerModule } from '../../src/modules/attachments/storage-consistency-worker.module';
import { NotificationOutboxWorkerModule } from '../../src/modules/notifications/notification-outbox-worker.module';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { designateReviewDepartment, grantReview } from './ordinary-settlement-review.setup';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const SESSION_START = new Date('2020-03-01T01:00:00.000Z');
const SESSION_END = new Date('2020-03-01T05:00:00.000Z');
const SEAL_AT = new Date('2020-03-01T09:00:00.000Z');

interface InitialFixture {
  tag: string;
  activityId: string;
  sessionId: string;
  sealId: string;
  ownerMemberId: string;
  memberIds: string[];
  identityIds: string[];
}

interface ReviewedFixture extends InitialFixture {
  settlementVersionId: string;
  batchId: string;
  expectation: SettlementReviewExpectation;
}

interface HttpActor extends CurrentUserPayload {
  authHeader: string;
}

describe('第 2 批第 ⑧a 刀 —— generate dispatch → worker auto commit → closure', () => {
  let app: INestApplication;
  let notificationContext: INestApplicationContext;
  let storageContext: INestApplicationContext;
  let prisma: PrismaService;
  let reviewDepartmentId: string;
  let drafts: SettlementDraftDispatchService;
  let notificationActivityWorker: ActivityBatchWorker;
  let storageActivityWorker: ActivityBatchWorker;
  let notificationCommitter: LedgerReadyBatchCommitter;
  let notificationPreparation: LedgerPreparationService;
  let ledgerQuery: LedgerQueryService;

  let submitter: HttpActor;
  let firstReviewer: HttpActor;
  let finalReviewer: HttpActor;
  let organizationId: string;
  let sequence = 0;

  const auditMeta = { requestId: 'activity-batch2-8a-e2e', ip: null, ua: null };

  beforeAll(async () => {
    // 第 7 批第 ③ 刀 —— 活动 v1.1 单一 cutover gate(合同 §16.2)。本 spec 驱动的是
    // **结算真相链**(打卡 / 封场 / 结算 / 账本 / 关账 / 更正),那条链按定义只在闸开时存在;
    // 闸关(默认 = 今天的行为)时这些写入口一律回 20153。故此处显式置真,
    // **断言一字未改** —— 改的只是这个 spec 声明自己跑在哪一侧闸。
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    drafts = app.get(SettlementDraftDispatchService);
    ledgerQuery = app.get(LedgerQueryService);

    submitter = await makeActor('batch2-8a-submitter');
    firstReviewer = await makeActor('batch2-8a-first');
    finalReviewer = await makeActor('batch2-8a-final');
    const root = await prisma.organization.create({
      data: { name: '第 ⑧a 刀测试根组织', nodeTypeCode: 'activity-batch2-8a-root' },
      select: { id: true },
    });
    const organization = await prisma.organization.create({
      data: {
        name: '第 ⑧a 刀测试组织',
        nodeTypeCode: 'activity-batch2-8a-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
      ],
    });
    organizationId = organization.id;

    // 与两个真实进程入口相同的 application context。后面的成功与重试分别从这两个
    // context 取 worker 并真实 claim PostgreSQL job，不只做静态“已注册”断言。
    notificationContext = await NestFactory.createApplicationContext(
      NotificationOutboxWorkerModule,
      { logger: false },
    );
    storageContext = await NestFactory.createApplicationContext(StorageConsistencyWorkerModule, {
      logger: false,
    });
    reviewDepartmentId = await designateReviewDepartment(app);
    notificationActivityWorker = notificationContext
      .select(ActivityBatchWorkerModule)
      .get(ActivityBatchWorker, { strict: true });
    storageActivityWorker = storageContext
      .select(ActivityBatchWorkerModule)
      .get(ActivityBatchWorker, { strict: true });
    notificationCommitter = notificationContext
      .select(ActivityBatchWorkerModule)
      .get(LedgerReadyBatchCommitter, { strict: true });
    notificationPreparation = notificationContext
      .select(ActivityBatchWorkerModule)
      .get(LedgerPreparationService, { strict: true });
    const databaseNames = await Promise.all(
      [prisma, notificationContext.get(PrismaService), storageContext.get(PrismaService)].map(
        async (client) =>
          await client.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`,
      ),
    );
    expect(databaseNames.map((rows) => rows[0]?.name)).toEqual([
      databaseNames[0][0]?.name,
      databaseNames[0][0]?.name,
      databaseNames[0][0]?.name,
    ]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    await storageContext.close();
    await notificationContext.close();
    await app.close();
  });

  async function makeActor(username: string): Promise<HttpActor> {
    const user = await createTestUser(app, { username, role: Role.SUPER_ADMIN });
    const member = await prisma.member.create({
      data: {
        memberNo: `${username}-member`,
        ...memberIdentityData(`${username} 队员`),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    return {
      id: user.id,
      username: user.username,
      role: user.role,
      status: UserStatus.ACTIVE,
      memberId: member.id,
      authHeader: (await loginAs(app, username)).authHeader,
    };
  }

  async function createInitialFixture(
    populationSize: number,
    options: { withPunches?: boolean; withCapacity?: boolean } = {},
  ): Promise<InitialFixture> {
    sequence += 1;
    const tag = `batch2-8a-${sequence}`;
    const activity = await prisma.activity.create({
      data: {
        title: `第 ⑧a 刀活动 ${sequence}`,
        activityTypeCode: `${tag}-type`,
        organizationId,
        startAt: SESSION_START,
        endAt: SESSION_END,
        location: '深圳',
        statusCode: 'published',
      },
      select: { id: true },
    });
    const session = await prisma.activitySession.create({
      data: {
        activityId: activity.id,
        code: `${tag}-session`,
        name: `${tag} 场次`,
        startAt: SESSION_START,
        endAt: SESSION_END,
        locationText: '深圳',
        checkInOpenAt: new Date(SESSION_START.getTime() - 3600_000),
        checkInCloseAt: new Date(SESSION_START.getTime() + 3600_000),
        checkOutOpenAt: new Date(SESSION_START.getTime() + 2 * 3600_000),
        checkOutCloseAt: new Date(SESSION_END.getTime() + 3600_000),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
      select: { id: true },
    });

    const memberIds = Array.from({ length: populationSize }, () => randomUUID());
    const registrationIds = Array.from({ length: populationSize }, () => randomUUID());
    const identityIds = Array.from({ length: populationSize }, () => randomUUID());
    await prisma.member.createMany({
      data: memberIds.map((id, index) => ({
        id,
        memberNo: `${tag}-m${index}`,
        ...memberIdentityData(`${tag} 队员 ${index}`),
        gradeCode: 'level-2',
      })),
    });
    await prisma.activityRegistration.createMany({
      data: registrationIds.map((id, index) => ({
        id,
        activityId: activity.id,
        memberId: memberIds[index],
        statusCode: 'pass',
      })),
    });
    await prisma.activityParticipationIdentity.createMany({
      data: identityIds.map((id, index) => ({
        id,
        activityId: activity.id,
        sessionId: session.id,
        registrationId: registrationIds[index],
        memberId: memberIds[index],
        currentStatusCode: 'pass',
        populationIncluded: true,
      })),
    });

    if (!submitter.memberId) throw new Error('送审负责人缺少队员绑定');
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: submitter.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: submitter.id,
        source: 'publish',
      },
    });
    const seal = await prisma.evidenceSeal.create({
      data: {
        activityId: activity.id,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: SEAL_AT,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: populationSize,
        populationCountBySession: { [session.id]: populationSize },
        contentHash: `${tag}-seal-hash`,
        statusCode: 'active',
        sealedByUserId: submitter.id,
        sealedAt: SEAL_AT,
      },
      select: { id: true },
    });

    if (options.withPunches === true) {
      await prisma.contributionRule.create({
        data: {
          activityTypeCode: `${tag}-type`,
          attendanceRoleCode: 'member',
          pointsBelow: 1.5,
          status: 'ACTIVE',
        },
      });
      for (let index = 0; index < populationSize; index += 1) {
        for (const [eventIndex, eventTypeCode] of ['check_in', 'check_out'].entries()) {
          await prisma.attendancePunchEvent.create({
            data: {
              activityId: activity.id,
              sessionId: session.id,
              participationIdentityId: identityIds[index],
              memberId: memberIds[index],
              eventTypeCode,
              sourceCode: 'staff_scan',
              occurredAt: new Date(SESSION_START.getTime() + eventIndex * 4 * 3600_000),
              receivedAt: new Date(SESSION_START.getTime() + eventIndex * 4 * 3600_000),
              operatorUserId: submitter.id,
              eventKey: `${tag}-${index}-${eventTypeCode}`,
              requestHash: `${tag}-${index}-${eventTypeCode}-hash`,
              evidenceRevision: 0,
            },
          });
        }
      }
    }

    if (options.withCapacity === true) {
      const bucket = await prisma.activityCapacityBucket.create({
        data: {
          activityId: activity.id,
          scopeTypeCode: 'session_participation',
          scopeId: `${session.id}:${tag}`,
          capacity: Math.max(populationSize, 1),
          occupied: populationSize,
        },
        select: { id: true },
      });
      await prisma.capacityReservation.createMany({
        data: identityIds.map((identityId) => ({
          identityId,
          bucketId: bucket.id,
          reservationType: 'session_participation',
          status: 'active',
        })),
      });
    }

    return {
      tag,
      activityId: activity.id,
      sessionId: session.id,
      sealId: seal.id,
      ownerMemberId: submitter.memberId,
      memberIds,
      identityIds,
    };
  }

  async function generateSubmitAndReview(fixture: InitialFixture): Promise<ReviewedFixture> {
    // DoD 6:这一条闭环的所有**人发起**动作从 HTTP 进入；worker 自动提交仍在后面的
    // drainOnce，既不伪造请求也不直调 worker 的业务 service。
    const generatedResponse = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/generate`)
      .set('Authorization', submitter.authHeader)
      .send({ operationKey: `${fixture.tag}-generate` });
    expect(generatedResponse.status).toBe(200);
    const generated = generatedResponse.body.data as {
      outcome: string;
      settlementRunId: string;
      settlementVersionId: string;
      settlementVersion: number;
    };
    expect(generated.outcome).toBe('draft');

    const replayResponse = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/generate`)
      .set('Authorization', submitter.authHeader)
      .send({ operationKey: `${fixture.tag}-generate` });
    expect(replayResponse.status).toBe(200);
    expect(replayResponse.body.data).toMatchObject({
      outcome: 'draft',
      settlementVersionId: generated.settlementVersionId,
      replayed: true,
    });
    await expect(
      prisma.attendanceSettlementVersion.count({
        where: { settlementRunId: generated.settlementRunId, statusCode: 'draft' },
      }),
    ).resolves.toBe(1);

    const submittedResponse = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${fixture.activityId}/settlement/submit`)
      .set('Authorization', submitter.authHeader)
      .send({
        operationKey: `${fixture.tag}-submit`,
        expectedDraftVersion: generated.settlementVersion,
        evidenceSealId: fixture.sealId,
        confirmation: true,
      });
    expect(submittedResponse.status).toBe(200);
    const submitted = submittedResponse.body.data as {
      settlementVersionId: string;
      evidenceSealId: string;
      evidenceRevision: number;
      populationRevision: number;
      workflowRevision: number;
      contentHash: string;
    };
    const expectation: SettlementReviewExpectation = {
      evidenceSealId: submitted.evidenceSealId,
      evidenceRevision: submitted.evidenceRevision,
      populationRevision: submitted.populationRevision,
      workflowRevision: submitted.workflowRevision,
      contentHash: submitted.contentHash,
    };
    await grantReview(app, reviewDepartmentId, fixture.activityId, firstReviewer.id, 'first');
    await grantReview(app, reviewDepartmentId, fixture.activityId, finalReviewer.id, 'final');
    const firstResponse = await request(httpServer(app))
      .post(`/api/admin/v1/attendance-settlements/${submitted.settlementVersionId}/first-approve`)
      .set('Authorization', firstReviewer.authHeader)
      .send({ operationKey: `${fixture.tag}-first-review`, ...expectation });
    expect(firstResponse.status).toBe(200);

    const finalResponse = await request(httpServer(app))
      .post(`/api/admin/v1/attendance-settlements/${submitted.settlementVersionId}/final-approve`)
      .set('Authorization', finalReviewer.authHeader)
      .send({ operationKey: `${fixture.tag}-final-review`, ...expectation });
    expect(finalResponse.status).toBe(200);
    const final = finalResponse.body.data as { ledgerPostingBatchId: string | null };
    if (final.ledgerPostingBatchId === null) throw new Error('终审未创建 posting batch');
    return {
      ...fixture,
      settlementVersionId: submitted.settlementVersionId,
      batchId: final.ledgerPostingBatchId,
      expectation,
    };
  }

  async function consumeDraftPrerequisite(
    worker: ActivityBatchWorker,
    jobId: string,
    activityId: string,
  ) {
    expect(await worker.drainOnce()).toMatchObject({
      jobClaimed: true,
      jobId,
      itemsProcessed: 1,
      itemsFailed: 0,
    });
    const job = await prisma.activityBatchJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { items: true },
    });
    expect(job).toMatchObject({ statusCode: 'succeeded', total: 1, succeeded: 1, failed: 0 });
    expect(job.items).toHaveLength(1);
    expect(job.settlementVersionId).not.toBeNull();
    expect(job.items[0]).toMatchObject({
      statusCode: 'succeeded',
      resultReference: job.settlementVersionId,
    });
    expect(
      await prisma.attendanceSettlementVersion.findMany({
        where: { settlementRun: { activityId } },
        select: { id: true, sessionParticipationCount: true },
      }),
    ).toEqual([{ id: job.settlementVersionId, sessionParticipationCount: 501 }]);
  }

  async function drainUntilClaimed(worker: ActivityBatchWorker) {
    const first = await worker.drainOnce();
    if (first.jobClaimed) return { rounds: 1, result: first };
    const second = await worker.drainOnce({ now: new Date(Date.now() + 1_000) });
    return { rounds: 2, result: second };
  }

  it('>500 返回可幂等重放的 job；同 key 不同 payload 用具名码拒绝', async () => {
    const fixture = await createInitialFixture(501);
    const input = {
      activityId: fixture.activityId,
      operationKey: `${fixture.tag}-generate`,
      requestHash: `${fixture.tag}-generate-hash`,
    };

    const first = await drafts.generate(input, submitter, auditMeta);
    expect(first).toMatchObject({ outcome: 'job', statusCode: 'pending', replayed: false });
    const replay = await drafts.generate(input, submitter, auditMeta);
    expect(replay).toMatchObject({
      outcome: 'job',
      jobId: first.outcome === 'job' ? first.jobId : 'wrong-outcome',
      replayed: true,
    });
    await expect(
      prisma.attendanceSettlementVersion.count({
        where: { settlementRun: { activityId: fixture.activityId } },
      }),
    ).resolves.toBe(0);
    const conflict = await drafts
      .generate({ ...input, requestHash: `${input.requestHash}-changed` }, submitter, auditMeta)
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(conflict).toBeInstanceOf(BizException);
    expect((conflict as BizException).biz).toBe(BizCode.SETTLEMENT_DRAFT_OPERATION_KEY_CONFLICT);
    if (first.outcome !== 'job') throw new Error('large draft job required');
    await consumeDraftPrerequisite(storageActivityWorker, first.jobId, fixture.activityId);
  });

  it('AUD-0071 reserves only one 501-member generation for the same active seal', async () => {
    const sample = await createInitialFixture(501);
    const path = `/api/app/v1/my/managed-activities/${sample.activityId}/settlement`;
    const generate = (operationKey: string) =>
      request(httpServer(app))
        .post(`${path}/generate`)
        .set('Authorization', submitter.authHeader)
        .send({ operationKey });
    const keys = [`${sample.tag}-parallel-a`, `${sample.tag}-parallel-b`];
    const results = await Promise.all(keys.map(generate));
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const acceptedIndex = results.findIndex((result) => result.status === 200);
    const accepted = results[acceptedIndex];
    const rejected = results[1 - acceptedIndex];
    expectBizError(rejected, BizCode.SETTLEMENT_DRAFT_JOB_ALREADY_ACTIVE);
    expect(accepted.body.data).toMatchObject({
      outcome: 'job',
      statusCode: 'pending',
      replayed: false,
    });
    const jobId = accepted.body.data.jobId as string;
    const replay = await generate(keys[acceptedIndex]).expect(200);
    expect(replay.body.data).toMatchObject({ jobId, replayed: true });
    const report = await request(httpServer(app))
      .get(path)
      .set('Authorization', submitter.authHeader)
      .expect(200);
    expect(report.body.data).toMatchObject({
      draft: null,
      draftGenerationJob: { jobId, statusCode: 'pending', settlementVersionId: null },
    });
    expect(await prisma.activityBatchJob.count({ where: { activityId: sample.activityId } })).toBe(
      1,
    );
    await consumeDraftPrerequisite(storageActivityWorker, jobId, sample.activityId);
  });

  it('AUD-0071 a new seal and a terminal failure allow deliberate generation', async () => {
    const sample = await createInitialFixture(501);
    const path = `/api/app/v1/my/managed-activities/${sample.activityId}/settlement`;
    const generate = (operationKey: string) =>
      request(httpServer(app))
        .post(`${path}/generate`)
        .set('Authorization', submitter.authHeader)
        .send({ operationKey });
    const report = () =>
      request(httpServer(app)).get(path).set('Authorization', submitter.authHeader).expect(200);
    const old = await generate(`${sample.tag}-old-seal`).expect(200);
    // Model a legitimate new active seal without running an unrelated attendance edit flow.
    await prisma.$transaction(async (tx) => {
      await tx.activityEvidenceState.create({
        data: { activityId: sample.activityId, evidenceRevision: 1 },
      });
      await tx.evidenceSeal.update({
        where: { id: sample.sealId },
        data: { statusCode: 'superseded' },
      });
      const previous = await tx.evidenceSeal.findUniqueOrThrow({ where: { id: sample.sealId } });
      await tx.evidenceSeal.create({
        data: {
          activityId: sample.activityId,
          sealRevision: 2,
          evidenceRevision: 1,
          populationRevision: 0,
          workflowRevision: 0,
          allWindowsClosedAt: previous.allWindowsClosedAt,
          openSegmentCount: 0,
          manualReviewPendingCount: 0,
          populationCountDistinct: 501,
          populationCountBySession: { [sample.sessionId]: 501 },
          contentHash: `${sample.tag}-new-seal-hash`,
          statusCode: 'active',
          sealedByUserId: submitter.id,
          sealedAt: SEAL_AT,
        },
      });
    });
    expect((await report()).body.data).not.toHaveProperty('draftGenerationJob');
    const current = await generate(`${sample.tag}-new-seal`).expect(200);
    const currentId = current.body.data.jobId as string;
    expect(currentId).not.toBe(old.body.data.jobId);
    expect((await report()).body.data.draftGenerationJob.jobId).toBe(currentId);
    // A terminal preparation failure is fixture setup. The new queue request follows the real route.
    await prisma.activityBatchJob.update({
      where: { id: currentId },
      data: { statusCode: 'failed', failed: 1 },
    });
    expect((await report()).body.data.draftGenerationJob).toMatchObject({
      jobId: currentId,
      statusCode: 'failed',
    });
    const retry = await generate(`${sample.tag}-retry-after-terminal`).expect(200);
    expect(retry.body.data.jobId).not.toBe(currentId);
    expect((await report()).body.data.draftGenerationJob).toMatchObject({
      jobId: retry.body.data.jobId,
      statusCode: 'pending',
    });
    expect(await prisma.activityBatchJob.count({ where: { activityId: sample.activityId } })).toBe(
      3,
    );
    // Keep this test's deliberately unconsumed jobs out of the older worker test's queue.
    await prisma.activityBatchJob.updateMany({
      where: { activityId: sample.activityId, statusCode: 'pending' },
      data: { statusCode: 'cancelled' },
    });
  });

  it('storage worker 真领 job：含 >500 分流；生成→提交→一审→终审→准备→自动提交→关账', async () => {
    // 同一条 e2e 先走 §5.9 的规模分叉，再走一场可同步活动的完整 HTTP 闭环。
    // 大规模 job 的本刀判据是 durable 创建 + 返回；其消费协议不复制旧草稿算法。
    const large = await createInitialFixture(501);
    const largeGenerated = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${large.activityId}/settlement/generate`)
      .set('Authorization', submitter.authHeader)
      .send({ operationKey: `${large.tag}-generate` });
    expect(largeGenerated.status).toBe(200);
    expect(largeGenerated.body.data).toMatchObject({ outcome: 'job', statusCode: 'pending' });
    const largeJob = await prisma.activityBatchJob.findUniqueOrThrow({
      where: { operationKey: `${large.tag}-generate` },
      select: { id: true },
    });
    await consumeDraftPrerequisite(storageActivityWorker, largeJob.id, large.activityId);

    const fixture = await createInitialFixture(1, { withPunches: true, withCapacity: true });
    const reviewed = await generateSubmitAndReview(fixture);
    const root = `/api/app/v1/my/managed-activities/${reviewed.activityId}/settlement`;
    const workbench = () =>
      request(httpServer(app)).get(root).set('Authorization', submitter.authHeader);
    const close = (suffix: string, versionId: string, batchId: string) =>
      request(httpServer(app))
        .post(`${root}/close`)
        .set('Authorization', submitter.authHeader)
        .send({
          operationKey: `${reviewed.tag}-close-${suffix}`,
          expectedSettlementVersionId: versionId,
          expectedPostingBatchId: batchId,
        });
    const preCommit = await workbench().expect(200);
    expect(preCommit.body.data.posted).toBeNull();
    const beforePosting = await close(
      'before-posted',
      reviewed.settlementVersionId,
      reviewed.batchId,
    );
    expectBizError(beforePosting, BizCode.ACTIVITY_CLOSURE_EXPECTED_SETTLEMENT_VERSION_MISMATCH);

    const drained = await drainUntilClaimed(storageActivityWorker);
    expect(drained.rounds).toBe(2);
    expect(drained.result).toMatchObject({
      jobClaimed: true,
      batchStatus: 'committed',
      commitAttempted: true,
      commitErrorCode: null,
    });
    const batch = await prisma.ledgerPostingBatch.findUniqueOrThrow({
      where: { id: reviewed.batchId },
      select: { statusCode: true, committedByUserId: true },
    });
    expect(batch).toEqual({ statusCode: 'committed', committedByUserId: finalReviewer.id });

    const effective = await workbench().expect(200);
    expect(effective.body.data.posted).toMatchObject({
      id: reviewed.settlementVersionId,
      postingBatchId: reviewed.batchId,
    });
    expect(effective.body.data.draft).not.toHaveProperty('postingBatchId');
    const posted = effective.body.data.posted as { id: string; postingBatchId: string };
    const draftId = effective.body.data.draft.id as string;
    expect(draftId).not.toBe(posted.id);
    const wrongVersion = await close('old-version', draftId, posted.postingBatchId);
    expectBizError(wrongVersion, BizCode.ACTIVITY_CLOSURE_EXPECTED_SETTLEMENT_VERSION_MISMATCH);
    const wrongBatch = await close('outdated-batch', posted.id, 'outdated-posting-batch');
    expectBizError(wrongBatch, BizCode.ACTIVITY_CLOSURE_EXPECTED_POSTING_BATCH_MISMATCH);
    expect(
      await prisma.activitySettlementClosureRevision.count({
        where: { activityId: reviewed.activityId },
      }),
    ).toBe(0);
    const closed = await close('current-version', posted.id, posted.postingBatchId);
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({ outcome: 'closed', postingBatchId: reviewed.batchId });
    expect(closed.body.data.checks.every((check: { passed: boolean }) => check.passed)).toBe(true);
  });

  it('notification worker 真领 job：baseline 漂移后 ready + 零部分生效；修复后同批重试成功', async () => {
    const fixture = await createInitialFixture(1, { withPunches: true });
    const reviewed = await generateSubmitAndReview(fixture);
    const originalCommit = notificationCommitter.commitReadyBatch.bind(notificationCommitter);
    let driftKey: { memberId: string; ledgerDate: Date } | null = null;
    jest
      .spyOn(notificationCommitter, 'commitReadyBatch')
      .mockImplementationOnce(async (batchId) => {
        const entry = await prisma.participationLedgerEntry.findFirstOrThrow({
          where: { postingBatchId: batchId },
          select: { memberId: true, ledgerDate: true },
        });
        driftKey = entry;
        await prisma.memberContributionDayState.create({
          data: {
            memberId: entry.memberId,
            ledgerDate: entry.ledgerDate,
            version: 1,
            committedCreditedPoints: 0.5,
          },
        });
        return await originalCommit(batchId);
      });

    const failedDrain = await drainUntilClaimed(notificationActivityWorker);
    expect(failedDrain.rounds).toBe(2);
    expect(failedDrain.result).toMatchObject({
      jobClaimed: true,
      batchStatus: 'ready',
      commitAttempted: true,
      commitErrorCode: 'BizException:20084',
    });
    await expect(
      prisma.ledgerPostingBatch.findUniqueOrThrow({
        where: { id: reviewed.batchId },
        select: { statusCode: true },
      }),
    ).resolves.toEqual({ statusCode: 'ready' });
    await expect(ledgerQuery.sumCommittedByDayForMember(reviewed.memberIds[0])).resolves.toEqual(
      [],
    );
    await expect(
      prisma.participantSettlementResultRevision.count({
        where: { settlementVersionId: reviewed.settlementVersionId, statusCode: 'committed' },
      }),
    ).resolves.toBe(0);
    const retryJob = await prisma.activityBatchJob.findFirstOrThrow({
      where: { postingBatchId: reviewed.batchId, jobTypeCode: 'settlement_prepare' },
      select: { id: true, statusCode: true },
    });
    expect(retryJob.statusCode).toBe('pending');

    if (driftKey === null) throw new Error('未造出 baseline 漂移键');
    await prisma.memberContributionDayState.delete({
      where: { memberId_ledgerDate: driftKey },
    });
    jest.restoreAllMocks();
    const retried = await notificationActivityWorker.drainOnce({
      now: new Date(Date.now() + ACTIVITY_BATCH_RETRY_BACKOFF_MS + 1_000),
    });
    expect(retried).toMatchObject({ batchStatus: 'committed', commitErrorCode: null });
    await expect(
      prisma.activityBatchJob.findUniqueOrThrow({
        where: { id: retryJob.id },
        select: { statusCode: true },
      }),
    ).resolves.toEqual({ statusCode: 'succeeded' });
    await expect(
      prisma.ledgerPostingBatch.findUniqueOrThrow({
        where: { id: reviewed.batchId },
        select: { statusCode: true, committedByUserId: true },
      }),
    ).resolves.toEqual({ statusCode: 'committed', committedByUserId: finalReviewer.id });
  });
  // ===== 第六轮评审 B-02:批任务状态变更全员带 fence =====
  //
  // 时序一律用 **generation 差异**构造,不用 sleep:`claimJob` 里「B 重领」的全部可观测
  // 效果就是「`leaseOwner` 换人 + `leaseGeneration` 自增」,所以直接改这两列**就是**一次
  // 真实重领 —— 既不依赖时间竞态,也不需要真的起第二个 worker 去抢。
  //
  // 每个用例都配一条**只在「有没有人重领」这一维上不同**的反面样本:只断言「A 的清理不
  // 生效」是不够的 —— 一个清理**永远**不生效的 worker 也能让它全绿。
  describe('B-02 过期 worker 不得覆盖新一代持有者', () => {
    const NEXT_HOLDER = 'activity-batch-worker:b-02-next-holder';

    async function readPrepareJob(batchId: string) {
      return await prisma.activityBatchJob.findFirstOrThrow({
        where: { postingBatchId: batchId, jobTypeCode: 'settlement_prepare' },
        select: { id: true, statusCode: true, leaseOwner: true },
      });
    }

    /**
     * A 领到活、进了 `prepareChunk`,此刻 B 重领并把这个 item 跑成功;A 的旧调用随后以
     * **非租约**错误返回(租约错误走既有 LeaseLost 分支,根本进不了异常清理),于是 A 带着
     * 过期围栏进入 `markItemFailed` + `releaseForRetry`。
     */
    async function runAbortedRound(takeOver: boolean) {
      const reviewed = await generateSubmitAndReview(
        await createInitialFixture(1, { withPunches: true }),
      );
      let interleaved = 0;
      jest
        .spyOn(notificationPreparation, 'prepareChunk')
        .mockImplementation(async (jobId: string, itemId: string) => {
          interleaved += 1;
          if (takeOver) {
            await prisma.activityBatchJob.update({
              where: { id: jobId },
              data: { leaseOwner: NEXT_HOLDER, leaseGeneration: { increment: 1 } },
            });
          }
          await prisma.activityBatchJobItem.update({
            where: { id: itemId },
            data: { statusCode: 'succeeded' },
          });
          throw new Error('TransientChunkFailure');
        });
      const drained = await drainUntilClaimed(notificationActivityWorker);
      // 免「spy 挂在没人调的那个实例上」:没被调用过 = 本用例其实什么都没测。
      expect(interleaved).toBe(1);
      expect(drained.result).toMatchObject({ jobClaimed: true, itemsFailed: 1 });
      return reviewed;
    }

    it('①B 重领后,A 既不能把 B 跑成功的 item 改回 failed,也不能把 job 清回 pending', async () => {
      const reviewed = await runAbortedRound(true);

      // releaseForRetry 落空 ⇒ job 仍在 B 手上。若这里变成 pending/leaseOwner=null,
      // 第三个 worker 就能在 B 仍在跑的时候把同一条 job 再领走。
      const job = await readPrepareJob(reviewed.batchId);
      expect({ statusCode: job.statusCode, leaseOwner: job.leaseOwner }).toEqual({
        statusCode: 'processing',
        leaseOwner: NEXT_HOLDER,
      });

      // markItemFailed 落空 ⇒ B 已完成的 item 仍是 succeeded。它若被改回 failed,下一轮
      // 会重跑同一块,而 `preparedCount` 是累加式投影 ⇒ preparedCount > totalCount ⇒
      // finalize 会把一个其实已经准备完成的批次判 failed。
      const items = await prisma.activityBatchJobItem.findMany({
        where: { jobId: job.id },
        select: { statusCode: true },
      });
      expect(items.map((item) => item.statusCode)).toEqual(['succeeded']);
    });

    it('②反面样本:无人重领(围栏仍一致)时,同一条清理路径必须照常生效', async () => {
      const reviewed = await runAbortedRound(false);

      const job = await readPrepareJob(reviewed.batchId);
      expect({ statusCode: job.statusCode, leaseOwner: job.leaseOwner }).toEqual({
        statusCode: 'pending',
        leaseOwner: null,
      });
      const items = await prisma.activityBatchJobItem.findMany({
        where: { jobId: job.id },
        select: { statusCode: true },
      });
      expect(items.map((item) => item.statusCode)).toEqual(['failed']);
    });

    /** 准备已收口到 ready,B 在这之后重领;A 接着要走 `markReadyForCommit` → 自动提交。 */
    async function runCommitRound(takeOver: boolean) {
      const reviewed = await generateSubmitAndReview(
        await createInitialFixture(1, { withPunches: true }),
      );
      const originalFinalize = notificationPreparation.finalize.bind(notificationPreparation);
      let finalized = 0;
      jest.spyOn(notificationPreparation, 'finalize').mockImplementation(async (jobId: string) => {
        const result = await originalFinalize(jobId);
        finalized += 1;
        if (takeOver) {
          await prisma.activityBatchJob.update({
            where: { id: jobId },
            data: { leaseOwner: NEXT_HOLDER, leaseGeneration: { increment: 1 } },
          });
        }
        return result;
      });
      const drained = await drainUntilClaimed(notificationActivityWorker);
      expect(finalized).toBe(1);
      return { reviewed, result: drained.result };
    }

    it('③ready 后被 B 重领 ⇒ A 安静退出,既不替 B 跑 commit、也不替 B 释放租约', async () => {
      const { reviewed, result } = await runCommitRound(true);

      // 安静退出 = 不抛错、不重试、不写任何收尾状态(与既有 LeaseLost 分支同一形状)。
      expect(result).toMatchObject({
        jobClaimed: true,
        commitAttempted: false,
        commitErrorCode: null,
        batchStatus: null,
      });
      // `markReadyForCommit` 落空 ⇒ A 放弃本轮 ⇒ 批次没有被过期 worker 提交。
      await expect(
        prisma.ledgerPostingBatch.findUniqueOrThrow({
          where: { id: reviewed.batchId },
          select: { statusCode: true },
        }),
      ).resolves.toEqual({ statusCode: 'ready' });

      // ⚠️ `statusCode` 在这里**不是**判据:`finalize` 自己就会把 job 盖成 `succeeded`
      // (`ledger-preparation.service.ts` 收口分支),而它跑在 B 重领**之前** ——
      // 那一笔是 A 当时合法持有租约写下的。真正区分「围栏有没有生效」的是**租约有没有被
      // 释放**:`markCommitSucceeded` 会写 `leaseOwner: null`,它落空则租约仍归 B。
      // 与 ④ 的 `leaseOwner: null` 恰好构成只差这一维的对照。
      const job = await readPrepareJob(reviewed.batchId);
      expect({ leaseOwner: job.leaseOwner }).toEqual({ leaseOwner: NEXT_HOLDER });
    });

    it('④反面样本:无人重领时,同一轮必须照常收口到 committed', async () => {
      const { reviewed, result } = await runCommitRound(false);

      expect(result).toMatchObject({
        jobClaimed: true,
        commitAttempted: true,
        commitErrorCode: null,
        batchStatus: 'committed',
      });
      await expect(
        prisma.ledgerPostingBatch.findUniqueOrThrow({
          where: { id: reviewed.batchId },
          select: { statusCode: true },
        }),
      ).resolves.toEqual({ statusCode: 'committed' });
      const job = await readPrepareJob(reviewed.batchId);
      expect({ statusCode: job.statusCode, leaseOwner: job.leaseOwner }).toEqual({
        statusCode: 'succeeded',
        leaseOwner: null,
      });
    });
  });
});
