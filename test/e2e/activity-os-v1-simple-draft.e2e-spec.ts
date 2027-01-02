import type { AdminSimpleDraftResponseDto } from '../../src/modules/activities/dto/admin/admin-simple-activity-response.dto';
import { hashCanonical } from '../../src/modules/activities/activity-publish-review-idempotency';
import type { INestApplication } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { BizException } from '../../src/common/exceptions/biz.exception';
import { PrismaService } from '../../src/database/prisma.service';
import { ActivityDraftAuditRecorder } from '../../src/modules/activities/activity-draft-audit-recorder';
import { ActivityPublishProposalV2Service } from '../../src/modules/activities/activity-publish-proposal-v2.service';
import { computeActivityTemplateDefinitionHash } from '../../src/modules/activities/activity-template-definition';
import { fingerprintTimePolicyVersion } from '../../src/modules/activities/activity-time-policy-definition';
import { fingerprintContributionPolicyVersion } from '../../src/modules/activities/activity-contribution-policy-definition';
import { createTestUser } from '../fixtures/users.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

const selectedPoint = {
  longitude: 114.0612,
  latitude: 22.5461,
  coordinateSystemCode: 'wgs84',
} as const;
function selectedAddress(addressText: string) {
  return [
    {
      roleCode: 'primary',
      visibilityCode: 'staff',
      inline: {
        name: addressText,
        addressText,
        checkInEligible: false,
        coordinate: selectedPoint,
      },
    },
  ];
}

const ROOT = '/api/admin/v1/activities';
const baseDefinition = {
  activity: { allocationModeCode: 'first_come', capacity: 2, requiresInsurance: true },
  sessions: [
    {
      code: 'main',
      name: '唯一场次',
      startOffsetMinutes: 0,
      endOffsetMinutes: 120,
      locationText: '集合点',
      capacity: 2,
      checkInOpenOffsetMinutes: 0,
      checkInCloseOffsetMinutes: 20,
      checkOutOpenOffsetMinutes: -20,
      checkOutCloseOffsetMinutes: 0,
      locationRequired: false,
      lateGraceMinutes: 5,
      earlyLeaveThresholdMinutes: 5,
      sortOrder: 0,
      positions: [
        {
          code: 'participant',
          name: '默认参与',
          attendanceRoleCode: 'volunteer',
          capacity: 2,
          sortOrder: 0,
        },
      ],
    },
  ],
};

