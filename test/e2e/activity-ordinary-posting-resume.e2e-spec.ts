import { createHash } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MemberStatus, Role } from '@prisma/client';
import request from 'supertest';

import { ATTENDANCE_MESSAGES, BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import {
  ACTIVITY_BATCH_RETRY_BACKOFF_MS,
  ActivityBatchWorker,
} from '../../src/modules/activities/activity-batch.worker';
import { ActivityBatchWorkerModule } from '../../src/modules/activities/activity-batch-worker.module';
import { ActivityResponsibilityGrantProjector } from '../../src/modules/activities/activity-responsibility-grant-projector';
import {
  ACTIVITY_SETTLEMENT_ACTION,
  type SettlementHttpSubmitResult,
} from '../../src/modules/activities/activity-settlement-http.service';
import {
  LedgerPreparationService,
  LedgerPrepareLeaseLostError,
} from '../../src/modules/activities/ledger-preparation.service';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import { StorageConsistencyWorkerModule } from '../../src/modules/attachments/storage-consistency-worker.module';
import {
  ACTIVITY_PERMISSION_SEED,
  ACTIVITY_RESPONSIBILITY_WORKFLOW_PERMISSION_SEED,
  ATTENDANCE_PERMISSION_SEED,
} from '../../src/modules/permissions/permission-catalog';
import { ACTIVITY_OWNER_ROLE_CODE } from '../../src/modules/permissions/system-managed-role-codes';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { assertConnectedTestDatabase } from '../setup/test-db';
import { designateReviewDepartment, enrollReviewer } from './ordinary-settlement-review.setup';

const startAt = new Date('2020-03-01T01:00:00.000Z');
const endAt = new Date('2020-03-01T05:00:00.000Z');
const sealedAt = new Date('2020-03-01T09:00:00.000Z');
const ledgerDate = '2020-03-01';
const activityTypeCode = 'ordinary-resume';
const interrupted = 'SecondChunkInterrupted';

// 复用 8a 普通场的到离与机算规则。固定宽度的合成编号和数据库升序相同。
// 身份号反向排列，按身份号或插入顺序切块都应被发现。
const people = Array.from({ length: 1000 }, (_, i) => ({
  memberId: `r10-m${String(i + 1).padStart(4, '0')}`,
  identityId: `r10-i${String(1000 - i).padStart(4, '0')}`,
  registrationId: `r10-r${String(i + 1).padStart(4, '0')}`,
}));
type Person = (typeof people)[number];
const firstHalf = people.slice(0, 500);
const secondHalf = people.slice(500);
const digest = (rows: Person[]) =>
  createHash('sha256')
    .update(rows.map((p) => p.memberId).join(','))
    .digest('hex');

describe('普通结算中断恢复', () => {
  const oldGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  let app: INestApplication;
  let db: PrismaService;
  let primary: Awaited<ReturnType<typeof openWorker>>;
  let successor: Awaited<ReturnType<typeof openWorker>>;
  let ledger: LedgerQueryService;

  // 两个独立的普通 worker 共用本次测试库，各自由原入口认领，测试不改租约行。
  async function openWorker() {
    const context = await NestFactory.createApplicationContext(StorageConsistencyWorkerModule, {
      logger: false,
      abortOnError: false,
    });
    try {
      const prisma = context.get(PrismaService);
      await assertConnectedTestDatabase(prisma);
      const scope = context.select(ActivityBatchWorkerModule);
      return {
        context,
        prisma,
        worker: scope.get(ActivityBatchWorker, { strict: true }),
        preparation: scope.get(LedgerPreparationService, { strict: true }),
        committer: scope.get(LedgerReadyBatchCommitter, { strict: true }),
      };
    } catch (error) {
      await context.close();
      throw error;
    }
  }

  beforeAll(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    db = app.get(PrismaService);
    await assertConnectedTestDatabase(db);
    await resetDb(app);
    ledger = app.get(LedgerQueryService);
    primary = await openWorker();
    successor = await openWorker();
    expect(successor.worker).not.toBe(primary.worker);
    expect(successor.prisma).not.toBe(primary.prisma);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    if (oldGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = oldGate;
    try {
      await successor?.context.close();
    } finally {
      try {
        await primary?.context.close();
      } finally {
        await app?.close();
      }
    }
  });

  async function actor(username: string, participant?: Person) {
    const user = await createTestUser(app, { username, role: Role.USER });
    let memberId = participant?.memberId;
    if (!memberId) {
      const member = await db.member.create({
        data: {
          memberNo: username,
          ...memberIdentityData(username),
          gradeCode: 'level-2',
          status: MemberStatus.ACTIVE,
        },
      });
      memberId = member.id;
    }
    await db.user.update({ where: { id: user.id }, data: { memberId } });
    return { id: user.id, memberId, auth: (await loginAs(app, username)).authHeader };
  }

  async function seedRole(code: string, actions: string[]) {
    const permissions = [
      ...ACTIVITY_PERMISSION_SEED,
      ...ACTIVITY_RESPONSIBILITY_WORKFLOW_PERMISSION_SEED,
      ...ATTENDANCE_PERMISSION_SEED,
    ].filter((permission) => actions.includes(permission.code));
    expect(permissions).toHaveLength(actions.length);
    await db.permission.createMany({ data: permissions, skipDuplicates: true });
    return db.rbacRole.create({
      data: {
        code,
        displayName: code,
        rolePermissions: {
          create: actions.map((action) => ({ permission: { connect: { code: action } } })),
        },
      },
      select: { id: true },
    });
  }

  // activity-batch2-8a-auto-commit 的 createInitialFixture 是文件内函数。
  // 在此保留带打卡、名额和有效封场的分支。只预置现场事实，不预置结算结果或任务。
  async function seedAttendance() {
    const owner = await actor('r10-owner');
    const root = await db.organization.create({
      data: { name: '测试根组织', nodeTypeCode: 'r10-root' },
    });
    const org = await db.organization.create({
      data: { name: '测试部门', nodeTypeCode: 'r10-team', parentId: root.id },
    });
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: org.id, depth: 1 },
        { ancestorId: org.id, descendantId: org.id, depth: 0 },
      ],
    });
    const { id: activityId } = await db.activity.create({
      data: {
        title: '普通结算分块恢复',
        activityTypeCode,
        organizationId: org.id,
        startAt,
        endAt,
        location: '深圳',
        statusCode: 'published',
      },
    });
    const { id: sessionId } = await db.activitySession.create({
      data: {
        activityId,
        code: 'r10-session',
        name: '上午场',
        startAt,
        endAt,
        locationText: '深圳',
        checkInOpenAt: new Date(startAt.getTime() - 3600_000),
        checkInCloseAt: new Date(startAt.getTime() + 3600_000),
        checkOutOpenAt: new Date(startAt.getTime() + 2 * 3600_000),
        checkOutCloseAt: new Date(endAt.getTime() + 3600_000),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
    });
    const { generate, submit, close, attendanceRead } = ACTIVITY_SETTLEMENT_ACTION;
    await seedRole(ACTIVITY_OWNER_ROLE_CODE, [
      generate,
      submit,
      close,
      attendanceRead,
      'activity.complete.record',
    ]);
    const assignment = await db.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: owner.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: owner.id,
        source: 'publish',
      },
    });
    await db.$transaction((tx) =>
      app.get(ActivityResponsibilityGrantProjector).projectOwner({
        tx,
        assignmentId: assignment.id,
        activityId,
        memberId: owner.memberId,
        actorUserId: owner.id,
        now: startAt,
      }),
    );
    await db.contributionRule.create({
      data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: 1.5, status: 'ACTIVE' },
    });
    const rows = [...people].reverse();
    await db.member.createMany({
      data: rows.map(({ memberId }) => ({
        id: memberId,
        memberNo: memberId,
        ...memberIdentityData(memberId),
        gradeCode: 'level-2',
        status: MemberStatus.ACTIVE,
      })),
    });
    await db.activityRegistration.createMany({
      data: rows.map(({ registrationId, memberId }) => ({
        id: registrationId,
        activityId,
        memberId,
        statusCode: 'pass',
      })),
    });
    await db.activityParticipationIdentity.createMany({
      data: rows.map(({ identityId, memberId, registrationId }) => ({
        id: identityId,
        activityId,
        sessionId,
        memberId,
        registrationId,
        currentStatusCode: 'pass',
        populationIncluded: true,
      })),
    });
    const { id: bucketId } = await db.activityCapacityBucket.create({
      data: {
        activityId,
        scopeTypeCode: 'session_participation',
        scopeId: `${sessionId}:r10`,
        capacity: 1000,
        occupied: 1000,
      },
    });
    await db.capacityReservation.createMany({
      data: rows.map(({ identityId }) => ({
        identityId,
        bucketId,
        reservationType: 'session_participation',
        status: 'active',
      })),
    });
    for (const eventTypeCode of ['check_in', 'check_out']) {
      const occurredAt = eventTypeCode === 'check_in' ? startAt : endAt;
      await db.attendancePunchEvent.createMany({
        data: rows.map(({ identityId, memberId }) => ({
          activityId,
          sessionId,
          participationIdentityId: identityId,
          memberId,
          eventTypeCode,
          sourceCode: 'staff_scan',
          occurredAt,
          receivedAt: occurredAt,
          operatorUserId: owner.id,
          eventKey: `${identityId}-${eventTypeCode}`,
          requestHash: `${identityId}-${eventTypeCode}-hash`,
          evidenceRevision: 0,
        })),
      });
    }
    const seal = await db.evidenceSeal.create({
      data: {
        activityId,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: sealedAt,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: 1000,
        populationCountBySession: { [sessionId]: 1000 },
        contentHash: 'r10-seal-hash',
        statusCode: 'active',
        sealedByUserId: owner.id,
        sealedAt,
      },
    });
    return { owner, activityId, sessionId, seal };
  }

  function expectOk(response: request.Response) {
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ code: 0, message: 'ok', data: expect.any(Object) });
  }

  const get = (path: string, auth: string) =>
    request(httpServer(app)).get(path).set('Authorization', auth).expect(expectOk);
  const post = (path: string, auth: string, data: object) =>
    request(httpServer(app)).post(path).set('Authorization', auth).send(data);

  async function review() {
    const { owner, activityId, sessionId, seal } = await seedAttendance();
    const reviewOrgId = await designateReviewDepartment(app);
    const first = await actor('r10-first');
    const final = await actor('r10-final');
    expect(new Set([owner.id, first.id, final.id]).size).toBe(3);
    expect(new Set([owner.memberId, first.memberId, final.memberId]).size).toBe(3);
    const { attendanceRead, firstReview, finalReview } = ACTIVITY_SETTLEMENT_ACTION;
    for (const [reviewer, code, action] of [
      [first, 'attendance-first-reviewer', firstReview],
      [final, 'attendance-final-reviewer', finalReview],
    ] as const) {
      await enrollReviewer(app, reviewOrgId, reviewer.id);
      const role = await seedRole(code, [attendanceRead, action]);
      await db.roleBinding.create({
        data: {
          principalType: 'USER',
          principalId: reviewer.id,
          roleId: role.id,
          scopeType: 'GLOBAL',
          status: 'ACTIVE',
          startedAt: startAt,
        },
      });
    }
    const observers = [
      await actor('r10-last-in-first', people[499]),
      await actor('r10-first-in-second', people[500]),
    ];
    // 负责人投影只覆盖本场。原后台按队员查账的两次读权限分别限定到边界队员。
    const reader = await seedRole('r10-ledger-reader', [attendanceRead]);
    for (const { memberId } of observers) {
      await db.roleBinding.create({
        data: {
          principalType: 'USER',
          principalId: owner.id,
          roleId: reader.id,
          scopeType: 'RESOURCE',
          scopeResourceType: 'member',
          scopeResourceId: memberId,
        },
      });
    }
    const root = `/api/app/v1/my/managed-activities/${activityId}/settlement`;
    const admin = `/api/admin/v1/activities/${activityId}`;

    // 千人走异步生成。这里的单项 generate 与终审后才出现的两项准备任务分开核对。
    const generate = () => post(`${root}/generate`, owner.auth, { operationKey: 'r10-generate' });
    const queued = await generate().expect(expectOk);
    expect(queued.body.data).toMatchObject({ outcome: 'job', statusCode: 'pending', total: 1 });
    const jobId = queued.body.data.jobId as string;
    expect(await primary.worker.drainOnce()).toMatchObject({
      jobId,
      itemsProcessed: 1,
      itemsFailed: 0,
    });
    const generated = await db.activityBatchJob.findUniqueOrThrow({
      where: { id: jobId },
      include: { items: true },
    });
    expect(generated).toMatchObject({
      activityId,
      jobTypeCode: 'bulk_proxy',
      statusCode: 'succeeded',
      items: [{ itemKey: 'generate', statusCode: 'succeeded' }],
    });
    const replay = await generate().expect(expectOk);
    expect(replay.body.data).toMatchObject({ jobId, replayed: true });
    const draftId = generated.items[0].resultReference;
    if (!draftId) throw new Error('异步生成缺少工作稿回执');
    const draft = await db.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: draftId },
    });
    expect(draft).toMatchObject({
      id: generated.settlementVersionId,
      statusCode: 'draft',
      contributionRegimeCode: 'legacy',
      personCount: 1000,
      sessionParticipationCount: 1000,
      serviceSegmentCount: 1000,
    });
    const submitted = await post(`${root}/submit`, owner.auth, {
      operationKey: 'r10-submit',
      expectedDraftVersion: draft.version,
      evidenceSealId: seal.id,
      confirmation: true,
    }).expect(expectOk);
    const version = submitted.body.data as SettlementHttpSubmitResult;
    expect(version).toMatchObject({
      activityId,
      settlementRunId: draft.settlementRunId,
      evidenceSealId: seal.id,
      personCount: 1000,
      resultRowCount: 1000,
    });
    const { settlementVersionId, settlementRunId } = version;
    const reviewPath = `/api/admin/v1/attendance-settlements/${settlementVersionId}`;
    const approve = (stage: 'first' | 'final', auth: string) =>
      post(`${reviewPath}/${stage}-approve`, auth, {
        operationKey: `r10-${stage}`,
        evidenceSealId: version.evidenceSealId,
        evidenceRevision: version.evidenceRevision,
        populationRevision: version.populationRevision,
        workflowRevision: version.workflowRevision,
        contentHash: version.contentHash,
      }).expect(expectOk);
    await approve('first', first.auth);
    const approved = await approve('final', final.auth);
    const reviewed = await db.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: settlementVersionId },
      select: {
        createdByUserId: true,
        reviewActions: { select: { stageCode: true, actionCode: true, actorUserId: true } },
      },
    });
    expect(reviewed.createdByUserId).toBe(owner.id);
    expect(reviewed.reviewActions).toHaveLength(2);
    expect(reviewed.reviewActions).toEqual(
      expect.arrayContaining([
        { stageCode: 'first', actionCode: 'approve', actorUserId: first.id },
        { stageCode: 'final', actionCode: 'approve', actorUserId: final.id },
      ]),
    );
    const postingBatchId = approved.body.data.ledgerPostingBatchId as string;
    expect(postingBatchId).toEqual(expect.any(String));
    const batch = await db.ledgerPostingBatch.findUniqueOrThrow({ where: { id: postingBatchId } });
    expect(batch).toMatchObject({
      settlementRunId,
      settlementVersionId,
      statusCode: 'preparing',
      totalCount: 1000,
      preparedCount: 0,
      preparedByUserId: final.id,
      committedAt: null,
    });
    await expect(db.participationLedgerEntry.count({ where: { activityId } })).resolves.toBe(0);
    const results = await db.participantSettlementResultRevision.findMany({
      where: { settlementVersionId },
      orderBy: { identity: { memberId: 'asc' } },
      select: {
        id: true,
        participationIdentityId: true,
        identity: { select: { memberId: true } },
      },
    });
    expect(results.map((r) => [r.identity.memberId, r.participationIdentityId])).toEqual(
      people.map((p) => [p.memberId, p.identityId]),
    );
    const members = people.map((p, i) => ({ ...p, resultId: results[i].id }));
    return {
      owner,
      final,
      activityId,
      sessionId,
      observers,
      root,
      admin,
      members,
      settlementVersionId,
      settlementRunId,
      postingBatchId,
      version: version.settlementVersion,
      sealId: seal.id,
    };
  }

  type Sample = Awaited<ReturnType<typeof review>>;
  type Phase = 'half' | 'ready' | 'posted' | 'closed';

  async function intents(f: Sample, phase: Phase | 'reviewed') {
    const keys = [
      `settlement-submit:${f.settlementVersionId}`,
      `settlement-review:${f.settlementVersionId}:first`,
      `settlement-review:${f.settlementVersionId}:final`,
    ];
    if (phase === 'posted' || phase === 'closed') {
      keys.push(`settlement-ledger-commit:${f.postingBatchId}`);
    }
    if (phase === 'closed') keys.push(`settlement-closure:${f.activityId}:1`);
    const rows = await db.notificationOutboxIntent.findMany({
      where: { aggregateId: f.activityId },
      orderBy: { eventKey: 'asc' },
    });
    expect(rows.map((row) => row.eventKey).sort()).toEqual(keys.sort());
    for (const row of rows) {
      expect(row).toMatchObject({
        aggregateType: 'activity',
        eventType: 'notification.targeted',
        destinationType: 'member',
        destinationRef: f.owner.memberId,
        status: 'pending',
        attempts: 0,
        sentAt: null,
        payload: {
          recipientMemberId: f.owner.memberId,
          notificationTypeCode: 'attendance-result',
          channels: ['in-app'],
        },
      });
    }
    return rows.map(({ eventKey, id }) => [eventKey, id]);
  }

  // 用输入的参加身份和送审版逐人推导应有分录，不用准备结果反推应记金额。
  function expectedEntries(f: Sample, rows: Sample['members']) {
    const { postingBatchId, activityId, sessionId } = f;
    return rows.flatMap(({ memberId, identityId, resultId }) => {
      const common = {
        postingBatchId,
        activityId,
        sessionId,
        memberId,
        participationIdentityId: identityId,
        resultRevisionId: resultId,
        ledgerDate,
        cappedOutPointsDelta: 0,
      };
      const prefix = `${postingBatchId}:${resultId}:${ledgerDate}:`;
      return [
        {
          ...common,
          entryKey: prefix + 'contribution_credit',
          entryTypeCode: 'contribution_credit',
          serviceHoursDelta: 0,
          recognizedPointsDelta: 1.5,
          creditedPointsDelta: 1.5,
        },
        {
          ...common,
          entryKey: prefix + 'service_credit',
          entryTypeCode: 'service_credit',
          serviceHoursDelta: 4,
          recognizedPointsDelta: 0,
          creditedPointsDelta: 0,
        },
      ];
    });
  }

  async function accounts(f: Sample, phase: Phase) {
    const { activityId, settlementVersionId, postingBatchId, members } = f;
    const visible = phase === 'posted' || phase === 'closed';
    const prepared = phase === 'half' ? members.slice(0, 500) : members;
    const effective = visible ? members : [];
    const status = visible ? 'committed' : 'draft';
    const day = new Date(ledgerDate);
    const results = await db.participantSettlementResultRevision.findMany({
      where: { settlementVersionId },
      orderBy: { identity: { memberId: 'asc' } },
    });
    expect(
      results.map((r) => [
        r.id,
        r.participationIdentityId,
        r.statusCode,
        r.resultCode,
        Number(r.recognizedServiceHours),
        Number(r.recognizedContributionPoints),
      ]),
    ).toEqual(members.map((p) => [p.resultId, p.identityId, status, 'present', 4, 1.5]));
    const segments = await db.participantServiceSegmentRevision.findMany({
      where: { identity: { activityId } },
      orderBy: { identity: { memberId: 'asc' } },
    });
    const effectiveBatchId = visible ? postingBatchId : null;
    expect(
      segments.map((s) => [
        s.participationIdentityId,
        s.checkInAt,
        s.checkOutAt,
        Number(s.serviceHours),
        s.statusCode,
        s.effectiveBatchId,
      ]),
    ).toEqual(members.map((p) => [p.identityId, startAt, endAt, 4, status, effectiveBatchId]));

    const days = await db.participantSettlementDay.findMany({
      where: { resultRevision: { settlementVersionId } },
      orderBy: { memberId: 'asc' },
    });
    expect(
      days.map((d) => [
        d.memberId,
        d.resultRevisionId,
        d.ledgerDate,
        Number(d.serviceHours),
        Number(d.recognizedPoints),
        Number(d.creditedPoints),
        Number(d.cappedOutPoints),
      ]),
    ).toEqual(prepared.map((p) => [p.memberId, p.resultId, day, 4, 1.5, 1.5, 0]));
    const entries = await db.participationLedgerEntry.findMany({
      where: { activityId },
      orderBy: [{ memberId: 'asc' }, { entryTypeCode: 'asc' }],
    });
    const expected = expectedEntries(f, prepared);
    expect(
      entries.map((e) => ({
        entryKey: e.entryKey,
        postingBatchId: e.postingBatchId,
        activityId: e.activityId,
        sessionId: e.sessionId,
        memberId: e.memberId,
        participationIdentityId: e.participationIdentityId,
        resultRevisionId: e.resultRevisionId,
        ledgerDate: e.ledgerDate.toISOString().slice(0, 10),
        entryTypeCode: e.entryTypeCode,
        serviceHoursDelta: Number(e.serviceHoursDelta),
        recognizedPointsDelta: Number(e.recognizedPointsDelta),
        creditedPointsDelta: Number(e.creditedPointsDelta),
        cappedOutPointsDelta: Number(e.cappedOutPointsDelta),
      })),
    ).toEqual(expected);
    const states = await db.memberContributionDayState.findMany({
      where: { memberId: { in: members.map((p) => p.memberId) } },
      orderBy: { memberId: 'asc' },
    });
    expect(
      states.map((s) => [
        s.memberId,
        s.ledgerDate,
        s.version,
        s.latestBatchId,
        Number(s.committedCreditedPoints),
      ]),
    ).toEqual(effective.map((p) => [p.memberId, day, 1, postingBatchId, 1.5]));

    await expect(ledger.listCommittedEntriesForActivity(activityId)).resolves.toEqual(
      visible ? expected : [],
    );
    await expect(ledger.sumCommittedByMemberForActivities([activityId])).resolves.toEqual(
      effective.map(({ memberId }) => ({
        activityId,
        memberId,
        serviceHours: '4',
        creditedPoints: '1.5',
      })),
    );
    return {
      days: days.map((d) => [d.id, d.updatedAt]),
      entries: entries.map((e) => [e.id, e.operationKey]),
      states: states.map((s) => s.id),
      segments: segments.map((s) => s.id),
    };
  }

  async function visibility(f: Sample, phase: Phase) {
    const visible = phase === 'posted' || phase === 'closed';
    const admin = await get(`${f.admin}/participation-ledger?page=1&pageSize=20`, f.owner.auth);
    expect(admin.body.data.total).toBe(visible ? 2000 : 0);
    expect(admin.body.data.items).toHaveLength(visible ? 20 : 0);
    const report = await get(f.root, f.owner.auth);
    if (visible) {
      expect(report.body.data.posted).toMatchObject({
        id: f.settlementVersionId,
        postingBatchId: f.postingBatchId,
      });
    } else {
      expect(report.body.data.posted).toBeNull();
    }
    // 正式账逐人全量核。块边界两人另核本人、后台和在途小计。
    for (const [index, member] of f.observers.entries()) {
      const inFlight = phase === 'ready' || (phase === 'half' && index === 0);
      await expect(ledger.loadMemberLedgerTotals(member.memberId)).resolves.toEqual({
        committedServiceHours: visible ? '4' : '0',
        committedContributionPoints: visible ? '1.5' : '0',
        inFlightServiceHours: inFlight ? '4' : '0',
        inFlightContributionPoints: inFlight ? '1.5' : '0',
      });
      const mine = await get(
        `/api/app/v1/my/participation-ledger?activityId=${f.activityId}`,
        member.auth,
      );
      const byMember = await get(
        `/api/admin/v1/members/${member.memberId}/participation-ledger`,
        f.owner.auth,
      );
      const self = f.members.filter((p) => p.memberId === member.memberId);
      const expected = visible ? expectedEntries(f, self) : [];
      for (const response of [mine, byMember]) {
        const data = response.body.data as { total: number; items: { entryKey: string }[] };
        expect(data.total).toBe(expected.length);
        expect(data.items.map((e) => e.entryKey).sort()).toEqual(expected.map((e) => e.entryKey));
      }
    }
  }

  async function readJob(f: Sample) {
    const jobs = await db.activityBatchJob.findMany({
      where: { activityId: f.activityId, jobTypeCode: 'settlement_prepare' },
      include: { items: { orderBy: { itemKey: 'asc' } } },
    });
    expect(jobs).toHaveLength(1);
    const job = jobs[0];
    expect(job).toMatchObject({
      operationKey: `settlement_prepare:${f.postingBatchId}`,
      postingBatchId: f.postingBatchId,
      settlementVersionId: f.settlementVersionId,
      total: 2,
      payload: { memberChunkSize: 500, memberCount: 1000 },
      items: [{ itemKey: 'chunk-000000' }, { itemKey: 'chunk-000001' }],
    });
    return job;
  }

  async function state(f: Sample, phase: Phase) {
    const { activityId, settlementRunId, settlementVersionId, postingBatchId } = f;
    const posted = phase === 'posted' || phase === 'closed';
    const closed = phase === 'closed';
    const currentClosureRevision = closed ? 1 : null;
    const activity = await db.activity.findUniqueOrThrow({ where: { id: activityId } });
    expect(activity).toMatchObject({
      statusCode: closed ? 'completed' : 'published',
      currentClosureRevision,
    });
    const run = await db.attendanceSettlementRun.findUniqueOrThrow({ where: { activityId } });
    expect(run).toMatchObject({
      id: settlementRunId,
      statusCode: posted ? phase : 'posting',
      currentSubmittedVersion: f.version,
      currentPostedVersion: posted ? f.version : null,
      currentClosureRevision,
    });
    await expect(
      db.attendanceSettlementVersion.findUniqueOrThrow({ where: { id: settlementVersionId } }),
    ).resolves.toMatchObject({
      settlementRunId,
      statusCode: 'approved',
      version: f.version,
      contributionRegimeCode: 'legacy',
      evidenceSealId: f.sealId,
    });
    const batches = await db.ledgerPostingBatch.findMany({ where: { settlementRunId } });
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      id: postingBatchId,
      settlementVersionId,
      statusCode: posted ? 'committed' : phase === 'half' ? 'preparing' : 'ready',
      totalCount: 1000,
      preparedCount: phase === 'half' ? 500 : 1000,
      preparedAt: phase === 'half' ? null : expect.any(Date),
      committedAt: posted ? expect.any(Date) : null,
      committedByUserId: posted ? f.final.id : null,
    });
    const closures = await db.activitySettlementClosureRevision.findMany({ where: { activityId } });
    expect(closures).toHaveLength(closed ? 1 : 0);
    if (closed) {
      expect(closures[0]).toMatchObject({
        revision: 1,
        statusCode: 'active',
        postingBatchId,
        settlementVersionId,
        evidenceSealId: f.sealId,
        personCount: 1000,
        sessionParticipationCount: 1000,
        resultCountsJson: { present: 1000 },
      });
      expect(Number(closures[0].serviceHours)).toBe(4000);
      expect(Number(closures[0].contributionPoints)).toBe(1500);
    }
    const audits = (operation: string) =>
      db.auditLog.count({
        where: {
          resourceId: activityId,
          context: { path: ['extra', 'operation'], equals: operation },
        },
      });
    expect(await audits('settlement-ledger-commit')).toBe(posted ? 1 : 0);
    expect(await audits('settlement-closure')).toBe(closed ? 1 : 0);
    expect(await audits('complete')).toBe(closed ? 1 : 0);
    return batches[0];
  }

  it('第二块中断，原任务恢复且全部生效后才可完结', async () => {
    const f = await review();
    const { worker, preparation, committer } = primary;
    const { postingBatchId, settlementVersionId } = f;
    const close = (operationKey: string) =>
      post(`${f.root}/close`, f.owner.auth, {
        operationKey,
        expectedSettlementVersionId: settlementVersionId,
        expectedPostingBatchId: postingBatchId,
      });
    const complete = () => post(`${f.admin}/complete`, f.owner.auth, {});
    const assertBlocked = async (phase: 'half' | 'ready') => {
      expectBizError(
        await close(`r10-early-${phase}`),
        BizCode.ACTIVITY_CLOSURE_EXPECTED_SETTLEMENT_VERSION_MISMATCH,
      );
      expectBizError(await complete(), ATTENDANCE_MESSAGES.complete);
      return state(f, phase);
    };
    const prior = await intents(f, 'reviewed');
    const tick = new Date();
    expect(await worker.drainOnce({ now: tick })).toMatchObject({
      jobClaimed: false,
      jobsEnqueued: 1,
    });
    const original = await readJob(f);
    expect(original).toMatchObject({
      statusCode: 'pending',
      attempts: 0,
      succeeded: 0,
      availableAt: new Date(tick.getTime() + 1),
      items: [
        { statusCode: 'pending', attempts: 0 },
        { statusCode: 'pending', attempts: 0 },
      ],
    });
    const jobId = original.id;
    const payload = { postingBatchId, memberChunkSize: 500, memberCount: 1000 };
    expect(original.payload).toEqual({ ...payload, dayStateBaseline: {} });
    const [a, b] = original.items;

    // 只截断指定的第二项一次，在调用原准备事务前抛出具名错误。原参数和围栏透传。
    const prepare = preparation.prepareChunk.bind(preparation);
    const interruptions: number[] = [];
    const chunks = jest.spyOn(preparation, 'prepareChunk');
    chunks.mockImplementation(async (id, item, fence) => {
      if (!interruptions.length && id === jobId && item === b.id) {
        const batch = await db.ledgerPostingBatch.findUniqueOrThrow({
          where: { id: postingBatchId },
          select: { preparedCount: true },
        });
        interruptions.push(batch.preparedCount);
        throw Object.assign(new Error(interrupted), { name: interrupted });
      }
      return prepare(id, item, fence);
    });
    const primaryCommits = jest.spyOn(committer, 'commitReadyBatch');
    const failed = await worker.drainOnce({ now: original.availableAt });
    expect(interruptions).toEqual([500]);
    expect(chunks.mock.calls.map(([id, item]) => [id, item])).toEqual([
      [jobId, a.id],
      [jobId, b.id],
    ]);
    expect(failed).toMatchObject({
      jobId,
      jobClaimed: true,
      itemsProcessed: 1,
      itemsSkipped: 0,
      itemsFailed: 1,
      batchStatus: null,
      commitAttempted: false,
    });
    expect(primaryCommits).not.toHaveBeenCalled();
    const oldFence = chunks.mock.calls[1][2];
    if (!oldFence) throw new Error('甲处理第二块时缺少租约');
    expect(oldFence).toEqual(chunks.mock.calls[0][2]);
    const half = await readJob(f);
    expect(half).toMatchObject({
      id: jobId,
      attempts: 1,
      leaseGeneration: oldFence.leaseGeneration,
      statusCode: 'pending',
      leaseOwner: null,
      leaseExpiresAt: null,
      succeeded: 1,
      completedAt: null,
      items: [
        { id: a.id, statusCode: 'succeeded', attempts: 1, payloadHash: digest(firstHalf) },
        {
          id: b.id,
          statusCode: 'failed',
          attempts: 1,
          lastErrorCode: interrupted,
          safeMessage: null,
          payloadHash: null,
        },
      ],
    });
    const baseline = (rows: Person[]) =>
      Object.fromEntries(rows.map((p) => [`${p.memberId}|${ledgerDate}`, '0:0']));
    expect(half.payload).toEqual({ ...payload, dayStateBaseline: baseline(firstHalf) });
    const retryAt = original.availableAt.getTime() + ACTIVITY_BATCH_RETRY_BACKOFF_MS;
    expect(half.availableAt.getTime()).toBe(retryAt);
    const saved = await accounts(f, 'half');
    await visibility(f, 'half');
    const halfBatch = await assertBlocked('half');
    expect(await intents(f, 'half')).toEqual(prior);
    const early = await worker.drainOnce({ now: new Date(retryAt - 1) });
    expect(early.jobClaimed).toBe(false);
    expect(await readJob(f)).toEqual(half);

    // worker 会把异常转成重试结果。交接及提交前的读回失败都要在出轮后原样报告。
    let observationError: Error | undefined;
    const observe = async (check: () => Promise<void>) => {
      try {
        await check();
      } catch (error) {
        observationError = error instanceof Error ? error : new Error('读回抛出非 Error 值');
        throw observationError;
      }
    };

    // 乙已认领、尚未开始第二块事务。甲重试同一失败项，排除已成功项直接跳过的干扰。
    const resumeChunk = successor.preparation.prepareChunk.bind(successor.preparation);
    const resumedChunks = jest.spyOn(successor.preparation, 'prepareChunk');
    resumedChunks.mockImplementationOnce(async (id, item, fence) => {
      await observe(async () => {
        expect([id, item]).toEqual([jobId, b.id]);
        if (!fence) throw new Error('乙接手时缺少租约');
        expect(fence.leaseOwner).not.toBe(oldFence.leaseOwner);
        expect(fence.leaseGeneration).toBe(oldFence.leaseGeneration + 1);
        const claimed = await readJob(f);
        expect(claimed).toMatchObject({
          id: jobId,
          statusCode: 'processing',
          attempts: 2,
          leaseOwner: fence.leaseOwner,
          leaseGeneration: fence.leaseGeneration,
          leaseExpiresAt: expect.any(Date),
        });
        expect(claimed.items).toEqual(half.items);
        expect(claimed.payload).toEqual(half.payload);
        await expect(preparation.prepareChunk(jobId, b.id, oldFence)).rejects.toBeInstanceOf(
          LedgerPrepareLeaseLostError,
        );
        expect(await readJob(f)).toEqual(claimed);
        expect(await state(f, 'half')).toEqual(halfBatch);
        expect(await accounts(f, 'half')).toEqual(saved);
        expect(await intents(f, 'half')).toEqual(prior);
        await visibility(f, 'half');
      });
      return resumeChunk(id, item, fence);
    });

    // 保留乙的原提交入口，ready 仍不可见，且不能提前关账或完结。
    const commit = successor.committer.commitReadyBatch.bind(successor.committer);
    const commits = jest.spyOn(successor.committer, 'commitReadyBatch');
    commits.mockImplementationOnce(async (id) => {
      await observe(async () => {
        expect(id).toBe(postingBatchId);
        await assertBlocked('ready');
        expect(await intents(f, 'ready')).toEqual(prior);
        await visibility(f, 'ready');
        const ready = await accounts(f, 'ready');
        expect(ready.days.slice(0, 500)).toEqual(saved.days);
        expect(ready.entries.slice(0, 1000)).toEqual(saved.entries);
      });
      return commit(id);
    });
    const resumed = await successor.worker.drainOnce({ now: half.availableAt });
    if (observationError) throw observationError;
    expect(resumed).toMatchObject({
      jobId,
      jobClaimed: true,
      itemsProcessed: 1,
      itemsSkipped: 0,
      itemsFailed: 0,
      batchStatus: 'committed',
      commitAttempted: true,
      commitErrorCode: null,
    });
    expect(commits).toHaveBeenCalledTimes(1);
    expect(primaryCommits).not.toHaveBeenCalled();
    expect(resumedChunks.mock.calls.map(([id, item]) => [id, item])).toEqual([[jobId, b.id]]);
    expect(chunks.mock.calls[2][2]).toEqual(oldFence);
    expect(chunks.mock.calls.map(([id, item]) => [id, item])).toEqual([
      [jobId, a.id],
      [jobId, b.id],
      [jobId, b.id],
    ]);
    chunks.mockRestore();
    primaryCommits.mockRestore();
    resumedChunks.mockRestore();
    commits.mockRestore();
    const done = await readJob(f);
    expect(done).toMatchObject({
      id: jobId,
      attempts: 2,
      leaseGeneration: half.leaseGeneration + 1,
      leaseOwner: null,
      leaseExpiresAt: null,
      statusCode: 'succeeded',
      succeeded: 2,
      failed: 0,
      completedAt: expect.any(Date),
      items: [
        half.items[0],
        {
          id: b.id,
          statusCode: 'succeeded',
          attempts: 2,
          lastErrorCode: null,
          payloadHash: digest(secondHalf),
        },
      ],
    });
    expect(done.payload).toEqual({ ...payload, dayStateBaseline: baseline(people) });
    const batch = await state(f, 'posted');
    const posted = await accounts(f, 'posted');
    expect(posted.days.slice(0, 500)).toEqual(saved.days);
    expect(posted.entries.slice(0, 1000)).toEqual(saved.entries);
    expect(posted.segments).toEqual(saved.segments);
    await visibility(f, 'posted');
    const notices = await intents(f, 'posted');
    expect(notices).toEqual(expect.arrayContaining(prior));

    // 空转一轮只能证明没有待领项。另用同一任务的两个 item 和同一批次主动重入。
    expect(await worker.drainOnce({ now: half.availableAt })).toMatchObject({
      jobsEnqueued: 0,
      jobClaimed: false,
      commitAttempted: false,
    });
    for (const item of done.items) {
      await expect(preparation.prepareChunk(jobId, item.id)).resolves.toMatchObject({
        jobId,
        itemId: item.id,
        skipped: true,
        memberCount: 0,
        entriesInserted: 0,
        dayRowsWritten: 0,
      });
    }
    const replayBatch = (runStatus: 'posted' | 'closed') =>
      expect(committer.commitReadyBatch(postingBatchId)).resolves.toMatchObject({
        postingBatchId,
        settlementVersionId,
        batchStatus: 'committed',
        runStatus,
        memberCount: 1000,
        dayStateCount: 1000,
        entryCount: 2000,
        committedAt: batch.committedAt,
        replayed: true,
      });
    await replayBatch('posted');
    expect(await readJob(f)).toEqual(done);
    expect(await state(f, 'posted')).toEqual(batch);
    expect(await accounts(f, 'posted')).toEqual(posted);
    expect(await intents(f, 'posted')).toEqual(notices);

    // 本版自动入账。关账和完结各自走原命令，不能推断已实现无人操作的自动完结。
    const closed = await close('r10-close').expect(expectOk);
    expect(closed.body.data).toMatchObject({
      outcome: 'closed',
      revision: 1,
      postingBatchId,
      settlementVersionId,
      gaps: [],
      replayed: false,
    });
    expect(closed.body.data.checks).toHaveLength(8);
    for (const check of closed.body.data.checks) {
      expect(check).toMatchObject({ passed: true, count: 0 });
    }
    const replay = await close('r10-close').expect(expectOk);
    expect(replay.body.data).toMatchObject({
      outcome: 'closed',
      closureRevisionId: closed.body.data.closureRevisionId,
      replayed: true,
    });
    const finished = await complete().expect(expectOk);
    expect(finished.body.data.statusCode).toBe('completed');
    const closedNotices = await intents(f, 'closed');
    expect(closedNotices).toEqual(expect.arrayContaining(notices));
    expectBizError(await complete(), BizCode.ACTIVITY_STATUS_INVALID);
    await replayBatch('closed');
    expect(await state(f, 'closed')).toEqual(batch);
    expect(await readJob(f)).toEqual(done);
    expect(await accounts(f, 'closed')).toEqual(posted);
    expect(await intents(f, 'closed')).toEqual(closedNotices);
    await visibility(f, 'closed');
  });
});
