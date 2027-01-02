import { createHash } from 'node:crypto';
import { SettlementSubmitService } from '../../src/modules/activities/settlement-submit.service';
import { SettlementReviewAuditRecorder } from '../../src/modules/activities/settlement-review-audit-recorder';
import { ActivityResponsibilityGrantProjector } from '../../src/modules/activities/activity-responsibility-grant-projector';
import { freezeSystemTime, restoreSystemTime } from '../helpers/business-session-clock';
import type { INestApplication } from '@nestjs/common';
import {
  BindingScopeType,
  BindingStatus,
  MemberStatus,
  PrincipalType,
  Role,
  UserStatus,
} from '@prisma/client';
import request from 'supertest';

import { countUnrecordedWalkIns } from '../../src/common/activity-workflow/attendance-cutoff';
import { ActivityWorkflowGate } from '../../src/common/activity-workflow/activity-workflow.gate';
import {
  ATTENDANCE_MESSAGES,
  BizCode,
  REGISTRATION_MESSAGES,
} from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { AttendancePunchCommandService } from '../../src/modules/attendances/attendance-punch-command.service';
import { ActivityBatchWorker } from '../../src/modules/activities/activity-batch.worker';
import { LedgerPostingService } from '../../src/modules/activities/ledger-posting.service';
import { LedgerPreparationService } from '../../src/modules/activities/ledger-preparation.service';
import { VALID_PNG_IMAGE } from '../helpers/file-fixtures';
import { expectBizError } from '../helpers/biz-code.assert';
import { loginAs } from '../fixtures/auth.fixture';
import { seedActivityResponsibilitySystemRoles } from '../fixtures/activity-responsibility.fixture';
import { createTestUser } from '../fixtures/users.fixture';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { designateReviewDepartment, grantReview } from './ordinary-settlement-review.setup';
import { memberIdentityData } from '../helpers/member-identity.fixture';

const FUTURE = {
  startAt: new Date('2099-12-15T08:00:00.000Z'),
  endAt: new Date('2099-12-15T12:00:00.000Z'),
};

const PAST = {
  startAt: new Date('2020-12-15T08:00:00.000Z'),
  endAt: new Date('2020-12-15T12:00:00.000Z'),
};

type Scenario = {
  activityId: string;
  sessions: Array<{ id: string; positionId: string | null }>;
};

type ScenarioOptions = {
  activityCapacity?: number | null;
  sessionCapacity?: number | null;
  positionCapacity?: number | null;
  sessionCount?: number;
  withPosition?: boolean;
  requiresInsurance?: boolean;
  activityGenderRequirementCode?: string | null;
  activityStatusCode?: string;
  startAt?: Date;
  endAt?: Date;
};

function receiptKeys(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected onsite receipt object');
  }
  return Object.keys(value).sort();
}

