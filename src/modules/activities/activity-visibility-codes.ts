/** 活动范围独立于报名方式、地点可见性和报名表字段权限。 */
export const ACTIVITY_VISIBILITY_CODES = ['internal', 'department', 'invitation'] as const;
export type ActivityVisibilityCode = (typeof ACTIVITY_VISIBILITY_CODES)[number];
export const DEFAULT_ACTIVITY_VISIBILITY = 'internal' satisfies ActivityVisibilityCode;
export function isActivityVisibility(value: string | null): value is ActivityVisibilityCode {
  return ACTIVITY_VISIBILITY_CODES.some((code) => code === value);
}
