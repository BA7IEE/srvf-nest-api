import {
  previewPersonnelPositions,
  type Directory,
} from '../../../scripts/plan-personnel-positions';

function snapshot(): Directory {
  return {
    nodes: {
      total: 2,
      items: [
        { id: 'approved-sec', code: 'SEC', nodeTypeCode: 'functional-dept', status: 'ACTIVE' },
        {
          id: 'approved-water',
          code: 'SWRT',
          nodeTypeCode: 'professional-water',
          status: 'ACTIVE',
        },
      ],
    },
    positions: { total: 0, items: [] },
    rules: { total: 0, items: [] },
    approvedIds: { SEC: 'approved-sec', SWRT: 'approved-water' },
  };
}

describe('独立职务目录最小增量', () => {
  it('先看定义、再按真实 ID 补规则，重跑不改任何现值', () => {
    const state = snapshot();
    const definitions = previewPersonnelPositions(state);
    expect(definitions.map((row) => row.createPosition?.categoryCode)).toEqual([
      'LEADER',
      'DEPUTY',
      'STAFF',
      'TECHNICAL',
    ]);
    expect(definitions.map((row) => row.expectedRule.maxCount)).toEqual([1, 2, 1, 1]);
    expect(definitions.every((row) => !row.createRule)).toBe(true);
    state.positions.items = definitions.map((row) => ({
      ...row.createPosition!,
      id: 'id-' + row.code,
    }));
    state.positions.total = 4;
    const rules = previewPersonnelPositions(state);
    expect(
      rules.every((row) => !row.createPosition && row.createRule?.positionId === 'id-' + row.code),
    ).toBe(true);
    state.rules.items = rules.map((row) => ({ ...row.createRule!, id: 'rule-' + row.code }));
    state.rules.total = 4;
    expect(
      previewPersonnelPositions(state).every((row) => !row.createPosition && !row.createRule),
    ).toBe(true);
    state.rules.items[1].requireMembership = false;
    expect(() => previewPersonnelPositions(state)).toThrow('与现有规则冲突');
  });

  it('拒绝缺页、同名替身、范围漂移、已停用记录和未经核对的具体组织', () => {
    const state = snapshot();
    const initial = previewPersonnelPositions(state)[0].createPosition!;
    state.positions.items = [{ ...initial, id: 'old' }];
    expect(() => previewPersonnelPositions(state)).toThrow('缺页');
    state.positions.total = 1;
    for (const change of [
      { code: 'other' },
      { applicableOrganizationId: null },
      { status: 'INACTIVE' as const },
    ]) {
      state.positions.items = [{ ...initial, id: 'old', ...change }];
      expect(() => previewPersonnelPositions(state)).toThrow('与现有职务冲突');
    }
    state.approvedIds.SEC = 'new-id';
    expect(() => previewPersonnelPositions(state)).toThrow('目标组织未确认');
  });
});
