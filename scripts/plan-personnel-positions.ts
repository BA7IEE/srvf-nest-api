// 纯预览函数，只接受已按权限读取的完整目录快照。无凭据、数据库、网络或 seed 入口。
// 操作说明见 docs/ops/personnel-positions.md。写入和角色审批分开处理。
import type { OrganizationReadDto } from '../src/modules/organizations/organizations.dto';
import type { PositionRuleResponseDto } from '../src/modules/positions/position-rules.dto';
import type { PositionResponseDto } from '../src/modules/positions/positions.dto';
import { personnelPositions } from '../src/modules/positions/personnel-position-catalog';

type Entry = (typeof personnelPositions)[number];
type Nodes = Pick<OrganizationReadDto, 'id' | 'code' | 'nodeTypeCode' | 'status'>;
type Position = Pick<
  PositionResponseDto,
  | 'id'
  | 'code'
  | 'name'
  | 'categoryCode'
  | 'applicableOrganizationId'
  | 'allowConcurrent'
  | 'allowMultiple'
  | 'isLeadership'
  | 'status'
>;
type Rule = Omit<PositionRuleResponseDto, 'createdAt' | 'updatedAt'>;
type All<T> = { total: number; items: T[] };
export type Directory = {
  nodes: All<Nodes>;
  positions: All<Position>;
  rules: All<Rule>;
  approvedIds: Record<Entry['organizationCode'], string>;
};

function all<T extends { id: string }>({ total, items }: All<T>) {
  if (total !== items.length || new Set(items.map((row) => row.id)).size !== total) {
    throw new Error('目录缺页或重复，须重新读取');
  }
  return items;
}

export function previewPersonnelPositions(snapshot: Directory) {
  const nodes = all(snapshot.nodes);
  const positions = all(snapshot.positions);
  const rules = all(snapshot.rules);
  return personnelPositions.map(
    ({ code, name, categoryCode, isLeadership, organizationCode, nodeTypeCode, maxCount }) => {
      const matching = nodes.filter((row) => row.code === organizationCode);
      const node = matching[0];
      if (
        matching.length !== 1 ||
        !node?.id ||
        node.id !== snapshot.approvedIds[organizationCode] ||
        node.status !== 'ACTIVE' ||
        node.nodeTypeCode !== nodeTypeCode
      ) {
        throw new Error(code + ' 目标组织未确认');
      }
      const definitions = positions.filter((row) => row.code === code || row.name.trim() === name);
      const current = definitions[0];
      const position = {
        code,
        name,
        categoryCode,
        isLeadership,
        allowMultiple: maxCount > 1,
        allowConcurrent: true,
        applicableOrganizationId: node.id,
        status: 'ACTIVE' as const,
      };
      if (
        definitions.length > 1 ||
        (current &&
          Object.entries(position).some(
            ([key, value]) => current[key as keyof typeof position] !== value,
          ))
      ) {
        throw new Error(code + ' 与现有职务冲突');
      }

      const rule = {
        nodeTypeCode,
        requireMembership: true,
        allowConcurrent: true,
        maxCount,
        required: false,
        minCount: null,
        status: 'ACTIVE' as const,
      };
      const linked = current ? rules.filter((row) => row.positionId === current.id) : [];
      const prior = linked[0];
      if (
        linked.length > 1 ||
        (prior &&
          Object.entries(rule).some(([key, value]) => prior[key as keyof typeof rule] !== value))
      ) {
        throw new Error(code + ' 与现有规则冲突');
      }
      return {
        code,
        positionId: current?.id ?? null,
        ruleId: prior?.id ?? null,
        createPosition: current ? null : position,
        // 先复读新定义的真实 ID，再创建规则。不能用 code 或占位 ID 写入。
        createRule: current && !prior ? { ...rule, positionId: current.id } : null,
        expectedRule: rule,
      };
    },
  );
}
