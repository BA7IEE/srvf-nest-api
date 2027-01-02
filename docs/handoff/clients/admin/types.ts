// 由 scripts/generate-fe-client.ts 生成,请勿手改。
// 真相源:后端 live /api/docs-json;本文件派生自 docs/handoff/openapi.json 快照。
// surface: Admin 管理后台
// contractVersion: 0.72.0
// generatorVersion: 1.0.0
// inputDigest: sha256:2eb52ff5f406c4116835d4d41c90a8d41e2599c7c9cc973c68376b5fb60869dc

// 共用类型不在本文件重复定义 —— 从 shared 引入并再导出,保证仓内每个类型只有一份定义。
import type { ApiEnvelope, PageResult, FetchRequest, Fetcher, ActivityPublishReviewResponseDto, AdminMetricBooleanConfigurationDto, AdminMetricChoiceConfigurationDto, AdminMetricChoiceOptionDto, AdminMetricDecimalConfigurationDto, AdminMetricDefinitionV1Dto, AdminMetricIntegerConfigurationDto, AdminMetricSetDefinitionV1Dto, AdminMetricSetItemDto, AdminMetricTextConfigurationDto, AppManagedRegistrationFormDto, AppManagedRegistrationFormFieldDto, AppManagedRegistrationFormFieldGovernanceDto, AppRegistrationFormChoiceDto, ConfirmEffectiveDto, ConfirmUploadDto, ContentAttachmentDto, ContributionPolicyCategoryRuleDto, ContributionPolicyDefinitionDto, ContributionPolicyDurationBandDto, ContributionPolicyResultDto, ContributionPolicyRoleRuleDto, EffectiveComparisonDto, EffectiveOverviewDto, EffectivePreviewDto, EffectiveReceiptDto, EffectiveSessionDto, EffectiveTargetDto, EffectiveTargetsDto, IdParamDto, ManagedRegistrationFormDefinitionInputDto, ManagedRegistrationFormFieldGovernanceInputDto, ManagedRegistrationFormFieldInputDto, PageResultDto, PutAppManagedRegistrationFormDto, RegistrationAttachmentDto, RegistrationFormChoiceInputDto, ReviewMetricDefinitionDto, ReviewMetricSetDto, ScheduleEditDto, ScheduleRootEditDto, UploadUrlResponseDto, UserLinkedMemberDto, UserResponseDto } from '../shared/types';
export type { ApiEnvelope, PageResult, FetchRequest, Fetcher, ActivityPublishReviewResponseDto, AdminMetricBooleanConfigurationDto, AdminMetricChoiceConfigurationDto, AdminMetricChoiceOptionDto, AdminMetricDecimalConfigurationDto, AdminMetricDefinitionV1Dto, AdminMetricIntegerConfigurationDto, AdminMetricSetDefinitionV1Dto, AdminMetricSetItemDto, AdminMetricTextConfigurationDto, AppManagedRegistrationFormDto, AppManagedRegistrationFormFieldDto, AppManagedRegistrationFormFieldGovernanceDto, AppRegistrationFormChoiceDto, ConfirmEffectiveDto, ConfirmUploadDto, ContentAttachmentDto, ContributionPolicyCategoryRuleDto, ContributionPolicyDefinitionDto, ContributionPolicyDurationBandDto, ContributionPolicyResultDto, ContributionPolicyRoleRuleDto, EffectiveComparisonDto, EffectiveOverviewDto, EffectivePreviewDto, EffectiveReceiptDto, EffectiveSessionDto, EffectiveTargetDto, EffectiveTargetsDto, IdParamDto, ManagedRegistrationFormDefinitionInputDto, ManagedRegistrationFormFieldGovernanceInputDto, ManagedRegistrationFormFieldInputDto, PageResultDto, PutAppManagedRegistrationFormDto, RegistrationAttachmentDto, RegistrationFormChoiceInputDto, ReviewMetricDefinitionDto, ReviewMetricSetDto, ScheduleEditDto, ScheduleRootEditDto, UploadUrlResponseDto, UserLinkedMemberDto, UserResponseDto };

export interface ActionStateBatchDto {
  "items": ActionStateItemDto[];
}

export interface ActionStateBatchResponseDto {
  "items": ActionStateResultItemDto[];
}

export interface ActionStateItemDto {
  "action": string;
  "resourceType": "organization" | "activity" | "activity_publish_review" | "attendance_settlement_version" | "activity_registration" | "member" | "member_profile" | "certificate" | "team_join_application" | "recruitment_application" | "notification" | "attachment";
  "resourceId": string;
  "key"?: string;
}

export interface ActionStateResultItemDto {
  "action": string;
  "resourceType": "organization" | "activity" | "activity_publish_review" | "attendance_settlement_version" | "activity_registration" | "member" | "member_profile" | "certificate" | "team_join_application" | "recruitment_application" | "notification" | "attachment";
  "resourceId": string;
  "key"?: string;
  "allowed": boolean;
  "reason": "super_admin_pass" | "matched" | "no_permission" | "out_of_scope" | "out_of_supervised_scope" | "expired_grant" | "inactive_org" | "self_approval_forbidden" | "same_reviewer_forbidden" | "sensitive_denied" | "resource_not_found" | "state_forbidden";
}

export interface ActivityDetailResponseDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationId": string;
  "initiatorMemberId": string | null;
  "workflowRevision": number;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "locationSupplement": string | null;
  "description"?: Record<string, unknown> | null;
  "capacity"?: Record<string, unknown> | null;
  "genderRequirementCode"?: Record<string, unknown> | null;
  "registrationDeadline"?: Record<string, unknown> | null;
  "registrationNotes"?: Record<string, unknown> | null;
  "statusCode": string;
  "phase": "upcoming" | "ongoing" | "ended";
  "publishedBy"?: Record<string, unknown> | null;
  "publishedAt"?: Record<string, unknown> | null;
  "cancelledBy"?: Record<string, unknown> | null;
  "cancelledAt"?: Record<string, unknown> | null;
  "cancelReason"?: Record<string, unknown> | null;
  "isPublicRegistration": boolean;
  "requiresInsurance": boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused" | null;
  "visibilityCode"?: "internal" | "department" | "invitation" | null;
  "defaultCheckInRadiusMeters"?: number | null;
  "defaultLocationRequired"?: boolean | null;
  "archiveWaitingDays": number;
  "registrationSchema"?: Record<string, unknown> | null;
  "coverImageUrl"?: Record<string, unknown> | null;
  "galleryImageUrls"?: string[] | null;
  "content"?: Record<string, unknown> | null;
  "locationLongitude"?: string | null;
  "locationLatitude"?: string | null;
  "createdAt": string;
  "updatedAt": string;
  "editableGalleryAttachmentIds"?: string[];
  "editableCoverAttachmentId"?: string | null;
  "gradeCodes"?: string[];
  "activityTypeDisplayName"?: string | null;
}

export interface ActivityFeedbackAggregateDto {
  "count": number;
  "avgRating": number | null;
}

export interface ActivityFeedbackRatingBucketDto {
  "rating": number;
  "count": number;
}

export interface ActivityListItemDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "description"?: Record<string, unknown> | null;
  "capacity"?: Record<string, unknown> | null;
  "genderRequirementCode"?: Record<string, unknown> | null;
  "registrationDeadline"?: Record<string, unknown> | null;
  "statusCode": string;
  "phase": "upcoming" | "ongoing" | "ended";
  "isPublicRegistration": boolean;
  "visibilityCode": "internal" | "department" | "invitation" | null;
  "requiresInsurance": boolean;
  "coverImageUrl"?: Record<string, unknown> | null;
  "locationLongitude"?: string | null;
  "locationLatitude"?: string | null;
  "createdAt": string;
  "updatedAt": string;
  "registrationCount"?: number;
}

export interface ActivityOptionItemDto {
  "id": string;
  "label": string;
  "startAt": string;
  "statusCode": string;
}

export interface ActivityOptionsResponseDto {
  "items": ActivityOptionItemDto[];
}

export interface ActivityParticipationSummaryDto {
  "activityId": string;
  "activityStatusCode": string;
  "registrationCounts": ActivityRegistrationCountsDto;
  "attendeeCount": number;
  "registeredAttendeeCount": number;
  "temporaryAttendeeCount": number;
  "noShowCount": number;
  "attendanceRate": number;
  "totalServiceHours": string;
  "totalContributionPoints": string;
  "durationHistogram": DurationHistogramDto;
  "feedback": ActivityFeedbackAggregateDto;
}

export interface ActivityPositionResponseDto {
  "activityPositionId": string;
  "activityId": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder": number;
  "createdAt": string;
  "updatedAt": string;
}

export interface ActivityPublishReviewReferencedContributionPolicyDto {
  "policyId": string;
  "versionId": string;
  "version": number;
  "schemaVersion": 1;
  "evaluatorVersion": 1;
  "definitionHash": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
  "definition": ContributionPolicyDefinitionDto;
}

export interface ActivityPublishReviewReferencedPoliciesResponseDto {
  "reviewId": string;
  "activityId": string;
  "snapshotSchemaVersion": number;
  "snapshotHash": string;
  "timePolicies": ActivityPublishReviewReferencedTimePolicyDto[];
  "contributionPolicies": ActivityPublishReviewReferencedContributionPolicyDto[];
}

export interface ActivityPublishReviewReferencedTimePolicyDto {
  "policyId": string;
  "versionId": string;
  "version": number;
  "schemaVersion": 1;
  "evaluatorVersion": 1;
  "definitionHash": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
  "definition": TimePolicyDefinitionDto;
}

export interface ActivityReconciliationDto {
  "activityId": string;
  "activityStatusCode": string;
  "passRegistrationCount": number;
  "attendedCount": number;
  "noShowCount": number;
  "registeredParticipants": ActivityReconciliationRegisteredParticipantDto[];
  "temporaryParticipants": ActivityReconciliationTemporaryParticipantDto[];
}

export interface ActivityReconciliationRegisteredParticipantDto {
  "registrationId": string;
  "memberId": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "outcome": "attended" | "no-show";
  "recordCount": number;
  "approvedRecordCount": number;
  "totalServiceHours": string;
}

export interface ActivityReconciliationTemporaryParticipantDto {
  "memberId": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "outcome": "temporary";
  "recordCount": number;
  "approvedRecordCount": number;
  "totalServiceHours": string;
}

export interface ActivityRegistrationActivityPositionDto {
  "activityPositionId": string;
  "name": string;
}

export interface ActivityRegistrationCountsDto {
  "total": number;
  "pending": number;
  "pass": number;
  "reject": number;
  "cancelled": number;
  "waitlisted": number;
}

export interface ActivityRegistrationListItemDto {
  "reviewTargets"?: RegistrationSessionReviewTargetDto[];
  "id": string;
  "activityId": string;
  "activityPosition": (ActivityRegistrationActivityPositionDto | null);
  "memberId": string;
  "memberNo"?: string | null;
  "memberRealName"?: string | null;
  "memberLabel"?: string | null;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt"?: string | null;
  "cancelledAt"?: string | null;
  "createdAt": string;
}

export interface ActivityRegistrationResponseDto {
  "id": string;
  "activityId": string;
  "memberId": string;
  "statusCode": string;
  "registeredAt": string;
  "reviewedBy"?: string | null;
  "reviewedAt"?: string | null;
  "reviewNote"?: string | null;
  "extras"?: Record<string, unknown> | null;
  "cancelledByUserId"?: string | null;
  "cancelledAt"?: string | null;
  "cancelReason"?: string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface ActivityResponseDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationId": string;
  "initiatorMemberId": string | null;
  "workflowRevision": number;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "locationSupplement": string | null;
  "description"?: Record<string, unknown> | null;
  "capacity"?: Record<string, unknown> | null;
  "genderRequirementCode"?: Record<string, unknown> | null;
  "registrationDeadline"?: Record<string, unknown> | null;
  "registrationNotes"?: Record<string, unknown> | null;
  "statusCode": string;
  "phase": "upcoming" | "ongoing" | "ended";
  "publishedBy"?: Record<string, unknown> | null;
  "publishedAt"?: Record<string, unknown> | null;
  "cancelledBy"?: Record<string, unknown> | null;
  "cancelledAt"?: Record<string, unknown> | null;
  "cancelReason"?: Record<string, unknown> | null;
  "isPublicRegistration": boolean;
  "requiresInsurance": boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused" | null;
  "visibilityCode"?: "internal" | "department" | "invitation" | null;
  "defaultCheckInRadiusMeters"?: number | null;
  "defaultLocationRequired"?: boolean | null;
  "archiveWaitingDays": number;
  "registrationSchema"?: Record<string, unknown> | null;
  "coverImageUrl"?: Record<string, unknown> | null;
  "galleryImageUrls"?: string[] | null;
  "content"?: Record<string, unknown> | null;
  "locationLongitude"?: string | null;
  "locationLatitude"?: string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface ActivityResponsibilitiesResponseDto {
  "activityId": string;
  "initiator": (ActivityResponsibilityMemberDto | null);
  "owner": (ActivityResponsibilityAssignmentDto | null);
  "collaborators": ActivityResponsibilityAssignmentDto[];
  "legacyUnassigned": boolean;
}

export interface ActivityResponsibilityAssignmentDto {
  "id": string;
  "activityId": string;
  "memberId": string;
  "responsibilityType": "owner" | "collaborator";
  "canManageRegistrations": boolean;
  "canManageAttendance": boolean;
  "status": "active" | "ended" | "revoked";
  "startedAt": string;
  "endedAt": string | null;
  "assignedByUserId": string;
  "endedByUserId": string | null;
  "source": string;
  "reason": string | null;
  "member": ActivityResponsibilityMemberDto;
}

export interface ActivityResponsibilityMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode": string | null;
}

export interface AddAllActiveCoverageResultDto {
  "addedCount": number;
}

export interface AddTeamInsuranceCoverageDto {
  "memberId": string;
}

export interface AdminActivateTimePolicyVersionDto {
  "operationKey": string;
  "expectedDefinitionHash": string;
  "expectedStatusCode": "draft";
}

export interface AdminActivityAuthoringOptionDto {
  "code": string;
  "label": string;
}

export interface AdminActivityCheckInListItemDto {
  "id": string;
  "activityId": string;
  "registrationId": string;
  "member": AdminActivityCheckInMemberDto;
  "checkInAt": string;
  "checkOutAt": string | null;
  "checkInDistance": string | null;
  "checkOutDistance": string | null;
  "geoVerified": boolean;
  "outOfRange": boolean;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminActivityCheckInMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface AdminActivityContributionPolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
}

