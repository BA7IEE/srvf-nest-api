import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { draftVisibility } from './activity-draft-privacy';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { MemberStatus, MembershipStatus, Prisma, UserStatus } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import appConfig from '../../config/app.config';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { isFormalMemberGradeCode } from '../members/member-grade';
import { ActivityResponsibilityAuditRecorder } from './activity-responsibility-audit-recorder';
import {
  ActivityResponsibilitiesResponseDto,
  ActivityResponsibilityAssignmentDto,
  ActivityResponsibilityMemberDto,
  AssignLegacyActivityInitiatorDto,
  ClaimLegacyActivityDto,
  CreateActivityCollaboratorDto,
  TransferActivityOwnerDto,
  TransferActivityInitiatorDto,
} from './activity-responsibility.dto';
import { ActivityInitiationPolicy } from './activity-initiation-policy';
import { ActivityResponsibilityGrantProjector } from './activity-responsibility-grant-projector';
import { ActivityResponsibilityNotificationProducer } from './activity-responsibility-notification-producer';
import { freezeResponsibility } from './activity-recipient-freeze';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';

type PrismaTx = Prisma.TransactionClient;

const assignmentSelect = {
  id: true,
  activityId: true,
  memberId: true,
  responsibilityType: true,
  canManageRegistrations: true,
  canManageAttendance: true,
  status: true,
  startedAt: true,
  endedAt: true,
  assignedByUserId: true,
  endedByUserId: true,
  source: true,
  reason: true,
  member: {
    select: {
      id: true,
      memberNo: true,
      realName: true,
      nickname: true,
      gradeCode: true,
    },
  },
} as const satisfies Prisma.ActivityResponsibilityAssignmentSelect;

type AssignmentView = Prisma.ActivityResponsibilityAssignmentGetPayload<{
  select: typeof assignmentSelect;
}>;

// issue #1048 T1:`ActivityResponsibilityMemberDto` 多了后端拼装的 `label`,而 Prisma 行里没有。
// 本文件四处人员引用(1 处 assignment.member + 3 处 initiator)同形,收成一个本地小工具;
// 格式本体仍在 common/identity/member-label.util.ts,这里不重写格式。
type MemberRefRow = {
  id: string;
  memberNo: string;
  realName: string;
  nickname: string | null;
  gradeCode: string | null;
};

function toMemberRefDto(row: MemberRefRow): ActivityResponsibilityMemberDto;
function toMemberRefDto(row: MemberRefRow | null): ActivityResponsibilityMemberDto | null;
function toMemberRefDto(row: MemberRefRow | null): ActivityResponsibilityMemberDto | null {
  return row === null
    ? null
    : { id: row.id, gradeCode: row.gradeCode, ...toMemberLabelFields(row) };
}

