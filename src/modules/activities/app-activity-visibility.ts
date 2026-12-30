import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import type { AuthzService, VisibleActivityScope } from '../authz/authz.service';
import { activeDepartmentMembershipWhere } from '../organizations/organization-audience-scope';
import { adminDraftScope } from './activity-draft-access-query';
import { isPrivateDraft } from './activity-draft-privacy';
import {
  loadDepartmentInvitations,
  type DepartmentInvitationReads,
} from './department-invitation-read';

// 与后台详情共用普通用户可读状态。私人草稿的归属另行判断。
export const ACTIVITY_STATUS_PUBLISHED = 'published';
export const ACTIVITY_STATUS_COMPLETED = 'completed';
export const USER_VISIBLE_STATUS_CODES = [
  ACTIVITY_STATUS_PUBLISHED,
  ACTIVITY_STATUS_COMPLETED,
] as const;

export function hostDepartmentMemberWhere(memberId: string, now: Date): Prisma.ActivityWhereInput {
  return {
    organization: {
      memberOrganizationMemberships: {
        some: { ...activeDepartmentMembershipWhere(now), memberId },
      },
    },
  };
}

// 只判断能否看活动。登录和在册状态由 AppIdentityResolver 校验，报名等级与发起资格另判。
export function departmentActivityWhere(
  memberId: string | null,
  now: Date,
  scope?: VisibleActivityScope,
  use: 'include' | 'exclude' = 'include',
): Prisma.ActivityWhereInput {
  if (scope?.global) return { visibilityCode: 'department' };
  const eligible: Prisma.ActivityWhereInput[] = [];
  if (memberId) {
    // 只有邀请查询要取反集。SQL 中 NOT (NULL = 本人) 仍为空，要先排除空发起人。
    const initiator = { initiatorMemberId: memberId };
    eligible.push(
      hostDepartmentMemberWhere(memberId, now),
      use === 'exclude' ? { AND: [{ initiatorMemberId: { not: null } }, initiator] } : initiator,
    );
  }
  if (scope?.organizationIds.length)
    eligible.push({ organizationId: { in: scope.organizationIds } });
  if (scope?.activityIds.length) eligible.push({ id: { in: scope.activityIds } });
  if (!eligible.length) return { id: { in: [] } };
  return { visibilityCode: 'department', OR: eligible };
}

// 仅用于查看活动及其媒体。需要受理报名、列出可自报活动等调用方保持原范围。
export async function departmentInvitationReads(
  tx: Prisma.TransactionClient,
  actor: CurrentUserPayload | undefined,
  memberId: string | null,
  now: Date,
  scope?: VisibleActivityScope,
  activityFilter?: Prisma.ActivityWhereInput,
): Promise<DepartmentInvitationReads> {
  if (!actor || !memberId || actor.memberId !== memberId || scope?.global) return new Map();
  return loadDepartmentInvitations(tx, actor, now, {
    independent: departmentActivityWhere(memberId, now, scope, 'exclude'),
    activityFilter,
  });
}

export function memberActivityVisibilityWhere(
  memberId: string,
  now: Date,
  scope?: VisibleActivityScope,
  invited?: DepartmentInvitationReads,
): Prisma.ActivityWhereInput {
  return {
    OR: [
      { visibilityCode: null },
      { visibilityCode: 'internal' },
      departmentActivityWhere(memberId, now, scope),
      ...(invited?.size
        ? [
            {
              visibilityCode: 'department',
              statusCode: 'published',
              id: { in: [...invited.keys()] },
            },
          ]
        : []),
      {
        visibilityCode: 'invitation',
        invitations: {
          some: {
            memberId,
            OR: [{ statusCode: 'accepted' }, { statusCode: 'pending', expiresAt: { gt: now } }],
          },
        },
      },
    ],
  };
}

