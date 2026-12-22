import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { FORMAL_MEMBER_GRADE_CODES } from '../members/member-grade';
import type {
  CanonicalQualificationRuleSetsDefinition,
  QualificationRuleInput,
} from './qualification-rule-set-definition';

export const REGISTRATION_GRADES = ['volunteer', 'reserve', ...FORMAL_MEMBER_GRADE_CODES];

function knownGrades(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= REGISTRATION_GRADES.length &&
    new Set(value).size === value.length &&
    value.every((code: unknown) => typeof code === 'string' && REGISTRATION_GRADES.includes(code))
  );
}

export function parseGradeCodes(value: unknown): string[] {
  if (!knownGrades(value)) throw new BizException(BizCode.BAD_REQUEST);
  return REGISTRATION_GRADES.filter((code) => value.includes(code));
}

export function gradeRequirementMessage(
  codes: string[],
  scope: 'activity' | 'session' | 'position' = 'activity',
  warning = false,
): string {
  const subject = { activity: '本活动', session: '本场次', position: '本岗位' }[scope];
  const formal =
    codes.length === FORMAL_MEMBER_GRADE_CODES.size &&
    codes.every((code) => FORMAL_MEMBER_GRADE_CODES.has(code));
  const labels = !knownGrades(codes)
    ? ''
    : formal
      ? '正式队员'
      : parseGradeCodes(codes)
          .map((code) =>
            code === 'volunteer'
              ? '志愿者'
              : code === 'reserve'
                ? '后备队员'
                : `正式 ${code.slice(6)} 级`,
          )
          .join('、');
  if (warning)
    return labels
      ? `${subject}建议队员等级为${labels}。这项提醒不影响报名。`
      : `${subject}的队员等级与建议不符。这项提醒不影响报名。`;
  const prefix = '队员等级不符合要求';
  return labels ? `${prefix}，${subject}仅限${labels}报名。` : `${subject}的${prefix}。`;
}

export function gradeRule(codes: string[], sortOrder = 0): QualificationRuleInput {
  return {
    ruleTypeCode: 'grade',
    enforcementCode: 'block',
    operator: 'in',
    codes: parseGradeCodes(codes),
    sortOrder,
  };
}

/** Only a single blocking allow-list belongs to the basic editor. A custom/warning
 * rule stays in the full rule editor and must never be flattened on save. */
export function editableGradeCodes(
  definition: CanonicalQualificationRuleSetsDefinition,
): string[] | undefined {
  const activity = definition.ruleSets.find(
    ({ scope }) => scope.sessionId === null && scope.positionId === null,
  );
  const grades = activity?.rules.filter((rule) => rule.ruleTypeCode === 'grade') ?? [];
  if (grades.length === 0) return [];
  const rule = grades[0];
  if (
    grades.length !== 1 ||
    rule.enforcementCode !== 'block' ||
    rule.operator !== 'in' ||
    rule.message !== null ||
    !knownGrades(rule.codes) ||
    rule.codes.length === 0
  )
    return undefined;
  return parseGradeCodes(rule.codes);
}

export function simpleGradeOnly(definition: CanonicalQualificationRuleSetsDefinition): boolean {
  if (!definition.ruleSets.length) return true;
  return (
    definition.ruleSets.length === 1 &&
    definition.ruleSets[0].rules.length === 1 &&
    !!editableGradeCodes(definition)?.length
  );
}
