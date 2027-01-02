import { ConfigService } from '@nestjs/config';
import { BindingScopeType, PrincipalType, Role } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import request from 'supertest';

import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import type { AttendanceConfig } from '../../src/config/app.config';
import type { AppActivityTimeCorrectionSubmitResultDto } from '../../src/modules/activities/dto/app/app-activity-time-correction.dto';
import { HUMAN_CORRECTION_JOB_TYPE } from '../../src/modules/activities/human-correction-intent';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import {
  applyForCorrection,
  checkGrant,
  createReviewFixture,
  designate,
  expectPreflightRefusal,
  finalApproval,
  finalPermission,
  firstPermission,
  firstReview,
  official,
  prepareSignal,
  readPrepareFailure,
  reviewDepartmentId,
  transferPrimary,
  type ReviewFixture,
} from '../helpers/activity-ordinary-correction-review.fixture';
import { closeD13Fixture } from '../helpers/activity-time-policy.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('完结后只更正到场时间（单场、V3 来源、原核定分）', () => {
  let f: ReviewFixture;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  beforeEach(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createReviewFixture('ordinary');
  });
  afterEach(async () => {
    try {
      await closeD13Fixture(f);
    } finally {
      if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
    }
  });

  it('甲的更正可由仅有一审资格的乙办理，仍为 5 小时且丙不能提前准备', async () => {
    const a = await applyForCorrection(f);
    await firstReview(f, a);
    const early = await a.post('prepare', f.finalReviewer.auth, {
      expectedBaseSettlementVersionId: a.baseSettlementVersionId,
      operationKey: f.key('early'),
    });
    expectBizError(early, BizCode.CORRECTION_APPLY_STATUS_INVALID);
    await a.unchanged();
    const prior = await a.record();
    const ended = await f.db.memberOrganizationMembership.updateMany({
      where: {
        memberId: f.reviewer.memberId,
        organization: { code: 'APD' },
        status: 'ACTIVE',
      },
      data: { status: 'ENDED', endedAt: new Date() },
    });
    expect(ended.count).toBe(1);
    // 结束第二归属不影响主归属与直授。调离指定部门后才失去重放资格。
    await checkGrant(f, a, f.reviewer, firstPermission);
    const replay = await a.review(f.reviewer.auth, a.requestVersion).expect(200);
    expect(replay.body.data).toMatchObject({ statusCode: 'pending', replayed: true });
    await f.db.$transaction((tx) =>
      transferPrimary(tx, f.reviewer.memberId, reviewDepartmentId, f.organizationId),
    );
    await checkGrant(f, a, f.reviewer, firstPermission, f.organizationId);
    const lost = await a.review(f.reviewer.auth, a.requestVersion);
    expectBizError(lost, BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(prior);
    expect(await a.audits('correction-review')).toHaveLength(1);
    await a.unchanged();
  });

  it('丙不能跳过乙直接通过', async () => {
    const a = await applyForCorrection(f);
    const initial = await a.record();
    const res = await a.review(f.finalReviewer.auth, a.requestVersion);
    // 先读持久化结果。受限回执可能只保留失败上下文，附上状态和计数，不输出身份或载荷。
    const saved = await a.record();
    const run = await f.db.attendanceSettlementRun.findUniqueOrThrow({
      where: { id: saved.settlementRunId },
      select: { statusCode: true },
    });
    const reviews = await a.audits('correction-review');
    const { notices: oldNotices, ...before } = a.before;
    const { notices, ...after } = await official(f, a.activityId);
    const applications = await f.db.correctionApplication.count({
      where: { correctionRequestId: a.requestId },
    });
    const jobs = await f.db.activityBatchJob.count({
      where: {
        activityId: a.activityId,
        jobTypeCode: HUMAN_CORRECTION_JOB_TYPE,
        payload: { path: ['requestId'], equals: a.requestId },
      },
    });
    const readback = JSON.stringify({
      http: res.status,
      status: [initial.statusCode, saved.statusCode],
      version: [initial.version, saved.version],
      run: run.statusCode,
      finalReviewerRecorded: saved.reviewedByUserId === f.finalReviewer.id,
      reviewAudits: reviews.length,
      finalReviewerAudits: reviews.filter((r) => r.actorUserId === f.finalReviewer.id).length,
      officialUnchanged: isDeepStrictEqual(before, after),
      targetSeconds: after.seconds.get(a.participationIdentityId),
      receipts: after.receipts.length,
      applications,
      jobs,
      noticesUnchanged: isDeepStrictEqual(oldNotices, notices),
      addedNotices: notices.filter((n) => !oldNotices.some((old) => old.id === n.id)).length,
    });
    try {
      expect([403, 409]).toContain(res.status);
    } catch (cause) {
      throw new Error(`api08-readback ${readback}`, { cause });
    }
    console.info('api08-readback', readback);
    expect(await a.record()).toEqual(initial);
    expect(await a.audits('correction-review')).toHaveLength(0);
    await a.unchanged();
  });

  it.each([
    { label: '甲换号一审', previous: 'creator', next: 'reviewer' },
    { label: '甲换号终审', previous: 'creator', next: 'finalReviewer' },
    { label: '乙换号终审', previous: 'reviewer', next: 'finalReviewer' },
  ] as const)('$label 仍须拒绝', async ({ previous, next }) => {
    const a = await applyForCorrection(f);
    const version = next === 'reviewer' ? a.requestVersion : await firstReview(f, a);
    const initial = await a.record();
    const reviews = await a.audits('correction-review');
    // 同一队员最多一个在用账号。旧账号保留绑定，换用已有对应审核资格的另一账号并重新登录。
    const memberId = f[previous].memberId;
    await f.db.user.update({ where: { id: f[previous].id }, data: { deletedAt: new Date() } });
    const user = await f.db.user.update({ where: { id: f[next].id }, data: { memberId } });
    expect(user.memberId).toBe(memberId);
    expect(user.id).not.toBe(f[previous].id);
    if (previous === 'creator')
      await f.db.$transaction((tx) =>
        transferPrimary(tx, memberId, f.organizationId, reviewDepartmentId),
      );
    const permission = next === 'reviewer' ? firstPermission : finalPermission;
    // 换号反例要确实有相应任职，不能把无权访问误认成拒绝同人审核。
    await designate(f, memberId, next === 'reviewer' ? 'first' : 'final');
    const actor = await checkGrant(f, a, { ...f[next], memberId }, permission);
    const ref = { type: 'attendance_settlement_version' as const, id: a.baseSettlementVersionId };
    expect(await f.app.get(AuthzService).can(actor, permission, ref)).toBe(true);
    const auth = await loginAs(f.app, user.username);
    const res = await a.review(auth.authHeader, version);
    if (previous === 'creator') expectBizError(res, BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN);
    else expect([403, 409]).toContain(res.status);
    expect(await a.record()).toEqual(initial);
    expect(await a.audits('correction-review')).toEqual(reviews);
    await a.unchanged();
  });

  it('退回后只接受原来源和实际到离，拒绝改分、等长平移、超限、手填时长和替换来源时保留原单', async () => {
    const a = await applyForCorrection(f);
    const { activityId, participationIdentityId, requestedChangeJson: v3 } = a;
    const returned = await a
      .post('review', f.reviewer.auth, {
        actionCode: 'return',
        expectedRequestVersion: a.requestVersion,
        note: '请核实签到依据',
      })
      .expect(200);
    expect(returned.body.data).toMatchObject({ statusCode: 'returned' });
    const snapshot = async () => ({
      requests: await f.db.attendanceCorrectionRequest.findMany({
        where: { activityId },
        orderBy: { id: 'asc' },
      }),
      steps: await f.db.attendanceCorrectionStep.findMany({
        where: { activityId },
        orderBy: [{ correctionRequestId: 'asc' }, { requestVersion: 'asc' }],
      }),
      run: await f.db.attendanceSettlementRun.findMany({ where: { activityId } }),
      closures: await f.db.activitySettlementClosureRevision.findMany({
        where: { activityId },
        orderBy: { revision: 'asc' },
      }),
      days: await f.db.memberContributionDayState.findMany({
        where: { memberId: { in: [a.memberId, f.creator.memberId] } },
        orderBy: { id: 'asc' },
      }),
    });
    const before = await snapshot();
    const resubmit = (requestedChangeJson: object) =>
      a.post('resubmit', f.creator.auth, {
        participationIdentityId,
        requestTypeCode: 'time',
        reason: a.expected.reason,
        operationKey: f.key('resubmit'),
        requestedChangeJson,
      });
    const [segment] = v3.segments;
    const [allocation] = v3.allocations;
    const old = a.before.results.find(
      (row) => row.participationIdentityId === participationIdentityId,
    );
    if (!old) throw new Error('缺少原结果');
    const originalTime = {
      ...v3.timeCorrection,
      items: v3.timeCorrection.items.map((item) =>
        item.rootEntryId === a.target.id
          ? { ...item, recognizedSeconds: a.target.recognizedSeconds }
          : item,
      ),
    };
    const shift = (instant: Date) => new Date(+instant - 3600_000).toISOString();
    // 超限时到离、小时与分类秒数三者相符，不能由“不一致”的拒绝代证上限。
    const tooEarly = new Date(Date.parse(segment.checkOutAt) - 25 * 3600_000).toISOString();
    for (const invalid of [
      { schemaVersion: 1, results: [], segments: v3.segments },
      {
        schemaVersion: 2,
        segments: [],
        timeCorrection: originalTime,
        results: [
          {
            participationIdentityId,
            resultCode: old.resultCode,
            lateFlag: old.lateFlag,
            earlyLeaveFlag: old.earlyLeaveFlag,
            recognizedServiceHours: old.recognizedServiceHours.toFixed(2),
            recognizedContributionPoints: '1.20',
            adjustmentReason: '仅改分',
          },
        ],
      },
      {
        ...v3,
        timeCorrection: originalTime,
        segments: [
          {
            ...segment,
            checkInAt: shift(a.expected.originalCheckIn),
            checkOutAt: shift(new Date(segment.checkOutAt)),
            serviceHours: old.recognizedServiceHours.toFixed(2),
          },
        ],
      },
      { ...v3, allocations: [{ ...allocation, baseAllocationRevisionId: 'unrelated-allocation' }] },
      // 只把签退从 02 点改到 01 点，时长与秒数一致，但会新增早退。
      {
        ...v3,
        segments: [
          {
            ...segment,
            checkInAt: a.expected.originalCheckIn.toISOString(),
            checkOutAt: shift(new Date(segment.checkOutAt)),
            serviceHours: '4.00',
          },
        ],
        timeCorrection: {
          ...v3.timeCorrection,
          items: v3.timeCorrection.items.map((item) =>
            item.rootEntryId === a.target.id ? { ...item, recognizedSeconds: 14400 } : item,
          ),
        },
      },
      { ...v3, segments: [{ ...segment, serviceHours: '8.00' }] },
      { ...v3, segments: [{ ...segment, serviceHours: '4.00' }] },
      {
        ...v3,
        segments: [{ ...segment, checkInAt: tooEarly, serviceHours: '25.00' }],
        timeCorrection: {
          ...v3.timeCorrection,
          items: v3.timeCorrection.items.map((item) =>
            item.rootEntryId === a.target.id ? { ...item, recognizedSeconds: 90000 } : item,
          ),
        },
      },
    ]) {
      expectBizError(await resubmit(invalid), BizCode.CORRECTION_CHANGE_SET_INVALID);
      expect(await snapshot()).toEqual(before);
      await a.unchanged();
    }
    const next = await resubmit(v3).expect(201);
    expect(next.body.data).toMatchObject({
      outcome: 'resubmitted',
      statusCode: 'pending',
      replayed: false,
    });
    expect(next.body.data.requestId).not.toBe(a.requestId);
    await a.unchanged();
  });

  it('普通库的未绑定预检拒绝准备，保留两审意见、原账和通知', async () => {
    await expectPreflightRefusal(f, 'unbound');
    // 普通空库既没有执行身份，也没有可信登录的 EXECUTE。即使初始化连接
    // 拥有函数，也不能代替可信会话读取审核链。
    const closed = await f.db.$queryRaw`
      SELECT NOT p.prosecdef AND NOT EXISTS (
        SELECT 1 FROM pg_roles r
        WHERE r.rolname IN ('r5_boundary_caller_h7c6','r5_human_queue_login_20261030_q1',
                            'r5_untrusted_caller_login_20261030_q1')
          AND (has_function_privilege(r.oid,p.oid,'EXECUTE')
               OR has_any_column_privilege(r.oid,'public."AttendanceCorrectionStep"','SELECT,INSERT,UPDATE,REFERENCES')
               OR has_table_privilege(r.oid,'public."AttendanceCorrectionStep"','DELETE,TRUNCATE,TRIGGER'))
      ) AS closed FROM pg_proc p
      WHERE p.oid='public.r5_review_completed(text,text,text,text,jsonb)'::regprocedure`;
    expect(closed).toStrictEqual([{ closed: true }]);
    await expect(
      f.db.$queryRaw`SELECT public.r5_review_completed('steps','synthetic',NULL,NULL,NULL)`,
    ).rejects.toMatchObject({ code: 'P2010', meta: { code: '42501' } });
    const a = await applyForCorrection(f);
    await finalApproval(f, a, await firstReview(f, a));
    const approved = await a.record();
    const readTrail = () =>
      f.db.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: a.requestId },
        orderBy: { requestVersion: 'asc' },
      });
    const trail = await readTrail();
    expect(trail).toMatchObject([
      { stageCode: 'submit', actorMemberId: f.creator.memberId },
      { stageCode: 'first', actorMemberId: f.reviewer.memberId, note: '复核到离记录' },
      { stageCode: 'final', actorMemberId: f.finalReviewer.memberId, note: '复核到离记录' },
    ]);
    const res = await a.post('prepare', f.finalReviewer.auth, {
      expectedBaseSettlementVersionId: a.baseSettlementVersionId,
      operationKey: f.key('unbound'),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(prepareSignal(res.body?.message)).toBe('catalog-unbound');
    expect(await readPrepareFailure(f, a)).toEqual({
      status: 'approved',
      version: 2,
      steps: 3,
      reviewAudits: 2,
      prepareAudits: 0,
      applications: 0,
      officialUnchanged: true,
      addedNotices: 0,
    });
    expect(await a.record()).toEqual(approved);
    expect(await readTrail()).toEqual(trail);
    await a.unchanged();
  });
});

