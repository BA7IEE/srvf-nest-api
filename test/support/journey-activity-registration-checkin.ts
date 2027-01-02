import { freezeSystemTime, restoreSystemTime } from '../helpers/business-session-clock';
import { activityMapPoint, sessionMapPoint } from '../helpers/activity-map-location.fixture';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { MemberStatus, Role } from '@prisma/client';
import request from 'supertest';
import type { AttendanceConfig } from '../../src/config/app.config';
import type { JwtConfig } from '../../src/config/jwt.config';
import { ActivitiesModule } from '../../src/modules/activities/activities.module';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import { LedgerReadyBatchCommitter } from '../../src/modules/activities/ledger-ready-batch-committer.service';
import {
  digestAttendanceQrToken,
  signAttendanceQrToken,
} from '../../src/modules/attendances/attendance-qr-token';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { journeyPrisma, type JourneyRuntime } from './journey-runtime';

/** Only identity/organization/rule prerequisites are inserted; all activity facts are produced by the API. */
export async function runActivityRegistrationCheckInJourney(
  runtime: JourneyRuntime,
  options?: { username: string; memberId: string; startsAt: Date; points: '2' | '3' },
) {
  const db = journeyPrisma(runtime);
  const tag = 'j2-' + randomUUID().slice(0, 8);
  const start = options?.startsAt ?? new Date(Date.now() + 86_400_000);
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
  const hours = options ? 2 : 1;
  const end = at(hours * 60);
  await seedActivityResponsibilitySystemRoles(runtime.app);

  // journey-direct-write: ambient — organization, dictionaries and accounts belong to fixture setup.
  const root = await db.organization.create({
    data: { name: tag + '-root', nodeTypeCode: 'root' },
  });
  const organization = await db.organization.create({
    data: { name: tag + '-team', nodeTypeCode: 'team', parentId: root.id },
  });
  await db.organizationClosure.createMany({
    data: [
      { ancestorId: root.id, descendantId: root.id, depth: 0 },
      { ancestorId: root.id, descendantId: organization.id, depth: 1 },
      { ancestorId: organization.id, descendantId: organization.id, depth: 0 },
    ],
  });
  const activityType = await db.dictType.upsert({
    where: { code: 'activity_type' },
    create: { code: 'activity_type', label: '活动类型' },
    update: {},
  });
  const activityTypeCode = tag + '-type';
  await db.dictItem.create({
    data: { typeId: activityType.id, code: activityTypeCode, label: tag },
  });
  if (options) {
    await db.contributionRule.create({
      data: { activityTypeCode, attendanceRoleCode: 'member', pointsBelow: options.points },
    });
  }
  async function account(suffix: string, role: Role, organizationId = organization.id) {
    const username = tag + '-' + suffix;
    const user = await createTestUser(runtime.app, { username, role });
    const member = await db.member.create({
      data: {
        ...memberIdentityData(username),
        memberNo: username,
        gradeCode: 'level-3',
        status: MemberStatus.ACTIVE,
      },
    });
    await db.user.update({ where: { id: user.id }, data: { memberId: member.id } });
    await db.memberOrganizationMembership.create({
      data: { memberId: member.id, organizationId, membershipType: 'PRIMARY', startedAt: at(-120) },
    });
    return username;
  }
  const owner = await account('owner', Role.SUPER_ADMIN);
  const applicant = options?.username ?? (await account('participant', Role.USER));
  const server = httpServer(runtime.app);
  async function post(path: string, username: string, body: object, status = 200) {
    const { authHeader } = await loginAs(runtime.app, username);
    return (
      await request(server).post(path).set('Authorization', authHeader).send(body).expect(status)
    ).body.data;
  }
  const ownerPath = '/api/app/v1/my/managed-activities';
  try {
    freezeSystemTime(at(-90));
    const created = await post(
      ownerPath,
      owner,
      {
        title: tag,
        activityTypeCode,
        organizationId: organization.id,
        allocationModeCode: 'qualification_rank',
        registrationModeCode: options ? 'invitation_only' : 'open_apply',
        visibilityCode: options ? 'invitation' : 'internal',
        isPublicRegistration: !options,
        defaultLocationRequired: false,
        archiveWaitingDays: 0,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        registrationDeadline: at(-45).toISOString(),
        location: tag,
        ...activityMapPoint,
        capacity: 1,
      },
      201,
    );
    const activityId = created.activity.id as string;
    const managed = ownerPath + '/' + activityId;
    const session = await post(
      managed + '/sessions',
      owner,
      {
        code: 'session',
        name: tag,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
        locationText: tag,
        ...sessionMapPoint,
        capacity: 1,
        locationRequired: false,
        checkInOpenAt: at(-10).toISOString(),
        checkInCloseAt: at(10).toISOString(),
        checkOutOpenAt: at(hours * 60 - 10).toISOString(),
        checkOutCloseAt: at(hours * 60 + 10).toISOString(),
      },
      201,
    );
    const sessionId = session.sessionId as string;
    const sessionPath = managed + '/sessions/' + sessionId;
    const position = await post(
      sessionPath + '/positions',
      owner,
      {
        code: 'member',
        name: tag,
        attendanceRoleCode: 'member',
        capacity: 1,
        startAt: start.toISOString(),
        endAt: end.toISOString(),
      },
      201,
    );
    const positionId = position.positionId as string;
    await request(server)
      .put(managed + '/metric-selection')
      .set('Authorization', (await loginAs(runtime.app, owner)).authHeader)
      .send({
        operationKey: tag + '-metric',
        expectedRevision: 0,
        metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
      })
      .expect(200);
    const review = await post(managed + '/publish-reviews', owner, {
      operationKey: tag + '-publish',
      confirmation: true,
    });
    const admin = 'journey-super-admin';
    await post('/api/admin/v1/activity-publish-reviews/' + review.id + '/approve', admin, {
      operationKey: tag + '-publish-approve',
      requiresInsuranceConfirmed: true,
    });
    const appActivity = '/api/app/v1/activities/' + activityId;
    const registrationBody = {
      operationKey: tag + '-register',
      formVersion: null,
      answers: [],
      preferences: [{ sessionId, positionIds: [positionId] }],
    };
    let registrationPath = appActivity + '/registrations';
    if (options) {
      // Before team join, this applicant may participate by a targeted invitation only.
      const { invitationId } = await post(
        managed + '/invitations',
        owner,
        {
          memberId: options.memberId,
          sessionId,
          positionId,
          expiresAt: at(-45).toISOString(),
        },
        201,
      );
      registrationPath = '/api/app/v1/my/activity-invitations/' + invitationId + '/accept';
    }
    const registration = await post(registrationPath, applicant, registrationBody, 201);
    const registrationId = registration.registrationId as string;
    await request(server)
      .patch(managed + '/registrations/' + registrationId + '/approve')
      .set('Authorization', (await loginAs(runtime.app, owner)).authHeader)
      .send({})
      .expect(200);
    freezeSystemTime(at(-30));
    const allocation = await post(
      managed + '/allocation-batches',
      owner,
      {
        operationKey: tag + '-allocate',
        sessionId,
        positionId,
      },
      201,
    );
    await post(
      managed +
        '/allocation-batches/' +
        (allocation.batch?.batchId ?? allocation.batchId) +
        '/commit',
      owner,
      { operationKey: tag + '-allocate-commit' },
    );

    async function qr(actionCode: 'check_in' | 'check_out') {
      const action = actionCode.replace('_', '-');
      const issued = await post(
        sessionPath + '/qr-credentials/' + action + '/issue',
        owner,
        {
          operationKey: tag + '-qr-' + action,
        },
        201,
      );
      const credential = await db.attendanceQrCredential.findUniqueOrThrow({
        where: { id: issued.credentialId },
      });
      const jwt = runtime.app.get(ConfigService).getOrThrow<JwtConfig>('jwt');
      const token = signAttendanceQrToken(
        { ...credential, credentialId: credential.id, actionCode },
        jwt.secret,
      );
      if (digestAttendanceQrToken(token) !== credential.tokenDigest)
        throw new Error('QR token digest mismatch');
      return token;
    }
    const checkInToken = await qr('check_in');
    const checkOutToken = options ? await qr('check_out') : '';
    freezeSystemTime(start);
    const punchPath = appActivity + '/sessions/' + sessionId + '/punches/';
    const checkInBody = { qrToken: checkInToken, eventKey: tag + '-punch-in' };
    const checkedIn = await post(punchPath + 'check-in', applicant, checkInBody, 201);
    const replay = await post(punchPath + 'check-in', applicant, checkInBody, 201);
    const evidence = await db.attendancePunchEvent.findUniqueOrThrow({
      where: { id: checkedIn.eventId },
      select: { participationIdentity: { select: { registrationId: true } } },
    });
    const checkInCount = await db.attendancePunchEvent.count({
      where: { participationIdentity: { registrationId }, eventTypeCode: 'check_in' },
    });
    if (options) {
      freezeSystemTime(end);
      const checkedOut = await post(
        punchPath + 'check-out',
        applicant,
        { qrToken: checkOutToken, eventKey: tag + '-punch-out' },
        201,
      );
      await db.participantServiceSegmentRevision.findFirstOrThrow({
        where: {
          sourceCheckInEventId: checkedIn.eventId,
          sourceCloseEventId: checkedOut.eventId,
          statusCode: 'draft',
          resultCode: 'valid',
          checkOutAt: end,
        },
      });
      freezeSystemTime(at(hours * 60 + 20));
      const seal = await post(managed + '/evidence-seals', owner, {});
      const draft = await post(managed + '/settlement/generate', owner, {
        operationKey: tag + '-generate',
      });
      const submitted = await post(managed + '/settlement/submit', owner, {
        operationKey: tag + '-submit',
        expectedDraftVersion: draft.settlementVersion,
        evidenceSealId: seal.sealId ?? seal.id,
        confirmation: true,
      });
      const settlementVersionId = submitted.settlementVersionId as string;
      const reviewPath = '/api/admin/v1/attendance-settlements/' + settlementVersionId;
      const reviewBody = {
        evidenceSealId: submitted.evidenceSealId ?? seal.sealId ?? seal.id,
        evidenceRevision: submitted.evidenceRevision,
        populationRevision: submitted.populationRevision,
        workflowRevision: submitted.workflowRevision,
        contentHash: submitted.contentHash,
      };
      // journey-direct-write: ambient — 本场两名独立审核人的在岗和分级授权前置。
      // 发布管理员继续只做原发布步骤，不能把本场审核权限留给其他旅程。
      const department = await db.organization.create({
        data: { name: tag + '-reviews', nodeTypeCode: 'functional-dept', parentId: root.id },
      });
      const reviewer = async (stage: 'first' | 'final') => {
        const username = await account(stage, Role.SUPER_ADMIN, department.id);
        const user = await db.user.findUniqueOrThrow({ where: { username }, select: { id: true } });
        const action = `settlement-${stage}-review`;
        const code = `activity.${action}.record`;
        const permission = await db.permission.upsert({
          where: { code },
          create: { code, module: 'activity', action, resourceType: 'record' },
          update: {},
        });
        const roleCode = tag + '-review-' + stage;
        await db.rbacRole.create({
          data: {
            code: roleCode,
            displayName: roleCode,
            rolePermissions: { create: { permissionId: permission.id } },
            roleBindings: {
              create: {
                principalType: 'USER',
                principalId: user.id,
                scopeType: 'ACTIVITY',
                scopeActivityId: activityId,
                startedAt: at(-120),
              },
            },
          },
        });
        return username;
      };
      const firstReviewer = await reviewer('first');
      const finalReviewer = await reviewer('final');
      const attendance = runtime.app
        .get(ConfigService)
        .getOrThrow<AttendanceConfig>('app.attendance');
      const previous = attendance.reviewOrganizationId;
      try {
        attendance.reviewOrganizationId = department.id;
        await post(reviewPath + '/first-approve', firstReviewer, {
          ...reviewBody,
          operationKey: tag + '-first',
        });
        await post(reviewPath + '/final-approve', finalReviewer, {
          ...reviewBody,
          operationKey: tag + '-final',
        });
      } finally {
        attendance.reviewOrganizationId = previous;
      }
      restoreSystemTime();
      const postingBatch = await db.ledgerPostingBatch.findFirstOrThrow({
        where: { settlementVersionId },
      });
      const worker = runtime.app.get(ActivityBatchWorker);
      for (let iteration = 0; iteration < 6; iteration += 1) {
        const current = await db.ledgerPostingBatch.findUniqueOrThrow({
          where: { id: postingBatch.id },
        });
        if (current.statusCode === 'ready') break;
        await worker.drainOnce();
      }
      await runtime.app
        .select(ActivitiesModule)
        .get(LedgerReadyBatchCommitter, { strict: true })
        .commitReadyBatch(postingBatch.id);
      const closed = await post(managed + '/settlement/close', owner, {
        operationKey: tag + '-close',
        expectedSettlementVersionId: settlementVersionId,
        expectedPostingBatchId: postingBatch.id,
      });
      if (closed.outcome !== 'closed') throw new Error('journey settlement did not close');
      const ledger = await db.participationLedgerEntry.aggregate({
        where: {
          postingBatchId: postingBatch.id,
          identity: { registrationId },
          postingBatch: { statusCode: 'committed' },
        },
        _sum: { creditedPointsDelta: true },
      });
      if (ledger._sum.creditedPointsDelta?.toString() !== options.points) {
        throw new Error('journey posted an unexpected credited contribution');
      }
    }
    return {
      activityId,
      registrationId,
      checkInId: checkedIn.eventId as string,
      checkInRegistrationId: evidence.participationIdentity.registrationId,
      replayCheckInId: replay.eventId as string,
      checkInCount,
    };
  } finally {
    restoreSystemTime();
  }
}