@Injectable()
export class ActivityResponsibilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policy: ActivityResponsibilityPolicy,
    private readonly initiationPolicy: ActivityInitiationPolicy,
    private readonly projector: ActivityResponsibilityGrantProjector,
    private readonly audit: ActivityResponsibilityAuditRecorder,
    private readonly notificationProducer: ActivityResponsibilityNotificationProducer,
    @Inject(appConfig.KEY)
    private readonly config: ConfigType<typeof appConfig>,
  ) {}

  private assertWorkflowEnabled(): void {
    if (!this.config.activityResponsibilityWorkflow.enabled) {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
  }

  private toAssignmentDto(row: AssignmentView): ActivityResponsibilityAssignmentDto {
    return { ...row, member: toMemberRefDto(row.member) };
  }

  private async lockActivity(activityId: string, tx: PrismaTx): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Activity"
      WHERE id = ${activityId} AND "deletedAt" IS NULL
      FOR UPDATE
    `;
    if (rows.length === 0) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }

  private async lockMembers(memberIds: string[], tx: PrismaTx): Promise<void> {
    const ids = [...new Set(memberIds)].sort();
    if (ids.length === 0) return;
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM "Member"
      WHERE id IN (${Prisma.join(ids)}) AND "deletedAt" IS NULL
      ORDER BY id
      FOR UPDATE
    `);
    if (rows.length !== ids.length) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID);
    }
  }

  private async lockAssignment(assignmentId: string, tx: PrismaTx): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM activity_responsibility_assignments
      WHERE id = ${assignmentId}
      FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_NOT_FOUND);
    }
  }

  private async assertActiveTarget(
    memberId: string,
    tx: PrismaTx,
    options?: { formal?: boolean },
  ): Promise<void> {
    const target = await tx.member.findFirst({
      where: { id: memberId, deletedAt: null, status: MemberStatus.ACTIVE },
      select: {
        gradeCode: true,
        users: {
          where: { deletedAt: null, status: UserStatus.ACTIVE },
          take: 1,
          select: { id: true },
        },
      },
    });
    if (
      !target ||
      target.users.length === 0 ||
      (options?.formal && !isFormalMemberGradeCode(target.gradeCode))
    ) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID);
    }
  }

  private async assertCollaboratorEligible(
    activityId: string,
    memberId: string,
    organizationId: string,
    tx: PrismaTx,
  ): Promise<void> {
    const now = new Date();
    const [registration, membership] = await Promise.all([
      tx.activityRegistration.findFirst({
        where: {
          activityId,
          memberId,
          statusCode: 'pass',
          deletedAt: null,
        },
        select: { id: true },
      }),
      tx.memberOrganizationMembership.findFirst({
        where: {
          memberId,
          organizationId,
          status: MembershipStatus.ACTIVE,
          deletedAt: null,
          startedAt: { lte: now },
          OR: [{ endedAt: null }, { endedAt: { gte: now } }],
        },
        select: { id: true },
      }),
    ]);
    if (!registration && !membership) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID);
    }
  }

  private async createOwner(
    tx: PrismaTx,
    args: {
      activityId: string;
      memberId: string;
      actorUserId: string;
      source: 'publish' | 'transfer' | 'legacy-claim';
      reason?: string;
      now: Date;
    },
  ): Promise<AssignmentView> {
    await this.assertActiveTarget(args.memberId, tx, { formal: true });
    const assignment = await tx.activityResponsibilityAssignment.create({
      data: {
        activityId: args.activityId,
        memberId: args.memberId,
        responsibilityType: 'owner',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        startedAt: args.now,
        assignedByUserId: args.actorUserId,
        source: args.source,
        reason: args.reason,
      },
      select: assignmentSelect,
    });
    await this.projector.projectOwner({
      tx,
      assignmentId: assignment.id,
      activityId: args.activityId,
      memberId: args.memberId,
      actorUserId: args.actorUserId,
      now: args.now,
    });
    return assignment;
  }

  private async createCollaborator(
    tx: PrismaTx,
    args: {
      activityId: string;
      memberId: string;
      actorUserId: string;
      canManageRegistrations: boolean;
      canManageAttendance: boolean;
      reason?: string;
      source: 'delegation' | 'transfer' | 'admin';
      now: Date;
    },
  ): Promise<AssignmentView> {
    const assignment = await tx.activityResponsibilityAssignment.create({
      data: {
        activityId: args.activityId,
        memberId: args.memberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: args.canManageRegistrations,
        canManageAttendance: args.canManageAttendance,
        status: 'active',
        startedAt: args.now,
        assignedByUserId: args.actorUserId,
        source: args.source,
        reason: args.reason,
      },
      select: assignmentSelect,
    });
    await this.projector.projectCollaborator({
      tx,
      assignmentId: assignment.id,
      activityId: args.activityId,
      memberId: args.memberId,
      actorUserId: args.actorUserId,
      canManageRegistrations: args.canManageRegistrations,
      canManageAttendance: args.canManageAttendance,
      now: args.now,
    });
    return assignment;
  }

  private async endAssignment(
    tx: PrismaTx,
    assignment: AssignmentView,
    actorUserId: string,
    now: Date,
    status: 'ended' | 'revoked' = 'ended',
  ): Promise<void> {
    await tx.activityResponsibilityAssignment.update({
      where: { id: assignment.id },
      data: { status, endedAt: now, endedByUserId: actorUserId },
    });
    await this.projector.endAssignmentBindings({
      tx,
      activityId: assignment.activityId,
      memberId: assignment.memberId,
      responsibilityType: assignment.responsibilityType,
      canManageRegistrations: assignment.canManageRegistrations,
      canManageAttendance: assignment.canManageAttendance,
      now,
    });
  }

  async createOwnerForPublish(
    tx: PrismaTx,
    activityId: string,
    initiatorMemberId: string | null,
    actorUserId: string,
    now: Date,
    actorRoleSnap: CurrentUserPayload['role'],
    auditMeta: AuditMeta,
  ): Promise<void> {
    this.assertWorkflowEnabled();
    if (!initiatorMemberId) throw new BizException(BizCode.ACTIVITY_LEGACY_OWNER_REQUIRED);
    await this.lockMembers([initiatorMemberId], tx);
    try {
      const assignment = await this.createOwner(tx, {
        activityId,
        memberId: initiatorMemberId,
        actorUserId,
        source: 'publish',
        now,
      });
      await this.audit.log({
        activityId,
        operation: 'responsibility-owner-create',
        assignmentId: assignment.id,
        targetMemberId: initiatorMemberId,
        source: 'publish',
        actorUserId,
        actorRoleSnap,
        auditMeta,
        tx,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  private async lockVisibleActivity(
    activityId: string,
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
  ) {
    await this.lockActivity(activityId, tx);
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (
      !actor ||
      actor.memberId !== user.memberId ||
      actor.role !== user.role ||
      !(await tx.activity.findFirst({
        where: { id: activityId, deletedAt: null, AND: draftVisibility(actor.memberId) },
        select: { id: true },
      }))
    )
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
  }

  async list(
    activityId: string,
    user: CurrentUserPayload,
  ): Promise<ActivityResponsibilitiesResponseDto> {
    this.assertWorkflowEnabled();
    const activity = await this.prisma.activity.findFirst({
      where: { id: activityId, deletedAt: null, AND: draftVisibility(user.memberId) },
      select: {
        id: true,
        statusCode: true,
        initiator: {
          select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
        },
      },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    await this.policy.assertOwnerOrOverride(this.prisma, activityId, user);
    const assignments = await this.prisma.activityResponsibilityAssignment.findMany({
      where: { activityId, status: 'active' },
      orderBy: [{ responsibilityType: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
      select: assignmentSelect,
    });
    const owner = assignments.find((item) => item.responsibilityType === 'owner') ?? null;
    return {
      activityId,
      initiator: toMemberRefDto(activity.initiator),
      owner: owner ? this.toAssignmentDto(owner) : null,
      collaborators: assignments
        .filter((item) => item.responsibilityType === 'collaborator')
        .map((item) => this.toAssignmentDto(item)),
      legacyUnassigned:
        (activity.statusCode === 'draft' && activity.initiator === null) ||
        (activity.statusCode === 'published' && owner === null),
    };
  }

  async listManaged(
    activityId: string,
    memberId: string,
  ): Promise<ActivityResponsibilitiesResponseDto> {
    this.assertWorkflowEnabled();
    const activity = await this.prisma.activity.findFirst({
      where: {
        id: activityId,
        deletedAt: null,
        AND: draftVisibility(memberId),
        OR: [
          { initiatorMemberId: memberId },
          { responsibilityAssignments: { some: { memberId, status: 'active' } } },
        ],
      },
      select: {
        id: true,
        statusCode: true,
        initiator: {
          select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
        },
      },
    });
    if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    const assignments = await this.prisma.activityResponsibilityAssignment.findMany({
      where: { activityId, status: 'active' },
      orderBy: [{ responsibilityType: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
      select: assignmentSelect,
    });
    const owner = assignments.find((item) => item.responsibilityType === 'owner') ?? null;
    return {
      activityId,
      initiator: toMemberRefDto(activity.initiator),
      owner: owner ? this.toAssignmentDto(owner) : null,
      collaborators: assignments
        .filter((item) => item.responsibilityType === 'collaborator')
        .map((item) => this.toAssignmentDto(item)),
      legacyUnassigned:
        (activity.statusCode === 'draft' && activity.initiator === null) ||
        (activity.statusCode === 'published' && owner === null),
    };
  }

  async addCollaborator(
    activityId: string,
    dto: CreateActivityCollaboratorDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'owner-or-override' | 'owner' = 'owner-or-override',
  ): Promise<ActivityResponsibilityAssignmentDto> {
    this.assertWorkflowEnabled();
    if (!dto.canManageRegistrations && !dto.canManageAttendance) {
      throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_TARGET_INVALID);
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockVisibleActivity(activityId, tx, user);
        if (authorization === 'owner') {
          await this.policy.assertOwner(tx, activityId, user);
        } else {
          await this.policy.assertOwnerOrOverride(tx, activityId, user);
        }
        await this.lockMembers([dto.memberId], tx);
        await this.assertActiveTarget(dto.memberId, tx);
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { organizationId: true, title: true },
        });
        await this.assertCollaboratorEligible(
          activityId,
          dto.memberId,
          activity.organizationId,
          tx,
        );
        const now = new Date();
        const assignment = await this.createCollaborator(tx, {
          activityId,
          memberId: dto.memberId,
          actorUserId: user.id,
          canManageRegistrations: dto.canManageRegistrations,
          canManageAttendance: dto.canManageAttendance,
          reason: dto.reason?.trim() || undefined,
          source: 'delegation',
          now,
        });
        await this.audit.log({
          activityId,
          operation: 'responsibility-collaborator-create',
          assignmentId: assignment.id,
          targetMemberId: dto.memberId,
          canManageRegistrations: dto.canManageRegistrations,
          canManageAttendance: dto.canManageAttendance,
          source: 'delegation',
          actorUserId: user.id,
          actorRoleSnap: user.role,
          auditMeta,
          tx,
        });
        await this.notificationProducer.enqueueCollaboratorAssigned(tx, {
          assignmentId: assignment.id,
          activityTitle: activity.title,
          cohort: await freezeResponsibility(tx, {
            cohortKey: `responsibility-delegate:${assignment.id}`,
            aggregateType: 'activity_responsibility_assignment',
            aggregateIds: [assignment.id],
            basisRef: [`assignment:${assignment.id}`],
            memberIds: [dto.memberId],
            at: assignment.startedAt,
          }),
        });
        return this.toAssignmentDto(assignment);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  async endCollaborator(
    activityId: string,
    assignmentId: string,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'owner-or-override' | 'owner' = 'owner-or-override',
  ): Promise<ActivityResponsibilityAssignmentDto> {
    this.assertWorkflowEnabled();
    const seed = await this.prisma.activityResponsibilityAssignment.findFirst({
      where: { id: assignmentId, activityId, responsibilityType: 'collaborator' },
      select: { memberId: true },
    });
    if (!seed) throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_NOT_FOUND);
    return this.prisma.$transaction(async (tx) => {
      await this.lockVisibleActivity(activityId, tx, user);
      if (authorization === 'owner') {
        await this.policy.assertOwner(tx, activityId, user);
      } else {
        await this.policy.assertOwnerOrOverride(tx, activityId, user);
      }
      await this.lockMembers([seed.memberId], tx);
      await this.lockAssignment(assignmentId, tx);
      const assignment = await tx.activityResponsibilityAssignment.findFirst({
        where: {
          id: assignmentId,
          activityId,
          responsibilityType: 'collaborator',
          status: 'active',
        },
        select: assignmentSelect,
      });
      if (!assignment) throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_NOT_FOUND);
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { title: true },
      });
      const now = new Date();
      await this.endAssignment(tx, assignment, user.id, now);
      await this.audit.log({
        activityId,
        operation: 'responsibility-collaborator-end',
        assignmentId,
        targetMemberId: assignment.memberId,
        actorUserId: user.id,
        actorRoleSnap: user.role,
        auditMeta,
        tx,
      });
      await this.notificationProducer.enqueueCollaboratorEnded(tx, {
        assignmentId,
        activityTitle: activity.title,
        endedAt: now,
        cohort: await freezeResponsibility(tx, {
          cohortKey: `responsibility-delegate-end:${assignmentId}:${now.toISOString()}`,
          aggregateType: 'activity_responsibility_assignment',
          aggregateIds: [assignmentId],
          basisRef: [`assignment:${assignmentId}`],
          memberIds: [assignment.memberId],
          at: now,
        }),
      });
      return this.toAssignmentDto({
        ...assignment,
        status: 'ended',
        endedAt: now,
        endedByUserId: user.id,
      });
    });
  }

  async transferOwner(
    activityId: string,
    dto: TransferActivityOwnerDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
    authorization: 'owner-or-override' | 'owner' = 'owner-or-override',
  ): Promise<ActivityResponsibilitiesResponseDto> {
    this.assertWorkflowEnabled();
    return this.prisma.$transaction(async (tx) => {
      await this.lockVisibleActivity(activityId, tx, user);
      if (authorization === 'owner') {
        await this.policy.assertOwner(tx, activityId, user);
      } else {
        await this.policy.assertOwnerOrOverride(tx, activityId, user);
      }
      const currentOwnerSeed = await tx.activityResponsibilityAssignment.findFirst({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
        select: { memberId: true },
      });
      if (!currentOwnerSeed) throw new BizException(BizCode.ACTIVITY_LEGACY_OWNER_REQUIRED);
      if (currentOwnerSeed.memberId === dto.newOwnerMemberId) {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }
      await this.lockMembers([currentOwnerSeed.memberId, dto.newOwnerMemberId], tx);
      await this.assertActiveTarget(dto.newOwnerMemberId, tx, { formal: true });
      const currentOwner = await tx.activityResponsibilityAssignment.findFirst({
        where: { activityId, responsibilityType: 'owner', status: 'active' },
        select: assignmentSelect,
      });
      if (!currentOwner) throw new BizException(BizCode.ACTIVITY_LEGACY_OWNER_REQUIRED);
      const newOwnerCollaborator = await tx.activityResponsibilityAssignment.findFirst({
        where: { activityId, memberId: dto.newOwnerMemberId, status: 'active' },
        select: assignmentSelect,
      });
      const now = new Date();
      if (newOwnerCollaborator) {
        await this.endAssignment(tx, newOwnerCollaborator, user.id, now);
      }
      await this.endAssignment(tx, currentOwner, user.id, now);
      const newOwner = await this.createOwner(tx, {
        activityId,
        memberId: dto.newOwnerMemberId,
        actorUserId: user.id,
        source: 'transfer',
        reason: dto.reason.trim(),
        now,
      });
      if (dto.retainPreviousOwnerAsCollaborator) {
        await this.createCollaborator(tx, {
          activityId,
          memberId: currentOwner.memberId,
          actorUserId: user.id,
          canManageRegistrations: true,
          canManageAttendance: true,
          reason: dto.reason.trim(),
          source: 'transfer',
          now,
        });
      }
      await this.audit.log({
        activityId,
        operation: 'responsibility-transfer',
        assignmentId: newOwner.id,
        targetMemberId: dto.newOwnerMemberId,
        source: 'transfer',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        auditMeta,
        tx,
      });
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          title: true,
          statusCode: true,
          initiator: {
            select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
          },
        },
      });
      const activeAssignments = await tx.activityResponsibilityAssignment.findMany({
        where: { activityId, status: 'active' },
        orderBy: [{ responsibilityType: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
        select: assignmentSelect,
      });
      const responseOwner =
        activeAssignments.find((item) => item.responsibilityType === 'owner') ?? null;
      await this.notificationProducer.enqueueOwnerTransferred(tx, {
        assignmentId: newOwner.id,
        oldOwnerMemberId: currentOwner.memberId,
        newOwnerMemberId: dto.newOwnerMemberId,
        activityTitle: activity.title,
        cohort: await freezeResponsibility(tx, {
          cohortKey: `responsibility-transfer:${newOwner.id}`,
          aggregateType: 'activity_responsibility_assignment',
          aggregateIds: [newOwner.id],
          basisRef: [`assignment:${newOwner.id}`],
          memberIds: [currentOwner.memberId, dto.newOwnerMemberId],
          at: newOwner.startedAt,
        }),
      });
      return {
        activityId,
        initiator: toMemberRefDto(activity.initiator),
        owner: responseOwner ? this.toAssignmentDto(responseOwner) : null,
        collaborators: activeAssignments
          .filter((item) => item.responsibilityType === 'collaborator')
          .map((item) => this.toAssignmentDto(item)),
        legacyUnassigned:
          (activity.statusCode === 'draft' && activity.initiator === null) ||
          (activity.statusCode === 'published' && responseOwner === null),
      };
    });
  }

  async transferInitiator(
    activityId: string,
    dto: TransferActivityInitiatorDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityResponsibilitiesResponseDto> {
    this.assertWorkflowEnabled();
    return this.prisma.$transaction(async (tx) => {
      await this.lockActivity(activityId, tx);
      await this.policy.assertDraftInitiator(tx, activityId, user);
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          statusCode: true,
          organizationId: true,
          initiatorMemberId: true,
          publishReviews: {
            where: { status: 'pending' },
            take: 1,
            select: { id: true },
          },
        },
      });
      if (activity.statusCode !== 'draft') {
        throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
      }
      if (activity.publishReviews.length > 0) {
        throw new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_PENDING);
      }
      if (!activity.initiatorMemberId) {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_NOT_FOUND);
      }
      if (activity.initiatorMemberId === dto.newInitiatorMemberId) {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }

      await this.lockMembers([activity.initiatorMemberId, dto.newInitiatorMemberId], tx);
      await this.initiationPolicy.assertInitiatorEligible(
        user,
        activity.organizationId,
        dto.newInitiatorMemberId,
        tx,
      );
      await tx.activity.update({
        where: { id: activityId },
        data: { initiatorMemberId: dto.newInitiatorMemberId },
      });
      await this.audit.log({
        activityId,
        operation: 'responsibility-transfer-initiator',
        targetMemberId: dto.newInitiatorMemberId,
        source: 'transfer',
        reason: dto.reason,
        actorUserId: user.id,
        actorRoleSnap: user.role,
        auditMeta,
        tx,
      });

      const updated = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: {
          statusCode: true,
          initiator: {
            select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
          },
        },
      });
      const assignments = await tx.activityResponsibilityAssignment.findMany({
        where: { activityId, status: 'active' },
        orderBy: [{ responsibilityType: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
        select: assignmentSelect,
      });
      const owner = assignments.find((item) => item.responsibilityType === 'owner') ?? null;
      return {
        activityId,
        initiator: toMemberRefDto(updated.initiator),
        owner: owner ? this.toAssignmentDto(owner) : null,
        collaborators: assignments
          .filter((item) => item.responsibilityType === 'collaborator')
          .map((item) => this.toAssignmentDto(item)),
        legacyUnassigned:
          (updated.statusCode === 'draft' && updated.initiator === null) ||
          (updated.statusCode === 'published' && owner === null),
      };
    });
  }

  async claimLegacy(
    activityId: string,
    dto: ClaimLegacyActivityDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityResponsibilityAssignmentDto> {
    this.assertWorkflowEnabled();
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockActivity(activityId, tx);
        await this.policy.assertOverride(activityId, user);
        const activity = await tx.activity.findUniqueOrThrow({
          where: { id: activityId },
          select: { statusCode: true },
        });
        if (activity.statusCode !== 'published') {
          throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
        }
        await this.lockMembers([dto.ownerMemberId], tx);
        const existing = await tx.activityResponsibilityAssignment.count({
          where: { activityId, status: 'active' },
        });
        if (existing > 0) {
          throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
        }
        const now = new Date();
        const assignment = await this.createOwner(tx, {
          activityId,
          memberId: dto.ownerMemberId,
          actorUserId: user.id,
          source: 'legacy-claim',
          reason: dto.reason.trim(),
          now,
        });
        await this.audit.log({
          activityId,
          operation: 'responsibility-legacy-claim',
          assignmentId: assignment.id,
          targetMemberId: dto.ownerMemberId,
          source: 'legacy-claim',
          actorUserId: user.id,
          actorRoleSnap: user.role,
          auditMeta,
          tx,
        });
        return this.toAssignmentDto(assignment);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }
      throw error;
    }
  }

  async assignLegacyInitiator(
    activityId: string,
    dto: AssignLegacyActivityInitiatorDto,
    user: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<ActivityResponsibilitiesResponseDto> {
    this.assertWorkflowEnabled();
    return this.prisma.$transaction(async (tx) => {
      await this.lockActivity(activityId, tx);
      await this.policy.assertOverride(activityId, user, tx);
      await this.lockMembers([dto.memberId], tx);
      await this.assertActiveTarget(dto.memberId, tx, { formal: true });
      const activity = await tx.activity.findUniqueOrThrow({
        where: { id: activityId },
        select: { statusCode: true, initiatorMemberId: true },
      });
      if (activity.statusCode !== 'draft') {
        throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
      }
      if (activity.initiatorMemberId !== null) {
        throw new BizException(BizCode.ACTIVITY_RESPONSIBILITY_ALREADY_EXISTS);
      }
      // 旧后台创建审计已能识别创建者的草稿不能当成无人认领的历史记录。
      if (
        await tx.auditLog.findFirst({
          where: {
            resourceType: 'activity',
            resourceId: activityId,
            event: 'activity.publish',
            success: true,
            actorUserId: { not: null },
            context: { path: ['extra', 'operation'], equals: 'create' },
          },
          select: { id: true },
        })
      )
        throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      const assigned = await tx.activity.update({
        where: { id: activityId },
        data: { initiatorMemberId: dto.memberId },
        select: {
          initiator: {
            select: { id: true, memberNo: true, realName: true, nickname: true, gradeCode: true },
          },
        },
      });
      await this.audit.log({
        activityId,
        operation: 'responsibility-assign-initiator',
        targetMemberId: dto.memberId,
        source: 'admin',
        actorUserId: user.id,
        actorRoleSnap: user.role,
        auditMeta,
        tx,
      });
      // 仅回执本次指派，不用指派人的身份再读取新发起人的草稿。
      return {
        activityId,
        initiator: toMemberRefDto(assigned.initiator),
        owner: null,
        collaborators: [],
        legacyUnassigned: false,
      };
    });
  }
}