// 另建合成普通队员，不给负责人或原两审人员加权。替岗终审仅队员直授，
// 另一个发起人仅有本组织一审及 V3 所需的独立分摊授权，无负责人职责。
async function directReviewer(f: ReviewFixture, purpose: 'applicant' | 'substitute') {
  const { db, key } = f;
  const account = await createTestUser(f.app, { username: key(purpose), role: Role.USER });
  const member = await db.member.create({
    data: {
      memberNo: key('member'),
      ...memberIdentityData('合成指定审核员'),
      gradeCode: 'level-3',
    },
  });
  await db.user.update({ where: { id: account.id }, data: { memberId: member.id } });
  await db.memberOrganizationMembership.create({
    data: { memberId: member.id, organizationId: reviewDepartmentId, membershipType: 'PRIMARY' },
  });
  const submit = purpose === 'applicant';
  const codes = submit
    ? [firstPermission, 'activity.time-allocation.recognize']
    : [finalPermission];
  const role = await db.rbacRole.create({
    data: {
      code: key('direct'),
      displayName: '合成精确直授',
      rolePermissions: { create: codes.map((code) => ({ permission: { connect: { code } } })) },
    },
  });
  await db.roleBinding.create({
    data: {
      principalType: submit ? PrincipalType.USER : PrincipalType.MEMBER,
      principalId: submit ? account.id : member.id,
      roleId: role.id,
      scopeType: submit ? BindingScopeType.ORGANIZATION : BindingScopeType.GLOBAL,
      scopeOrgId: submit ? f.organizationId : null,
    },
  });
  expect(await db.organizationPositionAssignment.count({ where: { memberId: member.id } })).toBe(0);
  return {
    id: account.id,
    memberId: member.id,
    auth: (await loginAs(f.app, account.username)).authHeader,
  };
}

