import { simpleGradeOnly } from './activity-registration-grade';
import type { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';
import { DIRECT_POSITION, DIRECT_SESSION } from './activity-simple-direct';
import { hashCanonical } from './activity-publish-review-idempotency';
import type { ActivityTemplateDefinitionV1 } from './activity-template-definition-v1';
import { materializeActivityTemplateTimePolicySelection } from './activity-template-definition-v4';
import {
  materializeActivityTemplateContributionPolicySelection,
  type ActivityTemplateDefinitionV5,
} from './activity-template-definition-v5';

type InitialProposal = Awaited<ReturnType<ActivityPublishProposalV2Service['buildInitial']>>;
export type SimpleReviewFacts = Pick<
  InitialProposal,
  | 'activity'
  | 'sessions'
  | 'registrationForm'
  | 'qualificationRuleSets'
  | 'metricRequirementCode'
  | 'metricSetPointer'
  | 'timePolicyPointers'
  | 'contributionPolicyPointers'
>;
export type SimpleReviewTemplate = ActivityTemplateDefinitionV1 &
  Partial<
    Pick<
      ActivityTemplateDefinitionV5,
      'registrationForm' | 'metricSelection' | 'timePolicySelection' | 'contributionPolicySelection'
    >
  >;
const same = (actual: unknown, expected: unknown) =>
  hashCanonical(actual) === hashCanonical(expected);

/**
 * A closed profile, not evidence that the user saw the template's hidden defaults.
 * Visible instance values below are retained; hidden values must match the exact selected
 * template / existing materializer defaults. Complete typed objects make new proposal fields
 * require an explicit decision here. Shape, current authorization and reference validity remain
 * the caller/builder's responsibility. This only inspects the final proposal; it never repairs it.
 */
export function matchesSimpleReviewProfile(
  facts: SimpleReviewFacts,
  template: SimpleReviewTemplate | null,
  confirmedPlaces?: readonly { sessionId: string | null; roleCode: string; addressText: string }[],
): boolean {
  const currentDraftHashVerified = confirmedPlaces !== undefined;
  if (
    facts.sessions.length !== 1 ||
    (template !== null && template.sessions.length !== 1) ||
    (facts.qualificationRuleSets.ruleSets.length !== 0 &&
      (!currentDraftHashVerified || !simpleGradeOnly(facts.qualificationRuleSets)))
  )
    return false;
  const a = facts.activity,
    d: Partial<SimpleReviewTemplate['activity']> = template?.activity ?? {};
  const activity: SimpleReviewFacts['activity'] = {
    title: a.title,
    activityTypeCode: a.activityTypeCode,
    allocationModeCode: a.allocationModeCode,
    organizationId: a.organizationId,
    startAt: a.startAt,
    endAt: a.endAt,
    location: a.location,
    ...(a.isOnline ? { isOnline: true } : {}),
    ...(a.locationSupplement ? { locationSupplement: a.locationSupplement } : {}),
    description: a.description,
    capacity: a.capacity,
    registrationDeadline: a.registrationDeadline,
    registrationNotes: a.registrationNotes,
    genderRequirementCode: d.genderRequirementCode ?? null,
    isPublicRegistration: d.isPublicRegistration ?? true,
    requiresInsurance: d.requiresInsurance ?? false,
    registrationModeCode: d.registrationModeCode ?? null,
    visibilityCode: d.visibilityCode ?? (a.visibilityCode === null ? null : 'internal'),
    defaultLocationRequired: d.defaultLocationRequired ?? null,
    defaultCheckInRadiusMeters: d.defaultCheckInRadiusMeters ?? null,
    archiveWaitingDays: d.archiveWaitingDays ?? 7,
    registrationSchema: null,
    content: null,
    locationLongitude: null,
    locationLatitude: null,
    coverImageUrl: null,
    galleryImageUrls: null,
  };
  // The simple screen explicitly displays these fields and submits no data patch.
  // The caller verifies the complete, locked draft hash before allowing the override.
  if (currentDraftHashVerified) {
    Object.assign(activity, {
      genderRequirementCode: a.genderRequirementCode,
      isPublicRegistration: a.isPublicRegistration,
      requiresInsurance: a.requiresInsurance,
      registrationModeCode: a.registrationModeCode,
      visibilityCode: a.visibilityCode,
      defaultLocationRequired: a.defaultLocationRequired,
      defaultCheckInRadiusMeters: a.defaultCheckInRadiusMeters,
      content: a.content,
      locationLongitude: a.locationLongitude,
      locationLatitude: a.locationLatitude,
    });
  }
  if (!same(a, activity)) return false;
  const s = facts.sessions[0],
    t = template?.sessions[0] ?? { ...DIRECT_SESSION, positions: [DIRECT_POSITION] };
  if (!s.sessionId || s.positions.length !== 1 || t.positions.length !== 1) return false;
  const p = s.positions[0],
    q: SimpleReviewTemplate['sessions'][number]['positions'][number] = t.positions[0];
  if (
    !template &&
    (!currentDraftHashVerified ||
      s.code !== DIRECT_SESSION.code ||
      p.code !== DIRECT_POSITION.code ||
      p.attendanceRoleCode !== DIRECT_POSITION.attendanceRoleCode)
  )
    return false;
  if (!p.positionId) return false;
  const position: typeof p = {
    positionId: p.positionId,
    clientRef: null,
    code: p.code,
    name: p.name,
    attendanceRoleCode: p.attendanceRoleCode,
    capacity: p.capacity,
    startAt: p.startAt,
    endAt: p.endAt,
    genderRequirementCode: q.genderRequirementCode ?? null,
    qualificationRuleSetId: null,
    locationRequired: q.locationRequired ?? null,
    radiusMeters: q.radiusMeters ?? null,
    leaderMemberId: null,
    description: q.description ?? null,
    equipmentNotes: q.equipmentNotes ?? null,
    sortOrder: q.sortOrder,
    cancelled: false,
  };
  const session: typeof s = {
    sessionId: s.sessionId,
    clientRef: null,
    code: s.code,
    name: s.name,
    startAt: s.startAt,
    endAt: s.endAt,
    capacity: s.capacity,
    checkInOpenAt: s.checkInOpenAt,
    checkInCloseAt: s.checkInCloseAt,
    checkOutOpenAt: s.checkOutOpenAt,
    checkOutCloseAt: s.checkOutCloseAt,
    preparationStartAt: s.preparationStartAt,
    locationText: a.location,
    ...(a.locationSupplement ? { locationSupplement: a.locationSupplement } : {}),
    meetingPoint: null,
    executionPoint: null,
    evacuationPoint: null,
    longitude: null,
    latitude: null,
    locationRequired: false,
    radiusMeters: null,
    locationPolicySourceCode: 'template',
    accuracyWarningMeters: 100,
    lateGraceMinutes: t.lateGraceMinutes,
    earlyLeaveThresholdMinutes: t.earlyLeaveThresholdMinutes,
    statusCode: 'scheduled',
    sortOrder: t.sortOrder,
    positions: [position],
  };
  if (confirmedPlaces !== undefined) {
    const confirmedAddress = (role: string) =>
      confirmedPlaces.find((place) => place.sessionId === s.sessionId && place.roleCode === role)
        ?.addressText ?? null;
    Object.assign(session, {
      meetingPoint: confirmedAddress('meeting'),
      executionPoint: confirmedAddress('execution'),
      evacuationPoint: confirmedAddress('evacuation'),
      longitude: s.longitude,
      latitude: s.latitude,
      locationRequired: s.locationRequired,
      radiusMeters: s.radiusMeters,
      locationPolicySourceCode: s.locationPolicySourceCode,
    });
  }
  if (!same(s, session)) return false;
  if (
    !currentDraftHashVerified &&
    !same(facts.registrationForm?.definition ?? null, template?.registrationForm ?? null)
  )
    return false;
  const metric = template?.metricSelection ?? {
    metricRequirementCode: 'not_required',
    metricSetPointer: null,
  };
  if (
    !same(
      {
        metricRequirementCode: facts.metricRequirementCode,
        metricSetPointer: facts.metricSetPointer,
      },
      metric,
    )
  )
    return false;
  const targets = [
    { id: s.sessionId, code: s.code, positions: [{ id: p.positionId, code: p.code }] },
  ];
  const time = template?.timePolicySelection
    ? materializeActivityTemplateTimePolicySelection(template.timePolicySelection, targets)
    : null;
  if (!same(facts.timePolicyPointers?.selection ?? null, time)) return false;
  const contribution = template?.contributionPolicySelection
    ? materializeActivityTemplateContributionPolicySelection(
        template.contributionPolicySelection,
        targets,
      ).document
    : null;
  return same(facts.contributionPolicyPointers?.selection ?? null, contribution);
}
