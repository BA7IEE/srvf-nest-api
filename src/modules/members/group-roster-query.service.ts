import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { MembershipTermStateMachine } from '../member-departments/membership-term-state-machine';
import { MEMBER_GRADE_DICT_CODE } from './members.policy';

function inGroup(now: Date): Prisma.MemberOrganizationMembershipWhereInput {
  return {
    ...MembershipTermStateMachine.effectiveWhere(now),
    membershipType: { in: ['PRIMARY', 'SECONDARY'] },
  };
}

// 沿当前节点向上找最近的非小组组织。组织树只用于标题，不把下级成员算到上级组。
const departmentSource = {
  name: true,
  nodeTypeCode: true,
  closureDescendants: {
    orderBy: { depth: 'asc' },
    select: {
      depth: true,
      ancestor: {
        select: {
          name: true,
          nodeTypeCode: true,
          status: true,
          deletedAt: true,
        },
      },
    },
  },
} satisfies Prisma.OrganizationSelect;

function departmentOf(org: Prisma.OrganizationGetPayload<{ select: typeof departmentSource }>) {
  if (org.nodeTypeCode !== 'group') return org.name;
  let next = 0;
  for (const { depth, ancestor } of org.closureDescendants) {
    if (depth !== next++ || ancestor.deletedAt || ancestor.status !== 'ACTIVE') return null;
    if (ancestor.nodeTypeCode !== 'group') return ancestor.name;
  }
  return null;
}

@Injectable()
export class GroupRosterQueryService {
  async groups(
    tx: Prisma.TransactionClient,
    memberId: string,
    positions: { leaders: string[]; deputies: string[] },
    now: Date,
    id?: string,
  ) {
    const groups = await tx.organization.findMany({
      where: notDeletedWhere<Prisma.OrganizationWhereInput>({
        id,
        nodeTypeCode: 'group',
        status: 'ACTIVE',
        memberOrganizationMemberships: { some: { ...inGroup(now), memberId } },
        positionAssignments: {
          // 停用职务定义只禁止新任命。既有任职跟随有效期、撤职及授权策略。
          some: {
            memberId,
            deletedAt: null,
            status: 'ACTIVE',
            OR: [
              {
                id: { in: positions.leaders },
                position: { code: 'group-leader', deletedAt: null },
              },
              {
                id: { in: positions.deputies },
                position: { code: 'deputy-group-leader', deletedAt: null },
              },
            ],
          },
        },
      }),
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, ...departmentSource },
    });
    return groups.flatMap((g) => {
      const departmentName = departmentOf(g);
      return departmentName ? [{ groupId: g.id, groupName: g.name, departmentName }] : [];
    });
  }

  async list(
    tx: Prisma.TransactionClient,
    group: { groupId: string; groupName: string },
    { keyword, page, pageSize }: { keyword?: string; page: number; pageSize: number },
    now: Date,
  ) {
    const q = keyword?.trim();
    // 从 Member 分页并用 EXISTS 约束同一条归属，历史多腿或重复记录不会增加总数。
    // 未开号的在册队员仍是成员。仅有关停、软删账号且无有效账号的排除。
    const where: Prisma.MemberWhereInput = notDeletedWhere<Prisma.MemberWhereInput>({
      status: 'ACTIVE',
      memberOrganizationMemberships: { some: { ...inGroup(now), organizationId: group.groupId } },
      OR: [{ users: { none: {} } }, { users: { some: { status: 'ACTIVE', deletedAt: null } } }],
      AND: q
        ? {
            OR: [
              { memberNo: q },
              { realName: { contains: q.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' } },
            ],
          }
        : undefined,
    });
    const total = await tx.member.count({ where });
    const rows = await tx.member.findMany({
      where,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { memberNo: 'asc' },
      select: {
        realName: true,
        memberNo: true,
        gradeCode: true,
        memberOrganizationMemberships: {
          where: {
            ...MembershipTermStateMachine.effectiveWhere(now),
            membershipType: 'PRIMARY',
            organization: { status: 'ACTIVE', deletedAt: null },
          },
          orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
          take: 1,
          select: { organization: { select: departmentSource } },
        },
      },
    });
    const codes = [...new Set(rows.flatMap((row) => (row.gradeCode ? [row.gradeCode] : [])))];
    const grades = codes.length
      ? await tx.dictItem.findMany({
          where: notDeletedWhere<Prisma.DictItemWhereInput>({
            code: { in: codes },
            status: 'ACTIVE',
            type: { code: MEMBER_GRADE_DICT_CODE, deletedAt: null, status: 'ACTIVE' },
          }),
          select: { code: true, label: true },
        })
      : [];
    const labels = new Map(grades.map((g) => [g.code, g.label]));
    const items = rows.map((row) => {
      const primary = row.memberOrganizationMemberships[0]?.organization;
      const departmentName = primary ? departmentOf(primary) : null;
      return {
        memberNo: row.memberNo,
        realName: row.realName,
        gradeLabel: row.gradeCode ? (labels.get(row.gradeCode) ?? null) : null,
        departmentName,
        groupName: group.groupName,
      };
    });
    return { items, total, page, pageSize };
  }
}
