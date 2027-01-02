import { ConfigService } from '@nestjs/config';
import { BindingScopeType, PrincipalType, Prisma, Role } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import request from 'supertest';

import type { AttendanceConfig } from '../../src/config/app.config';
import { ActivityClosureService } from '../../src/modules/activities/activity-closure.service';
import { ActivityStatusCommandService } from '../../src/modules/activities/activity-status-command.service';
import { ActivityTimeSettlementService } from '../../src/modules/activities/activity-time-settlement.service';
import type {
  AppActivityTimeCorrectionDetailDto,
  AppActivityTimeCorrectionPrepareResultDto,
  AppActivityTimeCorrectionSourceDto,
  AppActivityTimeCorrectionSubmitResultDto,
} from '../../src/modules/activities/dto/app/app-activity-time-correction.dto';
import type {
  AppTimeCorrectionReportDto,
  AppTimeLedgerReportDto,
} from '../../src/modules/activities/dto/app/app-activity-time-settlement.dto';
import { EvidenceSealService } from '../../src/modules/activities/evidence-seal.service';
import { LedgerPostingService } from '../../src/modules/activities/ledger-posting.service';
import { LedgerPreparationService } from '../../src/modules/activities/ledger-preparation.service';
import { ParticipationTimeTruthQueryService } from '../../src/modules/activities/participation-time-truth-query.service';
import { SettlementDraftService } from '../../src/modules/activities/settlement-draft.service';
import { SettlementReviewService } from '../../src/modules/activities/settlement-review.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import {
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_CHANNEL_WECOM,
  NOTIFICATION_TYPE_ATTENDANCE_RESULT,
  OUTBOX_EVENT_TARGETED_NOTIFICATION,
} from '../../src/modules/notifications/notification.constants';
import { loadActiveUserIdentityInTx } from '../../src/modules/users/user-active-identity.query';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import {
  assertR5CiOwnerConnection,
  r5CiAuthenticated,
  r5CiScope,
} from '../setup/r5-ci-instance-scope';
import {
  closeD13Fixture,
  createD13ActivePolicy,
  createD13Draft,
  createD13Fixture,
  D13_APP,
  type D13Fixture,
  explicitTimePolicyChange,
} from './activity-time-policy.fixture';
import { httpServer } from './http-server';
import { memberIdentityData } from './member-identity.fixture';
import {
  assertR5CiActorsWithoutPositions,
  humanCorrectionTestApp,
  humanCorrectionTestClient,
} from './r5-ci-authenticated-runtime';

const start = new Date('2026-03-01T19:00:00+08:00');
const original = new Date('2026-03-01T21:00:00+08:00');
const later = new Date('2026-03-01T23:00:00+08:00');
const end = new Date('2026-03-02T02:00:00+08:00');
const increase = {
  plannedStart: original,
  originalCheckIn: original,
  originalPoints: '2.00',
  checkIn: start,
  reason: '复核现场登记，本人实际于当晚 19:00 到场，次日 02:00 离场',
  seconds: 25200,
  hours: '7.00',
  delta: 7200,
};
export const decrease = {
  plannedStart: later,
  originalCheckIn: original,
  originalPoints: '2.00',
  checkIn: later,
  reason: '复核现场登记，本人实际于当晚 23:00 到场，次日 02:00 离场',
  seconds: 10800,
  hours: '3.00',
  delta: -7200,
};
export const decreaseFromSeven = {
  plannedStart: original,
  originalCheckIn: start,
  // 原账按北京日计算，19 点到午夜为 5 小时得 2 分，次日 2 小时得 1 分。
  originalPoints: '3.00',
  checkIn: original,
  reason: '复核现场登记，本人实际于当晚 21:00 到场，次日 02:00 离场',
  seconds: 18000,
  hours: '5.00',
  delta: -7200,
};
export const originallyLate = { ...increase, plannedStart: start };
export const newlyLate = { ...decrease, plannedStart: original };
// 合成库单独指定审核部门。原 APD 第二归属及任职保留作调离对照。
export const reviewDepartmentId = 'capi08reviewteam000000001';
const volunteer = 'volunteer_service';

const meta = { requestId: 'ordinary-correction-review', ip: null, ua: null };
export const firstPermission = 'activity.settlement-first-review.record';
export const finalPermission = 'activity.settlement-final-review.record';
const ownerPermissions = [
  'activity.contribution-policy.read',
  'activity.contribution-policy.select',
  'activity.time-settlement.read',
  'activity.time-settlement.prepare',
  'activity.time-allocation.recognize',
  'activity.settlement-submit.record',
] as const;

export type ReviewFixture = D13Fixture & { readonly finalReviewer: D13Fixture['reviewer'] };

// 只在普通合成库提供真实的任职型绑定。原 USER 授码保留作调离后的反例。
// 两种绑定的动作和范围相同，不给一审员终审权，不给任一审核员分摊权。
export async function designate(f: D13Fixture, memberId: string, stage: 'first' | 'final') {
  if (r5CiAuthenticated()) throw new Error('此用例只适用普通隔离库');
  const { db, organizationId, key } = f;
  const { parentId } = await db.organization.findUniqueOrThrow({ where: { id: organizationId } });
  const department = await db.organization.upsert({
    where: { code: 'APD' },
    create: { name: '合成行政外联部', code: 'APD', nodeTypeCode: 'functional-dept', parentId },
    update: {},
  });
  const membership = await db.memberOrganizationMembership.findFirst({
    where: { organizationId: department.id, memberId, status: 'ACTIVE', deletedAt: null },
  });
  if (!membership) {
    await db.memberOrganizationMembership.create({
      data: { organizationId: department.id, memberId, membershipType: 'SECONDARY' },
    });
  }
  const position = await db.organizationPosition.create({
    data: { code: key('post'), name: '合成在岗人员', categoryCode: 'STAFF' },
  });
  const assignment = await db.organizationPositionAssignment.create({
    data: { memberId, organizationId: department.id, positionId: position.id, startedAt: start },
  });
  const code = stage === 'first' ? firstPermission : finalPermission;
  const roleCode = stage === 'first' ? 'attendance-first-reviewer' : 'attendance-final-reviewer';
  const role = await db.rbacRole.upsert({
    where: { code: roleCode },
    create: {
      code: roleCode,
      displayName: '合成指定审核员',
      rolePermissions: { create: { permission: { connect: { code } } } },
    },
    update: {},
  });
  await db.roleBinding.create({
    data: {
      principalType: PrincipalType.POSITION_ASSIGNMENT,
      principalId: assignment.id,
      roleId: role.id,
      scopeType: stage === 'first' ? BindingScopeType.ORGANIZATION : BindingScopeType.GLOBAL,
      scopeOrgId: stage === 'first' ? organizationId : null,
    },
  });
}

