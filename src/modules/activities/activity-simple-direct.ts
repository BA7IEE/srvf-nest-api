import { gradeRule } from './activity-registration-grade';
import { DEFAULT_ACTIVITY_VISIBILITY } from './activity-visibility-codes';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { mapProfessionalCreation } from './activity-creation-command';
import { invalidMapLocation } from './activity-map-location';
import { parseSimpleActivityInstance } from './activity-simple-draft-plan';
import type { AdminCreateDirectActivityDto } from './dto/admin/admin-simple-activity.dto';

// The direct single-session layout has no catalogue row, resolved template or foreign key.
export const DIRECT_POSITION = {
  code: 'direct_member',
  name: '参与队员',
  attendanceRoleCode: 'member',
  sortOrder: 0,
} as const;
export const DIRECT_SESSION = {
  code: 'direct_single',
  name: '主场次',
  lateGraceMinutes: 15,
  earlyLeaveThresholdMinutes: 15,
  sortOrder: 0,
} as const;

/** Map just the simple form. Never accept a caller's arbitrary professional plan or policies. */
export function directCommand(input: AdminCreateDirectActivityDto) {
  const instance = parseSimpleActivityInstance(input.instance ?? {});
  const { startAt, endAt, location } = input;
  const registrationModeCode = instance.registrationModeCode ?? 'open_apply';
  const capacity = instance.capacity ?? undefined;
  if (input.isOnline ? instance.defaultLocationRequired : !input.places?.length) {
    invalidMapLocation();
  }
  const places = input.places?.length
    ? input.places
    : [
        {
          roleCode: 'primary' as const,
          visibilityCode: input.defaultPlaceVisibilityCode,
          inline: { name: location, addressText: location, checkInEligible: false },
        },
      ];
  if (
    new Set(places.map((p) => p.roleCode)).size !== places.length ||
    !places.some((p) => p.roleCode === 'primary') ||
    places.some((p) => 'sessionCode' in p && p.sessionCode !== undefined)
  ) {
    throw new BizException(BizCode.BAD_REQUEST);
  }
  return mapProfessionalCreation({
    operationKey: input.operationKey,
    title: input.title,
    activityTypeCode: input.activityTypeCode,
    organizationId: input.organizationId,
    startAt,
    endAt,
    location,
    isOnline: input.isOnline ?? false,
    capacity,
    allocationModeCode: 'first_come',
    genderRequirementCode: instance.genderRequirementCode ?? undefined,
    ...(instance.gradeCodes?.length
      ? { qualificationRuleSets: [{ rules: [gradeRule(instance.gradeCodes)] }] }
      : {}),
    registrationModeCode,
    isPublicRegistration: registrationModeCode === 'open_apply',
    visibilityCode: instance.visibilityCode ?? DEFAULT_ACTIVITY_VISIBILITY,
    requiresInsurance: instance.requiresInsurance ?? false,
    defaultLocationRequired: instance.defaultLocationRequired ?? false,
    defaultCheckInRadiusMeters: instance.defaultCheckInRadiusMeters ?? undefined,
    registrationDeadline: instance.registrationDeadline,
    description: instance.description ?? undefined,
    registrationNotes: instance.registrationNotes ?? undefined,
    content: instance.content && { ...instance.content },
    metricSelection: { metricRequirementCode: 'not_required', metricSetPointer: null },
    sessions: [
      {
        session: {
          ...DIRECT_SESSION,
          startAt,
          endAt,
          capacity,
          locationText: location,
          checkInOpenAt: startAt,
          checkInCloseAt: endAt,
          checkOutOpenAt: startAt,
          checkOutCloseAt: endAt,
          // The shared place writer applies the policy together with the projected point.
          locationRequired: false,
        },
        positions: [{ ...DIRECT_POSITION, capacity }],
      },
    ],
    places: places.flatMap((place) => [place, { ...place, sessionCode: DIRECT_SESSION.code }]),
  });
}