// 只选本人邀请的状态和期限。按归属批量加载，不能让其他人的邀请延长本人的期限。
export function selectMediaInvitations(memberId: string | null) {
  return {
    visibilityCode: true,
    invitations: {
      where: { memberId: memberId ?? { in: [] }, statusCode: { in: ['accepted', 'pending'] } },
      select: { statusCode: true, expiresAt: true },
    },
  } as const satisfies Prisma.ActivitySelect;
}

type MediaInvitation = Prisma.ActivityGetPayload<{
  select: ReturnType<typeof selectMediaInvitations>;
}>;

// 仅用于已可读的活动。返回排他的毫秒截止时间，Infinity 表示不依赖待接受邀请。
// 多份待接受邀请中任意一份仍有效即可。没有对应证据时不再申请签发。
function invitationReadUntil(row: MediaInvitation): number {
  if (row.visibilityCode !== 'invitation') return Infinity;
  let until = 0;
  for (const invitation of row.invitations) {
    if (invitation.statusCode === 'accepted') return Infinity;
    if (invitation.statusCode === 'pending' && invitation.expiresAt.getTime() > until) {
      until = invitation.expiresAt.getTime();
    }
  }
  return until;
}

export function mediaWithReadDeadlines<T extends MediaInvitation & { id: string }>({
  rows,
  invited,
}: {
  rows: T[];
  invited?: DepartmentInvitationReads;
}) {
  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, readUntil: invited?.get(row.id)?.readUntil ?? invitationReadUntil(row) },
    ]),
  );
}

export function selectAdminActivityMedia(memberId: string | null) {
  return {
    id: true,
    statusCode: true,
    publishedAt: true,
    archivedFromStatusCode: true,
    initiatorMemberId: true,
    organizationId: true,
    ...selectMediaInvitations(memberId),
  } as const satisfies Prisma.ActivitySelect;
}

export function adminMediaReadUntil(
  row: Prisma.ActivityGetPayload<{ select: ReturnType<typeof selectAdminActivityMedia> }>,
  actor: CurrentUserPayload,
  scope: VisibleActivityScope,
): number {
  // 已通过私稿归属或有独立办理、发起人依据时，不依赖待接受邀请。
  if (
    row.visibilityCode !== 'invitation' ||
    isPrivateDraft(row) ||
    scope.global ||
    (actor.memberId && actor.memberId === row.initiatorMemberId) ||
    scope.activityIds.includes(row.id) ||
    scope.organizationIds.includes(row.organizationId)
  )
    return Infinity;
  return invitationReadUntil(row);
}

// 后台附件按详情的办理范围或队员受众过滤。单独的报名记录不能扩大可见范围。
// 先交集原有私稿归属，再对正式活动限制可读状态与范围。管理权不覆盖他人私稿。
export async function adminActivityMediaQuery(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  actor: CurrentUserPayload,
  ids: string[],
) {
  const drafts = await adminDraftScope(tx, actor, ids);
  const scope = await authz.getActivityManagementScope(actor, tx);
  const where: Prisma.ActivityWhereInput = { deletedAt: null, AND: drafts };
  const now = new Date();
  const invited = await departmentInvitationReads(tx, actor, actor.memberId, now, scope, {
    id: { in: ids },
  });
  if (scope.global && actor.role !== 'USER') return { where, scope, invited };
  const formal: Prisma.ActivityWhereInput =
    actor.role === 'USER' ? { statusCode: { in: [...USER_VISIBLE_STATUS_CODES] } } : {};
  if (!scope.global) {
    const audience: Prisma.ActivityWhereInput[] = actor.memberId
      ? [
          memberActivityVisibilityWhere(actor.memberId, now, undefined, invited),
          { initiatorMemberId: actor.memberId },
        ]
      : [{ visibilityCode: null }, { visibilityCode: 'internal' }];
    if (scope.activityIds.length) audience.push({ id: { in: scope.activityIds } });
    if (scope.organizationIds.length)
      audience.push({ organizationId: { in: scope.organizationIds } });
    formal.OR = audience;
  }
  where.OR = [
    { statusCode: 'draft' },
    { statusCode: 'cancelled', publishedAt: null },
    {
      statusCode: 'archived',
      OR: [{ archivedFromStatusCode: 'draft' }, { archivedFromStatusCode: null }],
    },
    formal,
  ];
  return { where, scope, invited };
}