async function actorFor(f: D13Fixture, person: D13Fixture['creator']) {
  const actor = await loadActiveUserIdentityInTx(f.db, person.id);
  if (!actor || actor.memberId !== person.memberId) throw new Error('测试账号与在用队员不符');
  expect(actor.role).toBe(person.id === f.creator.id ? Role.SUPER_ADMIN : Role.USER);
  return actor;
}

export async function createReviewFixture(
  route: 'ordinary' | 'authenticated',
): Promise<ReviewFixture> {
  // D7 必须先由既有隔离驱动核过来源、绑定双目录并通过身份校验。不能退回普通连接。
  if (route === 'authenticated') r5CiScope();
  else if (r5CiAuthenticated()) throw new Error('此用例只适用普通隔离库');
  const f = await createD13Fixture();
  const { app, db, organizationId, key } = f;
  try {
    if (route === 'authenticated') {
      if (!f.humanApp || f.humanApp === app) throw new Error('缺少独立认证应用');
      // 已有的 P 连接再核同一库的真实绑定，成功后才允许构造更正业务样本。
      const caller = humanCorrectionTestClient(f);
      await caller.$queryRaw`SELECT public.r5_correction_boundary_preflight()::text`;
    }
    const user = await createTestUser(app, { username: key('final'), role: Role.USER });
    const member = await db.member.create({
      data: {
        memberNo: key('final_member'),
        ...memberIdentityData('合成终审人'),
        gradeCode: 'level-3',
      },
    });
    await db.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await db.memberOrganizationMembership.create({ data: { memberId: member.id, organizationId } });

    // D13 已给甲原有的组织时长政策读选权，乙的发布审核权不能代替结算一审。
    for (const { principalId, codes, scopeType } of [
      {
        principalId: f.creator.id,
        codes: ownerPermissions,
        scopeType: BindingScopeType.ORGANIZATION,
      },
      {
        principalId: f.reviewer.id,
        codes: [firstPermission],
        scopeType: BindingScopeType.ORGANIZATION,
      },
      { principalId: user.id, codes: [finalPermission], scopeType: BindingScopeType.GLOBAL },
    ]) {
      const role = await db.rbacRole.create({
        data: { code: key('role'), displayName: '合成更正审核角色' },
      });
      for (const code of codes) {
        const [moduleName, action, resourceType] = code.split('.');
        const permission = await db.permission.upsert({
          where: { code },
          create: { code, module: moduleName, action, resourceType },
          update: {},
        });
        await db.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
      }
      await db.roleBinding.create({
        data: {
          principalType: PrincipalType.USER,
          principalId,
          roleId: role.id,
          scopeType,
          scopeOrgId: scopeType === BindingScopeType.ORGANIZATION ? organizationId : null,
        },
      });
    }
    if (route === 'ordinary') {
      await designate(f, f.reviewer.memberId, 'first');
      await designate(f, member.id, 'final');
    }
    const { parentId } = await db.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    if (!parentId) throw new Error('缺少合成根组织');
    await db.$transaction(async (tx) => {
      await tx.organization.create({
        data: {
          id: reviewDepartmentId,
          name: '合成审核部门',
          nodeTypeCode: 'functional-dept',
          parentId,
        },
      });
      await tx.organizationClosure.createMany({
        data: [
          { ancestorId: parentId, descendantId: reviewDepartmentId, depth: 1 },
          { ancestorId: reviewDepartmentId, descendantId: reviewDepartmentId, depth: 0 },
        ],
      });
      for (const memberId of [f.reviewer.memberId, member.id])
        await transferPrimary(tx, memberId, organizationId, reviewDepartmentId);
    });
    // 底账和手机更正分属两个应用，两者必须使用实际存在的同一指定部门。
    for (const target of new Set([app, humanCorrectionTestApp(f)])) {
      const attendance = target.get(ConfigService).getOrThrow<AttendanceConfig>('app.attendance');
      attendance.reviewOrganizationId = reviewDepartmentId;
    }
    await assertR5CiActorsWithoutPositions(db);
    return {
      ...f,
      finalReviewer: {
        id: user.id,
        memberId: member.id,
        auth: (await loginAs(app, user.username)).authHeader,
      },
    };
  } catch (error) {
    await closeD13Fixture(f);
    throw error;
  }
}