export interface AdminActivityContributionPolicySelectionChangeDto {
  "scope": AdminActivityContributionPolicySelectionScopeDto;
  "selection": AdminActivityContributionPolicySelectionValueDto;
}

export interface AdminActivityContributionPolicySelectionItemDto {
  "scope": AdminActivityContributionPolicySelectionScopeDto;
  "selection": AdminActivityContributionPolicySelectionValueDto;
}

export interface AdminActivityContributionPolicySelectionResponseDto {
  "activityId": string;
  "selectionRevisionId": string | null;
  "revision": number;
  "selectionHash": string | null;
  "createdAt": string | null;
  "items": AdminActivityContributionPolicySelectionItemDto[];
  "resolved": Record<string, unknown>[];
  "total": number;
  "page": number;
  "pageSize": number;
  "resolutionSummary": Record<string, unknown>;
}

export interface AdminActivityContributionPolicySelectionResultDto {
  "activityId": string;
  "selectionRevisionId": string;
  "revision": number;
  "selectionHash": string;
  "createdAt": string;
}

export interface AdminActivityContributionPolicySelectionScopeDto {
  "layerCode": "activity" | "position";
  "sessionId": string | null;
  "positionId": string | null;
}

export interface AdminActivityContributionPolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (AdminActivityContributionPolicyPointerDto | null);
}

export interface AdminActivityFeedbackListItemDto {
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "rating": number;
  "comment": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminActivityFeedbackSummaryDto {
  "count": number;
  "avgRating": number | null;
  "ratingDistribution": ActivityFeedbackRatingBucketDto[];
  "feedbackRate": number;
}

export interface AdminActivityMetricCommandResponseDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "statusCode": "draft" | "active" | "retired";
  "definitionHash": string;
}

export interface AdminActivityMetricDefinitionResponseDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "statusCode": "draft" | "active" | "retired";
  "definitionHash": string;
  "definition": AdminMetricDefinitionV1Dto;
  "activatedAt": string | null;
  "retiredAt": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminActivityMetricRuleBindingResultDto {
  "schemaVersion": 1;
  "bindingId": string;
  "bindingHash": string;
  "metricDefinitionId": string;
  "definitionHash": string;
  "ruleCode": "actual_participant_count_v1" | "actual_participation_hours_v1";
  "evaluatorVersion": 1;
  "unitCode": "count" | "hours";
  "scale": number;
  "createdAt": string;
}

export interface AdminActivityMetricSelectionInputDto {
  "metricRequirementCode": "not_required" | "required";
  "metricSetPointer": (AdminActivityMetricSetPointerDto | null);
}

export interface AdminActivityMetricSelectionResponseDto {
  "activityId": string;
  "metricRequirementCode": "unconfigured" | "not_required" | "required";
  "metricSetPointer": (AdminActivityMetricSetPointerDto | null);
  "metricSelectionRevision": number;
  "metricSetName": string | null;
  "selectable": boolean;
}

export interface AdminActivityMetricSelectionResultDto {
  "activityId": string;
  "metricRequirementCode": "not_required" | "required";
  "metricSetPointer": (AdminActivityMetricSetPointerDto | null);
  "metricSelectionRevision": number;
}

export interface AdminActivityMetricSetPointerDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "definitionHash": string;
}

export interface AdminActivityMetricSetResponseDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "statusCode": "draft" | "active" | "retired";
  "definitionHash": string;
  "definition": AdminMetricSetDefinitionV1Dto;
  "activatedAt": string | null;
  "retiredAt": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminActivityMetricVersionCommandDto {
  "operationKey": string;
  "expectedDefinitionHash": string;
}

export interface AdminActivityPublishReviewReadResponseDto {
  "id": string;
  "activityId": string;
  "requestType": "initial" | "change";
  "requestVersion": number;
  "baseRevision": number;
  "status": "pending" | "approved" | "returned" | "withdrawn" | "cancelled";
  "snapshot": Record<string, unknown>;
  "directPublish": boolean;
  "audienceTagCodes"?: string[] | null;
  "audienceOrganizationIds"?: string[] | null;
  "submittedByUserId": string;
  "submittedAt": string;
  "reviewedByUserId": string | null;
  "reviewedAt": string | null;
  "reviewNote": string | null;
  "createdAt": string;
  "updatedAt": string;
  "activityTitle": string;
  "organizationId": string;
  "initiatorMemberId": string | null;
  "changeDiff"?: Record<string, unknown>;
  "frozenMetricSets"?: ReviewMetricSetDto[];
  "affectedMemberCount"?: number;
  "activityTypeDisplayName"?: string | null;
  "submittedByDisplayName"?: string | null;
  "organizationDisplayName"?: string | null;
}

export interface AdminActivityRegistrationsPageDto {
  "items": ActivityRegistrationListItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
  "canExport": boolean;
}

export interface AdminActivityTemplateDefinitionV1Dto {
  "activity": AdminTemplateActivityDefinitionDto;
  "sessions": AdminTemplateSessionDefinitionDto[];
}

export interface AdminActivityTemplateDefinitionV2Dto {
  "activity": AdminTemplateActivityDefinitionDto;
  "sessions": AdminTemplateSessionDefinitionDto[];
  "registrationForm": (AdminTemplateRegistrationFormDto | null);
}

export interface AdminActivityTemplateDefinitionV3Dto {
  "activity": AdminTemplateActivityDefinitionDto;
  "sessions": AdminTemplateSessionDefinitionDto[];
  "registrationForm": (AdminTemplateRegistrationFormDto | null);
  "metricSelection": AdminActivityMetricSelectionInputDto;
}

export interface AdminActivityTemplateDefinitionV4Dto {
  "activity": AdminTemplateActivityDefinitionDto;
  "sessions": AdminTemplateSessionDefinitionDto[];
  "registrationForm": (AdminTemplateRegistrationFormDto | null);
  "metricSelection": AdminActivityMetricSelectionInputDto;
  "timePolicySelection": AdminTemplateTimePolicySelectionDto;
}

export interface AdminActivityTemplateDefinitionV5Dto {
  "activity": AdminTemplateActivityDefinitionDto;
  "sessions": AdminTemplateSessionDefinitionDto[];
  "registrationForm": (AdminTemplateRegistrationFormDto | null);
  "metricSelection": AdminActivityMetricSelectionInputDto;
  "timePolicySelection": AdminTemplateTimePolicySelectionDto;
  "contributionPolicySelection": AdminTemplateContributionPolicySelectionDto;
}

export interface AdminActivityTemplateFamilySummaryDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
}

export interface AdminActivityTemplateVersionCommandDto {
  "operationKey": string;
  "expectedDefinitionHash": string;
  "schemaVersion"?: 4 | 5;
}

export interface AdminActivityTemplateVersionCommandResultDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 3 | 4 | 5;
  "statusCode": "draft" | "active" | "retired";
  "definitionHash": string;
}

export interface AdminActivityTemplateVersionResponseDto {
  "id": string;
  "code": string;
  "name": string;
  "version": number;
  "schemaVersion": 1 | 2 | 3 | 4 | 5;
  "definitionHash": string;
  "statusCode": "draft" | "active" | "retired";
  "activityTypeCode": string;
  "family": AdminActivityTemplateFamilySummaryDto;
  "effectiveFrom": string;
  "effectiveTo": string | null;
  "createdAt": string;
  "updatedAt": string;
  "definition": AdminActivityTemplateDefinitionV1Dto | AdminActivityTemplateDefinitionV2Dto | AdminActivityTemplateDefinitionV3Dto | AdminActivityTemplateDefinitionV4Dto | AdminActivityTemplateDefinitionV5Dto;
}

export interface AdminActivityTemplateVersionSummaryDto {
  "id": string;
  "code": string;
  "name": string;
  "version": number;
  "schemaVersion": 1 | 2 | 3 | 4 | 5;
  "definitionHash": string;
  "statusCode": "draft" | "active" | "retired";
  "activityTypeCode": string;
  "family": AdminActivityTemplateFamilySummaryDto;
  "effectiveFrom": string;
  "effectiveTo": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminActivityTimePolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
}

export interface AdminActivityTimePolicySelectionChangeDto {
  "scope": AdminActivityTimePolicySelectionScopeDto;
  "selection": AdminActivityTimePolicySelectionValueDto;
}

export interface AdminActivityTimePolicySelectionItemDto {
  "scope": AdminActivityTimePolicySelectionScopeDto;
  "selection": AdminActivityTimePolicySelectionValueDto;
}

export interface AdminActivityTimePolicySelectionResponseDto {
  "activityId": string;
  "selectionRevisionId": string | null;
  "revision": number;
  "selectionHash": string | null;
  "createdAt": string | null;
  "items": AdminActivityTimePolicySelectionItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
  "resolutionSummary": Record<string, unknown>;
}

export interface AdminActivityTimePolicySelectionResultDto {
  "activityId": string;
  "selectionRevisionId": string;
  "revision": number;
  "selectionHash": string;
  "createdAt": string;
}

export interface AdminActivityTimePolicySelectionScopeDto {
  "layerCode": "activity" | "session" | "position";
  "sessionId": Record<string, unknown> | null;
  "positionId": Record<string, unknown> | null;
}

export interface AdminActivityTimePolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (AdminActivityTimePolicyPointerDto | null);
}

export interface AdminAttendanceSettlementListItemDto {
  "settlementVersionId": string;
  "activityId": string;
  "activityTitle": string;
  "version": number;
  "statusCode": string;
  "reviewStage": "first" | "final" | null;
  "submittedAt"?: string | null;
  "postingBatchStatusCode"?: string | null;
  "submittedBy": (AdminSettlementSubmitterDto | null);
  "activity"?: AdminSettlementActivitySummaryDto;
}

export interface AdminContributionProofDto {
  "regimeCode": "policy_v1";
  "pending": boolean;
  "revisionId": string | null;
  "sourceKindCode": string | null;
  "selectionHash": string | null;
  "sourceSetHash": string | null;
  "evaluationSetHash": string | null;
  "recognizedPointsTotal": string | null;
  "evaluationCount": number | null;
  "hasMore": boolean;
  "evaluations": AdminContributionProofEvaluationDto[];
}

export interface AdminContributionProofEvaluationDto {
  "participationIdentityId": string;
  "policyVersionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
  "attendanceRoleCode": string;
  "timeCategoryCode": string;
  "durationSeconds": number;
  "calculatedPoints": string;
  "recognizedPoints": string;
  "explanationCode": string;
}

export interface AdminCreateActivityMetricDefinitionDto {
  "operationKey": string;
  "definition": AdminMetricDefinitionV1Dto;
}

export interface AdminCreateActivityMetricRuleBindingDto {
  "schemaVersion": 1;
  "operationKey": string;
  "metricDefinitionId": string;
  "definitionHash": string;
  "ruleCode": "actual_participant_count_v1" | "actual_participation_hours_v1";
  "evaluatorVersion": 1;
}

export interface AdminCreateActivityMetricSetDto {
  "operationKey": string;
  "definition": AdminMetricSetDefinitionV1Dto;
}

export interface AdminCreateActivityTemplateVersionDto {
  "operationKey": string;
  "familyId"?: string;
  "code"?: string;
  "name"?: string;
  "categoryCode"?: string;
  "activityTypeCode": string;
  "version": number;
  "effectiveFrom": string;
  "effectiveTo"?: string | null;
  "schemaVersion"?: 4 | 5;
  "definition"?: AdminActivityTemplateDefinitionV3Dto | AdminActivityTemplateDefinitionV4Dto | AdminActivityTemplateDefinitionV5Dto;
  "copyFromVersionId"?: string;
  "expectedSourceDefinitionHash"?: string;
  "metricSelection"?: AdminActivityMetricSelectionInputDto;
}

export interface AdminCreateDirectActivityDto {
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "operationKey": string;
  "defaultPlaceVisibilityCode"?: "public" | "accepted" | "staff" | "command";
  "instance"?: AdminSimpleActivityInstanceDto;
  "places"?: AdminSimpleActivityPlaceDto[];
  "activityTypeCode": string;
}

export interface AdminCreateSimpleActivityDto {
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "operationKey": string;
  "defaultPlaceVisibilityCode"?: "public" | "accepted" | "staff" | "command";
  "instance"?: AdminSimpleActivityInstanceDto;
  "places"?: AdminSimpleActivityPlaceDto[];
  "templateVersionId": string;
  "confirmedCapacity"?: number | null;
}

export interface AdminCreateTimePolicyDto {
  "operationKey": string;
  "code": string;
  "name": string;
}

export interface AdminCreateTimePolicyVersionDto {
  "operationKey": string;
  "schemaVersion": 1;
  "evaluatorVersion": 1;
  "definition": TimePolicyDefinitionDto;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
}

export interface AdminMeResponseDto {
  "userId": string;
  "username": string;
  "email": Record<string, unknown> | null;
  "nickname": Record<string, unknown> | null;
  "avatarKey": Record<string, unknown> | null;
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
  "status": "ACTIVE" | "DISABLED";
  "lastLoginAt": Record<string, unknown> | null;
  "memberId": Record<string, unknown> | null;
}

export interface AdminMyActivityPublishReviewWithdrawalDto {
  "id": string;
  "activityId": string;
  "requestType": "initial" | "change";
  "requestVersion": number;
  "status": "withdrawn";
}

export interface AdminMyPendingActivityPublishReviewDto {
  "id": string;
  "activityId": string;
  "requestType": "initial" | "change";
  "requestVersion": number;
  "submittedAt": string;
  "title": string | null;
}

export interface AdminParticipationLedgerEntryDto {
  "entryKey": string;
  "postingBatchId": string;
  "memberId": string;
  "activityId": string;
  "sessionId": string;
  "participationIdentityId": string;
  "resultRevisionId": string;
  "ledgerDate": string;
  "entryTypeCode": string;
  "serviceHoursDelta": number;
  "recognizedPointsDelta": number;
  "creditedPointsDelta": number;
  "cappedOutPointsDelta": number;
}

export interface AdminParticipationTimeProofItemDto {
  "ledgerDate": string;
  "activityId": string;
  "rootManifestId": string | null;
  "participationIdentityId": string;
  "sourceCategoryCode": "legacy_recognized_service" | "volunteer_service" | "training" | "organization" | "non_creditable";
  "sourceEntryId": string;
  "latestCorrectionManifestId": string | null;
  "sourceMode": "legacy_ledger" | "classified_time_ledger";
  "recognizedSeconds": number;
}

