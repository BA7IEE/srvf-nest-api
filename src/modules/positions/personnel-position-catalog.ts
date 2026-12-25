import type { PositionCategory } from '@prisma/client';

// 四项独立定义的最小配置建议，目录写入须另行批准。此表不参与 seed，也不附带角色。
// 主管、教练员无自动管理权。教练员的 SWRT 仅是本次配置目标，不固定其他技术职务范围。
type PersonnelPosition = {
  code: string;
  name: string;
  categoryCode: PositionCategory;
  isLeadership: boolean;
  organizationCode: string;
  nodeTypeCode: string;
  maxCount: number;
};

const secretariat = { organizationCode: 'SEC', nodeTypeCode: 'functional-dept' };

export const personnelPositions = [
  {
    ...secretariat,
    code: 'secretary-general',
    name: '秘书长',
    categoryCode: 'LEADER',
    isLeadership: true,
    maxCount: 1,
  },
  {
    ...secretariat,
    code: 'deputy-secretary-general',
    name: '副秘书长',
    categoryCode: 'DEPUTY',
    isLeadership: true,
    maxCount: 2,
  },
  {
    ...secretariat,
    code: 'secretariat-supervisor',
    name: '秘书处主管',
    categoryCode: 'STAFF',
    isLeadership: false,
    maxCount: 1,
  },
  {
    organizationCode: 'SWRT',
    nodeTypeCode: 'professional-water',
    code: 'senior-coach',
    name: '高级教练员',
    categoryCode: 'TECHNICAL',
    isLeadership: false,
    maxCount: 1,
  },
] as const satisfies readonly PersonnelPosition[];

type Identity = Pick<PersonnelPosition, 'code' | 'name' | 'categoryCode' | 'isLeadership'>;

export function personnelPositionFor(position: Pick<Identity, 'code' | 'name'>) {
  return personnelPositions.find(
    (entry) => entry.code === position.code || entry.name === position.name?.trim(),
  );
}

export function validPositionScope(
  position: Identity,
  target: { code: string | null; nodeTypeCode: string } | null,
): boolean {
  const entry = personnelPositionFor(position);
  if (!entry) return true;
  return Boolean(
    target &&
    entry.code === position.code &&
    entry.name === position.name &&
    entry.categoryCode === position.categoryCode &&
    entry.isLeadership === position.isLeadership &&
    (entry.organizationCode !== 'SEC' ||
      (target.code === 'SEC' && target.nodeTypeCode === secretariat.nodeTypeCode)),
  );
}