// 按 D4 普通单场夹具建稿。政策同时覆盖建稿时点和历史场次，不能用 D13 的默认生效期。
async function historicalSession(f: D13Fixture, plannedStart: Date) {
  const { db, creator } = f;
  const { activityId, sessionId, positionId } = await createD13Draft(f, { withPosition: true });
  if (!positionId) throw new Error('缺少活动保障服务岗');
  const pointer = await createD13ActivePolicy(
    f,
    {
      defaultCategory: volunteer,
      roleMappings: [],
      allowSplit: true,
      specialIntervals: {
        preparation: { mode: 'exclude' },
        duty: { mode: 'exclude' },
        travel: { mode: 'exclude' },
      },
      rounding: { mode: 'floor', quantumSeconds: 60 },
      evidence: { requiredSources: [], requireManualRecognition: false },
      manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
    },
    {
      effectiveFrom: '1900-01-01T00:00:00.000Z',
      effectiveUntil: '2101-01-01T00:00:00.000Z',
    },
  );
  const selected = await request(httpServer(f.app))
    .patch(`${D13_APP}/${activityId}/time-policy-selection`)
    .set('Authorization', creator.auth)
    .send({
      operationKey: f.key('time_selection'),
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
  const selection = await db.activityTimePolicySelectionRevision.findUniqueOrThrow({
    where: { id: selected.body.data.selectionRevisionId as string },
  });

  // 保留建稿时的将来日期检查，之后才固定已发布的历史活动、场岗和打卡窗。
  // 19 点起开放签到。计划开场和实际打卡分别入库，迟到早退由结算投影判断。
  const period = { startAt: plannedStart, endAt: end };
  await db.activity.update({
    where: { id: activityId },
    data: { ...period, statusCode: 'published' },
  });
  const { lateGraceMinutes, earlyLeaveThresholdMinutes } = await db.activitySession.update({
    where: { id: sessionId },
    data: {
      ...period,
      checkInOpenAt: start,
      checkInCloseAt: end,
      checkOutOpenAt: start,
      checkOutCloseAt: end,
    },
    select: { lateGraceMinutes: true, earlyLeaveThresholdMinutes: true },
  });
  await db.activitySessionPosition.update({ where: { id: positionId }, data: period });
  await db.activityResponsibilityAssignment.create({
    data: {
      activityId,
      memberId: creator.memberId,
      responsibilityType: 'owner',
      status: 'active',
      canManageRegistrations: true,
      canManageAttendance: true,
      assignedByUserId: creator.id,
      source: 'publish',
    },
  });
  const review = await db.activityPublishReview.create({
    data: {
      activityId,
      requestType: 'initial',
      requestVersion: 1,
      baseRevision: 0,
      status: 'approved',
      snapshot: {},
      directPublish: true,
      submittedByUserId: creator.id,
      submittedAt: start,
      reviewedByUserId: creator.id,
      reviewedAt: start,
    },
  });
  // 原例只冻结时长政策。未冻结的贡献政策草稿不参与 legacy 计分。
  await db.activityRuleSnapshot.create({
    data: {
      activityId,
      workflowRevision: 0,
      timePolicySelectionRevisionId: selection.id,
      contributionPolicySelectionRevisionId: null,
      resolvedConfig: {
        sessions: [
          {
            sessionId,
            lateGraceMinutes,
            earlyLeaveThresholdMinutes,
            positions: [{ positionId, attendanceRoleCode: 'service' }],
          },
        ],
        timePolicyPointers: {
          selectionRevisionId: selection.id,
          selectionRevision: selection.revision,
          selectionHash: selection.selectionHash,
          selection: selection.selectionJson,
        },
        contributionPolicyPointers: null,
      },
      snapshotHash: 'a'.repeat(64),
      createdByReviewId: review.id,
      createdAt: new Date('2019-12-01T00:00:00.000Z'),
    },
  });
  return { activityId, sessionId, positionId };
}

// 两份考勤先一起封场，按生成后的当前段逐人分摊。原结算两审只用来建立已完结的底账。
async function postOriginal(f: ReviewFixture, activityId: string, memberId: string) {
  const { app, db, key } = f;
  const owner = await actorFor(f, f.creator);
  const firstActor = await actorFor(f, f.reviewer);
  const finalActor = await actorFor(f, f.finalReviewer);
  const authz = app.get(AuthzService);
  const orgScope = { hasPermission: true, global: false, organizationIds: [f.organizationId] };
  for (const code of [
    ...ownerPermissions,
    'activity.time-policy.read',
    'activity.time-policy.select',
  ]) {
    expect(await authz.getExplicitVisibleOrganizationScope(owner, code, db)).toMatchObject(
      orgScope,
    );
  }
  expect(
    await authz.getExplicitVisibleOrganizationScope(firstActor, firstPermission, db),
  ).toMatchObject(orgScope);
  expect(
    await authz.getExplicitVisibleOrganizationScope(finalActor, finalPermission, db),
  ).toMatchObject({ hasPermission: true, global: true });

  await app.get(EvidenceSealService).seal(activityId, owner, meta);
  const draft = await app.get(SettlementDraftService).generate(activityId, owner, meta);
  expect(draft).toMatchObject({ personCount: 2, serviceSegmentCount: 2, blockedItemCount: 0 });
  const seal = await db.evidenceSeal.findUniqueOrThrow({ where: { id: draft.evidenceSealId } });
  const base = { expectedDraftVersion: draft.settlementVersion, expectedEvidenceSealId: seal.id };
  const currentSegment = (id: string) =>
    db.participantServiceSegmentRevision.findFirstOrThrow({
      where: { identity: { activityId, memberId: id }, statusCode: 'draft' },
      orderBy: { revision: 'desc' },
    });
  const peer = await currentSegment(f.creator.memberId);
  const segment = await currentSegment(memberId);
  const time = app.get(ActivityTimeSettlementService);
  for (const source of [peer, segment]) {
    await time.allocate(
      activityId,
      {
        ...base,
        expectedEvidenceRevision: seal.evidenceRevision,
        expectedPopulationRevision: seal.populationRevision,
        expectedWorkflowRevision: seal.workflowRevision,
        operationKey: key('allocate'),
        sourceSegmentId: source.id,
        expectedRevision: 0,
        recognitionModeCode: 'automatic',
        evidenceAttachmentIds: [],
      },
      owner,
      meta,
    );
  }
  const prepared = await time.prepare(
    activityId,
    {
      ...base,
      operationKey: key('prepare'),
      expectedTimeRevision: 0,
    },
    owner,
    meta,
  );
  const posted = await time.submit(
    activityId,
    {
      ...base,
      operationKey: key('submit'),
      timeRevisionId: prepared.timeRevisionId,
      expectedBucketContentHash: prepared.bucketContentHash,
    },
    owner,
    meta,
  );
  expect(posted).toMatchObject({
    kindCode: 'submitted',
    bucketCount: 8,
    sourceCount: 8,
    bucketContentHash: prepared.bucketContentHash,
  });

  const expectation = await db.attendanceSettlementVersion.findUniqueOrThrow({
    where: { id: posted.settlementVersionId },
    select: {
      evidenceSealId: true,
      evidenceRevision: true,
      populationRevision: true,
      workflowRevision: true,
      contentHash: true,
    },
  });
  const review = app.get(SettlementReviewService);
  await review.firstReview(
    {
      activityId,
      actionCode: 'approve',
      expectation,
      operationKey: key('first_review'),
      requestHash: 'c'.repeat(64),
    },
    firstActor,
    meta,
  );
  const { ledgerPostingBatchId: batchId } = await review.finalReview(
    {
      activityId,
      actionCode: 'approve',
      expectation,
      operationKey: key('final_review'),
      requestHash: 'd'.repeat(64),
    },
    finalActor,
    meta,
  );
  if (!batchId) throw new Error('原结算终审未生成入账批次');
  const preparation = app.get(LedgerPreparationService);
  const { jobId } = await preparation.ensurePrepareJob(batchId);
  const items = await db.activityBatchJobItem.findMany({
    where: { jobId },
    orderBy: { itemKey: 'asc' },
  });
  for (const item of items) await preparation.prepareChunk(jobId, item.id);
  expect((await preparation.finalize(jobId)).batchStatus).toBe('ready');
  const receipt = await app
    .get(LedgerPostingService)
    .commitBatch({ postingBatchId: batchId, operationKey: key('commit') }, finalActor, meta);
  expect(receipt).toMatchObject({
    postingBatchId: batchId,
    batchStatus: 'committed',
    memberCount: 2,
  });
  return { segment, posted, batchId, owner, firstActor, finalActor };
}

// 单场两人，沿用合成身份和封场夹具。只走有时段来源的 V3，贡献制度保持 legacy。
// 甲是负责人兼同场对照人。目标队员单独建号，不能拿给甲的入账提醒充当本人通知。
async function closedSession(f: ReviewFixture, originalCheckIn: Date, plannedStart: Date) {
  const { db, app, creator, reviewer, finalReviewer } = f;
  const member = await db.member.create({
    data: {
      memberNo: f.key('target'),
      ...memberIdentityData('合成增援队员'),
      gradeCode: 'level-3',
    },
  });
  const account = await createTestUser(app, { username: f.key('member') });
  await db.user.update({ where: { id: account.id }, data: { memberId: member.id } });
  await db.memberOrganizationMembership.create({
    data: { memberId: member.id, organizationId: f.organizationId },
  });
  await db.contributionRule.create({
    data: {
      activityTypeCode: 'event_support',
      attendanceRoleCode: 'service',
      durationThreshold: 4,
      pointsBelow: 1,
      pointsAbove: 2,
      status: 'ACTIVE',
    },
  });
  const { activityId, sessionId, positionId } = await historicalSession(f, plannedStart);
  for (const { memberId, operatorUserId, checkInAt, hash } of [
    { memberId: creator.memberId, operatorUserId: creator.id, checkInAt: start, hash: 'b' },
    { memberId: member.id, operatorUserId: account.id, checkInAt: originalCheckIn, hash: 'c' },
  ]) {
    const registration = await db.activityRegistration.create({
      data: { activityId, memberId, statusCode: 'pass' },
    });
    const { id: participationIdentityId } = await db.activityParticipationIdentity.create({
      data: {
        activityId,
        sessionId,
        memberId,
        registrationId: registration.id,
        currentPositionId: positionId,
        currentStatusCode: 'pass',
        populationIncluded: true,
      },
    });
    const punch = (eventTypeCode: string, occurredAt: Date) =>
      db.attendancePunchEvent.create({
        data: {
          activityId,
          sessionId,
          positionId,
          participationIdentityId,
          memberId,
          eventTypeCode,
          occurredAt,
          receivedAt: occurredAt,
          sourceCode: 'self_qr',
          operatorUserId,
          eventKey: f.key(eventTypeCode),
          requestHash: hash.repeat(64),
          evidenceRevision: 0,
        },
      });
    await db.participantServiceSegmentRevision.create({
      data: {
        participationIdentityId,
        segmentKey: '0001',
        revision: 1,
        sourceCheckInEventId: (await punch('check_in', checkInAt)).id,
        sourceCloseEventId: (await punch('check_out', end)).id,
        resultCode: 'valid',
        statusCode: 'draft',
        checkInAt,
        checkOutAt: end,
        serviceHours: (end.getTime() - checkInAt.getTime()) / 3_600_000,
      },
    });
  }
  const { segment, posted, batchId, owner, firstActor, finalActor } = await postOriginal(
    f,
    activityId,
    member.id,
  );
  const baseSettlementVersionId = posted.settlementVersionId;
  expect(
    await db.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: baseSettlementVersionId },
      select: { contributionRegimeCode: true },
    }),
  ).toEqual({ contributionRegimeCode: 'legacy' });
  const closed = await app.get(ActivityClosureService).close(
    activityId,
    {
      operationKey: f.key('close'),
      requestHash: 'e'.repeat(64),
      expectedSettlementVersionId: baseSettlementVersionId,
      expectedPostingBatchId: batchId,
    },
    owner,
    meta,
  );
  expect(closed.outcome).toBe('closed');
  await app.get(ActivityStatusCommandService).complete(activityId, owner, meta);
  const ref = { type: 'attendance_settlement_version' as const, id: baseSettlementVersionId };
  const authz = app.get(AuthzService);
  expect(new Set([creator.memberId, reviewer.memberId, finalReviewer.memberId]).size).toBe(3);
  expect(await authz.can(firstActor, firstPermission, ref)).toBe(true);
  expect(
    (await authz.getExplicitVisibleOrganizationScope(firstActor, finalPermission, db))
      .hasPermission,
  ).toBe(false);
  expect(await authz.can(finalActor, finalPermission, ref)).toBe(true);
  expect(
    (await authz.getExplicitVisibleOrganizationScope(finalActor, firstPermission, db))
      .hasPermission,
  ).toBe(false);
  return { activityId, segment, memberId: member.id, posted, batchId, baseSettlementVersionId };
}

