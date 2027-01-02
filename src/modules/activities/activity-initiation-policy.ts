import { Injectable } from '@nestjs/common';
import {
  MemberStatus,
  MembershipStatus,
  OrganizationStatus,
  Role,
  UserStatus,
  type Prisma,
} from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { isFormalMemberGradeCode } from '../members/member-grade';
import { RbacService } from '../permissions/rbac.service';
import { ActivityCreationLogin } from './activity-creation-login';

type InitiationClient = Prisma.TransactionClient;

@Injectable()
export class ActivityInitiationPolicy {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly rbac: RbacService,
  ) {}

  private async lockMode(tx: InitiationClient, organizationId: string): Promise<'A' | 'B'> {
    const [row] = await tx.$queryRaw<{ mode: string | null }[]>`
      SELECT "activityInitiationMode"::text AS mode FROM "Organization"
      WHERE id = ${organizationId} AND "deletedAt" IS NULL FOR SHARE
    `;
    if (!row) throw new BizException(BizCode.ORGANIZATION_NOT_FOUND);
    if (row.mode === null || row.mode === 'A') return 'A';
    if (row.mode === 'B') return 'B';
    throw new BizException(BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
  }

  /** Legacy admin delegation or workflow-off creation: B checks the operator, never the nominee. */
  async resolveLegacyCreator(
    user: CurrentUserPayload,
    organizationId: string,
    tx: InitiationClient,
  ) {
    const actor = user.memberId ? await new ActivityCreationLogin(user).lock(tx) : user;
    if ((await this.lockMode(tx, organizationId)) === 'B') {
      await this.checkOrdinaryActor(actor, organizationId, tx, 'B');
    }
    return actor;
  }

  /** Caller holds the receipt/activity (when present) and login locks. */
  async resolveOrdinaryInitiator(
    user: CurrentUserPayload,
    targetOrganizationId: string,
    tx: InitiationClient,
    requestedMemberId?: string,
  ): Promise<string> {
    const mode = await this.lockMode(tx, targetOrganizationId);
    return this.checkOrdinaryActor(user, targetOrganizationId, tx, mode, requestedMemberId);
  }

  private async checkOrdinaryActor(
    user: CurrentUserPayload,
    targetOrganizationId: string,
    tx: InitiationClient,
    mode: 'A' | 'B',
    requestedMemberId?: string,
  ) {
    const actor = await new ActivityCreationLogin(user).current(tx);
    const memberId = actor.memberId;
    if (requestedMemberId !== undefined && requestedMemberId !== memberId)
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    await this.checkEligibility(actor, targetOrganizationId, memberId, tx, false);
    if (mode === 'B') {
      const scope = await this.authz.getVisibleOrganizationScope(
        actor,
        'activity.publish.record',
        tx,
      );
      if (
        !scope.hasPermission ||
        (!scope.global && !scope.organizationIds.includes(targetOrganizationId))
      )
        throw new BizException(BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
    }
    return memberId;
  }

  async resolveInitiator(
    user: CurrentUserPayload,
    targetOrganizationId: string,
    requestedMemberId?: string,
    client: InitiationClient = this.prisma,
  ): Promise<string> {
    const memberId = requestedMemberId ?? user.memberId;
    if (!memberId) throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
    if (
      requestedMemberId &&
      requestedMemberId !== user.memberId &&
      user.role !== Role.SUPER_ADMIN &&
      !(await (client === this.prisma
        ? this.rbac.can(user, 'activity-responsibility.override.record')
        : this.rbac.can(user, 'activity-responsibility.override.record', undefined, client)))
    ) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }

    await this.assertInitiatorEligible(user, targetOrganizationId, memberId, client);
    return memberId;
  }

  async assertInitiatorEligible(
    user: CurrentUserPayload,
    targetOrganizationId: string,
    initiatorMemberId: string | null,
    client: InitiationClient = this.prisma,
  ): Promise<void> {
    await this.checkEligibility(user, targetOrganizationId, initiatorMemberId, client, true);
  }

  private async checkEligibility(
    user: CurrentUserPayload,
    targetOrganizationId: string,
    initiatorMemberId: string | null,
    client: InitiationClient,
    allowCrossOrgGrant: boolean,
  ): Promise<void> {
    if (!initiatorMemberId) {
      throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
    }
    const organization = await client.organization.findFirst({
      where: { id: targetOrganizationId, deletedAt: null },
      select: { status: true, parentId: true },
    });
    if (!organization) {
      throw new BizException(BizCode.ORGANIZATION_NOT_FOUND);
    }
    if (organization.status !== OrganizationStatus.ACTIVE) {
      throw new BizException(BizCode.ORGANIZATION_INACTIVE);
    }
    if (organization.parentId === null) {
      throw new BizException(BizCode.ACTIVITY_ORGANIZATION_ROOT_FORBIDDEN);
    }

    const now = new Date();
    const member = await client.member.findFirst({
      where: {
        id: initiatorMemberId,
        status: MemberStatus.ACTIVE,
        deletedAt: null,
      },
      select: {
        gradeCode: true,
        users: {
          where: { status: UserStatus.ACTIVE, deletedAt: null },
          select: { id: true },
          take: 1,
        },
        memberOrganizationMemberships: {
          where: {
            deletedAt: null,
            status: MembershipStatus.ACTIVE,
            startedAt: { lte: now },
            OR: [{ endedAt: null }, { endedAt: { gt: now } }],
            organization: {
              status: OrganizationStatus.ACTIVE,
              deletedAt: null,
              parentId: { not: null },
            },
          },
          select: { organizationId: true },
        },
      },
    });
    if (!member || !isFormalMemberGradeCode(member.gradeCode) || member.users.length === 0) {
      throw new BizException(BizCode.ACTIVITY_INITIATOR_NOT_FORMAL);
    }
    if (
      member.memberOrganizationMemberships.some(
        (membership) => membership.organizationId === targetOrganizationId,
      )
    ) {
      return;
    }

    if (!allowCrossOrgGrant) throw new BizException(BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
    const decision = await this.authz.explain(
      user,
      'activity.create.cross-org',
      {
        type: 'organization',
        id: targetOrganizationId,
      },
      ...(client === this.prisma ? [] : [client]),
    );
    if (!decision.allow) throw new BizException(BizCode.ACTIVITY_INITIATION_ORG_FORBIDDEN);
  }
}