/** A fresh ordinary-account API chain using guarded worker cleanup, never a retained R5 database. */
describe('ActivityOS V1 simple draft ordinary HTTP chain', () => {
  let app: INestApplication, db: PrismaService;
  let publisher: { id: string; auth: string },
    reviewer: { id: string; auth: string },
    outsider: { id: string; auth: string };
  let organizationId: string, templateId: string, publisherBindingId: string;
  let sequence = 0;
  const key = (label: string) => `routine_v1_${label}_${++sequence}`;
  const priorWorkflow = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
  const priorControl = process.env.ACTIVITY_OS_CONTROL_PLANE_MODE;
  const evidence: Record<string, unknown> = {
    ordinaryRoles: ['USER', 'USER', 'USER'],
    databaseSqlIdentity: 'isolated fixture owner; not production least-privilege evidence',
    endingAndSettlement: 'existing independent formal journey evidence; not rerun here',
  };

  async function grant(userId: string, codes: string[]) {
    for (const code of codes)
      await db.permission.upsert({
        where: { code },
        update: {},
        create: {
          code,
          module: code.split('.')[0],
          action: code.split('.')[1],
          resourceType: code.split('.').slice(2).join('.'),
        },
      });
    const role = await db.rbacRole.create({
      data: { code: key('role'), displayName: '单场次精确测试授权' },
    });
    const permissions = await db.permission.findMany({
      where: { code: { in: codes } },
      select: { id: true },
    });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({
      data: permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    return db.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: userId,
        roleId: role.id,
        scopeType: 'ORGANIZATION',
        scopeOrgId: organizationId,
      },
    });
  }

  async function user(label: string) {
    const member = await db.member.create({
      data: { memberNo: key(label), gradeCode: 'level-3', ...memberIdentityData(`合成${label}`) },
    });
    const user = await createTestUser(app, { username: key(label), role: Role.USER });
    await db.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await db.memberOrganizationMembership.create({ data: { memberId: member.id, organizationId } });
    return {
      id: user.id,
      memberId: member.id,
      auth: (await loginAs(app, user.username)).authHeader,
    };
  }

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    process.env.ACTIVITY_OS_CONTROL_PLANE_MODE = 'active';
    app = await createTestApp();
    db = app.get(PrismaService);
    await resetDb(app);
    expect(await db.activity.count()).toBe(0);
    expect(await db.user.count()).toBe(0);
    const root = await db.organization.create({
      data: { name: '合成根组织', nodeTypeCode: 'root' },
    });
    const org = await db.organization.create({
      data: { name: '合成常规活动组织', nodeTypeCode: 'team', parentId: root.id },
    });
    organizationId = org.id;
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: org.id, depth: 1 },
        { ancestorId: org.id, descendantId: org.id, depth: 0 },
      ],
    });
    for (const [code, value] of [
      ['activity_type', 'training'],
      ['attendance_role', 'volunteer'],
    ]) {
      const type = await db.dictType.create({ data: { code, label: code } });
      await db.dictItem.create({ data: { typeId: type.id, code: value, label: value } });
    }
    const roleType = await db.dictType.findUniqueOrThrow({ where: { code: 'attendance_role' } });
    await db.dictItem.create({ data: { typeId: roleType.id, code: 'member', label: '队员' } });
    await seedActivityResponsibilitySystemRoles(app);
    publisher = await user('publisher');
    reviewer = await user('reviewer');
    outsider = await user('participant');
    const reviewCodes = [
      'activity-review.read.request',
      'activity-review.return.request',
      'activity.publish.record',
    ];
    publisherBindingId = (
      await grant(publisher.id, [
        'activity.create.record',
        'activity.update.record',
        'activity.time-policy.read',
        'activity.time-policy.select',
        'activity.contribution-policy.read',
        'activity.contribution-policy.select',
        ...reviewCodes,
      ])
    ).id;
    await grant(reviewer.id, reviewCodes);
    expect(await db.roleBinding.count({ where: { scopeType: 'GLOBAL' } })).toBe(0);

    const time = fingerprintTimePolicyVersion({
      schemaVersion: 1,
      evaluatorVersion: 1,
      effectiveFrom: '2098-01-01T00:00:00.000Z',
      effectiveUntil: '2101-01-01T00:00:00.000Z',
      definition: {
        defaultCategory: 'volunteer_service',
        roleMappings: [],
        allowSplit: false,
        specialIntervals: {
          preparation: { mode: 'exclude' },
          duty: { mode: 'exclude' },
          travel: { mode: 'exclude' },
        },
        rounding: { mode: 'floor', quantumSeconds: 1 },
        evidence: { requiredSources: [], requireManualRecognition: false },
        manualAdjustment: { enabled: false },
      },
    });
    const tp = await db.timePolicy.create({
      data: { code: key('time'), name: '合成批准时长政策' },
    });
    const tv = await db.timePolicyVersion.create({
      data: {
        policyId: tp.id,
        version: 1,
        schemaVersion: 1,
        definitionJson: time.definition as unknown as Prisma.InputJsonValue,
        definitionHash: time.definitionHash,
        evaluatorVersion: 1,
        effectiveFrom: new Date(time.effectiveFrom),
        effectiveUntil: new Date(time.effectiveUntil!),
        statusCode: 'draft',
      },
    });
    await db.timePolicyVersion.update({
      where: { id: tv.id },
      data: { statusCode: 'active', activatedAt: new Date() },
    });
    const contribution = fingerprintContributionPolicyVersion({
      schemaVersion: 1,
      evaluatorVersion: 1,
      effectiveFrom: '2098-01-01T00:00:00.000Z',
      effectiveUntil: '2101-01-01T00:00:00.000Z',
      definition: {
        defaultResult: { recognizedPoints: '0.00', explanationCode: 'test_default_zero' },
        roleRules: [],
      },
    });
    const cp = await db.contributionPolicy.create({
      data: { code: key('contribution'), name: '合成批准贡献政策' },
    });
    const cv = await db.contributionPolicyVersion.create({
      data: {
        policyId: cp.id,
        version: 1,
        schemaVersion: 1,
        definitionJson: contribution.definition as unknown as Prisma.InputJsonValue,
        definitionHash: contribution.definitionHash,
        evaluatorVersion: 1,
        effectiveFrom: new Date(contribution.effectiveFrom),
        effectiveUntil: new Date(contribution.effectiveUntil!),
        statusCode: 'draft',
        createdByUserId: publisher.id,
      },
    });
    await db.contributionPolicyVersion.update({
      where: { id: cv.id },
      data: { statusCode: 'active', activatedAt: new Date(), activatedByUserId: publisher.id },
    });
    const definition = {
      ...baseDefinition,
      registrationForm: null,
      metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      timePolicySelection: {
        default: {
          mode: 'explicit',
          pointer: { policyId: tp.id, versionId: tv.id, definitionHash: tv.definitionHash },
        },
        sessionOverrides: [],
        positionOverrides: [],
      },
      contributionPolicySelection: {
        activityDefault: {
          mode: 'explicit',
          pointer: {
            policyId: cp.id,
            versionId: cv.id,
            definitionHash: cv.definitionHash,
            evaluatorVersion: 1,
          },
        },
        positionOverrides: [],
      },
    };
    const family = await db.activityTemplateFamily.create({
      data: {
        code: key('family'),
        name: '合成常规活动',
        categoryCode: 'training',
        scopeTypeCode: 'global',
        statusCode: 'active',
      },
    });
    const template = await db.activityTemplate.create({
      data: {
        code: key('template'),
        name: '合成单场次 V5',
        activityTypeCode: 'training',
        version: 1,
        familyId: family.id,
        statusCode: 'draft',
        schemaVersion: 5,
        definitionJson: definition,
        definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion: 5, definition }),
        effectiveFrom: new Date('2098-01-01T00:00:00Z'),
      },
    });
    await db.activityTemplate.update({
      where: { id: template.id },
      data: { statusCode: 'active' },
    });
    templateId = template.id;
    evidence.template = { id: template.id, definitionHash: template.definitionHash };
  }, 30000);

  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      if (priorWorkflow === undefined) delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
      else process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = priorWorkflow;
      if (priorControl === undefined) delete process.env.ACTIVITY_OS_CONTROL_PLANE_MODE;
      else process.env.ACTIVITY_OS_CONTROL_PLANE_MODE = priorControl;
      console.log('ACTIVITYOS_L2_EVIDENCE ' + JSON.stringify(evidence));
    }
  });

  it('runs one real ordinary-account create → atomic save → independent approval chain, with required rejects and rollback', async () => {
    const server = httpServer(app);
    const options = await request(server)
      .get(`${ROOT}/organization-options`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(options.body.data).toEqual(
      expect.arrayContaining([expect.objectContaining({ organizationId })]),
    );
    const templates = await request(server)
      .get(`${ROOT}/template-version-options`)
      .query({ organizationId })
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(templates.body.data.items).toEqual([
      expect.objectContaining({ id: templateId, schemaVersion: 5 }),
    ]);
    expect(Object.keys(templates.body.data.items[0] as Record<string, unknown>).sort()).toEqual(
      [
        'id',
        'code',
        'name',
        'version',
        'schemaVersion',
        'definitionHash',
        'statusCode',
        'activityTypeCode',
        'visibilityCode',
        'family',
        'effectiveFrom',
        'effectiveTo',
        'createdAt',
        'updatedAt',
      ].sort(),
    );
    const body = {
      operationKey: key('create'),
      templateVersionId: templateId,
      title: '合成常规活动',
      organizationId,
      startAt: '2099-09-01T00:00:00.000Z',
      endAt: '2099-09-01T03:00:00.000Z',
      location: '原集合点',
      places: selectedAddress('原集合点'),
      defaultPlaceVisibilityCode: 'staff',
      confirmedCapacity: 2,
      instance: {
        capacity: 4,
        registrationDeadline: '2099-08-31T23:00:00.000Z',
        description: '本次活动说明',
        registrationNotes: '参与准备',
      },
    };
    const created = await request(server)
      .post(`${ROOT}/from-template`)
      .set('Authorization', publisher.auth)
      .send(body)
      .expect(201);
    expect(created.body).toMatchObject({
      code: 0,
      data: { replayed: false, createdStatusCode: 'draft' },
    });
    const id = created.body.data.activityId as string;
    evidence.activityId = id;
    const replay = await request(server)
      .post(`${ROOT}/from-template`)
      .set('Authorization', publisher.auth)
      .send(body)
      .expect(201);
    expect(replay.body.data).toMatchObject({ activityId: id, replayed: true });
    expectBizError(
      await request(server)
        .post(`${ROOT}/from-template`)
        .set('Authorization', publisher.auth)
        .send({ ...body, instance: { ...body.instance, capacity: 5 } }),
      BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT,
    );
    expect(await db.activity.count()).toBe(1);
    expectBizError(
      await request(server).get(`${ROOT}/${id}/simple-draft`).set('Authorization', outsider.auth),
      BizCode.ACTIVITY_NOT_FOUND,
    );
    let draft = (
      await request(server)
        .get(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .expect(200)
    ).body.data as {
      draftHash: string;
      places: object[];
      instance: { capacity: number | null };
      session: { endAt: string };
      review: unknown;
      editable: boolean;
    };
    expect(draft.instance.capacity).toBe(4);
    const originalPunchTimes = {
      checkInOpenAt: body.startAt,
      checkInCloseAt: body.endAt,
      checkOutOpenAt: body.startAt,
      checkOutCloseAt: body.endAt,
    };
    expect(draft.session).toMatchObject({ endAt: body.endAt, ...originalPunchTimes });
    const save = {
      title: '修改后的本次安排',
      organizationId,
      startAt: '2099-09-02T00:00:00.000Z',
      endAt: '2099-09-02T04:00:00.000Z',
      location: '新集合点',
      expectedDraftHash: draft.draftHash,
      instance: {
        capacity: 6,
        registrationDeadline: null,
        description: '修改后的说明',
        registrationNotes: null,
      },
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: {
            name: '新集合点',
            addressText: '新集合点',
            checkInEligible: false,
            coordinate: selectedPoint,
          },
        },
      ],
    };
    const saved = await request(server)
      .put(`${ROOT}/${id}/simple-draft`)
      .set('Authorization', publisher.auth)
      .send(save)
      .expect(200);
    expect(saved.body.data).toMatchObject({
      title: save.title,
      location: save.location,
      instance: save.instance,
      session: {
        startAt: save.startAt,
        endAt: save.endAt,
        capacity: 6,
        ...originalPunchTimes,
      },
      position: { capacity: 6, startAt: null, endAt: null },
    });
    const xids = await db.$queryRaw<
      Array<{ relation: string; xid: string }>
    >`SELECT 'activity' AS relation, xmin::text AS xid FROM "Activity" WHERE id=${id} UNION ALL SELECT 'session', xmin::text FROM "ActivitySession" WHERE "activityId"=${id} UNION ALL SELECT 'position', xmin::text FROM "ActivitySessionPosition" WHERE "activityId"=${id} UNION ALL SELECT 'place', xmin::text FROM "ActivityPlace" WHERE "activityId"=${id} UNION ALL SELECT 'audit', xmin::text FROM audit_logs WHERE "resourceId"=${id} AND context->'extra'->>'operation'='simple-draft-update'`;
    expect(xids).toHaveLength(6);
    expect(new Set(xids.map((x) => x.xid)).size).toBe(1);
    evidence.atomicSave = {
      xid: xids[0].xid,
      relations: xids.map((x) => x.relation),
      status: 'committed',
    };
    expectBizError(
      await request(server)
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send(save),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    draft = saved.body.data;
    const ids = saved.body.data as { session: { id: string }; position: { id: string } };
    const savedSession = await db.activitySession.findUniqueOrThrow({
      where: { id: ids.session.id },
    });
    for (const key of Object.keys(originalPunchTimes) as (keyof typeof originalPunchTimes)[]) {
      expect(savedSession[key].toISOString()).toBe(originalPunchTimes[key]);
    }
    const professionalSession = `/api/app/v1/my/managed-activities/${id}/sessions/${ids.session.id}`;
    const professionalPosition = `${professionalSession}/positions/${ids.position.id}`;
    const configuration = async () =>
      JSON.stringify(
        await db.activity.findUniqueOrThrow({
          where: { id },
          include: {
            sessions: { orderBy: { id: 'asc' } },
            sessionPositions: { orderBy: { id: 'asc' } },
            activityPlaces: { orderBy: { id: 'asc' } },
          },
        }),
      );
    const guardedShapes: string[] = [];
    for (const shape of [
      {
        label: 'shortened position',
        path: professionalPosition,
        change: { startAt: '2099-09-02T00:30:00.000Z', endAt: '2099-09-02T03:30:00.000Z' },
        restore: { startAt: null, endAt: null },
      },
    ]) {
      await request(server)
        .patch(shape.path)
        .set('Authorization', publisher.auth)
        .send(shape.change)
        .expect(200);
      const beforeReject = await configuration();
      expectBizError(
        await request(server)
          .get(`${ROOT}/${id}/simple-draft`)
          .set('Authorization', publisher.auth),
        BizCode.BAD_REQUEST,
      );
      expectBizError(
        await request(server)
          .put(`${ROOT}/${id}/simple-draft`)
          .set('Authorization', publisher.auth)
          .send({ ...save, expectedDraftHash: draft.draftHash }),
        BizCode.BAD_REQUEST,
      );
      expect(await configuration()).toBe(beforeReject);
      guardedShapes.push(shape.label);
      // Restore explicitly through the same existing business API; the simple route never repairs it.
      await request(server)
        .patch(shape.path)
        .set('Authorization', publisher.auth)
        .send(shape.restore)
        .expect(200);
    }
    evidence.currentShapeGuard = {
      professionalApi: 'ordinary owner, real existing PATCH',
      rejectedWithoutOverwrite: guardedShapes,
    };
    draft = (
      await request(server)
        .get(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .expect(200)
    ).body.data;
    const beforeFailure = JSON.stringify(
      await db.activity.findUniqueOrThrow({
        where: { id },
        include: {
          sessions: { orderBy: { id: 'asc' } },
          sessionPositions: { orderBy: { id: 'asc' } },
          activityPlaces: { orderBy: { id: 'asc' } },
        },
      }),
    );
    let failedXid = '';
    const auditFailure = jest
      .spyOn(app.get(ActivityDraftAuditRecorder), 'log')
      .mockImplementationOnce(async ({ tx }) => {
        failedXid = (
          await tx.$queryRaw<{ xid: string }[]>`SELECT pg_current_xact_id()::text AS xid`
        )[0].xid;
        throw new BizException(BizCode.INTERNAL_ERROR);
      });
    expectBizError(
      await request(server)
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({ ...save, title: '必须回滚', expectedDraftHash: draft.draftHash }),
      BizCode.INTERNAL_ERROR,
    );
    auditFailure.mockRestore();
    expect(
      JSON.stringify(
        await db.activity.findUniqueOrThrow({
          where: { id },
          include: {
            sessions: { orderBy: { id: 'asc' } },
            sessionPositions: { orderBy: { id: 'asc' } },
            activityPlaces: { orderBy: { id: 'asc' } },
          },
        }),
      ),
    ).toBe(beforeFailure);
    const status = await db.$queryRaw<
      { state: string }[]
    >`SELECT pg_xact_status(${failedXid}::xid8)::text AS state`;
    expect(status[0].state).toBe('aborted');
    evidence.auditFailureRollback = { xid: failedXid, status: status[0].state };
    expectBizError(
      await request(server)
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({
          ...save,
          startAt: '2102-09-01T00:00:00Z',
          endAt: '2102-09-01T03:00:00Z',
          expectedDraftHash: draft.draftHash,
        }),
      BizCode.ACTIVITY_TIME_POLICY_SELECTION_POLICY_UNAVAILABLE,
    );
    expect(
      JSON.stringify(
        await db.activity.findUniqueOrThrow({
          where: { id },
          include: {
            sessions: { orderBy: { id: 'asc' } },
            sessionPositions: { orderBy: { id: 'asc' } },
            activityPlaces: { orderBy: { id: 'asc' } },
          },
        }),
      ),
    ).toBe(beforeFailure);

    let pending: Promise<request.Response> | undefined;
    try {
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id=${id} FOR UPDATE`;
        pending = request(server)
          .put(`${ROOT}/${id}/simple-draft`)
          .set('Authorization', publisher.auth)
          .send({ ...save, expectedDraftHash: draft.draftHash })
          .then((r) => {
            evidence.waiterResponse = {
              status: r.status,
              code: (r.body as { code?: number }).code,
            };
            return r;
          });
        const deadline = Date.now() + 1500;
        let waiting = false;
        while (Date.now() < deadline) {
          // An autocommit sample uses the same bounded pool and does not retain the blocker's stats snapshot.
          const rows = await db.$queryRaw<
            { pid: number; wait_event_type: string | null; query: string }[]
          >`SELECT pid, wait_event_type, query FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend' AND wait_event_type='Lock' AND query LIKE '%FROM "Activity"%'`;
          evidence.waiterObservation = rows;
          if (rows.length > 0) {
            waiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waiting).toBe(true);
        await tx.roleBinding.update({
          where: { id: publisherBindingId },
          data: { deletedAt: new Date() },
        });
      });
      expectBizError(await pending!, BizCode.RBAC_FORBIDDEN);
      evidence.lockedRevocation =
        'real lock wait observed; permission revoked before waiter acquired root; denied without business change';
    } finally {
      await db.roleBinding.update({ where: { id: publisherBindingId }, data: { deletedAt: null } });
    }
    expect(
      JSON.stringify(
        await db.activity.findUniqueOrThrow({
          where: { id },
          include: {
            sessions: { orderBy: { id: 'asc' } },
            sessionPositions: { orderBy: { id: 'asc' } },
            activityPlaces: { orderBy: { id: 'asc' } },
          },
        }),
      ),
    ).toBe(beforeFailure);

    const reviewBody = { operationKey: key('submit'), confirmation: true };
    const submitted = await request(server)
      .post(`${ROOT}/${id}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send(reviewBody)
      .expect(200);
    const reviewId = submitted.body.data.id as string;
    evidence.reviewId = reviewId;
    expect(submitted.body.data).toMatchObject({
      activityId: id,
      status: 'pending',
      requestType: 'initial',
    });
    const submitReplay = await request(server)
      .post(`${ROOT}/${id}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send(reviewBody)
      .expect(200);
    expect(submitReplay.body.data.id).toBe(reviewId);
    expect(
      (
        await request(server)
          .get(`${ROOT}/${id}/simple-draft`)
          .set('Authorization', publisher.auth)
          .expect(200)
      ).body.data,
    ).toMatchObject({
      editable: false,
      statusCode: 'draft',
      review: { id: reviewId, status: 'pending' },
    });
    expectBizError(
      await request(server)
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({ ...save, expectedDraftHash: draft.draftHash }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    );
    expectBizError(
      await request(server)
        .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
        .set('Authorization', publisher.auth)
        .send({ operationKey: key('self_review'), requiresInsuranceConfirmed: true }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_SELF_REVIEW_FORBIDDEN,
    );
    await request(server)
      .get(`/api/admin/v1/activity-publish-reviews/${reviewId}`)
      .set('Authorization', reviewer.auth)
      .expect(200);
    const approved = await request(server)
      .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
      .set('Authorization', reviewer.auth)
      .send({ operationKey: key('approve'), requiresInsuranceConfirmed: true })
      .expect(200);
    expect(approved.body.data.status).toBe('approved');
    const final = await request(server)
      .get(`${ROOT}/${id}/simple-draft`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(final.body.data).toMatchObject({
      statusCode: 'published',
      editable: false,
      review: { status: 'approved' },
    });
    evidence.final = {
      activityId: id,
      statusCode: final.body.data.statusCode,
      reviewStatus: approved.body.data.status,
      templateId: final.body.data.selectedTemplateVersionId,
      definitionHash: final.body.data.definitionHash,
    };
    evidence.outcome = 'PASS';
  }, 30000);

  it('denies the type picker to a signed-in non-member even with a create grant', async () => {
    const account = await createTestUser(app, { username: key('no_member'), role: Role.USER });
    await grant(account.id, ['activity.create.record']);
    const auth = (await loginAs(app, account.username)).authHeader;
    expectBizError(
      await request(httpServer(app))
        .get(ROOT + '/activity-type-options')
        .set('Authorization', auth),
      BizCode.FORBIDDEN,
    );
  });

  it('limits desktop organization choices to the intersection of membership and creation grants', async () => {
    const author = await user('orgfilter');
    const { memberId } = await db.user.findUniqueOrThrow({ where: { id: author.id } });
    const parent = await db.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const other = await db.organization.create({
      data: { name: '仅任职无创建权限', nodeTypeCode: 'team', parentId: parent.parentId },
    });
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: other.id, descendantId: other.id, depth: 0 },
        { ancestorId: parent.parentId!, descendantId: other.id, depth: 1 },
      ],
    });
    await db.memberOrganizationMembership.create({
      data: { memberId: memberId!, organizationId: other.id, membershipType: 'SECONDARY' },
    });
    await grant(author.id, ['activity.create.record']);
    const res = await request(httpServer(app))
      .get(ROOT + '/organization-options')
      .set('Authorization', author.auth)
      .expect(200);
    expect(res.body.data).toEqual([expect.objectContaining({ organizationId })]);
  });

  it('rolls back missing GPS, then saves an unlimited insured direct session and its own map point', async () => {
    const server = httpServer(app);
    const body = {
      operationKey: key('direct_gps'),
      organizationId,
      title: '直接创建有定位',
      activityTypeCode: 'training',
      startAt: '2099-09-08T00:00:00.000Z',
      endAt: '2099-09-08T02:00:00.000Z',
      location: '合成地图集合点',
      defaultPlaceVisibilityCode: 'staff',
      instance: {
        capacity: null,
        requiresInsurance: true,
        defaultLocationRequired: true,
        defaultCheckInRadiusMeters: 120,
      },
    };
    const post = (command: object) =>
      request(server)
        .post(ROOT + '/simple-direct')
        .set('Authorization', publisher.auth)
        .send(command);
    const count = await db.activity.count();
    expectBizError(await post(body), BizCode.ACTIVITY_MAP_LOCATION_INVALID);
    expectBizError(await post({ ...body, isOnline: true }), BizCode.ACTIVITY_MAP_LOCATION_INVALID);
    expect(await db.activity.count()).toBe(count);
    const coordinate = {
      longitude: 116.4102445,
      latitude: 39.9164043,
      coordinateSystemCode: 'gcj02',
    };
    const created = await post({
      ...body,
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: {
            name: body.location,
            addressText: body.location,
            coordinate,
            checkInEligible: true,
          },
        },
      ],
    }).expect(201);
    const activityId = created.body.data.activityId as string;
    const session = await db.activitySession.findFirstOrThrow({ where: { activityId } });
    expect(session).toMatchObject({ capacity: null, locationRequired: true, radiusMeters: 120 });
    expect(session.longitude?.toFixed(7)).toBe('116.4040000');
    expect(session.latitude?.toFixed(7)).toBe('39.9150000');
    const draft = (
      await request(server)
        .get(ROOT + '/' + activityId + '/simple-draft')
        .set('Authorization', publisher.auth)
        .expect(200)
    ).body.data;
    expect(draft).toMatchObject({
      selectedTemplateVersionId: null,
      instance: { requiresInsurance: true, capacity: null },
      position: { capacity: null },
    });
    await request(server)
      .post(ROOT + '/' + activityId + '/publish-reviews')
      .set('Authorization', publisher.auth)
      .send({
        operationKey: key('send_gps'),
        confirmation: true,
        expectedDraftHash: draft.draftHash,
      })
      .expect(200);
  });

  it('keeps an ordinary mobile draft template-free when an active same-type template exists, without changing the legacy path', async () => {
    const server = httpServer(app);
    const route = '/api/app/v1/my/managed-activities';
    const body = {
      title: '不套用同类型模板',
      activityTypeCode: 'training',
      organizationId,
      startAt: '2099-10-01T01:00:00.000Z',
      endAt: '2099-10-01T05:00:00.000Z',
      location: '手机快建会场',
      locationLongitude: selectedPoint.longitude,
      locationLatitude: selectedPoint.latitude,
      allocationModeCode: 'first_come',
    };
    const create = (payload: object) =>
      request(server).post(route).set('Authorization', publisher.auth).send(payload).expect(201);
    const resolution = async (id: string) =>
      (
        await request(server)
          .get(route + '/' + id + '/template-resolution')
          .set('Authorization', publisher.auth)
          .expect(200)
      ).body.data;
    const payload = { ...body, operationKey: key('mobile_no_template') };
    const created = await create(payload);
    const id: unknown = created.body.data.activity.id;
    if (typeof id !== 'string') throw new Error('Missing activity ID');
    expect(created.body.data.draftCreationMode).toBe('managed');
    expect((await create(payload)).body.data.activity.id).toBe(id);
    expect(
      await db.activityCreationCommandReceipt.findUniqueOrThrow({ where: { activityId: id } }),
    ).toMatchObject({
      commandCode: 'create_managed_draft',
      managedWithoutTemplate: true,
    });
    expect(await resolution(id)).toMatchObject({ templateVersionId: null });
    const legacy = await create(body);
    const legacyId: unknown = legacy.body.data.activity.id;
    if (typeof legacyId !== 'string') throw new Error('Missing activity ID');
    expect(await resolution(legacyId)).toMatchObject({
      templateVersionId: templateId,
    });
  });

  it('locks the ordinary command before resolving the current department mode', async () => {
    const owner = await user('mode');
    const route = '/api/app/v1/my/managed-activities';
    const body = {
      title: '普通发起模式切换',
      activityTypeCode: 'training',
      organizationId,
      startAt: '2099-10-01T01:00:00.000Z',
      endAt: '2099-10-01T05:00:00.000Z',
      location: '手机快建会场',
      locationLongitude: selectedPoint.longitude,
      locationLatitude: selectedPoint.latitude,
      allocationModeCode: 'first_come',
    };
    const operationKey = key('mode');
    const send = (payload: object = { ...body, operationKey }) =>
      request(httpServer(app)).post(route).set('Authorization', owner.auth).send(payload);
    const where = { id: organizationId };
    const before = await db.activity.count();
    const denied = BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN;
    try {
      const blocked = await duringCreationWait(
        db,
        { userId: owner.id, operationKey },
        () => send(),
        async (tx) => {
          await tx.organization.update({ where, data: { activityInitiationMode: 'B' } });
        },
      );
      expectBizError(blocked, denied);
      expectBizError(await send(body), denied);
      expect(await db.activity.count()).toBe(before);
      await db.organization.update({ where, data: { activityInitiationMode: null } });
      const id = (await send().expect(201)).body.data.activity.id as string;
      const replay = await duringCreationWait(
        db,
        { activityId: id },
        () => send(),
        async (tx) => {
          await tx.organization.update({ where, data: { activityInitiationMode: 'B' } });
        },
      );
      expectBizError(replay, denied);
      const binding = await grant(owner.id, ['activity.publish.record']);
      expect((await send().expect(201)).body.data.activity.id).toBe(id);
      await db.roleBinding.update({ where: { id: binding.id }, data: { status: 'SUSPENDED' } });
      expectBizError(await send(), denied);
      await db.organization.update({ where, data: { activityInitiationMode: 'A' } });
      expect((await send().expect(201)).body.data.activity.id).toBe(id);
      expect(await db.activity.count()).toBe(before + 1);
      expect(await db.activityCreationCommandReceipt.count({ where: { activityId: id } })).toBe(1);
    } finally {
      await db.organization.update({ where, data: { activityInitiationMode: null } });
    }
  });

  it('creates and saves a direct draft with only the organization create grant, resubmits after return and never inherits an active same-type template', async () => {
    const server = httpServer(app);
    const owner = await user('direct');
    const binding = await grant(owner.id, ['activity.create.record']);
    const types = await request(server)
      .get(ROOT + '/activity-type-options')
      .set('Authorization', owner.auth)
      .expect(200);
    expect(types.body.data).toEqual([{ code: 'training', label: 'training' }]);
    expectBizError(
      await request(server)
        .get('/api/admin/v1/activity-template-versions/editor-options')
        .set('Authorization', owner.auth),
      BizCode.RBAC_FORBIDDEN,
    );
    const facts = {
      organizationId,
      startAt: '2099-10-01T15:00:00.000Z',
      endAt: '2099-10-01T17:00:00.000Z',
      location: '合成集合点',
    };
    const places = selectedAddress(facts.location).map((place) => ({
      ...place,
      inline: { ...place.inline, instruction: '北门入口' },
    }));
    const body = {
      ...facts,
      places,
      operationKey: key('direct'),
      title: '独立创建',
      activityTypeCode: 'training',
      defaultPlaceVisibilityCode: 'staff',
      instance: {
        capacity: 8,
        gradeCodes: ['level-2', 'reserve'],
        requiresInsurance: false,
        registrationModeCode: 'invitation_only',
        registrationDeadline: facts.endAt,
      },
    };
    const post = (input: object, auth = owner.auth) =>
      request(server)
        .post(ROOT + '/simple-direct')
        .set('Authorization', auth)
        .send(input);
    const before = await db.activity.count();
    expectBizError(await post(body, outsider.auth), BizCode.RBAC_FORBIDDEN);
    expectBizError(
      await post({ ...body, places: undefined }),
      BizCode.ACTIVITY_MAP_LOCATION_INVALID,
    );
    expectBizError(await post({ ...body, isOnline: true }), BizCode.ACTIVITY_MAP_LOCATION_INVALID);
    const mixed = await post({ ...body, templateVersionId: templateId });
    expectBizError(mixed, BizCode.BAD_REQUEST, { strictMessage: false });
    expect(mixed.body.message).toContain('模板版本');
    expectBizError(
      await post({
        ...body,
        instance: {
          ...body.instance,
          registrationDeadline: new Date(Date.parse(facts.endAt) + 1).toISOString(),
        },
      }),
      BizCode.ACTIVITY_REGISTRATION_DEADLINE_INVALID,
    );
    expect(await db.activity.count()).toBe(before);
    const created = await post(body).expect(201);
    const id = created.body.data.activityId as string;
    expect((await post(body).expect(201)).body.data).toMatchObject({
      activityId: id,
      replayed: true,
    });
    expectBizError(await post({ ...body, title: '另一场' }), BizCode.BAD_REQUEST);
    expect(await db.activity.count()).toBe(before + 1);
    expect(
      await db.activityCreationCommandReceipt.findUniqueOrThrow({ where: { activityId: id } }),
    ).toMatchObject({ commandCode: 'create_simple_direct', actorUserId: owner.id });
    const managed = async () =>
      (
        await request(server)
          .get('/api/app/v1/my/managed-activities/' + id)
          .set('Authorization', owner.auth)
          .expect(200)
      ).body.data;
    expect(await managed()).toMatchObject({ draftCreationMode: 'direct' });
    const path = ROOT + '/' + id;
    const read = async () =>
      (
        await request(server)
          .get(path + '/simple-draft')
          .set('Authorization', owner.auth)
          .expect(200)
      ).body.data as { draftHash: string; review: unknown };
    const draft = await read();
    expect(draft).toMatchObject({
      selectedTemplateVersionId: null,
      definitionHash: null,
      editable: true,
      isOnline: false,
      locationSupplement: '北门入口',
      instance: {
        capacity: 8,
        gradeCodes: ['reserve', 'level-2'],
        requiresInsurance: false,
        registrationModeCode: 'invitation_only',
      },
      session: { capacity: 8 },
      position: { capacity: 8 },
    });
    const submit = async (hash: string) =>
      (
        await request(server)
          .post(path + '/publish-reviews')
          .set('Authorization', owner.auth)
          .send({ operationKey: key('send'), confirmation: true, expectedDraftHash: hash })
          .expect(200)
      ).body.data.id as string;
    expect(draft).toMatchObject({ instance: { registrationDeadline: facts.endAt } });
    const first = await submit(draft.draftHash);
    await request(server)
      .post('/api/admin/v1/activity-publish-reviews/' + first + '/return')
      .set('Authorization', reviewer.auth)
      .send({ operationKey: key('return'), reviewNote: '请核对名额' })
      .expect(200);
    const returned = await read();
    expect(returned).toMatchObject({ editable: true, review: { status: 'returned' } });
    const change = {
      ...facts,
      title: '已核对',
      instance: {
        ...body.instance,
        registrationDeadline: '2099-10-01T16:00:00.000Z',
        gradeCodes: ['volunteer'],
        capacity: 6,
        description: '合成测试',
        registrationNotes: null,
      },
      places,
    };
    const save = (hash: string) =>
      request(server)
        .put(path + '/simple-draft')
        .set('Authorization', owner.auth)
        .send({ ...change, expectedDraftHash: hash });
    expectBizError(await save(draft.draftHash), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    await save(returned.draftHash).expect(200);
    const updated = await read();
    expect(updated).toMatchObject({
      instance: { capacity: 6, registrationDeadline: change.instance.registrationDeadline },
      session: { capacity: 6 },
      position: { capacity: 6 },
    });
    expect(updated).toMatchObject({ instance: { gradeCodes: ['volunteer'] } });
    const second = await submit(updated.draftHash);
    await request(server)
      .post('/api/admin/v1/activity-publish-reviews/' + second + '/approve')
      .set('Authorization', reviewer.auth)
      .send({ operationKey: key('approval'), requiresInsuranceConfirmed: false })
      .expect(200);
    expect(await read()).toMatchObject({
      editable: false,
      statusCode: 'published',
      instance: { registrationDeadline: change.instance.registrationDeadline },
      review: { status: 'approved' },
      selectedTemplateVersionId: null,
    });
    expect(
      await db.activityRuleSnapshot.findFirstOrThrow({ where: { activityId: id } }),
    ).toMatchObject({ templateVersionId: null });
    const ruleHistory = await db.activityQualificationRuleSet.findMany({
      where: { activityId: id },
      orderBy: { version: 'asc' },
      include: { rules: true },
    });
    expect(ruleHistory).toMatchObject([
      {
        statusCode: 'retired',
        rules: [{ ruleTypeCode: 'grade', valueJson: { codes: ['level-2', 'reserve'] } }],
      },
      {
        statusCode: 'active',
        rules: [{ ruleTypeCode: 'grade', valueJson: { codes: ['volunteer'] } }],
      },
    ]);
    expect(await managed()).not.toHaveProperty('draftCreationMode');
    const published = await db.activity.findUniqueOrThrow({
      where: { id },
      include: { sessions: true },
    });
    expect(published).toMatchObject({
      location: facts.location,
      locationSupplement: '北门入口',
      isOnline: false,
      sessions: [{ locationText: facts.location, locationSupplement: '北门入口' }],
    });
    expect(published.locationLongitude?.toNumber()).toBe(selectedPoint.longitude);
    expect(published.locationLatitude?.toNumber()).toBe(selectedPoint.latitude);
    expect(published.sessions[0].longitude?.toNumber()).toBe(selectedPoint.longitude);
    expect(published.sessions[0].latitude?.toNumber()).toBe(selectedPoint.latitude);
    const online = await post({
      ...body,
      operationKey: key('directOnline'),
      isOnline: true,
      location: '合成线上会议室',
      places: undefined,
    }).expect(201);
    expect(
      await db.activity.findUniqueOrThrow({
        where: { id: online.body.data.activityId as string },
        include: { sessions: true },
      }),
    ).toMatchObject({
      isOnline: true,
      location: '合成线上会议室',
      locationLongitude: null,
      locationLatitude: null,
      sessions: [
        {
          locationText: '合成线上会议室',
          longitude: null,
          latitude: null,
          locationRequired: false,
        },
      ],
    });
    await db.roleBinding.delete({ where: { id: binding.id } });
    expectBizError(await post(body), BizCode.RBAC_FORBIDDEN);
  }, 30000);

  async function confirmationDraft(
    auth = publisher.auth,
    templateVersionId = templateId,
    gradeCodes?: string[],
  ) {
    const created = await request(httpServer(app))
      .post(`${ROOT}/from-template`)
      .set('Authorization', auth)
      .send({
        operationKey: key('confirm_create'),
        templateVersionId,
        title: '合成确认版本',
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        defaultPlaceVisibilityCode: 'staff',
        confirmedCapacity: 2,
        instance: {
          gradeCodes,
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
      })
      .expect(201);
    const id = created.body.data.activityId as string;
    const read = () =>
      request(httpServer(app))
        .get(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', auth)
        .expect(200);
    const draft = (await read()).body.data as AdminSimpleDraftResponseDto;
    return { id, draft, read };
  }

  async function simpleTemplateVersion(schemaVersion: 1 | 2 | 3 | 4 | 5, versionOffset = 0) {
    if (schemaVersion === 5) return templateId;
    const source = await db.activityTemplate.findUniqueOrThrow({ where: { id: templateId } });
    const definition = JSON.parse(JSON.stringify(source.definitionJson));
    delete definition.contributionPolicySelection;
    if (schemaVersion < 4) delete definition.timePolicySelection;
    if (schemaVersion < 3) delete definition.metricSelection;
    if (schemaVersion < 2) delete definition.registrationForm;
    const version = await db.activityTemplate.create({
      data: {
        code: key(`simpleV${schemaVersion}`),
        name: `单场次 V${schemaVersion}`,
        activityTypeCode: 'training',
        version: source.version + schemaVersion * 10 + versionOffset,
        familyId: source.familyId,
        statusCode: 'draft',
        schemaVersion,
        definitionJson: definition,
        definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion, definition }),
        effectiveFrom: source.effectiveFrom,
      },
    });
    await db.activityTemplate.update({ where: { id: version.id }, data: { statusCode: 'active' } });
    return version.id;
  }

  it.each(['direct', 3, 4, 5] as const)(
    'checks current ownership and the organization grant after locking a %s receipt',
    async (mode) => {
      const owner = await user('wait');
      const successor = await user('next');
      const binding = await grant(owner.id, ['activity.create.record']);
      const body = {
        operationKey: key('replay'),
        title: '等待中的创建回执',
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        defaultPlaceVisibilityCode: 'staff',
        instance: {
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
        ...(mode === 'direct'
          ? { activityTypeCode: 'training' }
          : {
              templateVersionId: await simpleTemplateVersion(mode, 100),
              confirmedCapacity: 2,
            }),
      };
      const url = ROOT + (mode === 'direct' ? '/simple-direct' : '/from-template');
      const send = (auth = owner.auth) =>
        request(httpServer(app)).post(url).set('Authorization', auth).send(body);
      const created = (await send().expect(201)).body.data;
      const activityId = created.activityId as string;
      const where = { id: activityId };
      const counts = () =>
        Promise.all([
          db.activity.count(),
          db.activitySession.count(),
          db.activityCreationCommandReceipt.count(),
          db.auditLog.count({ where: { resourceId: activityId } }),
        ]);
      const before = await counts();
      try {
        await db.organization.update({
          where: { id: organizationId },
          data: { activityInitiationMode: 'B' },
        });
        expectBizError(await send(), BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
        expectBizError(
          await request(httpServer(app))
            .post(url)
            .set('Authorization', owner.auth)
            .send({ ...body, operationKey: key('blocked') }),
          BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN,
        );
        expect(await counts()).toEqual(before);
      } finally {
        await db.organization.update({
          where: { id: organizationId },
          data: { activityInitiationMode: null },
        });
      }
      const moved = await duringCreationWait(db, { activityId }, send, async (tx) => {
        await tx.activity.update({
          where,
          data: { initiatorMemberId: successor.memberId, title: '接手后修改' },
        });
      });
      expectBizError(moved, BizCode.ACTIVITY_NOT_FOUND);
      expectBizError(await send(), BizCode.ACTIVITY_NOT_FOUND);
      if (mode !== 'direct') {
        await grant(successor.id, ['activity.create.record']);
        expectBizError(
          await send(successor.auth),
          BizCode.ACTIVITY_CREATE_FROM_TEMPLATE_OPERATION_KEY_CONFLICT,
        );
      }
      await db.activity.update({ where, data: { initiatorMemberId: owner.memberId } });
      const revoked = await duringCreationWait(
        db,
        { userId: owner.id, lockedActivityId: activityId },
        send,
        async (tx) => {
          await tx.roleBinding.update({ where: { id: binding.id }, data: { status: 'SUSPENDED' } });
        },
      );
      expectBizError(revoked, BizCode.RBAC_FORBIDDEN);
      await db.roleBinding.update({ where: { id: binding.id }, data: { status: 'ACTIVE' } });
      expect((await send().expect(201)).body.data).toEqual({ ...created, replayed: true });
      expect((await db.activity.findUniqueOrThrow({ where })).title).toBe('接手后修改');
      expect(await counts()).toEqual(before);
    },
  );

  it('separates a returned application from the transferred draft, including a relinked account and exact retries', async () => {
    const server = httpServer(app);
    const creator = await user('original');
    const next = await user('successor');
    await grant(creator.id, ['activity.create.record', 'activity.update.record']);
    const edit = await grant(next.id, ['activity.update.record']);
    const fields = {
      organizationId,
      startAt: '2099-10-01T15:00:00.000Z',
      endAt: '2099-10-01T17:00:00.000Z',
      location: '合成会场',
      places: selectedAddress('合成会场'),
      instance: {
        capacity: 8,
        registrationDeadline: null,
        description: null,
        registrationNotes: null,
      },
    };
    const created = await request(server)
      .post(ROOT + '/simple-direct')
      .set('Authorization', creator.auth)
      .send({
        ...fields,
        operationKey: key('create'),
        title: '提交时的标题',
        activityTypeCode: 'training',
        defaultPlaceVisibilityCode: 'staff',
      })
      .expect(201);
    const id = created.body.data.activityId as string;
    const path = ROOT + '/' + id;
    const managed = '/api/app/v1/my/managed-activities/' + id;
    const read = (auth: string) =>
      request(server)
        .get(path + '/simple-draft')
        .set('Authorization', auth);
    const details = (auth: string) => request(server).get(managed).set('Authorization', auth);
    const save = (auth: string, expectedDraftHash: string, title: string) =>
      request(server)
        .put(path + '/simple-draft')
        .set('Authorization', auth)
        .send({ ...fields, title, expectedDraftHash });
    const submit = (auth: string, body: object) =>
      request(server)
        .post(path + '/publish-reviews')
        .set('Authorization', auth)
        .send(body);
    const draft = (await read(creator.auth).expect(200)).body.data as AdminSimpleDraftResponseDto;
    const body = {
      operationKey: key('before_transfer'),
      confirmation: true,
      expectedDraftHash: draft.draftHash,
    };
    const first = (await submit(creator.auth, body).expect(200)).body.data.id as string;
    const reviews = '/api/admin/v1/activity-publish-reviews';
    const received = () =>
      request(server)
        .get(reviews + '/' + first)
        .set('Authorization', reviewer.auth)
        .expect(200);
    const reviewNote = '仅原申请人和受理人可见';
    await request(server)
      .post(reviews + '/' + first + '/return')
      .set('Authorization', reviewer.auth)
      .send({ operationKey: key('return'), reviewNote })
      .expect(200);
    expect((await read(creator.auth).expect(200)).body.data.review).toEqual({
      id: first,
      requestType: 'initial',
      status: 'returned',
    });
    expect((await details(creator.auth).expect(200)).body.data.publishReview).toMatchObject({
      latestRequestId: first,
      reviewNote,
    });
    expect((await submit(creator.auth, body).expect(200)).body.data).toMatchObject({
      id: first,
      reviewNote,
      activityTitle: '提交时的标题',
    });
    expect((await received()).body.data.submittedByDisplayName).toBe('合成original');
    await request(server)
      .post(managed + '/transfer-initiator')
      .set('Authorization', creator.auth)
      .send({ newInitiatorMemberId: next.memberId, reason: '合成草稿交接' })
      .expect(200);
    expectBizError(await read(creator.auth), BizCode.ACTIVITY_NOT_FOUND);
    expectBizError(await submit(creator.auth, body), BizCode.ACTIVITY_NOT_FOUND);
    const hidden = async (auth: string, title: string) => {
      const current = (await read(auth).expect(200)).body.data as AdminSimpleDraftResponseDto;
      expect(current).toMatchObject({ review: null, editable: true });
      const detail = (await details(auth).expect(200)).body.data;
      expect(detail.publishReview).toMatchObject({
        latestRequestId: null,
        requestType: null,
        status: null,
        reviewNote: null,
      });
      const saved = (await save(auth, current.draftHash, title).expect(200)).body
        .data as AdminSimpleDraftResponseDto;
      expect(saved).toMatchObject({ title, review: null, editable: true });
      for (const text of [first, reviewNote, 'submissionIdentityDigest'])
        expect(JSON.stringify([current, detail, saved])).not.toContain(text);
      return saved;
    };
    const updated = await hidden(next.auth, '接手人更新');
    await db.roleBinding.update({ where: { id: edit.id }, data: { deletedAt: new Date() } });
    expectBizError(
      await save(next.auth, updated.draftHash, '失权后尝试保存'),
      BizCode.RBAC_FORBIDDEN,
    );
    expect((await read(next.auth).expect(200)).body.data.draftHash).toBe(updated.draftHash);

    // Only these two synthetic accounts change links. The original submission audit stays intact.
    const link = (userId: string, memberId: string | null) =>
      db.user.update({ where: { id: userId }, data: { memberId } });
    await db.$transaction([link(next.id, null), link(creator.id, next.memberId)]);
    try {
      const after = await hidden(creator.auth, '原账号现关联接手人');
      const replay = await submit(creator.auth, body);
      expectBizError(replay, BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT);
      for (const text of [first, reviewNote, '提交时的标题'])
        expect(JSON.stringify(replay.body)).not.toContain(text);
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(1);
      const historical = (await received()).body.data;
      expect(historical).toMatchObject({
        id: first,
        reviewNote,
        activityTitle: '提交时的标题',
        submittedByDisplayName: null,
      });
      const inbox = await request(server)
        .get(reviews + '?status=returned')
        .set('Authorization', reviewer.auth)
        .expect(200);
      expect(inbox.body.data.items).toContainEqual(
        expect.objectContaining({ id: first, submittedByDisplayName: null }),
      );
      expect(JSON.stringify([historical, inbox.body.data])).not.toContain('合成successor');
      const fresh = {
        operationKey: key('after_transfer'),
        confirmation: true,
        expectedDraftHash: after.draftHash,
      };
      const second = (await submit(creator.auth, fresh).expect(200)).body.data.id as string;
      expect(second).not.toBe(first);
      expect((await submit(creator.auth, fresh).expect(200)).body.data.id).toBe(second);
      const pending = (await read(creator.auth).expect(200)).body
        .data as AdminSimpleDraftResponseDto;
      expect(pending).toMatchObject({ editable: false, review: { id: second, status: 'pending' } });
      expect((await details(creator.auth).expect(200)).body.data.publishReview).toMatchObject({
        latestRequestId: second,
        status: 'pending',
        reviewNote: null,
      });
      expectBizError(
        await save(creator.auth, pending.draftHash, '待审禁止写入'),
        BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
      );
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(2);
    } finally {
      await db.$transaction([link(creator.id, creator.memberId), link(next.id, next.memberId)]);
    }
  });

  it('keeps an unverified pending R2 frozen when R1 has the same timestamp and a higher id', async () => {
    const { id, read } = await confirmationDraft();
    const createdAt = new Date();
    const shared = {
      activityId: id,
      requestType: 'initial',
      baseRevision: 0,
      submittedByUserId: publisher.id,
      createdAt,
      submittedAt: createdAt,
      snapshot: { activity: { organizationId, title: '旧库合成样本' } },
    };
    // Simulate two legacy records without submission audit evidence.
    await db.activityPublishReview.createMany({
      data: [
        { ...shared, id: 'z-' + id, requestVersion: 1, status: 'withdrawn' },
        { ...shared, id: 'a-' + id, requestVersion: 2, status: 'pending' },
      ],
    });
    const draft = (await read()).body.data as AdminSimpleDraftResponseDto;
    expect(draft).toMatchObject({ review: null, editable: false });
    const detail = await request(httpServer(app))
      .get('/api/app/v1/my/managed-activities/' + id)
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(detail.body.data).toMatchObject({
      publishReview: { latestRequestId: null, status: null, requestType: null, reviewNote: null },
      closure: { status: 'publish-review-pending' },
    });
    const denied = await request(httpServer(app))
      .put(ROOT + '/' + id + '/simple-draft')
      .set('Authorization', publisher.auth)
      .send({
        title: '不应写入',
        organizationId,
        startAt: draft.startAt,
        endAt: draft.endAt,
        location: draft.location,
        places: selectedAddress(draft.location),
        expectedDraftHash: draft.draftHash,
        instance: draft.instance,
      });
    expectBizError(denied, BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
    expect((await read()).body.data).toMatchObject({
      draftHash: draft.draftHash,
      title: draft.title,
      editable: false,
    });
  });

  it.each(['直接创建', 'V3 模板'] as const)(
    '%s的草稿移交后，接手人不能用创建权替代更新权',
    async (source) => {
      const server = httpServer(app);
      const creator = await user('creator');
      const next = await user('next');
      for (const account of [creator, next]) await grant(account.id, ['activity.create.record']);
      const fields = {
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        instance: {
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
      };
      let id: string;
      if (source === '直接创建') {
        const created = await request(server)
          .post(`${ROOT}/simple-direct`)
          .set('Authorization', creator.auth)
          .send({
            ...fields,
            title: '移交前',
            operationKey: key('transfer'),
            activityTypeCode: 'training',
            defaultPlaceVisibilityCode: 'staff',
          })
          .expect(201);
        id = created.body.data.activityId as string;
      } else {
        id = (await confirmationDraft(creator.auth, await simpleTemplateVersion(3))).id;
      }
      const path = `${ROOT}/${id}/simple-draft`;
      const read = async (auth: string) =>
        (await request(server).get(path).set('Authorization', auth).expect(200)).body
          .data as AdminSimpleDraftResponseDto;
      const save = (auth: string, hash: string, title: string) =>
        request(server)
          .put(path)
          .set('Authorization', auth)
          .send({ ...fields, title, expectedDraftHash: hash });
      await save(creator.auth, (await read(creator.auth)).draftHash, '创建人已确认').expect(200);
      await request(server)
        .post(`/api/app/v1/my/managed-activities/${id}/transfer-initiator`)
        .set('Authorization', creator.auth)
        .send({ newInitiatorMemberId: next.memberId, reason: '移交活动发起职责' })
        .expect(200);
      const draft = await read(next.auth);
      expectBizError(
        await save(creator.auth, draft.draftHash, '原发起人'),
        BizCode.ACTIVITY_NOT_FOUND,
      );
      expectBizError(await save(next.auth, draft.draftHash, '仅有创建权'), BizCode.RBAC_FORBIDDEN);
      expect(await read(next.auth)).toMatchObject({
        draftHash: draft.draftHash,
        title: '创建人已确认',
      });
      await grant(next.id, ['activity.update.record']);
      await save(next.auth, draft.draftHash, '有更新权').expect(200);
    },
  );

  it.each([4, 5] as const)(
    '仅有本组织创建权即可从 V%i 模板创建、重放和保存本人草稿，政策仍由模板决定',
    async (schemaVersion) => {
      const owner = await user('creator');
      const binding = await grant(owner.id, ['activity.create.record']);
      const templateVersionId = await simpleTemplateVersion(schemaVersion);
      const server = httpServer(app);
      const fields = {
        title: '部门活动',
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        instance: {
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
      };
      const operationKey = key('creator');
      const create = () =>
        request(server)
          .post(`${ROOT}/from-template`)
          .set('Authorization', owner.auth)
          .send({
            ...fields,
            operationKey,
            templateVersionId,
            defaultPlaceVisibilityCode: 'staff',
            confirmedCapacity: 2,
          });
      const id = (await create().expect(201)).body.data.activityId as string;
      expect((await create().expect(201)).body.data).toMatchObject({
        activityId: id,
        replayed: true,
      });
      const path = `${ROOT}/${id}`;
      const get = (suffix: string) =>
        request(server).get(`${path}/${suffix}`).set('Authorization', owner.auth);
      const draft = (await get('simple-draft').expect(200)).body
        .data as AdminSimpleDraftResponseDto;
      expect(draft.policies.map((item) => item.kind)).toContain('time');
      if (schemaVersion === 5)
        expect(draft.policies.map((item) => item.kind)).toContain('contribution');
      for (const kind of ['time', 'contribution']) {
        expectBizError(await get(`${kind}-policy-selection`), BizCode.FORBIDDEN);
      }
      const save = (hash: string, overrides = {}, auth = owner.auth) =>
        request(server)
          .put(`${path}/simple-draft`)
          .set('Authorization', auth)
          .send({ ...fields, title: '核对后的活动', expectedDraftHash: hash, ...overrides });
      expectBizError(await save(draft.draftHash, {}, publisher.auth), BizCode.ACTIVITY_NOT_FOUND);
      expectBizError(
        await save(draft.draftHash, { organizationId: 'other-organization' }),
        BizCode.RBAC_FORBIDDEN,
      );
      const saved = (await save(draft.draftHash).expect(200)).body
        .data as AdminSimpleDraftResponseDto;
      expect(saved.title).toBe('核对后的活动');
      expect(saved.policies).toEqual(draft.policies);
      expect(saved.draftHash).not.toBe(draft.draftHash);
      expectBizError(await save(draft.draftHash), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
      await request(server)
        .post(`${path}/publish-reviews`)
        .set('Authorization', owner.auth)
        .send({
          operationKey: key('submit_creator'),
          confirmation: true,
          expectedDraftHash: saved.draftHash,
        })
        .expect(200);
      const frozen = (await get('simple-draft').expect(200)).body
        .data as AdminSimpleDraftResponseDto;
      expect(frozen.editable).toBe(false);
      expectBizError(await save(frozen.draftHash), BizCode.RBAC_FORBIDDEN);
      await db.roleBinding.update({ where: { id: binding.id }, data: { deletedAt: new Date() } });
      expectBizError(await create(), BizCode.RBAC_FORBIDDEN);
      expectBizError(await get('simple-draft'), BizCode.FORBIDDEN);
    },
  );

  it.each(['simple-direct', 'from-template'])(
    'applies invitation visibility after %s defaults and replays without a second draft',
    async (route) => {
      const body = {
        operationKey: key('invite_visibility'),
        title: '合成仅受邀可见',
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        defaultPlaceVisibilityCode: 'staff',
        instance: {
          visibilityCode: 'invitation',
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
        ...(route === 'simple-direct'
          ? { activityTypeCode: 'training' }
          : { templateVersionId: templateId, confirmedCapacity: 2 }),
      };
      const send = () =>
        request(httpServer(app))
          .post(ROOT + '/' + route)
          .set('Authorization', publisher.auth)
          .send(body)
          .expect(201);
      const first = (await send()).body.data;
      const id = first.activityId as string;
      const effects = () =>
        Promise.all([
          db.activity.findUniqueOrThrow({ where: { id } }),
          db.activity.count(),
          db.auditLog.count({ where: { resourceId: id } }),
          db.activityCreationCommandReceipt.count(),
          db.notificationOutboxIntent.count(),
          db.capacityReservation.count({ where: { identity: { activityId: id } } }),
        ]);
      const before = await effects();
      expect(before[0]).toMatchObject({
        statusCode: 'draft',
        visibilityCode: 'invitation',
        registrationModeCode: 'invitation_only',
        isPublicRegistration: false,
      });
      expect((await send()).body.data).toMatchObject({ activityId: id, replayed: true });
      expect(await effects()).toEqual(before);
    },
  );

  it('does not reopen closed drafts on resave, freezes the corrected invitation mode and replays only once', async () => {
    const { id, read } = await confirmationDraft();
    const where = { id };
    const closed = {
      visibilityCode: 'department',
      registrationModeCode: 'open_apply',
      isPublicRegistration: false,
    };
    await db.activity.update({ where, data: closed });
    const draft = (await read()).body.data as AdminSimpleDraftResponseDto;
    const save = (hash: string, instance: object) =>
      request(httpServer(app))
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({
          title: '合成保留关闭',
          organizationId,
          startAt: draft.startAt,
          endAt: draft.endAt,
          location: draft.location,
          places: selectedAddress(draft.location),
          expectedDraftHash: hash,
          instance,
        });
    const saved = (await save(draft.draftHash, draft.instance).expect(200)).body
      .data as AdminSimpleDraftResponseDto;
    expect(await db.activity.findUniqueOrThrow({ where })).toMatchObject(closed);
    const effects = () =>
      Promise.all([
        db.activity.findUniqueOrThrow({ where }),
        db.activityPublishReview.count({ where: { activityId: id } }),
        db.activityRuleSnapshot.count({ where: { activityId: id } }),
        db.auditLog.count({ where: { resourceId: id } }),
        db.notificationOutboxIntent.count(),
        db.activityRegistration.count({ where: { activityId: id } }),
        db.capacityReservation.count({ where: { identity: { activityId: id } } }),
      ]);
    const submit = (operationKey: string, expectedDraftHash?: string) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({ operationKey, confirmation: true, expectedDraftHash });
    const before = await effects();
    expectBizError(await submit(key('closed'), saved.draftHash), BizCode.ACTIVITY_STATUS_INVALID);
    expectBizError(await submit(key('legacy_closed')), BizCode.ACTIVITY_STATUS_INVALID);
    expect(await effects()).toEqual(before);
    const { registrationModeCode, ...rest } = draft.instance;
    expect(registrationModeCode).toBe('open_apply');
    const corrected = (
      await save(saved.draftHash, { ...rest, visibilityCode: 'invitation' }).expect(200)
    ).body.data as AdminSimpleDraftResponseDto;
    const invitation = {
      visibilityCode: 'invitation',
      registrationModeCode: 'invitation_only',
      isPublicRegistration: false,
    };
    expect(await db.activity.findUniqueOrThrow({ where })).toMatchObject(invitation);
    expectBizError(
      await save(saved.draftHash, draft.instance),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    const operationKey = key('corrected_invitation');
    const first = await submit(operationKey, corrected.draftHash).expect(200);
    const frozen = await db.activityPublishReview.findUniqueOrThrow({ where: { operationKey } });
    expect(frozen.snapshot).toMatchObject({ activity: invitation });
    const after = await effects();
    expect((await submit(operationKey, corrected.draftHash).expect(200)).body.data).toEqual(
      first.body.data,
    );
    expect(await effects()).toEqual(after);
  });

  it('template grade: saves the visible grade in the hash, rejects stale edits and submits exactly what was read', async () => {
    const { id, draft, read } = await confirmationDraft(publisher.auth, templateId, ['reserve']);
    expect(draft.instance.gradeCodes).toEqual(['reserve']);
    const oldSubmit = await request(httpServer(app))
      .post(`/api/app/v1/my/managed-activities/${id}/submit-publish-review`)
      .set('Authorization', publisher.auth)
      .send({});
    expectBizError(oldSubmit, BizCode.ACTIVITY_PUBLISH_REVIEW_SNAPSHOT_INVALID);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    const change = (gradeCodes: unknown, hash: string) =>
      request(httpServer(app))
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({
          title: draft.title,
          organizationId,
          startAt: draft.startAt,
          endAt: draft.endAt,
          location: draft.location,
          places: selectedAddress(draft.location),
          expectedDraftHash: hash,
          instance: { ...draft.instance, gradeCodes },
        });
    for (const invalid of [null, ['level-0'], ['volunteer', 'volunteer'], ['level-8'], 42]) {
      expectBizError(await change(invalid, draft.draftHash), BizCode.BAD_REQUEST, {
        strictMessage: false,
      });
    }
    expect((await read()).body.data.draftHash).toBe(draft.draftHash);
    const cleared = (await change([], draft.draftHash).expect(200)).body
      .data as AdminSimpleDraftResponseDto;
    expect(cleared.instance.gradeCodes).toEqual([]);
    expect(cleared.draftHash).not.toBe(draft.draftHash);
    expectBizError(await change(['reserve'], draft.draftHash), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    const current = (await change(['level-1'], cleared.draftHash).expect(200)).body
      .data as AdminSimpleDraftResponseDto;
    const submit = (expectedDraftHash: string) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({ operationKey: key('grade_submit'), confirmation: true, expectedDraftHash });
    expectBizError(await submit(cleared.draftHash), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    await submit(current.draftHash).expect(200);
    const review = await db.activityPublishReview.findFirstOrThrow({ where: { activityId: id } });
    expect(review.snapshot).toMatchObject({
      qualificationRuleSets: {
        ruleSets: [
          {
            scope: { sessionId: null, positionId: null },
            rules: [
              {
                ruleTypeCode: 'grade',
                operator: 'in',
                codes: ['level-1'],
                enforcementCode: 'block',
              },
            ],
          },
        ],
      },
    });
  });

  it('mobile first-come draft: round-trips grade with PC, preserving the other rules and the draft concurrency guard', async () => {
    const server = httpServer(app),
      route = '/api/app/v1/my/managed-activities';
    const body = {
      title: '手机分级',
      activityTypeCode: 'training',
      organizationId,
      startAt: '2099-10-01T01:00:00.000Z',
      endAt: '2099-10-01T05:00:00.000Z',
      location: '测试会场',
      locationLongitude: selectedPoint.longitude,
      locationLatitude: selectedPoint.latitude,
      allocationModeCode: 'first_come',
      operationKey: key('mobile_grade'),
      gradeCodes: ['level-1', 'reserve'],
    };
    const create = (data: object) =>
      request(server).post(route).set('Authorization', publisher.auth).send(data);
    const created = (await create(body).expect(201)).body.data;
    const { id, updatedAt } = created.activity as { id: string; updatedAt: string };
    expect(created.gradeCodes).toEqual(['reserve', 'level-1']);
    expect((await create(body).expect(201)).body.data.activity.id).toBe(id);
    expectBizError(await create({ ...body, gradeCodes: [] }), BizCode.BAD_REQUEST, {
      strictMessage: false,
    });
    const read = async (): Promise<{ activity: { updatedAt: string } }> =>
      (
        await request(server)
          .get(route + '/' + id)
          .set('Authorization', publisher.auth)
          .expect(200)
      ).body.data;
    const patch = (data: object) =>
      request(server)
        .patch(route + '/' + id)
        .set('Authorization', publisher.auth)
        .send(data);
    const checkNoChange = async (expected: string, codes: string[]) => {
      const count = await db.auditLog.count({ where: { resourceId: id } });
      const unchanged = (
        await patch({ gradeCodes: codes, expectedUpdatedAt: expected }).expect(200)
      ).body.data;
      expect(unchanged.activity.updatedAt).toBe(expected);
      expect(unchanged.gradeCodes).toEqual(codes);
      expect(await db.auditLog.count({ where: { resourceId: id } })).toBe(count);
    };
    await checkNoChange(updatedAt, ['reserve', 'level-1']);
    const scope = { sessionId: null, positionId: null };
    const readRules = async () =>
      (
        await request(server)
          .get(route + '/' + id + '/qualification-rules')
          .set('Authorization', publisher.auth)
          .expect(200)
      ).body.data.ruleSets;
    expect(await readRules()).toMatchObject([{ scope, version: 1 }]);
    const replaceAll = (expectedVersions: unknown) =>
      request(server)
        .put(route + '/' + id + '/qualification-rules')
        .set('Authorization', publisher.auth)
        .send({ expectedVersions, ruleSets: [] });
    for (const invalid of [
      null,
      [[]],
      [null],
      [{ scope: {}, version: 1 }],
      [{ scope: { sessionId: null }, version: 1 }],
      [{ scope: { positionId: null }, version: 1 }],
      [{ scope, version: 1.5 }],
      [{ scope, version: 0 }],
      [{ scope: { sessionId: null, positionId: 'position-x' }, version: 1 }],
    ]) {
      expectBizError(await replaceAll(invalid), BizCode.BAD_REQUEST, { strictMessage: false });
    }
    expectBizError(await replaceAll([]), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    expect(await readRules()).toMatchObject([{ scope, version: 1 }]);
    await request(server)
      .put(route + '/' + id + '/qualification-rules')
      .set('Authorization', publisher.auth)
      .send({
        expectedVersions: [{ scope, version: 1 }],
        ruleSets: [
          {
            scope: { sessionId: null, positionId: null },
            rules: [
              {
                ruleTypeCode: 'age',
                operator: 'between',
                minYears: 18,
                enforcementCode: 'block',
                sortOrder: 0,
              },
              {
                ruleTypeCode: 'grade',
                operator: 'in',
                codes: ['level-1', 'reserve'],
                enforcementCode: 'block',
                sortOrder: 1,
              },
            ],
          },
        ],
      })
      .expect(200);
    const afterRules = await read();
    expect(await readRules()).toMatchObject([{ scope, version: 2 }]);
    expectBizError(
      await patch({ expectedUpdatedAt: updatedAt, gradeCodes: [] }),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    const saved = (
      await patch({
        gradeCodes: ['volunteer'],
        expectedUpdatedAt: afterRules.activity.updatedAt,
      }).expect(200)
    ).body.data;
    expect(saved.gradeCodes).toEqual(['volunteer']);
    expect(saved.activity.updatedAt).not.toBe(afterRules.activity.updatedAt);
    // A second editor verified version 2, then this PATCH committed before its PUT.
    const staleRules = await request(server)
      .put(route + '/' + id + '/qualification-rules')
      .set('Authorization', publisher.auth)
      .send({
        expectedVersions: [{ scope: { sessionId: null, positionId: null }, version: 2 }],
        ruleSets: [
          {
            scope: { sessionId: null, positionId: null },
            rules: [
              {
                ruleTypeCode: 'age',
                operator: 'between',
                minYears: 18,
                enforcementCode: 'block',
                sortOrder: 0,
              },
              {
                ruleTypeCode: 'grade',
                operator: 'in',
                codes: ['level-1', 'reserve'],
                enforcementCode: 'block',
                sortOrder: 1,
                message: '仅调整提示',
              },
            ],
          },
        ],
      });
    expectBizError(staleRules, BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    expect((await read()).activity.updatedAt).toBe(saved.activity.updatedAt);
    const renamed = (
      await patch({
        title: '保留原有等级限制',
        expectedUpdatedAt: saved.activity.updatedAt,
      }).expect(200)
    ).body.data;
    expect(renamed.gradeCodes).toEqual(['volunteer']);
    expect(
      (await patch({ gradeCodes: [], expectedUpdatedAt: renamed.activity.updatedAt }).expect(200))
        .body.data.gradeCodes,
    ).toEqual([]);
    await checkNoChange((await read()).activity.updatedAt, []);
    const result = await request(server)
      .get(route + '/' + id + '/qualification-rules')
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(result.body.data.ruleSets).toMatchObject([
      { rules: [{ ruleTypeCode: 'age', minYears: 18 }] },
    ]);
  });

  it('omits templates without a metric choice in the simple flow and rejects stale direct selections', async () => {
    const source = await db.activityTemplate.findUniqueOrThrow({ where: { id: templateId } });
    for (const schemaVersion of [1, 2] as const) {
      const definition =
        schemaVersion === 1 ? baseDefinition : { ...baseDefinition, registrationForm: null };
      const version = await db.activityTemplate.create({
        data: {
          code: key('metricless'),
          name: '未指定成果要求',
          activityTypeCode: 'training',
          version: source.version + 20 + schemaVersion,
          familyId: source.familyId,
          statusCode: 'draft',
          schemaVersion,
          definitionJson: definition,
          definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion, definition }),
          effectiveFrom: source.effectiveFrom,
        },
      });
      await db.activityTemplate.update({
        where: { id: version.id },
        data: { statusCode: 'active' },
      });
      const options = await request(httpServer(app))
        .get(ROOT + '/template-version-options')
        .query({ organizationId })
        .set('Authorization', publisher.auth)
        .expect(200);
      const ids = options.body.data.items.map((item: { id: string }) => item.id);
      expect(ids).toContain(templateId);
      expect(ids).not.toContain(version.id);
      const before = await db.activity.count();
      const res = await request(httpServer(app))
        .post(ROOT + '/from-template')
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('old_metric'),
          organizationId,
          templateVersionId: version.id,
          title: '过期选项',
          startAt: '2099-09-01T00:00:00.000Z',
          endAt: '2099-09-01T03:00:00.000Z',
          location: '合成会场',
          places: selectedAddress('合成会场'),
          defaultPlaceVisibilityCode: 'staff',
        });
      expectBizError(res, BizCode.ACTIVITY_TEMPLATE_VERSION_NOT_SELECTABLE);
      expect(await db.activity.count()).toBe(before);
      await db.activityTemplate.update({
        where: { id: version.id },
        data: { statusCode: 'retired' },
      });
    }
  });

  it('projects a template-required geofence even if the creator leaves it unchanged and rejects a conflicting position', async () => {
    const source = await db.activityTemplate.findUniqueOrThrow({ where: { id: templateId } });
    for (const conflict of [false, true]) {
      const definition = JSON.parse(JSON.stringify(source.definitionJson));
      Object.assign(definition.activity, {
        defaultLocationRequired: true,
        defaultCheckInRadiusMeters: 230,
      });
      if (conflict) definition.sessions[0].positions[0].locationRequired = false;
      const version = await db.activityTemplate.create({
        data: {
          code: key('geoTemplate'),
          name: '定位模板',
          activityTypeCode: 'training',
          version: source.version + (conflict ? 12 : 11),
          familyId: source.familyId,
          statusCode: 'draft',
          schemaVersion: 5,
          definitionJson: definition,
          definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion: 5, definition }),
          effectiveFrom: source.effectiveFrom,
        },
      });
      await db.activityTemplate.update({
        where: { id: version.id },
        data: { statusCode: 'active' },
      });
      const options = await request(httpServer(app))
        .get(ROOT + '/template-version-options')
        .query({ organizationId })
        .set('Authorization', publisher.auth)
        .expect(200);
      expect(options.body.data.items.some((item: { id: string }) => item.id === version.id)).toBe(
        !conflict,
      );
      const before = await db.activity.count();
      const res = await request(httpServer(app))
        .post(ROOT + '/from-template')
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('use_geo'),
          organizationId,
          templateVersionId: version.id,
          title: '模板自带定位',
          startAt: '2099-09-01T00:00:00.000Z',
          endAt: '2099-09-01T03:00:00.000Z',
          location: '合成会场',
          places: selectedAddress('合成会场'),
          defaultPlaceVisibilityCode: 'staff',
        });
      if (conflict) {
        expectBizError(res, BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID);
        expect(await db.activity.count()).toBe(before);
      } else {
        expect(res.status).toBe(201);
        const activityId = res.body.data.activityId as string;
        expect(await db.activitySession.findFirstOrThrow({ where: { activityId } })).toMatchObject({
          locationRequired: true,
          radiusMeters: 230,
        });
        const managed = await request(httpServer(app))
          .get('/api/app/v1/my/managed-activities/' + activityId)
          .set('Authorization', publisher.auth)
          .expect(200);
        expect(managed.body.data.draftCreationMode).toBe('template');
      }
      await db.activityTemplate.update({
        where: { id: version.id },
        data: { statusCode: 'retired' },
      });
    }
  });

  it('confirmation: preserves legacy submission and its exact request fingerprint after an intervening edit', async () => {
    const { id } = await confirmationDraft();
    await db.activity.update({ where: { id }, data: { title: '旧客户端最新提交' } });
    const body = { operationKey: key('confirm_legacy'), confirmation: true };
    const first = await request(httpServer(app))
      .post(`${ROOT}/${id}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send(body)
      .expect(200);
    const stored = await db.activityPublishReview.findUniqueOrThrow({
      where: { operationKey: body.operationKey },
    });
    expect(stored.requestHash).toBe(
      hashCanonical({ action: 'publish-review-submit:initial', activityId: id, payload: body }),
    );
    const retry = await request(httpServer(app))
      .post(`${ROOT}/${id}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send(body)
      .expect(200);
    expect(retry.body.data).toEqual(first.body.data);
  });

  it('keeps dormant participation and recruitment choices out of drafts, snapshots, review replies and replays', async () => {
    const { id, draft, read } = await confirmationDraft();
    const server = httpServer(app);
    const managed = async () =>
      (
        await request(server)
          .get('/api/app/v1/my/managed-activities/' + id)
          .set('Authorization', publisher.auth)
          .expect(200)
      ).body.data as unknown;
    const original = await managed();
    const intent = {
      schemaVersion: 1,
      mode: 'participate',
      confirmedByUserId: 'privateFixtureSigner',
      confirmedMemberId: 'privateFixtureMember',
      basisHash: 'c'.repeat(64),
      sessions: { privateFixtureSession: ['privateFixturePosition'] },
    };
    // Synthetic fixture injection only. The old client must see an identical draft and digest.
    expect(
      await db.$executeRaw`UPDATE "Activity" SET "ownerParticipationIntent" = ${JSON.stringify(intent)}::jsonb
      WHERE id = ${id} AND "ownerParticipationIntent" IS NULL`,
    ).toBe(1);
    expect((await read()).body.data).toEqual(draft);
    expect(await managed()).toEqual(original);
    const body = {
      operationKey: key('private_choices'),
      confirmation: true,
      expectedDraftHash: draft.draftHash,
    };
    const submit = () =>
      request(server)
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send(body)
        .expect(200);
    const first = await submit();
    const reviewId = first.body.data.id as string;
    const stored = () => db.activityPublishReview.findUniqueOrThrow({ where: { id: reviewId } });
    const before = await stored();
    expect(before.status).toBe('pending');
    expect(before.requestHash).toBe(
      hashCanonical({ action: 'publish-review-submit:initial', activityId: id, payload: body }),
    );
    const views = async () => {
      const detail = await request(server)
        .get('/api/admin/v1/activity-publish-reviews/' + reviewId)
        .set('Authorization', reviewer.auth)
        .expect(200);
      return [detail.body.data as unknown, (await read()).body.data as unknown, await managed()];
    };
    const pending = await views();
    const effects = async () => ({
      audit: await db.auditLog.findMany({
        where: { resourceId: { in: [id, reviewId] } },
        orderBy: { id: 'asc' },
      }),
      reviews: await db.activityPublishReview.count({ where: { activityId: id } }),
      outbox: await db.notificationOutboxIntent.count(),
      registrations: await db.activityRegistration.count({ where: { activityId: id } }),
      reservations: await db.capacityReservation.count({ where: { identity: { activityId: id } } }),
    });
    const prior = await effects();
    expect(prior).toMatchObject({ reviews: 1, registrations: 0, reservations: 0 });
    const targets = { members: { privateFixtureRecipient: true } };
    // Never approve or deliver a synthetic non-null choice through the old flow.
    expect(
      await db.$executeRaw`UPDATE activity_publish_reviews
      SET "recruitmentModeCode" = 'members', "recruitmentTargets" = ${JSON.stringify(targets)}::jsonb
      WHERE id = ${reviewId} AND "recruitmentModeCode" IS NULL AND "recruitmentTargets" IS NULL
        AND "audienceTagCodes" IS NULL AND "audienceOrganizationIds" IS NULL`,
    ).toBe(1);
    const replay = await submit();
    expect(replay.body.data).toEqual(first.body.data);
    expect(await views()).toEqual(pending);
    expect(await stored()).toEqual(before);
    expect(await effects()).toEqual(prior);
    expect(JSON.stringify([first.body.data, pending, before.snapshot, prior.audit])).not.toMatch(
      /ownerParticipationIntent|recruitmentModeCode|recruitmentTargets|privateFixture|cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc/,
    );
    expect(
      await db.$queryRaw`SELECT a."ownerParticipationIntent", r."recruitmentModeCode", r."recruitmentTargets"
      FROM "Activity" a JOIN activity_publish_reviews r ON r."activityId" = a.id WHERE r.id = ${reviewId}`,
    ).toEqual([
      {
        ownerParticipationIntent: intent,
        recruitmentModeCode: 'members',
        recruitmentTargets: targets,
      },
    ]);
  });

  it('confirmation: replays the full versioned request before checking the changed review hash and rejects key reuse', async () => {
    const { id, draft, read } = await confirmationDraft();
    const body = {
      operationKey: key('confirm_once'),
      confirmation: true,
      expectedDraftHash: draft.draftHash,
    };
    const post = (payload: object, auth = publisher.auth) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', auth)
        .send(payload);
    const first = await post(body).expect(200);
    const after = (await read()).body.data;
    expect(after.draftHash).not.toBe(draft.draftHash);
    const effects = await db.auditLog.count({ where: { resourceId: id } });
    expect((await post(body).expect(200)).body.data).toEqual(first.body.data);
    expect(await db.auditLog.count({ where: { resourceId: id } })).toBe(effects);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(1);
    expectBizError(
      await post({ ...body, expectedDraftHash: after.draftHash }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    );
    expectBizError(
      await post({ operationKey: body.operationKey, confirmation: true }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    );
    expectBizError(await post(body, outsider.auth), BizCode.ACTIVITY_NOT_FOUND);
    expectBizError(
      await post({ ...body, operationKey: key('confirm_stale_new') }),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
  });

  it.each([false, true])(
    'confirmation: real simple-save lock race, versioned=%s',
    async (versioned) => {
      const { id, draft, read } = await confirmationDraft();
      let release!: () => void, reached!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const saved = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const audit = app.get(ActivityDraftAuditRecorder);
      const original = audit.log.bind(audit);
      let blockerPid = 0;
      const spy = jest.spyOn(audit, 'log').mockImplementation(async (input) => {
        await original(input);
        if (input.activityId === id && input.operation === 'simple-draft-update') {
          blockerPid = (
            await input.tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
          )[0].pid;
          reached();
          await gate;
        }
      });
      const body = {
        operationKey: key('confirm_race'),
        confirmation: true,
        ...(versioned ? { expectedDraftHash: draft.draftHash } : {}),
      };
      let submit: Promise<request.Response> | undefined;
      const save = request(httpServer(app))
        .put(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth)
        .send({
          title: '确认后另一次保存',
          organizationId,
          startAt: draft.startAt,
          endAt: draft.endAt,
          location: draft.location,
          instance: draft.instance,
          expectedDraftHash: draft.draftHash,
          places: [
            {
              roleCode: 'primary',
              visibilityCode: 'staff',
              inline: {
                name: '合成会场',
                addressText: '合成会场',
                checkInEligible: false,
                coordinate: selectedPoint,
              },
            },
          ],
        })
        .then((response) => response);
      try {
        let barrierTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            saved,
            save.then(() => {
              throw new Error('save did not reach the in-transaction barrier');
            }),
            new Promise<never>((_resolve, reject) => {
              barrierTimer = setTimeout(() => reject(new Error('save barrier timeout')), 3000);
            }),
          ]);
        } finally {
          clearTimeout(barrierTimer);
        }
        submit = request(httpServer(app))
          .post(`${ROOT}/${id}/publish-reviews`)
          .set('Authorization', publisher.auth)
          .send(body)
          .then((response) => response);
        let waiterPid = 0;
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const rows = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
          if (rows.length === 1) {
            waiterPid = rows[0].pid;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiterPid).toBeGreaterThan(0);
        expect(waiterPid).not.toBe(blockerPid);
      } finally {
        release();
        await Promise.allSettled([save, ...(submit ? [submit] : [])]);
        spy.mockRestore();
      }
      expect((await save).status).toBe(200);
      if (!versioned) {
        expect((await submit).status).toBe(200);
        expect((await read()).body.data.title).toBe('确认后另一次保存');
        return;
      }
      expectBizError(await submit, BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
      expect(
        await db.auditLog.count({
          where: {
            resourceId: id,
            context: { path: ['extra', 'operation'], equals: 'publish-review-submit' },
          },
        }),
      ).toBe(0);
      const refreshed = (await read()).body.data;
      expect(refreshed.title).toBe('确认后另一次保存');
      await request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({ ...body, expectedDraftHash: refreshed.draftHash })
        .expect(200);
    },
  );

  it.each([null, '', 'invalid', 'A'.repeat(64), 1])(
    'confirmation: rejects malformed version %p',
    async (expectedDraftHash) => {
      const { id } = await confirmationDraft();
      expectBizError(
        await request(httpServer(app))
          .post(`${ROOT}/${id}/publish-reviews`)
          .set('Authorization', publisher.auth)
          .send({ operationKey: key('confirm_bad'), confirmation: true, expectedDraftHash }),
        BizCode.BAD_REQUEST,
        { strictMessage: false },
      );
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    },
  );

  async function configureQualification(
    id: string,
    level: 'activity' | 'session' | 'position',
    auth = publisher.auth,
  ) {
    const session = await db.activitySession.findFirstOrThrow({ where: { activityId: id } });
    const position = await db.activitySessionPosition.findFirstOrThrow({
      where: { activityId: id },
    });
    return await request(httpServer(app))
      .put(`/api/app/v1/my/managed-activities/${id}/qualification-rules`)
      .set('Authorization', auth)
      .send({
        ruleSets: [
          {
            scope: {
              sessionId: level === 'activity' ? null : session.id,
              positionId: level === 'position' ? position.id : null,
            },
            rules: [
              {
                ruleTypeCode: 'age',
                enforcementCode: 'block',
                operator: 'between',
                minYears: 18,
                sortOrder: 10,
              },
            ],
          },
        ],
      })
      .expect(200);
  }

  it.each(['activity', 'session', 'position'] as const)(
    'qualification guard: rejects invisible %s rules without changing them, while preserving legacy submit',
    async (level) => {
      const { id, draft, read } = await confirmationDraft();
      await configureQualification(id, level);
      // 资格条件仍不在简易页展示，有效编辑已更新活动编辑时间及其摘要。
      const current = (await read()).body.data;
      expect(current).toEqual({ ...draft, draftHash: expect.any(String) });
      expect(current.draftHash).not.toBe(draft.draftHash);
      const rules = await db.activityQualificationRuleSet.findMany({
        where: { activityId: id },
        include: { rules: true },
      });
      expect(rules).toHaveLength(1);
      const post = (body: object) =>
        request(httpServer(app))
          .post(`${ROOT}/${id}/publish-reviews`)
          .set('Authorization', publisher.auth)
          .send(body);
      const beforeAudit = await db.auditLog.count({ where: { resourceId: id } });
      const body = {
        operationKey: key('qual_block'),
        confirmation: true,
        expectedDraftHash: draft.draftHash,
      };
      expectBizError(await post(body), BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW);
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
      expect(await db.auditLog.count({ where: { resourceId: id } })).toBe(beforeAudit);
      expect(
        await db.activityQualificationRuleSet.findMany({
          where: { activityId: id },
          include: { rules: true },
        }),
      ).toEqual(rules);
      // A rejected versioned request did not reserve its key; the legacy contract stays unchanged.
      const legacy = { operationKey: body.operationKey, confirmation: true };
      const first = await post(legacy).expect(200);
      expect((await post(legacy).expect(200)).body.data).toEqual(first.body.data);
      const stored = await db.activityPublishReview.findUniqueOrThrow({
        where: { id: first.body.data.id },
      });
      expect(stored.requestHash).toBe(
        hashCanonical({ action: 'publish-review-submit:initial', activityId: id, payload: legacy }),
      );
      expect(
        (stored.snapshot as { qualificationRuleSets: { ruleSets: unknown[] } })
          .qualificationRuleSets.ruleSets,
      ).toHaveLength(1);
    },
  );

  it('qualification guard: a normal explicit removal permits submission and keeps retired rule history', async () => {
    const { id, draft, read } = await confirmationDraft();
    await configureQualification(id, 'activity');
    await request(httpServer(app))
      .put(`/api/app/v1/my/managed-activities/${id}/qualification-rules`)
      .set('Authorization', publisher.auth)
      .send({ ruleSets: [] })
      .expect(200);
    const current = (await read()).body.data;
    expect(current).toEqual({ ...draft, draftHash: expect.any(String) });
    expect(current.draftHash).not.toBe(draft.draftHash);
    const rows = await db.activityQualificationRuleSet.findMany({ where: { activityId: id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].statusCode).toBe('retired');
    const submit = (expectedDraftHash: string) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({ operationKey: key('qual_removed'), confirmation: true, expectedDraftHash });
    const oldHash: unknown = draft.draftHash;
    const newHash: unknown = current.draftHash;
    if (typeof oldHash !== 'string' || typeof newHash !== 'string') {
      throw new Error('Both draft versions must return a confirmation hash');
    }
    expectBizError(await submit(oldHash), BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    await submit(newHash).expect(200);
  });

  it('qualification guard: conservatively rejects an active rule set attached to a draft', async () => {
    const { id, draft } = await confirmationDraft();
    await configureQualification(id, 'position');
    // A defensive persisted-state fixture; ordinary draft editing creates draft rule sets.
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${id} FOR UPDATE`;
      const row = await tx.activityQualificationRuleSet.findFirstOrThrow({
        where: { activityId: id },
      });
      await tx.activityQualificationRuleSet.update({
        where: { id: row.id },
        data: { statusCode: 'active' },
      });
    });
    expectBizError(
      await request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('qual_active'),
          confirmation: true,
          expectedDraftHash: draft.draftHash,
        }),
      BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW,
    );
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    expect(
      await db.activityQualificationRuleSet.count({
        where: { activityId: id, statusCode: 'active' },
      }),
    ).toBe(1);
  });

  it('qualification guard: rejects a real rule-addition transaction that wins the Activity lock after confirmation', async () => {
    const { id, draft, read } = await confirmationDraft();
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const changed = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const audit = app.get(ActivityDraftAuditRecorder);
    const original = audit.log.bind(audit);
    let blockerPid = 0;
    const spy = jest.spyOn(audit, 'log').mockImplementation(async (input) => {
      await original(input);
      if (input.activityId === id && input.changedFields?.includes('qualificationRuleSets')) {
        blockerPid = (
          await input.tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
        )[0].pid;
        reached();
        await gate;
      }
    });
    const save = configureQualification(id, 'position');
    let submit: Promise<request.Response> | undefined;
    try {
      let barrierTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          changed,
          save.then(() => {
            throw new Error('rule update did not reach its transaction barrier');
          }),
          new Promise<never>((_resolve, reject) => {
            barrierTimer = setTimeout(() => reject(new Error('rule barrier timeout')), 3000);
          }),
        ]);
      } finally {
        clearTimeout(barrierTimer);
      }
      submit = request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('qual_race'),
          confirmation: true,
          expectedDraftHash: draft.draftHash,
        })
        .then((response) => response);
      let waiterPid = 0;
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const rows = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
        if (rows.length === 1) {
          waiterPid = rows[0].pid;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiterPid).toBeGreaterThan(0);
      expect(waiterPid).not.toBe(blockerPid);
    } finally {
      release();
      await Promise.allSettled([save, ...(submit ? [submit] : [])]);
      spy.mockRestore();
    }
    await save;
    expectBizError(await submit, BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW);
    const current = (await read()).body.data;
    expect(current).toEqual({ ...draft, draftHash: expect.any(String) });
    expect(current.draftHash).not.toBe(draft.draftHash);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    expect(
      await db.activityQualificationRuleSet.count({
        where: { activityId: id, statusCode: 'draft' },
      }),
    ).toBe(1);
    expect(
      await db.auditLog.count({
        where: {
          resourceId: id,
          context: { path: ['extra', 'operation'], equals: 'publish-review-submit' },
        },
      }),
    ).toBe(0);
  });

  it('qualification guard: authorizes before exact replay but checks new rules only after replay', async () => {
    const actor = await user('confirm_owner');
    const binding = await grant(actor.id, [
      'activity.create.record',
      'activity.update.record',
      'activity.time-policy.read',
      'activity.time-policy.select',
      'activity.contribution-policy.read',
      'activity.contribution-policy.select',
    ]);
    const { id, draft } = await confirmationDraft(actor.auth);
    const body = {
      operationKey: key('qual_replay'),
      confirmation: true,
      expectedDraftHash: draft.draftHash,
    };
    const post = (payload: object, auth = actor.auth) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', auth)
        .send(payload);
    const first = await post(body).expect(200);
    await configureQualification(id, 'activity', actor.auth);
    const effects = await db.auditLog.count({ where: { resourceId: id } });
    expect((await post(body).expect(200)).body.data).toEqual(first.body.data);
    expectBizError(
      await post({ ...body, expectedDraftHash: '0'.repeat(64) }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    );
    expectBizError(
      await post({ ...body, operationKey: key('qual_new') }),
      BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW,
    );
    expectBizError(await post(body, outsider.auth), BizCode.ACTIVITY_NOT_FOUND);
    const revoker = await grant(publisher.id, ['role-binding.delete.record']);
    await db.roleBinding.update({
      where: { id: revoker.id },
      data: { scopeType: 'GLOBAL', scopeOrgId: null },
    });
    await request(httpServer(app))
      .delete(`/api/admin/v1/role-bindings/${binding.id}`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expectBizError(await post(body), BizCode.FORBIDDEN);
    expectBizError(
      await post({ ...body, operationKey: key('qual_revoked_new') }),
      BizCode.FORBIDDEN,
    );
    expect(await db.auditLog.count({ where: { resourceId: id } })).toBe(effects);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(1);
    expect(
      await db.activityQualificationRuleSet.count({
        where: { activityId: id, statusCode: 'draft' },
      }),
    ).toBe(1);
  });

  it.each(['activity', 'session'] as const)(
    'confirmation coverage: hidden %s values change the hash but are still absent from the simple response',
    async (scope) => {
      const { id, draft, read } = await confirmationDraft();
      const preview = () =>
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${id} FOR UPDATE`;
          return app.get(ActivityPublishProposalV2Service).buildInitial(tx, id);
        });
      const before = await preview();
      // Synthetic persisted-state control, not a claim that this exercises a UI editing route.
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${id} FOR UPDATE`;
        if (scope === 'activity') {
          await tx.activity.update({ where: { id }, data: { archiveWaitingDays: 13 } });
        } else {
          const session = await tx.activitySession.findFirstOrThrow({ where: { activityId: id } });
          await tx.activitySession.update({
            where: { id: session.id },
            data: { evacuationPoint: '合成撤离点' },
          });
        }
      });
      const after = await preview();
      if (scope === 'activity') {
        expect(before.activity.archiveWaitingDays).not.toBe(13);
        expect(after.activity.archiveWaitingDays).toBe(13);
      } else {
        expect(before.sessions[0].evacuationPoint).not.toBe('合成撤离点');
        expect(after.sessions[0].evacuationPoint).toBe('合成撤离点');
      }
      const current = (await read()).body.data;
      expect(current.draftHash).not.toBe(draft.draftHash);
      expect({ ...current, draftHash: null }).toEqual({ ...draft, draftHash: null });
      expectBizError(
        await request(httpServer(app))
          .post(`${ROOT}/${id}/publish-reviews`)
          .set('Authorization', publisher.auth)
          .send({
            operationKey: key('hidden_stale'),
            confirmation: true,
            expectedDraftHash: draft.draftHash,
          }),
        BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
      );
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    },
  );

  it.each(['activity', 'session', 'position', 'form'] as const)(
    'simple whitelist: permits simple form editing and preserves hidden %s configuration for professional approval',
    async (kind) => {
      const { id, draft } = await confirmationDraft();
      const sessionId = draft.session.id;
      const positionId = draft.position.id;
      const managed = `/api/app/v1/my/managed-activities/${id}`;
      const preview = () =>
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${id} FOR UPDATE`;
          return app.get(ActivityPublishProposalV2Service).buildInitial(tx, id);
        });
      const before = await preview();
      const genderType = await db.dictType.upsert({
        where: { code: 'gender_requirement' },
        update: {},
        create: { code: 'gender_requirement', label: '合成资格字典' },
      });
      await db.dictItem.upsert({
        where: { typeId_code: { typeId: genderType.id, code: 'synthetic_requirement' } },
        update: {},
        create: { typeId: genderType.id, code: 'synthetic_requirement', label: '合成限定' },
      });
      let path = managed;
      let payload: Record<string, unknown>;
      if (kind === 'activity') {
        payload = {
          genderRequirementCode: 'synthetic_requirement',
          isPublicRegistration: !before.activity.isPublicRegistration,
          requiresInsurance: !before.activity.requiresInsurance,
          registrationModeCode: 'invitation_only',
          visibilityCode: 'invitation',
          defaultLocationRequired: true,
          defaultCheckInRadiusMeters: 250,
          archiveWaitingDays: 13,
          content: { format: 'markdown', body: '合成新增正文' },
          registrationSchema: { syntheticNote: { type: 'string' } },
          location: '深圳市合成路2号',
          locationLongitude: 120.25,
          locationLatitude: 30.25,
        };
      } else if (kind === 'session') {
        path += `/sessions/${sessionId}`;
        payload = {
          locationText: '合成另一集合地文字',
          meetingPoint: '合成集合点',
          executionPoint: '合成执行点',
          evacuationPoint: '合成撤离点',
          longitude: 120.25,
          latitude: 30.25,
          locationRequired: true,
          radiusMeters: 250,
          lateGraceMinutes: 12,
          earlyLeaveThresholdMinutes: 13,
          sortOrder: 9,
        };
      } else if (kind === 'position') {
        // A normal prerequisite for the position's real location policy, also hidden by simple GET.
        await request(httpServer(app))
          .patch(`${managed}/sessions/${sessionId}`)
          .set('Authorization', publisher.auth)
          .send({
            locationText: '深圳市合成路3号',
            longitude: 120.25,
            latitude: 30.25,
            locationRequired: true,
            radiusMeters: 300,
          })
          .expect(200);
        const actor = await db.user.findUniqueOrThrow({
          where: { id: publisher.id },
          select: { memberId: true },
        });
        path += `/sessions/${sessionId}/positions/${positionId}`;
        payload = {
          genderRequirementCode: 'synthetic_requirement',
          locationRequired: true,
          radiusMeters: 250,
          leaderMemberId: actor.memberId,
          description: '合成岗位职责',
          equipmentNotes: '合成必需装备',
          sortOrder: 9,
        };
      } else {
        path += '/registration-form';
        payload = {
          form: {
            fields: [
              {
                fieldCode: 'synthetic_note',
                typeCode: 'short_text',
                label: '合成必填说明',
                required: true,
                visibilityCode: 'self_only',
                exportable: false,
                sortOrder: 1,
                minLength: 1,
                maxLength: 100,
              },
            ],
          },
        };
      }
      const edit =
        kind === 'form' ? request(httpServer(app)).put(path) : request(httpServer(app)).patch(path);
      await edit.set('Authorization', publisher.auth).send(payload).expect(200);
      const simpleRead = await request(httpServer(app))
        .get(`${ROOT}/${id}/simple-draft`)
        .set('Authorization', publisher.auth);
      let newDraftHash: string | undefined;
      if (kind === 'form') {
        expect(simpleRead.status).toBe(200);
        const current = simpleRead.body.data;
        newDraftHash = current.draftHash;
        expect(newDraftHash).not.toBe(draft.draftHash);
        expect({ ...current, draftHash: null }).toEqual({ ...draft, draftHash: null });
      } else {
        expectBizError(simpleRead, BizCode.BAD_REQUEST);
      }
      const after = await preview();
      expect(hashCanonical(after)).not.toBe(hashCanonical(before));
      const project = (snapshot: typeof after): Record<string, unknown> =>
        kind === 'activity'
          ? { ...snapshot.activity }
          : kind === 'session'
            ? { ...snapshot.sessions[0] }
            : kind === 'position'
              ? { ...snapshot.sessions[0].positions[0] }
              : { registrationForm: snapshot.registrationForm };
      const oldFields = project(before),
        newFields = project(after);
      const changedFields = Object.keys(newFields).filter(
        (key) => JSON.stringify(newFields[key]) !== JSON.stringify(oldFields[key]),
      );
      expect(changedFields.length).toBeGreaterThan(0);
      if (kind !== 'form') {
        for (const [field, value] of Object.entries(payload)) {
          // Proposal decimals have their established canonical string representation.
          expect(newFields[field]).toEqual(
            ['longitude', 'latitude', 'locationLongitude', 'locationLatitude'].includes(field)
              ? String(value)
              : value,
          );
          expect(changedFields).toContain(field);
        }
      } else {
        expect(after.registrationForm?.definition.fields[0]).toMatchObject({
          fieldCode: 'synthetic_note',
          required: true,
        });
      }
      const body = {
        operationKey: key('hidden_http_submit'),
        confirmation: true,
        expectedDraftHash: draft.draftHash,
      };
      const post = (payload: object) =>
        request(httpServer(app))
          .post(`${ROOT}/${id}/publish-reviews`)
          .set('Authorization', publisher.auth)
          .send(payload);
      expectBizError(
        await post(body),
        kind === 'form' ? BizCode.ACTIVITY_SIMPLE_DRAFT_STALE : BizCode.BAD_REQUEST,
      );
      expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
      expect(await preview()).toEqual(after);
      const submitted =
        kind === 'form'
          ? await post({ ...body, expectedDraftHash: newDraftHash }).expect(200)
          : await request(httpServer(app))
              .post(`${managed}/publish-reviews`)
              .set('Authorization', publisher.auth)
              .send({ operationKey: body.operationKey, confirmation: true })
              .expect(200);
      const reviewId = submitted.body.data.id;
      const stored = await db.activityPublishReview.findUniqueOrThrow({ where: { id: reviewId } });
      expect(stored.snapshot).toEqual(JSON.parse(JSON.stringify(after)));
      await request(httpServer(app))
        .get(`/api/admin/v1/activity-publish-reviews/${reviewId}`)
        .set('Authorization', reviewer.auth)
        .expect(200);
      await request(httpServer(app))
        .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/approve`)
        .set('Authorization', reviewer.auth)
        .send({ operationKey: key('hidden_http_approve'), requiresInsuranceConfirmed: true })
        .expect(200);
      expect(
        (await db.activity.findUniqueOrThrow({ where: { id }, select: { statusCode: true } }))
          .statusCode,
      ).toBe('published');
      expect(
        (await db.activityPublishReview.findUniqueOrThrow({ where: { id: reviewId } })).status,
      ).toBe('approved');
      const applied =
        kind === 'activity'
          ? await db.activity.findUniqueOrThrow({ where: { id } })
          : kind === 'session'
            ? await db.activitySession.findUniqueOrThrow({ where: { id: sessionId } })
            : kind === 'position'
              ? await db.activitySessionPosition.findUniqueOrThrow({ where: { id: positionId } })
              : null;
      if (applied) {
        for (const [field, value] of Object.entries(payload)) {
          const actual = (applied as unknown as Record<string, unknown>)[field];
          expect(
            ['longitude', 'latitude', 'locationLongitude', 'locationLatitude'].includes(field)
              ? String(actual)
              : actual,
          ).toEqual(
            ['longitude', 'latitude', 'locationLongitude', 'locationLatitude'].includes(field)
              ? String(value)
              : value,
          );
        }
      } else {
        const form = await db.registrationFormVersion.findFirstOrThrow({
          where: { activityId: id, statusCode: 'active' },
          include: { fields: true },
        });
        expect(form.fields[0]).toMatchObject({ fieldCode: 'synthetic_note', required: true });
      }
      expect(changedFields).toHaveLength(
        kind === 'activity' ? 13 : kind === 'session' ? 11 : kind === 'position' ? 7 : 1,
      );
    },
  );

  it('simple whitelist: retains explicit normal template defaults and its governed form through approval', async () => {
    const source = await db.activityTemplate.findUniqueOrThrow({ where: { id: templateId } });
    const definition = JSON.parse(JSON.stringify(source.definitionJson));
    Object.assign(definition.activity, {
      isPublicRegistration: false,
      requiresInsurance: true,
      registrationModeCode: 'invitation_only',
      visibilityCode: 'invitation',
      defaultLocationRequired: false,
      defaultCheckInRadiusMeters: 250,
      archiveWaitingDays: 0,
    });
    Object.assign(definition.sessions[0], {
      lateGraceMinutes: 12,
      earlyLeaveThresholdMinutes: 13,
      sortOrder: 9,
    });
    Object.assign(definition.sessions[0].positions[0], {
      locationRequired: false,
      description: '模板固定职责',
      equipmentNotes: '模板固定装备',
      sortOrder: 8,
    });
    definition.registrationForm = {
      fields: [
        {
          fieldCode: 'travel_note',
          typeCode: 'short_text',
          label: '模板固定说明',
          required: false,
          visibilityCode: 'self_only',
          exportable: false,
          sortOrder: 0,
          governance: {
            purposeCode: 'transport_logistics',
            dataClassCode: 'ordinary',
            retentionPolicyCode: 'activity_lifecycle',
            maskingPolicyCode: 'none',
            prefillSourceCode: null,
          },
        },
      ],
    };
    const selected = await db.activityTemplate.create({
      data: {
        code: key('whitelist_template'),
        name: '合成固定默认模板',
        activityTypeCode: 'training',
        version: source.version + 1,
        familyId: source.familyId,
        statusCode: 'draft',
        schemaVersion: 5,
        definitionJson: definition,
        definitionHash: computeActivityTemplateDefinitionHash({ schemaVersion: 5, definition }),
        effectiveFrom: source.effectiveFrom,
      },
    });
    await db.activityTemplate.update({
      where: { id: selected.id },
      data: { statusCode: 'active' },
    });
    const { id, draft } = await confirmationDraft(publisher.auth, selected.id);
    const submitted = await request(httpServer(app))
      .post(`${ROOT}/${id}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send({
        operationKey: key('whitelist_normal'),
        confirmation: true,
        expectedDraftHash: draft.draftHash,
      })
      .expect(200);
    await request(httpServer(app))
      .post(`/api/admin/v1/activity-publish-reviews/${submitted.body.data.id}/approve`)
      .set('Authorization', reviewer.auth)
      .send({ operationKey: key('whitelist_normal_approve'), requiresInsuranceConfirmed: true })
      .expect(200);
    const row = await db.activity.findUniqueOrThrow({
      where: { id },
      include: { sessions: { include: { positions: true } } },
    });
    expect(row).toMatchObject({
      statusCode: 'published',
      isPublicRegistration: false,
      requiresInsurance: true,
      registrationModeCode: 'invitation_only',
      visibilityCode: 'invitation',
      defaultLocationRequired: false,
      defaultCheckInRadiusMeters: 250,
      archiveWaitingDays: 0,
    });
    expect(row.sessions[0]).toMatchObject({
      lateGraceMinutes: 12,
      earlyLeaveThresholdMinutes: 13,
      sortOrder: 9,
    });
    expect(row.sessions[0].positions[0]).toMatchObject({
      locationRequired: false,
      description: '模板固定职责',
      equipmentNotes: '模板固定装备',
      sortOrder: 8,
    });
    const form = await db.registrationFormVersion.findFirstOrThrow({
      where: { activityId: id, statusCode: 'active' },
      include: { fields: true },
    });
    expect(form.fields[0]).toMatchObject({
      fieldCode: 'travel_note',
      label: '模板固定说明',
      required: false,
      purposeCode: 'transport_logistics',
    });
  });

  it('simple whitelist: observes concurrent professional edit, rejects stale and then rejects refreshed unsupported configuration', async () => {
    const { id, draft, read } = await confirmationDraft();
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const changed = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const audit = app.get(ActivityDraftAuditRecorder);
    const original = audit.log.bind(audit);
    let blockerPid = 0;
    const spy = jest.spyOn(audit, 'log').mockImplementation(async (input) => {
      await original(input);
      if (input.activityId === id && input.operation === 'draft-session-update') {
        blockerPid = (
          await input.tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`
        )[0].pid;
        reached();
        await gate;
      }
    });
    const save = request(httpServer(app))
      .patch(`/api/app/v1/my/managed-activities/${id}/sessions/${draft.session.id}`)
      .set('Authorization', publisher.auth)
      .send({ evacuationPoint: '确认后新增撤离点' })
      .expect(200)
      .then((response) => response);
    let submit: Promise<request.Response> | undefined;
    try {
      let barrierTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          changed,
          save.then(() => {
            throw new Error('rule update did not reach its transaction barrier');
          }),
          new Promise<never>((_resolve, reject) => {
            barrierTimer = setTimeout(() => reject(new Error('rule barrier timeout')), 3000);
          }),
        ]);
      } finally {
        clearTimeout(barrierTimer);
      }
      submit = request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('qual_race'),
          confirmation: true,
          expectedDraftHash: draft.draftHash,
        })
        .then((response) => response);
      let waiterPid = 0;
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const rows = await db.$queryRaw<Array<{ pid: number }>>`
          SELECT pid FROM pg_stat_activity WHERE datname = current_database()
          AND wait_event_type = 'Lock' AND ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
        if (rows.length === 1) {
          waiterPid = rows[0].pid;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiterPid).toBeGreaterThan(0);
      expect(waiterPid).not.toBe(blockerPid);
    } finally {
      release();
      await Promise.allSettled([save, ...(submit ? [submit] : [])]);
      spy.mockRestore();
    }
    await save;
    expectBizError(await submit, BizCode.ACTIVITY_SIMPLE_DRAFT_STALE);
    const current = (await read()).body.data;
    expect({ ...current, draftHash: null }).toEqual({ ...draft, draftHash: null });
    expect(current.draftHash).not.toBe(draft.draftHash);
    expectBizError(
      await request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', publisher.auth)
        .send({
          operationKey: key('whitelist_race_retry'),
          confirmation: true,
          expectedDraftHash: current.draftHash,
        }),
      BizCode.ACTIVITY_SIMPLE_REVIEW_REQUIRES_PROFESSIONAL_FLOW,
    );
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(0);
    expect(
      (await db.activitySession.findUniqueOrThrow({ where: { id: draft.session.id } }))
        .evacuationPoint,
    ).toBe('确认后新增撤离点');
    expect(
      await db.auditLog.count({
        where: {
          resourceId: id,
          context: { path: ['extra', 'operation'], equals: 'publish-review-submit' },
        },
      }),
    ).toBe(0);
  });

  it('simple whitelist: pending review rejects form changes while preserving exact replay, with authorization still before replay', async () => {
    const actor = await user('confirm_owner');
    const binding = await grant(actor.id, [
      'activity.create.record',
      'activity.update.record',
      'activity.time-policy.read',
      'activity.time-policy.select',
      'activity.contribution-policy.read',
      'activity.contribution-policy.select',
    ]);
    const { id, draft } = await confirmationDraft(actor.auth);
    const body = {
      operationKey: key('qual_replay'),
      confirmation: true,
      expectedDraftHash: draft.draftHash,
    };
    const post = (payload: object, auth = actor.auth) =>
      request(httpServer(app))
        .post(`${ROOT}/${id}/publish-reviews`)
        .set('Authorization', auth)
        .send(payload);
    const first = await post(body).expect(200);
    expectBizError(
      await request(httpServer(app))
        .put(`/api/app/v1/my/managed-activities/${id}/registration-form`)
        .set('Authorization', actor.auth)
        .send({
          form: {
            fields: [
              {
                fieldCode: 'extra',
                typeCode: 'short_text',
                label: '新增字段',
                required: true,
                visibilityCode: 'self_only',
                exportable: false,
                sortOrder: 0,
              },
            ],
          },
        }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING,
    );
    const effects = await db.auditLog.count({ where: { resourceId: id } });
    expect((await post(body).expect(200)).body.data).toEqual(first.body.data);
    expectBizError(
      await post({ ...body, expectedDraftHash: '0'.repeat(64) }),
      BizCode.ACTIVITY_PUBLISH_REVIEW_OPERATION_KEY_CONFLICT,
    );
    expectBizError(
      await post({ ...body, operationKey: key('qual_new') }),
      BizCode.ACTIVITY_SIMPLE_DRAFT_STALE,
    );
    expectBizError(await post(body, outsider.auth), BizCode.ACTIVITY_NOT_FOUND);
    const revoker = await grant(publisher.id, ['role-binding.delete.record']);
    await db.roleBinding.update({
      where: { id: revoker.id },
      data: { scopeType: 'GLOBAL', scopeOrgId: null },
    });
    await request(httpServer(app))
      .delete(`/api/admin/v1/role-bindings/${binding.id}`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expectBizError(await post(body), BizCode.FORBIDDEN);
    expectBizError(
      await post({ ...body, operationKey: key('qual_revoked_new') }),
      BizCode.FORBIDDEN,
    );
    expect(await db.auditLog.count({ where: { resourceId: id } })).toBe(effects);
    expect(await db.activityPublishReview.count({ where: { activityId: id } })).toBe(1);
    expect(
      await db.registrationFormVersion.count({ where: { activityId: id, statusCode: 'draft' } }),
    ).toBe(0);
  });

  async function pendingReturnReview() {
    const created = await request(httpServer(app))
      .post(`${ROOT}/from-template`)
      .set('Authorization', publisher.auth)
      .send({
        operationKey: key('return_create'),
        templateVersionId: templateId,
        title: '合成退回授权复核',
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T03:00:00.000Z',
        location: '合成会场',
        places: selectedAddress('合成会场'),
        defaultPlaceVisibilityCode: 'staff',
        confirmedCapacity: 2,
        instance: {
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
      })
      .expect(201);
    const activityId = created.body.data.activityId as string;
    const submitted = await request(httpServer(app))
      .post(`${ROOT}/${activityId}/publish-reviews`)
      .set('Authorization', publisher.auth)
      .send({ operationKey: key('return_submit'), confirmation: true })
      .expect(200);
    expect(submitted.body.data.status).toBe('pending');
    return { activityId, reviewId: submitted.body.data.id as string };
  }

  async function returnOnlyActor() {
    const actor = await user('return_only');
    const binding = await grant(actor.id, ['activity-review.return.request']);
    // Initial RBAC fixture: the ordinary publisher may end a custom, non-system role binding.
    const revoker = await grant(publisher.id, ['role-binding.delete.record']);
    await db.roleBinding.update({
      where: { id: revoker.id },
      data: { scopeType: 'GLOBAL', scopeOrgId: null },
    });
    expect(
      await db.roleBinding.count({
        where: { principalId: actor.id, status: 'ACTIVE', deletedAt: null },
      }),
    ).toBe(1);
    return { ...actor, bindingId: binding.id };
  }

  async function returnEffects(activityId: string, reviewId: string) {
    return db.$queryRaw<Array<{ kind: string; xid: string }>>`
      SELECT 'review' AS kind, xmin::text AS xid FROM activity_publish_reviews WHERE id = ${reviewId}
      UNION ALL SELECT 'audit', xmin::text FROM audit_logs
        WHERE "resourceId" = ${activityId} AND context->'extra'->>'operation' = 'publish-review-return'
      UNION ALL SELECT 'outbox', xmin::text FROM notification_outbox_intents
        WHERE "aggregateType" = 'activity_publish_review' AND "aggregateId" = ${reviewId}`;
  }

  it('returns and replays with only the return permission, but rejects replay after normal revocation', async () => {
    const actor = await returnOnlyActor();
    const { activityId, reviewId } = await pendingReturnReview();
    const path = `/api/admin/v1/activity-publish-reviews/${reviewId}/return`;
    const body = { operationKey: key('return_once'), reviewNote: '合成退回说明' };
    const first = await request(httpServer(app))
      .post(path)
      .set('Authorization', actor.auth)
      .send(body)
      .expect(200);
    expect(first.body.data.status).toBe('returned');
    const effects = await returnEffects(activityId, reviewId);
    expect(effects.map((row) => row.kind).sort()).toEqual(['audit', 'outbox', 'review']);
    expect(new Set(effects.map((row) => row.xid)).size).toBe(1);
    const xid = effects[0].xid;
    expect(
      (
        await db.$queryRaw<Array<{ state: string }>>`SELECT pg_xact_status(${xid}::xid8) AS state`
      )[0].state,
    ).toBe('committed');
    const replay = await request(httpServer(app))
      .post(path)
      .set('Authorization', actor.auth)
      .send(body)
      .expect(200);
    expect(replay.body.data).toEqual(first.body.data);
    expect(await returnEffects(activityId, reviewId)).toEqual(effects);
    await request(httpServer(app))
      .delete(`/api/admin/v1/role-bindings/${actor.bindingId}`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expectBizError(
      await request(httpServer(app)).post(path).set('Authorization', actor.auth).send(body),
      BizCode.RBAC_FORBIDDEN,
    );
    expect(await returnEffects(activityId, reviewId)).toEqual(effects);
    evidence.returnOnlyReplay = { activityId, reviewId, xid, effects, revokedReplay: 'DENIED' };
  });

  it('rejects an already waiting return after normal revocation commits, with no return audit or outbox', async () => {
    const actor = await returnOnlyActor();
    const { activityId, reviewId } = await pendingReturnReview();
    const beforeEffects = await returnEffects(activityId, reviewId);
    expect(beforeEffects.map((row) => row.kind)).toEqual(['review']);
    let pending: Promise<request.Response> | undefined;
    let finished = false;
    let waiterPid = 0;
    let blockerPid = 0;
    let revocationXid = '';
    const times: Record<string, string> = {};
    try {
      await db.$transaction(async (tx) => {
        blockerPid = (await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`)[0]
          .pid;
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${activityId} FOR UPDATE`;
        times.rootLocked = new Date().toISOString();
        pending = request(httpServer(app))
          .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/return`)
          .set('Authorization', actor.auth)
          .send({ operationKey: key('return_waiting'), reviewNote: '合成锁等待后的撤权复核' })
          .then((response) => {
            finished = true;
            times.httpFinished = new Date().toISOString();
            return response;
          });
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const waiting = await db.$queryRaw<Array<{ pid: number }>>`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND backend_type = 'client backend'
              AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'
              AND ${blockerPid} = ANY(pg_blocking_pids(pid))
              AND query LIKE '%FROM "Activity"%FOR UPDATE%'`;
          if (waiting.length === 1) {
            waiterPid = waiting[0].pid;
            times.waitObserved = new Date().toISOString();
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(waiterPid).toBeGreaterThan(0);
        expect(finished).toBe(false);
        await request(httpServer(app))
          .delete(`/api/admin/v1/role-bindings/${actor.bindingId}`)
          .set('Authorization', publisher.auth)
          .expect(200);
        times.revocationFinished = new Date().toISOString();
        const binding = await db.$queryRaw<
          Array<{ status: string; deleted: boolean; xid: string }>
        >`
          SELECT status::text AS status, "deletedAt" IS NOT NULL AS deleted, xmin::text AS xid
          FROM role_bindings WHERE id = ${actor.bindingId}`;
        expect(binding[0]).toMatchObject({ status: 'ENDED', deleted: true });
        revocationXid = binding[0].xid;
        expect(
          (
            await db.$queryRaw<
              Array<{ state: string }>
            >`SELECT pg_xact_status(${revocationXid}::xid8) AS state`
          )[0].state,
        ).toBe('committed');
        expect(
          await db.roleBinding.count({
            where: { principalId: actor.id, status: 'ACTIVE', deletedAt: null },
          }),
        ).toBe(0);
        expectBizError(
          await request(httpServer(app))
            .post(`/api/admin/v1/activity-publish-reviews/${reviewId}/return`)
            .set('Authorization', actor.auth)
            .send({ operationKey: key('return_fresh'), reviewNote: '合成新请求立即拒绝' }),
          BizCode.RBAC_FORBIDDEN,
        );
        expect(finished).toBe(false);
        const stillWaiting = await db.$queryRaw<Array<{ waiting: boolean }>>`
          SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
            AND pid = ${waiterPid} AND wait_event_type = 'Lock'
            AND ${blockerPid} = ANY(pg_blocking_pids(pid))) AS waiting`;
        expect(stillWaiting[0].waiting).toBe(true);
        times.beforeRootRelease = new Date().toISOString();
      });
      times.rootReleased = new Date().toISOString();
    } finally {
      if (pending) await pending;
    }
    expect(pending).toBeDefined();
    expectBizError(await pending!, BizCode.RBAC_FORBIDDEN);
    expect(await returnEffects(activityId, reviewId)).toEqual(beforeEffects);
    expect(
      await db.activityPublishReview.findUniqueOrThrow({
        where: { id: reviewId },
        select: { status: true, reviewedByUserId: true, reviewOperationKey: true },
      }),
    ).toEqual({ status: 'pending', reviewedByUserId: null, reviewOperationKey: null });
    evidence.revokedWaitingReturn = {
      activityId,
      reviewId,
      blockerPid,
      waiterPid,
      revocationXid,
      times,
      outcome: 'DENIED_WITH_NO_RETURN_WRITES',
    };
  });

  it('shares the mobile draft and desktop-edited registration form on the same Activity', async () => {
    await grant(publisher.id, ['activity.create.record', 'activity.update.record']);
    const server = httpServer(app);
    const mobile = '/api/app/v1/my/managed-activities';
    const count = await db.activity.count();
    const draft = {
      title: '合成跨夜共享草稿',
      activityTypeCode: 'training',
      allocationModeCode: 'lottery',
      organizationId,
      startAt: '2099-10-01T15:30:00.000Z',
      endAt: '2099-10-01T18:30:00.000Z',
      registrationDeadline: '2099-10-01T15:30:00.000Z',
      location: '合成地点',
      locationLongitude: 114.06,
      locationLatitude: 22.55,
      description: '活动说明',
      registrationNotes: '报名说明',
      content: { format: 'markdown', body: '**详情正文**' },
      capacity: null,
      registrationModeCode: 'invitation_only',
      visibilityCode: 'internal',
      requiresInsurance: false,
      defaultLocationRequired: false,
    };
    const created = await request(server)
      .post(mobile)
      .set('Authorization', publisher.auth)
      .send(draft)
      .expect(201);
    const activityId = created.body.data.activity.id as string;
    expect(await db.activity.count()).toBe(count + 1);
    expect(await db.activity.findUnique({ where: { id: activityId } })).toMatchObject({
      title: draft.title,
      content: draft.content,
      description: draft.description,
      registrationNotes: draft.registrationNotes,
      registrationDeadline: new Date(draft.startAt),
      capacity: null,
      statusCode: 'draft',
    });

    const adminForm = `${ROOT}/${activityId}/registration-form`;
    const form = {
      fields: [
        {
          fieldCode: 'prepared',
          typeCode: 'short_text',
          label: '准备说明',
          required: true,
          visibilityCode: 'self_only',
          exportable: false,
          sortOrder: 1,
        },
      ],
    };
    const put = await request(server)
      .put(adminForm)
      .set('Authorization', publisher.auth)
      .send({ form })
      .expect(200);
    const read = await request(server)
      .get(`${mobile}/${activityId}/registration-form`)
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(read.body.data).toEqual(put.body.data);
    expect(await db.registrationFormVersion.count({ where: { activityId } })).toBe(1);
    const refused = await request(server).get(adminForm).set('Authorization', outsider.auth);
    expect([403, 404]).toContain(refused.status);
    expect(await db.activity.count()).toBe(count + 1);
  });

  it('creates a cross-midnight desktop template draft and projects the selected place onto its session', async () => {
    await grant(publisher.id, ['activity.create.record', 'activity.update.record']);
    const server = httpServer(app);
    const startAt = '2099-10-01T15:30:00.000Z';
    const endAt = '2099-10-02T02:30:00.000Z';
    const location = '合成地图集合点';
    const draft = {
      operationKey: key('create_multiday'),
      templateVersionId: templateId,
      title: '合成跨天模板草稿',
      organizationId,
      startAt,
      endAt,
      location,
      defaultPlaceVisibilityCode: 'staff',
      confirmedCapacity: 2,
      instance: {
        registrationDeadline: startAt,
        defaultLocationRequired: true,
        defaultCheckInRadiusMeters: 120,
      },
      places: [
        {
          roleCode: 'primary',
          visibilityCode: 'staff',
          inline: {
            name: location,
            addressText: location,
            coordinate: {
              longitude: 116.4102445,
              latitude: 39.9164043,
              coordinateSystemCode: 'gcj02',
            },
            checkInEligible: true,
          },
        },
      ],
    };
    const beforeInvalid = await db.activity.count();
    expectBizError(
      await request(server)
        .post(`${ROOT}/from-template`)
        .set('Authorization', publisher.auth)
        .send({ ...draft, places: undefined, operationKey: key('create_without_point') }),
      BizCode.ACTIVITY_MAP_LOCATION_INVALID,
    );
    expect(await db.activity.count()).toBe(beforeInvalid);

    const created = await request(server)
      .post(`${ROOT}/from-template`)
      .set('Authorization', publisher.auth)
      .send(draft)
      .expect(201);
    const activityId = created.body.data.activityId as string;
    const activity = await db.activity.findUniqueOrThrow({ where: { id: activityId } });
    const session = await db.activitySession.findFirstOrThrow({ where: { activityId } });
    expect(activity.locationLongitude?.toFixed(7)).toBe('116.4040000');
    expect(activity.locationLatitude?.toFixed(7)).toBe('39.9150000');
    expect(activity.registrationDeadline?.toISOString()).toBe(startAt);
    expect(session.longitude?.toFixed(7)).toBe('116.4040000');
    expect(session.latitude?.toFixed(7)).toBe('39.9150000');
    expect(session.endAt.toISOString()).toBe(endAt);
    expect(session.locationRequired).toBe(true);
    expect(session.radiusMeters).toBe(120);

    await request(server)
      .patch(`${ROOT}/${activityId}`)
      .set('Authorization', publisher.auth)
      .send({ location: '合成活动地址文字更正' })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe(BizCode.ACTIVITY_MAP_LOCATION_INVALID.code));
    const rootPlace = () =>
      db.activityPlace.findFirstOrThrow({
        where: { activityId, sessionId: null, roleCode: 'primary' },
      });
    const addressEdited = await rootPlace();
    expect(addressEdited.addressText).toBe(location);
    expect(addressEdited.longitude?.toFixed(7)).toBe('116.4102445');
    expect(addressEdited.coordinateSystemCode).toBe('gcj02');

    await request(server)
      .patch(`${ROOT}/${activityId}`)
      .set('Authorization', publisher.auth)
      .send({ location: '合成新图钉地址', locationLongitude: 116.401, locationLatitude: 39.914 })
      .expect(200);
    const selected = await rootPlace();
    expect(selected.addressText).toBe('合成新图钉地址');
    expect(selected.longitude?.toFixed(7)).toBe('116.4010000');
    expect(selected.latitude?.toFixed(7)).toBe('39.9140000');
    expect(selected.coordinateSystemCode).toBe('wgs84');
    const retainedSession = await db.activitySession.findUniqueOrThrow({
      where: { id: session.id },
    });
    expect(retainedSession.longitude?.toFixed(7)).toBe('116.4040000');
    expect(retainedSession.latitude?.toFixed(7)).toBe('39.9150000');
  });
  it('scopes saved map places to the creator across clients and never mutates a draft snapshot on removal', async () => {
    await grant(publisher.id, ['activity.create.record', 'activity.update.record']);
    const server = httpServer(app);
    const personal = '/api/admin/v1/my/activity-place-presets';
    const phone = '/api/app/v1/my/activity-place-presets';
    const point = {
      addressText: '深圳市福田区合成路1号',
      longitude: 114.121,
      latitude: 22.55,
      instruction: '北门停车场',
    };
    await request(server)
      .post(personal)
      .set('Authorization', publisher.auth)
      .send({ addressText: point.addressText })
      .expect(400);
    await request(server)
      .post(phone)
      .set('Authorization', publisher.auth)
      .send({ ...point, longitude: 0, latitude: 0 })
      .expect(400);
    const saved = await request(server)
      .post(personal)
      .set('Authorization', publisher.auth)
      .send(point)
      .expect(200);
    const id = saved.body.data.id as string;
    const list = async (auth: string) =>
      (await request(server).get(phone).set('Authorization', auth).expect(200)).body.data;
    expect(await list(publisher.auth)).toContainEqual({ ...point, id });
    expect(await list(outsider.auth)).not.toContainEqual(expect.objectContaining({ id }));
    await request(server)
      .delete(personal + '/' + id)
      .set('Authorization', outsider.auth)
      .expect(200);
    const draft = (user: string, placeId: string) =>
      request(server)
        .post(ROOT + '/from-template')
        .set('Authorization', user)
        .send({
          operationKey: key('personal_place'),
          templateVersionId: templateId,
          organizationId,
          title: '常用地点',
          startAt: '2099-10-01T08:00:00.000Z',
          endAt: '2099-10-01T10:00:00.000Z',
          location: point.addressText,
          confirmedCapacity: 2,
          defaultPlaceVisibilityCode: 'staff',
          places: [{ roleCode: 'primary', visibilityCode: 'staff', presetId: placeId }],
        });
    const other = await request(server)
      .post(phone)
      .set('Authorization', outsider.auth)
      .send(point)
      .expect(200);
    await draft(publisher.auth, other.body.data.id as string).expect(400);
    const result = await draft(publisher.auth, id).expect(201);
    const activityId = result.body.data.activityId as string;
    await request(server)
      .delete(phone + '/' + id)
      .set('Authorization', publisher.auth)
      .expect(200);
    expect(await list(publisher.auth)).not.toContainEqual(expect.objectContaining({ id }));
    await draft(publisher.auth, id).expect(400);
    expect(await db.activity.findUniqueOrThrow({ where: { id: activityId } })).toMatchObject({
      location: point.addressText,
      locationSupplement: point.instruction,
      isOnline: false,
    });
    const slots = await db.activitySession.findMany({ where: { activityId } });
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({
      locationText: point.addressText,
      locationSupplement: point.instruction,
    });
    expect(slots[0].longitude?.toNumber()).toBe(point.longitude);
    expect(slots[0].latitude?.toNumber()).toBe(point.latitude);
  });

  it('PUB68 手机模板区分非正式队员与部门拒绝，重放不返原稿', async () => {
    const owner = await user('mode_grade');
    const binding = await grant(owner.id, ['activity.create.record']);
    await db.roleBinding.update({
      where: { id: binding.id },
      data: { scopeType: 'GLOBAL', scopeOrgId: null },
    });
    const body = {
      title: '权限收回前的模板草稿',
      templateVersionId: await simpleTemplateVersion(1, 950),
      organizationId,
      startAt: '2099-09-01T00:00:00.000Z',
      endAt: '2099-09-01T02:00:00.000Z',
      location: '线上活动',
      isOnline: true,
      useActivityLocationForUnmappedSessions: true,
      confirmedCapacity: 2,
      defaultPlaceVisibilityCode: 'command',
    };
    const send = (operationKey: string) =>
      request(httpServer(app))
        .post('/api/app/v1/my/managed-activities/from-template')
        .set('Authorization', owner.auth)
        .send({ ...body, operationKey });
    const original = key('grade_original');
    const id = (await send(original).expect(201)).body.data.activity.activityId as string;
    const counts = () =>
      Promise.all([
        db.activity.count(),
        db.activityCreationCommandReceipt.count(),
        db.activitySession.count(),
        db.activitySessionPosition.count(),
        db.activityPlace.count(),
      ]);
    const before = await counts();
    const where = { id: owner.memberId };
    const org = { id: organizationId };
    try {
      await db.member.update({ where, data: { gradeCode: 'reserve' } });
      for (const code of [20019, 20020]) {
        if (code === 20020) {
          await db.member.update({ where, data: { gradeCode: 'level-3' } });
          await db.organization.update({ where: org, data: { activityInitiationMode: 'B' } });
        }
        for (const op of [original, key('grade_new')]) {
          const res = await send(op).expect(403);
          expect(res.body).toEqual({
            code,
            message: code === 20019 ? '只有正式队员可以发起活动' : '无权为该组织发起活动',
            data: null,
          });
          for (const secret of [id, body.title, op])
            expect(JSON.stringify(res.body)).not.toContain(secret);
          expect(await counts()).toEqual(before);
        }
      }
      const publish = await grant(owner.id, ['activity.publish.record']);
      await db.activityTemplate.update({
        where: { id: body.templateVersionId },
        data: { statusCode: 'retired' },
      });
      expect((await send(original).expect(201)).body.data.activity.activityId).toBe(id);
      await db.roleBinding.update({ where: { id: publish.id }, data: { status: 'SUSPENDED' } });
      const revoked = await send(original).expect(403);
      expectBizError(revoked, BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
      expect(JSON.stringify(revoked.body)).not.toContain(id);
      expect(JSON.stringify(revoked.body)).not.toContain(body.title);
      expect(await counts()).toEqual(before);
    } finally {
      await db.member.update({ where, data: { gradeCode: 'level-3' } });
      await db.organization.update({ where: org, data: { activityInitiationMode: null } });
    }
  });

  it.each(['mobile', 'simple-direct', 'from-template'] as const)(
    'PUB68 %s 切 B 后可保存本人旧稿，新建与重放须有本组织发布权',
    async (route) => {
      const owner = await user('mode_save');
      const mobile = route === 'mobile';
      if (!mobile) await grant(owner.id, ['activity.create.record']);
      const server = httpServer(app);
      const url = mobile ? '/api/app/v1/my/managed-activities' : ROOT + '/' + route;
      const fields = {
        organizationId,
        startAt: '2099-09-01T00:00:00.000Z',
        endAt: '2099-09-01T02:00:00.000Z',
        location: '合成会场',
      };
      const simple = {
        ...fields,
        places: selectedAddress(fields.location),
        instance: {
          capacity: 2,
          registrationDeadline: null,
          description: null,
          registrationNotes: null,
        },
      };
      const body = mobile
        ? {
            ...fields,
            activityTypeCode: 'training',
            locationLongitude: selectedPoint.longitude,
            locationLatitude: selectedPoint.latitude,
            allocationModeCode: 'first_come',
          }
        : {
            ...simple,
            defaultPlaceVisibilityCode: 'staff',
            ...(route === 'simple-direct'
              ? { activityTypeCode: 'training' }
              : { templateVersionId: await simpleTemplateVersion(3, 960), confirmedCapacity: 2 }),
          };
      const title = '切换前的本人草稿';
      const savedTitle = '切换后保存的本人草稿';
      const send = (operationKey: string) =>
        request(server)
          .post(url)
          .set('Authorization', owner.auth)
          .send({ ...body, title, operationKey });
      const create = async (op: string): Promise<string> => {
        const data = (await send(op).expect(201)).body.data;
        const id = mobile ? data.activity.id : data.activityId;
        expect(id).toEqual(expect.any(String));
        return id;
      };
      const counts = () =>
        Promise.all([
          db.activity.count(),
          db.activitySession.count(),
          db.activitySessionPosition.count(),
          db.activityPlace.count(),
          db.activityCreationCommandReceipt.count(),
        ]);
      const old = key('old');
      const fresh = key('fresh');
      const id = await create(old);
      const where = { id: organizationId };
      const deny = async (op: string, draftId: string) => {
        const res = await send(op).expect(403);
        expect(res.body).toEqual({ code: 20020, message: '无权为该组织发起活动', data: null });
        for (const value of [draftId, title, savedTitle, op])
          expect(JSON.stringify(res.body)).not.toContain(value);
      };
      try {
        await db.organization.update({ where, data: { activityInitiationMode: 'B' } });
        const path = mobile ? url + '/' + id : ROOT + '/' + id + '/simple-draft';
        const read = async () =>
          (await request(server).get(path).set('Authorization', owner.auth).expect(200)).body.data;
        const draft = await read();
        if (mobile) {
          await request(server)
            .patch(path)
            .set('Authorization', owner.auth)
            .send({ title: savedTitle, expectedUpdatedAt: draft.activity.updatedAt })
            .expect(200);
        } else {
          await request(server)
            .put(path)
            .set('Authorization', owner.auth)
            .send({ ...simple, title: savedTitle, expectedDraftHash: draft.draftHash })
            .expect(200);
        }
        const saved = await read();
        expect(mobile ? saved.activity.title : saved.title).toBe(savedTitle);
        const before = await counts();
        await deny(old, id);
        await deny(fresh, id);
        expect(await counts()).toEqual(before);
        const publish = await grant(owner.id, ['activity.publish.record']);
        const created = await create(fresh);
        expect(created).not.toBe(id);
        const row = () => db.activity.findUniqueOrThrow({ where: { id: created } });
        const original = await row();
        expect(original).toMatchObject({
          organizationId,
          initiatorMemberId: owner.memberId,
          statusCode: 'draft',
          title,
        });
        const after = await counts();
        expect(after[0]).toBe(before[0] + 1);
        if (route === 'from-template') {
          expect(after[4]).toBe(before[4]);
          expect(original.createFromTemplateOperationKey).toBe(fresh);
          expect(original.createFromTemplateRequestHash).toMatch(/^[a-f0-9]{64}$/);
        } else {
          expect(after[4]).toBe(before[4] + 1);
          expect(
            await db.activityCreationCommandReceipt.findUniqueOrThrow({
              where: { activityId: created },
            }),
          ).toMatchObject({ actorUserId: owner.id, operationKey: fresh });
        }
        expect(await create(fresh)).toBe(created);
        await db.roleBinding.update({ where: { id: publish.id }, data: { status: 'SUSPENDED' } });
        await deny(fresh, created);
        await deny(key('revoked'), created);
        expect(await counts()).toEqual(after);
        expect(await row()).toEqual(original);
        expect(await db.activity.findUniqueOrThrow({ where: { id } })).toMatchObject({
          title: savedTitle,
          initiatorMemberId: owner.memberId,
          statusCode: 'draft',
        });
      } finally {
        await db.organization.update({ where, data: { activityInitiationMode: null } });
      }
    },
  );

  it.each([1, 2, 3, 4, 5] as const)('mobile V%s initiation and replay', checkMobileMode);

  async function checkMobileMode(schemaVersion: 1 | 2 | 3 | 4 | 5) {
    const owner = await user('mobile_mode');
    const codes = ['activity.create.record'];
    if (schemaVersion >= 4) codes.push('activity.time-policy.select');
    if (schemaVersion === 5) codes.push('activity.contribution-policy.select');
    const creation = await grant(owner.id, codes);
    await db.roleBinding.update({
      where: { id: creation.id },
      data: { scopeType: 'GLOBAL', scopeOrgId: null },
    });
    const where = { id: organizationId };
    const home = await db.organization.findUniqueOrThrow({ where });
    const other = await db.organization.create({
      data: { name: '模板异部门', nodeTypeCode: 'team', parentId: home.parentId },
    });
    await db.organizationClosure.createMany({
      data: [
        { ancestorId: other.id, descendantId: other.id, depth: 0 },
        { ancestorId: home.parentId!, descendantId: other.id, depth: 1 },
      ],
    });
    const body = {
      title: '手机模板发起',
      templateVersionId: await simpleTemplateVersion(schemaVersion, 800),
      startAt: '2099-09-01T00:00:00.000Z',
      endAt: '2099-09-01T02:00:00.000Z',
      location: '线上活动',
      isOnline: true,
      useActivityLocationForUnmappedSessions: true,
      confirmedCapacity: 2,
      defaultPlaceVisibilityCode: 'command',
    };
    const send = (operationKey: string, target = organizationId) =>
      request(httpServer(app))
        .post('/api/app/v1/my/managed-activities/from-template')
        .set('Authorization', owner.auth)
        .send({ ...body, operationKey, organizationId: target });
    const counts = () =>
      Promise.all([
        db.activity.count(),
        db.activitySession.count(),
        db.activitySessionPosition.count(),
        db.activityPlace.count(),
        db.activityCreationCommandReceipt.count(),
      ]);
    const denied = BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN;
    const a = key('mobile_a');
    const b = key('mobile_b');
    try {
      await db.organization.update({
        where,
        data: { activityInitiationMode: schemaVersion === 3 ? 'A' : null },
      });
      const first = (await send(a).expect(201)).body.data;
      expect(first.replayed).toBe(false);
      expect(first.activity.createdStatusCode).toBe('draft');
      const before = await counts();
      expect((await send(a).expect(201)).body.data).toEqual({ ...first, replayed: true });
      expectBizError(await send(key('other'), other.id), denied);
      await db.organization.update({ where, data: { activityInitiationMode: 'B' } });
      const blocked = await send(a);
      expectBizError(blocked, denied);
      expect(JSON.stringify(blocked.body)).not.toContain(first.activity.activityId);
      expectBizError(await send(b), denied);
      expect(await counts()).toEqual(before);

      const publish = await grant(owner.id, ['activity.publish.record']);
      await db.organization.update({ where, data: { activityInitiationMode: 'A' } });
      const authorized = key('authorized_a');
      const created = (await send(authorized).expect(201)).body.data;
      expect(created.activity.createdStatusCode).toBe('draft');
      expect((await send(authorized).expect(201)).body.data.replayed).toBe(true);
      await db.organization.update({ where, data: { activityInitiationMode: 'B' } });
      const prior = await counts();
      const second = (await send(b).expect(201)).body.data;
      const id = second.activity.activityId as string;
      expect(second.replayed).toBe(false);
      expect(id).not.toBe(first.activity.activityId);
      expect(await db.activity.findUniqueOrThrow({ where: { id } })).toMatchObject({
        organizationId,
        initiatorMemberId: owner.memberId,
        statusCode: 'draft',
      });
      const saved = await counts();
      expect(saved[0]).toBe(prior[0] + 1);
      expectBizError(await send(key('foreign'), other.id), denied);
      expect((await send(b).expect(201)).body.data).toEqual({ ...second, replayed: true });
      const revoked = await duringCreationWait(
        db,
        { activityId: id },
        () => send(b),
        async (tx) => {
          await tx.roleBinding.update({
            where: { id: publish.id },
            data: { status: 'SUSPENDED' },
          });
        },
      );
      expectBizError(revoked, denied);
      expect(JSON.stringify(revoked.body)).not.toContain(id);
      expectBizError(await send(b), denied);
      expectBizError(await send(key('revoked')), denied);
      expect(await counts()).toEqual(saved);
    } finally {
      await db.organization.update({ where, data: { activityInitiationMode: null } });
    }
  }
});