// 只比较已生效的账。prepare 可以写待处理记录，不能抢先改变正式结果。
export async function official(f: ReviewFixture, activityId: string) {
  const { db } = f;
  const orderBy = { id: 'asc' as const };
  const committed = { activityId, postingBatch: { statusCode: 'committed' } };
  const current = { identity: { activityId }, statusCode: 'committed' };
  const identities = await db.activityParticipationIdentity.findMany({
    where: { activityId },
    select: { id: true, member: { select: { id: true } } },
    orderBy,
  });
  const seconds = await db.$transaction((tx) =>
    f.app
      .get(ParticipationTimeTruthQueryService)
      .readOfficialSecondsByIdentityInTx(tx, activityId, identities),
  );
  return {
    seconds,
    activity: await db.activity.findUniqueOrThrow({
      where: { id: activityId },
      select: { statusCode: true },
    }),
    punches: await db.attendancePunchEvent.findMany({ where: { activityId }, orderBy }),
    segments: await db.participantServiceSegmentRevision.findMany({ where: current, orderBy }),
    results: await db.participantSettlementResultRevision.findMany({ where: current, orderBy }),
    ledger: await db.participationLedgerEntry.findMany({ where: committed, orderBy }),
    roots: await db.participationTimeLedgerEntry.findMany({ where: { activityId }, orderBy }),
    receipts: await db.participationTimeCorrectionCommitReceipt.findMany({
      where: { activityId },
      orderBy,
    }),
    notices: await db.notificationOutboxIntent.findMany({
      where: {
        aggregateId: activityId,
        eventType: OUTBOX_EVENT_TARGETED_NOTIFICATION,
        payload: { path: ['notificationTypeCode'], equals: NOTIFICATION_TYPE_ATTENDANCE_RESULT },
      },
      select: { id: true, eventKey: true, destinationRef: true, payload: true },
      orderBy,
    }),
  };
}

