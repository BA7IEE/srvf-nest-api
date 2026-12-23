import { execFileSync } from 'node:child_process';
import { Role } from '@prisma/client';
import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { ActivitiesModule } from '../../src/modules/activities/activities.module';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import { ActivityResponsibilityService } from '../../src/modules/activities/activity-responsibility.service';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import { AttendancePunchSegmentRevisionService } from '../../src/modules/attendances/attendance-punch-segment-revision.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser, TEST_PASSWORD } from '../fixtures/users.fixture';
import {
  closeD13Fixture,
  createD13ActivePolicy,
  createD13Draft,
  createD13Fixture,
  D13_ADMIN,
  D13_APP,
  explicitTimePolicyChange,
  type D13Fixture,
} from '../helpers/activity-time-policy.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { assertTestDatabaseUrl } from '../setup/test-db';

const startAt = new Date('2020-03-01T08:00:00Z');
const endAt = new Date('2020-03-01T09:00:00Z');

describe('普通队员只靠本活动的负责人投影完成分类时长结算', () => {
  let f: D13Fixture;

  beforeAll(async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      ACTIVITY_V11_WORKFLOW_ENABLED: 'true',
      ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED: 'true',
    });
    f = await createD13Fixture();
    // 复用真实 seed 补齐历史夹具的内置角色。辅助账号只负责政策和历史场次准备。
    assertTestDatabaseUrl(process.env.DATABASE_URL);
    execFileSync('pnpm', ['prisma:seed'], {
      env: {
        ...process.env,
        APP_ENV: 'test',
        SUPER_ADMIN_USERNAME: 'owner-seed-admin',
        SUPER_ADMIN_PASSWORD: TEST_PASSWORD,
        SUPER_ADMIN_EMAIL: '',
        RBAC_INITIAL_OPS_ADMIN_USER_ID: '',
      },
      stdio: 'pipe',
    });
    await f.db.contributionRule.create({
      data: { activityTypeCode: 'event_support', attendanceRoleCode: 'service', pointsBelow: 2 },
    });
  }, 90000);

  afterAll(async () => {
    await closeD13Fixture(f);
    jest.restoreAllMocks();
  });

  async function member(label: string) {
    const user = await createTestUser(f.app, { username: f.key(label), role: Role.USER });
    const person = await f.db.member.create({
      data: { memberNo: f.key(label), ...memberIdentityData(label), gradeCode: 'level-2' },
    });
    await f.db.user.update({ where: { id: user.id }, data: { memberId: person.id } });
    await f.db.memberOrganizationMembership.create({
      data: { memberId: person.id, organizationId: f.organizationId },
    });
    return {
      id: user.id,
      memberId: person.id,
      auth: (await loginAs(f.app, user.username)).authHeader,
    };
  }

  async function publishedActivity(owner: { id: string; memberId: string }) {
    const { activityId, sessionId, positionId } = await createD13Draft(f, { withPosition: true });
    if (!positionId) throw new Error('缺少场次岗位');
    const pointer = await createD13ActivePolicy(f, undefined, {
      effectiveFrom: '2019-01-01T00:00:00.000Z',
      effectiveUntil: '2101-01-01T00:00:00.000Z',
    });
    const selected = await request(httpServer(f.app))
      .patch(`${D13_APP}/${activityId}/time-policy-selection`)
      .set('Authorization', f.creator.auth)
      .send({
        operationKey: f.key('policy'),
        expectedRevision: 0,
        changes: [
          explicitTimePolicyChange(pointer, {
            layerCode: 'activity',
            sessionId: null,
            positionId: null,
          }),
        ],
      })
      .expect(200);
    const selection = await f.db.activityTimePolicySelectionRevision.findUniqueOrThrow({
      where: { id: selected.body.data.selectionRevisionId as string },
    });
    // 与分类结算用例一样构造已自然结束的场次，快照必须早于签到。由发布业务创建责任和投影。
    const publishedAt = new Date('2020-02-01T00:00:00Z');
    await f.db.$transaction(async (tx) => {
      await tx.activity.update({
        where: { id: activityId },
        data: {
          startAt,
          endAt,
          registrationDeadline: new Date('2020-02-28T00:00:00Z'),
          statusCode: 'published',
          initiatorMemberId: owner.memberId,
        },
      });
      await tx.activitySession.update({
        where: { id: sessionId },
        data: {
          startAt,
          endAt,
          checkInOpenAt: startAt,
          checkInCloseAt: endAt,
          checkOutOpenAt: startAt,
          checkOutCloseAt: endAt,
        },
      });
      await tx.activitySessionPosition.update({
        where: { id: positionId },
        data: { startAt, endAt },
      });
      const review = await tx.activityPublishReview.create({
        data: {
          activityId,
          requestType: 'initial',
          requestVersion: 1,
          baseRevision: 0,
          status: 'approved',
          snapshot: {},
          submittedByUserId: owner.id,
          submittedAt: publishedAt,
          reviewedByUserId: f.reviewer.id,
          reviewedAt: publishedAt,
        },
      });
      await tx.activityRuleSnapshot.create({
        data: {
          activityId,
          workflowRevision: 0,
          timePolicySelectionRevisionId: selection.id,
          resolvedConfig: {
            sessions: [{ sessionId, positions: [{ positionId, attendanceRoleCode: 'service' }] }],
            timePolicyPointers: {
              selectionRevisionId: selection.id,
              selectionRevision: selection.revision,
              selectionHash: selection.selectionHash,
              selection: selection.selectionJson,
            },
          },
          snapshotHash: 'a'.repeat(64),
          createdByReviewId: review.id,
          createdAt: publishedAt,
        },
      });
      await f.app
        .get(ActivityResponsibilityService)
        .createOwnerForPublish(
          tx,
          activityId,
          owner.memberId,
          f.reviewer.id,
          publishedAt,
          Role.USER,
          { requestId: f.key('publish'), ip: null, ua: null },
        );
    });
    return { activityId, sessionId, positionId };
  }

  async function recordAttendance(activityId: string, sessionId: string, positionId: string) {
    // 普通扫码签到、签退。纸质补录另需人工确认，不能用来验证全自动认定。
    const { memberId, id: operatorUserId } = f.creator;
    const registration = await f.db.activityRegistration.create({
      data: { activityId, memberId, statusCode: 'pass' },
    });
    const identity = await f.db.activityParticipationIdentity.create({
      data: {
        activityId,
        sessionId,
        memberId,
        registrationId: registration.id,
        currentStatusCode: 'pass',
        currentPositionId: positionId,
        populationIncluded: true,
      },
    });
    const events = await f.db.attendancePunchEvent.createManyAndReturn({
      data: (['check_in', 'check_out'] as const).map((eventTypeCode, index) => ({
        activityId,
        sessionId,
        positionId,
        participationIdentityId: identity.id,
        memberId,
        operatorUserId,
        eventTypeCode,
        sourceCode: 'self_qr',
        occurredAt: index === 0 ? startAt : endAt,
        receivedAt: index === 0 ? startAt : endAt,
        eventKey: f.key(eventTypeCode),
        requestHash: 'b'.repeat(64),
        evidenceRevision: 0,
      })),
    });
    const session = await f.db.activitySession.findUniqueOrThrow({ where: { id: sessionId } });
    await f.db.$transaction((tx) =>
      f.app.get(AttendancePunchSegmentRevisionService).rebuild({
        tx,
        identityId: identity.id,
        events: events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime()),
        session,
        operationEventType: 'check_out',
      }),
    );
  }

  it('本场封场、生成、认定、准备、送审、两审入账、关账和手机完结，同组织另一场的负责人无权操作', async () => {
    const owner = await member('owner');
    const other = await member('other');
    const { activityId, sessionId, positionId } = await publishedActivity(owner);
    const otherActivity = await publishedActivity(other);
    const server = httpServer(f.app);
    const base = `${D13_APP}/${activityId}`;
    const post = (path: string, body: object, auth = owner.auth) =>
      request(server)
        .post(base + path)
        .set('Authorization', auth)
        .send(body);
    const get = (path: string, auth = owner.auth) =>
      request(server)
        .get(base + path)
        .set('Authorization', auth);
    const ownerGrants = () =>
      f.db.roleBinding.findMany({
        where: { principalId: { in: [owner.id, owner.memberId] } },
        select: {
          principalType: true,
          principalId: true,
          role: { select: { code: true } },
          scopeType: true,
          scopeActivityId: true,
          note: true,
          status: true,
        },
      });
    const assignment = await f.db.activityResponsibilityAssignment.findFirstOrThrow({
      where: {
        activityId,
        memberId: owner.memberId,
        responsibilityType: 'owner',
        status: 'active',
      },
    });
    const projected = [
      {
        principalType: 'MEMBER',
        principalId: owner.memberId,
        role: { code: 'activity-owner' },
        scopeType: 'ACTIVITY',
        scopeActivityId: activityId,
        status: 'ACTIVE',
        note: `system:activity-responsibility:${assignment.id}`,
      },
    ];
    expect(await ownerGrants()).toEqual(projected);
    const unavailable = BizCode.ACTIVITY_TIME_SETTLEMENT_REFERENCE_UNAVAILABLE;
    expectBizError(
      await request(server)
        .get(`${D13_APP}/${otherActivity.activityId}/time-settlement`)
        .set('Authorization', owner.auth),
      unavailable,
    );

    await recordAttendance(activityId, sessionId, positionId);
    expectBizError(await post('/evidence-seals', {}, other.auth), BizCode.RBAC_FORBIDDEN);
    const seal = await post('/evidence-seals', {}).expect(200);
    expectBizError(
      await post('/settlement/generate', { operationKey: f.key('other') }, other.auth),
      BizCode.RBAC_FORBIDDEN,
    );
    const generated = await post('/settlement/generate', {
      operationKey: f.key('generate'),
    }).expect(200);
    const time = '/time-settlement';
    const workbench = await get(time).expect(200);
    const draft = workbench.body.data.draft;
    expect(draft).toMatchObject({
      evidenceSealId: seal.body.data.sealId,
      version: generated.body.data.settlementVersion,
      sealCurrent: true,
    });
    const sources = await get(time + '/sources').expect(200);
    expect(sources.body.data.items).toHaveLength(1);
    const source = sources.body.data.items[0];
    expect(source.blockerCode).toBe('allocation_required');
    const proof = {
      expectedDraftVersion: draft.version,
      expectedEvidenceSealId: draft.evidenceSealId,
    };
    const recognize = {
      ...proof,
      expectedEvidenceRevision: draft.evidenceRevision,
      expectedPopulationRevision: draft.populationRevision,
      expectedWorkflowRevision: draft.workflowRevision,
      operationKey: f.key('recognize'),
      sourceSegmentId: source.sourceSegmentId,
      expectedRevision: source.allocationRevision,
      recognitionModeCode: 'automatic',
      evidenceAttachmentIds: [],
    };
    expectBizError(await get(time, other.auth), unavailable);
    expectBizError(await post(time + '/allocations', recognize, other.auth), unavailable);
    await post(time + '/allocations', recognize).expect(200);
    expect((await get(time).expect(200)).body.data).toMatchObject({ ready: true, blockers: [] });
    const prepare = { ...proof, operationKey: f.key('prepare'), expectedTimeRevision: 0 };
    expectBizError(await post(time + '/prepare', prepare, other.auth), unavailable);
    const prepared = (await post(time + '/prepare', prepare).expect(200)).body.data;
    expect(prepared).toMatchObject({ kindCode: 'draft', bucketCount: 4, sourceCount: 4 });
    const submit = {
      ...proof,
      operationKey: f.key('submit'),
      timeRevisionId: prepared.timeRevisionId,
      expectedBucketContentHash: prepared.bucketContentHash,
    };
    expectBizError(await post(time + '/submit', submit, other.auth), unavailable);
    const submitted = (await post(time + '/submit', submit).expect(200)).body.data;
    expect(submitted).toMatchObject({
      kindCode: 'submitted',
      bucketContentHash: prepared.bucketContentHash,
    });
    const versionId = submitted.settlementVersionId as string;
    const version = await f.db.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: {
        createdByUserId: true,
        evidenceSealId: true,
        evidenceRevision: true,
        populationRevision: true,
        workflowRevision: true,
        contentHash: true,
      },
    });
    const { createdByUserId, ...facts } = version;
    expect(createdByUserId).toBe(owner.id);
    const first = await member('first');
    const final = await member('final');
    // 一审员同时具备终审权限，验证同一版本不能兼任两审。
    for (const [principalId, code] of [
      [first.id, 'attendance-first-reviewer'],
      [first.id, 'attendance-final-reviewer'],
      [final.id, 'attendance-final-reviewer'],
    ]) {
      await f.db.roleBinding.create({
        data: {
          principalId,
          principalType: 'USER',
          scopeType: 'GLOBAL',
          role: { connect: { code } },
        },
      });
    }
    const approve = (stage: 'first' | 'final', auth: string) =>
      request(server)
        .post(`${D13_ADMIN}/attendance-settlements/${versionId}/${stage}-approve`)
        .set('Authorization', auth)
        .send({ ...facts, operationKey: f.key(stage) });
    expectBizError(await approve('first', owner.auth), BizCode.RBAC_FORBIDDEN);
    await approve('first', first.auth).expect(200);
    expectBizError(await approve('final', owner.auth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await approve('final', first.auth), BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN);
    const approved = await approve('final', final.auth).expect(200);
    const batchId = approved.body.data.ledgerPostingBatchId as string;
    expect(
      await f.db.settlementReviewAction.findMany({
        where: { settlementVersionId: versionId },
        select: { stageCode: true, actionCode: true, actorUserId: true },
        orderBy: { stageCode: 'asc' },
      }),
    ).toEqual([
      { stageCode: 'final', actionCode: 'approve', actorUserId: final.id },
      { stageCode: 'first', actionCode: 'approve', actorUserId: first.id },
    ]);
    // 首轮入队，后续轮次准备账本。HTTP 实例不自动提交 ready 批次。
    await f.app.get(ActivityBatchWorker).drainUntilIdle(6);
    expect(
      await f.db.ledgerPostingBatch.findUniqueOrThrow({ where: { id: batchId } }),
    ).toMatchObject({
      settlementVersionId: versionId,
      statusCode: 'ready',
    });
    const committer = f.app
      .select(ActivitiesModule)
      .get(LedgerReadyBatchCommitter, { strict: true });
    await committer.commitReadyBatch(batchId);
    expect(
      await f.db.participationTimeLedgerEntry.count({ where: { postingBatchId: batchId } }),
    ).toBe(4);
    const ledgerUrl = `${time}/revisions/${submitted.timeRevisionId}/ledger`;
    expectBizError(await get(ledgerUrl, other.auth), unavailable);
    const ledger = (await get(ledgerUrl).expect(200)).body.data;
    expect(ledger).toMatchObject({
      postingBatchId: batchId,
      entryCount: 4,
      recognizedSecondsTotal: '3600',
    });
    expect(ledger.categories).toContainEqual({
      categoryCode: 'volunteer_service',
      recognizedSecondsTotal: '3600',
    });
    expectBizError(await get('/time-corrections'), unavailable);
    const posted = (await get('/settlement').expect(200)).body.data.posted;
    expect(posted).toMatchObject({ id: versionId, postingBatchId: batchId });
    const close = {
      operationKey: f.key('close'),
      expectedSettlementVersionId: posted.id,
      expectedPostingBatchId: posted.postingBatchId,
    };
    expectBizError(await post('/settlement/close', close, other.auth), BizCode.RBAC_FORBIDDEN);
    expect((await post('/settlement/close', close).expect(200)).body.data.outcome).toBe('closed');
    expectBizError(await post('/complete', {}, other.auth), BizCode.RBAC_FORBIDDEN);
    expect((await post('/complete', {}).expect(200)).body.data).toEqual({
      activityId,
      statusCode: 'completed',
    });
    expect(await ownerGrants()).toEqual(projected);
  }, 60000);
});