describe('activity batch4 onsite participation', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let reviewDepartmentId: string;
  let roleIds: Record<string, string>;
  let managerAuth: string;
  let unprivilegedAuth: string;
  let superAuth: string;
  let unlinkedAuth: string;
  let managerMemberId: string;
  let managerUserId: string;
  let unprivilegedMemberId: string;
  let sequence = 0;
  let previousInsuranceGate: string | undefined;
  const previousWorkflow = process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
  const previousResponsibilities = process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;

  beforeAll(async () => {
    jest.setTimeout(90_000);
    previousInsuranceGate = process.env.INSURANCE_ENFORCEMENT_ENABLED;
    process.env.INSURANCE_ENFORCEMENT_ENABLED = 'true';
    process.env.ACTIVITY_V11_WORKFLOW_ENABLED = 'true';
    process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = 'true';
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
    reviewDepartmentId = await designateReviewDepartment(app);
    roleIds = await seedActivityResponsibilitySystemRoles(app);
    // Match the seeded owner grant needed for the real workbench read.
    const generate = await prisma.permission.upsert({
      where: { code: 'activity.settlement-generate.record' },
      update: {},
      create: {
        code: 'activity.settlement-generate.record',
        module: 'activity',
        action: 'settlement-generate',
        resourceType: 'record',
      },
    });
    await prisma.rolePermission.createMany({
      data: [{ permissionId: generate.id, roleId: roleIds['activity-owner'] }],
      skipDuplicates: true,
    });

    // 本套件的精简角色夹具只带现场权限。送审使用本场负责人及原送审码。
    const submitPermission = await prisma.permission.upsert({
      where: { code: 'activity.settlement-submit.record' },
      update: {},
      create: {
        code: 'activity.settlement-submit.record',
        module: 'activity',
        action: 'settlement-submit',
        resourceType: 'record',
      },
    });
    await prisma.rolePermission.createMany({
      data: [{ permissionId: submitPermission.id, roleId: roleIds['activity-owner'] }],
      skipDuplicates: true,
    });
    const [manager, unprivileged, superUser, unlinked] = await Promise.all([
      createTestUser(app, { username: 'onsite-participation-manager', role: Role.USER }),
      createTestUser(app, { username: 'onsite-participation-unpriv', role: Role.USER }),
      createTestUser(app, { username: 'onsite-participation-super', role: Role.SUPER_ADMIN }),
      createTestUser(app, { username: 'onsite-participation-unlinked', role: Role.USER }),
    ]);
    const [managerMember, unprivilegedMember, superMember] = await Promise.all([
      prisma.member.create({
        data: {
          memberNo: 'ONSITE-MANAGER',
          ...memberIdentityData('Onsite Manager'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prisma.member.create({
        data: {
          memberNo: 'ONSITE-UNPRIVILEGED',
          ...memberIdentityData('Onsite Unprivileged'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
      prisma.member.create({
        data: {
          memberNo: 'ONSITE-SUPER',
          ...memberIdentityData('Onsite Super'),
          gradeCode: 'L1',
          status: MemberStatus.ACTIVE,
        },
        select: { id: true },
      }),
    ]);
    managerMemberId = managerMember.id;
    managerUserId = manager.id;
    unprivilegedMemberId = unprivilegedMember.id;
    await Promise.all([
      prisma.user.update({ where: { id: manager.id }, data: { memberId: managerMember.id } }),
      prisma.user.update({
        where: { id: unprivileged.id },
        data: { memberId: unprivilegedMember.id },
      }),
      prisma.user.update({ where: { id: superUser.id }, data: { memberId: superMember.id } }),
    ]);
    managerAuth = (await loginAs(app, manager.username)).authHeader;
    unprivilegedAuth = (await loginAs(app, unprivileged.username)).authHeader;
    superAuth = (await loginAs(app, superUser.username)).authHeader;
    unlinkedAuth = (await loginAs(app, unlinked.username)).authHeader;
  });

  afterAll(async () => {
    await app.close();
    if (previousWorkflow === undefined) delete process.env.ACTIVITY_V11_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_V11_WORKFLOW_ENABLED = previousWorkflow;
    if (previousResponsibilities === undefined)
      delete process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED;
    else process.env.ACTIVITY_RESPONSIBILITY_WORKFLOW_ENABLED = previousResponsibilities;
    if (previousInsuranceGate === undefined) delete process.env.INSURANCE_ENFORCEMENT_ENABLED;
    else process.env.INSURANCE_ENFORCEMENT_ENABLED = previousInsuranceGate;
  });

  afterEach(() => {
    restoreSystemTime();
  });

  const onsitePath = (activityId: string) =>
    '/api/app/v1/my/managed-activities/' + activityId + '/onsite-participations';

  async function createScenario(options: ScenarioOptions = {}): Promise<Scenario> {
    const index = ++sequence;
    const activityCapacity = options.activityCapacity ?? 10;
    const sessionCapacity = options.sessionCapacity ?? activityCapacity;
    const positionCapacity = options.positionCapacity ?? sessionCapacity;
    const sessionCount = options.sessionCount ?? 1;
    const withPosition = options.withPosition ?? false;
    const startAt = options.startAt ?? FUTURE.startAt;
    const endAt = options.endAt ?? FUTURE.endAt;
    const organization = await prisma.organization.create({
      data: {
        name: 'Onsite participation team ' + index,
        nodeTypeCode: 'onsite-participation-team',
      },
      select: { id: true },
    });
    const activity = await prisma.activity.create({
      data: {
        title: 'Onsite participation activity ' + index,
        activityTypeCode: 'training',
        organizationId: organization.id,
        startAt,
        endAt,
        location: '现场集合点',
        statusCode: options.activityStatusCode ?? 'published',
        publishedAt: new Date(),
        capacity: activityCapacity,
        requiresInsurance: options.requiresInsurance ?? false,
        genderRequirementCode: options.activityGenderRequirementCode ?? null,
      },
      select: { id: true },
    });
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: activity.id,
        memberId: managerMemberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: managerUserId,
        source: 'publish',
      },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: managerMemberId,
        roleId: roleIds['activity-owner'],
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activity.id,
        status: BindingStatus.ACTIVE,
        note: 'onsite participation fixture',
      },
    });

    const sessions: Scenario['sessions'] = [];
    for (let position = 0; position < sessionCount; position += 1) {
      const session = await prisma.activitySession.create({
        data: {
          activityId: activity.id,
          code: 'onsite-session-' + index + '-' + position,
          name: '现场场次 ' + index + '-' + position,
          startAt,
          endAt,
          locationText: '现场集合点',
          capacity: sessionCapacity,
          checkInOpenAt: new Date(startAt.getTime() - 30 * 60_000),
          checkInCloseAt: new Date(startAt.getTime() + 30 * 60_000),
          checkOutOpenAt: new Date(endAt.getTime() - 60 * 60_000),
          checkOutCloseAt: new Date(endAt.getTime() + 30 * 60_000),
          locationRequired: false,
          locationPolicySourceCode: 'session',
          statusCode: 'scheduled',
        },
        select: { id: true },
      });
      let positionId: string | null = null;
      if (withPosition) {
        const createdPosition = await prisma.activitySessionPosition.create({
          data: {
            activityId: activity.id,
            sessionId: session.id,
            code: 'onsite-position-' + index + '-' + position,
            name: '现场岗位 ' + index + '-' + position,
            attendanceRoleCode: 'volunteer',
            capacity: positionCapacity,
          },
          select: { id: true },
        });
        positionId = createdPosition.id;
      }
      sessions.push({ id: session.id, positionId });
    }
    await prisma.activityCapacityBucket.createMany({
      data: [
        {
          activityId: activity.id,
          scopeTypeCode: 'activity_person',
          scopeId: activity.id,
          capacity: activityCapacity,
        },
        ...sessions.map((session) => ({
          activityId: activity.id,
          scopeTypeCode: 'session_participation',
          scopeId: session.id,
          capacity: sessionCapacity,
        })),
        ...sessions
          .filter((session) => session.positionId !== null)
          .map((session) => ({
            activityId: activity.id,
            scopeTypeCode: 'position_participation',
            scopeId: session.positionId!,
            capacity: positionCapacity,
          })),
      ],
    });
    await prisma.activityEvidenceState.create({ data: { activityId: activity.id } });
    return { activityId: activity.id, sessions };
  }

  async function createTarget(status: MemberStatus = MemberStatus.ACTIVE): Promise<{ id: string }> {
    const index = ++sequence;
    return prisma.member.create({
      data: {
        memberNo: 'ONSITE-TARGET-' + index,
        ...memberIdentityData('Onsite Target ' + index),
        gradeCode: 'L1',
        status,
      },
      select: { id: true },
    });
  }

  async function giveVerifiedInsurance(memberId: string): Promise<void> {
    await prisma.memberInsurance.create({
      data: {
        memberId,
        insurerName: 'Onsite Insurance',
        policyNumber: 'ONSITE-INSURANCE-' + ++sequence,
        coverageStart: new Date('2099-01-01T00:00:00.000Z'),
        coverageEnd: new Date('2100-01-01T00:00:00.000Z'),
        reviewStatusCode: 'verified',
        reviewedByUserId: managerUserId,
        reviewedAt: new Date('2099-01-01T00:00:00.000Z'),
      },
    });
  }

  function onsite(
    scenario: Scenario,
    input: {
      memberId: string;
      operationKey: string;
      auth?: string;
      sessionIndex?: number;
      positionId?: string | null;
      reason?: string;
    },
  ) {
    const session = scenario.sessions[input.sessionIndex ?? 0];
    if (!session) throw new Error('onsite fixture session is missing');
    const positionId = input.positionId === undefined ? session.positionId : input.positionId;
    const body: {
      operationKey: string;
      memberId: string;
      sessionId: string;
      positionId?: string;
      reason: string;
    } = {
      operationKey: input.operationKey,
      memberId: input.memberId,
      sessionId: session.id,
      reason: input.reason ?? '现场补录原因',
    };
    if (positionId !== null) body.positionId = positionId;
    return request(httpServer(app))
      .post(onsitePath(scenario.activityId))
      .set('Authorization', input.auth ?? managerAuth)
      .send(body);
  }

  async function seedPostedSettlement(
    scenario: Scenario,
    options: { currentPostedVersion?: boolean; runStatusCode?: string } = {},
  ) {
    const tag = 'onsite-finality-' + ++sequence;
    const settledAt = new Date('2099-12-16T12:00:00.000Z');
    const runStatusCode = options.runStatusCode ?? 'posted';
    const isPosting = runStatusCode === 'posting';
    const [evidenceState, populationCount] = await Promise.all([
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { evidenceRevision: true, populationRevision: true },
      }),
      prisma.activityParticipationIdentity.count({
        where: { activityId: scenario.activityId, populationIncluded: true },
      }),
    ]);
    const seal = await prisma.evidenceSeal.create({
      data: {
        activityId: scenario.activityId,
        sealRevision: 1,
        evidenceRevision: evidenceState.evidenceRevision,
        populationRevision: evidenceState.populationRevision,
        workflowRevision: 0,
        allWindowsClosedAt: settledAt,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
        populationCountDistinct: populationCount,
        populationCountBySession: {},
        contentHash: tag + '-seal',
        statusCode: 'active',
        sealedAt: settledAt,
      },
      select: { id: true },
    });
    const run = await prisma.attendanceSettlementRun.create({
      data: {
        activityId: scenario.activityId,
        statusCode: runStatusCode,
        currentSubmittedVersion: isPosting ? 1 : null,
        currentPostedVersion: options.currentPostedVersion === false ? null : 1,
      },
      select: { id: true },
    });
    const version = await prisma.attendanceSettlementVersion.create({
      data: {
        settlementRunId: run.id,
        version: 1,
        evidenceSealId: seal.id,
        evidenceRevision: evidenceState.evidenceRevision,
        populationRevision: evidenceState.populationRevision,
        workflowRevision: 0,
        contentHash: tag + '-version',
        personCount: populationCount,
        sessionParticipationCount: populationCount,
        serviceSegmentCount: 0,
        submittedAt: settledAt,
        statusCode: 'approved',
        operationKey: tag + '-submit',
        requestHash: tag + '-submit-hash',
      },
      select: { id: true },
    });
    const batch = await prisma.ledgerPostingBatch.create({
      data: {
        settlementRunId: run.id,
        settlementVersionId: version.id,
        batchRevision: 1,
        statusCode: isPosting ? 'preparing' : 'committed',
        requestKey: tag + '-batch',
        requestHash: tag + '-batch-hash',
        totalCount: populationCount,
        committedAt: isPosting ? null : settledAt,
      },
      select: { id: true },
    });
    return {
      tag,
      settledAt,
      sealId: seal.id,
      versionId: version.id,
      batchId: batch.id,
      populationCount,
    };
  }

  async function seedActiveClosure(
    scenario: Scenario,
    settlement: Awaited<ReturnType<typeof seedPostedSettlement>>,
  ): Promise<void> {
    const evidenceState = await prisma.activityEvidenceState.findUniqueOrThrow({
      where: { activityId: scenario.activityId },
      select: { evidenceRevision: true, populationRevision: true },
    });
    await prisma.activitySettlementClosureRevision.create({
      data: {
        activityId: scenario.activityId,
        revision: 1,
        settlementVersionId: settlement.versionId,
        postingBatchId: settlement.batchId,
        evidenceSealId: settlement.sealId,
        evidenceRevision: evidenceState.evidenceRevision,
        populationRevision: evidenceState.populationRevision,
        workflowRevision: 0,
        personCount: settlement.populationCount,
        sessionParticipationCount: settlement.populationCount,
        resultCountsJson: {},
        serviceHours: '0.00',
        contributionPoints: '0.00',
        checksHash: settlement.tag + '-closure',
        checksJson: { schemaVersion: 1, checks: [] },
        statusCode: 'active',
        closedAt: settlement.settledAt,
      },
    });
  }

  async function onsiteFacts(scenario: Scenario, memberId: string) {
    const [
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
      evidence,
    ] = await Promise.all([
      prisma.activityRegistration.count({ where: { activityId: scenario.activityId, memberId } }),
      prisma.activityParticipationIdentity.count({
        where: { activityId: scenario.activityId, memberId },
      }),
      prisma.activityRegistrationRevision.count({
        where: { registration: { activityId: scenario.activityId, memberId } },
      }),
      prisma.activityParticipationRevision.count({
        where: { identity: { activityId: scenario.activityId, memberId } },
      }),
      prisma.capacityReservation.count({
        where: { identity: { activityId: scenario.activityId, memberId } },
      }),
      prisma.insuranceEligibilityEvidence.count({
        where: { activityRegistration: { activityId: scenario.activityId, memberId } },
      }),
    ]);
    const [state, audits, outbox] = await Promise.all([
      prisma.activityEvidenceState.findUnique({
        where: { activityId: scenario.activityId },
        select: { populationRevision: true, version: true },
      }),
      prisma.auditLog.count(),
      prisma.notificationOutboxIntent.count(),
    ]);
    return {
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
      evidence,
      population: state,
      audits,
      outbox,
    };
  }

  async function expectNoOnsiteWrites(
    scenario: Scenario,
    memberId: string,
    before: Awaited<ReturnType<typeof onsiteFacts>>,
  ): Promise<void> {
    await expect(onsiteFacts(scenario, memberId)).resolves.toEqual(before);
  }

  async function onsiteFinalityFacts(scenario: Scenario) {
    const [activity, run, seals, versions, batches, closures] = await Promise.all([
      prisma.activity.findUniqueOrThrow({
        where: { id: scenario.activityId },
        select: {
          statusCode: true,
          endAt: true,
          currentEvidenceRevision: true,
          currentPopulationRevision: true,
          currentClosureRevision: true,
          workflowRevision: true,
        },
      }),
      prisma.attendanceSettlementRun.findUnique({
        where: { activityId: scenario.activityId },
        select: {
          statusCode: true,
          currentDraftVersion: true,
          currentSubmittedVersion: true,
          currentPostedVersion: true,
          currentClosureRevision: true,
          version: true,
        },
      }),
      prisma.evidenceSeal.count({ where: { activityId: scenario.activityId } }),
      prisma.attendanceSettlementVersion.count({
        where: { settlementRun: { activityId: scenario.activityId } },
      }),
      prisma.ledgerPostingBatch.count({
        where: { settlementRun: { activityId: scenario.activityId } },
      }),
      prisma.activitySettlementClosureRevision.findMany({
        where: { activityId: scenario.activityId },
        orderBy: { revision: 'asc' },
        select: {
          revision: true,
          statusCode: true,
          settlementVersionId: true,
          postingBatchId: true,
          populationRevision: true,
        },
      }),
    ]);
    return { activity, run, seals, versions, batches, closures };
  }

  async function onsiteAllFacts(scenario: Scenario, memberId: string) {
    const [command, finality] = await Promise.all([
      onsiteFacts(scenario, memberId),
      onsiteFinalityFacts(scenario),
    ]);
    return { command, finality };
  }

  async function onsiteHistoricalHeadWriteChain(scenario: Scenario, memberId: string) {
    const [
      activity,
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
      evidence,
      buckets,
      state,
      audits,
      outbox,
    ] = await Promise.all([
      prisma.activity.findUniqueOrThrow({
        where: { id: scenario.activityId },
        select: {
          statusCode: true,
          currentEvidenceRevision: true,
          currentPopulationRevision: true,
          currentClosureRevision: true,
          workflowRevision: true,
        },
      }),
      prisma.activityRegistration.findMany({
        where: { activityId: scenario.activityId, memberId },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          statusCode: true,
          statusSummaryCode: true,
          currentRevision: true,
          currentFormVersionId: true,
          sourceCode: true,
          cancelledAt: true,
          deletedAt: true,
          updatedAt: true,
        },
      }),
      prisma.activityParticipationIdentity.findMany({
        where: { activityId: scenario.activityId, memberId },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          registrationId: true,
          currentRevision: true,
          currentStatusCode: true,
          currentPositionId: true,
          capacityReservationId: true,
          populationIncluded: true,
          version: true,
          updatedAt: true,
        },
      }),
      prisma.activityRegistrationRevision.findMany({
        where: { registration: { activityId: scenario.activityId, memberId } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          registrationId: true,
          revision: true,
          sourceCode: true,
          requestKey: true,
          requestHash: true,
        },
      }),
      prisma.activityParticipationRevision.findMany({
        where: { identity: { activityId: scenario.activityId, memberId } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          identityId: true,
          revision: true,
          statusCode: true,
          sourceCode: true,
          requestKey: true,
          requestHash: true,
        },
      }),
      prisma.capacityReservation.findMany({
        where: { identity: { activityId: scenario.activityId, memberId } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          identityId: true,
          bucketId: true,
          reservationType: true,
          status: true,
          releasedAt: true,
          updatedAt: true,
        },
      }),
      prisma.insuranceEligibilityEvidence.findMany({
        where: { activityRegistration: { activityId: scenario.activityId, memberId } },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          activityRegistrationId: true,
          sourceKind: true,
          memberInsuranceId: true,
          teamInsuranceCoverageId: true,
        },
      }),
      prisma.activityCapacityBucket.findMany({
        where: { activityId: scenario.activityId },
        orderBy: [{ scopeTypeCode: 'asc' }, { scopeId: 'asc' }],
        select: {
          id: true,
          scopeTypeCode: true,
          scopeId: true,
          occupied: true,
          version: true,
          updatedAt: true,
        },
      }),
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: {
          evidenceRevision: true,
          populationRevision: true,
          version: true,
          lastPopulationAt: true,
          updatedAt: true,
        },
      }),
      prisma.auditLog.count(),
      prisma.notificationOutboxIntent.count(),
    ]);
    return {
      activity,
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
      evidence,
      buckets,
      state,
      audits,
      outbox,
    };
  }

  async function seedEmptyHistoricalHeader(
    scenario: Scenario,
    memberId: string,
    kind: 'cancelled' | 'soft-deleted',
  ): Promise<void> {
    const at = new Date('2099-01-01T00:00:00.000Z');
    await prisma.activityRegistration.create({
      data: {
        activityId: scenario.activityId,
        memberId,
        statusCode: kind === 'cancelled' ? 'cancelled' : 'pending',
        currentRevision: 0,
        currentFormVersionId: null,
        statusSummaryCode: kind === 'cancelled' ? 'cancelled' : 'active',
        sourceCode: 'self',
        cancelledAt: kind === 'cancelled' ? at : null,
        deletedAt: kind === 'soft-deleted' ? at : null,
      },
    });
  }

  async function seedSelfIdentity(
    scenario: Scenario,
    memberId: string,
    status: 'pass' | 'rejected' = 'rejected',
    effectiveAt = new Date('2099-01-01T00:00:00.000Z'),
  ): Promise<{ registrationId: string; identityId: string }> {
    const header = await prisma.activityRegistration.create({
      data: {
        activityId: scenario.activityId,
        memberId,
        statusCode: 'pending',
        currentRevision: 1,
        currentFormVersionId: null,
        statusSummaryCode: 'active',
        sourceCode: 'self',
      },
      select: { id: true },
    });
    await prisma.activityRegistrationRevision.create({
      data: {
        registrationId: header.id,
        revision: 1,
        formVersionId: null,
        answersHash: null,
        sourceCode: 'self',
        submittedByUserId: managerUserId,
        submittedAt: effectiveAt,
        reason: null,
      },
    });
    const identity = await prisma.activityParticipationIdentity.create({
      data: {
        activityId: scenario.activityId,
        sessionId: scenario.sessions[0].id,
        registrationId: header.id,
        memberId,
        currentRevision: 1,
        currentStatusCode: status,
        currentPositionId: status === 'pass' ? scenario.sessions[0].positionId : null,
        populationIncluded: status === 'pass',
        version: 7,
      },
      select: { id: true },
    });
    await prisma.activityParticipationRevision.create({
      data: {
        identityId: identity.id,
        revision: 1,
        statusCode: status,
        effectiveAt,
        positionId: status === 'pass' ? scenario.sessions[0].positionId : null,
        createdByUserId: managerUserId,
        sourceCode: 'self',
      },
    });
    return { registrationId: header.id, identityId: identity.id };
  }

  it.each(['cancelled', 'soft-deleted'] as const)(
    'reuses a cancelled onsite head but rejects a %s empty historical header when soft-deleted',
    async (kind) => {
      const scenario = await createScenario();
      const target = await createTarget();
      await seedEmptyHistoricalHeader(scenario, target.id, kind);
      const before = await onsiteHistoricalHeadWriteChain(scenario, target.id);

      const response = await onsite(scenario, {
        memberId: target.id,
        operationKey: 'onsite-' + kind + '-empty-head-new-key-0001',
      });

      if (kind === 'cancelled') {
        expect(response.status).toBe(201);
      } else {
        expectBizError(response, BizCode.ACTIVITY_REGISTRATION_STATUS_INVALID);
        await expect(onsiteHistoricalHeadWriteChain(scenario, target.id)).resolves.toEqual(before);
      }
    },
  );

  it.each(['cancelled', 'soft-deleted'] as const)(
    'replays the exact onsite receipt after its header becomes %s without any new write',
    async (kind) => {
      const scenario = await createScenario();
      const target = await createTarget();
      const body = {
        memberId: target.id,
        operationKey: 'onsite-' + kind + '-historical-replay-0001',
        reason: '历史头精确重放',
      };
      const first = await onsite(scenario, body);
      expect(first.status).toBe(201);
      const registrationId = first.body.data.registrationId as string;
      const at = new Date('2099-01-01T00:00:00.000Z');
      await prisma.activityRegistration.update({
        where: { id: registrationId },
        data:
          kind === 'cancelled'
            ? { statusCode: 'cancelled', statusSummaryCode: 'cancelled', cancelledAt: at }
            : { deletedAt: at },
      });
      const before = await onsiteHistoricalHeadWriteChain(scenario, target.id);

      const replay = await onsite(scenario, body);

      expect(replay.status).toBe(201);
      expect(replay.body.data).toEqual(first.body.data);
      await expect(onsiteHistoricalHeadWriteChain(scenario, target.id)).resolves.toEqual(before);
    },
  );

  it('red-first destination creates one header with three capacity layers and replays 20 concurrent calls exactly', async () => {
    const scenario = await createScenario({
      withPosition: true,
      sessionCount: 2,
      requiresInsurance: true,
    });
    const target = await createTarget();
    expect(await prisma.user.findFirst({ where: { memberId: target.id } })).toBeNull();
    await giveVerifiedInsurance(target.id);
    const before = await onsiteFacts(scenario, target.id);

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        onsite(scenario, {
          memberId: target.id,
          operationKey: 'onsite-concurrent-replay-0001',
          reason: '  现场补录原因  ',
        }),
      ),
    );
    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: 20 }, () => 201),
    );
    const receipt = responses[0].body.data as Record<string, unknown>;
    for (const response of responses) expect(response.body.data).toEqual(receipt);
    expect(receiptKeys(receipt)).toEqual([
      'approvedAt',
      'participationIdentityId',
      'participationRevisionId',
      'positionId',
      'registrationId',
      'registrationRevisionId',
      'sourceCode',
      'statusCode',
    ]);
    expect(receipt).toMatchObject({
      statusCode: 'pass',
      sourceCode: 'onsite',
      positionId: scenario.sessions[0].positionId,
    });

    const firstFacts = await onsiteFacts(scenario, target.id);
    expect(firstFacts).toEqual({
      headers: 1,
      identities: 1,
      registrationRevisions: 1,
      participationRevisions: 1,
      reservations: 3,
      evidence: 1,
      population: { populationRevision: 1, version: 1 },
      audits: before.audits + 1,
      outbox: before.outbox,
    });
    const registration = await prisma.activityRegistration.findUniqueOrThrow({
      where: { id: receipt.registrationId as string },
      select: {
        currentRevision: true,
        sourceCode: true,
        statusCode: true,
        statusSummaryCode: true,
      },
    });
    expect(registration).toEqual({
      currentRevision: 1,
      sourceCode: 'onsite',
      statusCode: 'pass',
      statusSummaryCode: 'active',
    });
    const registrationRevision = await prisma.activityRegistrationRevision.findUniqueOrThrow({
      where: { id: receipt.registrationRevisionId as string },
      select: { sourceCode: true, reason: true, requestKey: true },
    });
    expect(registrationRevision).toEqual({
      sourceCode: 'onsite',
      reason: '现场补录原因',
      requestKey: 'onsite-concurrent-replay-0001',
    });
    const identity = await prisma.activityParticipationIdentity.findUniqueOrThrow({
      where: { id: receipt.participationIdentityId as string },
      select: {
        currentRevision: true,
        currentStatusCode: true,
        currentPositionId: true,
        populationIncluded: true,
        version: true,
        capacityReservationId: true,
      },
    });
    const sessionReservation = await prisma.capacityReservation.findFirstOrThrow({
      where: {
        identityId: receipt.participationIdentityId as string,
        status: 'active',
        reservationType: 'session_participation',
      },
      select: { id: true },
    });
    expect(identity).toEqual({
      currentRevision: 1,
      currentStatusCode: 'pass',
      currentPositionId: scenario.sessions[0].positionId,
      populationIncluded: true,
      version: 1,
      capacityReservationId: sessionReservation.id,
    });
    const participationRevision = await prisma.activityParticipationRevision.findUniqueOrThrow({
      where: { id: receipt.participationRevisionId as string },
      select: { statusCode: true, positionId: true, sourceCode: true, reviewNote: true },
    });
    expect(participationRevision).toEqual({
      statusCode: 'pass',
      positionId: scenario.sessions[0].positionId,
      sourceCode: 'onsite',
      reviewNote: '现场补录原因',
    });
    const buckets = await prisma.activityCapacityBucket.findMany({
      where: { activityId: scenario.activityId },
      select: { scopeTypeCode: true, scopeId: true, occupied: true, version: true },
    });
    const usedScopes = new Set([
      'activity_person:' + scenario.activityId,
      'session_participation:' + scenario.sessions[0].id,
      'position_participation:' + scenario.sessions[0].positionId,
    ]);
    expect(
      buckets
        .filter((bucket) => usedScopes.has(bucket.scopeTypeCode + ':' + bucket.scopeId))
        .map((bucket) => [bucket.occupied, bucket.version]),
    ).toEqual([
      [1, 1],
      [1, 1],
      [1, 1],
    ]);
    const reservationTypes = await prisma.capacityReservation.findMany({
      where: { identityId: receipt.participationIdentityId as string, status: 'active' },
      select: { reservationType: true },
      orderBy: { reservationType: 'asc' },
    });
    expect(reservationTypes.map((row) => row.reservationType)).toEqual([
      'activity_person',
      'position_participation',
      'session_participation',
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        event: 'registration.create',
        resourceId: receipt.registrationId as string,
      },
      select: { context: true },
    });
    expect(audit.context).toMatchObject({
      extra: {
        operation: 'onsite',
        source: 'onsite',
        registrationRevisionId: receipt.registrationRevisionId,
        participationIdentityId: receipt.participationIdentityId,
        participationRevisionId: receipt.participationRevisionId,
      },
    });
    expect(JSON.stringify(audit.context)).not.toMatch(
      /现场补录原因|insurance|answer|attachment|reservation|capacityReservationId/i,
    );

    const conflictBefore = await onsiteFacts(scenario, target.id);
    const conflict = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-concurrent-replay-0001',
      reason: '不同的原因',
    });
    expectBizError(conflict, BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
    await expectNoOnsiteWrites(scenario, target.id, conflictBefore);

    const second = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-insurance-reuse-0002',
      sessionIndex: 1,
      reason: '第二场现场补录',
    });
    expect(second.status).toBe(201);
    expect(second.body.data.registrationId).toBe(receipt.registrationId);
    expect((await onsiteFacts(scenario, target.id)).evidence).toBe(2);
    expect(
      await prisma.insuranceEligibilityEvidence.findMany({
        where: { activityRegistrationId: receipt.registrationId as string },
        orderBy: { createdAt: 'asc' },
        select: { activityRegistrationRevisionId: true },
      }),
    ).toEqual([
      { activityRegistrationRevisionId: receipt.registrationRevisionId },
      { activityRegistrationRevisionId: second.body.data.registrationRevisionId },
    ]);
    expect(
      await prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { populationRevision: true },
      }),
    ).toEqual({ populationRevision: 2 });
  }, 90_000);

  it('can cancel an activity after onsite entries without reverting accepted participants', async () => {
    const scenario = await createScenario({ sessionCount: 2 });
    const target = await createTarget();
    const first = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-cancel-activity-a1',
    });
    const second = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-cancel-activity-b1',
      sessionIndex: 1,
    });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.data.registrationId).toBe(first.body.data.registrationId);

    const cancelled = await request(httpServer(app))
      .patch(`/api/admin/v1/activities/${scenario.activityId}/cancel`)
      .set('Authorization', superAuth)
      .send({ cancelReason: '验收合成活动取消' });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.statusCode).toBe('cancelled');
    const header = await prisma.activityRegistration.findUniqueOrThrow({
      where: { id: first.body.data.registrationId as string },
      select: {
        statusCode: true,
        participationIdentities: { select: { currentStatusCode: true } },
      },
    });
    expect(header).toEqual({
      statusCode: 'pass',
      participationIdentities: [{ currentStatusCode: 'pass' }, { currentStatusCode: 'pass' }],
    });
  });

  it('reuses a safe permanent identity, advances its immutable revision once, and never recreates it', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const seeded = await seedSelfIdentity(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-reuse-rejected-0001',
    });
    expect(response.status).toBe(201);
    expect(response.body.data.registrationId).toBe(seeded.registrationId);
    expect(response.body.data.participationIdentityId).toBe(seeded.identityId);
    expect(response.body.data.positionId).toBeNull();
    const [header, identity, registrationRevision, participationRevision] = await Promise.all([
      prisma.activityRegistration.findUniqueOrThrow({
        where: { id: seeded.registrationId },
        select: { currentRevision: true, sourceCode: true },
      }),
      prisma.activityParticipationIdentity.findUniqueOrThrow({
        where: { id: seeded.identityId },
        select: { currentRevision: true, currentStatusCode: true, version: true },
      }),
      prisma.activityRegistrationRevision.count({
        where: { registrationId: seeded.registrationId },
      }),
      prisma.activityParticipationRevision.count({ where: { identityId: seeded.identityId } }),
    ]);
    expect(header).toEqual({ currentRevision: 2, sourceCode: 'onsite' });
    expect(identity).toEqual({ currentRevision: 2, currentStatusCode: 'pass', version: 8 });
    expect(registrationRevision).toBe(2);
    expect(participationRevision).toBe(2);
  });

  it('rejects an already final pass identity except for the exact idempotent replay', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const first = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-final-state-first-0001',
    });
    expect(first.status).toBe(201);
    const before = await onsiteFacts(scenario, target.id);

    const second = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-final-state-second-0002',
    });
    expectBizError(second, REGISTRATION_MESSAGES.onsiteDuplicate);
    await expectNoOnsiteWrites(scenario, target.id, before);
  });

  function managed(scenario: Scenario) {
    return `/api/app/v1/my/managed-activities/${scenario.activityId}`;
  }

  async function readPunchRules(scenario: Scenario) {
    const reply = await request(httpServer(app))
      .get(`${managed(scenario)}/onsite/sessions/${scenario.sessions[0].id}/punch-events`)
      .set('Authorization', managerAuth)
      .expect(200);
    return reply.body.data.items as Array<{
      eventType: string;
      eventId: string;
      canCorrect: boolean;
    }>;
  }

  function finalCheckout(
    scenario: Scenario,
    items: { participationIdentityId: string; checkOutAt?: string }[],
    operationKey: string,
    auth = managerAuth,
    reason = '按纸质签退表核实',
  ) {
    return request(httpServer(app))
      .post(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/post-end-checkouts`)
      .set('Authorization', auth)
      .send({ items, operationKey, reason });
  }

  async function addOnsite(scenario: Scenario, reason = '纸质签到表核实到场') {
    const target = await createTarget();
    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: `post-end-add-${++sequence}`,
      reason,
    });
    expect(response.status).toBe(201);
    return response.body.data.participationIdentityId as string;
  }

  function sealScenario(scenario: Scenario) {
    return request(httpServer(app))
      .post(`${managed(scenario)}/evidence-seals`)
      .set('Authorization', managerAuth)
      .send({});
  }

  async function checkedIn(
    count: number,
    startAt = new Date(Date.now() - 4 * 3600_000),
    sessionCount = 1,
    withoutPunch = false,
  ) {
    const endAt = new Date(startAt.getTime() + 3 * 3600_000);
    const scenario = await createScenario({ startAt, endAt, withPosition: true, sessionCount });
    // This manager was already assigned at the simulated check-in time.
    await prisma.roleBinding.updateMany({
      where: { scopeActivityId: scenario.activityId, principalId: managerMemberId },
      data: { startedAt: new Date(startAt.getTime() - 1) },
    });
    const ids: string[] = [];
    freezeSystemTime(startAt);
    try {
      const auth = (await loginAs(app, 'onsite-participation-manager')).authHeader;
      for (let n = 0; n < count; n++) {
        const participationIdentityId = await addOnsite(scenario);
        ids.push(participationIdentityId);
        if (withoutPunch) continue;
        await request(httpServer(app))
          .post(`${managed(scenario)}/onsite/sessions/${scenario.sessions[0].id}/proxy-punch`)
          .set('Authorization', auth)
          .send({
            actionCode: 'check_in',
            eventKey: `onsite-in-${++sequence}`,
            participationIdentityId,
            reason: '负责人现场签到',
          })
          .expect(201);
      }
      expectBizError(
        await finalCheckout(
          scenario,
          [{ participationIdentityId: ids[0] }],
          'too-soon-checkout',
          auth,
        ),
        ATTENDANCE_MESSAGES.notYet,
      );
    } finally {
      restoreSystemTime();
    }
    return { scenario, ids, startAt, endAt };
  }

  it('post-end: only responsible staff can close selected open segments, exactly once and without GPS', async () => {
    const { scenario, ids, startAt, endAt } = await checkedIn(2);
    // If a late addition already has an effective check-in (e.g. reconciled
    // from a separate roster), only its checkout is missing, not a paper pair.
    await expect(countUnrecordedWalkIns(prisma, scenario.activityId)).resolves.toBe(0);
    const activityId = scenario.activityId;
    await prisma.activitySession.update({
      where: { id: scenario.sessions[0].id },
      data: { locationRequired: true, longitude: 114, latitude: 22, radiusMeters: 150 },
    });
    const items = [
      { participationIdentityId: ids[0] },
      {
        participationIdentityId: ids[1],
        checkOutAt: new Date(startAt.getTime() + 30 * 60_000).toISOString(),
      },
    ];
    const key = 'post-end-valid-batch';
    expectBizError(await sealScenario(scenario), BizCode.EVIDENCE_SEAL_OPEN_SEGMENT_EXISTS);
    expectBizError(
      await finalCheckout(scenario, items, key, unprivilegedAuth),
      BizCode.RBAC_FORBIDDEN,
    );
    await finalCheckout(scenario, items, key, managerAuth, '  ').expect(400);
    await finalCheckout(scenario, items, key, managerAuth, '长'.repeat(501)).expect(400);
    const before = await prisma.activityEvidenceState.findUniqueOrThrow({ where: { activityId } });
    const [one, two] = await Promise.all([
      finalCheckout(scenario, items, key),
      finalCheckout(scenario, items, key),
    ]);
    expect(one.status).toBe(201);
    expect(two.body.data).toEqual(one.body.data);
    const rows = await prisma.attendancePunchEvent.findMany({
      where: { activityId, eventTypeCode: 'check_out' },
    });
    expect(rows).toHaveLength(2);
    expect(one.body.data.items).toHaveLength(2);
    for (const [index, id] of ids.entries()) {
      const occurredAt = index === 0 ? endAt : new Date(items[1].checkOutAt!);
      const row = rows.find((entry) => entry.participationIdentityId === id)!;
      expect(row).toMatchObject({
        sourceCode: 'proxy',
        operatorUserId: managerUserId,
        operatorMemberId: managerMemberId,
        positionId: scenario.sessions[0].positionId,
        occurredAt,
        longitude: null,
        latitude: null,
        geoVerified: false,
        reason: '【结束后补签退】按纸质签退表核实',
      });
      expect(row.receivedAt.getTime()).toBeGreaterThan(endAt.getTime());
      expect(one.body.data.items[index]).toEqual({
        participationIdentityId: id,
        eventId: row.id,
        occurredAt: occurredAt.toISOString(),
        receivedAt: row.receivedAt.toISOString(),
      });
      expect(
        await prisma.participantServiceSegmentRevision.findFirst({
          where: { participationIdentityId: id, statusCode: 'draft', sourceCloseEventId: row.id },
        }),
      ).toMatchObject({ resultCode: 'valid', checkOutAt: occurredAt });
    }
    expect(
      (await prisma.activityEvidenceState.findUniqueOrThrow({ where: { activityId } }))
        .evidenceRevision,
    ).toBe(before.evidenceRevision + 2);
    expectBizError(
      await finalCheckout(scenario, items.slice(0, 1), key),
      BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
    );
    expectBizError(
      await finalCheckout(scenario, items, key, managerAuth, '不同原因'),
      BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
    );
    expectBizError(
      await finalCheckout(scenario, items, 'post-end-already-done'),
      ATTENDANCE_MESSAGES.noOpen,
      { strictMessage: false },
    );
    await sealScenario(scenario).expect(200);
    expectBizError(
      await finalCheckout(scenario, items, 'post-end-sealed'),
      ATTENDANCE_MESSAGES.sealed,
    );
    expect((await finalCheckout(scenario, items, key)).body.data).toEqual(one.body.data);
    expect(
      await prisma.attendancePunchEvent.count({
        where: { activityId, eventTypeCode: 'check_out' },
      }),
    ).toBe(2);
  });

  it('an attendance-only collaborator can finish a missing checkout without gaining settlement or registration rights', async () => {
    const { scenario, ids, endAt } = await checkedIn(1);
    const { activityId } = scenario;
    const staff = unprivilegedAuth;
    const assignment = await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId,
        memberId: unprivilegedMemberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: false,
        canManageAttendance: true,
        status: 'active',
        assignedByUserId: managerUserId,
        source: 'delegation',
      },
    });
    await prisma.roleBinding.create({
      data: {
        principalType: PrincipalType.MEMBER,
        principalId: unprivilegedMemberId,
        roleId: roleIds['activity-attendance-collaborator'],
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activityId,
        status: BindingStatus.ACTIVE,
        note: 'only attendance',
      },
    });
    const get = (path: string) =>
      request(httpServer(app))
        .get(managed(scenario) + path)
        .set('Authorization', staff);
    const roster = await get(`/sessions/${scenario.sessions[0].id}/attendance-roster`).expect(200);
    expect(roster.body.data).toMatchObject({
      canPostEndCheckout: true,
      items: [{ state: 'present', participationIdentityId: ids[0] }],
    });
    const denied = await get('/settlement');
    expect([403, 404]).toContain(denied.status);
    const add = await onsite(scenario, {
      memberId: (await createTarget()).id,
      operationKey: 'no-registration-access',
      auth: staff,
    });
    expect([403, 404]).toContain(add.status);
    const items = [{ participationIdentityId: ids[0] }];
    const key = 'post-end-attendance-only';
    const saved = await finalCheckout(scenario, items, key, staff).expect(201);
    expect(saved.body.data.items[0].occurredAt).toBe(endAt.toISOString());
    await prisma.activityResponsibilityAssignment.update({
      where: { id: assignment.id },
      data: { canManageAttendance: false, canManageRegistrations: true },
    });
    expectBizError(await finalCheckout(scenario, items, key, staff), BizCode.RBAC_FORBIDDEN);
  });

  it('post-end: invalid rows report their original index and roll back the whole batch, never write early departure', async () => {
    const { scenario, ids, startAt, endAt } = await checkedIn(4);
    const activityId = scenario.activityId;
    const snapshot = async () => ({
      evidence: await prisma.activityEvidenceState.findUniqueOrThrow({ where: { activityId } }),
      events: await prisma.attendancePunchEvent.count({ where: { activityId } }),
      revisions: await prisma.participantServiceSegmentRevision.count({
        where: { identity: { activityId } },
      }),
    });
    const before = await snapshot();
    const res = await finalCheckout(
      scenario,
      [
        { participationIdentityId: ids[0] },
        {
          participationIdentityId: ids[1],
          checkOutAt: new Date(startAt.getTime() + 30 * 60_000 - 1).toISOString(),
        },
        {
          participationIdentityId: ids[2],
          checkOutAt: new Date(endAt.getTime() + 1).toISOString(),
        },
        { participationIdentityId: ids[3], checkOutAt: startAt.toISOString() },
        { participationIdentityId: ids[0] },
        { participationIdentityId: 'not-in-this-roster' },
      ],
      'post-end-errors',
    );
    expectBizError(res, ATTENDANCE_MESSAGES.short, { strictMessage: false });
    expect(res.body.message).toContain('第2项：距签到不足 30 分钟');
    expect(res.body.message).toContain('手工认定');
    expect(res.body.message).toContain('第3项：离开时间');
    expect(res.body.message).toContain('第4项：离开时间');
    expect(res.body.message).toContain('第5项：同一场次');
    expect(res.body.message).toContain('第6项：不在');
    expect(await snapshot()).toEqual(before);
    const roster = await request(httpServer(app))
      .get(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/attendance-roster`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(roster.body.data).toMatchObject({
      canPostEndCheckout: true,
      checkOutDeadline: endAt.toISOString(),
      total: 4,
    });
    expect(roster.body.data.items[0]).toMatchObject({
      state: 'present',
      openCheckInAt: startAt.toISOString(),
      allowedAction: null,
    });
    await prisma.activity.update({ where: { id: activityId }, data: { statusCode: 'completed' } });
    expectBizError(
      await finalCheckout(scenario, [{ participationIdentityId: ids[0] }], 'post-end-completed'),
      BizCode.ACTIVITY_STATUS_INVALID,
    );
  });

  it('allows post-end checkout for a finished session while the activity continues', async () => {
    const { scenario, ids, startAt, endAt } = await checkedIn(1);
    const sessionId = scenario.sessions[0].id;
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: {
        startAt: new Date(startAt.getTime() - 3600_000),
        endAt: new Date(Date.now() + 3600_000),
      },
    });
    const roster = await request(httpServer(app))
      .get(`${managed(scenario)}/sessions/${sessionId}/attendance-roster`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(roster.body.data).toMatchObject({
      attendanceStartAt: startAt.toISOString(),
      checkOutDeadline: endAt.toISOString(),
      canPostEndCheckout: true,
      items: [{ state: 'present', allowedAction: null }],
    });
    const item = { participationIdentityId: ids[0] };
    const live = await request(httpServer(app))
      .post(`${managed(scenario)}/onsite/sessions/${sessionId}/proxy-punch`)
      .set('Authorization', managerAuth)
      .send({
        ...item,
        actionCode: 'check_out',
        eventKey: 'after-session-end',
        reason: '现场签退',
      });
    expectBizError(live, BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW);
    const late = await finalCheckout(
      scenario,
      [{ ...item, checkOutAt: new Date(endAt.getTime() + 1).toISOString() }],
      'outside-session',
    );
    expectBizError(late, ATTENDANCE_MESSAGES.outOfRange, { strictMessage: false });
    const done = await finalCheckout(scenario, [item], 'at-session-end').expect(201);
    expect(done.body.data.items[0].occurredAt).toBe(endAt.toISOString());
  });

  it('post-end: a terminated session uses the termination cutoff, not the original planned end', async () => {
    const { scenario, ids, startAt } = await checkedIn(1);
    const deadline = new Date(startAt.getTime() + 65 * 60_000);
    await prisma.activitySession.update({
      where: { id: scenario.sessions[0].id },
      data: { terminationCheckOutDeadline: deadline },
    });
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'terminated', terminatedAt: startAt },
    });
    const late = await finalCheckout(
      scenario,
      [
        {
          participationIdentityId: ids[0],
          checkOutAt: new Date(deadline.getTime() + 1).toISOString(),
        },
      ],
      'term-overrun',
    );
    expectBizError(late, ATTENDANCE_MESSAGES.outOfRange, { strictMessage: false });
    const done = await finalCheckout(
      scenario,
      [{ participationIdentityId: ids[0] }],
      'term-cutoff',
    ).expect(201);
    expect(done.body.data.items[0].occurredAt).toBe(deadline.toISOString());
  });

  it('uses the live checkout cutoff on earlier sessions and caps a late termination at the activity end', async () => {
    const { scenario, ids, startAt, endAt } = await checkedIn(1);
    const sessionId = scenario.sessions[0].id;
    const { activityId } = scenario;
    const items = [{ participationIdentityId: ids[0] }];
    await prisma.activity.update({
      where: { id: activityId },
      data: { statusCode: 'terminated', terminatedAt: new Date(startAt.getTime() + 3600_000) },
    });
    await prisma.activitySession.update({
      where: { id: sessionId },
      data: {
        checkOutOpenAt: startAt,
        checkOutCloseAt: new Date(startAt.getTime() + 1800_000),
        terminationCheckOutDeadline: null,
      },
    });
    const read = (auth = managerAuth) =>
      request(httpServer(app))
        .get(`${managed(scenario)}/sessions/${sessionId}/attendance-roster`)
        .set('Authorization', auth)
        .expect(200);
    freezeSystemTime(new Date(startAt.getTime() + 2 * 3600_000));
    try {
      const auth = (await loginAs(app, 'onsite-participation-manager')).authHeader;
      const roster = await read(auth);
      expect(roster.body.data).toMatchObject({
        canPostEndCheckout: false,
        checkOutDeadline: endAt.toISOString(),
        items: [{ allowedAction: 'check_out' }],
      });
      expectBizError(
        await finalCheckout(scenario, items, 'before-cutoff', auth),
        ATTENDANCE_MESSAGES.notYet,
      );
    } finally {
      restoreSystemTime();
    }
    await prisma.activitySession.update({
      where: { id: sessionId },
      data: {
        terminationCheckOutDeadline: new Date(endAt.getTime() + 1200_000),
      },
    });
    const roster = await read();
    expect(roster.body.data).toMatchObject({
      canPostEndCheckout: true,
      checkOutDeadline: endAt.toISOString(),
      items: [{ allowedAction: null }],
    });
    const saved = await finalCheckout(scenario, items, 'after-cutoff').expect(201);
    expect(saved.body.data.items[0].occurredAt).toEqual(endAt.toISOString());
  });

  it('resolves a concurrent operation key shared by two activities as one commit and one conflict', async () => {
    const first = await checkedIn(1);
    const second = await checkedIn(1);
    const key = 'two-different-activities';
    const answers = await Promise.all(
      [first, second].map(({ scenario, ids }) =>
        finalCheckout(scenario, [{ participationIdentityId: ids[0] }], key),
      ),
    );
    expect(answers.map((x) => x.status).sort()).toEqual([201, 409]);
    expect(answers.find((x) => x.status === 409)?.body.code).toEqual(
      BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT.code,
    );
    expect(
      await prisma.attendancePunchEvent.count({
        where: {
          participationIdentityId: { in: [...first.ids, ...second.ids] },
          eventTypeCode: 'check_out',
        },
      }),
    ).toBe(1);
  });

  async function makeReviewer(username: string) {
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

  async function verifyApprovalAndPosting(versionId: string) {
    const expectation = await prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: {
        evidenceSealId: true,
        contentHash: true,
        evidenceRevision: true,
        populationRevision: true,
        workflowRevision: true,
      },
    });
    // 仅让这次实际送审人在本场具备两种审核资格，确保拒绝来自自审隔离。
    const submitted = await prisma.attendanceSettlementVersion.findUniqueOrThrow({
      where: { id: versionId },
      select: { createdByUserId: true, settlementRun: { select: { activityId: true } } },
    });
    expect(submitted.createdByUserId).toBe(managerUserId);
    const submitterAuth = managerAuth;
    const reviewerRole = await prisma.rbacRole.create({
      data: { code: 'onsite-self-review-' + ++sequence, displayName: '本场自审隔离测试' },
    });
    for (const action of ['settlement-first-review', 'settlement-final-review']) {
      const code = 'activity.' + action + '.record';
      const permission = await prisma.permission.upsert({
        where: { code },
        update: {},
        create: { code, module: 'activity', action, resourceType: 'record' },
      });
      await prisma.rolePermission.create({
        data: { roleId: reviewerRole.id, permissionId: permission.id },
      });
    }
    await prisma.roleBinding.create({
      data: {
        roleId: reviewerRole.id,
        principalType: PrincipalType.USER,
        principalId: managerUserId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: submitted.settlementRun.activityId,
        status: BindingStatus.ACTIVE,
      },
    });
    const first = await makeReviewer('first-after-' + ++sequence);
    const final = await makeReviewer('final-after-' + ++sequence);
    const { activityId } = submitted.settlementRun;
    await grantReview(app, reviewDepartmentId, activityId, first.id, 'first');
    await grantReview(app, reviewDepartmentId, activityId, final.id, 'final');
    const approve = (stage: 'first' | 'final', auth: string) =>
      request(httpServer(app))
        .post(`/api/admin/v1/attendance-settlements/${versionId}/${stage}-approve`)
        .set('Authorization', auth)
        .send({ operationKey: 'post-end-review-' + ++sequence, ...expectation });
    expectBizError(
      await approve('first', submitterAuth),
      BizCode.SETTLEMENT_SELF_FIRST_REVIEW_FORBIDDEN,
    );
    await approve('first', first.authHeader).expect(200);
    expectBizError(
      await approve('final', first.authHeader),
      BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN,
    );
    expectBizError(
      await approve('final', submitterAuth),
      BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN,
    );
    const approved = await approve('final', final.authHeader).expect(200);
    const postingBatchId = approved.body.data.ledgerPostingBatchId as string;
    const preparation = app.get(LedgerPreparationService);
    const job = await preparation.ensurePrepareJob(postingBatchId);
    const chunks = await prisma.activityBatchJobItem.findMany({ where: { jobId: job.jobId } });
    expect(chunks).toHaveLength(1);
    for (const chunk of chunks) await preparation.prepareChunk(job.jobId, chunk.id);
    await expect(preparation.finalize(job.jobId)).resolves.toMatchObject({ batchStatus: 'ready' });
    await expect(
      app
        .get(LedgerPostingService)
        .commitBatch({ postingBatchId, operationKey: 'post-end-commit-' + ++sequence }, final, {
          requestId: 'after-end',
          ip: null,
          ua: null,
        }),
    ).resolves.toMatchObject({ batchStatus: 'committed', replayed: false });
    return postingBatchId;
  }

  async function ensureTrainingPoints() {
    if (
      !(await prisma.contributionRule.count({
        where: { activityTypeCode: 'training', attendanceRoleCode: 'volunteer' },
      }))
    ) {
      await prisma.contributionRule.create({
        data: {
          activityTypeCode: 'training',
          attendanceRoleCode: 'volunteer',
          pointsBelow: 1,
          status: 'ACTIVE',
        },
      });
    }
  }

  it('imports signed arrival and departure after end without scanning, preserves sources through approval and posting', async () => {
    await ensureTrainingPoints();
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const publishReview = await prisma.activityPublishReview.create({
      data: {
        activityId: scenario.activityId,
        requestType: 'initial',
        requestVersion: 1,
        baseRevision: 0,
        status: 'approved',
        snapshot: {},
        directPublish: true,
        submittedByUserId: managerUserId,
        reviewedByUserId: managerUserId,
        reviewedAt: PAST.startAt,
      },
      select: { id: true },
    });
    await prisma.activityRuleSnapshot.create({
      data: {
        activityId: scenario.activityId,
        workflowRevision: 0,
        resolvedConfig: {},
        snapshotHash: 'a'.repeat(64),
        createdByReviewId: publishReview.id,
      },
    });
    const identityId = await addOnsite(scenario, '纸质表签到第 5 行');
    const root = managed(scenario);
    const csv = [
      'participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy',
      `${identityId},check_in,${PAST.startAt.toISOString()},,,`,
      `${identityId},check_out,${PAST.endAt.toISOString()},,,`,
    ].join('\n');
    const preview = await request(httpServer(app))
      .post(`${root}/onsite/sessions/${scenario.sessions[0].id}/import-previews`)
      .set('Authorization', managerAuth)
      .field('operationKey', 'postend-paper-import-preview')
      .field('reason', '按纸质签到表逐人复核到离时间')
      .attach('file', Buffer.from(csv), { filename: 'postend.csv', contentType: 'text/csv' })
      .expect(({ status, body }) =>
        expect({ status, code: body.code, message: body.message }).toEqual({
          status: 201,
          code: 0,
          message: expect.any(String),
        }),
      );
    const previewUrl = root + '/onsite/import-previews/' + String(preview.body.data.jobId);
    const summary = await request(httpServer(app))
      .get(previewUrl + '?page=1&pageSize=20')
      .set('Authorization', managerAuth)
      .expect(200);
    const { fileDigest, parserVersion, previewHash } = summary.body.data;
    const execute = await request(httpServer(app))
      .post(previewUrl + '/execute')
      .set('Authorization', managerAuth)
      .send({
        operationKey: 'postend-paper-import-execute',
        fileDigest,
        parserVersion,
        previewHash,
      })
      .expect(201);
    await expect(app.get(ActivityBatchWorker).drainOnce()).resolves.toMatchObject({
      jobClaimed: true,
      jobId: execute.body.data.jobId,
      itemsProcessed: 2,
      itemsSkipped: 0,
      itemsFailed: 0,
    });
    const seal = await sealScenario(scenario).expect(200);
    const base = root + '/settlement';
    const generated = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'generate-through-paper' })
      .expect(200);
    const expectedDraftVersion = generated.body.data.settlementVersion as number;
    await request(httpServer(app))
      .patch(base + '/items')
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion,
        reason: '本人确认实际服务 4 小时',
        items: [
          {
            identityId,
            resultCode: 'present',
            recognizedServiceHours: 4,
            recognizedContributionPoints: 1,
          },
        ],
      })
      .expect(200);
    const submitted = await request(httpServer(app))
      .post(base + '/submit')
      .set('Authorization', managerAuth)
      .send({
        expectedDraftVersion,
        operationKey: 'submit-through-paper',
        evidenceSealId: seal.body.data.sealId,
        confirmation: true,
      })
      .expect(200);
    const versionId = submitted.body.data.settlementVersionId as string;
    const detail = await request(httpServer(app))
      .get(`/api/admin/v1/attendance-settlements/${versionId}/review-detail`)
      .set('Authorization', superAuth)
      .expect(200);
    expect(detail.body.data.results.items).toMatchObject([
      {
        participationIdentityId: identityId,
        isOnsite: true,
        reviewNote: '纸质表签到第 5 行',
        serviceHourSources: ['导入'],
        adjustmentReason: '本人确认实际服务 4 小时',
      },
    ]);
    const postingBatchId = await verifyApprovalAndPosting(versionId);
    const rows = await prisma.participationLedgerEntry.findMany({ where: { postingBatchId } });
    expect(rows.reduce((sum, entry) => sum + Number(entry.serviceHoursDelta), 0)).toBe(4);
    expect(rows.reduce((sum, entry) => sum + Number(entry.recognizedPointsDelta), 0)).toBe(1);
  });

  it('posts a confirmed checkout only after two independent approvals and then permits completion', async () => {
    const { scenario, ids } = await checkedIn(1, PAST.startAt);
    const items = [{ participationIdentityId: ids[0] }];
    await ensureTrainingPoints();
    await finalCheckout(scenario, items, 'post-through-ledger').expect(201);
    const seal = await sealScenario(scenario).expect(200);
    const base = managed(scenario) + '/settlement';
    const generated = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'generate-through-ledger' })
      .expect(200);
    const expectedDraftVersion = generated.body.data.settlementVersion as number;
    await request(httpServer(app))
      .patch(base + '/items')
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion,
        reason: '本人确认实际服务 3 小时',
        items: [
          {
            identityId: ids[0],
            resultCode: 'present',
            recognizedServiceHours: 3,
            recognizedContributionPoints: 1,
          },
        ],
      })
      .expect(200);
    const submitted = await request(httpServer(app))
      .post(base + '/submit')
      .set('Authorization', managerAuth)
      .send({
        expectedDraftVersion,
        operationKey: 'submit-through-ledger',
        evidenceSealId: seal.body.data.sealId,
        confirmation: true,
      })
      .expect(({ status, body }) =>
        expect({ status, code: body.code, message: body.message }).toMatchObject({ status: 200 }),
      );
    const postingBatchId = await verifyApprovalAndPosting(
      submitted.body.data.settlementVersionId as string,
    );
    const where = { postingBatchId };
    const before = await prisma.participationLedgerEntry.findMany({
      where,
      orderBy: { id: 'asc' },
    });
    expect(before.length).toBeGreaterThan(0);
    expect(before.reduce((sum, entry) => sum + Number(entry.serviceHoursDelta), 0)).toBe(3);
    expect(before.reduce((sum, entry) => sum + Number(entry.recognizedPointsDelta), 0)).toBe(1);
    await request(httpServer(app))
      .post(`/api/admin/v1/activities/${scenario.activityId}/complete`)
      .set('Authorization', superAuth)
      .send({})
      .expect(200);
    expect(
      await prisma.participationLedgerEntry.findMany({ where, orderBy: { id: 'asc' } }),
    ).toEqual(before);
    expect(
      (await prisma.activity.findUniqueOrThrow({ where: { id: scenario.activityId } })).statusCode,
    ).toBe('completed');
  });

  it('requires a regenerated draft after resealing instead of accepting stale manual decisions', async () => {
    const {
      scenario,
      ids: [identityId],
    } = await checkedIn(1, undefined, 1, true);
    const { activityId } = scenario;
    await sealScenario(scenario).expect(200);
    const base = managed(scenario) + '/settlement';
    const generated = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'paper-reseal-draft' })
      .expect(200);
    const expectedDraftVersion = generated.body.data.settlementVersion as number;
    const read = () =>
      request(httpServer(app)).get(base).set('Authorization', superAuth).expect(200);
    expect((await read()).body.data.canEditDraftItems).toBe(true);
    await prisma.activityEvidenceState.update({
      where: { activityId },
      data: { evidenceRevision: { increment: 1 } },
    });
    expect((await read()).body.data.canEditDraftItems).toBe(false);
    await sealScenario(scenario).expect(200);
    const current = (await read()).body.data;
    expect(current.canEditDraftItems).toBe(false);
    expect(current.gaps).toContainEqual(
      expect.objectContaining({ gapCode: 'draft_version_stale' }),
    );
    const item = {
      resultCode: 'present',
      recognizedServiceHours: 1,
      recognizedContributionPoints: 1,
    };
    const change = { expectedDraftVersion, reason: '旧草稿不得保存认定' };
    for (const batch of [true, false]) {
      expectBizError(
        await request(httpServer(app))
          .patch(batch ? base + '/items' : base + '/items/' + identityId)
          .set('Authorization', superAuth)
          .send(batch ? { ...change, items: [{ identityId, ...item }] } : { ...change, ...item }),
        BizCode.SETTLEMENT_DRAFT_EVIDENCE_SEAL_STALE,
      );
    }
    expect((await read()).body.data.draft).toEqual(current.draft);
  });

  function attendanceRecord(
    scenario: Scenario,
    items: object[],
    operationKey: string,
    mode = 'paper',
    confirmed = true,
    auth = managerAuth,
  ) {
    return request(httpServer(app))
      .post(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/manual-attendance`)
      .set('Authorization', auth)
      .send({ items, operationKey, mode, confirmed, reason: '已核对纸质表和本人到离时间' });
  }

  it('refuses mobile completion without a linked owner, before posting and after early termination', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const complete = (auth: string) =>
      request(httpServer(app))
        .post(managed(scenario) + '/complete')
        .set('Authorization', auth);
    expectBizError(await complete(unlinkedAuth), BizCode.FORBIDDEN);
    expectBizError(await complete(unprivilegedAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await complete(superAuth), BizCode.RBAC_FORBIDDEN);
    expectBizError(await complete(managerAuth), ATTENDANCE_MESSAGES.complete);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'terminated', terminatedAt: PAST.endAt },
    });
    expectBizError(await complete(managerAuth), BizCode.ACTIVITY_STATUS_INVALID);
    expect(
      (await prisma.activity.findUniqueOrThrow({ where: { id: scenario.activityId } })).statusCode,
    ).toBe('terminated');
  });

  it('已录取队员误记到场，按原因逐笔作废后仍须由人确认请假', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const { identityId } = await seedSelfIdentity(
      scenario,
      (await createTarget()).id,
      'pass',
      PAST.startAt,
    );
    await attendanceRecord(
      scenario,
      [
        {
          participationIdentityId: identityId,
          checkInAt: PAST.startAt.toISOString(),
          checkOutAt: PAST.endAt.toISOString(),
        },
      ],
      'paper-wrong-person',
    ).expect(201);
    const where = { participationIdentityId: identityId };
    const original = await prisma.attendancePunchEvent.findMany({
      where,
      orderBy: { occurredAt: 'desc' },
    });
    expect(original.map((e) => e.eventTypeCode)).toEqual(['check_out', 'check_in']);
    for (const event of original) {
      await request(httpServer(app))
        .post(managed(scenario) + '/onsite/punch-events/' + event.id + '/void')
        .set('Authorization', managerAuth)
        .send({ operationKey: 'void-wrong-' + event.id, reason: '核对原表，误记到场' })
        .expect(201);
    }
    const facts = await prisma.attendancePunchEvent.findMany({ where, orderBy: { id: 'asc' } });
    expect(facts).toHaveLength(4);
    for (const event of original) {
      expect(facts).toContainEqual(event);
      expect(facts).toContainEqual(
        expect.objectContaining({
          eventTypeCode: 'void',
          supersedesEventId: event.id,
          operatorUserId: managerUserId,
          receivedAt: expect.any(Date),
          reason: '核对原表，误记到场',
        }),
      );
    }
    const base = managed(scenario) + '/settlement';
    await sealScenario(scenario).expect(200);
    const generated = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'corrected-leave-draft' })
      .expect(200);
    const read = async () =>
      (
        await request(httpServer(app))
          .get(base + '/items')
          .set('Authorization', superAuth)
          .expect(200)
      ).body.data.items[0];
    expect(await read()).toMatchObject({ identityId, decisionCode: 'pending', resultCode: null });
    await request(httpServer(app))
      .patch(base + '/items/' + identityId)
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion: generated.body.data.settlementVersion,
        resultCode: 'leave',
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
        reason: '请假已核实',
      })
      .expect(200);
    expect(await read()).toMatchObject({
      identityId,
      resultCode: 'leave',
      recognizedServiceHours: 0,
      recognizedContributionPoints: 0,
    });
    expect(await prisma.attendancePunchEvent.findMany({ where, orderBy: { id: 'asc' } })).toEqual(
      facts,
    );
  });

  async function paperDraft(tag: string) {
    await ensureTrainingPoints();
    const scenario = await createScenario({
      startAt: new Date('2020-12-15T19:00:00+08:00'),
      endAt: new Date('2020-12-16T02:00:00+08:00'),
      withPosition: true,
    });
    const { activityId } = scenario;
    // 精简夹具未带正式负责人的编辑码，只在本活动授给这位负责人。
    const edit = await prisma.permission.upsert({
      where: { code: 'activity.settlement-update-draft.record' },
      update: {},
      create: {
        code: 'activity.settlement-update-draft.record',
        module: 'activity',
        action: 'settlement-update-draft',
        resourceType: 'record',
      },
    });
    const editor = await prisma.rbacRole.create({
      data: { code: 'paper-award-owner-' + tag, displayName: '本场纸表认定测试' },
    });
    await prisma.rolePermission.create({ data: { roleId: editor.id, permissionId: edit.id } });
    await prisma.roleBinding.create({
      data: {
        roleId: editor.id,
        principalType: PrincipalType.MEMBER,
        principalId: managerMemberId,
        scopeType: BindingScopeType.ACTIVITY,
        scopeActivityId: activityId,
        status: BindingStatus.ACTIVE,
      },
    });
    const base = managed(scenario) + '/settlement';
    const ids = [await addOnsite(scenario), await addOnsite(scenario), await addOnsite(scenario)];
    const record = (hours: number[], key: string) =>
      attendanceRecord(
        scenario,
        hours.map((hour, index) => ({
          participationIdentityId: ids[index],
          checkInAt: '2020-12-15T' + hour + ':00:00+08:00',
          checkOutAt: '2020-12-16T02:00:00+08:00',
        })),
        key,
      ).expect(201);
    const generate = async () =>
      (
        await request(httpServer(app))
          .post(base + '/generate')
          .set('Authorization', managerAuth)
          .send({ operationKey: 'award-generate-' + ++sequence })
          .expect(200)
      ).body.data.settlementVersion as number;
    const read = async () =>
      (
        await request(httpServer(app))
          .get(base + '/items')
          .set('Authorization', managerAuth)
          .expect(200)
      ).body.data.items as Array<{ identityId: string }>;
    const row = (
      identityId: string,
      recognizedServiceHours: number,
      recognizedContributionPoints: number,
    ) => ({
      identityId,
      resultCode: 'present',
      recognizedServiceHours,
      recognizedContributionPoints,
    });
    const batch = (expectedDraftVersion: number, items: ReturnType<typeof row>[]) =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', managerAuth)
        .send({ expectedDraftVersion, items, reason: '复核纸表' })
        .expect(200);
    await record([21, 21, 21], 'award-original-' + tag);
    const original = await prisma.attendancePunchEvent.findMany({
      where: { activityId },
      orderBy: { id: 'asc' },
    });
    expect(original).toHaveLength(6);
    const seal = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    const version = await generate();
    await batch(
      version,
      ids.map((id) => row(id, 5, 2)),
    );
    return {
      scenario,
      activityId,
      base,
      ids,
      record,
      generate,
      read,
      row,
      batch,
      original,
      seal,
      version,
      editor,
    };
  }

  function submitReplayCount(activityId: string, operationKey: string) {
    return prisma.auditLog.count({
      where: {
        resourceId: activityId,
        event: 'activity.publish',
        success: true,
        AND: [
          { context: { path: ['extra', 'operation'], equals: 'settlement-submit' } },
          { context: { path: ['extra', 'operationKey'], equals: operationKey } },
          { context: { path: ['extra', 'replayed'], equals: true } },
        ],
      },
    });
  }

  // 首次和退回重提复用同一纸表保存流程，第三人未核分。
  it.each([false, true])(
    '同稿改说明使旧整稿确认失效，刷新主动确认才复制，重提=%s',
    async (again) => {
      const tag = again ? 'confirm-return' : 'confirm-first';
      const review = again ? await paperReview(tag) : undefined;
      const info = review ?? (await paperDraft(tag));
      const { activityId, base, ids, version, seal, editor } = info;
      let returnedId: string | null = null;
      if (review) {
        expect((await review.sendBack('请重核末行说明')).status).toBe(200);
        returnedId = review.revised;
      }
      const target = ids[2];
      await prisma.activityResponsibilityAssignment.create({
        data: {
          activityId,
          memberId: unprivilegedMemberId,
          responsibilityType: 'collaborator',
          canManageRegistrations: false,
          canManageAttendance: true,
          status: 'active',
          assignedByUserId: managerUserId,
          source: 'delegation',
        },
      });
      // 精简种子缺 update-draft，复用该活动只含此码的测试角色，不加其他权限。
      await prisma.roleBinding.create({
        data: {
          principalType: PrincipalType.MEMBER,
          principalId: unprivilegedMemberId,
          roleId: editor.id,
          scopeType: BindingScopeType.ACTIVITY,
          scopeActivityId: activityId,
          status: BindingStatus.ACTIVE,
        },
      });
      const draftId = (
        await request(httpServer(app)).get(base).set('Authorization', managerAuth).expect(200)
      ).body.data.draft.id as string;
      const detail = (auth: string) =>
        request(httpServer(app))
          .get(base + '/versions/' + draftId)
          .set('Authorization', auth);
      const on = { includeDraftConfirmation: 'true' };
      const denied = await detail(unprivilegedAuth).query(on);
      expectBizError(denied, BizCode.RBAC_FORBIDDEN);
      expect(denied.text).not.toContain('复核纸表');
      expect(denied.text).not.toContain(target);
      expect(denied.text).not.toContain('draftConfirmation');
      for (const query of [{}, { includeDraftConfirmation: 'false' }]) {
        const response = await detail(managerAuth).query(query).expect(200);
        expect(response.body.data).not.toHaveProperty('draftConfirmation');
      }
      await detail(managerAuth).query({ includeDraftConfirmation: '1' }).expect(400);
      const read = async () => {
        const {
          body: { data },
        } = await detail(managerAuth).query(on).expect(200);
        expect(data.version).toMatchObject({ id: draftId, version, evidenceSealId: seal });
        expect(data.draftConfirmation.returnedVersionId).toBe(returnedId);
        expect(data.draftConfirmation.items).toHaveLength(3);
        return data.draftConfirmation as {
          hash: string;
          items: { identityId: string; adjustmentReason: string }[];
        };
      };
      const before = await read();
      expect(before.items.find((r) => r.identityId === target)?.adjustmentReason).toBe('复核纸表');
      const reason = '协办复核，补充说明';
      const save = (reason: string, auth = unprivilegedAuth) =>
        request(httpServer(app))
          .patch(base + '/items/' + target)
          .set('Authorization', auth)
          .send({
            expectedDraftVersion: version,
            recognizedServiceHours: 5,
            resultCode: 'present',
            reason,
          })
          .expect(200);
      await save(reason);
      const state = async () => ({
        replays: await submitReplayCount(activityId, 'confirm-' + tag),
        run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
          where: { activityId },
          include: {
            versions: {
              orderBy: { version: 'asc' },
              include: { resultRevisions: { orderBy: { id: 'asc' } } },
            },
          },
        }),
        audits: await prisma.auditLog.count({
          where: {
            resourceId: activityId,
            event: 'activity.publish',
            success: true,
            AND: [
              { context: { path: ['extra', 'operation'], equals: 'settlement-submit' } },
              { context: { path: ['extra', 'replayed'], equals: false } },
            ],
          },
        }),
        intents: await prisma.notificationOutboxIntent.count({
          where: { aggregateId: activityId, eventKey: { startsWith: 'settlement-submit:' } },
        }),
      });
      const post = (expectedDraftHash: unknown) =>
        request(httpServer(app))
          .post(base + (returnedId ? '/versions/' + returnedId + '/resubmit' : '/submit'))
          .set('Authorization', managerAuth)
          .send({
            operationKey: 'confirm-' + tag,
            expectedDraftVersion: version,
            evidenceSealId: seal,
            confirmation: true,
            expectedDraftHash,
          });
      const prior = await state();
      expectBizError(
        await post(before.hash),
        BizCode.SETTLEMENT_SUBMIT_EXPECTED_DRAFT_VERSION_MISMATCH,
      );
      expect(await state()).toEqual(prior);
      for (const invalid of [
        null,
        '',
        false,
        0,
        ['a'.repeat(64)],
        'A'.repeat(64),
        '0'.repeat(63),
      ]) {
        await post(invalid).expect(400);
      }
      expect(await state()).toEqual(prior);
      const edited = await read();
      expect(edited.hash).not.toBe(before.hash);
      // 回改原值后，旧确认也不能复用。比较的是保存后的完整数据库状态。
      await save('复核纸表', managerAuth);
      const reverted = await read();
      expect(reverted.items).toEqual(before.items);
      expect(reverted.hash).not.toBe(before.hash);
      const afterRevert = await state();
      expectBizError(
        await post(before.hash),
        BizCode.SETTLEMENT_SUBMIT_EXPECTED_DRAFT_VERSION_MISMATCH,
      );
      expect(await state()).toEqual(afterRevert);
      await save(reason);
      const saved = await read();
      const revision = async () => {
        const result = await prisma.participantSettlementResultRevision.findFirstOrThrow({
          where: { settlementVersionId: draftId, participationIdentityId: target },
          select: { revision: true },
        });
        return result.revision;
      };
      const priorRevision = await revision();
      await save(reason);
      expect(await revision()).toBe(priorRevision + 1);
      const unchanged = await state();
      expectBizError(
        await post(saved.hash),
        BizCode.SETTLEMENT_SUBMIT_EXPECTED_DRAFT_VERSION_MISMATCH,
      );
      expect(await state()).toEqual(unchanged);
      const fresh = await read();
      expect(fresh.items).toEqual(saved.items);
      expect(fresh.hash).not.toBe(saved.hash);
      expect(fresh.hash).not.toBe(before.hash);
      expect(fresh.items.find((r) => r.identityId === target)?.adjustmentReason).toBe(reason);
      const sent = (await post(fresh.hash).expect(200)).body.data;
      const next = await state();
      expect(next.replays).toBe(0);
      expect(next.audits).toBe(prior.audits + 1);
      expect(next.intents).toBe(prior.intents + 1);
      expect(next.run.versions).toHaveLength(prior.run.versions.length + 1);
      const copy = next.run.versions.find(
        (v) => v.id === sent.settlementVersionId,
      )!.resultRevisions;
      expect(copy).toHaveLength(3);
      expect(copy.find((r) => r.participationIdentityId === target)?.adjustmentReason).toBe(reason);
      expect(
        ids.map((id) =>
          Number(copy.find((r) => r.participationIdentityId === id)?.recognizedContributionPoints),
        ),
      ).toEqual(again ? [0, 3, 2] : [2, 2, 2]);
      expect((await post(fresh.hash).expect(200)).body.data).toMatchObject({
        replayed: true,
        settlementVersionId: sent.settlementVersionId,
      });
      expectBizError(await post(saved.hash), BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT);
      const other = await request(httpServer(app))
        .post(base + (returnedId ? '/versions/' + returnedId + '/resubmit' : '/submit'))
        .set('Authorization', unprivilegedAuth)
        .send({
          operationKey: 'confirm-' + tag,
          expectedDraftVersion: version,
          evidenceSealId: seal,
          confirmation: true,
          expectedDraftHash: fresh.hash,
        });
      expectBizError(other, BizCode.RBAC_FORBIDDEN);
      expect(other.text).not.toContain(sent.settlementVersionId);
      expect(other.text).not.toContain(reason);
      expect(await state()).toEqual({ ...next, replays: 1 });
    },
  );

  it.each([false, true])('升级前四字段摘要旧单按原号恢复，重提=%s', async (again) => {
    const review = again ? await paperReview('old-return') : undefined;
    const { activityId, base, version, seal } = review ?? (await paperDraft('old-format'));
    if (review) expect((await review.sendBack('历史重提核对')).status).toBe(200);
    const returned = review?.revised ?? null;
    const operationKey = again ? 'legacy-return-before-whole' : 'legacy-before-whole-draft';
    const original = {
      expectedDraftVersion: version,
      evidenceSealId: seal,
      operationKey,
      confirmation: true,
    };
    // 固定 03df0be2 的排序和字段，禁止调用新端摘要函数生成旧预期。
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          action: 'settlement-submit',
          activityId,
          confirmation: true,
          evidenceSealId: seal,
          expectedDraftVersion: version,
          operationKey,
        }),
        'utf8',
      )
      .digest('hex');
    const actor = await prisma.user.findUniqueOrThrow({
      where: { id: managerUserId },
      select: { id: true, username: true, role: true, status: true, memberId: true },
    });
    // 隔离历史前置。真实服务创建版本及副本，注入旧摘要，不更新任何既存版本。
    const accepted = await app.get(SettlementSubmitService).submit(
      {
        activityId,
        operationKey,
        requestHash,
        expectedDraftVersion: version,
        expectedEvidenceSealId: seal,
        expectedReturnedVersionId: returned,
      },
      actor,
      { requestId: 'old-format-receipt', ip: null, ua: null },
    );
    const read = async () => ({
      replays: await submitReplayCount(activityId, operationKey),
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { activityId },
        include: {
          versions: {
            orderBy: { version: 'asc' },
            include: { resultRevisions: { orderBy: { id: 'asc' } } },
          },
        },
      }),
      intents: await prisma.notificationOutboxIntent.count({ where: { aggregateId: activityId } }),
      writes: await prisma.auditLog.count({
        where: {
          resourceId: activityId,
          success: true,
          event: 'activity.publish',
          AND: [
            { context: { path: ['extra', 'operation'], equals: 'settlement-submit' } },
            { context: { path: ['extra', 'replayed'], equals: false } },
          ],
        },
      }),
    });
    const prior = await read();
    expect(prior.run.versions.find((v) => v.id === accepted.settlementVersionId)?.requestHash).toBe(
      requestHash,
    );
    expect(prior.writes).toBe(again ? 2 : 1);
    expect(prior.replays).toBe(0);
    const post = () =>
      request(httpServer(app))
        .post(base + (returned ? '/versions/' + returned + '/resubmit' : '/submit'))
        .set('Authorization', managerAuth);
    expect((await post().send(original).expect(200)).body.data).toMatchObject({
      replayed: true,
      settlementVersionId: accepted.settlementVersionId,
      contentHash: accepted.contentHash,
    });
    expectBizError(
      await post().send({ ...original, expectedDraftHash: 'a'.repeat(64) }),
      BizCode.SETTLEMENT_SUBMIT_OPERATION_KEY_CONFLICT,
    );
    expect(await read()).toEqual({ ...prior, replays: 1 });
  });

  // 四个纸表场景共用本套专属一审员，首次使用时登录，审核权限仍按活动逐一授予。
  let paperFirstReviewer: ReturnType<typeof makeReviewer> | undefined;

  async function paperReview(tag: string) {
    const {
      scenario,
      activityId,
      base,
      ids,
      record,
      generate,
      read,
      row,
      batch,
      original,
      seal,
      version,
      editor,
    } = await paperDraft(tag);
    const submitted = (
      await request(httpServer(app))
        .post(base + '/submit')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion: version,
          evidenceSealId: seal,
          operationKey: 'award-submit-' + tag,
          confirmation: true,
        })
        .expect(200)
    ).body.data.settlementVersionId as string;
    const snapshot = (id: string) =>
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
    const review = (id: string, action: string, auth: string) =>
      request(httpServer(app))
        .post('/api/admin/v1/attendance-settlements/' + id + '/' + action)
        .set('Authorization', auth);
    paperFirstReviewer ??= makeReviewer('paper-first-reviewer');
    const first = await paperFirstReviewer;
    await grantReview(app, reviewDepartmentId, activityId, first.id, 'first');
    const revised = (
      await review(submitted, 'first-approve', first.authHeader)
        .send({
          ...(await snapshot(submitted)),
          operationKey: 'award-first-' + tag,
          contributionChanges: [0, 3].map((recognizedContributionPoints, i) => ({
            participationIdentityId: ids[i],
            recognizedContributionPoints,
            reason: '一审核定',
          })),
        })
        .expect(200)
    ).body.data.settlementVersionId as string;
    const final = await makeReviewer('award-final-' + tag);
    await grantReview(app, reviewDepartmentId, activityId, final.id, 'final');
    const sendBack = async (note: string) =>
      review(revised, 'final-return', final.authHeader).send({
        ...(await snapshot(revised)),
        operationKey: 'award-final-' + tag,
        note,
      });
    const history = () =>
      prisma.participantSettlementResultRevision.findMany({
        where: { settlementVersionId: { in: [submitted, revised] } },
        orderBy: { id: 'asc' },
      });
    return {
      editor,
      scenario,
      activityId,
      base,
      ids,
      record,
      generate,
      read,
      row,
      batch,
      original,
      seal,
      version,
      submitted,
      snapshot,
      review,
      first,
      revised,
      sendBack,
      history,
    };
  }

  it('仅补说明直接重提，终退同步、工作稿、摘要与实际副本一致，事务失败后可按原号恢复', async () => {
    const {
      activityId,
      base,
      ids,
      read,
      original,
      seal,
      version,
      submitted,
      snapshot,
      review,
      first,
      revised,
      sendBack,
      history,
    } = await paperReview('direct');
    const prior = await history();
    const before = async () => ({
      run: await prisma.attendanceSettlementRun.findUniqueOrThrow({
        where: { activityId },
        include: {
          versions: {
            orderBy: { version: 'asc' },
            include: { resultRevisions: { orderBy: { id: 'asc' } } },
          },
        },
      }),
      intents: await prisma.notificationOutboxIntent.count({ where: { aggregateId: activityId } }),
      votes: await prisma.settlementReviewAction.count({ where: { settlementVersionId: revised } }),
    });
    const frozen = await before();
    const audit = jest
      .spyOn(app.get(SettlementReviewAuditRecorder), 'log')
      .mockRejectedValueOnce(new Error('rollback after draft synchronization'));
    const note = '请补充说明';
    try {
      expect((await sendBack(note)).status).toBe(500);
      expect(audit).toHaveBeenCalledTimes(1);
    } finally {
      audit.mockRestore();
    }
    expect(await before()).toEqual(frozen);
    expect((await sendBack(note)).status).toBe(200);
    const returned = await before();
    expect((await sendBack(note)).status).toBe(200);
    expect(await before()).toEqual(returned);
    const workbench = await request(httpServer(app))
      .get(base)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(workbench.body.data.draft).toMatchObject({ version, evidenceSealId: seal });
    expect(workbench.body.data.submitted).toMatchObject({ id: revised, statusCode: 'returned' });
    const detail = await request(httpServer(app))
      .get(base + '/versions/' + revised)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(detail.body.data.version.returnReason).toBe(note);
    const items = await read();
    for (const [i, id] of ids.entries()) {
      expect(items.find((r) => r.identityId === id)).toMatchObject({
        recognizedServiceHours: 5,
        recognizedContributionPoints: [0, 3, 2][i],
        adjustmentReason: i < 2 ? '一审核定' : '复核纸表',
      });
    }
    const submit = (id: string, key: string) =>
      request(httpServer(app))
        .post(base + '/versions/' + id + '/resubmit')
        .set('Authorization', managerAuth)
        .send({
          operationKey: key,
          expectedDraftVersion: version,
          evidenceSealId: seal,
          confirmation: true,
        });
    const key = 'direct-carry-retry';
    const sent = (await submit(revised, key).expect(200)).body.data as {
      settlementVersionId: string;
    };
    expect(sent).toMatchObject({
      priorVersionId: revised,
      contentHash: (await snapshot(revised)).contentHash,
      replayed: false,
    });
    expect((await submit(revised, key).expect(200)).body.data).toMatchObject({
      settlementVersionId: sent.settlementVersionId,
      replayed: true,
    });
    const copied = await prisma.participantSettlementResultRevision.findMany({
      where: { settlementVersionId: sent.settlementVersionId },
    });
    expect(copied).toHaveLength(3);
    for (const [i, id] of ids.entries()) {
      const row = copied.find((r) => r.participationIdentityId === id)!;
      expect(row.recognizedServiceHours.toNumber()).toBe(5);
      expect(row.recognizedContributionPoints.toNumber()).toBe([0, 3, 2][i]);
      expect(row.adjustmentReason).toBe(i < 2 ? '一审核定' : '复核纸表');
    }
    expect((await before()).intents).toBe(returned.intents + 1);
    await review(sent.settlementVersionId, 'first-return', first.authHeader)
      .send({
        ...(await snapshot(sent.settlementVersionId)),
        operationKey: 'direct-next-return',
        note: '第二轮补充说明',
      })
      .expect(200);
    expect(await read()).toEqual(items);
    expect(await history()).toEqual(prior);
    expect(
      await prisma.attendancePunchEvent.findMany({ where: { activityId }, orderBy: { id: 'asc' } }),
    ).toEqual(original);
    expect(
      await prisma.ledgerPostingBatch.count({ where: { settlementRun: { activityId } } }),
    ).toBe(0);
    expect(submitted).not.toBe(revised);
  });

  it('终审退回后作废原到离并补纸表，待确认不代认，逐人及混批确认都保留逐人核分', async () => {
    const {
      scenario,
      activityId,
      base,
      ids,
      record,
      generate,
      read,
      row,
      batch,
      original,
      seal,
      revised,
      sendBack,
      history,
    } = await paperReview('replace');
    const result = await sendBack('请复核到离');
    expect(result.status).toBe(200);
    expect(result.body.data.settlementVersionId).toBe(revised);
    const before = await history();
    await request(httpServer(app))
      .post(managed(scenario) + '/evidence-seals/unlock')
      .set('Authorization', managerAuth)
      .send({ expectedSealId: seal })
      .expect(200);
    for (const event of original
      .filter((e) => e.participationIdentityId !== ids[2])
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())) {
      await request(httpServer(app))
        .post(managed(scenario) + '/onsite/punch-events/' + event.id + '/void')
        .set('Authorization', managerAuth)
        .send({ operationKey: 'award-void-' + ++sequence, reason: '按原始记录更正' })
        .expect(201);
    }
    await record([20, 22], 'award-replaced');
    const freshSeal = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    const expectedDraftVersion = await generate();
    const pending = await read();
    for (const [index, limit] of [6, 4].entries()) {
      expect(pending.find((r) => r.identityId === ids[index])).toMatchObject({
        decisionCode: 'pending',
        recognizedContributionPoints: null,
        recognizedServiceHours: null,
        evidenceHoursLimit: limit,
      });
    }
    // 有效版本也不能拿旧的 5 小时覆盖更正结果。第二人不符则第一人也不确认。
    for (const [index, hours] of [6, 4].entries()) {
      const { identityId: target, ...stale } = row(ids[index], 5, 2);
      const single = await request(httpServer(app))
        .patch(base + '/items/' + target)
        .set('Authorization', managerAuth)
        .send({ expectedDraftVersion, ...stale, reason: '旧页核对' });
      expect(single.status).toBe(400);
      expect(single.body.message).toContain('刷新');
      const mixed = await request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          items: [row(ids[2], 5, 2), row(target, 5, 2)],
          reason: '旧页核对',
        });
      expect(mixed.status).toBe(400);
      expect(mixed.body.message).toContain('第2项');
      expect(mixed.body.message).toContain('刷新');
      const reopened = await read();
      expect(reopened).toEqual(pending);
      expect(reopened.find((r) => r.identityId === target)).toMatchObject({
        evidenceHoursLimit: hours,
      });
      expect(await history()).toEqual(before);
    }
    const confirm = (hours: number) => ({
      resultCode: 'present',
      recognizedServiceHours: hours,
    });
    const paperBatch = (hours: number) =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          reason: '逐项核对纸表',
          items: [
            { identityId: ids[0], ...confirm(6) },
            { identityId: ids[1], ...confirm(hours) },
          ],
        });
    const rejected = await paperBatch(5).expect(400);
    expect(rejected.body.message).toContain('第2项');
    expect(await read()).toEqual(pending);
    for (const invalid of [null, '', ' ', false]) {
      await request(httpServer(app))
        .patch(base + '/items/' + ids[0])
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          ...confirm(6),
          recognizedContributionPoints: invalid,
          reason: '核对纸表',
        })
        .expect(400);
      await request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          items: [{ identityId: ids[0], ...confirm(6), recognizedContributionPoints: invalid }],
          reason: '核对纸表',
        })
        .expect(400);
    }
    expect(await read()).toEqual(pending);
    const omitted = await request(httpServer(app))
      .patch(base + '/items/' + ids[0])
      .set('Authorization', managerAuth)
      .send({ expectedDraftVersion, ...confirm(6), reason: '核对纸表' })
      .expect(200);
    expect(omitted.body.data).toMatchObject({
      identityId: ids[0],
      recognizedServiceHours: 6,
      recognizedContributionPoints: 0,
    });
    const { identityId, ...item } = row(ids[0], 6, 2);
    await request(httpServer(app))
      .patch(base + '/items/' + identityId)
      .set('Authorization', managerAuth)
      .send({ expectedDraftVersion, ...item, reason: '与纸表一致' })
      .expect(200);
    expect((await read()).find((r) => r.identityId === identityId)).toMatchObject({
      recognizedContributionPoints: 0,
      recognizedServiceHours: 6,
    });
    const reopen = async () =>
      (await request(httpServer(app)).get(base).set('Authorization', managerAuth).expect(200)).body
        .data;
    const resubmit = () =>
      request(httpServer(app))
        .post(base + '/versions/' + revised + '/resubmit')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          evidenceSealId: freshSeal,
          operationKey: 'paper-retry-submit',
          confirmation: true,
        });
    await batch(expectedDraftVersion, [row(ids[2], 5, 1)]);
    expect((await reopen()).gaps).toContainEqual({ gapCode: 'pending_result', count: 1 });
    expectBizError(await resubmit(), BizCode.SETTLEMENT_SUBMIT_PENDING_RESULT);
    // 第一人已核零，第二项为未调分的第三人，末项为已核三分的第二人。
    const mixedRequest = (last: object) =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          reason: '按参与身份复核纸表',
          items: [
            { identityId: ids[0], ...confirm(6) },
            row(ids[2], 5, 9),
            { identityId: ids[1], ...confirm(4), ...last },
          ],
        });
    const beforeMixed = await read();
    for (const recognizedContributionPoints of [null, '']) {
      await mixedRequest({ recognizedContributionPoints }).expect(400);
      expect(await read()).toEqual(beforeMixed);
    }
    const confirmed = await mixedRequest({}).expect(200);
    expect(confirmed.body.data.items).toMatchObject([
      { identityId: ids[0], recognizedServiceHours: 6, recognizedContributionPoints: 0 },
      { identityId: ids[2], recognizedServiceHours: 5, recognizedContributionPoints: 2 },
      { identityId: ids[1], recognizedServiceHours: 4, recognizedContributionPoints: 3 },
    ]);
    expect(await read()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ identityId: ids[0], recognizedContributionPoints: 0 }),
        expect.objectContaining({ identityId: ids[2], recognizedContributionPoints: 2 }),
        expect.objectContaining({ identityId: ids[1], recognizedContributionPoints: 3 }),
      ]),
    );
    await batch(expectedDraftVersion, [row(ids[1], 4, 2), row(ids[2], 5, 1), row(ids[0], 6, 7)]);
    const verify = async () => {
      const items = await read();
      for (const [i, hours] of [6, 4, 5].entries()) {
        expect(items.find((r) => r.identityId === ids[i])).toMatchObject({
          decisionCode: 'determined',
          recognizedServiceHours: hours,
          recognizedContributionPoints: [0, 3, 2][i],
        });
      }
    };
    await verify();
    expect(await generate()).toBe(expectedDraftVersion);
    await verify();
    const ready = await reopen();
    expect(ready.gaps).not.toContainEqual(expect.objectContaining({ gapCode: 'pending_result' }));
    expect(ready.submitted).toMatchObject({ id: revised, statusCode: 'returned' });
    const detail = await request(httpServer(app))
      .get(base + '/versions/' + revised)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(detail.body.data.version.returnReason).toBe('请复核到离');
    const sent = (await resubmit().expect(200)).body.data;
    expect(sent).toMatchObject({ priorVersionId: revised, replayed: false });
    const copies = await prisma.participantSettlementResultRevision.findMany({
      where: { settlementVersionId: sent.settlementVersionId },
    });
    expect(copies).toHaveLength(3);
    for (const [index, id] of ids.entries()) {
      const copy = copies.find((c) => c.participationIdentityId === id)!;
      expect(copy.recognizedServiceHours.toNumber()).toBe([6, 4, 5][index]);
      expect(copy.recognizedContributionPoints.toNumber()).toBe([0, 3, 2][index]);
    }
    expect((await resubmit().expect(200)).body.data).toMatchObject({
      replayed: true,
      settlementVersionId: sent.settlementVersionId,
    });
    expect(await history()).toEqual(before);
    expect(
      await prisma.attendancePunchEvent.findMany({
        where: { id: { in: original.map((e) => e.id) } },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(original);
    expect(
      await prisma.ledgerPostingBatch.count({ where: { settlementRun: { activityId } } }),
    ).toBe(0);
  });

  it('unlocks only the confirmed seal before review or after return, accepts a missed paper row, reseals, resubmits and posts', async () => {
    await ensureTrainingPoints();
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const base = managed(scenario) + '/settlement';
    let ownerAuth = managerAuth;
    const paper = async (id: string) =>
      attendanceRecord(
        scenario,
        [
          {
            participationIdentityId: id,
            checkInAt: PAST.startAt.toISOString(),
            checkOutAt: PAST.endAt.toISOString(),
          },
        ],
        'unlock-paper-' + ++sequence,
      ).expect(201);
    const unlock = (expectedSealId: string, auth = ownerAuth) =>
      request(httpServer(app))
        .post(managed(scenario) + '/evidence-seals/unlock')
        .set('Authorization', auth)
        .send({ expectedSealId });
    const read = () =>
      request(httpServer(app)).get(base).set('Authorization', ownerAuth).expect(200);
    const first = await addOnsite(scenario);
    await paper(first);
    const initial = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    expect((await read()).body.data.canUnlockAttendance).toBe(true);
    expectBizError(await unlock(initial, superAuth), BizCode.RBAC_FORBIDDEN);
    await unlock(initial).expect(200);
    const send = async (ids: string[], seal: string, returnedId?: string) => {
      const generated = await request(httpServer(app))
        .post(base + '/generate')
        .set('Authorization', superAuth)
        .send({ operationKey: 'unlock-generate-' + ++sequence })
        .expect(200);
      const expectedDraftVersion = generated.body.data.settlementVersion as number;
      const items = ids.map((identityId) => ({
        identityId,
        resultCode: 'present',
        recognizedServiceHours: 4,
        recognizedContributionPoints: 1,
      }));
      await request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', superAuth)
        .send({ expectedDraftVersion, items, reason: '纸质签到簿' })
        .expect(200);
      const response = await request(httpServer(app))
        .post(base + (returnedId ? '/versions/' + returnedId + '/resubmit' : '/submit'))
        .set('Authorization', ownerAuth)
        .send({
          expectedDraftVersion,
          evidenceSealId: seal,
          operationKey: 'unlock-submit-' + ++sequence,
          confirmation: true,
        })
        .expect(200);
      return response.body.data.settlementVersionId as string;
    };
    const seal = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    expectBizError(await unlock(initial), BizCode.EVIDENCE_SEAL_REVISION_CHANGED);
    const id = await send([first], seal);
    expectBizError(await unlock(seal), ATTENDANCE_MESSAGES.frozen);
    const snapshot = (versionId: string) =>
      prisma.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id: versionId },
        select: {
          evidenceSealId: true,
          contentHash: true,
          evidenceRevision: true,
          populationRevision: true,
          workflowRevision: true,
        },
      });
    const reviewer = await makeReviewer('unlock-reviewer');
    await grantReview(app, reviewDepartmentId, scenario.activityId, reviewer.id, 'first');
    const url = (versionId: string) => '/api/admin/v1/attendance-settlements/' + versionId;
    const original = await snapshot(id);
    await request(httpServer(app))
      .post(url(id) + '/first-return')
      .set('Authorization', reviewer.authHeader)
      .send({ ...original, operationKey: 'unlock-return', note: '漏录队员' })
      .expect(200);
    expect((await read()).body.data.canUnlockAttendance).toBe(true);
    await unlock(seal).expect(200);
    expect((await read()).body.data).toMatchObject({
      seal: null,
      canEditDraftItems: false,
      attendancePreparation: { canReadRoster: true, canAddOnsiteParticipation: true },
    });
    const second = await addOnsite(scenario);
    await paper(second);
    const freshSeal = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    expect((await read()).body.data.gaps).toContainEqual({
      gapCode: 'draft_version_stale',
      count: 1,
    });
    // 由兼有审核权限的新负责人重提，继续验证两审均不得自审。
    const next = await makeReviewer('unlock-submitter');
    const activityId = scenario.activityId;
    await prisma.$transaction(async (tx) => {
      await tx.activityResponsibilityAssignment.updateMany({
        where: { activityId, memberId: managerMemberId, status: 'active' },
        data: { status: 'ended', endedAt: new Date(), endedByUserId: managerUserId },
      });
      const grant = app.get(ActivityResponsibilityGrantProjector);
      const now = new Date();
      await grant.endAssignmentBindings({
        tx,
        activityId,
        memberId: managerMemberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        now,
      });
      const assigned = await tx.activityResponsibilityAssignment.create({
        data: {
          activityId,
          memberId: next.memberId,
          responsibilityType: 'owner',
          canManageRegistrations: true,
          canManageAttendance: true,
          status: 'active',
          assignedByUserId: managerUserId,
          source: 'transfer',
        },
      });
      await grant.projectOwner({
        tx,
        activityId,
        memberId: next.memberId,
        assignmentId: assigned.id,
        actorUserId: managerUserId,
        now,
      });
    });
    ownerAuth = next.authHeader;
    const current = await send([first, second], freshSeal, id);
    expect(current).not.toBe(id);
    expect(
      await prisma.attendanceSettlementVersion.findUniqueOrThrow({
        where: { id: current },
        select: { createdByUserId: true },
      }),
    ).toEqual({ createdByUserId: next.id });
    const body = {
      ...(await snapshot(current)),
      operationKey: 'legacy-change',
      contributionChanges: [
        {
          participationIdentityId: second,
          recognizedContributionPoints: 0.5,
          reason: '复核现场岗位',
        },
      ],
    };
    const review = (auth: string) =>
      request(httpServer(app))
        .post(url(current) + '/first-approve')
        .set('Authorization', auth)
        .send(body);
    expectBizError(await review(ownerAuth), BizCode.SETTLEMENT_SELF_FIRST_REVIEW_FORBIDDEN);
    const revised = (await review(reviewer.authHeader).expect(200)).body.data
      .settlementVersionId as string;
    expect(revised).not.toBe(current);
    expectBizError(await unlock(freshSeal), ATTENDANCE_MESSAGES.frozen);
    const final = await makeReviewer('unlock-final');
    await grantReview(app, reviewDepartmentId, scenario.activityId, final.id, 'final');
    const finalCommand = { ...(await snapshot(revised)), operationKey: 'unlock-final-approve' };
    const approve = (auth: string) =>
      request(httpServer(app))
        .post(url(revised) + '/final-approve')
        .set('Authorization', auth)
        .send(finalCommand);
    expectBizError(await approve(ownerAuth), BizCode.SETTLEMENT_SELF_FINAL_REVIEW_FORBIDDEN);
    expectBizError(await approve(reviewer.authHeader), BizCode.SETTLEMENT_SAME_REVIEWER_FORBIDDEN);
    const detail = (
      await request(httpServer(app))
        .get(url(revised) + '/review-detail')
        .set('Authorization', final.authHeader)
        .expect(200)
    ).body.data;
    expect(detail.results.items).toContainEqual(
      expect.objectContaining({
        participationIdentityId: second,
        submittedContributionPoints: '1.00',
        firstReviewContributionPoints: '0.50',
        adjustmentReason: '纸质签到簿',
        firstReviewAdjustmentReason: '复核现场岗位',
      }),
    );
    const approved = await approve(final.authHeader).expect(200);
    const postingBatchId = approved.body.data.ledgerPostingBatchId as string;
    const preparation = app.get(LedgerPreparationService);
    const job = await preparation.ensurePrepareJob(postingBatchId);
    for (const chunk of await prisma.activityBatchJobItem.findMany({ where: { jobId: job.jobId } }))
      await preparation.prepareChunk(job.jobId, chunk.id);
    await expect(preparation.finalize(job.jobId)).resolves.toMatchObject({ batchStatus: 'ready' });
    await expect(
      app
        .get(LedgerPostingService)
        .commitBatch({ postingBatchId, operationKey: 'unlock-commit' }, final, {
          requestId: 'unlock',
          ip: null,
          ua: null,
        }),
    ).resolves.toMatchObject({ batchStatus: 'committed' });
    const credits = await prisma.participationLedgerEntry.findMany({
      where: { postingBatchId, entryTypeCode: 'contribution_credit' },
    });
    expect(credits.map((c) => c.creditedPointsDelta.toFixed(2)).sort()).toEqual(['0.50', '1.00']);
    expectBizError(await unlock(freshSeal), ATTENDANCE_MESSAGES.frozen);
    expect(await snapshot(id)).toEqual(original);
    const ledger = () =>
      prisma.participationLedgerEntry.findMany({
        where: { postingBatchId },
        orderBy: { id: 'asc' },
      });
    const postedEntries = await ledger();
    const closed = await request(httpServer(app))
      .post(base + '/close')
      .set('Authorization', superAuth)
      .send({
        operationKey: 'unlock-close',
        expectedSettlementVersionId: revised,
        expectedPostingBatchId: postingBatchId,
      })
      .expect(200);
    expect(closed.body.data).toMatchObject({ outcome: 'closed' });
    const complete = () =>
      request(httpServer(app))
        .post(managed(scenario) + '/complete')
        .set('Authorization', ownerAuth);
    const finished = await complete().expect(200);
    expect(finished.body.data).toEqual({
      activityId: scenario.activityId,
      statusCode: 'completed',
    });
    expect((await read()).body.data.activityStatusCode).toBe('completed');
    expectBizError(await complete(), BizCode.ACTIVITY_STATUS_INVALID);
    expect(
      await prisma.auditLog.count({
        where: {
          resourceId: scenario.activityId,
          context: { path: ['extra', 'operation'], equals: 'complete' },
        },
      }),
    ).toBe(1);
    expect(await ledger()).toEqual(postedEntries);
    expect(
      await prisma.auditLog.count({
        where: {
          resourceId: scenario.activityId,
          context: { path: ['extra', 'operation'], equals: 'attendance-unlock' },
        },
      }),
    ).toBe(2);
  }, 60000);

  it('permits a terminated walk-in before planned end and requires actual times before sealing', async () => {
    const now = Date.now();
    const scenario = await createScenario({
      startAt: new Date(now - 4 * 3600_000),
      endAt: new Date(now + 3600_000),
      withPosition: true,
    });
    const terminatedAt = new Date(now - 2 * 3600_000);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'terminated', terminatedAt },
    });
    await prisma.activitySession.update({
      where: { id: scenario.sessions[0].id },
      data: { terminationCheckOutDeadline: new Date(now - 5400_000) },
    });
    const read = () =>
      request(httpServer(app))
        .get(managed(scenario) + '/settlement')
        .set('Authorization', managerAuth)
        .expect(200);
    expect((await read()).body.data.attendancePreparation.canAddOnsiteParticipation).toBe(true);
    const participationIdentityId = await addOnsite(scenario);
    expect((await read()).body.data.gaps).toContainEqual({
      gapCode: 'onsite_times_missing',
      count: 1,
    });
    expectBizError(await sealScenario(scenario), ATTENDANCE_MESSAGES.missingOnsiteTimes);
    await attendanceRecord(
      scenario,
      [
        {
          participationIdentityId,
          checkInAt: new Date(now - 3 * 3600_000).toISOString(),
          checkOutAt: terminatedAt.toISOString(),
        },
      ],
      'terminated-walk-in',
    ).expect(201);
    const initialSeal = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    const close = (await readPunchRules(scenario)).find((p) => p.eventType === 'check_out')!;
    expect(close.canCorrect).toBe(false);
    const correction = (action: string) =>
      request(httpServer(app))
        .post(managed(scenario) + '/onsite/punch-events/' + close.eventId + '/' + action)
        .set('Authorization', managerAuth)
        .send({ operationKey: 'terminated-correct-' + action, reason: '纸质签退时间看错' });
    expectBizError(await correction('void'), ATTENDANCE_MESSAGES.sealed);
    await request(httpServer(app))
      .post(managed(scenario) + '/evidence-seals/unlock')
      .set('Authorization', managerAuth)
      .send({ expectedSealId: initialSeal })
      .expect(200);
    expect(
      (await readPunchRules(scenario)).find((p) => p.eventId === close.eventId)?.canCorrect,
    ).toBe(true);
    expectBizError(await correction('replace'), BizCode.ACTIVITY_STATUS_INVALID);
    await correction('void').expect(201);
    await finalCheckout(
      scenario,
      [{ participationIdentityId, checkOutAt: new Date(now - 7500_000).toISOString() }],
      'terminated-new-checkout',
    ).expect(201);
    await sealScenario(scenario).expect(200);
    expectBizError(
      await onsite(scenario, {
        memberId: (await createTarget()).id,
        operationKey: 'terminated-sealed',
      }),
      REGISTRATION_MESSAGES.onsiteSealed,
    );
  });

  it('post-end onsite writes respect maintenance and workflow switches, not blocking an exact replay', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const original = { memberId: (await createTarget()).id, operationKey: 'onsite-before-pause' };
    const receipt = await onsite(scenario, original).expect(201);
    const gate = app.get(ActivityWorkflowGate);
    const enabled = jest.spyOn(gate, 'isV11Enabled').mockReturnValue(false);
    const readonly = jest.spyOn(gate, 'isReadonlyMaintenance').mockReturnValue(false);
    try {
      const add = { memberId: (await createTarget()).id, operationKey: 'onsite-while-paused' };
      expect((await onsite(scenario, original).expect(201)).body.data).toEqual(receipt.body.data);
      expectBizError(await onsite(scenario, add), BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED);
      enabled.mockReturnValue(true);
      readonly.mockReturnValue(true);
      expectBizError(await onsite(scenario, add), BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE);
      expect(
        await prisma.activityParticipationIdentity.count({
          where: { activityId: scenario.activityId },
        }),
      ).toBe(1);
    } finally {
      enabled.mockRestore();
      readonly.mockRestore();
    }
  });

  it('requires a separate confirmation for each short paper interval, keeping a mixed batch atomic', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const row = async (minutes: number) => ({
      participationIdentityId: await addOnsite(scenario),
      checkInAt: PAST.startAt.toISOString(),
      checkOutAt: new Date(PAST.startAt.getTime() + minutes * 60_000).toISOString(),
    });
    const normal = await row(30);
    const short = await row(29);
    const result = await attendanceRecord(scenario, [normal, short], 'paper-duration-mixed');
    expectBizError(result, BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED, {
      strictMessage: false,
    });
    expect(result.body.message).toContain('单独');
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
    await attendanceRecord(scenario, [short], 'paper-short-alone').expect(201);
    await attendanceRecord(scenario, [normal], 'paper-normal-alone').expect(201);
  });

  function imported(
    scenario: Scenario,
    participationIdentityId: string,
    actionCode: 'check_in' | 'check_out',
    occurredAt: Date,
  ) {
    return app.get(AttendancePunchCommandService).managedPunch({
      activityId: scenario.activityId,
      sessionId: scenario.sessions[0].id,
      participationIdentityId,
      memberCredential: null,
      actionCode,
      sourceCode: 'import',
      eventKey: 'test-import-' + ++sequence,
      reason: '核对导入',
      occurredAt,
      longitude: null,
      latitude: null,
      accuracy: null,
      deviceId: null,
      currentUser: {
        id: managerUserId,
        memberId: managerMemberId,
        username: 'onsite-participation-manager',
        role: Role.USER,
        status: UserStatus.ACTIVE,
      },
      auditMeta: { requestId: 'onsite-import-' + sequence, ip: null, ua: null },
    });
  }

  it('two open arrivals cannot be stranded by the first default checkout; adjacent times work', async () => {
    const { scenario, ids, startAt } = await checkedIn(1, new Date(Date.now() - 4 * 3600_000), 2);
    const { memberId } = await prisma.activityParticipationIdentity.findUniqueOrThrow({
      where: { id: ids[0] },
    });
    const other = { ...scenario, sessions: scenario.sessions.slice(1) };
    const second = await onsite(scenario, {
      memberId,
      sessionIndex: 1,
      operationKey: 'overlap-open-afternoon',
    }).expect(201);
    const secondId = second.body.data.participationIdentityId as string;
    const middle = new Date(startAt.getTime() + 2 * 3600_000);
    await imported(other, secondId, 'check_in', middle);
    // This late addition has an open arrival, not a missing paper pair.
    await expect(countUnrecordedWalkIns(prisma, scenario.activityId)).resolves.toBe(0);
    const row = { participationIdentityId: ids[0] };
    expectBizError(
      await finalCheckout(scenario, [row], 'open-am-default'),
      BizCode.ACTIVITY_TIME_SETTLEMENT_OVERLAP,
      { strictMessage: false },
    );
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(2);
    await finalCheckout(
      scenario,
      [{ ...row, checkOutAt: middle.toISOString() }],
      'open-am-actual',
    ).expect(201);
    await finalCheckout(other, [{ participationIdentityId: secondId }], 'open-pm-actual').expect(
      201,
    );
    await sealScenario(scenario).expect(200);
  });

  it('rechecks CSV arrival and departure after a paper pair and seals only adjacent time', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true, sessionCount: 2 });
    const memberId = (await createTarget()).id;
    const first = await onsite(scenario, { memberId, operationKey: 'paper-then-csv-am' }).expect(
      201,
    );
    const second = await onsite(scenario, {
      memberId,
      sessionIndex: 1,
      operationKey: 'paper-then-csv-pm',
    }).expect(201);
    const id = first.body.data.participationIdentityId as string;
    const at = (h: number) => new Date(PAST.startAt.getTime() + h * 3600_000);
    await attendanceRecord(
      { ...scenario, sessions: scenario.sessions.slice(1) },
      [
        {
          participationIdentityId: second.body.data.participationIdentityId,
          checkInAt: at(2).toISOString(),
          checkOutAt: at(4).toISOString(),
        },
      ],
      'pm-then-import',
    ).expect(201);
    const refused = { biz: ATTENDANCE_MESSAGES.overlap };
    await expect(imported(scenario, id, 'check_in', at(3))).rejects.toMatchObject(refused);
    await imported(scenario, id, 'check_in', at(0));
    await expect(imported(scenario, id, 'check_out', at(3))).rejects.toMatchObject(refused);
    const pending = await request(httpServer(app))
      .get(managed(scenario) + '/settlement')
      .set('Authorization', superAuth)
      .expect(200);
    expect(pending.body.data.gaps).toContainEqual({ gapCode: 'open_segment', count: 1 });
    expect(pending.body.data.gaps).not.toContainEqual(
      expect.objectContaining({ gapCode: 'onsite_times_missing' }),
    );
    await imported(scenario, id, 'check_out', at(2));
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(4);
    await sealScenario(scenario).expect(200);
    await expect(imported(scenario, id, 'check_in', at(1))).rejects.toMatchObject({
      biz: ATTENDANCE_MESSAGES.sealed,
    });
    const sealed = await readPunchRules(scenario);
    expect(sealed).toHaveLength(2);
    for (const punch of sealed) {
      expect(punch.canCorrect).toBe(false);
      for (const action of ['void', 'replace']) {
        expectBizError(
          await request(httpServer(app))
            .post(`${managed(scenario)}/onsite/punch-events/${punch.eventId}/${action}`)
            .set('Authorization', managerAuth)
            .send({ operationKey: 'sealed-import-' + ++sequence, reason: '检查已封场凭证' }),
          ATTENDANCE_MESSAGES.sealed,
        );
      }
    }
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(4);
  });

  it.each(['check_in', 'check_out'] as const)(
    'freezes both directions of a mixed segment when %s came from CSV',
    async (csv) => {
      const { scenario, ids, startAt, endAt } = await checkedIn(
        1,
        undefined,
        1,
        csv === 'check_in',
      );
      if (csv === 'check_in') {
        await imported(scenario, ids[0], 'check_in', startAt);
        freezeSystemTime(endAt);
        try {
          const auth = (await loginAs(app, 'onsite-participation-manager')).authHeader;
          await request(httpServer(app))
            .post(`${managed(scenario)}/onsite/sessions/${scenario.sessions[0].id}/proxy-punch`)
            .set('Authorization', auth)
            .send({
              actionCode: 'check_out',
              eventKey: 'mix-out-' + ++sequence,
              participationIdentityId: ids[0],
              reason: '现场核对离开',
            })
            .expect(201);
        } finally {
          restoreSystemTime();
        }
      } else {
        await imported(scenario, ids[0], 'check_out', endAt);
      }
      const before = await readPunchRules(scenario);
      expect(before.map((r) => r.canCorrect)).toEqual([true, true]);
      await sealScenario(scenario).expect(200);
      const after = await readPunchRules(scenario);
      expect(after).toHaveLength(2);
      const other = after.find((r) => r.eventType !== csv)!;
      for (const action of ['void', 'replace']) {
        expectBizError(
          await request(httpServer(app))
            .post(`${managed(scenario)}/onsite/punch-events/${other.eventId}/${action}`)
            .set('Authorization', managerAuth)
            .send({ operationKey: 'mixed-freeze-' + ++sequence, reason: '检查混合凭证' }),
          ATTENDANCE_MESSAGES.sealed,
        );
      }
      expect(after.map((r) => r.canCorrect)).toEqual([false, false]);
      expect(
        await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
      ).toBe(2);
    },
  );

  it('does not mistake an earlier cancelled walk-in for the current ordinary admission', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const identityId = await addOnsite(scenario);
    expect(await countUnrecordedWalkIns(prisma, scenario.activityId)).toBe(1);
    // Re-registration reuses the identity. The old immutable receipt remains.
    await prisma.activityParticipationRevision.createMany({
      data: [
        {
          identityId,
          revision: 2,
          statusCode: 'cancelled',
          sourceCode: 'self',
          effectiveAt: new Date(),
          createdByUserId: managerUserId,
        },
        {
          identityId,
          revision: 3,
          statusCode: 'pass',
          sourceCode: 'self',
          effectiveAt: new Date(),
          createdByUserId: managerUserId,
          positionId: scenario.sessions[0].positionId,
        },
      ],
    });
    await prisma.activityParticipationIdentity.update({
      where: { id: identityId },
      data: { currentRevision: 3, version: { increment: 2 } },
    });
    expect(await countUnrecordedWalkIns(prisma, scenario.activityId)).toBe(0);
    await sealScenario(scenario).expect(200);
  });

  it('keeps the walk-in time requirement if the end changes after admission', async () => {
    // The seal uses the database clock. Move the *admission* clock only,
    // leaving both the original and the rescheduled cutoff in the real past.
    const { scenario, endAt: original } = await checkedIn(1, undefined, 1, true);
    freezeSystemTime(new Date(original.getTime() + 60_000));
    try {
      await addOnsite(scenario);
    } finally {
      restoreSystemTime();
    }
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { endAt: new Date(original.getTime() + 120_000) },
    });
    await expect(countUnrecordedWalkIns(prisma, scenario.activityId)).resolves.toBe(1);
    expectBizError(await sealScenario(scenario), ATTENDANCE_MESSAGES.missingOnsiteTimes);
  });

  it('rejects a default checkout that overlaps another session and allows the actual departure', async () => {
    const { scenario, ids, startAt, endAt } = await checkedIn(
      1,
      new Date(Date.now() - 4 * 3600_000),
      2,
    );
    const { memberId } = await prisma.activityParticipationIdentity.findUniqueOrThrow({
      where: { id: ids[0] },
    });
    const second = await onsite(scenario, {
      memberId,
      sessionIndex: 1,
      operationKey: 'overlap-afternoon-pass',
    }).expect(201);
    const next = new Date(startAt.getTime() + 2 * 3600_000).toISOString();
    await attendanceRecord(
      { ...scenario, sessions: scenario.sessions.slice(1) },
      [
        {
          participationIdentityId: second.body.data.participationIdentityId,
          checkInAt: next,
          checkOutAt: endAt.toISOString(),
        },
      ],
      'pm-arrival',
    ).expect(201);
    const row = { participationIdentityId: ids[0] };
    expectBizError(
      await finalCheckout(scenario, [row], 'am-default'),
      BizCode.ACTIVITY_TIME_SETTLEMENT_OVERLAP,
      { strictMessage: false },
    );
    await finalCheckout(scenario, [{ ...row, checkOutAt: next }], 'am-checked').expect(201);
    await sealScenario(scenario).expect(200);
  });

  it('the same member cannot be recorded on two overlapping paper intervals, back-to-back is valid', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true, sessionCount: 2 });
    const memberId = (await createTarget()).id;
    const add = async (sessionIndex: number) =>
      (
        await onsite(scenario, {
          memberId,
          sessionIndex,
          operationKey: 'overlap-' + sessionIndex,
        }).expect(201)
      ).body.data.participationIdentityId as string;
    const morning = await add(0);
    const afternoon = await add(1);
    const middle = new Date(PAST.startAt.getTime() + 2 * 3600_000).toISOString();
    await attendanceRecord(
      { ...scenario, sessions: scenario.sessions.slice(1) },
      [
        {
          participationIdentityId: afternoon,
          checkInAt: middle,
          checkOutAt: PAST.endAt.toISOString(),
        },
      ],
      'afternoon-first',
    ).expect(201);
    const before = { participationIdentityId: morning, checkInAt: PAST.startAt.toISOString() };
    const conflict = await attendanceRecord(
      scenario,
      [{ ...before, checkOutAt: PAST.endAt.toISOString() }],
      'morning-overlap',
    );
    expectBizError(conflict, BizCode.ACTIVITY_TIME_SETTLEMENT_OVERLAP, { strictMessage: false });
    expect(conflict.body.message).toContain('重叠');
    expect(
      await prisma.attendancePunchEvent.count({ where: { participationIdentityId: morning } }),
    ).toBe(0);
    await attendanceRecord(
      scenario,
      [{ ...before, checkOutAt: middle }],
      'morning-corrected',
    ).expect(201);
  });

  it.each([
    { name: 'one day', hour: 9, minute: 0, credited: [1] },
    { name: 'two days', hour: 22, minute: 30, credited: [1, 1] },
  ])(
    'after repairing a missing contribution rule, reviewed 2 points respect the daily trainee cap over $name',
    async ({ hour, minute, credited }) => {
      // Two local dates ago. Even the overnight case has finished at 00:00 in Shenzhen.
      const startAt = new Date(Date.now() + (8 - 48) * 3600_000);
      startAt.setUTCHours(hour - 8, minute, 0, 0);
      const { scenario, ids } = await checkedIn(1, startAt);
      const identityId = ids[0];
      const role = 'member';
      await prisma.activitySessionPosition.update({
        where: { id: scenario.sessions[0].positionId! },
        data: { attendanceRoleCode: role },
      });
      await finalCheckout(
        scenario,
        [{ participationIdentityId: identityId }],
        'training-end-checkout-' + hour,
      ).expect(201);
      const sealed = await sealScenario(scenario).expect(200);
      const base = managed(scenario) + '/settlement';
      const gen = await request(httpServer(app))
        .post(base + '/generate')
        .set('Authorization', superAuth)
        .send({ operationKey: 'training-rule-draft-' + hour })
        .expect(200);
      const expectedDraftVersion = gen.body.data.settlementVersion;
      const submit = (operationKey: string) =>
        request(httpServer(app))
          .post(base + '/submit')
          .set('Authorization', managerAuth)
          .send({
            operationKey,
            expectedDraftVersion,
            evidenceSealId: sealed.body.data.sealId,
            confirmation: true,
          });
      expectBizError(
        await submit('training-missing-blocks-' + hour),
        BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
      );
      const rule = await prisma.contributionRule.create({
        data: {
          activityTypeCode: 'training',
          attendanceRoleCode: role,
          pointsBelow: credited.length === 1 ? 2 : 1,
          status: 'ACTIVE',
        },
      });
      try {
        await request(httpServer(app))
          .patch(base + '/items')
          .set('Authorization', superAuth)
          .send({
            expectedDraftVersion,
            reason: '核对培训学员实际表现',
            items: [
              {
                identityId,
                resultCode: 'present',
                recognizedServiceHours: 3,
                recognizedContributionPoints: 2,
              },
            ],
          })
          .expect(200);
        const sent = await submit('training-repaired-' + hour).expect(200);
        const postingBatchId = await verifyApprovalAndPosting(
          sent.body.data.settlementVersionId as string,
        );
        const entries = await prisma.participationLedgerEntry.findMany({
          where: { postingBatchId },
        });
        expect(entries.reduce((n, r) => n + Number(r.recognizedPointsDelta), 0)).toBe(2);
        // The ledger has separate service and contribution entries for each date.
        const days = entries.filter((row) => row.entryTypeCode === 'contribution_credit');
        expect(new Set(days.map((row) => row.ledgerDate.getTime())).size).toBe(credited.length);
        expect(days.map((row) => Number(row.creditedPointsDelta))).toEqual(credited);
        expect(entries.reduce((n, r) => n + Number(r.cappedOutPointsDelta), 0)).toBe(
          2 - credited.length,
        );
        expect(entries.reduce((n, r) => n + Number(r.serviceHoursDelta), 0)).toBe(3);
        const item = await prisma.participantSettlementResultRevision.findFirstOrThrow({
          where: {
            participationIdentityId: identityId,
            settlementVersionId: sent.body.data.settlementVersionId,
          },
        });
        expect(item.exceptionFlagsJson).toMatchObject({
          contributionV6: { role, limit: 'trainee' },
        });
      } finally {
        await prisma.contributionRule.update({
          where: { id: rule.id },
          data: { deletedAt: new Date() },
        });
      }
    },
  );

  it('paper arrivals stop at termination, while people already there may leave in the grace period', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const id = await addOnsite(scenario);
    const terminatedAt = new Date(PAST.startAt.getTime() + 3_600_000);
    const deadline = new Date(terminatedAt.getTime() + 1_800_000);
    await prisma.activitySession.update({
      where: { id: scenario.sessions[0].id },
      data: { terminationCheckOutDeadline: deadline },
    });
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'terminated', terminatedAt },
    });
    const row = {
      participationIdentityId: id,
      checkInAt: new Date(terminatedAt.getTime() + 1).toISOString(),
      checkOutAt: deadline.toISOString(),
    };
    expectBizError(
      await attendanceRecord(scenario, [row], 'grace-invalid'),
      ATTENDANCE_MESSAGES.paperBounds,
      { strictMessage: false },
    );
    const roster = await request(httpServer(app))
      .get(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/attendance-roster`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(roster.body.data).toMatchObject({
      paperCheckInDeadline: terminatedAt.toISOString(),
      checkOutDeadline: deadline.toISOString(),
    });
    await attendanceRecord(
      scenario,
      [{ ...row, checkInAt: PAST.startAt.toISOString() }],
      'grace-valid',
    ).expect(201);
  });

  it('an effective replaced check-in can be transferred without reviving the superseded arrival', async () => {
    const { scenario, ids, endAt } = await checkedIn(1);
    const where = { participationIdentityId: ids[0] };
    const original = await prisma.attendancePunchEvent.findFirstOrThrow({ where });
    const correctedAt = new Date(endAt.getTime() - 900_000);
    freezeSystemTime(correctedAt);
    try {
      const auth = (await loginAs(app, 'onsite-participation-manager')).authHeader;
      await request(httpServer(app))
        .post(`${managed(scenario)}/onsite/punch-events/${original.id}/replace`)
        .set('Authorization', auth)
        .send({ operationKey: 'correct-arrival-1', reason: '本人确认实际到场' })
        .expect(201);
    } finally {
      restoreSystemTime();
    }
    const effective = await prisma.attendancePunchEvent.findFirstOrThrow({
      where: { supersedesEventId: original.id },
    });
    const row = {
      ...where,
      sourceCheckInEventId: effective.id,
      checkInAt: correctedAt.toISOString(),
      checkOutAt: endAt.toISOString(),
    };
    await attendanceRecord(
      scenario,
      [{ ...row, sourceCheckInEventId: original.id }],
      'incorrect-source',
      'short',
    ).expect(400);
    const record = () => attendanceRecord(scenario, [row], 'corrected-short', 'short');
    const saved = await record().expect(201);
    expect((await record().expect(201)).body.data).toEqual(saved.body.data);
    const segments = await prisma.participantServiceSegmentRevision.findMany({
      where: { ...where, statusCode: { not: 'superseded' } },
    });
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({
      checkInAt: correctedAt,
      checkOutAt: endAt,
      sourceCheckInEventId: effective.id,
    });
    const roster = await request(httpServer(app))
      .get(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/attendance-roster`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(roster.body.data.items[0]).toMatchObject({
      manualAttendance: 'short',
      state: 'checked_out',
    });
    const change = (verb: 'replace' | 'void') =>
      request(httpServer(app))
        .post(`${managed(scenario)}/onsite/punch-events/${segments[0].sourceCloseEventId}/${verb}`)
        .set('Authorization', managerAuth)
        .send({ operationKey: 'short-transfer-' + verb, reason: '核对结束后凭证' });
    expectBizError(await change('replace'), ATTENDANCE_MESSAGES.protectedPunch);
    await sealScenario(scenario).expect(200);
    expectBizError(await change('void'), ATTENDANCE_MESSAGES.sealed);
    expect((await record().expect(201)).body.data).toEqual(saved.body.data);
    const base = managed(scenario) + '/settlement';
    const gen = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'corrected-short-draft' })
      .expect(200);
    const page = await request(httpServer(app))
      .get(base + '/items')
      .set('Authorization', superAuth)
      .expect(200);
    expect(page.body.data.items[0]).toMatchObject({
      decisionCode: 'pending',
      evidenceHoursLimit: 0.25,
    });
    await ensureTrainingPoints();
    await request(httpServer(app))
      .patch(base + '/items')
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion: gen.body.data.settlementVersion,
        reason: '按更正后签到认定',
        items: [
          {
            identityId: ids[0],
            resultCode: 'present',
            recognizedServiceHours: 0.25,
            recognizedContributionPoints: 0.5,
          },
        ],
      })
      .expect(200);
  });

  it.each([
    { activityTypeCode: 'training', limit: 'staff' },
    { activityTypeCode: 'event_support', limit: null },
  ])(
    'manual presence for $activityTypeCode checks the role rule and uses the exact closed interval and late/early facts',
    async ({ activityTypeCode, limit }) => {
      const scenario = await createScenario({ ...PAST, withPosition: true });
      await prisma.activity.update({
        where: { id: scenario.activityId },
        data: { activityTypeCode },
      });
      const id = await addOnsite(scenario);
      const role = 'organizer';
      await prisma.activitySessionPosition.update({
        where: { id: scenario.sessions[0].positionId! },
        data: { attendanceRoleCode: role },
      });
      const checkInAt = new Date(PAST.startAt.getTime() + 3_600_000);
      const checkOutAt = new Date(checkInAt.getTime() + 3_618_000);
      await attendanceRecord(
        scenario,
        [
          {
            participationIdentityId: id,
            checkInAt: checkInAt.toISOString(),
            checkOutAt: checkOutAt.toISOString(),
          },
        ],
        'exact-hours-' + activityTypeCode,
      ).expect(201);
      const sealed = await sealScenario(scenario).expect(200);
      const base = managed(scenario) + '/settlement';
      const gen = await request(httpServer(app))
        .post(base + '/generate')
        .set('Authorization', superAuth)
        .send({ operationKey: 'manual-rule-draft-' + activityTypeCode })
        .expect(200);
      const expectedDraftVersion = gen.body.data.settlementVersion;
      const page = await request(httpServer(app))
        .get(base + '/items')
        .set('Authorization', superAuth)
        .expect(200);
      const edit = () =>
        request(httpServer(app))
          .patch(base + '/items')
          .set('Authorization', superAuth)
          .send({
            expectedDraftVersion,
            reason: '纸质签到表核对',
            items: [
              {
                identityId: id,
                resultCode: 'present',
                recognizedServiceHours: 1.01,
                recognizedContributionPoints: 0.5,
              },
            ],
          });
      const submit = (operationKey: string) =>
        request(httpServer(app))
          .post(base + '/submit')
          .set('Authorization', managerAuth)
          .send({
            operationKey,
            expectedDraftVersion,
            evidenceSealId: sealed.body.data.sealId,
            confirmation: true,
          });
      await edit().expect(200);
      expectBizError(
        await submit('manual-rule-missing-' + activityTypeCode),
        BizCode.SETTLEMENT_SUBMIT_MISSING_RULE,
      );
      expect(page.body.data.items[0].evidenceHoursLimit).toBe(1.01);
      const rule = await prisma.contributionRule.create({
        data: {
          activityTypeCode,
          attendanceRoleCode: role,
          pointsBelow: 0,
          status: 'ACTIVE',
        },
      });
      try {
        await edit().expect(200);
        const submitted = await submit('manual-rule-explicit-zero-' + activityTypeCode).expect(200);
        const fixed = await prisma.participantSettlementResultRevision.findFirstOrThrow({
          where: {
            participationIdentityId: id,
            settlementVersionId: submitted.body.data.settlementVersionId,
          },
        });
        expect(fixed).toMatchObject({ lateFlag: true, earlyLeaveFlag: true });
        expect(fixed.recognizedContributionPoints.toString()).toBe('0');
        expect(fixed.exceptionFlagsJson).toMatchObject({
          contributionV6: {
            role,
            limit,
            days: [expect.objectContaining({ milliseconds: 3_618_000 })],
          },
        });
      } finally {
        await prisma.contributionRule.update({
          where: { id: rule.id },
          data: { deletedAt: new Date() },
        });
      }
    },
  );

  it('requires a reasoned, explicit single-person transfer for a short attendance and posts only reviewed values', async () => {
    await ensureTrainingPoints();
    const { scenario, ids, startAt, endAt } = await checkedIn(1, PAST.startAt);
    const identityId = ids[0];
    const where = { participationIdentityId: identityId };
    const original = await prisma.attendancePunchEvent.findFirstOrThrow({ where });
    const roster = await request(httpServer(app))
      .get(`${managed(scenario)}/sessions/${scenario.sessions[0].id}/attendance-roster`)
      .set('Authorization', managerAuth)
      .expect(200);
    expect(roster.body.data.items[0]).toMatchObject({
      openCheckInEventId: original.id,
      openCheckInAt: startAt.toISOString(),
    });
    const checkOutAt = new Date(startAt.getTime() + 900000).toISOString();
    const row = {
      ...where,
      checkInAt: original.occurredAt.toISOString(),
      checkOutAt,
      sourceCheckInEventId: original.id,
    };
    const key = 'approval-short-confirm';
    const record = (data: object) => attendanceRecord(scenario, [data], key, 'short');
    expectBizError(
      await finalCheckout(scenario, [{ ...where, checkOutAt }], 'short-block'),
      ATTENDANCE_MESSAGES.short,
      { strictMessage: false },
    );
    expectBizError(await sealScenario(scenario), BizCode.EVIDENCE_SEAL_OPEN_SEGMENT_EXISTS, {
      strictMessage: false,
    });
    await attendanceRecord(scenario, [row], key, 'short', false).expect(400);
    await attendanceRecord(scenario, [row, row], key, 'short').expect(400);
    await record({ ...row, sourceCheckInEventId: 'stale-event' }).expect(400);
    await record({ ...row, checkInAt: checkOutAt }).expect(400);
    await record({ ...row, checkOutAt: endAt.toISOString() }).expect(400);
    expect(
      (await attendanceRecord(scenario, [row], key, 'short', true, unprivilegedAuth)).status,
    ).toBeGreaterThanOrEqual(403);
    expect(await prisma.attendancePunchEvent.findMany({ where })).toEqual([original]);
    const saved = await record(row).expect(201);
    expect((await record(row).expect(201)).body.data).toEqual(saved.body.data);
    const events = await prisma.attendancePunchEvent.findMany({
      where,
      orderBy: { evidenceRevision: 'asc' },
    });
    expect(events).toHaveLength(4);
    expect(events[0]).toEqual(original);
    expect(events[1]).toMatchObject({
      eventTypeCode: 'void',
      sourceCode: 'correction',
      supersedesEventId: original.id,
      operatorMemberId: managerMemberId,
      reason: '【短时转手工认定】已核对纸质表和本人到离时间',
    });
    expect(events[2]).toMatchObject({
      eventTypeCode: 'check_in',
      sourceCode: 'proxy',
      occurredAt: original.occurredAt,
    });
    expect(events[3]).toMatchObject({
      eventTypeCode: 'check_out',
      sourceCode: 'proxy',
      occurredAt: new Date(checkOutAt),
    });
    const sealed = await sealScenario(scenario).expect(200);
    const base = managed(scenario) + '/settlement';
    const gen = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'generate-short-transfer' })
      .expect(200);
    const expectedDraftVersion = gen.body.data.settlementVersion as number;
    const page = await request(httpServer(app))
      .get(base + '/items')
      .set('Authorization', superAuth)
      .expect(200);
    expect(page.body.data.items[0]).toMatchObject({
      decisionCode: 'pending',
      recognizedServiceHours: null,
      recognizedContributionPoints: null,
      evidenceHoursLimit: 0.25,
    });
    const edit = (hours: number) =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', superAuth)
        .send({
          expectedDraftVersion,
          items: [
            {
              identityId,
              resultCode: 'present',
              recognizedServiceHours: hours,
              recognizedContributionPoints: 0.5,
            },
          ],
          reason: '当班负责人签字确认',
        });
    expectBizError(await edit(0.26), BizCode.ATTENDANCE_SERVICE_HOURS_EXCEEDS_SPAN, {
      strictMessage: false,
    });
    await edit(0.25).expect(200);
    const submission = await request(httpServer(app))
      .post(base + '/submit')
      .set('Authorization', managerAuth)
      .send({
        expectedDraftVersion,
        operationKey: 'submit-short-transfer',
        evidenceSealId: sealed.body.data.sealId,
        confirmation: true,
      })
      .expect(200);
    const versionId = submission.body.data.settlementVersionId as string;
    const review = await request(httpServer(app))
      .get(`/api/admin/v1/attendance-settlements/${versionId}/review-detail`)
      .set('Authorization', superAuth)
      .expect(200);
    expect(review.body.data.results.items[0]).toMatchObject({
      serviceHourSources: ['不足 30 分钟转手工认定'],
      attendanceReasons: ['【短时转手工认定】已核对纸质表和本人到离时间'],
      adjustmentReason: '当班负责人签字确认',
    });
    const postingBatchId = await verifyApprovalAndPosting(versionId);
    const entries = await prisma.participationLedgerEntry.findMany({ where: { postingBatchId } });
    expect(entries.reduce((sum, r) => sum + Number(r.serviceHoursDelta), 0)).toBe(0.25);
    expect(entries.reduce((sum, r) => sum + Number(r.recognizedPointsDelta), 0)).toBe(1);
  });

  it('rejects adding points in first review when a zero-hour result has no service date', async () => {
    await ensureTrainingPoints();
    const {
      scenario,
      ids: [identityId],
    } = await checkedIn(1, undefined, 1, true);
    const evidenceSealId = (await sealScenario(scenario).expect(200)).body.data.sealId as string;
    const base = managed(scenario) + '/settlement';
    const expectedDraftVersion = (
      await request(httpServer(app))
        .post(base + '/generate')
        .set('Authorization', superAuth)
        .send({ operationKey: 'review-no-day-generate' })
        .expect(200)
    ).body.data.settlementVersion as number;
    await request(httpServer(app))
      .patch(base + '/items')
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion,
        items: [
          {
            identityId,
            resultCode: 'present',
            recognizedServiceHours: 0,
            recognizedContributionPoints: 0,
          },
        ],
        reason: '到场但未登记时间',
      })
      .expect(200);
    const id = (
      await request(httpServer(app))
        .post(base + '/submit')
        .set('Authorization', managerAuth)
        .send({
          expectedDraftVersion,
          evidenceSealId,
          operationKey: 'review-no-day-submit',
          confirmation: true,
        })
        .expect(200)
    ).body.data.settlementVersionId as string;
    const prior = await prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id } });
    const reviewer = await makeReviewer('no-day-first');
    await grantReview(app, reviewDepartmentId, scenario.activityId, reviewer.id, 'first');
    expectBizError(
      await request(httpServer(app))
        .post('/api/admin/v1/attendance-settlements/' + id + '/first-approve')
        .set('Authorization', reviewer.authHeader)
        .send({
          operationKey: 'review-no-day-first',
          contentHash: prior.contentHash,
          evidenceSealId,
          evidenceRevision: prior.evidenceRevision,
          populationRevision: prior.populationRevision,
          workflowRevision: prior.workflowRevision,
          contributionChanges: [
            {
              participationIdentityId: identityId,
              recognizedContributionPoints: 1,
              reason: '核查分值',
            },
          ],
        }),
      ATTENDANCE_MESSAGES.noDay,
      { strictMessage: false },
    );
    expect(await prisma.attendanceSettlementVersion.findUniqueOrThrow({ where: { id } })).toEqual(
      prior,
    );
  });

  it('never invents a day for positive paper awards without times and keeps zero-evidence absence possible', async () => {
    // On the roster before the end, with no record of actual attendance.
    const {
      scenario,
      ids: [identityId],
    } = await checkedIn(1, undefined, 1, true);
    await sealScenario(scenario).expect(200);
    const base = managed(scenario) + '/settlement';
    const gen = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'generate-missing-dates' })
      .expect(200);
    const expectedDraftVersion = gen.body.data.settlementVersion as number;
    const item = {
      identityId,
      resultCode: 'present',
      recognizedServiceHours: 1,
      recognizedContributionPoints: 0,
    };
    const patch = (data: object) =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', superAuth)
        .send({ expectedDraftVersion, items: [data], reason: '未登记到离时间' });
    expectBizError(await patch(item), ATTENDANCE_MESSAGES.noDay, { strictMessage: false });
    expectBizError(
      await patch({ ...item, recognizedServiceHours: 0, recognizedContributionPoints: 1 }),
      ATTENDANCE_MESSAGES.noDay,
      { strictMessage: false },
    );
    expect(
      await prisma.attendancePunchEvent.count({ where: { activityId: scenario.activityId } }),
    ).toBe(0);
    await patch({ ...item, resultCode: 'absent', recognizedServiceHours: 0 }).expect(200);
  });

  it('accepts an attested paper roster after end, blocks changes at seal, requires manual review and posts with no scans', async () => {
    await ensureTrainingPoints();
    const scenario = await createScenario({ ...PAST, withPosition: true });
    const activityId = scenario.activityId;
    const target = await createTarget();
    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-after-natural-end-0001',
      reason: '纸质签到表第1行',
    });
    expect(response.status).toBe(201);
    const first = response.body.data.participationIdentityId as string;
    const second = await addOnsite(scenario);
    // This registered member never showed up. Only actual walk-ins must supply times.
    const { identityId: absent } = await seedSelfIdentity(
      scenario,
      (await createTarget()).id,
      'pass',
      PAST.startAt,
    );
    expectBizError(
      await onsite(scenario, { memberId: target.id, operationKey: 'onsite-repeat-pass-new-key' }),
      REGISTRATION_MESSAGES.onsiteDuplicate,
    );
    expectBizError(
      await request(httpServer(app))
        .post(`/api/admin/v1/activities/${activityId}/complete`)
        .set('Authorization', superAuth)
        .send({}),
      ATTENDANCE_MESSAGES.complete,
    );
    const row = {
      participationIdentityId: first,
      checkInAt: PAST.startAt.toISOString(),
      checkOutAt: PAST.endAt.toISOString(),
    };
    // A second operator or a refreshed browser must see the same missing evidence.
    const readPending = async () =>
      (
        await request(httpServer(app))
          .get(managed(scenario) + '/settlement')
          .set('Authorization', superAuth)
          .expect(200)
      ).body.data.gaps;
    expect(await readPending()).toContainEqual({ gapCode: 'onsite_times_missing', count: 2 });
    expectBizError(await sealScenario(scenario), ATTENDANCE_MESSAGES.missingOnsiteTimes);
    const receiptKey = 'zero-scan-paper';
    await attendanceRecord(
      scenario,
      [row, { ...row, participationIdentityId: second, checkOutAt: row.checkInAt }],
      receiptKey,
    ).expect(409);
    expect(await prisma.attendancePunchEvent.count({ where: { activityId } })).toBe(0);
    await attendanceRecord(scenario, [row], receiptKey, 'paper', false).expect(400);
    const saved = await attendanceRecord(scenario, [row], receiptKey).expect(201);
    expect((await attendanceRecord(scenario, [row], receiptKey).expect(201)).body.data).toEqual(
      saved.body.data,
    );
    await attendanceRecord(scenario, [row], 'another-paper-claim').expect(400);
    expectBizError(
      await attendanceRecord(scenario, [{ ...row, checkOutAt: row.checkInAt }], receiptKey),
      BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT,
    );
    expect(await readPending()).toContainEqual({ gapCode: 'onsite_times_missing', count: 1 });
    expectBizError(await sealScenario(scenario), ATTENDANCE_MESSAGES.missingOnsiteTimes);
    await attendanceRecord(
      scenario,
      [
        {
          ...row,
          participationIdentityId: second,
          checkOutAt: new Date(PAST.startAt.getTime() + 1800000).toISOString(),
        },
      ],
      'zero-scan-second',
    ).expect(201);
    expect(await readPending()).not.toContainEqual(
      expect.objectContaining({ gapCode: 'onsite_times_missing' }),
    );
    const unsealed = await readPunchRules(scenario);
    expect(unsealed).toHaveLength(4);
    for (const row of unsealed) expect(row.canCorrect).toBe(row.eventType === 'check_out');
    const seal = await sealScenario(scenario).expect(200);
    const extra = await createTarget();
    expect((await readPunchRules(scenario)).map((row) => row.canCorrect)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expectBizError(
      await attendanceRecord(
        scenario,
        [{ ...row, participationIdentityId: second }],
        'post-seal-paper',
      ),
      ATTENDANCE_MESSAGES.sealed,
    );

    const before = await onsiteAllFacts(scenario, extra.id);
    expectBizError(
      await onsite(scenario, { memberId: extra.id, operationKey: 'onsite-after-active-seal' }),
      REGISTRATION_MESSAGES.onsiteSealed,
    );
    await expect(onsiteAllFacts(scenario, extra.id)).resolves.toEqual(before);
    const base = managed(scenario) + '/settlement';
    const gen = await request(httpServer(app))
      .post(base + '/generate')
      .set('Authorization', superAuth)
      .send({ operationKey: 'paper-draft' })
      .expect(200);
    const expectedDraftVersion = gen.body.data.settlementVersion as number;
    const items = [
      {
        identityId: first,
        resultCode: 'present',
        recognizedServiceHours: 4,
        recognizedContributionPoints: 1,
      },
      {
        identityId: second,
        resultCode: 'present',
        recognizedServiceHours: 0.5,
        recognizedContributionPoints: 0,
      },
      {
        identityId: absent,
        resultCode: 'absent',
        recognizedServiceHours: 0,
        recognizedContributionPoints: 0,
      },
    ];
    const edit = () =>
      request(httpServer(app))
        .patch(base + '/items')
        .set('Authorization', superAuth)
        .send({ expectedDraftVersion, items, reason: '核对纸质签退表' });
    expect(
      await prisma.settlementReviewAction.count({
        where: { settlementVersion: { settlementRun: { activityId } } },
      }),
    ).toBe(0);
    const rule = await prisma.contributionRule.findFirstOrThrow({
      where: {
        activityTypeCode: 'training',
        attendanceRoleCode: 'volunteer',
        status: 'ACTIVE',
        deletedAt: null,
      },
    });
    expect(rule.durationThreshold).toBeNull();
    expect(rule.pointsBelow.toNumber()).toBe(1);
    const auto = await request(httpServer(app))
      .patch(base + '/items')
      .set('Authorization', superAuth)
      .send({
        expectedDraftVersion,
        reason: '核对纸质签退表',
        items: items.map(({ identityId, resultCode, recognizedServiceHours }) => ({
          identityId,
          resultCode,
          recognizedServiceHours,
        })),
      })
      .expect(200);
    expect(auto.body.data.items).toMatchObject([
      items[0],
      { ...items[1], recognizedContributionPoints: 1 },
      items[2],
    ]);
    const updated = await edit().expect(200);
    // 第二人回传零分，未有审核核定，仍按本场系统规则计一分。
    expect(updated.body.data.items).toMatchObject([
      items[0],
      { ...items[1], recognizedContributionPoints: 1 },
      items[2],
    ]);
    const reopened = await request(httpServer(app))
      .get(base + '/items')
      .set('Authorization', superAuth)
      .expect(200);
    expect(reopened.body.data.items).toContainEqual(
      expect.objectContaining({
        identityId: second,
        recognizedServiceHours: 0.5,
        recognizedContributionPoints: 1,
        adjustmentReason: '核对纸质签退表',
      }),
    );
    const submitted = await request(httpServer(app))
      .post(base + '/submit')
      .set('Authorization', managerAuth)
      .send({
        operationKey: 'paper-submit',
        expectedDraftVersion,
        evidenceSealId: seal.body.data.sealId,
        confirmation: true,
      })
      .expect(200);
    const paperEvents = await prisma.attendancePunchEvent.findMany({
      where: { activityId },
      orderBy: { evidenceRevision: 'asc' },
    });
    expect(paperEvents.map((e) => [e.eventTypeCode, e.sourceCode, e.operatorMemberId])).toEqual([
      ['check_in', 'proxy', managerMemberId],
      ['check_out', 'proxy', managerMemberId],
      ['check_in', 'proxy', managerMemberId],
      ['check_out', 'proxy', managerMemberId],
    ]);
    expectBizError(await edit(), BizCode.SETTLEMENT_DRAFT_UPDATE_RUN_STATUS_INVALID);
    expectBizError(
      await finalCheckout(scenario, [{ participationIdentityId: first }], 'post-end-submitted'),
      ATTENDANCE_MESSAGES.frozen,
    );
    const versionId = submitted.body.data.settlementVersionId as string;
    const submittedRow = await prisma.participantSettlementResultRevision.findFirstOrThrow({
      where: { settlementVersionId: versionId, participationIdentityId: second },
    });
    expect(submittedRow.recognizedServiceHours.toNumber()).toBe(0.5);
    expect(submittedRow.recognizedContributionPoints.toNumber()).toBe(1);
    const reviewUrl = `/api/admin/v1/attendance-settlements/${versionId}/review-detail`;
    const detail = await request(httpServer(app))
      .get(reviewUrl)
      .set('Authorization', superAuth)
      .expect(200);
    expect(detail.body.data.results.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          participationIdentityId: first,
          adjustmentReason: '核对纸质签退表',
          serviceHourSources: ['负责人手工录入（纸质表）'],
          attendanceReasons: ['【纸质表录入】已核对纸质表和本人到离时间'],
          isOnsite: true,
          reviewNote: '纸质签到表第1行',
        }),
        expect.objectContaining({
          participationIdentityId: second,
          serviceHourSources: ['负责人手工录入（纸质表）'],
        }),
        expect.objectContaining({
          participationIdentityId: absent,
          isOnsite: false,
          serviceHourSources: ['负责人手工录入'],
        }),
      ]),
    );
    const other = await request(httpServer(app))
      .get(reviewUrl)
      .set('Authorization', unprivilegedAuth);
    expect(other.status).toBe(403);
    expect(JSON.stringify(other.body)).not.toContain('纸质签到表第1行');
    const postingBatchId = await verifyApprovalAndPosting(versionId);
    const entries = await prisma.participationLedgerEntry.findMany({ where: { postingBatchId } });
    expect(entries.reduce((sum, r) => sum + Number(r.serviceHoursDelta), 0)).toBe(4.5);
    expect(entries.reduce((sum, r) => sum + Number(r.recognizedPointsDelta), 0)).toBe(2);
  });

  it('rejects a new operation key when a formal posted version exists with every fact unchanged', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    await seedPostedSettlement(scenario);
    const before = await onsiteAllFacts(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-after-posted-version-0001',
    });

    expectBizError(response, REGISTRATION_MESSAGES.onsiteFrozen);
    await expect(onsiteAllFacts(scenario, target.id)).resolves.toEqual(before);
  });

  it('rejects a new operation key while final review has moved the run to posting before currentPostedVersion exists', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    await seedPostedSettlement(scenario, {
      currentPostedVersion: false,
      runStatusCode: 'posting',
    });
    const before = await onsiteAllFacts(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-during-posting-null-pointer-0001',
    });

    expectBizError(response, REGISTRATION_MESSAGES.onsiteFrozen);
    await expect(onsiteAllFacts(scenario, target.id)).resolves.toEqual(before);
  });

  it('allows a new operation key exactly at endAt because the activity is still ongoing at that boundary', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const endAt = new Date(Date.now());
    const startAt = new Date(endAt.getTime() - 60_000);
    await Promise.all([
      prisma.activity.update({
        where: { id: scenario.activityId },
        data: { startAt, endAt },
      }),
      prisma.activitySession.updateMany({
        where: { activityId: scenario.activityId },
        data: {
          startAt,
          endAt,
          checkInOpenAt: new Date(startAt.getTime() - 30 * 60_000),
          checkInCloseAt: new Date(startAt.getTime() + 30 * 60_000),
          checkOutOpenAt: new Date(endAt.getTime() - 60 * 60_000),
          checkOutCloseAt: new Date(endAt.getTime() + 30 * 60_000),
        },
      }),
    ]);
    freezeSystemTime(endAt);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-exact-activity-end-boundary-0001',
    });

    expect(response.status).toBe(201);
    expect(response.body.data.statusCode).toBe('pass');
  });

  it('rejects a new operation key when an active closure exists with every fact unchanged', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    // The active closure row is the source of truth; clear the fast posted pointer so this case
    // proves the closure gate itself rather than passing through the posted-version gate.
    const settlement = await seedPostedSettlement(scenario, {
      currentPostedVersion: false,
      runStatusCode: 'closed',
    });
    await seedActiveClosure(scenario, settlement);
    const before = await onsiteAllFacts(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-after-active-closure-0001',
    });

    expectBizError(response, REGISTRATION_MESSAGES.onsiteFrozen);
    await expect(onsiteAllFacts(scenario, target.id)).resolves.toEqual(before);
  });

  it('replays an old exact receipt after closure and adds no facts', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const request = {
      memberId: target.id,
      operationKey: 'onsite-replay-after-closure-0001',
      reason: '关账前现场补录',
    };
    const first = await onsite(scenario, request);
    expect(first.status).toBe(201);
    const settlement = await seedPostedSettlement(scenario);
    await seedActiveClosure(scenario, settlement);
    const before = await onsiteAllFacts(scenario, target.id);

    const replay = await onsite(scenario, request);

    expect(replay.status).toBe(201);
    expect(replay.body.data).toEqual(first.body.data);
    await expect(onsiteAllFacts(scenario, target.id)).resolves.toEqual(before);
  });

  it('replays an old exact receipt after the activity becomes completed and adds no facts', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const request = {
      memberId: target.id,
      operationKey: 'onsite-replay-after-completed-0001',
      reason: '完结前现场补录',
    };
    const first = await onsite(scenario, request);
    expect(first.status).toBe(201);
    await prisma.activity.update({
      where: { id: scenario.activityId },
      data: { statusCode: 'completed' },
    });
    const before = await onsiteAllFacts(scenario, target.id);

    const replay = await onsite(scenario, request);

    expect(replay.status).toBe(201);
    expect(replay.body.data).toEqual(first.body.data);
    await expect(onsiteAllFacts(scenario, target.id)).resolves.toEqual(before);
  });

  it('serializes two independent capacity pools at one and returns exactly 1 success plus 99 capacity errors', async () => {
    const scenario = await createScenario({ activityCapacity: 1, sessionCapacity: 1 });
    const targets = await Promise.all(Array.from({ length: 100 }, () => createTarget()));
    const responses = await Promise.all(
      targets.map((target, index) =>
        onsite(scenario, {
          memberId: target.id,
          operationKey: 'onsite-capacity-competition-' + index,
        }),
      ),
    );
    const successes = responses.filter((response) => response.status === 201);
    const failures = responses.filter((response) => response.status !== 201);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(99);
    const unexpectedCapacityResponses = failures
      .map((response) => ({ status: response.status, body: response.body as unknown }))
      .filter(({ status, body }) => {
        const code =
          typeof body === 'object' && body !== null && 'code' in body
            ? (body as { code?: unknown }).code
            : undefined;
        return (
          status !== Number(BizCode.ACTIVITY_CAPACITY_EXCEEDED.httpStatus) ||
          code !== BizCode.ACTIVITY_CAPACITY_EXCEEDED.code
        );
      });
    // Keep the full sanitized status/body in Jest's diff when a concurrency failure is not the
    // promised business result. A bare status assertion hid the exact Prisma/global-filter cause.
    expect(unexpectedCapacityResponses).toEqual([]);
    for (const failure of failures) expectBizError(failure, BizCode.ACTIVITY_CAPACITY_EXCEEDED);

    const [
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
      state,
      buckets,
    ] = await Promise.all([
      prisma.activityRegistration.count({ where: { activityId: scenario.activityId } }),
      prisma.activityParticipationIdentity.count({ where: { activityId: scenario.activityId } }),
      prisma.activityRegistrationRevision.count({
        where: { registration: { activityId: scenario.activityId } },
      }),
      prisma.activityParticipationRevision.count({
        where: { identity: { activityId: scenario.activityId } },
      }),
      prisma.capacityReservation.count({
        where: { identity: { activityId: scenario.activityId } },
      }),
      prisma.activityEvidenceState.findUniqueOrThrow({
        where: { activityId: scenario.activityId },
        select: { populationRevision: true },
      }),
      prisma.activityCapacityBucket.findMany({
        where: { activityId: scenario.activityId },
        select: { capacity: true, occupied: true, version: true },
        orderBy: { scopeTypeCode: 'asc' },
      }),
    ]);
    expect({
      headers,
      identities,
      registrationRevisions,
      participationRevisions,
      reservations,
    }).toEqual({
      headers: 1,
      identities: 1,
      registrationRevisions: 1,
      participationRevisions: 1,
      reservations: 2,
    });
    expect(state).toEqual({ populationRevision: 1 });
    expect(buckets).toEqual([
      { capacity: 1, occupied: 1, version: 1 },
      { capacity: 1, occupied: 1, version: 1 },
    ]);
  }, 90_000);

  it('rolls back every command fact on capacity reconciliation drift', async () => {
    const scenario = await createScenario({ activityCapacity: 2, sessionCapacity: 2 });
    const target = await createTarget();
    await prisma.activityCapacityBucket.update({
      where: {
        scopeTypeCode_scopeId: {
          scopeTypeCode: 'activity_person',
          scopeId: scenario.activityId,
        },
      },
      data: { occupied: 1 },
    });
    const before = await onsiteFacts(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-capacity-drift-0001',
    });
    expectBizError(response, BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    await expectNoOnsiteWrites(scenario, target.id, before);
  });

  it('fails closed when a non-target identity pointer drifts before another session is added', async () => {
    const scenario = await createScenario({ sessionCount: 2 });
    const target = await createTarget();
    const first = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-non-target-pointer-first-0001',
      sessionIndex: 0,
    });
    expect(first.status).toBe(201);
    await prisma.activityParticipationIdentity.update({
      where: { id: first.body.data.participationIdentityId as string },
      data: { capacityReservationId: null },
    });
    const before = await onsiteHistoricalHeadWriteChain(scenario, target.id);

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-non-target-pointer-second-0002',
      sessionIndex: 1,
    });
    expectBizError(response, BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    await expect(onsiteHistoricalHeadWriteChain(scenario, target.id)).resolves.toEqual(before);
  });

  it('requires D-5, the reusable permission, and active activity responsibility independently', async () => {
    const permissionScenario = await createScenario();
    const permissionTarget = await createTarget();
    await prisma.activityResponsibilityAssignment.create({
      data: {
        activityId: permissionScenario.activityId,
        memberId: unprivilegedMemberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: true,
        canManageAttendance: false,
        status: 'active',
        assignedByUserId: managerUserId,
        source: 'delegation',
      },
    });
    const permissionBefore = await onsiteFacts(permissionScenario, permissionTarget.id);
    const permissionDenied = await onsite(permissionScenario, {
      memberId: permissionTarget.id,
      operationKey: 'onsite-no-permission-0001',
      auth: unprivilegedAuth,
    });
    expectBizError(permissionDenied, BizCode.RBAC_FORBIDDEN);
    await expectNoOnsiteWrites(permissionScenario, permissionTarget.id, permissionBefore);

    const responsibilityScenario = await createScenario();
    const responsibilityTarget = await createTarget();
    const responsibilityBefore = await onsiteFacts(responsibilityScenario, responsibilityTarget.id);
    const globalRoleCannotBypass = await onsite(responsibilityScenario, {
      memberId: responsibilityTarget.id,
      operationKey: 'onsite-super-no-responsibility-0001',
      auth: superAuth,
    });
    expectBizError(globalRoleCannotBypass, BizCode.RBAC_FORBIDDEN);
    await expectNoOnsiteWrites(
      responsibilityScenario,
      responsibilityTarget.id,
      responsibilityBefore,
    );

    const d5Scenario = await createScenario();
    const d5Target = await createTarget();
    const d5Before = await onsiteFacts(d5Scenario, d5Target.id);
    const d5Denied = await onsite(d5Scenario, {
      memberId: d5Target.id,
      operationKey: 'onsite-d5-unlinked-0001',
      auth: unlinkedAuth,
    });
    expectBizError(d5Denied, BizCode.FORBIDDEN);
    await expectNoOnsiteWrites(d5Scenario, d5Target.id, d5Before);
  });

  it('fails before writes for inactive targets, gender/profile mismatch, and missing insurance', async () => {
    const inactiveScenario = await createScenario();
    const inactiveTarget = await createTarget(MemberStatus.INACTIVE);
    const inactiveBefore = await onsiteFacts(inactiveScenario, inactiveTarget.id);
    const inactive = await onsite(inactiveScenario, {
      memberId: inactiveTarget.id,
      operationKey: 'onsite-inactive-target-0001',
    });
    expectBizError(inactive, REGISTRATION_MESSAGES.onsiteInactive);
    await expectNoOnsiteWrites(inactiveScenario, inactiveTarget.id, inactiveBefore);

    const genderScenario = await createScenario({ activityGenderRequirementCode: 'female' });
    const genderTarget = await createTarget();
    const genderBefore = await onsiteFacts(genderScenario, genderTarget.id);
    const gender = await onsite(genderScenario, {
      memberId: genderTarget.id,
      operationKey: 'onsite-gender-missing-profile-0001',
    });
    expectBizError(gender, REGISTRATION_MESSAGES.missingGender);
    await expectNoOnsiteWrites(genderScenario, genderTarget.id, genderBefore);

    const insuranceScenario = await createScenario({ requiresInsurance: true });
    const insuranceTarget = await createTarget();
    const insuranceBefore = await onsiteFacts(insuranceScenario, insuranceTarget.id);
    const insurance = await onsite(insuranceScenario, {
      memberId: insuranceTarget.id,
      operationKey: 'onsite-missing-insurance-0001',
    });
    expectBizError(insurance, BizCode.INSURANCE_REQUIRED);
    await expectNoOnsiteWrites(insuranceScenario, insuranceTarget.id, insuranceBefore);
  });

  it('requires a published activity, a scheduled local session, and an explicit live position', async () => {
    const unpublishedScenario = await createScenario({ activityStatusCode: 'draft' });
    const unpublishedTarget = await createTarget();
    const unpublishedBefore = await onsiteFacts(unpublishedScenario, unpublishedTarget.id);
    const unpublished = await onsite(unpublishedScenario, {
      memberId: unpublishedTarget.id,
      operationKey: 'onsite-unpublished-0001',
    });
    expectBizError(unpublished, REGISTRATION_MESSAGES.onsiteUnpublished);
    await expectNoOnsiteWrites(unpublishedScenario, unpublishedTarget.id, unpublishedBefore);

    const scheduledScenario = await createScenario();
    const scheduledTarget = await createTarget();
    await prisma.activitySession.update({
      where: { id: scheduledScenario.sessions[0].id },
      data: { statusCode: 'cancelled' },
    });
    const scheduledBefore = await onsiteFacts(scheduledScenario, scheduledTarget.id);
    const notScheduled = await onsite(scheduledScenario, {
      memberId: scheduledTarget.id,
      operationKey: 'onsite-unscheduled-0001',
    });
    expectBizError(notScheduled, REGISTRATION_MESSAGES.onsiteSession);
    await expectNoOnsiteWrites(scheduledScenario, scheduledTarget.id, scheduledBefore);

    const positionScenario = await createScenario({ withPosition: true, sessionCount: 2 });
    const positionTarget = await createTarget();
    const omittedBefore = await onsiteFacts(positionScenario, positionTarget.id);
    const omitted = await onsite(positionScenario, {
      memberId: positionTarget.id,
      operationKey: 'onsite-position-omitted-0001',
      positionId: null,
    });
    expectBizError(omitted, BizCode.ACTIVITY_POSITION_REQUIRED);
    await expectNoOnsiteWrites(positionScenario, positionTarget.id, omittedBefore);
    const foreign = await onsite(positionScenario, {
      memberId: positionTarget.id,
      operationKey: 'onsite-position-foreign-0002',
      positionId: positionScenario.sessions[1].positionId,
    });
    expectBizError(foreign, REGISTRATION_MESSAGES.onsitePosition);
    await expectNoOnsiteWrites(positionScenario, positionTarget.id, omittedBefore);
  });

  it('evaluates a legal active RuleSet during onsite creation and appends a submit snapshot', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    const ruleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            valueJson: { codes: ['L1'] },
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: ruleSet.id },
      data: { statusCode: 'active' },
    });

    const response = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-legal-qualification-0001',
    });

    expect(response.status).toBe(201);
    await expect(
      prisma.qualificationEvaluationSnapshot.findMany({
        where: {
          ruleSetVersionId: ruleSet.id,
          registrationRevisionId: response.body.data.registrationRevisionId,
        },
        select: { identityId: true, evaluationPhaseCode: true, resultCode: true },
      }),
    ).resolves.toEqual([
      {
        identityId: null,
        evaluationPhaseCode: 'submit',
        resultCode: 'pass',
      },
    ]);
  });

  async function addRequiredQuestion(scenario: Scenario) {
    await prisma.registrationFormVersion.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'active',
        workflowRevision: 1,
        schemaHash: 'f'.repeat(64),
        activatedAt: new Date(),
        fields: {
          create: {
            fieldCode: 'onsite-required',
            label: '现场条件',
            typeCode: 'short_text',
            required: true,
            visibilityCode: 'self_only',
          },
        },
      },
    });
  }

  it('事后补录有必答题的场次，不代填答案、不代打卡，仍然占名额并要求核实时间', async () => {
    const scenario = await createScenario({ ...PAST, withPosition: true, activityCapacity: 1 });
    await addRequiredQuestion(scenario);
    const { activityId } = scenario;
    const read = async (path: string) =>
      (
        await request(httpServer(app))
          .get(managed(scenario) + path)
          .set('Authorization', managerAuth)
          .expect(200)
      ).body.data;
    expect((await read('')).canAddOnsiteParticipation).toBe(true);
    expect((await read('/settlement')).attendancePreparation.canAddOnsiteParticipation).toBe(true);
    const inactive = await createTarget(MemberStatus.INACTIVE);
    expectBizError(
      await onsite(scenario, { memberId: inactive.id, operationKey: 'onsite-question-inactive' }),
      REGISTRATION_MESSAGES.onsiteInactive,
    );
    const body = { memberId: (await createTarget()).id, operationKey: 'onsite-question-after-end' };
    const response = await onsite(scenario, body).expect(201);
    const { registrationRevisionId, participationIdentityId } = response.body.data;
    expect((await onsite(scenario, body).expect(201)).body.data).toEqual(response.body.data);
    expectBizError(
      await onsite(scenario, { ...body, operationKey: 'onsite-question-duplicate' }),
      REGISTRATION_MESSAGES.onsiteDuplicate,
    );
    expect(
      await prisma.activityRegistrationRevision.findUniqueOrThrow({
        where: { id: registrationRevisionId },
        select: { sourceCode: true, formVersionId: true, answersHash: true, answers: true },
      }),
    ).toEqual({ sourceCode: 'onsite', formVersionId: null, answersHash: null, answers: [] });
    expect(await prisma.attendancePunchEvent.count({ where: { activityId } })).toBe(0);
    expect(await countUnrecordedWalkIns(prisma, activityId)).toBe(1);
    expectBizError(await sealScenario(scenario), ATTENDANCE_MESSAGES.missingOnsiteTimes);
    expectBizError(
      await onsite(scenario, {
        memberId: (await createTarget()).id,
        operationKey: 'onsite-question-full',
      }),
      BizCode.ACTIVITY_CAPACITY_EXCEEDED,
    );
    await attendanceRecord(
      scenario,
      [
        {
          participationIdentityId,
          checkInAt: PAST.startAt.toISOString(),
          checkOutAt: PAST.endAt.toISOString(),
        },
      ],
      'paper-question-after-end',
    ).expect(201);
    expect(await countUnrecordedWalkIns(prisma, activityId)).toBe(0);
  });

  it('跨场补录保留当前报名的普通回答和本人附件，取消后再补录不恢复旧资料', async () => {
    const scenario = await createScenario({ sessionCount: 4 });
    const { activityId, sessions } = scenario;
    await prisma.activity.update({
      where: { id: activityId },
      data: { isPublicRegistration: true, allocationModeCode: 'first_come' },
    });
    await prisma.registrationFormVersion.create({
      data: {
        activityId,
        version: 1,
        statusCode: 'active',
        workflowRevision: 1,
        schemaHash: 'e'.repeat(64),
        activatedAt: new Date(),
        fields: {
          create: [
            {
              fieldCode: 'arrival',
              label: '到场方式',
              typeCode: 'short_text',
              required: true,
              visibilityCode: 'self_and_owner',
            },
            {
              fieldCode: 'proof',
              label: '凭证',
              typeCode: 'file',
              required: true,
              visibilityCode: 'self_only',
            },
          ],
        },
      },
    });
    const base = '/api/app/v1/activities/' + activityId;
    await prisma.attachmentTypeConfig.create({
      data: {
        code: 'registration-upload-session',
        displayName: '报名会话附件',
        ownerTable: 'registration_upload_sessions',
        defaultMaxSizeBytes: 10 * 1024 * 1024,
        defaultMimeWhitelist: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
      },
    });
    const uploadPath = base + '/registration-upload-sessions';
    const user = (path: string) =>
      request(httpServer(app)).post(path).set('Authorization', unprivilegedAuth);
    const upload = (await user(uploadPath).expect(201)).body.data as { id: string; token: string };
    await user(uploadPath + '/' + upload.id + '/files')
      .field('token', upload.token)
      .attach('file', VALID_PNG_IMAGE, { filename: 'walk.png', contentType: 'image/png' })
      .expect(200);
    const registered = await user(base + '/registrations')
      .send({
        operationKey: 'self-later-session-form-test',
        formVersion: 1,
        answers: [
          { fieldCode: 'arrival', value: '步行' },
          { fieldCode: 'proof', uploadSessionId: upload.id },
        ],
        preferences: [{ sessionId: sessions[3].id, positionIds: [] }],
      })
      .expect(201);
    const id = registered.body.data.registrationId as string;
    const managePath = managed(scenario) + '/registrations/' + id;
    const filesPath = '/api/app/v1/my/registrations/' + id + '/attachments';
    const get = (path: string, auth: string) =>
      request(httpServer(app)).get(path).set('Authorization', auth);
    const read = async () => ({
      answers: (await get(managePath + '/answers', managerAuth).expect(200)).body.data,
      files: (await get(filesPath, unprivilegedAuth).expect(200)).body.data,
    });
    expect(
      await prisma.activityParticipationIdentity.findFirst({
        where: { registrationId: id, sessionId: sessions[3].id },
      }),
    ).toMatchObject({ currentStatusCode: 'pass' });
    await prisma.activity.update({ where: { id: activityId }, data: { startAt: PAST.startAt } });
    await prisma.activitySession.updateMany({
      where: { id: { in: sessions.slice(0, 3).map((s) => s.id) } },
      data: PAST,
    });
    const before = await read();
    expect(before.answers).toEqual([{ label: '到场方式', displayValue: '步行' }]);
    expect(before.files).toHaveLength(1);
    const add = async (sessionIndex: number) => {
      const res = await onsite(scenario, {
        memberId: unprivilegedMemberId,
        sessionIndex,
        operationKey: 'onsite-keep-form-' + sessionIndex,
      }).expect(201);
      expect(
        await prisma.registrationFormAnswer.count({
          where: { registrationRevisionId: res.body.data.registrationRevisionId },
        }),
      ).toBe(0);
    };
    for (const index of [0, 1]) {
      await add(index);
      expect(await read()).toEqual(before);
    }
    const download = filesPath + '/' + before.files[0].id + '/download';
    await get(download, unprivilegedAuth).expect(200);
    await get(download, managerAuth).expect(404);
    await get(managePath + '/answers', unprivilegedAuth).expect(404);
    await request(httpServer(app))
      .patch(managePath + '/cancel')
      .set('Authorization', managerAuth)
      .send({})
      .expect(200);
    await add(2);
    expect(await read()).toEqual({ answers: [], files: [] });
    await get(download, unprivilegedAuth).expect(404);
  });

  it('多场次有题目时只允许事后补录已结束的场次，不能借此绕过未开始场次的报名表', async () => {
    const now = Date.now();
    const first = { startAt: new Date(now - 4 * 3600_000), endAt: new Date(now - 3600_000) };
    const second = { startAt: new Date(now + 3600_000), endAt: new Date(now + 4 * 3600_000) };
    const scenario = await createScenario({
      startAt: new Date(first.startAt.getTime() - 3600_000),
      endAt: second.endAt,
      sessionCount: 2,
    });
    await prisma.activitySession.update({ where: { id: scenario.sessions[0].id }, data: first });
    await prisma.activitySession.update({ where: { id: scenario.sessions[1].id }, data: second });
    await addRequiredQuestion(scenario);
    const memberId = (await createTarget()).id;
    const late = await onsite(scenario, {
      memberId,
      operationKey: 'onsite-earlier-session',
    }).expect(201);
    expect(await countUnrecordedWalkIns(prisma, scenario.activityId)).toBe(1);
    const future = await onsite(scenario, {
      memberId,
      sessionIndex: 1,
      operationKey: 'onsite-later-session',
    });
    expect(future.body.code).toBe(21039);
    expect(future.body.message).toMatch(/报名表.*场次结束/);
    const row = {
      participationIdentityId: late.body.data.participationIdentityId,
      checkOutAt: first.endAt.toISOString(),
    };
    expectBizError(
      await attendanceRecord(
        scenario,
        [
          {
            ...row,
            checkInAt: new Date(first.startAt.getTime() - 1).toISOString(),
          },
        ],
        'paper-before-session',
      ),
      ATTENDANCE_MESSAGES.paperBounds,
      { strictMessage: false },
    );
    await attendanceRecord(
      scenario,
      [{ ...row, checkInAt: first.startAt.toISOString() }],
      'paper-within-session',
    ).expect(201);
  });

  it('仅有义工号不能通过有年龄要求的现场补录，补齐生日后可提交', async () => {
    const scenario = await createScenario();
    const target = await createTarget();
    await prisma.memberProfile.create({ data: { memberId: target.id, volunteerNo: 'SYN-ONSITE' } });
    const rule = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: scenario.activityId,
        version: 1,
        statusCode: 'draft',
        rules: {
          create: {
            ruleTypeCode: 'age',
            enforcementCode: 'block',
            operator: 'between',
            valueJson: { minYears: 18 },
            sortOrder: 1,
          },
        },
      },
      select: { id: true },
    });
    await prisma.activityQualificationRuleSet.update({
      where: { id: rule.id },
      data: { statusCode: 'active' },
    });
    const before = await onsiteFacts(scenario, target.id);
    expectBizError(
      await onsite(scenario, {
        memberId: target.id,
        operationKey: 'onsite-profile-no-birthdate-0001',
      }),
      REGISTRATION_MESSAGES.missingBirthDate,
    );
    await expectNoOnsiteWrites(scenario, target.id, before);
    await prisma.memberProfile.update({
      where: { memberId: target.id },
      data: { birthDate: new Date('2000-04-12T00:00:00.000Z') },
    });
    const accepted = await onsite(scenario, {
      memberId: target.id,
      operationKey: 'onsite-profile-birthdate-added-0002',
    });
    expect(accepted.status).toBe(201);
  });

  it('开场前不能用现场补录跳过报名表，资格规则配置异常时也不写入', async () => {
    const formScenario = await createScenario();
    const formTarget = await createTarget();
    await addRequiredQuestion(formScenario);
    const formBefore = await onsiteFacts(formScenario, formTarget.id);
    const formBlocked = await onsite(formScenario, {
      memberId: formTarget.id,
      operationKey: 'onsite-form-blocked-0001',
    });
    expectBizError(formBlocked, REGISTRATION_MESSAGES.onsiteForm);
    await expectNoOnsiteWrites(formScenario, formTarget.id, formBefore);

    const rulesScenario = await createScenario();
    const rulesTarget = await createTarget();
    await prisma.activityQualificationRuleSet.create({
      data: { activityId: rulesScenario.activityId, version: 1, statusCode: 'active' },
    });
    const rulesBefore = await onsiteFacts(rulesScenario, rulesTarget.id);
    const rulesBlocked = await onsite(rulesScenario, {
      memberId: rulesTarget.id,
      operationKey: 'onsite-rules-blocked-0001',
    });
    expect(rulesBlocked.status).toBe(409);
    expect(rulesBlocked.body.code).toBe(21041);
    expect(rulesBlocked.body.data).toBeNull();
    await expectNoOnsiteWrites(rulesScenario, rulesTarget.id, rulesBefore);

    const bindingScenario = await createScenario({ withPosition: true });
    const bindingTarget = await createTarget();
    const boundPositionId = bindingScenario.sessions[0].positionId;
    if (boundPositionId === null) throw new Error('onsite fixture position is missing');
    const boundRuleSet = await prisma.activityQualificationRuleSet.create({
      data: {
        activityId: bindingScenario.activityId,
        sessionId: bindingScenario.sessions[0].id,
        positionId: boundPositionId,
        version: 1,
        statusCode: 'draft',
      },
      select: { id: true },
    });
    await prisma.activitySessionPosition.update({
      where: { id: boundPositionId },
      data: { qualificationRuleSetId: boundRuleSet.id },
    });
    const bindingBefore = await onsiteFacts(bindingScenario, bindingTarget.id);
    const bindingBlocked = await onsite(bindingScenario, {
      memberId: bindingTarget.id,
      operationKey: 'onsite-position-ruleset-blocked-0001',
    });
    expect(bindingBlocked.status).toBe(409);
    expect(bindingBlocked.body.code).toBe(21041);
    expect(bindingBlocked.body.data).toBeNull();
    await expectNoOnsiteWrites(bindingScenario, bindingTarget.id, bindingBefore);
  });
});