export async function correctionSubmission(f: ReviewFixture, expected: typeof increase) {
  const { originalCheckIn, checkIn, reason } = expected;
  const originalSeconds = (end.getTime() - originalCheckIn.getTime()) / 1000;
  expect(originalSeconds + expected.delta).toBe(expected.seconds);
  const { activityId, segment, memberId, posted, batchId, baseSettlementVersionId } =
    await closedSession(f, originalCheckIn, expected.plannedStart);
  const { participationIdentityId } = segment;
  const server = httpServer(humanCorrectionTestApp(f));
  const base = D13_APP + '/' + activityId;
  const url = base + '/time-corrections';
  const get = (path: string) => request(server).get(path).set('Authorization', f.creator.auth);
  const root = (
    await get(base + '/time-settlement/revisions/' + posted.timeRevisionId + '/ledger')
      .query({ page: 1, pageSize: 100 })
      .expect(200)
  ).body.data as AppTimeLedgerReportDto;
  expect(root).toMatchObject({ postingBatchId: batchId, entryCount: 8, resultPage: { total: 8 } });
  const roots = root.resultPage.items;
  expect(roots).toHaveLength(8);
  const target = roots.find(
    (r) => r.participationIdentityId === participationIdentityId && r.categoryCode === volunteer,
  );
  if (!target) throw new Error('缺少目标队员的志愿服务根分录');
  expect(target.recognizedSeconds).toBe(originalSeconds);
  expect(
    roots.find(
      (r) => r.participationIdentityId !== participationIdentityId && r.categoryCode === volunteer,
    )?.recognizedSeconds,
  ).toBe(25200);
  const sources = await get(url + '/segment-sources')
    .query({ baseSettlementVersionId, participationIdentityId })
    .expect(200);
  const items = sources.body.data.items as AppActivityTimeCorrectionSourceDto[];
  expect(items).toHaveLength(1);
  const [{ segmentKey, checkOutAt, allocation }] = items;
  expect(items[0]).toMatchObject({
    baseSettlementVersionId,
    checkInAt: originalCheckIn.toISOString(),
    checkOutAt: end.toISOString(),
    allocation: {
      activityId,
      participationIdentityId,
      sourceSegmentId: segment.id,
      sourceSegmentRevision: segment.revision,
      recognitionModeCode: 'automatic',
    },
  });

  const before = await official(f, activityId);
  expect(before.activity.statusCode).toBe('completed');
  expect(before.receipts).toHaveLength(0);
  expect(before.punches).toHaveLength(4);
  expect(before.results).toHaveLength(2);
  expect(before.seconds.size).toBe(2);
  expect(before.seconds.get(participationIdentityId)).toBe(originalSeconds);
  for (const result of before.results) {
    if (result.participationIdentityId !== participationIdentityId)
      expect(before.seconds.get(result.participationIdentityId)).toBe(25200);
  }
  const prior = before.results.find((r) => r.participationIdentityId === participationIdentityId);
  if (!prior) throw new Error('目标队员未入账');
  expect(prior.recognizedServiceHours.toFixed(2)).toBe((originalSeconds / 3600).toFixed(2));
  expect(prior.recognizedContributionPoints.toFixed(2)).toBe(expected.originalPoints);

  // V3 要求回传十进制时长、全组根分录和原分摊。只改签到，数值从到离推导，省略改分。
  const seconds = (Date.parse(checkOutAt) - checkIn.getTime()) / 1000;
  expect(seconds).toBe(expected.seconds);
  const requestedChangeJson = {
    schemaVersion: 3,
    results: [],
    segments: [
      {
        participationIdentityId,
        segmentKey,
        checkInAt: checkIn.toISOString(),
        checkOutAt,
        resultCode: 'valid',
        serviceHours: (seconds / 3600).toFixed(2),
      },
    ],
    allocations: [
      {
        participationIdentityId,
        segmentKey,
        baseSegmentRevisionId: allocation.sourceSegmentId,
        baseAllocationRevisionId: allocation.allocationRevisionId,
        recognitionModeCode: 'automatic',
        manualReason: null,
        slices: [],
        evidenceAttachmentIds: [],
      },
    ],
    timeCorrection: {
      baseSettlementVersionId,
      baseTimeLedgerHash: root.contentHash,
      reason,
      items: roots
        .map((r) => ({
          rootEntryId: r.id,
          recognizedSeconds: r.id === target.id ? seconds : r.recognizedSeconds,
        }))
        .sort((a, b) =>
          a.rootEntryId < b.rootEntryId ? -1 : a.rootEntryId > b.rootEntryId ? 1 : 0,
        ),
    },
  };
  const body = {
    participationIdentityId,
    requestTypeCode: 'time',
    reason,
    operationKey: f.key('apply'),
    requestedChangeJson,
  };
  const submit = () => request(server).post(url).set('Authorization', f.creator.auth).send(body);
  return {
    submit,
    server,
    get,
    base,
    url,
    activityId,
    memberId,
    participationIdentityId,
    segment,
    before,
    prior,
    target,
    roots,
    baseSettlementVersionId,
    rootManifestId: root.manifestId,
    requestedChangeJson,
  };
}