export function visibleMemberActivityWhere(
  id: string | { in: string[] },
  memberId: string,
  now: Date,
  scope?: VisibleActivityScope,
  invited?: DepartmentInvitationReads,
): Prisma.ActivityWhereInput {
  return notDeletedWhere({
    id,
    statusCode: 'published',
    ...memberActivityVisibilityWhere(memberId, now, scope, invited),
  });
}

type AudienceRow = { id: string; visibilityCode: string | null };

// 已锁定活动后按被报名人判定。代录不能借操作人的权限，受众校验也不能代替锁后的本人资格重验。
export async function assertRegistrationAudience(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  activity: AudienceRow,
  subject: { memberId: string; actor: CurrentUserPayload | null },
): Promise<void> {
  if (activity.visibilityCode !== 'department' && activity.visibilityCode !== 'invitation') return;
  const { actor, memberId } = subject;
  const scope =
    actor && actor.memberId === memberId && activity.visibilityCode === 'department'
      ? await authz.getActivityManagementScope(actor, tx)
      : undefined;
  if (!(await hasAudience(tx, activity, memberId, scope)))
    throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
}

// 只能由已锁定本人邀请的命令使用。单独返回结果，以便收紧新增路径的旧场次冲突处理。
export async function needsDepartmentInvitation(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  activity: AudienceRow,
  actor: CurrentUserPayload,
) {
  if (activity.visibilityCode !== 'department') return false;
  return !(await hasAudience(
    tx,
    activity,
    actor.memberId,
    await authz.getActivityManagementScope(actor, tx),
  ));
}

async function hasAudience(
  tx: Prisma.TransactionClient,
  activity: AudienceRow,
  memberId: string | null,
  scope?: VisibleActivityScope,
): Promise<boolean> {
  if (!memberId) return false;
  const found = await tx.activity.findFirst({
    where: {
      id: activity.id,
      deletedAt: null,
      visibilityCode: activity.visibilityCode,
      ...memberActivityVisibilityWhere(memberId, new Date(), scope),
    },
    select: { id: true },
  });
  return !!found;
}

// 登录即可访问的后台读接口不能绕过活动的可见范围。返回值只用于区分管理查看与队员查看。
export async function assertActivityReadAudience(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  activity: AudienceRow & { organizationId: string; initiatorMemberId: string | null },
  actor: CurrentUserPayload,
): Promise<'manager' | 'member'> {
  return (await activityReadAccess(tx, authz, activity, actor, false)).audience;
}

// 后台活动详情可以按正式受邀人查看。后台岗位和指标等独立读取不接入例外。
export async function activityReadAccess(
  tx: Prisma.TransactionClient,
  authz: AuthzService,
  activity: AudienceRow & { organizationId: string; initiatorMemberId: string | null },
  actor: CurrentUserPayload,
  allowInvitation: boolean,
): Promise<{ audience: 'member' | 'manager'; readUntil: number }> {
  const scope = await authz.getActivityManagementScope(actor, tx);
  if (
    scope.global ||
    scope.activityIds.includes(activity.id) ||
    scope.organizationIds.includes(activity.organizationId) ||
    (actor.memberId && actor.memberId === activity.initiatorMemberId)
  )
    return { audience: 'manager', readUntil: Infinity };
  if (activity.visibilityCode === 'department' || activity.visibilityCode === 'invitation') {
    if (!(await hasAudience(tx, activity, actor.memberId))) {
      if (allowInvitation && activity.visibilityCode === 'department') {
        const invited = await departmentInvitationReads(
          tx,
          actor,
          actor.memberId,
          new Date(),
          scope,
          { id: activity.id },
        );
        const grant = invited.get(activity.id);
        if (grant) return { audience: 'member', readUntil: grant.readUntil };
      }
      throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    }
  }
  return { audience: 'member', readUntil: Infinity };
}