export interface AdminParticipationTimeProofResponseDto {
  "proofVersion": number;
  "cutoverReceiptId": string;
  "cutoverAt": string;
  "asOf": string;
  "memberId": string;
  "dateFrom": string;
  "dateTo": string;
  "legacyRecognizedSeconds": number;
  "volunteerServiceSeconds": number;
  "trainingSeconds": number;
  "organizationSeconds": number;
  "nonCreditableSeconds": number;
  "eligibleServiceSeconds": number;
  "proofSetHash": string;
  "isPubliclyVerifiable": boolean;
  "provenance": string;
  "items": AdminParticipationTimeProofItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AdminPatchActivityContributionPolicySelectionDto {
  "operationKey": string;
  "expectedRevision": number;
  "changes": AdminActivityContributionPolicySelectionChangeDto[];
}

export interface AdminPatchActivityTimePolicySelectionDto {
  "operationKey": string;
  "expectedRevision": number;
  "changes": AdminActivityTimePolicySelectionChangeDto[];
}

export interface AdminRegistrationExpandedActivityDto {
  "id": string;
  "title": string;
  "startAt": string;
  "organizationId": string;
}

export interface AdminRegistrationExpandedMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: string | null;
}

export interface AdminRegistrationListItemDto {
  "reviewTargets"?: RegistrationSessionReviewTargetDto[];
  "id": string;
  "activityId": string;
  "activityPosition": (ActivityRegistrationActivityPositionDto | null);
  "activityTitle"?: string | null;
  "memberId": string;
  "memberNo"?: string | null;
  "memberRealName"?: string | null;
  "memberLabel"?: string | null;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt"?: string | null;
  "cancelledAt"?: string | null;
  "createdAt": string;
  "member"?: AdminRegistrationExpandedMemberDto;
  "activity"?: AdminRegistrationExpandedActivityDto;
}

export interface AdminRetireTimePolicyVersionDto {
  "operationKey": string;
  "expectedDefinitionHash": string;
  "expectedStatusCode": "active";
}

export interface AdminSaveActivityPlaceDto {
  "addressText": string;
  "longitude": number;
  "latitude": number;
  "instruction"?: string;
}

export interface AdminSaveSimpleActivityDto {
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "expectedDraftHash": string;
  "instance": AdminSimpleActivityInstanceDto;
  "places": AdminSimpleActivityPlaceDto[];
}

export interface AdminSavedActivityPlaceDto {
  "id": string;
  "addressText": string;
  "longitude": number;
  "latitude": number;
  "instruction": string | null;
}

export interface AdminSelectActivityMetricSetDto {
  "operationKey": string;
  "expectedRevision": number;
  "metricSelection": AdminActivityMetricSelectionInputDto;
}

export interface AdminSettlementActivitySummaryDto {
  "id": string;
  "title": string;
  "startAt": string;
  "organizationId": string;
}

export interface AdminSettlementApproveCommandDto {
  "operationKey": string;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "contentHash": string;
  "note"?: string;
  "contributionChanges"?: AdminSettlementContributionChangeDto[];
}

export interface AdminSettlementContributionChangeDto {
  "participationIdentityId": string;
  "recognizedContributionPoints": number;
  "reason": string;
}

export interface AdminSettlementFirstApproveCommandDto {
  "operationKey": string;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "contentHash": string;
  "note"?: string;
  "contributionChanges"?: AdminSettlementContributionChangeDto[];
}

export interface AdminSettlementFrozenResultDto {
  "contributionResultState": "legacy" | "ready" | "pending";
  "nativeCalculatedContributionPoints": string | null;
  "nativeRecognizedContributionPoints": string | null;
  "timeResultState": "legacy" | "ready" | "pending";
  "timeBuckets": AdminSettlementFrozenTimeBucketDto[] | null;
  "id": string;
  "participationIdentityId": string;
  "revision": number;
  "resultCode": string;
  "lateFlag": boolean;
  "earlyLeaveFlag": boolean;
  "recognizedServiceHours": string;
  "calculatedServiceHours": string;
  "recognizedContributionPoints": string;
  "submittedContributionPoints": string;
  "firstReviewContributionPoints": string | null;
  "firstReviewAdjustmentReason": string | null;
  "calculatedContributionPoints": string;
  "hasAdjustment": boolean;
  "adjustmentReason": string | null;
  "serviceHourSources": string[];
  "attendanceReasons": string[];
  "isOnsite": boolean;
  "reviewNote": string | null;
  "member": AdminSettlementResultMemberDto;
  "session": AdminSettlementResultSessionDto;
}

export interface AdminSettlementFrozenResultsPageDto {
  "items": AdminSettlementFrozenResultDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AdminSettlementFrozenTimeBucketDto {
  "categoryCode": string;
  "calculatedSeconds": number | null;
  "recognizedSeconds": number;
}

export interface AdminSettlementPostingBatchDto {
  "id": string;
  "settlementVersionId": string;
  "statusCode": string;
  "preparedCount": number;
  "totalCount": number;
  "failureCount": number;
  "effective": boolean;
  "effectiveLabel": string;
  "preparedAt"?: string | null;
  "committedAt"?: string | null;
}

export interface AdminSettlementResultMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface AdminSettlementResultSessionDto {
  "id": string;
  "code": string;
  "name": string;
}

export interface AdminSettlementReturnCommandDto {
  "operationKey": string;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "contentHash": string;
  "note": string;
}

export interface AdminSettlementReviewDetailDto {
  "isCurrentUserFirstReviewer": boolean;
  "results": (AdminSettlementFrozenResultsPageDto | null);
  "contributionProof"?: AdminContributionProofDto;
  "version": AdminSettlementReviewVersionDto;
  "diff": AdminSettlementReviewDiffDto;
  "sealRevisions": AdminSettlementSealRevisionDto[];
  "gaps": AdminSettlementReviewGapDto[];
}

export interface AdminSettlementReviewDiffDto {
  "priorVersionId"?: string | null;
  "addedItemCount": number;
  "removedItemCount": number;
  "changedItemCount": number;
}

export interface AdminSettlementReviewGapDto {
  "gapCode": string;
  "count": number;
}

export interface AdminSettlementReviewResponseDto {
  "activityId": string;
  "settlementRunId": string;
  "settlementVersionId": string;
  "settlementVersion": number;
  "stageCode": "first" | "final";
  "actionCode": "approve" | "return";
  "reviewActionId": string;
  "runStatusBefore": string;
  "runStatusAfter": string;
  "versionStatusAfter": string;
  "ledgerPostingBatchId": string | null;
  "ledgerPostingBatchStatus": string | null;
  "replayed": boolean;
}

export interface AdminSettlementReviewVersionDto {
  "id": string;
  "version": number;
  "statusCode": string;
  "evidenceSealId": string;
  "submittedAt"?: string | null;
  "contentHash": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "personCount": number;
  "sessionParticipationCount": number;
  "serviceSegmentCount": number;
  "priorVersionId"?: string | null;
  "returnFromStage"?: string | null;
  "returnReason"?: string | null;
}

export interface AdminSettlementSealRevisionDto {
  "id": string;
  "sealRevision": number;
  "statusCode": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "manualReviewPendingCount": number;
  "sealedAt": string;
}

export interface AdminSettlementSubmitterDto {
  "id": string;
  "username": string;
  "nickname": string | null;
}

export interface AdminSimpleActivityCreationResultDto {
  "activityId": string;
  "createdAt": string;
  "createdStatusCode": "draft";
  "replayed": boolean;
}

export interface AdminSimpleActivityInstanceDto {
  "capacity"?: number | null;
  "registrationDeadline"?: string | null;
  "description"?: string | null;
  "registrationNotes"?: string | null;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "genderRequirementCode"?: string | null;
  "gradeCodes"?: string[];
  "requiresInsurance"?: boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultLocationRequired"?: boolean;
  "defaultCheckInRadiusMeters"?: number | null;
}

export interface AdminSimpleActivityPlaceDto {
  "roleCode": "primary" | "meeting" | "execution" | "evacuation" | "parking" | "other";
  "visibilityCode"?: "public" | "accepted" | "staff" | "command";
  "presetId"?: string;
  "inline"?: AdminSimpleInlinePlaceDto;
}

export interface AdminSimpleDraftPolicyDto {
  "kind": "time" | "contribution";
  "layerCode": "activity" | "session" | "position" | "template";
  "mode": string;
  "name": string | null;
  "version": number | null;
  "effectiveFrom": string | null;
  "effectiveUntil": string | null;
}

export interface AdminSimpleDraftPositionDto {
  "id": string;
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity": number | null;
  "startAt": string | null;
  "endAt": string | null;
}

export interface AdminSimpleDraftResponseDto {
  "activityId": string;
  "title": string;
  "organizationId": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come";
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "locationSupplement": string | null;
  "instance": AdminSimpleActivityInstanceDto;
  "statusCode": string;
  "review": (AdminSimpleDraftReviewDto | null);
  "editable": boolean;
  "draftHash": string;
  "selectedTemplateVersionId": string | null;
  "definitionHash": string | null;
  "session": AdminSimpleDraftSessionDto;
  "position": AdminSimpleDraftPositionDto;
  "places": AdminSimpleActivityPlaceDto[];
  "policies": AdminSimpleDraftPolicyDto[];
}

export interface AdminSimpleDraftReviewDto {
  "id": string;
  "status": "pending" | "approved" | "returned" | "withdrawn" | "cancelled";
  "requestType": "initial" | "change";
}

export interface AdminSimpleDraftSessionDto {
  "id": string;
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "capacity": number | null;
  "checkInOpenAt": string;
  "checkInCloseAt": string;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
  "preparationStartAt": string | null;
}

export interface AdminSimpleInlinePlaceDto {
  "name": string;
  "addressText": string;
  "instruction"?: string;
  "coordinate"?: AdminSimplePlaceCoordinateDto;
  "providerCode"?: string;
  "providerPlaceId"?: string;
  "checkInEligible": boolean;
  "radiusMeters"?: number;
}

export interface AdminSimpleOrganizationOptionDto {
  "organizationId": string;
  "name": string;
  "pathLabel": string;
  "source": "membership" | "cross-org-grant";
  "membershipType": "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT" | null;
}

export interface AdminSimplePlaceCoordinateDto {
  "longitude": number;
  "latitude": number;
  "coordinateSystemCode": "wgs84" | "gcj02" | "bd09";
}

export interface AdminSimpleTemplateFamilyOptionDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
}