export async function applyForCorrection(f: ReviewFixture, expected = increase) {
  const { submit, server, url, prior, ...facts } = await correctionSubmission(f, expected);
  const {
    activityId,
    participationIdentityId,
    before,
    baseSettlementVersionId,
    get,
    requestedChangeJson,
  } = facts;
  expect(facts.segment).toMatchObject({ lateFlag: false, earlyLeaveFlag: false });
  expect(prior).toMatchObject({ lateFlag: false, earlyLeaveFlag: false });
  const submitted = (await submit().expect(201)).body
    .data as AppActivityTimeCorrectionSubmitResultDto;
  const { requestId, requestVersion } = submitted;
  expect(submitted).toMatchObject({
    activityId,
    baseSettlementVersionId,
    baseResultRevisionId: prior.id,
    baseClosureRevision: 1,
    statusCode: 'pending',
    replayed: false,
  });
  expect((await submit().expect(201)).body.data).toEqual({ ...submitted, replayed: true });
  const path = url + '/' + requestId;
  const detail = async () =>
    (await get(path).expect(200)).body.data as AppActivityTimeCorrectionDetailDto;
  expect(await detail()).toMatchObject({
    requestId,
    requestVersion,
    statusCode: 'pending',
    participationIdentityId,
    reason: expected.reason,
    requestedChangeJson,
  });
  const record = () =>
    f.db.attendanceCorrectionRequest.findUniqueOrThrow({ where: { id: requestId } });
  expect(await record()).toMatchObject({ submittedByUserId: f.creator.id, requestedChangeJson });
  expect(await f.db.attendanceCorrectionRequest.count({ where: { activityId } })).toBe(1);
  const post = (action: string, auth: string, data: object) =>
    request(server)
      .post(path + '/' + action)
      .set('Authorization', auth)
      .send(data);
  const review = (auth: string, expectedRequestVersion: number) =>
    post('review', auth, { actionCode: 'approve', expectedRequestVersion, note: '复核到离记录' });
  const audits = (operation: string) =>
    f.db.auditLog.findMany({
      where: {
        resourceType: 'activity',
        resourceId: activityId,
        success: true,
        AND: [
          { context: { path: ['extra', 'operation'], equals: operation } },
          { context: { path: ['extra', 'correctionRequestId'], equals: requestId } },
        ],
      },
      select: { actorUserId: true, createdAt: true },
    });
  const unchanged = async () => {
    expect(await official(f, activityId)).toEqual(before);
    expect(
      await f.db.correctionApplication.count({ where: { correctionRequestId: requestId } }),
    ).toBe(0);
  };
  await unchanged();
  return {
    ...facts,
    expected,
    requestId,
    requestVersion,
    post,
    detail,
    record,
    review,
    audits,
    unchanged,
  };
}

type Application = Awaited<ReturnType<typeof applyForCorrection>>;

export async function firstReview(f: ReviewFixture, a: Application) {
  const pending = await a.detail();
  const response = await a.review(f.reviewer.auth, a.requestVersion);
  // 拒绝也先读回。不能用 403 代替一审成功，更不能给乙补终审权限。
  const next = await a.detail();
  await a.unchanged();
  if (response.status !== 200) {
    expect(next).toEqual(pending);
    expect(await a.audits('correction-review')).toHaveLength(0);
  }
  expect({
    status: response.status,
    code: response.body.code,
    data: response.body.data,
  }).toMatchObject({
    status: 200,
    code: 0,
    data: {
      outcome: 'reviewed',
      requestId: a.requestId,
      reviewedByUserId: f.reviewer.id,
      replayed: false,
    },
  });
  expect(next.requestId).toBe(a.requestId);
  expect(next.requestVersion).toBeGreaterThan(a.requestVersion);
  expect(next.statusCode).toBe('pending');
  expect(await a.audits('correction-review')).toEqual([
    { actorUserId: f.reviewer.id, createdAt: expect.any(Date) },
  ]);
  const replay = await a.review(f.reviewer.auth, a.requestVersion).expect(200);
  expect(replay.body.data).toMatchObject({ statusCode: 'pending', replayed: true });
  expect(await a.detail()).toEqual(next);
  expect(await a.audits('correction-review')).toHaveLength(1);
  expect(
    await f.db.attendanceCorrectionStep.findMany({
      where: { correctionRequestId: a.requestId },
      orderBy: { requestVersion: 'asc' },
    }),
  ).toMatchObject([
    { stageCode: 'submit', actorMemberId: f.creator.memberId, requestVersion: a.requestVersion },
    {
      stageCode: 'first',
      actorMemberId: f.reviewer.memberId,
      previousVersion: a.requestVersion,
      requestVersion: next.requestVersion,
      note: '复核到离记录',
    },
  ]);
  await a.unchanged();
  return next.requestVersion;
}

