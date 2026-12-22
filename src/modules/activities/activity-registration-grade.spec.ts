import {
  REGISTRATION_GRADES,
  editableGradeCodes,
  gradeRequirementMessage,
  gradeRule,
  parseGradeCodes,
  simpleGradeOnly,
} from './activity-registration-grade';
import {
  canonicalizeQualificationRuleSets,
  type QualificationRuleInput,
} from './qualification-rule-set-definition';

function definition(rules: QualificationRuleInput[], sessionId: string | null = null) {
  return canonicalizeQualificationRuleSets({
    ruleSets: rules.length ? [{ scope: { sessionId, positionId: null }, rules }] : [],
  }).definition;
}

describe('activity grade restriction (existing grade qualification)', () => {
  it('uses the existing roster, and unrestricted means no rule', () => {
    expect(REGISTRATION_GRADES).toEqual([
      'volunteer',
      'reserve',
      ...Array.from({ length: 7 }, (_, index) => 'level-' + (index + 1)),
    ]);
    expect(simpleGradeOnly(definition([]))).toBe(true);
    expect(editableGradeCodes(definition([]))).toEqual([]);
    const simple = definition([gradeRule(['level-7', 'reserve'])]);
    expect(simpleGradeOnly(simple)).toBe(true);
    expect(editableGradeCodes(simple)).toEqual(['reserve', 'level-7']);
  });
  it('keeps complex rules out of the quick review and editing paths', () => {
    const plain = gradeRule(['reserve']);
    for (const set of [
      definition([{ ...plain, enforcementCode: 'warn', warnScore: 1 }]),
      definition([{ ...plain, message: '请先咨询负责人' }]),
      definition([{ ...plain, codes: ['custom-grade'] }]),
    ]) {
      expect(editableGradeCodes(set)).toBeUndefined();
      expect(simpleGradeOnly(set)).toBe(false);
    }
    const scoped = definition([plain], 'session');
    expect(editableGradeCodes(scoped)).toEqual([]);
    expect(simpleGradeOnly(scoped)).toBe(false);
    const more = definition([
      plain,
      {
        ruleTypeCode: 'age',
        operator: 'between',
        enforcementCode: 'block',
        minYears: 18,
        sortOrder: 1,
      },
    ]);
    expect(editableGradeCodes(more)).toEqual(['reserve']);
    expect(simpleGradeOnly(more)).toBe(false);
  });
  it('never treats null, duplicate or invented grades as unrestricted', () => {
    for (const value of [
      null,
      undefined,
      {},
      'volunteer',
      ['reserve', 'reserve'],
      ['level-0'],
      ['level-8'],
      [null],
    ]) {
      expect(() => parseGradeCodes(value)).toThrow();
    }
  });
  it('explains the requirement without disclosing the applicant’s grade', () => {
    expect(gradeRequirementMessage(REGISTRATION_GRADES.slice(2))).toContain('仅限正式队员');
    expect(gradeRequirementMessage(['level-2', 'reserve', 'volunteer'])).toContain(
      '志愿者、后备队员、正式 2 级',
    );
  });
});