export interface AdminSimpleTemplateVersionOptionDto {
  "visibilityCode": "internal" | "department" | "invitation";
  "id": string;
  "code": string;
  "name": string;
  "version": number;
  "schemaVersion": 1 | 2 | 3 | 4 | 5;
  "definitionHash": string;
  "statusCode": "active";
  "activityTypeCode": string;
  "family": AdminSimpleTemplateFamilyOptionDto;
  "effectiveFrom": string;
  "effectiveTo": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminSubmitSimpleActivityReviewDto {
  "operationKey": string;
  "confirmation": boolean;
  "expectedDraftHash"?: string;
}

export interface AdminTemplateActivityDefinitionDto {
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "description"?: string | null;
  "capacity"?: number | null;
  "genderRequirementCode"?: string | null;
  "registrationNotes"?: string | null;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused" | null;
  "visibilityCode"?: "internal" | "department" | "invitation" | null;
  "defaultLocationRequired"?: boolean | null;
  "defaultCheckInRadiusMeters"?: number | null;
  "archiveWaitingDays"?: number;
}

export interface AdminTemplateContributionPolicyExplicitSelectionDto {
  "mode": "explicit";
  "pointer": AdminActivityContributionPolicyPointerDto;
}

export interface AdminTemplateContributionPolicyPositionOverrideDto {
  "sessionCode": string;
  "positionCode": string;
  "selection": AdminTemplateContributionPolicyExplicitSelectionDto;
}

export interface AdminTemplateContributionPolicySelectionDto {
  "activityDefault": AdminActivityContributionPolicySelectionValueDto;
  "positionOverrides": AdminTemplateContributionPolicyPositionOverrideDto[];
}

export interface AdminTemplateEditorOptionsDto {
  "types": AdminActivityAuthoringOptionDto[];
  "categories": AdminActivityAuthoringOptionDto[];
  "roles": AdminActivityAuthoringOptionDto[];
}

export interface AdminTemplateFormChoiceDto {
  "value": string;
  "label": string;
}

export interface AdminTemplateFormFieldDto {
  "fieldCode": string;
  "typeCode": "short_text" | "long_text" | "number" | "date" | "single_choice" | "multi_choice" | "file" | "confirmation";
  "label": string;
  "helpText"?: string | null;
  "required": boolean;
  "visibilityCode": "self_and_registration_staff" | "self_and_owner" | "self_only";
  "exportable": false;
  "sortOrder": number;
  "minValue"?: number | null;
  "maxValue"?: number | null;
  "minLength"?: number | null;
  "maxLength"?: number | null;
  "maxSelections"?: number | null;
  "options"?: AdminTemplateFormChoiceDto[] | null;
  "governance": AdminTemplateFormGovernanceDto;
}

export interface AdminTemplateFormGovernanceDto {
  "purposeCode": "transport_logistics" | "accommodation_logistics" | "dietary_accommodation" | "equipment_clothing" | "activity_specific_note" | "file_confirmation";
  "dataClassCode": "ordinary" | "sensitive";
  "retentionPolicyCode": "activity_lifecycle";
  "maskingPolicyCode": "none";
  "prefillSourceCode": null | null;
}

export interface AdminTemplatePositionDefinitionDto {
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startOffsetMinutes"?: number | null;
  "endOffsetMinutes"?: number | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: false | null | null;
  "radiusMeters"?: null | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder"?: number;
}

export interface AdminTemplateRegistrationFormDto {
  "fields": AdminTemplateFormFieldDto[];
}

export interface AdminTemplateSessionDefinitionDto {
  "code": string;
  "name": string;
  "startOffsetMinutes": number;
  "endOffsetMinutes": number;
  "locationText": string;
  "capacity"?: number | null;
  "checkInOpenOffsetMinutes": number;
  "checkInCloseOffsetMinutes": number;
  "checkOutOpenOffsetMinutes": number;
  "checkOutCloseOffsetMinutes": number;
  "preparationStartOffsetMinutes"?: number | null;
  "locationRequired"?: false;
  "radiusMeters"?: null | null;
  "lateGraceMinutes"?: number;
  "earlyLeaveThresholdMinutes"?: number;
  "sortOrder"?: number;
  "positions": AdminTemplatePositionDefinitionDto[];
}

export interface AdminTemplateTimePolicyPositionOverrideDto {
  "sessionCode": string;
  "selection": AdminActivityTimePolicySelectionValueDto;
  "positionCode": string;
}

export interface AdminTemplateTimePolicySelectionDto {
  "default": AdminActivityTimePolicySelectionValueDto;
  "sessionOverrides": AdminTemplateTimePolicySessionOverrideDto[];
  "positionOverrides": AdminTemplateTimePolicyPositionOverrideDto[];
}

export interface AdminTemplateTimePolicySessionOverrideDto {
  "sessionCode": string;
  "selection": AdminActivityTimePolicySelectionValueDto;
}

export interface AdminTimePolicyCommandResponseDto {
  "schemaVersion": 1;
  "operationCode": "create_policy" | "create_version" | "activate_version" | "retire_version";
  "policyId": string;
  "versionId": string | null;
  "definitionHash": string | null;
  "resultStatusCode": "draft" | "active" | "retired" | null;
  "createdAt": string;
}

export interface AdminTimePolicyResponseDto {
  "id": string;
  "code": string;
  "name": string;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminTimePolicyVersionResponseDto {
  "id": string;
  "policyId": string;
  "version": number;
  "schemaVersion": number;
  "evaluatorVersion": number;
  "definitionHash": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
  "statusCode": string;
  "activatedAt": string | null;
  "retiredAt": string | null;
  "createdAt": string;
  "updatedAt": string;
  "definition": TimePolicyDefinitionDto;
}

export interface AdminTimePolicyVersionSummaryDto {
  "id": string;
  "policyId": string;
  "version": number;
  "schemaVersion": number;
  "evaluatorVersion": number;
  "definitionHash": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
  "statusCode": string;
  "activatedAt": string | null;
  "retiredAt": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AdminUpdateActivityMetricDefinitionDto {
  "operationKey": string;
  "definition": AdminMetricDefinitionV1Dto;
  "expectedDefinitionHash": string;
}

export interface AdminUpdateActivityMetricSetDto {
  "operationKey": string;
  "definition": AdminMetricSetDefinitionV1Dto;
  "expectedDefinitionHash": string;
}

export interface AdminUpdateActivityTemplateVersionDto {
  "operationKey": string;
  "expectedDefinitionHash": string;
  "schemaVersion"?: 4 | 5;
  "definition": AdminActivityTemplateDefinitionV3Dto | AdminActivityTemplateDefinitionV4Dto | AdminActivityTemplateDefinitionV5Dto;
}

export interface AdminWithdrawMyActivityPublishReviewDto {
  "activityId": string;
}

export interface AnnouncementImportRequestDto {
  "organizations"?: ImportOrganizationRowDto[];
  "positions"?: ImportPositionRowDto[];
  "supervisions"?: ImportSupervisionRowDto[];
}

export interface AnnouncementImportResultDto {
  "organizations": ImportOrganizationRowResultDto[];
  "positions": ImportPositionRowResultDto[];
  "supervisions": ImportSupervisionRowResultDto[];
  "summary": ImportSummaryDto;
}

export interface ApproveActivityPublishReviewDto {
  "reviewNote"?: string;
  "requiresInsuranceConfirmed"?: boolean;
  "operationKey"?: string;
}

export interface ApproveRegistrationDto {
  "reviewNote"?: string;
}

export interface AssignLegacyActivityInitiatorDto {
  "memberId": string;
  "reason": string;
}

export interface AttachmentResponseDto {
  "id": string;
  "key": string;
  "originalName": string;
  "mime": string;
  "size": number;
  "uploadedBy": string;
  "uploadedAt": string;
  "ownerType": string;
  "ownerId": string;
  "description"?: Record<string, unknown> | null;
  "accessLevel"?: "PUBLIC" | "INTERNAL" | "SENSITIVE" | null;
  "tags": string[];
  "originalUploaderName"?: Record<string, unknown> | null;
  "expireAt"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "accessUrl"?: Record<string, unknown> | null;
}

export interface AuthzDecisionDto {
  "allow": boolean;
  "reason": "super_admin_pass" | "matched" | "no_permission" | "out_of_scope" | "out_of_supervised_scope" | "expired_grant" | "inactive_org" | "self_approval_forbidden" | "same_reviewer_forbidden" | "sensitive_denied" | "resource_not_found";
  "matchedGrant"?: MatchedGrantDto;
  "resource"?: ResolvedResourceDto;
}

export interface BatchCreateRoleBindingsDto {
  "items": CreateRoleBindingDto[];
}

export interface BatchCreateRoleBindingsResponseDto {
  "items": RoleBindingBatchItemResultDto[];
  "summary": RoleBindingBatchSummaryDto;
}

export interface BatchMarkThresholdDto {
  "cycleId"?: string;
  "thresholdCode": "patrol1" | "patrol2" | "training";
  "completed": boolean;
  "matches": BatchMarkThresholdMatchDto[];
}

export interface BatchMarkThresholdMatchDto {
  "tempNo"?: string;
  "phone"?: string;
  "realName"?: string;
}

export interface BatchMarkThresholdResultDto {
  "results": BatchMarkThresholdRowResultDto[];
  "total": number;
  "marked": number;
  "unmatched": number;
  "failed": number;
  "autoAdvanced": number;
}

export interface BatchMarkThresholdRowResultDto {
  "index": number;
  "status": string;
  "applicationId"?: Record<string, unknown> | null;
  "matchedBy"?: Record<string, unknown> | null;
  "unmatchedReason"?: Record<string, unknown> | null;
  "errorCode"?: Record<string, unknown> | null;
  "statusCode"?: Record<string, unknown> | null;
  "thresholdsComplete"?: Record<string, unknown> | null;
}

export interface BindMemberAccountDto {
  "userId": string;
}

export interface BulkGrantAccountItemDto {
  "memberId": string;
  "phone": string;
}

export interface BulkGrantAccountResultItemDto {
  "memberId": string;
  "status": "ok" | "blocked";
  "userId"?: Record<string, unknown> | null;
  "reason"?: Record<string, unknown> | null;
}

export interface BulkGrantMemberAccountsDto {
  "operationKey"?: string;
  "resume"?: boolean;
  "items": BulkGrantAccountItemDto[];
}

export interface BulkGrantMemberAccountsResponseDto {
  "items": BulkGrantAccountResultItemDto[];
  "summary": BulkGrantSummaryDto;
}

export interface BulkGrantSummaryDto {
  "total": number;
  "ok": number;
  "blocked": number;
}

export interface BulkReviewFailureDto {
  "id": string;
  "code": number;
  "message": string;
}

export interface BulkReviewRegistrationsDto {
  "ids": string[];
  "reviewNote"?: string;
}

export interface BulkReviewRegistrationsResponseDto {
  "succeeded": string[];
  "failed": BulkReviewFailureDto[];
}

export interface CancelActivityDto {
  "cancelReason"?: string;
}

export interface CancelRegistrationDto {
  "cancelReason"?: string;
}

export interface CertificateEvidenceUrlsResponseDto {
  "certificateId": string;
  "sourceCode": "ADMIN" | "RECRUITMENT";
  "urls": string[];
  "expiresAt"?: Record<string, unknown> | null;
}

export interface CertificateListItemDto {
  "id": string;
  "memberId": string;
  "standardId": string;
  "standardDisplay"?: (CertificateStandardDisplayDto | null);
  "sourceCode": "ADMIN" | "RECRUITMENT";
  "issuingOrg": string;
  "issuedAt": string;
  "expiredAt"?: Record<string, unknown> | null;
  "certStatusCode": string;
  "createdAt": string;
  "updatedAt": string;
}

export interface CertificateRecognitionIssuerInputDto {
  "name": string;
  "sortOrder"?: number;
}

export interface CertificateRecognitionIssuerResponseDto {
  "id": string;
  "name": string;
  "sortOrder": number;
}

export interface CertificateRecognitionPolicyListResponseDto {
  "items": CertificateRecognitionPolicyResponseDto[];
}

export interface CertificateRecognitionPolicyResponseDto {
  "id": string;
  "standardId": string;
  "version": number;
  "status": "DRAFT" | "ACTIVE" | "RETIRED";
  "issuerPolicy": "FIXED" | "ALLOWLIST" | "FREE_TEXT";
  "validityMode": "PERMANENT" | "FIXED_MONTHS" | "EXPLICIT_REQUIRED" | "EXPLICIT_OPTIONAL";
  "validityMonths"?: number | null;
  "certNumberMode": "REQUIRED" | "OPTIONAL" | "NONE";
  "activatedAt"?: Record<string, unknown> | null;
  "retiredAt"?: Record<string, unknown> | null;
  "issuers": CertificateRecognitionIssuerResponseDto[];
  "createdAt": string;
  "updatedAt": string;
}

export interface CertificateResponseDto {
  "id": string;
  "memberId": string;
  "issuingOrg": string;
  "certNumberMasked"?: string | null;
  "certNumberFull"?: string | null;
  "issuedAt": string;
  "expiredAt"?: Record<string, unknown> | null;
  "certStatusCode": string;
  "verifiedBy"?: Record<string, unknown> | null;
  "verifiedAt"?: Record<string, unknown> | null;
  "verifyNote"?: Record<string, unknown> | null;
  "evidenceAvailable": boolean;
  "standardId"?: string | null;
  "recognitionPolicyId"?: string | null;
  "recognitionIssuerId"?: string | null;
  "sourceCode"?: "ADMIN" | "RECRUITMENT" | null;
  "supersededByCertId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface CertificateStandardDisplayDto {
  "name": string;
  "categoryCode": string;
}

export interface CertificateStandardOptionIssuerDto {
  "id": string;
  "name": string;
}

export interface CertificateStandardOptionItemDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
  "levelCode"?: string | null;
  "isInternal": boolean;
  "currentlyRecognized": boolean;
  "currentPolicy"?: (CertificateStandardOptionPolicyDto | null);
}

export interface CertificateStandardOptionPolicyDto {
  "id": string;
  "version": number;
  "issuerPolicy": "FIXED" | "ALLOWLIST" | "FREE_TEXT";
  "validityMode": "PERMANENT" | "FIXED_MONTHS" | "EXPLICIT_REQUIRED" | "EXPLICIT_OPTIONAL";
  "validityMonths"?: number | null;
  "certNumberMode": "REQUIRED" | "OPTIONAL" | "NONE";
  "issuers": CertificateStandardOptionIssuerDto[];
}

export interface CertificateStandardOptionsResponseDto {
  "items": CertificateStandardOptionItemDto[];
}

export interface CertificateStandardResponseDto {
  "id": string;
  "code": string;
  "name": string;
  "description"?: string | null;
  "kind": "FAMILY" | "CREDENTIAL";
  "categoryCode": string;
  "levelCode"?: string | null;
  "parentId"?: string | null;
  "isInternal": boolean;
  "status": "DRAFT" | "ACTIVE" | "INACTIVE";
  "sortOrder": number;
  "activatedAt"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface CertificateWorkbenchItemDto {
  "id": string;
  "member": WorkbenchMemberSummaryDto;
  "standard": WorkbenchStandardSummaryDto;
  "issuingOrg": string;
  "certNumberMasked"?: string | null;
  "issuedAt": string;
  "expiredAt"?: Record<string, unknown> | null;
  "certStatusCode": "pending" | "verified" | "expired" | "rejected";
  "effectiveStatusCode": "pending" | "verified" | "expired" | "rejected";
  "sourceCode": "ADMIN" | "RECRUITMENT";
  "evidenceAvailable": boolean;
  "createdAt": string;
}

export interface CertificateWorkbenchStatsDto {
  "pending": number;
  "verified": number;
  "expired": number;
  "rejected": number;
  "expiringWithin60Days": number;
  "permanent": number;
}

export interface ClaimLegacyActivityDto {
  "ownerMemberId": string;
  "reason": string;
}

export interface ClaimStandardSummaryDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
  "levelCode"?: string | null;
}

export interface ContentAdminDetailDto {
  "id": string;
  "title": string;
  "summary"?: Record<string, unknown> | null;
  "body": string;
  "rawBody": string;
  "contentTypeCode": string;
  "statusCode": string;
  "visibilityCode": string;
  "visibleOrganizationIds": string[];
  "tags": string[];
  "coverImageUrl"?: string | null;
  "coverAttachmentId"?: Record<string, unknown> | null;
  "attachments": ContentAttachmentDto[];
  "pinned": boolean;
  "viewCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "authorUserId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface ContentAdminListItemDto {
  "id": string;
  "title": string;
  "summary"?: Record<string, unknown> | null;
  "contentTypeCode": string;
  "statusCode": string;
  "visibilityCode": string;
  "tags": string[];
  "coverImageUrl"?: string | null;
  "pinned": boolean;
  "viewCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "authorUserId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface ContentAttachmentConfirmDto {
  "uploadToken": string;
  "checksum"?: string;
  "etag"?: string;
}

export interface ContentAttachmentUploadUrlDto {
  "kind": "image" | "file";
  "originalName": string;
  "mime": string;
  "sizeBytes": number;
}

export interface CorrectMemberIdentityDto {
  "memberNo"?: string;
  "memberSinceDate"?: string;
  "memberOriginCode"?: string;
  "reason": string;
  "confirmMemberNoChange"?: boolean;
}

export interface CreateActivityCollaboratorDto {
  "memberId": string;
  "canManageRegistrations": boolean;
  "canManageAttendance": boolean;
  "reason"?: string;
}

export interface CreateActivityDto {
  "title": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationId": string;
  "initiatorMemberId"?: string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "locationSupplement"?: string;
  "description"?: string;
  "capacity"?: number | null;
  "genderRequirementCode"?: string;
  "gradeCodes"?: string[];
  "registrationDeadline"?: string | null;
  "registrationNotes"?: string;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultCheckInRadiusMeters"?: number | null;
  "defaultLocationRequired"?: boolean | null;
  "archiveWaitingDays"?: number;
  "registrationSchema"?: Record<string, unknown>;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
}

export interface CreateActivityPositionDto {
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder"?: number;
}

export interface CreateAttachmentDto {
  "key": string;
  "originalName": string;
  "mime": string;
  "size": number;
  "ownerType": string;
  "ownerId": string;
  "description"?: string;
  "accessLevel"?: "PUBLIC" | "INTERNAL" | "SENSITIVE";
  "tags"?: string[];
  "expireAt"?: string;
}

export interface CreateCertificateDto {
  "standardId": string;
  "recognitionIssuerId"?: string;
  "issuingOrg"?: string;
  "certNumber"?: string;
  "issuedAt": string;
  "expiredAt"?: string;
}

export interface CreateCertificateRecognitionPolicyDto {
  "issuerPolicy": "FIXED" | "ALLOWLIST" | "FREE_TEXT";
  "validityMode": "PERMANENT" | "FIXED_MONTHS" | "EXPLICIT_REQUIRED" | "EXPLICIT_OPTIONAL";
  "validityMonths"?: number;
  "certNumberMode": "REQUIRED" | "OPTIONAL" | "NONE";
  "issuers": CertificateRecognitionIssuerInputDto[];
}

export interface CreateCertificateStandardDto {
  "code": string;
  "name": string;
  "description"?: string | null;
  "kind": "FAMILY" | "CREDENTIAL";
  "categoryCode": string;
  "levelCode"?: string;
  "parentId"?: string;
  "isInternal"?: boolean;
  "sortOrder"?: number;
}

export interface CreateContentDto {
  "title": string;
  "summary"?: string;
  "body": string;
  "contentTypeCode": string;
  "visibilityCode": "public" | "member" | "formal_member" | "department" | "management";
  "visibleOrganizationIds"?: string[];
  "tags"?: string[];
  "pinned"?: boolean;
}

export interface CreateEmergencyContactDto {
  "contactName": string;
  "relationCode": string;
  "phonePrimary": string;
  "phoneBackup"?: string;
  "address"?: string;
  "priority"?: number;
}

export interface CreateMemberDto {
  "memberNo": string;
  "realName": string;
  "nickname"?: string;
  "memberSinceDate": string;
  "memberOriginCode": string;
  "gradeCode"?: string;
}

export interface CreateMemberProfileDto {
  "writeProtocol": "profile-v2";
  "genderCode"?: string | null;
  "birthDate"?: string | null;
  "documentTypeCode"?: string | null;
  "documentNumber"?: string | null;
  "mobile"?: string | null;
  "email"?: string | null;
  "privacyConsentSigned"?: boolean | null;
  "ethnicityCode"?: string | null;
  "politicalStatusCode"?: string | null;
  "isVeteran"?: boolean | null;
  "maritalStatusCode"?: string | null;
  "educationCode"?: string | null;
  "major"?: string | null;
  "workNatureCode"?: string | null;
  "residenceArea"?: string | null;
  "workArea"?: string | null;
  "landline"?: string | null;
  "qq"?: string | null;
  "wechat"?: string | null;
  "heightCm"?: number | null;
  "weightKg"?: number | null;
  "bloodTypeCode"?: string | null;
  "eyesight"?: string | null;
  "medicalNotes"?: MedicalNoteItemDto[] | null;
  "hasVehicle"?: boolean | null;
  "vehicleType"?: string | null;
  "exerciseFrequencyCode"?: string | null;
  "exerciseSportCode"?: string | null;
  "exerciseMethods"?: string[] | null;
  "firstAidKnowledgeCode"?: string | null;
  "firstAidSkills"?: string[] | null;
  "otherSkills"?: string | null;
  "noCriminalRecordSigned"?: boolean | null;
  "privacyConsentSignedAt"?: string | null;
  "volunteerNo"?: string | null;
}

export interface CreateMembershipDto {
  "organizationId": string;
  "membershipType": "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT";
  "reason"?: string;
}

export interface CreateNotificationDto {
  "title": string;
  "body": string;
  "notificationTypeCode": string;
  "visibilityCode": "member" | "formal_member" | "department" | "management";
  "visibleOrganizationIds"?: string[];
  "pinned"?: boolean;
  "channels"?: ("in-app" | "wechat" | "wecom" | "sms")[];
}

export interface CreateOrganizationDto {
  "name": string;
  "code"?: string;
  "parentId"?: string;
  "nodeTypeCode": string;
  "sortOrder"?: number;
  "establishmentStatusCode"?: "formal" | "provisional";
  "groupFunctionCode"?: string;
}

export interface CreatePositionAssignmentDto {
  "positionId": string;
  "memberId": string;
  "startedAt": string;
  "endedAt"?: string;
  "isConcurrent"?: boolean;
  "appointmentSource"?: string;
  "note"?: string;
}

export interface CreatePositionDto {
  "code": string;
  "name": string;
  "categoryCode": "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL";
  "applicableOrganizationId"?: string;
  "rank"?: number;
  "isLeadership"?: boolean;
  "allowMultiple"?: boolean;
  "allowConcurrent"?: boolean;
  "sortOrder"?: number;
  "status"?: "ACTIVE" | "INACTIVE";
  "description"?: string;
}

export interface CreatePositionRuleDto {
  "nodeTypeCode": string;
  "positionId": string;
  "required"?: boolean;
  "minCount"?: number | null;
  "maxCount"?: number | null;
  "requireMembership"?: boolean;
  "allowConcurrent"?: boolean;
  "status"?: "ACTIVE" | "INACTIVE";
}

export interface CreateRecruitmentCycleDto {
  "year": number;
  "name": string;
  "capacity"?: number;
}

export interface CreateRegistrationDto {
  "memberId": string;
  "activityPositionId"?: string;
  "extras"?: Record<string, unknown>;
}

export interface CreateRoleBindingDto {
  "principalType": "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM";
  "principalId"?: string;
  "roleId": string;
  "scopeType": "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF";
  "scopeOrgId"?: string;
  "scopeActivityId"?: string;
  "scopeResourceType"?: string;
  "scopeResourceId"?: string;
  "startedAt"?: string;
  "endedAt"?: string;
  "note"?: string;
}

export interface CreateSupervisionAssignmentDto {
  "supervisorMemberId": string;
  "organizationId": string;
  "scopeMode"?: "EXACT" | "TREE";
  "startedAt": string;
  "endedAt"?: string;
  "note"?: string;
}

export interface CreateTeamInsurancePolicyDto {
  "insurerName": string;
  "policyNumber": string;
  "coverageStart": string;
  "coverageEnd": string;
  "note"?: string;
}

export interface CreateTeamJoinCycleDto {
  "year": number;
  "name": string;
  "requiresInsurance"?: boolean;
  "openOrganizationIds"?: string[] | null;
  "maxTargetOrgs"?: number | null;
}

export interface CreateUserDto {
  "username": string;
  "email"?: string;
  "password": string;
  "nickname"?: string;
  "avatarKey"?: string;
  "role"?: "SUPER_ADMIN" | "ADMIN" | "USER";
}

export interface DashboardActivitiesSummaryDto {
  "published": number;
  "pendingCompletion": number;
}

export interface DashboardActivityPublishReviewsSummaryDto {
  "pending": number;
}

export interface DashboardRegistrationsSummaryDto {
  "pending": number;
  "waitlisted": number;
}

export interface DashboardSummaryResponseDto {
  "registrations"?: DashboardRegistrationsSummaryDto;
  "activityPublishReviews"?: DashboardActivityPublishReviewsSummaryDto;
  "activities"?: DashboardActivitiesSummaryDto;
}

export interface DurationHistogramDto {
  "under2Hours": number;
  "from2To4Hours": number;
  "from4To8Hours": number;
  "atLeast8Hours": number;
}

export interface EmergencyContactInputDto {
  "name": string;
  "relation": string;
  "phone": string;
}

export interface EmergencyContactResponseDto {
  "id": string;
  "memberId": string;
  "contactName": string;
  "relationCode": string;
  "phonePrimary": string;
  "phoneBackup"?: Record<string, unknown> | null;
  "address"?: Record<string, unknown> | null;
  "priority": number;
  "createdAt": string;
  "updatedAt": string;
}

export interface EvaluateRecruitmentApplicationDto {
  "approved": boolean;
  "note"?: string;
}

export interface EvaluateTeamJoinApplicationDto {
  "expectedUpdatedAt"?: string;
  "approved": boolean;
  "note"?: string;
  "evaluationExtendedUntil"?: string;
}

export interface ExplainAuthzBatchDto {
  "items": ExplainBatchItemDto[];
}

export interface ExplainAuthzBatchResponseDto {
  "items": ExplainBatchResultItemDto[];
}

export interface ExplainAuthzDto {
  "userId": string;
  "action": string;
  "resourceRef"?: ExplainResourceRefDto;
}

export interface ExplainAuthzResponseDto {
  "targetUser": ExplainTargetUserDto;
  "decision": AuthzDecisionDto;
}

export interface ExplainBatchItemDto {
  "userId": string;
  "action": string;
  "resourceRef"?: ExplainResourceRefDto;
}

export interface ExplainBatchResultItemDto {
  "userId": string;
  "action": string;
  "resourceRef"?: ExplainResourceRefDto;
  "decision": AuthzDecisionDto;
}

export interface ExplainResourceRefDto {
  "type": "organization" | "activity" | "activity_publish_review" | "attendance_settlement_version" | "activity_registration" | "member" | "member_profile" | "certificate" | "team_join_application" | "recruitment_application" | "notification" | "attachment";
  "id": string;
}

export interface ExplainTargetUserDto {
  "id": string;
  "username": string;
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
  "status": "ACTIVE" | "DISABLED";
  "memberId"?: Record<string, unknown> | null;
}

export interface ExportRecruitmentApplicationsDto {
  "cycleId"?: string;
  "filter"?: "all" | "manual" | "verified" | "threshold-incomplete" | "pending-evaluation" | "publicity" | "promoted" | "rejected" | "withdrawn";
}

export interface GateStatusDto {
  "code": string;
  "professional": boolean;
  "marked": boolean;
  "passed"?: Record<string, unknown> | null;
  "satisfied": boolean;
  "completionDate"?: Record<string, unknown> | null;
  "extendedUntil"?: Record<string, unknown> | null;
}

export interface GenerateUploadUrlDto {
  "ownerType": string;
  "ownerId": string;
  "originalName": string;
  "mime": string;
  "sizeBytes": number;
}

export interface GrantAccountReviewDto {
  "memberId": string;
  "phone": string;
  "operationKey": string;
}

export interface GrantAccountReviewResultDto {
  "status": "processing" | "granted" | "changed" | "occupied" | "blocked" | "not_applied" | "manual";
  "userId": string | null;
  "matched": boolean;
  "markedVerified": boolean | null;
  "occupied": boolean | null;
  "isolated": boolean | null;
  "active": boolean | null;
  "canResume": boolean;
}

export interface GrantMemberAccountDto {
  "phone": string;
}

export interface GrantMemberAccountResponseDto {
  "userId": string;
  "username": string;
  "phone": string;
  "phoneVerifiedAt": string;
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
  "memberId": string;
}

export interface GroupRosterMemberDto {
  "memberNo": string;
  "realName": string;
  "gradeLabel": string | null;
  "departmentName": string | null;
  "groupName": string;
}

export interface GroupRosterOptionDto {
  "groupId": string;
  "groupName": string;
  "departmentName": string;
}

export interface IdCardImageUrlResponseDto {
  "url": string;
  "expiresAt": string;
  "cropImageUrl"?: Record<string, unknown> | null;
  "portraitImageUrl"?: Record<string, unknown> | null;
}

export interface ImportOrganizationRowDto {
  "code"?: string;
  "parentCode"?: string;
  "name"?: string;
  "establishmentStatusCode"?: "formal" | "provisional";
  "groupFunctionCode"?: string;
  "sortOrder"?: number;
}

export interface ImportOrganizationRowResultDto {
  "row": ImportOrganizationRowDto;
  "status": "ok" | "blocked" | "already-exists" | "needs-manual";
  "reasons": ImportRowIssueDto[];
  "organizationId"?: Record<string, unknown> | null;
}

export interface ImportPositionRowDto {
  "memberNo"?: string;
  "realName"?: string;
  "orgCode"?: string;
  "positionCode"?: string;
  "startedAt"?: string;
  "endedAt"?: string;
  "isConcurrent"?: boolean;
  "note"?: string;
  "appointmentSource"?: string;
}

export interface ImportPositionRowResultDto {
  "row": ImportPositionRowDto;
  "status": "ok" | "blocked" | "already-exists" | "needs-manual";
  "reasons": ImportRowIssueDto[];
  "suggestedMemberNo"?: Record<string, unknown> | null;
  "positionAssignmentId"?: Record<string, unknown> | null;
}

export interface ImportRowIssueDto {
  "bizCode"?: Record<string, unknown> | null;
  "message": string;
}

export interface ImportSummaryDto {
  "total": number;
  "ok": number;
  "blocked": number;
  "alreadyExists": number;
  "needsManual": number;
}

export interface ImportSupervisionRowDto {
  "supervisorMemberNo"?: string;
  "realName"?: string;
  "orgCode"?: string;
  "scopeMode"?: "EXACT" | "TREE";
  "startedAt"?: string;
  "endedAt"?: string;
  "note"?: string;
}

export interface ImportSupervisionRowResultDto {
  "row": ImportSupervisionRowDto;
  "status": "ok" | "blocked" | "already-exists" | "needs-manual";
  "reasons": ImportRowIssueDto[];
  "suggestedMemberNo"?: Record<string, unknown> | null;
  "supervisionAssignmentId"?: Record<string, unknown> | null;
}

export interface JoinTeamJoinApplicationDto {
  "expectedUpdatedAt"?: string;
  "organizationId": string;
}

export interface MarkGateDto {
  "gateCode": "fitness" | "first-aid-training" | "military" | "psych" | "interview" | "dept-assessment" | "entry-exam" | "intermediate-outdoor" | "team-water" | "team-urban" | "team-mountain" | "team-high";
  "passed": boolean;
  "completionDate": string;
  "extendedUntil"?: string;
}

export interface MarkThresholdDto {
  "thresholdCode": "patrol1" | "patrol2" | "training";
  "completed": boolean;
}

export interface MatchedGrantDto {
  "source": "super_admin" | "role_binding" | "position" | "supervision";
  "bindingId"?: string;
  "positionAssignmentId"?: string;
  "supervisionAssignmentId"?: string;
  "roleCode"?: string;
  "scopeType": "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF";
  "scopeId"?: string;
}

export interface MedicalNoteItemDto {
  "categoryCode": string;
  "note"?: string;
}

export interface MemberAudienceTagDto {
  "code": string;
  "label": string;
  "status": "ACTIVE" | "INACTIVE";
  "sortOrder": number;
}

export interface MemberAudienceTagsResponseDto {
  "memberId": string;
  "tags": MemberAudienceTagDto[];
}

export interface MemberContributionSummaryDto {
  "memberId": string;
  "contributionPoints": string;
  "ledgerTotals": MemberParticipationLedgerTotalsDto;
}

export interface MemberInsuranceAdminResponseDto {
  "id": string;
  "memberId": string;
  "insurerName": string;
  "policyNumber": string;
  "coverageStart"?: Record<string, unknown> | null;
  "coverageEnd": string;
  "createdAt": string;
  "updatedAt": string;
  "reviewStatusCode": string;
  "version": number;
  "reviewedAt"?: Record<string, unknown> | null;
}

export interface MemberInsuranceOverviewResponseDto {
  "memberId": string;
  "asOfDate": string;
  "summary": MemberInsuranceOverviewSummaryDto;
  "selfPurchased": MemberInsuranceOverviewSelfItemDto[];
  "teamProvided": MemberInsuranceOverviewTeamItemDto[];
}

export interface MemberInsuranceOverviewSelfItemDto {
  "id": string;
  "insurerName": string;
  "policyNumber": string;
  "coverageStart"?: string | null;
  "coverageEnd": string;
  "reviewStatusCode": string;
  "version": number;
  "reviewedAt"?: string | null;
  "createdAt": string;
  "updatedAt": string;
  "dateStatus": "upcoming" | "active" | "expired";
}

export interface MemberInsuranceOverviewSummaryDto {
  "dateActiveSelfPurchasedCount": number;
  "confirmedActiveSelfPurchasedCount": number;
  "dateActiveTeamProvidedCount": number;
  "hasConfirmedCoverage": boolean;
  "confirmedCoverageThrough"?: string | null;
}

export interface MemberInsuranceOverviewTeamItemDto {
  "coverageId": string;
  "policyId": string;
  "insurerName": string;
  "coverageStart": string;
  "coverageEnd": string;
  "coverageAddedAt": string;
  "dateStatus": "upcoming" | "active" | "expired";
}

export interface MemberInsuranceWorkbenchItemDto {
  "id": string;
  "member": MemberInsuranceWorkbenchMemberDto;
  "insurerName": string;
  "policyNumberMasked"?: Record<string, unknown> | null;
  "coverageStart"?: Record<string, unknown> | null;
  "coverageEnd": string;
  "reviewStatusCode": string;
  "version": number;
  "reviewedAt"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface MemberInsuranceWorkbenchMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname"?: Record<string, unknown> | null;
  "label": string;
}

export interface MemberOffboardActivityClosureDto {
  "status": string;
}

export interface MemberOffboardActivityImpactItemDto {
  "activityId": string;
  "title": string;
  "statusCode": string;
  "closure": MemberOffboardActivityClosureDto;
  "responsibilityType": "initiator" | "owner" | "collaborator";
}

export interface MemberOffboardImpactResponseDto {
  "draftInitiatedActivities": MemberOffboardActivityImpactItemDto[];
  "activeOwnerActivities": MemberOffboardActivityImpactItemDto[];
  "activeCollaboratorActivities": MemberOffboardActivityImpactItemDto[];
  "futureRegistrations": MemberOffboardRegistrationImpactItemDto[];
  "historicalRegistrationsWithEvidence": MemberOffboardRegistrationImpactItemDto[];
  "canOffboard": boolean;
  "blockingReasons": ("draft-initiator-handoff-required" | "active-owner-handoff-required" | "registration-cleanup-required")[];
}

export interface MemberOffboardRegistrationImpactItemDto {
  "activityId": string;
  "title": string;
  "statusCode": string;
  "closure": MemberOffboardActivityClosureDto;
  "registrationId": string;
  "registrationStatus": "pending" | "waitlisted" | "pass";
  "hasParticipationEvidence": boolean;
}

export interface MemberOffboardResponseDto {
  "member": MemberResponseDto;
  "memberDeactivated": boolean;
  "membershipsEnded": number;
  "accountDisabled": boolean;
  "refreshTokensRevoked": number;
  "linkedUserId"?: Record<string, unknown> | null;
  "residualActivePositionAssignments": number;
  "residualActiveSupervisions": number;
}

export interface MemberOfficialPortraitDto {
  "id": string;
  "memberId": string;
  "version": number;
  "status": "ACTIVE" | "SUPERSEDED" | "VOIDED";
  "specVersion": string;
  "source": "ADMIN_UPLOAD" | "LEGACY_IMPORT";
  "capturedAt": string | null;
  "activatedAt": string;
  "endedAt": string | null;
  "endReason": string | null;
  "attachmentId": string | null;
  "accessUrl": string | null;
  "accessUrlExpiresAt": string | null;
}

export interface MemberOptionItemDto {
  "id": string;
  "label": string;
  "memberNo": string;
  "gradeCode"?: Record<string, unknown> | null;
}

export interface MemberOptionsResponseDto {
  "items": MemberOptionItemDto[];
}

export interface MemberParticipationLedgerTotalsDto {
  "committedServiceHours": string;
  "committedContributionPoints": string;
  "inFlightServiceHours": string;
  "inFlightContributionPoints": string;
}

export interface MemberParticipationSummaryDto {
  "memberId": string;
  "totalServiceHours": string;
  "activityCount": number;
  "recordCount": number;
  "contributionPoints": string;
  "ledgerTotals": MemberParticipationLedgerTotalsDto;
}

export interface MemberPhoneChallengeResponseDto {
  "expiresInSeconds": number;
}

export interface MemberPhoneChangeDto {
  "memberNo": string;
  "expectedVersion": string;
  "stepUpToken": string;
  "operationKey": string;
  "phone": string;
  "reason": "NORMAL" | "LOST" | "SUSPECTED";
  "identityCheck": "ORIGINAL_DOCUMENT" | "TEAM_ID_AND_WITNESS";
  "accessReviewed": boolean;
}

export interface MemberPhoneIsolationDto {
  "memberNo": string;
  "expectedVersion": string;
  "stepUpToken": string;
}

export interface MemberPhoneReviewDto {
  "operationKey"?: string;
}

export interface MemberPhoneReviewResponseDto {
  "userId": string;
  "memberNo": string;
  "realName": string;
  "maskedPhone": string;
  "disabled": boolean;
  "isolated": boolean;
  "isolationVersion": string | null;
  "wechatBound": boolean;
  "wecomBound": boolean;
  "wechatMasked": string | null;
  "wecomMasked": string | null;
  "wecomBoundAt": string | null;
  "roleNames": string[];
  "expectedVersion": string;
  "verification": "NONE" | "PENDING" | "VERIFIED" | "INVALID" | "APPLIED";
}

export interface MemberProfileResponseDto {
  "id": string;
  "memberId": string;
  "revision": number;
  "sensitiveMasked": boolean;
  "genderCode": string | null;
  "birthDate": string | null;
  "documentTypeCode": string | null;
  "documentNumber": string | null;
  "ethnicityCode"?: string | null;
  "politicalStatusCode"?: string | null;
  "isVeteran"?: boolean | null;
  "maritalStatusCode"?: string | null;
  "educationCode"?: string | null;
  "major"?: string | null;
  "workNatureCode"?: string | null;
  "residenceArea"?: string | null;
  "workArea"?: string | null;
  "mobile": string | null;
  "landline"?: string | null;
  "email"?: string | null;
  "qq"?: string | null;
  "wechat"?: string | null;
  "heightCm"?: number | null;
  "weightKg"?: number | null;
  "bloodTypeCode"?: string | null;
  "eyesight"?: string | null;
  "medicalNotes"?: MedicalNoteItemDto[] | null;
  "hasVehicle"?: boolean | null;
  "vehicleType"?: string | null;
  "exerciseFrequencyCode"?: string | null;
  "exerciseSportCode"?: string | null;
  "exerciseMethods": string[];
  "firstAidKnowledgeCode"?: string | null;
  "firstAidSkills": string[];
  "otherSkills"?: string | null;
  "noCriminalRecordSigned"?: boolean | null;
  "privacyConsentSigned": boolean | null;
  "privacyConsentSignedAt"?: string | null;
  "volunteerNo"?: string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface MemberResponseDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname"?: Record<string, unknown> | null;
  "label": string;
  "memberSinceDate": string;
  "memberOriginCode": string;
  "gradeCode"?: Record<string, unknown> | null;
  "status": "ACTIVE" | "INACTIVE";
  "hasAccount": boolean;
  "accountStatus"?: "ACTIVE" | "DISABLED" | null;
  "userId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "officialPortraitId": string | null;
  "hasOfficialPortrait": boolean;
}

export interface MembershipConflictItemDto {
  "type": "multiple_active_primary" | "dangling_member" | "dangling_organization" | "inactive_organization";
  "memberId"?: Record<string, unknown> | null;
  "organizationId"?: Record<string, unknown> | null;
  "membershipIds": string[];
}

export interface MembershipConflictsResponseDto {
  "items": MembershipConflictItemDto[];
  "total": number;
}

export interface MembershipExpandedMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: Record<string, unknown> | null;
}

export interface MembershipExpandedOrganizationDto {
  "id": string;
  "name": string;
  "code"?: Record<string, unknown> | null;
  "nodeTypeCode": string;
}

export interface MembershipResponseDto {
  "id": string;
  "memberId": string;
  "organizationId": string;
  "membershipType": "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT";
  "status": "ACTIVE" | "ENDED" | "SUSPENDED";
  "startedAt": string;
  "endedAt"?: Record<string, unknown> | null;
  "reason"?: Record<string, unknown> | null;
  "createdByUserId"?: Record<string, unknown> | null;
  "endedByUserId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "member"?: MembershipExpandedMemberDto;
  "organization"?: MembershipExpandedOrganizationDto;
}

export interface MoveOrganizationDto {
  "parentId": string;
}

export interface NotificationAdminDetailDto {
  "id": string;
  "title": string;
  "body": string;
  "notificationTypeCode": string;
  "statusCode": string;
  "visibilityCode": string;
  "visibleOrganizationIds": string[];
  "audienceType": string;
  "sourceType": string;
  "channels": string[];
  "pinned": boolean;
  "readCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "authorUserId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface NotificationAdminListItemDto {
  "id": string;
  "title": string;
  "notificationTypeCode": string;
  "statusCode": string;
  "visibilityCode": string;
  "audienceType": string;
  "sourceType": string;
  "channels": string[];
  "pinned": boolean;
  "readCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "authorUserId"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface NotificationSmsSendResultDto {
  "confirmed": boolean;
  "recipientCount": number;
  "sent": number;
  "failed": number;
  "skipped": number;
}

export interface NotificationWecomReplayItemDto {
  "memberId": string | null;
  "outcome": "enqueued" | "already-sent" | "active-attempt-exists" | "notification-not-found" | "notification-deleted" | "notification-not-published" | "not-system-directed" | "channel-not-declared" | "never-attempted" | "last-attempt-not-replayable";
  "newIntentId"?: string;
  "newEventKey"?: string;
}

export interface NotificationWecomReplayResultDto {
  "replayed": number;
  "skipped": number;
  "results": NotificationWecomReplayItemDto[];
}

export interface OrganizationOptionItemDto {
  "id": string;
  "label": string;
  "code"?: string | null;
  "nodeTypeCode": string;
  "parentId"?: string | null;
}

export interface OrganizationOptionsResponseDto {
  "items": OrganizationOptionItemDto[];
}

export interface OrganizationReadDto {
  "id": string;
  "name": string;
  "code"?: string | null;
  "parentId"?: string | null;
  "nodeTypeCode": string;
  "sortOrder": number;
  "status": "ACTIVE" | "INACTIVE";
  "createdAt": string;
  "updatedAt": string;
  "establishmentStatusCode": string | null;
}

export interface OrganizationResponseDto {
  "id": string;
  "name": string;
  "code"?: string | null;
  "parentId"?: string | null;
  "nodeTypeCode": string;
  "sortOrder": number;
  "status": "ACTIVE" | "INACTIVE";
  "createdAt": string;
  "updatedAt": string;
}

export interface OrganizationSupervisorDto {
  "coverage": "DIRECT" | "INHERITED";
  "supervisionAssignment": SupervisionAssignmentResponseDto;
}

export interface OrganizationTreeNodeDto {
  "id": string;
  "name": string;
  "code"?: string | null;
  "parentId"?: string | null;
  "nodeTypeCode": string;
  "sortOrder": number;
  "status": "ACTIVE" | "INACTIVE";
  "createdAt": string;
  "updatedAt": string;
  "establishmentStatusCode": string | null;
  "children": OrganizationTreeNodeDto[];
}

export interface OrganizationTreeOptionItemDto {
  "id": string;
  "label": string;
  "code"?: string | null;
  "children": OrganizationTreeOptionItemDto[];
}

export interface OrganizationTreeWithSummaryNodeDto {
  "id": string;
  "name": string;
  "code"?: string | null;
  "nodeTypeCode": string;
  "status": "ACTIVE" | "INACTIVE";
  "establishmentStatusCode": string | null;
  "directMembershipCount": number;
  "subtreeMembershipCount": number;
  "children": OrganizationTreeWithSummaryNodeDto[];
}

export interface ParticipationOverviewMonthDto {
  "month": string;
  "activityCount": number;
  "completedActivityCount": number;
  "participationCount": number;
  "totalServiceHours": string;
  "averageAttendanceRate": number;
  "noShowRate": number;
  "durationHistogram": DurationHistogramDto;
}

export interface ParticipationOverviewResponseDto {
  "months": ParticipationOverviewMonthDto[];
}

export interface PositionAssignmentExpandedMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: Record<string, unknown> | null;
}

export interface PositionAssignmentExpandedOrganizationDto {
  "id": string;
  "name": string;
  "code"?: Record<string, unknown> | null;
  "nodeTypeCode": string;
}

export interface PositionAssignmentExpandedPositionDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL";
}

export interface PositionAssignmentPreviewResponseDto {
  "valid": boolean;
  "violations": PositionAssignmentViolationDto[];
}

export interface PositionAssignmentResponseDto {
  "id": string;
  "organizationId": string;
  "positionId": string;
  "memberId": string;
  "status": "ACTIVE" | "ENDED" | "REVOKED";
  "startedAt": string;
  "endedAt"?: Record<string, unknown> | null;
  "appointedByUserId"?: Record<string, unknown> | null;
  "revokedByUserId"?: Record<string, unknown> | null;
  "appointmentSource"?: Record<string, unknown> | null;
  "isConcurrent": boolean;
  "note"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "member"?: PositionAssignmentExpandedMemberDto;
  "position"?: PositionAssignmentExpandedPositionDto;
  "organization"?: PositionAssignmentExpandedOrganizationDto;
}

export interface PositionAssignmentViolationDto {
  "bizCode": number;
  "message": string;
}

export interface PositionOptionItemDto {
  "id": string;
  "label": string;
  "categoryCode": "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL";
  "applicableOrganizationId": string | null;
}

export interface PositionOptionsResponseDto {
  "items": PositionOptionItemDto[];
}

export interface PositionResponseDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL";
  "applicableOrganizationId": string | null;
  "rank": number;
  "isLeadership": boolean;
  "allowMultiple": boolean;
  "allowConcurrent": boolean;
  "sortOrder": number;
  "status": "ACTIVE" | "INACTIVE";
  "description"?: string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface PositionRuleResponseDto {
  "id": string;
  "nodeTypeCode": string;
  "positionId": string;
  "required": boolean;
  "minCount"?: number | null;
  "maxCount"?: number | null;
  "requireMembership": boolean;
  "allowConcurrent": boolean;
  "status": "ACTIVE" | "INACTIVE";
  "createdAt": string;
  "updatedAt": string;
}

export interface PreviewPositionAssignmentDto {
  "organizationId": string;
  "positionId": string;
  "memberId": string;
  "startedAt": string;
  "endedAt"?: string;
  "isConcurrent"?: boolean;
  "appointmentSource"?: string;
  "note"?: string;
}

export interface PromotePrecheckResultDto {
  "cycleId": string;
  "cycleYear": number;
  "rows": PromotePrecheckRowDto[];
  "promotableCount": number;
  "skipCount": number;
  "total": number;
}

export interface PromotePrecheckRowDto {
  "applicationId": string;
  "realName"?: Record<string, unknown> | null;
  "willIssue": boolean;
  "skipReason"?: Record<string, unknown> | null;
  "proposedMemberNo"?: Record<string, unknown> | null;
  "isNonMainlandDocument": boolean;
  "documentTypeCode": string;
  "missingOpenid": boolean;
  "openidAlreadyBound": boolean;
  "duplicateOpenidInBatch": boolean;
  "phoneAlreadyBound": boolean;
  "duplicatePhoneInBatch": boolean;
  "missingPhone": boolean;
  "missingBirthDate": boolean;
  "missingGender": boolean;
}

export interface PromoteResultDto {
  "cycleId": string;
  "promotedCount": number;
  "skippedCount": number;
  "promoted": PromotedItemDto[];
  "skipped": PromoteSkippedItemDto[];
}

export interface PromoteSingleResultDto {
  "applicationId": string;
  "memberId": string;
  "memberNo": string;
  "realName"?: Record<string, unknown> | null;
  "loginChannel": "wechat" | "phone";
}

export interface PromoteSkippedItemDto {
  "applicationId": string;
  "realName"?: Record<string, unknown> | null;
  "reason": string;
}

export interface PromotedItemDto {
  "applicationId": string;
  "memberId": string;
  "memberNo": string;
  "realName"?: Record<string, unknown> | null;
}

export interface PublicityListItemDto {
  "applicationId": string;
  "realName"?: Record<string, unknown> | null;
  "proposedMemberNo"?: Record<string, unknown> | null;
  "isNonMainlandDocument": boolean;
  "needsManualBuild": boolean;
}

export interface PublicityListResponseDto {
  "cycleId": string;
  "cycleYear": number;
  "items": PublicityListItemDto[];
  "promotableCount": number;
  "manualBuildCount": number;
}

export interface PublishActivityDto {
  "requiresInsuranceConfirmed"?: boolean;
}

export interface PublishActivityWithAudienceTagsDto {
  "requiresInsuranceConfirmed"?: boolean;
  "audienceTagCodes": string[];
  "audienceOrganizationIds"?: string[];
}

export interface QualificationFlagResponseDto {
  "memberId": string;
  "criterionType": "category" | "standard";
  "criterionCode": string;
  "qualified": boolean;
  "matchedCertificateId"?: string | null;
  "expiredAt"?: string | null;
}

export interface RecruitmentApplicationAdminDto {
  "id": string;
  "cycleId": string;
  "statusCode": string;
  "tempNo"?: Record<string, unknown> | null;
  "realName"?: Record<string, unknown> | null;
  "idCardNumber"?: Record<string, unknown> | null;
  "phone"?: Record<string, unknown> | null;
  "documentTypeCode": string;
  "isNonMainlandDocument": boolean;
  "genderCode"?: Record<string, unknown> | null;
  "ageGroup"?: Record<string, unknown> | null;
  "cityDistrict"?: Record<string, unknown> | null;
  "verifyOutcome"?: Record<string, unknown> | null;
  "riskLevel"?: Record<string, unknown> | null;
  "manualReviewReason"?: Record<string, unknown> | null;
  "eliminationStage"?: Record<string, unknown> | null;
  "hasIdCardImage": boolean;
  "ocrAddress"?: Record<string, unknown> | null;
  "ocrNation"?: Record<string, unknown> | null;
  "ocrAuthority"?: Record<string, unknown> | null;
  "ocrValidDate"?: Record<string, unknown> | null;
  "hasIdCardCropImage": boolean;
  "hasIdCardPortraitImage": boolean;
  "thresholdMarks"?: Record<string, unknown> | null;
  "thresholdsComplete": boolean;
  "reviewNote"?: string | null;
  "evaluationNote"?: Record<string, unknown> | null;
  "promotedMemberId"?: Record<string, unknown> | null;
  "needsManualBuild": boolean;
  "createdAt": string;
}

export interface RecruitmentCertificateClaimAdminDto {
  "id": string;
  "applicationId": string;
  "version": number;
  "status": "SUBMITTED" | "NEEDS_INFO" | "APPROVED" | "REJECTED" | "PROMOTED" | "WITHDRAWN";
  "categoryHintCode": string;
  "rawCertificateName"?: string | null;
  "suggestedStandard"?: (ClaimStandardSummaryDto | null);
  "standard"?: (ClaimStandardSummaryDto | null);
  "recognitionPolicyId"?: string | null;
  "recognitionIssuerId"?: string | null;
  "issuingOrg"?: string | null;
  "certNumberMasked"?: string | null;
  "certNumberFull"?: string | null;
  "issuedAt"?: Record<string, unknown> | null;
  "expiredAt"?: Record<string, unknown> | null;
  "imageCount": number;
  "reviewedByUserId"?: string | null;
  "reviewedAt"?: Record<string, unknown> | null;
  "reviewNote"?: string | null;
  "promotedAt"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface RecruitmentCertificateClaimImageUrlsResponseDto {
  "claimId": string;
  "urls": string[];
  "expiresAt": string;
}

export interface RecruitmentCertificateClaimListResponseDto {
  "items": RecruitmentCertificateClaimAdminDto[];
}

export interface RecruitmentCycleResponseDto {
  "id": string;
  "year": number;
  "name": string;
  "statusCode": string;
  "capacity"?: Record<string, unknown> | null;
  "issuedCount": number;
  "meetingInfo"?: Record<string, unknown> | null;
  "qqGroup"?: Record<string, unknown> | null;
  "notifyTemplate"?: Record<string, unknown> | null;
  "openedAt"?: Record<string, unknown> | null;
  "closedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface RecruitmentCycleStatsDto {
  "cycleId": string;
  "cycleYear": number;
  "today": RecruitmentStatsTodayDto;
  "pending": RecruitmentStatsPendingDto;
  "threshold": RecruitmentStatsThresholdDto;
  "evaluation": RecruitmentStatsEvaluationDto;
  "issuance": RecruitmentStatsIssuanceDto;
  "withdrawnCount": number;
}

export interface RecruitmentStatsEvaluationDto {
  "pending": number;
  "passed": number;
  "eliminated": number;
}

export interface RecruitmentStatsIssuanceDto {
  "inPublicity": number;
  "oneClickIssuable": number;
  "needManualBuild": number;
  "promoted": number;
}

export interface RecruitmentStatsPendingDto {
  "manualTotal": number;
  "manualNormal": number;
  "manualHigh": number;
  "manualSystem": number;
  "pendingEvaluation": number;
  "pendingIssuance": number;
}

export interface RecruitmentStatsThresholdDto {
  "tracking": number;
  "byThreshold": RecruitmentStatsThresholdItemDto[];
}

export interface RecruitmentStatsThresholdItemDto {
  "code": string;
  "name": string;
  "completedCount": number;
}

export interface RecruitmentStatsTodayDto {
  "newApplications": number;
  "tempNoIssued": number;
  "manualProcessed": number;
}

export interface RegistrationSessionApproveDto {
  "participationIdentityId": string;
  "expectedIdentityRevision": number;
  "operationKey": string;
  "reviewNote"?: string;
}

export interface RegistrationSessionRejectDto {
  "participationIdentityId": string;
  "expectedIdentityRevision": number;
  "operationKey": string;
  "reviewNote": string;
}

export interface RegistrationSessionReviewReceiptDto {
  "registrationId": string;
  "sessionId": string;
  "participationIdentityId": string;
  "identityRevision": number;
  "statusCode": "pass" | "rejected";
  "reviewedAt": string;
}

export interface RegistrationSessionReviewTargetDto {
  "sessionId": string;
  "sessionName": string;
  "participationIdentityId": string;
  "identityRevision": number;
  "canApprove": boolean;
  "canReject": boolean;
}

export interface RejectCertificateDto {
  "verifyNote": string;
}

export interface RejectRegistrationDto {
  "reviewNote": string;
}

export interface ReplaceMemberAudienceTagsDto {
  "tagCodes": string[];
}

export interface ReplayNotificationWecomDto {
  "overrideReason"?: boolean;
}

export interface ResetUserPasswordDto {
  "newPassword": string;
}

export interface ResolveLabelRefDto {
  "type": "member" | "user" | "organization" | "role" | "position" | "activity";
  "id": string;
}

export interface ResolveLabelsDto {
  "refs": ResolveLabelRefDto[];
}

export type ResolveLabelsResponseDto = Record<string, unknown>;

export interface ResolveRecruitmentApplicationDto {
  "approved": boolean;
  "reviewNote"?: string;
}

export interface ResolvedResourceDto {
  "resourceType": string;
  "resourceId": string;
  "organizationId"?: Record<string, unknown> | null;
  "organizationPath"?: string[] | null;
  "ownerMemberId"?: Record<string, unknown> | null;
  "ownerUserId"?: Record<string, unknown> | null;
  "activityId"?: Record<string, unknown> | null;
  "statusCode"?: Record<string, unknown> | null;
  "sensitivityLevel"?: "public" | "internal" | "sensitive" | null;
  "extra"?: Record<string, unknown>;
}

export interface ReturnActivityPublishReviewDto {
  "reviewNote": string;
  "operationKey"?: string;
}

export interface ReviewCertificateClaimDto {
  "decision": "APPROVE" | "REJECT" | "NEEDS_INFO";
  "version": number;
  "standardId"?: string;
  "recognitionIssuerId"?: string;
  "issuingOrg"?: string;
  "certNumber"?: string;
  "issuedAt"?: string;
  "expiredAt"?: string;
  "note"?: string;
}

export interface ReviewMemberInsuranceDto {
  "decision": "verified" | "rejected";
  "expectedVersion": number;
}

export interface RevokeCertificateClaimReviewDto {
  "version": number;
  "note": string;
}

export interface RoleBindingBatchItemResultDto {
  "index": number;
  "outcome": "ok" | "blocked" | "already-exists";
  "bindingId"?: Record<string, unknown> | null;
  "bizCode"?: Record<string, unknown> | null;
  "message"?: Record<string, unknown> | null;
}

export interface RoleBindingBatchSummaryDto {
  "total": number;
  "ok": number;
  "blocked": number;
  "alreadyExists": number;
}

export interface RoleBindingExpandedPrincipalDto {
  "type": "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM";
  "id": string;
  "username"?: string;
  "clientId"?: string;
  "servicePrincipalName"?: string;
  "nickname"?: Record<string, unknown> | null;
  "memberNo"?: string;
  "realName"?: string;
  "memberLabel"?: string;
  "organizationId"?: string;
  "positionId"?: string;
  "memberId"?: string;
}

export interface RoleBindingExpandedRoleDto {
  "id": string;
  "code": string;
  "displayName": string;
}

export interface RoleBindingPreviewConflictDto {
  "bizCode"?: Record<string, unknown> | null;
  "message": string;
}

export interface RoleBindingPreviewResponseDto {
  "valid": boolean;
  "conflicts": RoleBindingPreviewConflictDto[];
  "resolvedScope": RoleBindingResolvedScopeDto;
}

export interface RoleBindingResolvedScopeDto {
  "scopeType": "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF";
  "scopeOrgId"?: Record<string, unknown> | null;
  "scopeActivityId"?: Record<string, unknown> | null;
  "scopeResourceType"?: Record<string, unknown> | null;
  "scopeResourceId"?: Record<string, unknown> | null;
}

export interface RoleBindingResponseDto {
  "id": string;
  "principalType": "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM";
  "principalId"?: Record<string, unknown> | null;
  "roleId": string;
  "scopeType": "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF";
  "scopeOrgId"?: Record<string, unknown> | null;
  "scopeActivityId"?: Record<string, unknown> | null;
  "scopeResourceType"?: Record<string, unknown> | null;
  "scopeResourceId"?: Record<string, unknown> | null;
  "status": "ACTIVE" | "ENDED" | "SUSPENDED";
  "startedAt": string;
  "endedAt"?: Record<string, unknown> | null;
  "createdByUserId"?: Record<string, unknown> | null;
  "note"?: Record<string, unknown> | null;
  "scopeInactive": boolean;
  "createdAt": string;
  "updatedAt": string;
  "role"?: RoleBindingExpandedRoleDto;
  "principal"?: RoleBindingExpandedPrincipalDto;
}

export interface RosterContactRequestDto {
  "memberNo": string;
}

export interface RosterContactResponseDto {
  "mobile": string | null;
}

export interface SendNotificationSmsDto {
  "confirmed": boolean;
}

export interface SetActivityCoverDto {
  "expectedUpdatedAt"?: string;
  "attachmentId": string | null;
}

export interface SetActivityGalleryDto {
  "expectedUpdatedAt"?: string;
  "attachmentIds": string[];
}

export interface SetContentCoverDto {
  "attachmentId": string | null;
}

export interface SupervisedRosterMemberDto {
  "memberNo": string;
  "realName": string;
  "gradeLabel": string | null;
  "departmentName": string | null;
  "groupName": string | null;
}

export interface SupervisedRosterOptionDto {
  "organizationId": string;
  "organizationName": string;
  "includeDescendants": boolean;
}

export interface SupervisionAssignmentResponseDto {
  "id": string;
  "supervisorMemberId": string;
  "organizationId": string;
  "scopeMode": "EXACT" | "TREE";
  "status": "ACTIVE" | "ENDED" | "REVOKED";
  "startedAt": string;
  "endedAt"?: Record<string, unknown> | null;
  "appointedByUserId"?: Record<string, unknown> | null;
  "revokedByUserId"?: Record<string, unknown> | null;
  "note"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "supervisor"?: SupervisionExpandedSupervisorDto;
  "organization"?: SupervisionExpandedOrganizationDto;
}

export interface SupervisionCoveragePreviewDto {
  "organizationId": string;
  "scopeMode"?: "EXACT" | "TREE";
}

export interface SupervisionCoveragePreviewResponseDto {
  "organizationId": string;
  "scopeMode": "EXACT" | "TREE";
  "expandedOrganizationIds": string[];
}

export interface SupervisionExpandedOrganizationDto {
  "id": string;
  "name": string;
  "code"?: Record<string, unknown> | null;
  "nodeTypeCode": string;
}

export interface SupervisionExpandedSupervisorDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: Record<string, unknown> | null;
}

export interface SupervisionScopeEntryDto {
  "supervisionAssignmentId": string;
  "organizationId": string;
  "scopeMode": "EXACT" | "TREE";
  "expandedOrganizationIds": string[];
}

export interface TeamInsuranceCoverageResponseDto {
  "id": string;
  "policyId": string;
  "memberId": string;
  "memberNo": string;
  "memberRealName": string;
  "memberLabel": string;
  "createdAt": string;
}

export interface TeamInsurancePolicyResponseDto {
  "id": string;
  "insurerName": string;
  "policyNumber": string;
  "coverageStart": string;
  "coverageEnd": string;
  "note"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface TeamJoinApplicationAdminDto {
  "id": string;
  "cycleId": string;
  "memberId": string;
  "memberNo"?: Record<string, unknown> | null;
  "memberRealName"?: Record<string, unknown> | null;
  "memberLabel"?: Record<string, unknown> | null;
  "statusCode": string;
  "targetOrganizationIds": string[];
  "selectedOrganizationId"?: Record<string, unknown> | null;
  "gates": GateStatusDto[];
  "generalGatesSatisfied": boolean;
  "contributionPoints"?: Record<string, unknown> | null;
  "contributionSatisfied"?: Record<string, unknown> | null;
  "evaluationNote"?: Record<string, unknown> | null;
  "evaluatedAt"?: Record<string, unknown> | null;
  "evaluationExtendedUntil"?: Record<string, unknown> | null;
  "eliminationStage"?: Record<string, unknown> | null;
  "joinedAt"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface TeamJoinCycleResponseDto {
  "id": string;
  "year": number;
  "name": string;
  "statusCode": string;
  "requiresInsurance": boolean;
  "openedAt"?: Record<string, unknown> | null;
  "closedAt"?: Record<string, unknown> | null;
  "openOrganizationIds"?: string[] | null;
  "maxTargetOrgs"?: number | null;
  "createdAt": string;
}

export interface TimePolicyDefinitionDto {
  "defaultCategory": "volunteer_service" | "training" | "organization" | "non_creditable";
  "roleMappings": TimePolicyRoleMappingDto[];
  "allowSplit": boolean;
  "specialIntervals": TimePolicySpecialIntervalsDto;
  "rounding": TimePolicyRoundingDto;
  "evidence": TimePolicyEvidenceDto;
  "manualAdjustment": TimePolicyManualAdjustmentDto;
}

export interface TimePolicyEvidenceDto {
  "requiredSources": ("punch_event" | "service_segment" | "attachment")[];
  "requireManualRecognition": boolean;
}

export interface TimePolicyManualAdjustmentDto {
  "enabled": boolean;
  "reasonRequired"?: boolean;
  "evidenceRequired"?: boolean;
}

export interface TimePolicyRoleMappingDto {
  "attendanceRoleCode": string;
  "category": "volunteer_service" | "training" | "organization" | "non_creditable";
}

export interface TimePolicyRoundingDto {
  "mode": "floor";
  "quantumSeconds": number;
}

export interface TimePolicySpecialIntervalDto {
  "mode": "exclude" | "category" | "manual";
  "category"?: "volunteer_service" | "training" | "organization" | "non_creditable";
}

export interface TimePolicySpecialIntervalsDto {
  "preparation": TimePolicySpecialIntervalDto;
  "duty": TimePolicySpecialIntervalDto;
  "travel": TimePolicySpecialIntervalDto;
}

export interface TransferActivityOwnerDto {
  "newOwnerMemberId": string;
  "reason": string;
  "retainPreviousOwnerAsCollaborator": boolean;
}

export interface TransferMembershipDto {
  "memberId": string;
  "fromOrganizationId": string;
  "toOrganizationId": string;
  "membershipType": "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT";
  "reason"?: string;
}

export interface UpdateActivityDto {
  "expectedUpdatedAt"?: string;
  "title"?: string;
  "activityTypeCode"?: string;
  "allocationModeCode"?: "first_come" | "qualification_rank" | "lottery";
  "organizationId"?: string;
  "startAt"?: string;
  "endAt"?: string;
  "location"?: string;
  "isOnline"?: boolean;
  "locationSupplement"?: string;
  "description"?: string;
  "capacity"?: number | null;
  "genderRequirementCode"?: string;
  "gradeCodes"?: string[];
  "registrationDeadline"?: string | null;
  "registrationNotes"?: string;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultCheckInRadiusMeters"?: number | null;
  "defaultLocationRequired"?: boolean | null;
  "archiveWaitingDays"?: number;
  "registrationSchema"?: Record<string, unknown>;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
}

export interface UpdateActivityPositionDto {
  "name"?: string;
  "attendanceRoleCode"?: string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder"?: number;
}

export interface UpdateAttachmentDto {
  "description"?: Record<string, unknown>;
  "accessLevel"?: "PUBLIC" | "INTERNAL" | "SENSITIVE";
  "tags"?: string[];
  "expireAt"?: Record<string, unknown>;
}

export interface UpdateCertificateDto {
  "standardId"?: string;
  "recognitionIssuerId"?: string | null;
  "issuingOrg"?: string | null;
  "certNumber"?: string | null;
  "issuedAt"?: string;
  "expiredAt"?: string | null;
}

export interface UpdateCertificateRecognitionPolicyDto {
  "issuerPolicy"?: "FIXED" | "ALLOWLIST" | "FREE_TEXT";
  "validityMode"?: "PERMANENT" | "FIXED_MONTHS" | "EXPLICIT_REQUIRED" | "EXPLICIT_OPTIONAL";
  "validityMonths"?: number;
  "certNumberMode"?: "REQUIRED" | "OPTIONAL" | "NONE";
  "issuers"?: CertificateRecognitionIssuerInputDto[];
}

export interface UpdateCertificateRecognitionPolicyStatusDto {
  "status": "ACTIVE";
}

export interface UpdateCertificateStandardDto {
  "name"?: string;
  "description"?: string | null;
  "sortOrder"?: number;
  "kind"?: "FAMILY" | "CREDENTIAL";
  "categoryCode"?: string;
  "levelCode"?: string | null;
  "parentId"?: string | null;
  "isInternal"?: boolean;
}

export interface UpdateCertificateStandardStatusDto {
  "status": "ACTIVE" | "INACTIVE";
}

export interface UpdateContentDto {
  "title"?: string;
  "summary"?: Record<string, unknown>;
  "body"?: string;
  "contentTypeCode"?: string;
  "visibilityCode"?: "public" | "member" | "formal_member" | "department" | "management";
  "visibleOrganizationIds"?: string[];
  "tags"?: string[];
  "pinned"?: boolean;
}

export interface UpdateEmergencyContactDto {
  "contactName"?: string;
  "relationCode"?: string;
  "phonePrimary"?: string;
  "phoneBackup"?: string;
  "address"?: string;
  "priority"?: number;
}

export interface UpdateMemberAccountStatusDto {
  "status": "ACTIVE" | "DISABLED";
}

export interface UpdateMemberDto {
  "realName"?: string;
  "nickname"?: Record<string, unknown> | null;
  "gradeCode"?: string | null;
}

export interface UpdateMemberProfileDto {
  "writeProtocol": "profile-v2";
  "genderCode"?: string | null;
  "birthDate"?: string | null;
  "documentTypeCode"?: string | null;
  "documentNumber"?: string | null;
  "mobile"?: string | null;
  "email"?: string | null;
  "privacyConsentSigned"?: boolean | null;
  "ethnicityCode"?: string | null;
  "politicalStatusCode"?: string | null;
  "isVeteran"?: boolean | null;
  "maritalStatusCode"?: string | null;
  "educationCode"?: string | null;
  "major"?: string | null;
  "workNatureCode"?: string | null;
  "residenceArea"?: string | null;
  "workArea"?: string | null;
  "landline"?: string | null;
  "qq"?: string | null;
  "wechat"?: string | null;
  "heightCm"?: number | null;
  "weightKg"?: number | null;
  "bloodTypeCode"?: string | null;
  "eyesight"?: string | null;
  "medicalNotes"?: MedicalNoteItemDto[] | null;
  "hasVehicle"?: boolean | null;
  "vehicleType"?: string | null;
  "exerciseFrequencyCode"?: string | null;
  "exerciseSportCode"?: string | null;
  "exerciseMethods"?: string[] | null;
  "firstAidKnowledgeCode"?: string | null;
  "firstAidSkills"?: string[] | null;
  "otherSkills"?: string | null;
  "noCriminalRecordSigned"?: boolean | null;
  "privacyConsentSignedAt"?: string | null;
  "volunteerNo"?: string | null;
  "writeMode"?: "fill_empty";
  "expectedRevision"?: number;
}

export interface UpdateMemberStatusDto {
  "status": "ACTIVE" | "INACTIVE";
}

export interface UpdateMembershipDto {
  "membershipType"?: "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT";
  "startedAt"?: string;
  "endedAt"?: string;
  "reason"?: string;
}

export interface UpdateNotificationDto {
  "title"?: string;
  "body"?: string;
  "notificationTypeCode"?: string;
  "visibilityCode"?: "member" | "formal_member" | "department" | "management";
  "visibleOrganizationIds"?: string[];
  "pinned"?: boolean;
  "channels"?: ("in-app" | "wechat" | "wecom" | "sms")[];
}

export interface UpdateOrganizationDto {
  "name"?: string;
  "code"?: string;
  "sortOrder"?: number;
  "nodeTypeCode"?: string;
}

export interface UpdateOrganizationStatusDto {
  "status": "ACTIVE" | "INACTIVE";
}

export interface UpdatePositionDto {
  "applicableOrganizationId"?: string | null;
  "expectedApplicableOrganizationId"?: string | null;
  "name"?: string;
  "categoryCode"?: "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL";
  "rank"?: number;
  "isLeadership"?: boolean;
  "allowMultiple"?: boolean;
  "allowConcurrent"?: boolean;
  "sortOrder"?: number;
  "status"?: "ACTIVE" | "INACTIVE";
  "description"?: string | null;
}

export interface UpdatePositionRuleDto {
  "required"?: boolean;
  "minCount"?: number | null;
  "maxCount"?: number | null;
  "requireMembership"?: boolean;
  "allowConcurrent"?: boolean;
  "status"?: "ACTIVE" | "INACTIVE";
}

export interface UpdateRecruitmentApplicationDto {
  "realName"?: string;
  "idCardNumber"?: string;
  "birthDate"?: string;
  "genderCode"?: "male" | "female";
  "detailedAddress"?: string;
  "cityDistrict"?: string;
  "sourceChannel"?: string;
  "emergencyContacts"?: EmergencyContactInputDto[];
  "profileExtra"?: Record<string, unknown>;
}

export interface UpdateRecruitmentCycleDto {
  "statusCode"?: string;
  "capacity"?: Record<string, unknown> | null;
  "meetingInfo"?: string;
  "qqGroup"?: string;
  "notifyTemplate"?: Record<string, unknown>;
}

export interface UpdateRoleBindingDto {
  "status"?: "ACTIVE" | "ENDED" | "SUSPENDED";
  "startedAt"?: string;
  "endedAt"?: string;
  "note"?: string;
}

export interface UpdateSupervisionAssignmentDto {
  "scopeMode"?: "EXACT" | "TREE";
  "startedAt"?: string;
  "endedAt"?: string;
  "note"?: string;
}

export interface UpdateTeamInsurancePolicyDto {
  "insurerName"?: string;
  "policyNumber"?: string;
  "coverageStart"?: string;
  "coverageEnd"?: string;
  "note"?: string;
}

export interface UpdateTeamJoinCycleDto {
  "statusCode"?: string;
  "name"?: string;
  "requiresInsurance"?: boolean;
  "openOrganizationIds"?: string[] | null;
  "maxTargetOrgs"?: number | null;
}

export interface UpdateUserDto {
  "email"?: string;
  "nickname"?: string;
  "avatarKey"?: string;
}

export interface UpdateUserRoleDto {
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
}

export interface UpdateUserStatusDto {
  "status": "ACTIVE" | "DISABLED";
}

export interface UpsertWechatSubscribeTemplateDto {
  "templateId"?: string | null;
  "enabled"?: boolean;
  "remarks"?: string | null;
}

export interface UserOptionItemDto {
  "id": string;
  "label": string;
  "username": string;
}

export interface UserOptionsResponseDto {
  "items": UserOptionItemDto[];
}

export interface VerifyCertificateDto {
  "verifyNote"?: string;
}

export interface VoidMemberOfficialPortraitDto {
  "reason": string;
}

export interface WechatSubscribeTemplateDto {
  "notificationTypeCode": string;
  "templateId": string | null;
  "enabled": boolean;
  "remarks": string | null;
  "updatedBy": string | null;
  "updatedAt": string;
}

export interface WechatSubscribeTemplateListItemDto {
  "notificationTypeCode": string;
  "templateId": string | null;
  "enabled": boolean;
  "remarks": string | null;
  "updatedBy": string | null;
  "notificationTypeLabel": string | null;
  "updatedAt": string | null;
}

export interface WithdrawTeamJoinEvaluationDto {
  "expectedUpdatedAt": string;
  "reason": string;
  "targetOrganizationIds"?: string[];
}

export interface WorkbenchMemberSummaryDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface WorkbenchStandardSummaryDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
  "levelCode"?: string | null;
}