export async function verifyPosting(
  f: ReviewFixture,
  a: Application,
  prepared: AppActivityTimeCorrectionPrepareResultDto,
) {
  const { activityId, participationIdentityId, before, requestId, memberId, expected } = a;
  const { postingBatchId, settlementVersionId, applicationId } = prepared;
  const after = await official(f, activityId);
  expect(after.activity.statusCode).toBe('completed');
  expect(after.punches).toEqual(before.punches);
  expect(after.roots).toEqual(before.roots);
  expect(after.ledger).toEqual(expect.arrayContaining(before.ledger));
  expect(after.receipts).toMatchObject([
    {
      postingBatchId,
      settlementVersionId,
      baseSettlementVersionId: a.baseSettlementVersionId,
    },
  ]);
  expect(
    await f.db.correctionApplication.findMany({ where: { correctionRequestId: requestId } }),
  ).toMatchObject([
    { id: applicationId, newPostingBatchId: postingBatchId, statusCode: 'committed' },
  ]);
  expect(await a.record()).toMatchObject({
    statusCode: 'applied',
    submittedByUserId: f.creator.id,
    reviewedByUserId: f.finalReviewer.id,
    reviewedAt: expect.any(Date),
    reason: expected.reason,
  });
  const old = await f.db.participantServiceSegmentRevision.findUniqueOrThrow({
    where: { id: a.segment.id },
  });
  expect(old).toMatchObject({
    statusCode: 'superseded',
    checkInAt: expected.originalCheckIn,
    checkOutAt: end,
  });
  expect(old.serviceHours?.toFixed(2)).toBe((a.target.recognizedSeconds / 3600).toFixed(2));
  expect(old.sourceCheckInEventId).toBe(a.segment.sourceCheckInEventId);
  expect(old.sourceCloseEventId).toBe(a.segment.sourceCloseEventId);
  expect(after.segments).toHaveLength(2);
  const revised = after.segments.find((s) => s.participationIdentityId === participationIdentityId);
  expect(revised).toMatchObject({
    baseRevisionId: old.id,
    lateFlag: false,
    earlyLeaveFlag: false,
    sourceCheckInEventId: old.sourceCheckInEventId,
    checkInAt: expected.checkIn,
    checkOutAt: end,
    effectiveBatchId: postingBatchId,
  });
  expect(revised?.serviceHours?.toFixed(2)).toBe(expected.hours);
  const peer = before.segments.find((s) => s.participationIdentityId !== participationIdentityId);
  expect(after.segments).toContainEqual(peer);

  // 原账始终留存。逐个根分录核一冲一补，不能把补记的 7 小时再加到原有的 5 小时。
  const response = await a
    .get(a.base + '/time-settlement/versions/' + settlementVersionId + '/correction-ledger')
    .query({ page: 1, pageSize: 100 })
    .expect(200);
  const report = response.body.data as AppTimeCorrectionReportDto;
  expect(report).toMatchObject({
    postingBatchId,
    settlementVersionId,
    baseSettlementVersionId: a.baseSettlementVersionId,
    manifestId: after.receipts[0].manifestId,
    rootManifestId: a.rootManifestId,
    predecessorManifestId: null,
    netSecondsDelta: String(expected.delta),
  });
  const rows = report.resultPage.items;
  expect(rows).toHaveLength(a.roots.length * 2);
  expect(report.resultPage.total).toBe(rows.length);
  for (const root of a.roots) {
    const pair = rows.filter((row) => row.rootEntryId === root.id);
    const affected = root.id === a.target.id;
    expect(pair).toHaveLength(2);
    for (const row of pair) {
      expect(row.participationIdentityId).toBe(root.participationIdentityId);
      expect(row.categoryCode).toBe(root.categoryCode);
    }
    expect(pair.find((r) => r.entryTypeCode === 'reversal')?.secondsDelta).toBe(
      root.recognizedSeconds ? -root.recognizedSeconds : 0,
    );
    expect(pair.find((r) => r.entryTypeCode === 'credit')?.secondsDelta).toBe(
      affected ? expected.seconds : root.recognizedSeconds,
    );
    const net = pair.reduce((sum, row) => sum + row.secondsDelta, 0);
    expect(net).toBe(affected ? expected.delta : 0);
    expect(root.recognizedSeconds + net).toBe(affected ? expected.seconds : root.recognizedSeconds);
  }

  // 按人比较前后核定分和实际入账分，避免相互抵消。旧结果允许换状态，不改历史值。
  expect(after.results).toHaveLength(2);
  for (const initial of before.results) {
    const id = initial.participationIdentityId;
    const historical = await f.db.participantSettlementResultRevision.findUniqueOrThrow({
      where: { id: initial.id },
    });
    expect(historical).toEqual({
      ...initial,
      updatedAt: historical.updatedAt,
      statusCode: 'superseded',
    });
    const current = after.results.find((r) => r.participationIdentityId === id);
    expect(current?.resultCode).toBe(initial.resultCode);
    expect(current?.lateFlag).toBe(initial.lateFlag);
    expect(current?.earlyLeaveFlag).toBe(initial.earlyLeaveFlag);
    expect(current?.recognizedContributionPoints).toEqual(initial.recognizedContributionPoints);
    if (id === participationIdentityId)
      expect(current?.recognizedServiceHours.toFixed(2)).toBe(expected.hours);
    else expect(current?.recognizedServiceHours).toEqual(initial.recognizedServiceHours);
    const total = (
      ledger: typeof before.ledger,
      key: 'creditedPointsDelta' | 'recognizedPointsDelta',
    ) =>
      ledger
        .filter((r) => r.participationIdentityId === id)
        .reduce((sum, row) => sum.plus(row[key]), new Prisma.Decimal(0))
        .toFixed(2);
    for (const key of ['creditedPointsDelta', 'recognizedPointsDelta'] as const) {
      expect(total(before.ledger, key)).toBe(initial.recognizedContributionPoints.toFixed(2));
      expect(total(after.ledger, key)).toBe(total(before.ledger, key));
    }
  }

  // 分类更正账和正式读面都要查，不能用一张更正回执推定两处都已生效。
  expect(after.seconds).toEqual(
    new Map(before.seconds).set(participationIdentityId, expected.seconds),
  );

  // 分别核新增的负责人入账提醒和目标队员更正通知，不把历史消息或投递意图当作实发。
  expect(after.notices).toEqual(expect.arrayContaining(before.notices));
  const added = after.notices.filter((row) => !before.notices.some((n) => n.id === row.id));
  expect(added).toHaveLength(2);
  const ownerNotice = added.find(
    (row) => row.eventKey === 'settlement-ledger-commit:' + postingBatchId,
  );
  expect(ownerNotice).toMatchObject({
    destinationRef: f.creator.memberId,
    payload: {
      recipientMemberId: f.creator.memberId,
      channels: [NOTIFICATION_CHANNEL_IN_APP],
    },
  });
  const wecom = added.filter((row) => {
    const payload = row.payload as { channels?: string[] };
    return payload.channels?.includes(NOTIFICATION_CHANNEL_WECOM);
  });
  expect(wecom).toMatchObject([
    {
      eventKey: 'correction-applied:' + requestId + ':' + memberId,
      destinationRef: memberId,
      payload: {
        recipientMemberId: memberId,
        channels: [NOTIFICATION_CHANNEL_IN_APP, NOTIFICATION_CHANNEL_WECOM],
        notificationTypeCode: NOTIFICATION_TYPE_ATTENDANCE_RESULT,
      },
    },
  ]);
}

export async function transferPrimary(
  tx: Prisma.TransactionClient,
  memberId: string,
  from: string,
  to: string,
) {
  const ended = await tx.memberOrganizationMembership.updateMany({
    where: {
      memberId,
      organizationId: from,
      membershipType: 'PRIMARY',
      status: 'ACTIVE',
      deletedAt: null,
      endedAt: null,
    },
    data: { status: 'ENDED', endedAt: new Date() },
  });
  expect(ended.count).toBe(1);
  await tx.memberOrganizationMembership.create({
    data: { memberId, organizationId: to, membershipType: 'PRIMARY' },
  });
}