describe('完结后更正的指定部门主归属与阶段直授（普通合成库）', () => {
  let f: ReviewFixture;
  const previousGate = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  beforeEach(async () => {
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    f = await createReviewFixture('ordinary');
  });
  afterEach(async () => {
    try {
      await closeD13Fixture(f);
    } finally {
      if (previousGate === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousGate;
    }
  });

  it('未指定审核部门时负责人仍可发起，乙有直授和任职也须等正式指定后才可审', async () => {
    const attendance = f.app.get(ConfigService).getOrThrow<AttendanceConfig>('app.attendance');
    attendance.reviewOrganizationId = null;
    try {
      const a = await applyForCorrection(f);
      const initial = await a.record();
      await checkGrant(f, a, f.reviewer, firstPermission);
      expectBizError(await a.review(f.reviewer.auth, a.requestVersion), BizCode.RBAC_FORBIDDEN);
      expect(await a.record()).toEqual(initial);
      expect(await a.audits('correction-review')).toHaveLength(0);
      await a.unchanged();
      attendance.reviewOrganizationId = reviewDepartmentId;
      await checkGrant(f, a, f.finalReviewer, finalPermission);
      expectBizError(
        await a.review(f.finalReviewer.auth, a.requestVersion),
        BizCode.RBAC_FORBIDDEN,
      );
      expect(await a.record()).toEqual(initial);
      await finalApproval(f, a, await firstReview(f, a));
    } finally {
      attendance.reviewOrganizationId = reviewDepartmentId;
    }
  });

  it('丙等活动锁时调离，原直授和第二归属仍在，旧页面无权办理或重试', async () => {
    const a = await applyForCorrection(f);
    const version = await firstReview(f, a);
    const prior = await a.record();
    const steps = () =>
      f.db.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: a.requestId },
        orderBy: { requestVersion: 'asc' },
      });
    const previous = await steps();
    await checkGrant(f, a, f.finalReviewer, finalPermission);
    const review = () => a.review(f.finalReviewer.auth, version);
    const denied = await duringCreationWait(f.db, { activityId: a.activityId }, review, (tx) =>
      transferPrimary(tx, f.finalReviewer.memberId, reviewDepartmentId, f.organizationId),
    );
    await checkGrant(f, a, f.finalReviewer, finalPermission, f.organizationId);
    expect(
      await f.db.roleBinding.count({
        where: {
          principalType: PrincipalType.USER,
          principalId: f.finalReviewer.id,
          scopeType: BindingScopeType.GLOBAL,
          status: 'ACTIVE',
          deletedAt: null,
          endedAt: null,
          role: { rolePermissions: { some: { permission: { code: finalPermission } } } },
        },
      }),
    ).toBe(1);
    expect(
      await f.db.memberOrganizationMembership.count({
        where: {
          memberId: f.finalReviewer.memberId,
          membershipType: 'SECONDARY',
          organization: { code: 'APD' },
          status: 'ACTIVE',
          deletedAt: null,
          endedAt: null,
        },
      }),
    ).toBe(1);
    // 先取回实际写后状态，不能把 HTTP 状态当作账目或通知结论。
    const saved = await a.record();
    const after = await steps();
    await a.unchanged();
    expect(saved).toEqual(prior);
    expect(after).toEqual(previous);
    expectBizError(denied, BizCode.RBAC_FORBIDDEN);
    expectBizError(await review(), BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(prior);
    expect(await steps()).toEqual(previous);
    expect(await a.audits('correction-review')).toHaveLength(1);
    await a.unchanged();
  });

  it('已完成两审，原终审等准备锁时调离，保留批准但不建处理单或通知', async () => {
    const a = await applyForCorrection(f);
    const version = await firstReview(f, a);
    await finalApproval(f, a, version);
    const approved = await a.record();
    const prepare = () =>
      a.post('prepare', f.finalReviewer.auth, {
        expectedBaseSettlementVersionId: a.baseSettlementVersionId,
        operationKey: f.key('prepare_wait'),
      });
    const denied = await duringCreationWait(f.db, { activityId: a.activityId }, prepare, (tx) =>
      transferPrimary(tx, f.finalReviewer.memberId, reviewDepartmentId, f.organizationId),
    );
    await checkGrant(f, a, f.finalReviewer, finalPermission, f.organizationId);
    await a.unchanged();
    expect(await a.record()).toEqual(approved);
    expect(await a.audits('correction-prepare')).toHaveLength(0);
    expect(await a.audits('correction-commit')).toHaveLength(0);
    expectBizError(denied, BizCode.RBAC_FORBIDDEN);
  });

  it('一审本人换用有终审权的账号，主归属有效仍不得兼审', async () => {
    const a = await applyForCorrection(f);
    const version = await firstReview(f, a);
    const before = await a.record();
    const memberId = f.reviewer.memberId;
    await f.db.user.update({ where: { id: f.reviewer.id }, data: { deletedAt: new Date() } });
    const other = await f.db.user.update({ where: { id: f.finalReviewer.id }, data: { memberId } });
    await designate(f, memberId, 'final');
    const auth = (await loginAs(f.app, other.username)).authHeader;
    await checkGrant(f, a, { id: other.id, memberId, auth }, finalPermission);
    expectBizError(await a.review(auth, version), BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN);
    expect(await a.record()).toEqual(before);
    expect(await a.audits('correction-review')).toHaveLength(1);
    expect(
      await f.db.attendanceCorrectionStep.count({ where: { correctionRequestId: a.requestId } }),
    ).toBe(2);
    await a.unchanged();
  });

  it('一审后原终审调离，只有队员直授的另一在岗终审可接同一版本', async () => {
    const a = await applyForCorrection(f);
    const version = await firstReview(f, a);
    await f.db.$transaction((tx) =>
      transferPrimary(tx, f.finalReviewer.memberId, reviewDepartmentId, f.organizationId),
    );
    const substitute = await directReviewer(f, 'substitute');
    await finalApproval({ ...f, finalReviewer: substitute }, a, version);
    const approved = await a.record();
    expectBizError(await a.review(f.finalReviewer.auth, version), BizCode.RBAC_FORBIDDEN);
    expect(await a.record()).toEqual(approved);
    expect(await a.audits('correction-review')).toHaveLength(2);
    await a.unchanged();
  });

  it('不兼任负责人的指定审核员凭账户直授和分摊权发起，不能自审', async () => {
    const a = await applyForCorrection(f);
    // 用已核对过的同一份到离事实另提申请，原负责人申请先按真实流程驳回。
    const reject = await a
      .post('review', f.reviewer.auth, {
        actionCode: 'reject',
        expectedRequestVersion: a.requestVersion,
        note: '请现场审核员核实后另提',
      })
      .expect(200);
    expect(reject.body.data).toMatchObject({ statusCode: 'rejected' });
    const prior = await a.record();
    const person = await directReviewer(f, 'applicant');
    const actor = await checkGrant(f, a, person, firstPermission);
    const authz = f.app.get(AuthzService);
    for (const code of [
      'activity.time-settlement.prepare',
      'activity.settlement-submit.record',
      finalPermission,
    ])
      expect(
        (await authz.getExplicitVisibleOrganizationScope(actor, code, f.db)).hasPermission,
      ).toBe(false);
    expect(
      await authz.can(actor, 'activity.time-allocation.recognize', {
        type: 'activity',
        id: a.activityId,
      }),
    ).toBe(true);
    const body = {
      participationIdentityId: a.participationIdentityId,
      requestTypeCode: 'time',
      requestedChangeJson: prior.requestedChangeJson,
      reason: a.expected.reason,
      operationKey: f.key('reviewer_apply'),
    };
    const url = a.base + '/time-corrections';
    const withoutAllocation = await request(httpServer(f.app))
      .post(url)
      .set('Authorization', f.reviewer.auth)
      .send({ ...body, operationKey: f.key('no_allocation') });
    expectBizError(withoutAllocation, BizCode.RBAC_FORBIDDEN);
    expect(
      await f.db.attendanceCorrectionRequest.count({ where: { activityId: a.activityId } }),
    ).toBe(1);
    const submit = () =>
      request(httpServer(f.app)).post(url).set('Authorization', person.auth).send(body);
    const receipt = (await submit().expect(201)).body
      .data as AppActivityTimeCorrectionSubmitResultDto;
    expect(receipt).toMatchObject({ statusCode: 'pending', replayed: false, requestVersion: 0 });
    expect(receipt.requestId).not.toBe(a.requestId);
    expect((await submit().expect(201)).body.data).toEqual({ ...receipt, replayed: true });
    const self = await request(httpServer(f.app))
      .post(url + '/' + receipt.requestId + '/review')
      .set('Authorization', person.auth)
      .send({ actionCode: 'approve', expectedRequestVersion: receipt.requestVersion });
    expectBizError(self, BizCode.CORRECTION_REVIEW_SELF_FORBIDDEN);
    expect(
      await f.db.attendanceCorrectionStep.findMany({
        where: { correctionRequestId: receipt.requestId },
      }),
    ).toMatchObject([
      { stageCode: 'submit', actorMemberId: person.memberId, actorUserId: person.id },
    ]);
    expect(
      await f.db.attendanceCorrectionRequest.findUniqueOrThrow({
        where: { id: receipt.requestId },
      }),
    ).toMatchObject({ submittedByUserId: person.id, statusCode: 'pending', version: 0 });
    expect(await a.record()).toEqual(prior);
    expect(
      await f.db.correctionApplication.count({ where: { correctionRequestId: receipt.requestId } }),
    ).toBe(0);
    await a.unchanged();
  });
});
