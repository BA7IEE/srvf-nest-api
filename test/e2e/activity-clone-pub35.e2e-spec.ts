import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { MemberStatus, Role } from '@prisma/client';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import appConfig from '../../src/config/app.config';
import { ActivityAuditRecorder } from '../../src/modules/activities/activity-audit-recorder';
import { ActivityMarkdownImageCopyService } from '../../src/modules/attachments/activity-markdown-image-copy.service';
import { PrismaService } from '../../src/database/prisma.service';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { duringCreationWait } from '../helpers/activity-creation-wait';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

describe('发布 35 从旧活动另选日期', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let organizationId: string;
  let sequence = 0;
  const activityTypeCode = 'pub35-training';
  const attendanceRoleCode = 'pub35-member';
  const PAST_START = new Date('2020-03-01T02:00:00.000Z');
  const PAST_END = new Date('2020-03-01T05:00:00.000Z');

  beforeAll(async () => {
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const [db] = await prisma.$queryRaw<{ major: number }[]>`
      SELECT current_setting('server_version_num')::int / 10000 AS major
    `;
    expect(db.major).toBe(16);
    await resetDb(app);
    await seedActivityResponsibilitySystemRoles(app);

    const root = await prisma.organization.create({
      data: { name: 'Pub35 Root', nodeTypeCode: 'pub35-root' },
      select: { id: true },
    });
    const organization = await prisma.organization.create({
      data: {
        name: 'Pub35 Team',
        nodeTypeCode: 'pub35-team',
        parentId: root.id,
      },
      select: { id: true },
    });
    organizationId = organization.id;
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: root.id, descendantId: root.id, depth: 0 },
        { ancestorId: root.id, descendantId: organization.id, depth: 1 },
        { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
      ],
    });

    const activityType = await prisma.dictType.create({
      data: { code: 'activity_type', label: '活动类型' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: activityType.id, code: activityTypeCode, label: '合成训练' },
    });
    const attendanceRole = await prisma.dictType.create({
      data: { code: 'attendance_role', label: '考勤角色' },
      select: { id: true },
    });
    await prisma.dictItem.create({
      data: { typeId: attendanceRole.id, code: attendanceRoleCode, label: '合成队员' },
    });
  });

  afterAll(async () => {
    await app.close();
    delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
  });

  async function createMember(label: string, role: Role = Role.USER) {
    sequence += 1;
    const member = await prisma.member.create({
      data: {
        memberNo: `pub35-${label}-${sequence}`,
        ...memberIdentityData(`Pub35 ${label} ${sequence}`),
        gradeCode: 'level-3',
        status: MemberStatus.ACTIVE,
      },
      select: { id: true },
    });
    const user = await createTestUser(app, {
      username: `pub35-${label.slice(0, 16)}-${sequence}`,
      role,
    });
    await prisma.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await prisma.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId },
    });
    return {
      memberId: member.id,
      userId: user.id,
      auth: (await loginAs(app, user.username)).authHeader,
    };
  }

  async function assignOwner(
    activityId: string,
    actor: Awaited<ReturnType<typeof createMember>>,
  ): Promise<void> {
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: actor.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: actor.userId,
        source: 'publish',
      },
    });
  }

  const managedPath = (activityId: string, action: string) =>
    `/api/app/v1/my/managed-activities/${activityId}/${action}`;

  const cloneImageBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/3k0AAAAASUVORK5CYII=',
    'base64',
  );

  async function uploadCloneFixtureImage(activityId: string, actorAuth: string, name: string) {
    await prisma.attachmentTypeConfig.upsert({
      where: { code: 'activity' },
      update: {},
      create: {
        code: 'activity',
        displayName: '活动图片',
        ownerTable: 'activity',
        defaultMimeWhitelist: ['image/png'],
        defaultMaxSizeBytes: 1048576,
      },
    });
    const offer = await request(httpServer(app))
      .post(managedPath(activityId, 'image-upload-url'))
      .set('Authorization', actorAuth)
      .send({ originalName: name, mime: 'image/png', sizeBytes: cloneImageBytes.length });
    expect([offer.status, offer.body.code]).toEqual([200, 0]);
    const data = offer.body.data as { key: string; uploadToken: string };
    const localRoot = app.get<{ storage: { localRoot: string } }>(appConfig.KEY).storage.localRoot;
    const location = resolve(localRoot, data.key);
    await mkdir(dirname(location), { recursive: true });
    await writeFile(location, cloneImageBytes);
    const confirmed = await request(httpServer(app))
      .post(managedPath(activityId, 'image-confirm-upload'))
      .set('Authorization', actorAuth)
      .send({ uploadToken: data.uploadToken });
    expect([confirmed.status, confirmed.body.code]).toEqual([200, 0]);
    return { id: confirmed.body.data.id as string, key: data.key, location };
  }

  async function sourceWithImage(label: string) {
    const owner = await createMember(label);
    const source = await prisma.activity.create({
      data: {
        title: label,
        organizationId,
        activityTypeCode,
        statusCode: 'draft',
        initiatorMemberId: owner.memberId,
        startAt: PAST_START,
        endAt: PAST_END,
        registrationDeadline: new Date('2020-02-29T00:00:00Z'),
        location: '合成集合点',
        locationLongitude: 114.06,
        locationLatitude: 22.55,
        capacity: 20,
        registrationModeCode: 'invitation_only',
        visibilityCode: 'invitation',
        isPublicRegistration: false,
      },
    });
    const image = await uploadCloneFixtureImage(source.id, owner.auth, 'fixture.png');
    const body = `![图片](attachment:${image.id})`;
    const old = await prisma.activity.update({
      where: { id: source.id },
      data: {
        content: { format: 'markdown', body },
        coverAttachmentId: image.id,
        coverImageKey: image.key,
        galleryAttachmentIds: [image.id],
        galleryImageKeys: [image.key],
        statusCode: 'published',
        publishedAt: new Date('2020-02-01T00:00:00Z'),
      },
    });
    await assignOwner(source.id, owner);
    const session = await prisma.activitySession.create({
      data: {
        activityId: source.id,
        code: 'morning',
        name: '上午',
        startAt: PAST_START,
        endAt: PAST_END,
        locationText: old.location,
        longitude: old.locationLongitude,
        latitude: old.locationLatitude,
        checkInOpenAt: new Date('2020-03-01T01:00:00Z'),
        checkInCloseAt: new Date('2020-03-01T03:00:00Z'),
        checkOutOpenAt: new Date('2020-03-01T04:00:00Z'),
        checkOutCloseAt: new Date('2020-03-01T06:00:00Z'),
        locationRequired: false,
        locationPolicySourceCode: 'session',
        statusCode: 'scheduled',
      },
    });
    await prisma.activitySessionPosition.create({
      data: {
        activityId: source.id,
        sessionId: session.id,
        name: '队员',
        code: 'member',
        attendanceRoleCode,
        startAt: PAST_START,
        endAt: PAST_END,
        leaderMemberId: owner.memberId,
        capacity: 4,
      },
    });
    const copy = (operationKey: string, newDate = '2099-07-03') =>
      request(httpServer(app))
        .post(managedPath(source.id, 'clone'))
        .set('Authorization', owner.auth)
        .send({ operationKey, newDate });
    return { owner, source: old, session, image, copy };
  }

  async function history(activityId: string) {
    const where = { activityId };
    return Promise.all([
      prisma.activityRegistration.count({ where }),
      prisma.activityInvitation.count({ where }),
      prisma.attendanceQrCredential.count({ where }),
      prisma.attendancePunchEvent.count({ where }),
      prisma.attendanceSettlementRun.count({ where }),
      prisma.activityPublishReview.count({ where }),
      prisma.activityResponsibilityAssignment.count({ where }),
      prisma.notificationOutboxIntent.count({
        where: { aggregateType: 'activity', aggregateId: activityId },
      }),
    ]);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('同键并发只创建一个本人草稿，图片独立，历史和旧活动不动', async () => {
    const { source, session, owner, image, copy } = await sourceWithImage('renew');
    // ---- 报名 ----
    const registration = await prisma.activityRegistration.create({
      data: { activityId: source.id, memberId: owner.memberId, statusCode: 'approved' },
      select: { id: true },
    });
    // ---- 邀请 ----
    await prisma.activityInvitation.create({
      data: {
        activityId: source.id,
        memberId: owner.memberId,
        statusCode: 'pending',
        expiresAt: new Date('2099-12-31T00:00:00.000Z'),
      },
    });
    // ---- 二维码 ----
    await prisma.attendanceQrCredential.create({
      data: {
        activityId: source.id,
        sessionId: session.id,
        actionCode: 'check_in',
        credentialVersion: 1,
        statusCode: 'active',
        tokenDigest: 'pub35-token-digest',
        signingKeyVersion: 1,
        validFrom: PAST_START,
        validUntil: PAST_END,
        issuedAt: PAST_START,
      },
    });
    // ---- 打卡(身份 + 打卡事件)----
    const identity = await prisma.activityParticipationIdentity.create({
      data: {
        activityId: source.id,
        sessionId: session.id,
        registrationId: registration.id,
        memberId: owner.memberId,
        currentStatusCode: 'pass',
        populationIncluded: true,
      },
      select: { id: true },
    });
    await prisma.attendancePunchEvent.create({
      data: {
        activityId: source.id,
        sessionId: session.id,
        participationIdentityId: identity.id,
        memberId: owner.memberId,
        eventTypeCode: 'check_in',
        sourceCode: 'self_qr',
        occurredAt: PAST_START,
        receivedAt: PAST_START,
        operatorUserId: owner.userId,
        eventKey: 'pub35-in',
        requestHash: 'pub35-in-hash',
        evidenceRevision: 0,
      },
    });
    const seal = await prisma.evidenceSeal.create({
      data: {
        activityId: source.id,
        sealRevision: 1,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        allWindowsClosedAt: PAST_END,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: 1,
        populationCountBySession: {},
        contentHash: 'pub35-seal-hash',
        statusCode: 'active',
        sealedByUserId: owner.userId,
        sealedAt: PAST_END,
      },
      select: { id: true },
    });
    const run = await prisma.attendanceSettlementRun.create({
      data: {
        activityId: source.id,
        statusCode: 'closed',
        currentDraftVersion: 1,
        currentSubmittedVersion: 1,
      },
      select: { id: true },
    });
    const version = await prisma.attendanceSettlementVersion.create({
      data: {
        settlementRunId: run.id,
        version: 1,
        evidenceSealId: seal.id,
        evidenceRevision: 0,
        populationRevision: 0,
        workflowRevision: 0,
        contentHash: 'pub35-content-hash',
        personCount: 1,
        sessionParticipationCount: 1,
        serviceSegmentCount: 1,
        createdByUserId: owner.userId,
        submittedAt: PAST_END,
        statusCode: 'approved',
        operationKey: 'pub35-submit-key',
        requestHash: 'pub35-submit-hash',
      },
      select: { id: true },
    });
    await prisma.participantSettlementResultRevision.create({
      data: {
        settlementVersionId: version.id,
        participationIdentityId: identity.id,
        revision: 0,
        resultCode: 'present',
        lateFlag: true,
        earlyLeaveFlag: true,
        recognizedServiceHours: 2,
        recognizedContributionPoints: 1,
        calculatedServiceHours: 2,
        calculatedContributionPoints: 1,
        statusCode: 'committed',
      },
      select: { id: true },
    });
    const performance = (activityId: string) =>
      prisma.participantSettlementResultRevision.findMany({
        where: { identity: { activityId } },
      });
    const priorResults = await performance(source.id);
    expect(priorResults).toMatchObject([
      { resultCode: 'present', lateFlag: true, earlyLeaveFlag: true },
    ]);
    // ---- 通知(活动锚在 outbox intent 的多态 aggregateId 上)----
    await prisma.notificationOutboxIntent.create({
      data: {
        eventKey: 'pub35-outbox-event',
        eventType: 'activity.closed',
        payloadVersion: 1,
        payload: {},
        aggregateType: 'activity',
        aggregateId: source.id,
        destinationType: 'member',
        destinationRef: owner.memberId,
      },
    });

    await prisma.activityPublishReview.create({
      data: {
        activityId: source.id,
        requestType: 'initial',
        requestVersion: 1,
        baseRevision: 0,
        status: 'approved',
        snapshot: { schemaVersion: 1 },
        submittedByUserId: owner.userId,
        reviewedByUserId: owner.userId,
        reviewedAt: PAST_START,
      },
    });
    const original = await prisma.attachment.findUniqueOrThrow({ where: { id: image.id } });
    const counts = await history(source.id);
    expect(counts).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    const key = 'pub35-concurrent';
    const [first, retry] = await Promise.all([copy(key).expect(201), copy(key).expect(201)]);
    const id = first.body.data.activityId as string;
    expect(id).not.toBe(source.id);
    expect(retry.body.data.activityId).toBe(id);
    expect((await copy(key).expect(201)).body.data.activityId).toBe(id);
    expectBizError(
      await copy(key, '2099-07-04'),
      BizCode.ACTIVITY_LIFECYCLE_OPERATION_KEY_CONFLICT,
    );
    expect(await prisma.activity.count({ where: { title: source.title } })).toBe(2);
    expect(await prisma.activityCreationCommandReceipt.count({ where: { activityId: id } })).toBe(
      1,
    );
    const draft = await prisma.activity.findUniqueOrThrow({
      where: { id },
      include: { sessions: { include: { positions: true } } },
    });
    const copies = await prisma.attachment.findMany({
      where: { ownerType: 'activity', ownerId: id },
    });
    expect(copies).toHaveLength(1);
    const [photo] = copies;
    expect(photo.id).not.toBe(original.id);
    expect(photo.key).not.toBe(original.key);
    expect(photo.accessLevel).toBe(original.accessLevel);
    expect(photo.expireAt).toEqual(original.expireAt);
    const root = app.get<{ storage: { localRoot: string } }>(appConfig.KEY).storage.localRoot;
    expect(await readFile(resolve(root, photo.key))).toEqual(cloneImageBytes);
    expect(await readFile(image.location)).toEqual(cloneImageBytes);
    expect(draft).toMatchObject({
      title: source.title,
      organizationId,
      initiatorMemberId: owner.memberId,
      statusCode: 'draft',
      publishedAt: null,
      startAt: new Date('2099-07-03T02:00:00Z'),
      endAt: new Date('2099-07-03T05:00:00Z'),
      registrationDeadline: null,
      visibilityCode: 'invitation',
      isPublicRegistration: false,
      coverAttachmentId: photo.id,
      coverImageKey: photo.key,
      galleryAttachmentIds: [photo.id],
      galleryImageKeys: [photo.key],
      content: { format: 'markdown', body: `![图片](attachment:${photo.id})` },
      sessions: [
        {
          checkInOpenAt: new Date('2099-07-03T01:00:00Z'),
          checkOutCloseAt: new Date('2099-07-03T06:00:00Z'),
          positions: [
            { leaderMemberId: null, capacity: 4, startAt: new Date('2099-07-03T02:00:00Z') },
          ],
        },
      ],
    });
    expect(await history(id)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    expect(await history(source.id)).toEqual(counts);
    expect(await performance(source.id)).toEqual(priorResults);
    expect(await performance(id)).toEqual([]);
    expect(await prisma.activity.findUnique({ where: { id: source.id } })).toEqual(source);
    expect(await prisma.attachment.findUnique({ where: { id: image.id } })).toEqual(original);
  });

  it('末步审计失败回滚活动、场岗、图片记录和回执，同键可再试', async () => {
    const { copy, source } = await sourceWithImage('rollback');
    const totals = () =>
      Promise.all([
        prisma.activity.count(),
        prisma.activitySession.count(),
        prisma.activitySessionPosition.count(),
        prisma.attachment.count(),
        prisma.activityCreationCommandReceipt.count(),
      ]);
    const before = await totals();
    const audit = jest.spyOn(app.get(ActivityAuditRecorder), 'logClone');
    audit.mockRejectedValueOnce(new Error('pub35 injected audit failure'));
    await copy('pub35-rollback').expect(500);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(await totals()).toEqual(before);
    expect(await prisma.activity.findUnique({ where: { id: source.id } })).toEqual(source);
    await copy('pub35-rollback').expect(201);
    expect(await totals()).toEqual(before.map((n) => n + 1));
  });

  it('两次事务间撤销部门归属，拒绝保存和已有回执重放', async () => {
    const { owner, copy, source } = await sourceWithImage('revoked');
    await copy('pub35-existing').expect(201);
    const images = app.get(ActivityMarkdownImageCopyService);
    const prepare = images.prepare.bind(images);
    const hook = jest.spyOn(images, 'prepare').mockImplementationOnce(async (...args) => {
      const prepared = await prepare(...args);
      const changed = await prisma.memberOrganizationMembership.updateMany({
        where: { memberId: owner.memberId, organizationId },
        data: { status: 'SUSPENDED' },
      });
      expect(changed.count).toBe(1);
      return prepared;
    });
    expectBizError(await copy('pub35-revoked'), BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
    expectBizError(await copy('pub35-existing'), BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
    expect(hook).toHaveBeenCalledTimes(1);
    expect(await prisma.activity.count({ where: { title: source.title } })).toBe(2);
    const where = { actorUserId: owner.userId, commandCode: 'clone_activity' };
    expect(await prisma.activityCreationCommandReceipt.count({ where })).toBe(1);
  });

  it('跨日两场按同一时差复制场岗、资格和表单，现负责人独有，原配置不变', async () => {
    const { source, owner, copy } = await sourceWithImage('overnight');
    const prior = await createMember('prior');
    const activityId = source.id;
    const at = (hours: number) => new Date(PAST_START.getTime() + hours * 3600000);
    await prisma.activity.update({
      where: { id: activityId },
      data: {
        initiatorMemberId: prior.memberId,
        endAt: at(19),
        defaultLocationRequired: true,
        defaultCheckInRadiusMeters: 350,
        requiresInsurance: true,
      },
    });
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: prior.memberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: false,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: owner.userId,
        source: 'publish',
      },
    });
    // 北京时间 23:00 至次日 05:00，岗位和签到签退窗口分别跨过午夜。
    const night = await prisma.activitySession.create({
      data: {
        activityId,
        code: 'night',
        name: '夜间',
        startAt: at(13),
        endAt: at(19),
        locationText: source.location,
        longitude: source.locationLongitude,
        latitude: source.locationLatitude,
        capacity: 9,
        preparationStartAt: at(12),
        checkInOpenAt: at(12.5),
        checkInCloseAt: at(14.5),
        checkOutOpenAt: at(18.5),
        checkOutCloseAt: at(20),
        locationRequired: true,
        radiusMeters: 300,
        locationPolicySourceCode: 'session',
        accuracyWarningMeters: 88,
        lateGraceMinutes: 8,
        earlyLeaveThresholdMinutes: 9,
        statusCode: 'scheduled',
        sortOrder: 2,
      },
    });
    const post = await prisma.activitySessionPosition.create({
      data: {
        activityId,
        sessionId: night.id,
        code: 'watch',
        name: '值守',
        attendanceRoleCode,
        capacity: 3,
        startAt: at(13.5),
        endAt: at(18),
        locationRequired: true,
        radiusMeters: 150,
        leaderMemberId: prior.memberId,
      },
    });
    const rule = {
      ruleTypeCode: 'grade',
      enforcementCode: 'block',
      operator: 'in',
      valueJson: { codes: ['level-2'] },
      sortOrder: 1,
    };
    const qualification = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId,
        sessionId: night.id,
        positionId: post.id,
        version: 2,
        statusCode: 'draft',
        rules: { create: [rule] },
      },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: qualification.id },
      data: { statusCode: 'active' },
    });
    await prisma.activitySessionPosition.update({
      where: { id: post.id },
      data: { qualificationRuleSetId: qualification.id },
    });
    const field = {
      fieldCode: 'equipment',
      typeCode: 'short_text',
      label: '装备说明',
      required: true,
      minLength: 2,
      maxLength: 20,
      visibilityCode: 'self_only',
      exportable: false,
      sortOrder: 1,
    };
    await prisma.registrationFormVersion.create({
      data: {
        activityId,
        version: 3,
        statusCode: 'active',
        workflowRevision: 1,
        schemaHash: 'c'.repeat(64),
        activatedAt: PAST_START,
        fields: { create: [field] },
      },
    });
    await prisma.activityRegistration.create({
      data: {
        activityId,
        memberId: prior.memberId,
        statusCode: 'cancelled',
        registeredAt: at(-30),
        cancelledAt: at(-3),
        cancelledByUserId: prior.userId,
        cancelReason: '合成取消记录',
      },
    });
    const read = async (id: string) => {
      const where = { activityId: id };
      return {
        activity: await prisma.activity.findUniqueOrThrow({ where: { id } }),
        sessions: await prisma.activitySession.findMany({
          where,
          orderBy: { startAt: 'asc' },
          include: { positions: true },
        }),
        rules: await prisma.activityQualificationRuleSet.findMany({
          where,
          include: { rules: true },
        }),
        forms: await prisma.registrationFormVersion.findMany({
          where,
          include: { fields: true },
        }),
        assignments: await prisma.activityResponsibilityAssignment.findMany({
          where,
          orderBy: { responsibilityType: 'asc' },
        }),
        registrations: await prisma.activityRegistration.findMany({ where }),
      };
    };
    const before = await read(activityId);
    expect(before.assignments.map((a) => a.responsibilityType)).toEqual(['collaborator', 'owner']);
    expect(before.registrations).toMatchObject([{ cancelledAt: at(-3) }]);
    const response = await copy('pub35-overnight').expect(201);
    const id = response.body.data.activityId as string;
    const after = await read(id);
    expect(await read(activityId)).toEqual(before);
    expect(after.activity).toMatchObject({
      statusCode: 'draft',
      initiatorMemberId: owner.memberId,
      startAt: new Date('2099-07-03T02:00:00Z'),
      endAt: new Date('2099-07-03T21:00:00Z'),
      registrationDeadline: null,
      defaultLocationRequired: true,
      defaultCheckInRadiusMeters: 350,
      requiresInsurance: true,
      capacity: 20,
      startReminderSentAt: null,
    });
    expect(after.assignments).toEqual([]);
    expect(after.registrations).toEqual([]);
    expect(await history(id)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    const delta = Date.parse('2099-07-03T02:00:00Z') - PAST_START.getTime();
    expect(after.sessions).toHaveLength(2);
    for (const [index, old] of before.sessions.entries()) {
      const next = after.sessions[index];
      expect(next.id).not.toBe(old.id);
      expect(next.code).toBe(old.code);
      for (const key of [
        'startAt',
        'endAt',
        'checkInOpenAt',
        'checkInCloseAt',
        'checkOutOpenAt',
        'checkOutCloseAt',
        'preparationStartAt',
      ] as const) {
        const time = old[key];
        expect(next[key]).toEqual(time ? new Date(time.getTime() + delta) : null);
      }
      expect(next.positions).toHaveLength(1);
      const position = old.positions[0];
      expect(next.positions[0].id).not.toBe(position.id);
      expect(next.positions[0]).toMatchObject({
        code: position.code,
        startAt: new Date(position.startAt!.getTime() + delta),
        endAt: new Date(position.endAt!.getTime() + delta),
        capacity: position.capacity,
        leaderMemberId: null,
        attendanceRoleCode,
      });
    }
    const shifted = after.sessions[1];
    expect(shifted).toMatchObject({
      capacity: 9,
      locationRequired: true,
      radiusMeters: 300,
      accuracyWarningMeters: 88,
      lateGraceMinutes: 8,
      earlyLeaveThresholdMinutes: 9,
      positions: [{ locationRequired: true, radiusMeters: 150, qualificationRuleSetId: null }],
    });
    expect(after.rules).toMatchObject([
      {
        sessionId: shifted.id,
        positionId: shifted.positions[0].id,
        statusCode: 'draft',
        version: 1,
        rules: [rule],
      },
    ]);
    expect(after.forms).toMatchObject([
      { statusCode: 'draft', version: 1, schemaHash: null, fields: [field] },
    ]);
    expect(after.forms[0].id).not.toBe(before.forms[0].id);
    expect(after.rules[0].id).not.toBe(qualification.id);
  });

  async function grant(userId: string, orgId: string, codes: string[]) {
    for (const code of codes)
      await prisma.permission.upsert({
        where: { code },
        update: {},
        create: {
          code,
          module: code.split('.')[0],
          action: code.split('.')[1],
          resourceType: code.split('.').slice(2).join('.'),
        },
      });
    const role = await prisma.rbacRole.create({
      data: { code: `pub35-grant-${++sequence}`, displayName: '复制范围测试授权' },
    });
    const permissions = await prisma.permission.findMany({
      where: { code: { in: codes } },
      select: { id: true },
    });
    expect(permissions).toHaveLength(codes.length);
    await prisma.rolePermission.createMany({
      data: permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
    return prisma.roleBinding.create({
      data: {
        principalType: 'USER',
        principalId: userId,
        roleId: role.id,
        scopeType: 'ORGANIZATION',
        scopeOrgId: orgId,
      },
    });
  }

  const denied = BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN;

  async function department() {
    const parent = await prisma.organization.findUniqueOrThrow({ where: { id: organizationId } });
    const org = await prisma.organization.create({
      data: {
        name: `其他部门${++sequence}`,
        nodeTypeCode: 'pub35-team',
        parentId: parent.parentId,
      },
    });
    await prisma.organizationClosure.createMany({
      data: [
        { ancestorId: org.id, descendantId: org.id, depth: 0 },
        { ancestorId: parent.parentId!, descendantId: org.id, depth: 1 },
      ],
    });
    return org.id;
  }

  function mode(id: string, activityInitiationMode: 'A' | 'B' | null) {
    return prisma.organization.update({ where: { id }, data: { activityInitiationMode } });
  }

  function businessRows() {
    return Promise.all([
      prisma.activity.count(),
      prisma.activityCreationCommandReceipt.count(),
      prisma.attachment.count(),
      prisma.activitySession.count(),
      prisma.activitySessionPosition.count(),
    ]);
  }

  it('继承 A 后改 B，旧请求和同键重放都不能借原发起人或别部门的发布权', async () => {
    const { owner, source, copy } = await sourceWithImage('mode');
    const prior = await createMember('publisher');
    await grant(prior.userId, organizationId, ['activity.publish.record']);
    await grant(owner.userId, await department(), ['activity.publish.record']);
    await prisma.activity.update({
      where: { id: source.id },
      data: { initiatorMemberId: prior.memberId },
    });
    const key = 'pub35-mode-key';
    const saved = (await copy(key).expect(201)).body.data.activityId as string;
    const before = await businessRows();
    try {
      const blocked = await duringCreationWait(
        prisma,
        { userId: owner.userId, lockedActivityId: source.id },
        () => copy(key),
        async (tx) => {
          await tx.organization.update({
            where: { id: organizationId },
            data: { activityInitiationMode: 'B' },
          });
        },
      );
      expectBizError(blocked, denied);
      expectBizError(await copy('pub35-mode-fresh'), denied);
      expectBizError(
        await request(httpServer(app))
          .post(managedPath(source.id, 'clone'))
          .set('Authorization', owner.auth)
          .send({}),
        denied,
      );
      expect(await businessRows()).toEqual(before);
      await mode(organizationId, 'A');
      expect((await copy(key).expect(201)).body.data.activityId).toBe(saved);
      expect(await businessRows()).toEqual(before);
    } finally {
      await mode(organizationId, null);
    }
  });

  it('跨部门码不能替代有效归属，按目标部门 B 复权，并发仅一份草稿和图片', async () => {
    const { source, owner } = await sourceWithImage('target');
    const target = await department();
    const send = (operationKey: string) =>
      request(httpServer(app))
        .post(managedPath(source.id, 'clone'))
        .set('Authorization', owner.auth)
        .send({ operationKey, organizationId: target, newDate: '2099-07-03' });
    const key = 'pub35-target';
    await grant(owner.userId, target, ['activity.create.cross-org']);
    const before = await businessRows();
    expectBizError(await send(key), denied);
    await prisma.memberOrganizationMembership.create({
      data: { memberId: owner.memberId, organizationId: target, membershipType: 'SECONDARY' },
    });
    await mode(target, 'B');
    expectBizError(await send(key), denied);
    expect(await businessRows()).toEqual(before);
    const binding = await grant(owner.userId, target, ['activity.publish.record']);
    const [one, two] = await Promise.all([send(key).expect(201), send(key).expect(201)]);
    const id = one.body.data.activityId as string;
    expect(two.body.data.activityId).toBe(id);
    const draft = await prisma.activity.findUniqueOrThrow({ where: { id } });
    expect(draft).toMatchObject({ initiatorMemberId: owner.memberId, organizationId: target });
    expect(draft.coverAttachmentId).not.toBe(source.coverAttachmentId);
    const where = { ownerType: 'activity', ownerId: id };
    expect(await prisma.attachment.count({ where })).toBe(1);
    const after = before.map((n) => n + 1);
    expect(await businessRows()).toEqual(after);
    const revoked = await duringCreationWait(
      prisma,
      { activityId: id },
      () => send(key),
      async (tx) => {
        await tx.roleBinding.update({ where: { id: binding.id }, data: { status: 'SUSPENDED' } });
      },
    );
    expectBizError(revoked, denied);
    expectBizError(await send('pub35-target-new'), denied);
    expect(await businessRows()).toEqual(after);
  });

  it('重放等待新稿锁后按迁入部门复核，原部门的旧权和原请求均不能兜底', async () => {
    const { owner, copy } = await sourceWithImage('moved');
    const target = await department();
    await mode(target, 'B');
    await prisma.memberOrganizationMembership.create({
      data: { memberId: owner.memberId, organizationId: target, membershipType: 'SECONDARY' },
    });
    await grant(owner.userId, organizationId, ['activity.publish.record']);
    const key = 'pub35-moved';
    const id = (await copy(key).expect(201)).body.data.activityId as string;
    const before = await businessRows();
    const moved = await duringCreationWait(
      prisma,
      { activityId: id },
      () => copy(key),
      async (tx) => {
        await tx.activity.update({ where: { id }, data: { organizationId: target } });
      },
    );
    expectBizError(moved, denied);
    expectBizError(await copy(key), denied);
    await grant(owner.userId, target, ['activity.publish.record']);
    expect((await copy(key).expect(201)).body.data.activityId).toBe(id);
    const other = await createMember('new-owner');
    await prisma.activity.update({ where: { id }, data: { initiatorMemberId: other.memberId } });
    expectBizError(await copy(key), BizCode.ACTIVITY_NOT_FOUND);
    expect(await businessRows()).toEqual(before);
  });

  it('准备图片后撤销发布权，第二事务拒绝并保留原图，恢复后原键可用', async () => {
    const { owner, source, copy } = await sourceWithImage('withdraw');
    const binding = await grant(owner.userId, organizationId, ['activity.publish.record']);
    const images = app.get(ActivityMarkdownImageCopyService);
    const prepare = images.prepare.bind(images);
    const before = await businessRows();
    const where = { id: binding.id };
    try {
      await mode(organizationId, 'B');
      const hook = jest.spyOn(images, 'prepare').mockImplementationOnce(async (...args) => {
        const prepared = await prepare(...args);
        await prisma.roleBinding.update({ where, data: { status: 'SUSPENDED' } });
        return prepared;
      });
      const key = 'pub35-lost-publish';
      expectBizError(await copy(key), denied);
      expect(hook).toHaveBeenCalledTimes(1);
      expect(await businessRows()).toEqual(before);
      expect(await prisma.activity.findUnique({ where: { id: source.id } })).toEqual(source);
      await prisma.roleBinding.update({ where, data: { status: 'ACTIVE' } });
      await copy(key).expect(201);
      expect(await businessRows()).toEqual(before.map((n) => n + 1));
    } finally {
      await mode(organizationId, null);
    }
  });
});