export async function checkGrant(
  f: ReviewFixture,
  a: Application,
  person: ReviewFixture['reviewer'],
  permission: typeof firstPermission | typeof finalPermission,
  primaryId = reviewDepartmentId,
) {
  const actor = await actorFor(f, person);
  const current = await f.db.memberOrganizationMembership.findMany({
    where: {
      memberId: person.memberId,
      membershipType: 'PRIMARY',
      status: 'ACTIVE',
      deletedAt: null,
      startedAt: { lte: new Date() },
      endedAt: null,
      organization: { status: 'ACTIVE', deletedAt: null },
    },
    select: { organizationId: true },
  });
  expect(current).toEqual([{ organizationId: primaryId }]);
  const ref = { type: 'attendance_settlement_version' as const, id: a.baseSettlementVersionId };
  const authz = f.app.get(AuthzService);
  const scope = await authz.getExplicitVisibleOrganizationScope(actor, permission, f.db);
  if (permission === finalPermission)
    expect(scope).toMatchObject({ hasPermission: true, global: true });
  else
    expect(scope).toMatchObject({
      hasPermission: true,
      global: false,
      organizationIds: [f.organizationId],
    });
  expect(await authz.can(actor, permission, ref)).toBe(true);
  return actor;
}

export async function finalApproval(f: ReviewFixture, a: Application, version: number) {
  const reviewer = f.finalReviewer;
  await checkGrant(f, a, reviewer, finalPermission);
  const approve = () => a.review(reviewer.auth, version).expect(200);
  const decision = {
    requestId: a.requestId,
    statusCode: 'approved',
    reviewedByUserId: reviewer.id,
  };
  expect((await approve()).body.data).toMatchObject({ ...decision, replayed: false });
  expect((await approve()).body.data).toMatchObject({ ...decision, replayed: true });
  expect(await a.audits('correction-review')).toHaveLength(2);
  expect(
    await f.db.attendanceCorrectionStep.findMany({
      where: { correctionRequestId: a.requestId },
      orderBy: { requestVersion: 'asc' },
    }),
  ).toMatchObject([
    { stageCode: 'submit', actorMemberId: f.creator.memberId },
    { stageCode: 'first', actorMemberId: f.reviewer.memberId },
    { stageCode: 'final', actorMemberId: reviewer.memberId, previousVersion: version },
  ]);
  await a.unchanged();
}

// 仅匹配测试响应里的固定特征。通用 SQLSTATE 不足以定位哪一步失败。
export function prepareSignal(message: unknown) {
  if (typeof message !== 'string') return 'unknown';
  if (message.includes('ERROR: materialization catalog pins are not bound'))
    return 'catalog-unbound';
  if (message.includes('ERROR: permission denied for function r5_correction_begin_phase'))
    return 'begin-denied';
  for (const code of ['42501', '55000', '23503', '23505', '23514']) {
    if (message.includes(`Code: \`${code}\``)) return code;
  }
  return 'unknown';
}

export async function readPrepareFailure(f: ReviewFixture, a: Application) {
  const where = { correctionRequestId: a.requestId };
  const saved = await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
    where: { id: a.requestId },
    select: { statusCode: true, version: true },
  });
  const statuses = ['pending', 'approved', 'applying', 'applied', 'voided'];
  const { notices: oldNotices, ...before } = a.before;
  const { notices, ...after } = await official(f, a.activityId);
  return {
    status: statuses.find((status) => status === saved.statusCode) ?? 'unknown',
    version: saved.version,
    steps: await f.db.attendanceCorrectionStep.count({ where }),
    reviewAudits: (await a.audits('correction-review')).length,
    prepareAudits: (await a.audits('correction-prepare')).length,
    applications: await f.db.correctionApplication.count({ where }),
    officialUnchanged: isDeepStrictEqual(before, after),
    addedNotices: notices.filter((n) => !oldNotices.some((old) => old.id === n.id)).length,
  };
}

// Supertest 同步观察响应，原状态断言失败后再等待读回。保留原错，不输出响应或读回异常。
export function observePrepare(f: ReviewFixture, a: Application) {
  let signal: string | undefined;
  return {
    capture: (res: request.Response) => {
      if (res.status !== 200) signal = prepareSignal(res.body?.message);
    },
    rethrow: async (cause: unknown): Promise<never> => {
      if (signal === undefined) throw cause;
      const state = await readPrepareFailure(f, a).catch(() => 'unknown');
      throw new Error(`api08-prepare ${JSON.stringify({ signal, state })}`, { cause });
    },
  };
}

export async function prepareCommit(f: ReviewFixture, a: Application) {
  const expectedBaseSettlementVersionId = a.baseSettlementVersionId;
  const observation = observePrepare(f, a);
  const response = await a
    .post('prepare', f.finalReviewer.auth, {
      expectedBaseSettlementVersionId,
      operationKey: f.key('prepare'),
    })
    .expect(observation.capture)
    .expect(200)
    .catch(observation.rethrow);
  const prepared = response.body.data as AppActivityTimeCorrectionPrepareResultDto;
  expect(prepared).toMatchObject({ requestId: a.requestId, replayed: false });
  expect(await official(f, a.activityId)).toEqual(a.before);
  const body = {
    expectedBaseSettlementVersionId,
    correctionApplicationId: prepared.applicationId,
    postingBatchId: prepared.postingBatchId,
    operationKey: f.key('commit'),
  };
  const commit = () => a.post('commit', f.finalReviewer.auth, body);
  return { prepared, commit };
}

// 新的拒绝用例只比对 SQL155 已有的精确分支，既不依赖任意 500，也不暴露数据库错误原文。
export async function expectPreflightRefusal(f: ReviewFixture, mode: 'unbound' | 'wrong-role') {
  if (mode === 'wrong-role') await assertR5CiOwnerConnection(f.db);
  const [code, signal] =
    mode === 'unbound'
      ? ['55000', 'materialization catalog pins are not bound']
      : ['42501', 'unexpected experiment database or runtime role'];
  const preflight = f.db.$queryRaw`SELECT public.r5_correction_boundary_preflight()::text`;
  const refused = await preflight.then(
    () => false,
    (error: unknown) =>
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2010' &&
      error.meta?.code === code &&
      typeof error.meta.message === 'string' &&
      error.meta.message.includes(signal),
  );
  expect(refused).toBe(true);
}
