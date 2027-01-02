// 由 scripts/generate-fe-client.ts 生成,请勿手改。
// 真相源:后端 live /api/docs-json;本文件派生自 docs/handoff/openapi.json 快照。
// surface: App 小程序
// contractVersion: 0.72.0
// generatorVersion: 1.0.0
// inputDigest: sha256:1c3bdf294bfd42aed2566e35a9f49eb3a7002484245beecb4454d58bf60dd13d

// 共用类型不在本文件重复定义 —— 从 shared 引入并再导出,保证仓内每个类型只有一份定义。
import type { ApiEnvelope, PageResult, FetchRequest, Fetcher, ActivityPublishReviewResponseDto, AdminMetricBooleanConfigurationDto, AdminMetricChoiceConfigurationDto, AdminMetricChoiceOptionDto, AdminMetricDecimalConfigurationDto, AdminMetricDefinitionV1Dto, AdminMetricIntegerConfigurationDto, AdminMetricSetDefinitionV1Dto, AdminMetricSetItemDto, AdminMetricTextConfigurationDto, AppManagedRegistrationFormDto, AppManagedRegistrationFormFieldDto, AppManagedRegistrationFormFieldGovernanceDto, AppRegistrationFormChoiceDto, ConfirmEffectiveDto, ConfirmUploadDto, ContentAttachmentDto, ContentReadDetailDto, ContentReadListItemDto, EffectiveComparisonDto, EffectiveOverviewDto, EffectivePreviewDto, EffectiveReceiptDto, EffectiveSessionDto, EffectiveTargetDto, EffectiveTargetsDto, IdParamDto, ManagedRegistrationFormDefinitionInputDto, ManagedRegistrationFormFieldGovernanceInputDto, ManagedRegistrationFormFieldInputDto, PageResultDto, PutAppManagedRegistrationFormDto, RegistrationAttachmentDto, RegistrationFormChoiceInputDto, ReviewMetricDefinitionDto, ReviewMetricSetDto, ScheduleEditDto, ScheduleRootEditDto, UploadUrlResponseDto, UserLinkedMemberDto, UserResponseDto } from '../shared/types';
export type { ApiEnvelope, PageResult, FetchRequest, Fetcher, ActivityPublishReviewResponseDto, AdminMetricBooleanConfigurationDto, AdminMetricChoiceConfigurationDto, AdminMetricChoiceOptionDto, AdminMetricDecimalConfigurationDto, AdminMetricDefinitionV1Dto, AdminMetricIntegerConfigurationDto, AdminMetricSetDefinitionV1Dto, AdminMetricSetItemDto, AdminMetricTextConfigurationDto, AppManagedRegistrationFormDto, AppManagedRegistrationFormFieldDto, AppManagedRegistrationFormFieldGovernanceDto, AppRegistrationFormChoiceDto, ConfirmEffectiveDto, ConfirmUploadDto, ContentAttachmentDto, ContentReadDetailDto, ContentReadListItemDto, EffectiveComparisonDto, EffectiveOverviewDto, EffectivePreviewDto, EffectiveReceiptDto, EffectiveSessionDto, EffectiveTargetDto, EffectiveTargetsDto, IdParamDto, ManagedRegistrationFormDefinitionInputDto, ManagedRegistrationFormFieldGovernanceInputDto, ManagedRegistrationFormFieldInputDto, PageResultDto, PutAppManagedRegistrationFormDto, RegistrationAttachmentDto, RegistrationFormChoiceInputDto, ReviewMetricDefinitionDto, ReviewMetricSetDto, ScheduleEditDto, ScheduleRootEditDto, UploadUrlResponseDto, UserLinkedMemberDto, UserResponseDto };

export interface AccountAvatarDto {
  "attachmentId": string;
  "accessUrl": string | null;
  "expiresAt": string | null;
}

export interface ActivityTemplateResolutionResponseDto {
  "templateVersionId": string | null;
  "activity": Record<string, unknown>;
  "sessions": Record<string, unknown>[];
}

export interface AppActivityAllocationBatchDto {
  "batchId": string;
  "activityId": string;
  "sessionId": string;
  "positionId"?: string | null;
  "modeCode": "qualification_rank" | "lottery";
  "statusCode": "preparing" | "committed" | "voided";
  "algorithmVersionCode": string;
  "randomSeedReveal"?: string | null;
  "committedAt"?: string | null;
  "voidReason"?: string | null;
  "voidedAt"?: string | null;
  "candidates": AppActivityAllocationCandidateDto[];
}

export interface AppActivityAllocationCandidateDto {
  "participationIdentityId": string;
  "registrationId": string;
  "acceptedAt": string;
  "qualificationScore"?: string | null;
  "qualificationResultCode": "pass" | "warn" | "fail";
  "lotteryOrder"?: number | null;
  "resultCode"?: "allocated" | "waitlisted" | "not_selected" | null;
  "waitlistRank"?: number | null;
  "waitlistPositionId"?: string | null;
}

export interface AppActivityAllocationCommandReceiptDto {
  "commandCode": "prepare" | "commit" | "void";
  "responseHash": string;
  "batch": AppActivityAllocationBatchDto;
}

export interface AppActivityArchiveResultDto {
  "activityId": string;
  "statusCode": "archived" | "draft" | "published" | "completed" | "terminated";
  "occurredAt": string;
  "reasonCode"?: "stale_draft" | "settled" | null;
  "archivedFromStatusCode"?: Record<string, unknown> | null;
}

export interface AppActivityChangePositionDto {
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder"?: number;
  "activityPositionId"?: string;
  "clientRef"?: string;
}

export interface AppActivityCompleteResultDto {
  "activityId": string;
  "statusCode": "completed";
}

export interface AppActivityContributionPolicyOptionDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
  "policyCode": string;
  "policyName": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
}

export interface AppActivityContributionPolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
}

export interface AppActivityContributionPolicySelectionChangeDto {
  "scope": AppActivityContributionPolicySelectionScopeDto;
  "selection": AppActivityContributionPolicySelectionValueDto;
}

export interface AppActivityContributionPolicySelectionItemDto {
  "scope": AppActivityContributionPolicySelectionScopeDto;
  "selection": AppActivityContributionPolicySelectionValueDto;
}

export interface AppActivityContributionPolicySelectionResponseDto {
  "activityId": string;
  "selectionRevisionId": string | null;
  "revision": number;
  "selectionHash": string | null;
  "createdAt": string | null;
  "items": AppActivityContributionPolicySelectionItemDto[];
  "resolved": Record<string, unknown>[];
  "total": number;
  "page": number;
  "pageSize": number;
  "resolutionSummary": Record<string, unknown>;
}

export interface AppActivityContributionPolicySelectionResultDto {
  "activityId": string;
  "selectionRevisionId": string;
  "revision": number;
  "selectionHash": string;
  "createdAt": string;
}

export interface AppActivityContributionPolicySelectionScopeDto {
  "layerCode": "activity" | "position";
  "sessionId": string | null;
  "positionId": string | null;
}

export interface AppActivityContributionPolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (AppActivityContributionPolicyPointerDto | null);
}

export interface AppActivityControlPlaneStatusDto {
  "mode": "off" | "shadow" | "active";
  "creationAvailability": "unavailable" | "pilot" | "enabled";
}

export interface AppActivityCreationDetailDto {
  "activityId": string;
  "createdAt": string;
  "createdStatusCode": "draft";
}

export interface AppActivityCreationPlaceDto {
  "sessionCode"?: string;
  "roleCode": "primary" | "meeting" | "execution" | "evacuation" | "parking" | "other";
  "visibilityCode"?: "public" | "accepted" | "staff" | "command";
  "presetId"?: string;
  "inline"?: AppInlineCreationPlaceDto;
}

export interface AppActivityCreationResultDto {
  "activity": AppActivityCreationDetailDto;
  "mode": "quick" | "professional" | "emergency";
  "replayed": boolean;
  "followUpItems": AppEmergencyCreationFollowUpDto[];
}

export interface AppActivityDetailDto {
  "visibilityCode": "internal" | "department" | "invitation";
  "id": string;
  "title": string;
  "description"?: Record<string, unknown> | null;
  "content"?: { "format"?: "markdown";
  "body"?: string } | null;
  "activityTypeCode": string;
  "allocationMode": "first_come" | "qualification_rank" | "lottery";
  "statusCode": string;
  "phase": "upcoming" | "ongoing" | "ended";
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "locationSupplement": string | null;
  "capacity"?: Record<string, unknown> | null;
  "registrationDeadline"?: Record<string, unknown> | null;
  "registrationNotes"?: Record<string, unknown> | null;
  "genderRequirementCode"?: string | null;
  "requiresInsurance": boolean;
  "passCount": number;
  "coverImageUrl"?: Record<string, unknown> | null;
  "createdAt": string;
  "registrationMode"?: Record<string, unknown> | null;
  "publicRegistrationOpen": boolean;
  "formVersion"?: number | null;
  "registrationForm"?: (AppRegistrationFormDto | null);
  "myInvitations": AppActivityDetailInvitationDto[];
  "qualification": AppActivityQualificationDto;
  "sessions": AppActivityDetailSessionDto[];
}

export interface AppActivityDetailInvitationDto {
  "invitationId": string;
  "scope": "activity" | "session" | "position";
  "sessionId": string | null;
  "positionId": string | null;
  "status": "pending" | "accepted" | "declined" | "revoked" | "expired";
  "expiresAt": string;
}

export interface AppActivityDetailSessionDto {
  "id": string;
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationSupplement": string | null;
  "locationRequired": boolean;
  "capacity"?: Record<string, unknown> | null;
  "positions": AppActivityDetailSessionPositionDto[];
  "qualification": AppActivityQualificationDto;
}

export interface AppActivityDetailSessionPositionDto {
  "id": string;
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: Record<string, unknown> | null;
  "remainingCapacity"?: number | null;
  "startAt"?: Record<string, unknown> | null;
  "endAt"?: Record<string, unknown> | null;
  "genderRequirementCode"?: Record<string, unknown> | null;
  "description"?: Record<string, unknown> | null;
  "equipmentNotes"?: Record<string, unknown> | null;
  "sortOrder": number;
  "qualification": AppActivityQualificationDto;
}

export interface AppActivityDirectoryListItemDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "statusCode": "published";
  "startAt": string;
  "endAt": string;
  "location": string;
  "registrationMode"?: Record<string, unknown> | null;
  "coverImageUrl"?: string | null;
  "createdAt": string;
}

export interface AppActivityEndingConfirmedSummaryDto {
  "id": string;
  "revision": number;
  "metricSetVersionId": string;
  "confirmedAt": string;
  "valueCount": number;
}

export interface AppActivityEndingDraftSummaryDto {
  "id": string;
  "revision": number;
  "kind": "initial" | "correction";
  "baseConfirmedRevision": number | null;
}

export interface AppActivityEndingNoticeDto {
  "code": "metric_selection_unconfigured" | "formal_outcome_missing" | "initial_draft_pending" | "correction_pending";
  "target": "metric_selection" | "outcome_history";
}

export interface AppActivityEndingWorkbenchDto {
  "activityId": string;
  "activityStatusCode": "draft" | "published" | "completed" | "cancelled" | "terminated" | "archived";
  "metricRequirementCode": "unconfigured" | "not_required" | "required";
  "metricSelectionRevision": number;
  "selectedMetricSetVersionId": string | null;
  "currentConfirmed": AppActivityEndingConfirmedSummaryDto | null | null;
  "pendingDraft": AppActivityEndingDraftSummaryDto | null | null;
  "notices": AppActivityEndingNoticeDto[];
}

export interface AppActivityFeedbackDto {
  "rating": number;
  "comment": string | null;
  "createdAt": string;
  "updatedAt": string;
  "eligibilityCorrected": boolean;
}

export interface AppActivityFeedbackResponseDto {
  "feedback": (AppActivityFeedbackDto | null);
  "canSubmit": boolean;
  "windowClosesAt": string;
}

export interface AppActivityInitiationOrganizationOptionDto {
  "organizationId": string;
  "name": string;
  "pathLabel": string;
  "source": "membership" | "cross-org-grant";
  "membershipType"?: "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT" | null;
}

export interface AppActivityInvitationDto {
  "invitationId": string;
  "activityId": string;
  "memberId": string;
  "sessionId"?: Record<string, unknown> | null;
  "positionId"?: Record<string, unknown> | null;
  "scope": "activity" | "session" | "position";
  "status": "pending" | "accepted" | "declined" | "revoked" | "expired";
  "expiresAt": string;
  "respondedAt"?: Record<string, unknown> | null;
  "revokedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppActivityLifecycleResultDto {
  "activityId": string;
  "statusCode": "cancelled" | "terminated";
  "occurredAt": string;
  "reason"?: Record<string, unknown> | null;
}

export interface AppActivityMetricCandidateDetailDto {
  "schemaVersion": 1;
  "candidateId": string;
  "activityId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "createdStatusCode": "candidate";
  "sourceCode": "system";
  "valueCount": number;
  "sourceCount": number;
  "createdAt": string;
  "freshness": "fresh" | "stale" | "unavailable";
  "reproducible": boolean;
  "values": AppActivityMetricCandidateValueDto[];
}

export interface AppActivityMetricCandidateDirectoryDto {
  "latestCandidateRevision": number;
  "latestOutcomeRevision": number;
  "calculationStatus": "ready" | "not_required" | "unconfigured" | "set_unavailable" | "no_rules" | "read_only";
  "metricSetVersionId"?: string;
  "metricSetDefinitionHash"?: string;
  "rules": AppActivityMetricCandidateOptionDto[];
  "candidates": AppActivityMetricCandidateSummaryDto[];
  "nextBeforeRevision"?: number;
}

export interface AppActivityMetricCandidateOptionDto {
  "bindingId": string;
  "metricDefinitionId": string;
  "name": string;
  "ruleCode": "actual_participant_count_v1" | "actual_participation_hours_v1";
}

export interface AppActivityMetricCandidateResultDto {
  "schemaVersion": 1;
  "candidateId": string;
  "activityId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "createdStatusCode": "candidate";
  "sourceCode": "system";
  "valueCount": number;
  "sourceCount": number;
  "createdAt": string;
}

export interface AppActivityMetricCandidateSummaryDto {
  "candidateId": string;
  "revision": number;
  "createdAt": string;
}

export interface AppActivityMetricCandidateValueDto {
  "metricDefinitionId": string;
  "definitionHash": string;
  "value": number | string;
  "valueHash": string;
  "ruleCode": "actual_participant_count_v1" | "actual_participation_hours_v1";
  "evaluatorVersion": 1;
  "unitCode": "count" | "hours";
  "scale": number;
}

export interface AppActivityMetricSelectionInputDto {
  "metricRequirementCode": "not_required" | "required";
  "metricSetPointer": (AppActivityMetricSetPointerDto | null);
}

export interface AppActivityMetricSelectionResponseDto {
  "activityId": string;
  "metricRequirementCode": "unconfigured" | "not_required" | "required";
  "metricSetPointer": (AppActivityMetricSetPointerDto | null);
  "metricSelectionRevision": number;
  "metricSetName": string | null;
  "selectable": boolean;
}

export interface AppActivityMetricSelectionResultDto {
  "activityId": string;
  "metricRequirementCode": "not_required" | "required";
  "metricSetPointer": (AppActivityMetricSetPointerDto | null);
  "metricSelectionRevision": number;
}

export interface AppActivityMetricSetOptionDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "definitionHash": string;
  "name": string;
}

export interface AppActivityMetricSetPointerDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "definitionHash": string;
}

export interface AppActivityOutcomeConfirmedDto {
  "outcomeRevisionId": string;
  "activityId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "statusCode": "draft" | "confirmed" | "superseded";
  "priorRevisionId": string | null;
  "createdAt": string;
  "values": AppActivityOutcomeValueDto[];
  "isCurrentConfirmed": true;
  "confirmedAt": string;
}

export interface AppActivityOutcomeDefinitionDto {
  "schemaVersion": 1;
  "code": string;
  "version": number;
  "name": string;
  "configuration": { "kindCode": "non_negative_integer";
  "unit": string;
  "minimum": number;
  "maximum": number } | { "kindCode": "non_negative_decimal";
  "unit": string;
  "scale": number;
  "minimum": string;
  "maximum": string } | { "kindCode": "boolean";
  "unit": null | null } | { "kindCode": "single_choice";
  "unit": null | null;
  "options": { "code": string;
  "label": string }[] };
}

export interface AppActivityOutcomeDetailDto {
  "outcomeRevisionId": string;
  "activityId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "statusCode": "draft" | "confirmed" | "superseded";
  "priorRevisionId": string | null;
  "createdAt": string;
  "values": AppActivityOutcomeValueDto[];
}

export interface AppActivityOutcomeEntryContextDto {
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "expectedRevision": number;
  "definitions": AppActivityOutcomeEntryMetricDto[];
}

export interface AppActivityOutcomeEntryMetricDto {
  "metricDefinitionId": string;
  "definition": AppActivityOutcomeDefinitionDto;
  "required": boolean;
}

export interface AppActivityOutcomeEvidenceDto {
  "attachmentId": string;
  "sortOrder": number;
}

export interface AppActivityOutcomeFinalizationResultDto {
  "schemaVersion": 1;
  "activityId": string;
  "outcomeRevisionId": string;
  "revision": number;
  "createdStatusCode": "draft" | "confirmed" | "superseded";
  "valueCount": number;
  "evidenceCount": number;
  "createdAt": string;
  "operationCode": "confirm_outcome" | "prepare_outcome_correction" | "cancel_outcome_correction";
}

export interface AppActivityOutcomeReportActionsDto {
  "canCorrect": boolean;
  "canConfirm": boolean;
}

export interface AppActivityOutcomeReportBatchDto {
  "items": AppActivityOutcomeReportDto[];
}

export interface AppActivityOutcomeReportConfirmedDto {
  "outcomeRevisionId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "confirmedAt": string;
  "metrics": AppActivityOutcomeReportMetricDto[];
}

export interface AppActivityOutcomeReportDefinitionDto {
  "schemaVersion": 1;
  "code": string;
  "version": number;
  "name": string;
  "configuration": { "kindCode": "non_negative_integer";
  "unit": string;
  "minimum": number;
  "maximum": number } | { "kindCode": "non_negative_decimal";
  "unit": string;
  "scale": number;
  "minimum": string;
  "maximum": string } | { "kindCode": "boolean";
  "unit": null | null } | { "kindCode": "single_choice";
  "unit": null | null;
  "options": { "code": string;
  "label": string }[] };
}

export interface AppActivityOutcomeReportDetailDto {
  "activityId": string;
  "activityStatusCode": string;
  "metricRequirementCode": "unconfigured" | "not_required" | "required";
  "metricSelectionRevision": number;
  "formalStatus": "confirmed" | "not_confirmed";
  "currentConfirmed": AppActivityOutcomeReportConfirmedDto | null | null;
  "actions"?: AppActivityOutcomeReportActionsDto;
}

export interface AppActivityOutcomeReportDto {
  "activityId": string;
  "activityStatusCode": string;
  "metricRequirementCode": "unconfigured" | "not_required" | "required";
  "metricSelectionRevision": number;
  "formalStatus": "confirmed" | "not_confirmed";
  "currentConfirmed": AppActivityOutcomeReportConfirmedDto | null | null;
}

export interface AppActivityOutcomeReportMetricDto {
  "valueRevisionId": string;
  "metricDefinitionId": string;
  "definitionHash": string;
  "definition": AppActivityOutcomeReportDefinitionDto;
  "value": number | string | boolean;
  "sourceCode": "manual" | "system";
}

export interface AppActivityOutcomeReportQueryDto {
  "activityIds": string[];
}

export interface AppActivityOutcomeResultDto {
  "schemaVersion": 1;
  "activityId": string;
  "outcomeRevisionId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "createdStatusCode": "draft";
  "sourceCode": "manual";
  "valueCount": number;
  "evidenceCount": number;
  "createdAt": string;
}

export interface AppActivityOutcomeSummaryDto {
  "outcomeRevisionId": string;
  "activityId": string;
  "revision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "statusCode": "draft" | "confirmed" | "superseded";
  "priorRevisionId": string | null;
  "createdAt": string;
}

export interface AppActivityOutcomeValueDto {
  "valueRevisionId": string;
  "metricDefinitionId": string;
  "definition": AppActivityOutcomeDefinitionDto;
  "value": number | string | boolean;
  "sourceCode": "manual" | "system" | "import" | "ai_suggested_confirmed";
  "evidence": AppActivityOutcomeEvidenceDto[];
}

export interface AppActivityOutcomeValueInputDto {
  "metricDefinitionId": string;
  "value": number | string | boolean;
  "evidenceAttachmentIds"?: string[];
}

export interface AppActivityPositionDto {
  "activityPositionId": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "remainingCapacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder": number;
  "canRegister": boolean;
}

export interface AppActivityPunchActionAvailabilityDto {
  "action": "check_in" | "check_out";
  "status": "not_started" | "open" | "closed" | "unavailable";
  "opensAt": string;
  "closesAt": string;
  "reason": "workflow_unavailable" | "activity_unavailable" | "session_unavailable" | "registration_ineligible" | "no_valid_window" | "minimum_duration" | "before_window" | "window_closed" | null;
}

export interface AppActivityPunchDto {
  "qrToken": string;
  "eventKey": string;
  "longitude"?: number;
  "latitude"?: number;
  "accuracy"?: number;
}

export interface AppActivityPunchReceiptDto {
  "eventId": string;
  "eventTypeCode": "check_in" | "check_out" | "early_departure_close" | "void" | "replace";
  "occurredAt": string;
  "segmentStatusCode": "open" | "closed_valid" | "closed_zero";
  "serverTime": string;
  "distanceMeters"?: string | null;
  "geoVerified": boolean;
  "lowAccuracy": boolean;
  "nextAllowedAction": "check_in" | "check_out";
}

export interface AppActivityPunchStateDto {
  "lastCheckInAt"?: string | null;
  "lastCheckOutAt"?: string | null;
  "lastEndedAt"?: string | null;
  "attendanceStatus": "not_checked_in" | "present" | "checked_out" | "early_departed";
  "locationRequired": boolean;
  "isPresent": boolean;
  "checkInAt"?: string | null;
  "checkOutAllowedAt"?: string | null;
  "distanceMeters"?: string | null;
  "geoVerified": boolean;
  "lowAccuracy": boolean;
  "serverTime": string;
  "nextAllowedAction": "check_in" | "check_out";
  "actionAvailability": AppActivityPunchActionAvailabilityDto;
}

export interface AppActivityQualificationDto {
  "resultCode": "pass" | "warn" | "fail";
  "profileRequirementMessage"?: string;
  "unmetRules": AppActivityQualificationUnmetRuleDto[];
}

export interface AppActivityQualificationExpectedVersionDto {
  "scope": AppActivityQualificationRuleScopeDto;
  "version": number;
}

export interface AppActivityQualificationRuleDto {
  "ruleTypeCode": "grade" | "gender" | "organization" | "certificate" | "training" | "age" | "insurance";
  "enforcementCode": "block" | "warn";
  "operator": "in" | "in_subtree" | "has_any" | "between" | "covers_activity";
  "codes"?: string[];
  "organizationIds"?: string[];
  "standardIds"?: string[];
  "minYears"?: number | null;
  "maxYears"?: number | null;
  "warnScore": number | null;
  "message": string | null;
  "sortOrder": number;
}

export interface AppActivityQualificationRuleInputDto {
  "ruleTypeCode": "grade" | "gender" | "organization" | "certificate" | "training" | "age" | "insurance";
  "enforcementCode": "block" | "warn";
  "operator": "in" | "in_subtree" | "has_any" | "between" | "covers_activity";
  "codes"?: string[];
  "organizationIds"?: string[];
  "standardIds"?: string[];
  "minYears"?: number | null;
  "maxYears"?: number | null;
  "warnScore"?: number;
  "message"?: string | null;
  "sortOrder": number;
}

export interface AppActivityQualificationRuleScopeDto {
  "sessionId": string | null;
  "positionId": string | null;
}

export interface AppActivityQualificationRuleSetDto {
  "scope": AppActivityQualificationRuleScopeDto;
  "version": number;
  "rules": AppActivityQualificationRuleDto[];
}

export interface AppActivityQualificationRuleSetInputDto {
  "scope": AppActivityQualificationRuleScopeDto;
  "rules": AppActivityQualificationRuleInputDto[];
}

export interface AppActivityQualificationRulesDto {
  "ruleSets": AppActivityQualificationRuleSetDto[];
}

export interface AppActivityQualificationUnmetRuleDto {
  "ruleId": string;
  "enforcementCode": "block" | "warn";
  "resultCode": "warn" | "fail";
  "message": string | null;
  "warnScore": number | null;
}

export interface AppActivityRegistrationAnswerCommandDto {
  "fieldCode": string;
  "value"?: string | number | boolean | unknown[] | Record<string, unknown>;
  "uploadSessionId"?: string;
}

export interface AppActivityRegistrationCommandDto {
  "operationKey": string;
  "formVersion": number | null;
  "answers": AppActivityRegistrationAnswerCommandDto[];
  "preferences": AppActivityRegistrationPreferenceCommandDto[];
}

export interface AppActivityRegistrationCommandReceiptDto {
  "registrationId": string;
  "registrationRevisionId": string;
  "revision": number;
  "submittedAt": string;
}

export interface AppActivityRegistrationPreferenceCommandDto {
  "sessionId": string;
  "positionIds": string[];
}

export interface AppActivityTemplateFamilyOptionDto {
  "id": string;
  "code": string;
  "name": string;
  "categoryCode": string;
}

export interface AppActivityTemplateVersionOptionDto {
  "visibilityCode": "internal" | "department" | "invitation";
  "id": string;
  "code": string;
  "name": string;
  "version": number;
  "schemaVersion": 1 | 2 | 3 | 4 | 5;
  "definitionHash": string;
  "statusCode": "active";
  "activityTypeCode": string;
  "family": AppActivityTemplateFamilyOptionDto;
  "effectiveFrom": string;
  "effectiveTo": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppActivityTimeCorrectionCommitResultDto {
  "requestId": string;
  "applicationId": string;
  "postingBatchId": string;
  "settlementVersionId": string;
  "settlementVersion": number;
  "correctionStatus": "applied";
  "applicationStatus": "committed";
  "replayed": boolean;
}

export interface AppActivityTimeCorrectionDetailDto {
  "requestId": string;
  "requestVersion": number;
  "baseSettlementVersionId": string;
  "statusCode": string;
  "submittedAt": string;
  "reviewedAt"?: Record<string, unknown> | null;
  "viewerAction": "review" | "resubmit" | "prepare" | "resume" | null;
  "participationIdentityId"?: string | null;
  "reviewTargetLabel"?: string;
  "requestTypeCode": string;
  "requestedChangeJson": Record<string, unknown> | null;
  "reason": Record<string, unknown> | null;
  "attachmentIds": string[] | null;
  "reviewNote"?: Record<string, unknown> | null;
  "resubmittedFromRequestId"?: Record<string, unknown> | null;
  "resubmittedSuccessorRequestId"?: Record<string, unknown> | null;
  "sourceProofHash"?: Record<string, unknown> | null;
  "evidenceStatusCode": "not_frozen" | "frozen";
  "sourcePage"?: Record<string, unknown> | null;
}

export interface AppActivityTimeCorrectionJobDto {
  "jobId": string;
  "correctionApplicationId": string;
  "postingBatchId": string;
  "stage": "queued" | "executing" | "verifying" | "failed" | "applied";
  "applied": boolean;
  "completedUnits": 0 | 1;
  "totalUnits": 1;
  "segmentCount": number;
  "attempt": number;
  "retryAllowed": boolean;
}

export interface AppActivityTimeCorrectionJobLinkDto {
  "requestId": string;
  "jobId": string;
  "createdAt": string;
}

export interface AppActivityTimeCorrectionListItemDto {
  "requestId": string;
  "requestVersion": number;
  "baseSettlementVersionId": string;
  "statusCode": string;
  "submittedAt": string;
  "reviewedAt"?: Record<string, unknown> | null;
}

export interface AppActivityTimeCorrectionPrepareResultDto {
  "requestId": string;
  "applicationId": string;
  "postingBatchId": string;
  "settlementVersionId": string;
  "requestHash": string;
  "sourceProofHash"?: Record<string, unknown> | null;
  "replayed": boolean;
}

export interface AppActivityTimeCorrectionResubmitResultDto {
  "outcome": "resubmitted" | "voided";
  "requestId": string;
  "requestVersion"?: number;
  "activityId"?: string;
  "settlementRunId"?: string;
  "baseSettlementVersionId"?: string;
  "baseResultRevisionId"?: Record<string, unknown> | null;
  "baseClosureRevision"?: number;
  "statusCode"?: "pending";
  "replayed"?: boolean;
  "currentSettlementVersionId"?: Record<string, unknown> | null;
}

export interface AppActivityTimeCorrectionReviewResultDto {
  "outcome": "reviewed" | "voided";
  "requestId": string;
  "statusCode"?: string;
  "runStatus"?: string;
  "reviewedByUserId"?: string;
  "currentSettlementVersionId"?: Record<string, unknown> | null;
  "replayed"?: boolean;
}

export interface AppActivityTimeCorrectionSourceDto {
  "baseSettlementVersionId": string;
  "segmentKey": string;
  "checkInAt": string;
  "checkOutAt": string;
  "allocation": AppTimeSettlementAllocationDetailDto;
}

export interface AppActivityTimeCorrectionSubmitResultDto {
  "requestId": string;
  "requestVersion": number;
  "activityId": string;
  "settlementRunId": string;
  "baseSettlementVersionId": string;
  "baseResultRevisionId": Record<string, unknown> | null;
  "baseClosureRevision": number;
  "statusCode": "pending";
  "replayed": boolean;
}

export interface AppActivityTimePolicyOptionDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
  "policyCode": string;
  "policyName": string;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
}

export interface AppActivityTimePolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
}

export interface AppActivityTimePolicyReadinessDto {
  "revision": number;
  "checkedAt": string;
  "issueCodes": string[];
}

export interface AppActivityTimePolicySelectionChangeDto {
  "scope": AppActivityTimePolicySelectionScopeDto;
  "selection": AppActivityTimePolicySelectionValueDto;
}

export interface AppActivityTimePolicySelectionItemDto {
  "scope": AppActivityTimePolicySelectionScopeDto;
  "selection": AppActivityTimePolicySelectionValueDto;
}

export interface AppActivityTimePolicySelectionResponseDto {
  "activityId": string;
  "selectionRevisionId": string | null;
  "revision": number;
  "selectionHash": string | null;
  "createdAt": string | null;
  "items": AppActivityTimePolicySelectionItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
  "resolutionSummary": Record<string, unknown>;
}

export interface AppActivityTimePolicySelectionResultDto {
  "activityId": string;
  "selectionRevisionId": string;
  "revision": number;
  "selectionHash": string;
  "createdAt": string;
}

export interface AppActivityTimePolicySelectionScopeDto {
  "layerCode": "activity" | "session" | "position";
  "sessionId": Record<string, unknown> | null;
  "positionId": Record<string, unknown> | null;
}

export interface AppActivityTimePolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (AppActivityTimePolicyPointerDto | null);
}

export interface AppActivityTypeOptionDto {
  "code": string;
  "label": string;
}

export interface AppActivityVisitorDto {
  "visitorId": string;
  "activityId": string;
  "sessionId": string;
  "name": string;
  "organization"?: Record<string, unknown> | null;
  "invitedByMemberId"?: Record<string, unknown> | null;
  "note"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppAvailableActivityListItemDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "statusCode": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "capacity"?: Record<string, unknown> | null;
  "registrationDeadline"?: Record<string, unknown> | null;
  "coverImageUrl"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppCalculateActivityMetricCandidateDto {
  "schemaVersion": 1;
  "operationKey": string;
  "expectedCandidateRevision": number;
  "expectedOutcomeRevision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "bindingIds": string[];
}

export interface AppCapabilityAccountDto {
  "canUseApp": boolean;
  "reason": "MEMBER_NOT_LINKED" | "MEMBER_INACTIVE" | "MEMBER_DELETED" | null;
  "canEditProfile": boolean;
  "canChangePassword": boolean;
}

export interface AppCapabilityActivitiesDto {
  "canViewAvailableActivities": boolean;
  "canRegisterActivity": boolean;
  "canCancelOwnRegistration": boolean;
  "canInitiateActivity": boolean;
  "canDirectPublishOwnActivity": boolean;
}

export interface AppCapabilityAttendanceDto {
  "canViewOwnAttendance": boolean;
}

export interface AppCapabilityCertificatesDto {
  "canViewOwnCertificates": boolean;
}

export interface AppCapabilityManagedDto {
  "canViewManagedActivities": boolean;
  "canManageManagedRegistrations": boolean;
  "canSubmitManagedAttendance": boolean;
  "canReviewActivityPublication": boolean;
  "canFirstReviewAttendance": boolean;
  "canFinalReviewAttendance": boolean;
}

export interface AppCapabilityResponseDto {
  "account": AppCapabilityAccountDto;
  "activities": AppCapabilityActivitiesDto;
  "attendance": AppCapabilityAttendanceDto;
  "certificates": AppCapabilityCertificatesDto;
  "tasks": AppCapabilityTasksDto;
  "managed": AppCapabilityManagedDto;
}

export interface AppCapabilityTasksDto {
  "canViewTasks": boolean;
}

export interface AppCollaboratorOptionDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: string | null;
  "eligibilitySource": "participant" | "organization-member";
}

export interface AppCollaboratorOptionsResponseDto {
  "items": AppCollaboratorOptionDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AppCommitActivityTimeCorrectionDto {
  "expectedBaseSettlementVersionId": string;
  "operationKey": string;
  "correctionApplicationId": string;
  "postingBatchId": string;
}

export interface AppConfirmActivityOutcomeDto {
  "operationKey": string;
  "expectedLatestRevision": number;
  "expectedConfirmedRevision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "candidateId"?: string | null;
  "manualDraftId"?: string | null;
  "values": AppOutcomeFinalizationSelectionDto[];
}

export interface AppContributionProofDto {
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
  "evaluations": AppContributionProofEvaluationDto[];
}

export interface AppContributionProofEvaluationDto {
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

export interface AppCreationContributionPolicyPositionOverrideDto {
  "sessionCode": string;
  "positionCode": string;
  "selection": AppActivityContributionPolicySelectionValueDto;
}

export interface AppCreationContributionPolicySelectionInputDto {
  "activity": AppActivityContributionPolicySelectionValueDto;
  "positionOverrides": AppCreationContributionPolicyPositionOverrideDto[];
}

export interface AppCreationPlaceCoordinateDto {
  "longitude": number;
  "latitude": number;
  "coordinateSystemCode": "wgs84" | "gcj02" | "bd09";
}

export interface AppCreationQualificationRuleSetDto {
  "sessionCode"?: string;
  "positionCode"?: string;
  "rules": AppActivityQualificationRuleInputDto[];
}

export interface AppCreationTimePolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
}

export interface AppCreationTimePolicyPositionOverrideDto {
  "sessionCode": string;
  "positionCode": string;
  "selection": AppCreationTimePolicySelectionValueDto;
}

export interface AppCreationTimePolicySelectionInputDto {
  "activity": AppCreationTimePolicySelectionValueDto;
  "sessionOverrides": AppCreationTimePolicySessionOverrideDto[];
  "positionOverrides": AppCreationTimePolicyPositionOverrideDto[];
}

export interface AppCreationTimePolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (AppCreationTimePolicyPointerDto | null);
}

export interface AppCreationTimePolicySessionOverrideDto {
  "sessionCode": string;
  "selection": AppCreationTimePolicySelectionValueDto;
}

export interface AppEmergencyActivityCreationDto {
  "operationKey": string;
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "coarseLocation": string;
  "locationLongitude"?: number;
  "locationLatitude"?: number;
  "locationSupplement"?: string;
  "metricSelection"?: AppActivityMetricSelectionInputDto;
  "timePolicySelection"?: AppEmergencyTimePolicySelectionInputDto;
  "contributionPolicySelection"?: AppEmergencyContributionPolicySelectionInputDto;
  "initiatorMemberId": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationIds"?: string[];
  "memberIds"?: string[];
}

export interface AppEmergencyContributionPolicySelectionInputDto {
  "activity": AppActivityContributionPolicySelectionValueDto;
}

export interface AppEmergencyCreationFollowUpDto {
  "itemCode": "session" | "position" | "detailed_location" | "equipment" | "attendance" | "outcome" | "incident_relation";
  "statusCode": "pending" | "verified" | "unrepresentable";
}

export interface AppEmergencyTimePolicySelectionInputDto {
  "activity": AppCreationTimePolicySelectionValueDto;
}

export interface AppEvidenceSealResultDto {
  "sealId": string;
  "activityId": string;
  "sealRevision": number;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "allWindowsClosedAt": string;
  "openSegmentCount": number;
  "manualReviewPendingCount": number;
  "populationCountDistinct": number;
  "populationCountBySession": Record<string, unknown>;
  "contentHash": string;
  "sealedAt": string;
  "supersededSealCount": number;
}

export interface AppGateStatusDto {
  "code": string;
  "professional": boolean;
  "marked": boolean;
  "passed"?: Record<string, unknown> | null;
  "satisfied": boolean;
  "completionDate"?: Record<string, unknown> | null;
  "extendedUntil"?: Record<string, unknown> | null;
}

export interface AppGroupRosterMemberDto {
  "memberNo": string;
  "realName": string;
  "gradeLabel": string | null;
  "departmentName": string | null;
  "groupName": string;
}

export interface AppGroupRosterOptionDto {
  "groupId": string;
  "groupName": string;
  "departmentName": string;
}

export interface AppInitialActivityPublishReviewResponseDto {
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
  "operationKey": string;
  "expectedRegistrationFormVersion"?: number | null;
}

export interface AppInitialDraftConfirmationDto {
  "templateResolution": ActivityTemplateResolutionResponseDto;
  "qualificationRules": AppActivityQualificationRulesDto;
  "hash": string;
  "sessions": AppManagedActivitySessionDto[];
  "positions": AppManagedActivitySessionPositionDto[];
  "registrationForm": (AppManagedRegistrationFormDto | null);
}

export interface AppInlineCreationPlaceDto {
  "name": string;
  "addressText": string;
  "instruction"?: string;
  "coordinate"?: AppCreationPlaceCoordinateDto;
  "providerCode"?: string;
  "providerPlaceId"?: string;
  "checkInEligible": boolean;
  "radiusMeters"?: number;
}

export interface AppLedgerAttendanceSegmentDto {
  "checkInAt": string;
  "checkOutAt": string;
  "closeKind": "check_out" | "early_departure_close" | "adjusted";
}

export interface AppManagedActivityArchiveCommandDto {
  "reason"?: string;
  "operationKey": string;
}

export interface AppManagedActivityCancelCommandDto {
  "reason": string;
  "strongConfirmed": boolean;
  "operationKey": string;
}

export interface AppManagedActivityCheckInDto {
  "id": string;
  "activityId": string;
  "registrationId": string;
  "member": AppManagedAttendanceMemberDto;
  "checkInAt": string;
  "checkOutAt": string | null;
  "earlyDeparture"?: boolean;
  "checkInDistance": string | null;
  "checkOutDistance": string | null;
  "geoVerified": boolean;
  "outOfRange": boolean;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppManagedActivityCloneCommandDto {
  "newDate"?: string;
  "operationKey"?: string;
  "title"?: string;
  "organizationId"?: string;
}

export interface AppManagedActivityCloneResultDto {
  "activityId": string;
}

export interface AppManagedActivityClosureDto {
  "status": "draft" | "publish-review-pending" | "published" | "cancelled" | "closed" | "archived";
  "nextAction"?: string | null;
}

export interface AppManagedActivityCountsDto {
  "sessions"?: number;
  "pendingRegistrations": number;
  "waitlistedRegistrations": number;
}

export interface AppManagedActivityDetailDto {
  "initialDraftConfirmation"?: AppInitialDraftConfirmationDto;
  "editableGalleryAttachmentIds"?: string[];
  "editableCoverAttachmentId"?: string | null;
  "gradeCodes"?: string[];
  "draftCreationMode"?: "template" | "direct" | "managed";
  "activity": AppManagedActivityProjectionDto;
  "canReadRegistrations": boolean;
  "canAddOnsiteParticipation"?: boolean;
  "canReadEndingWorkbench": boolean;
  "staleDraft"?: boolean;
  "settledArchiveReadiness"?: "ready" | "waiting" | "not_closed";
  "initiator"?: (AppManagedMemberSummaryDto | null);
  "owner"?: (AppManagedMemberSummaryDto | null);
  "myResponsibility"?: (AppManagedMyResponsibilityDto | null);
  "publishReview": AppManagedPublishReviewSummaryDto;
  "counts": AppManagedActivityCountsDto;
  "closure": AppManagedActivityClosureDto;
}

export interface AppManagedActivityListItemDto {
  "activityId": string;
  "title": string;
  "statusCode": string;
  "startAt": string;
  "endAt": string;
  "relationship": "initiator" | "owner" | "collaborator";
  "pendingRegistrations": number;
  "nextAction"?: string | null;
  "staleDraft": boolean;
}

export interface AppManagedActivityOnsiteParticipationReceiptDto {
  "registrationId": string;
  "registrationRevisionId": string;
  "participationIdentityId": string;
  "participationRevisionId": string;
  "statusCode": "pass";
  "sourceCode": "onsite";
  "positionId": string | null;
  "approvedAt": string;
}

export interface AppManagedActivityPositionDto {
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

export interface AppManagedActivityProjectionDto {
  "id": string;
  "title": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline": boolean;
  "locationSupplement": string | null;
  "description"?: string | null;
  "registrationNotes"?: string | null;
  "registrationDeadline"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationLongitude"?: number | null;
  "locationLatitude"?: number | null;
  "content"?: { "format"?: "markdown";
  "body"?: string } | null;
  "contentImageUrls"?: Record<string, unknown>;
  "capacity"?: number | null;
  "statusCode": string;
  "workflowRevision": number;
  "requiresInsurance": boolean;
  "isPublicRegistration": boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused" | null;
  "visibilityCode"?: "internal" | "department" | "invitation" | null;
  "defaultCheckInRadiusMeters"?: number | null;
  "defaultLocationRequired"?: boolean | null;
  "archiveWaitingDays": number;
  "coverImageUrl"?: string | null;
  "galleryImageUrls": string[];
  "createdAt": string;
  "updatedAt": string;
}

export interface AppManagedActivitySessionDto {
  "sessionId": string;
  "activityId": string;
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationSupplement": string | null;
  "meetingPoint"?: string | null;
  "executionPoint"?: string | null;
  "evacuationPoint"?: string | null;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
  "checkInOpenAt": string;
  "checkInCloseAt": string;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
  "preparationStartAt"?: string | null;
  "locationRequired": boolean;
  "radiusMeters"?: number | null;
  "locationPolicySourceCode": "system" | "template" | "activity" | "session" | "position";
  "accuracyWarningMeters": number;
  "lateGraceMinutes": number;
  "earlyLeaveThresholdMinutes": number;
  "statusCode": string;
  "workflowRevision": number;
  "sortOrder": number;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppManagedActivitySessionPositionDto {
  "positionId": string;
  "activityId": string;
  "sessionId": string;
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: boolean | null;
  "radiusMeters"?: number | null;
  "leaderMemberId"?: string | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder": number;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppManagedActivityTerminateCommandDto {
  "reason": string;
  "operationKey": string;
}

export interface AppManagedActivityUnarchiveCommandDto {
  "reason"?: string;
  "operationKey": string;
}

export interface AppManagedAttendanceMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface AppManagedAttendanceQrCredentialDto {
  "credentialId": string;
  "activityId": string;
  "sessionId": string;
  "actionCode": "check_in" | "check_out";
  "credentialVersion": number;
  "statusCode": "active" | "revoked" | "expired";
  "validFrom": string;
  "validUntil": string;
  "issuedAt": string;
  "revokedAt"?: string | null;
}

export interface AppManagedBulkPunchJobDto {
  "operationKey": string;
  "actionCode": "check_in" | "check_out";
  "reason": string;
  "participationIdentityIds"?: string[];
  "selection"?: AppManagedBulkPunchSelectionDto;
  "location"?: AppManagedOnsiteLocationDto;
}

export interface AppManagedBulkPunchLookupDto {
  "status": "committed" | "unknown";
  "jobId"?: string;
  "jobStatus"?: string;
  "actionCode"?: "check_in" | "check_out";
}

export interface AppManagedBulkPunchReceiptQueryDto {
  "operationKey": string;
}

export interface AppManagedBulkPunchSelectionDto {
  "mode"?: "session-all";
  "statusCodes"?: string[];
  "positionId"?: string;
}

export interface AppManagedCorrectionReceiptDto {
  "status": "committed" | "unknown";
  "eventId"?: string;
  "targetEventId"?: string;
  "participationIdentityId"?: string;
  "actionCode"?: "void" | "replace";
  "occurredAt"?: string;
}

export interface AppManagedCorrectionReceiptQueryDto {
  "operationKey": string;
  "targetEventId": string;
  "actionCode": "void" | "replace";
}

export interface AppManagedDraftCreationReceiptDto {
  "activityId": string;
}

export interface AppManagedImageUploadDto {
  "originalName": string;
  "mime": string;
  "sizeBytes": number;
}

export interface AppManagedImageUploadReceiptDto {
  "id": string;
}

export interface AppManagedImportExecuteDto {
  "operationKey": string;
  "fileDigest": string;
  "parserVersion": "attendance-import-csv/v1";
  "previewHash": string;
}

export interface AppManagedImportPreviewDto {
  "jobId": string;
  "statusCode": string;
  "total": number;
  "succeeded": number;
  "failed": number;
  "skipped": number;
  "fileDigest": string;
  "parserVersion": string;
  "previewHash": string;
  "items": AppManagedImportPreviewItemPageDto;
}

export interface AppManagedImportPreviewItemDto {
  "line": number;
  "statusCode": string;
  "lastErrorCode"?: Record<string, unknown> | null;
  "safeMessage"?: Record<string, unknown> | null;
}

export interface AppManagedImportPreviewItemPageDto {
  "items": AppManagedImportPreviewItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AppManagedImportPreviewLookupDto {
  "status": "recorded" | "unknown";
  "previewId"?: string;
  "jobStatus"?: string;
}

export interface AppManagedImportPreviewReceiptQueryDto {
  "operationKey": string;
}

export interface AppManagedMemberSummaryDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
  "gradeCode"?: string | null;
}

export interface AppManagedMyResponsibilityDto {
  "responsibilityType": "owner" | "collaborator";
  "canManageRegistrations": boolean;
  "canManageAttendance": boolean;
}

export interface AppManagedOfflineOperationDto {
  "operationKey": string;
  "reason": string;
}

export interface AppManagedOfflinePackageDto {
  "id": string;
  "activityId": string;
  "sessionId": string;
  "deviceId": string;
  "packageVersion": number;
  "packageKeyVersion": 0;
  "statusCode": "active" | "review_required" | "revoked" | "expired";
  "validFrom": string;
  "validUntil": string;
  "uploadUntil": string;
  "sequenceStart": number;
  "nextExpectedSequence": number;
  "ruleSnapshotHash": string;
  "workflowRevision": number;
  "participantSnapshotHash": string;
}

export interface AppManagedOfflinePackageIssueDto {
  "operationKey": string;
  "deviceId": string;
}

export interface AppManagedOfflinePackageIssueReceiptDto {
  "package": AppManagedOfflinePackageDto;
  "packageToken": string;
}

export interface AppManagedOfflinePackageListItemDto {
  "id": string;
  "deviceId": string;
  "packageVersion": number;
  "statusCode": "active" | "review_required" | "revoked" | "expired";
  "uploadUntil": string;
  "nextExpectedSequence": number;
}

export interface AppManagedOfflineReviewItemDto {
  "id": string;
  "packageId": string;
  "sessionId": string;
  "sequence": number;
  "eventKey": string;
  "statusCode": "pending" | "approved" | "rejected";
  "anomalyCode": "operator_authorization_revoked" | "package_revoked" | "package_expired" | "device_mismatch" | "sequence_gap" | "sequence_duplicate" | "future_time" | "time_out_of_window" | "hash_chain_invalid" | "signature_invalid" | "participant_snapshot_mismatch";
  "approvalPolicyCode": "approvable" | "reject_only";
  "participationIdentityId": string | null;
  "actionCode": "check_in" | "check_out" | null;
  "deviceTime": string | null;
  "stagedAt": string;
  "reviewedAt": string | null;
  "reviewReason": string | null;
  "formalPunchEventId": string | null;
}

export interface AppManagedOfflineUploadDto {
  "packageToken": string;
  "sequence": number;
  "priorHash": string;
  "eventKey": string;
  "actionCode": "check_in" | "check_out";
  "deviceTime": string;
  "memberCredential": string;
  "location"?: AppManagedOnsiteLocationDto;
  "signature": string;
}

export interface AppManagedOnsiteBatchJobReceiptDto {
  "jobId": string;
  "statusCode": "pending" | "processing" | "succeeded" | "partial_failed" | "failed";
  "total": number;
  "succeeded": number;
  "failed": number;
  "skipped": number;
  "replayed": boolean;
}

export interface AppManagedOnsiteLocationDto {
  "longitude"?: number;
  "latitude"?: number;
  "accuracy"?: number;
}

export interface AppManagedOnsiteSessionDto {
  "sessionId": string;
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "checkInOpenAt": string;
  "checkInCloseAt": string;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
  "activityStatusCode"?: string;
  "terminationCheckOutDeadline"?: string | null;
  "locationRequired": boolean;
  "radiusMeters"?: number | null;
  "lateGraceMinutes": number;
  "earlyLeaveThresholdMinutes": number;
}

export interface AppManagedProxyPunchDto {
  "actionCode": "check_in" | "check_out";
  "eventKey": string;
  "participationIdentityId": string;
  "reason": string;
  "location"?: AppManagedOnsiteLocationDto;
}

export interface AppManagedProxyPunchLookupDto {
  "status": "committed" | "unknown";
  "eventId"?: string;
  "occurredAt"?: string;
  "participationIdentityId"?: string;
  "actionCode"?: "check_in" | "check_out";
}

export interface AppManagedProxyPunchReceiptQueryDto {
  "eventKey": string;
}

export interface AppManagedPublishReviewSummaryDto {
  "emergencyDraft"?: boolean;
  "latestRequestId"?: string | null;
  "requestType"?: "initial" | "change" | null;
  "status"?: "pending" | "approved" | "returned" | "withdrawn" | "cancelled" | null;
  "reviewNote"?: string | null;
  "canDirectPublish": boolean;
}

export interface AppManagedPunchEventDto {
  "eventId": string;
  "participationIdentityId": string;
  "memberLabel": string;
  "eventType": "check_in" | "check_out" | "early_departure_close";
  "occurredAt": string;
  "state": "active" | "voided" | "replaced";
  "canCorrect": boolean;
}

export interface AppManagedRegistrationBulkFailureDto {
  "id": string;
  "code": number;
  "message": string;
}

export interface AppManagedRegistrationBulkResponseDto {
  "succeeded": string[];
  "failed": AppManagedRegistrationBulkFailureDto[];
}

export interface AppManagedRegistrationDto {
  "registrationId": string;
  "activityId": string;
  "memberId": string;
  "statusCode": string;
  "registeredAt": string;
  "reviewedAt": string | null;
  "reviewNote": string | null;
  "extras": Record<string, unknown> | null;
  "cancelledAt": string | null;
  "cancelReason": string | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppManagedRegistrationListItemDto {
  "reviewTargets"?: AppManagedRegistrationSessionReviewTargetDto[];
  "registrationId": string;
  "activityId": string;
  "activityPosition": (AppManagedRegistrationPositionDto | null);
  "sessionResults"?: AppMyRegistrationSessionResultDto[];
  "member": AppManagedRegistrationMemberDto;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt": string | null;
  "cancelledAt": string | null;
  "createdAt": string;
}

export interface AppManagedRegistrationMemberDto {
  "id": string;
  "memberNo": string | null;
  "realName": string | null;
  "nickname": string | null;
  "label": string | null;
}

export interface AppManagedRegistrationPositionDto {
  "activityPositionId": string;
  "name": string;
}

export interface AppManagedRegistrationSessionApproveDto {
  "participationIdentityId": string;
  "expectedIdentityRevision": number;
  "operationKey": string;
  "reviewNote"?: string;
}

export interface AppManagedRegistrationSessionRejectDto {
  "participationIdentityId": string;
  "expectedIdentityRevision": number;
  "operationKey": string;
  "reviewNote": string;
}

export interface AppManagedRegistrationSessionReviewReceiptDto {
  "registrationId": string;
  "sessionId": string;
  "participationIdentityId": string;
  "identityRevision": number;
  "statusCode": "pass" | "rejected";
  "reviewedAt": string;
}

export interface AppManagedRegistrationSessionReviewTargetDto {
  "sessionId": string;
  "sessionName": string;
  "participationIdentityId": string;
  "identityRevision": number;
  "canApprove": boolean;
  "canReject": boolean;
}

export interface AppManagedResponsibilitiesDto {
  "activityId": string;
  "initiator"?: (AppManagedMemberSummaryDto | null);
  "owner"?: (AppManagedResponsibilityAssignmentDto | null);
  "collaborators": AppManagedResponsibilityAssignmentDto[];
  "legacyUnassigned": boolean;
}

export interface AppManagedResponsibilityAssignmentDto {
  "id": string;
  "activityId": string;
  "memberId": string;
  "responsibilityType": "owner" | "collaborator";
  "canManageRegistrations": boolean;
  "canManageAttendance": boolean;
  "status": "active" | "ended" | "revoked";
  "startedAt": string;
  "endedAt"?: string | null;
  "assignedByUserId": string;
  "endedByUserId"?: string | null;
  "source": string;
  "reason"?: string | null;
  "member": AppManagedMemberSummaryDto;
}

export interface AppManagedSessionRosterItemDto {
  "participationIdentityId": string;
  "memberLabel": string;
  "positionName": string | null;
  "state": "not_checked_in" | "present" | "checked_out";
  "allowedAction": "check_in" | "check_out" | null;
  "openCheckInAt"?: string | null;
  "openCheckInEventId"?: string | null;
  "manualAttendance"?: "paper" | "short" | null;
  "locationRequired": boolean;
}

export interface AppManagedSessionRosterPageDto {
  "checkOutDeadline"?: string;
  "attendanceStartAt"?: string;
  "paperCheckInDeadline"?: string;
  "canPostEndCheckout"?: boolean;
  "items": AppManagedSessionRosterItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AppManagedStaffScanDto {
  "actionCode": "check_in" | "check_out";
  "eventKey": string;
  "manualConfirmation"?: AppManagedStaffScanManualConfirmationDto;
  "memberCredential"?: string;
  "location"?: AppManagedOnsiteLocationDto;
}

export interface AppManagedStaffScanManualConfirmationDto {
  "participationIdentityId": string;
  "reason": string;
}

export interface AppMeAccountDto {
  "userId": string;
  "username": string;
  "email": Record<string, unknown> | null;
  "phoneMasked": string | null;
  "phoneVerified": boolean;
  "status": "ACTIVE" | "DISABLED";
  "lastLoginAt": Record<string, unknown> | null;
  "linkedMemberId": Record<string, unknown> | null;
  "canUseApp": boolean;
  "appAccessReason": "MEMBER_NOT_LINKED" | "MEMBER_INACTIVE" | "MEMBER_DELETED" | null;
}

export interface AppMePhoneDto {
  "phone"?: Record<string, unknown> | null;
  "phoneVerifiedAt"?: Record<string, unknown> | null;
}

export interface AppMeResponseDto {
  "userId": string;
  "username": string;
  "email": string | null;
  "nickname": string | null;
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
  "status": "ACTIVE" | "DISABLED";
  "memberId": string | null;
  "memberNo": string | null;
  "realName": string | null;
  "memberLabel": string | null;
  "gradeCode": string | null;
  "memberStatus": "ACTIVE" | "INACTIVE" | null;
  "canUseApp": boolean;
  "appAccessReason": "MEMBER_NOT_LINKED" | "MEMBER_INACTIVE" | "MEMBER_DELETED" | null;
}

export interface AppMeWechatDto {
  "bound": boolean;
  "openidMasked"?: Record<string, unknown> | null;
}

export interface AppMeWecomDto {
  "bound": boolean;
  "wecomUserIdMasked"?: Record<string, unknown> | null;
  "boundAt"?: Record<string, unknown> | null;
}

export interface AppMyActivityBatchJobActivityDto {
  "id": string;
  "title": string;
  "statusCode": string;
}

export interface AppMyActivityBatchJobCreatorDto {
  "memberId": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface AppMyActivityBatchJobDetailDto {
  "jobId": string;
  "jobTypeCode": "settlement_prepare" | "bulk_proxy" | "import_preview" | "import_execute" | "export" | "notification_expand" | "reconciliation";
  "isSettlementDraftGeneration"?: boolean;
  "activity": AppMyActivityBatchJobActivityDto;
  "createdBy": (AppMyActivityBatchJobCreatorDto | null);
  "statusCode": "pending" | "processing" | "succeeded" | "partial_failed" | "failed" | "cancelled" | "dead";
  "total": number;
  "succeeded": number;
  "failed": number;
  "skipped": number;
  "leaseStateText": string;
  "retryStateText": string;
  "createdAt": string;
  "startedAt": Record<string, unknown> | null;
  "completedAt": Record<string, unknown> | null;
  "retryFailedAllowed": boolean;
  "cancelAllowed": boolean;
}

export interface AppMyActivityBatchJobItemDto {
  "itemId": string;
  "itemKey": string;
  "memberLabel"?: string;
  "statusCode": string;
  "attempts": number;
  "lastErrorCode": Record<string, unknown> | null;
  "safeMessage": Record<string, unknown> | null;
}

export interface AppMyActivityBatchJobListItemDto {
  "jobId": string;
  "jobTypeCode": "settlement_prepare" | "bulk_proxy" | "import_preview" | "import_execute" | "export" | "notification_expand" | "reconciliation";
  "isSettlementDraftGeneration"?: boolean;
  "activity": AppMyActivityBatchJobActivityDto;
  "createdBy": (AppMyActivityBatchJobCreatorDto | null);
  "statusCode": "pending" | "processing" | "succeeded" | "partial_failed" | "failed" | "cancelled" | "dead";
  "total": number;
  "succeeded": number;
  "failed": number;
  "skipped": number;
  "leaseStateText": string;
  "retryStateText": string;
  "createdAt": string;
  "startedAt": Record<string, unknown> | null;
  "completedAt": Record<string, unknown> | null;
}

export interface AppMyActivityListItemDto {
  "activityId": string;
  "title": string;
  "activityTypeCode": string;
  "statusCode": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "coverImageUrl"?: Record<string, unknown> | null;
  "myRegistrationId": string;
  "myRegistrationStatusCode": string;
  "myRegisteredAt": string;
}

export interface AppMyActivityPublishReviewWithdrawalDto {
  "id": string;
  "activityId": string;
  "requestType": "initial" | "change";
  "requestVersion": number;
  "status": "withdrawn";
}

export interface AppMyCertificateDto {
  "id": string;
  "standardId": string;
  "standardName": string;
  "certCategoryCode": string;
  "certLevelCode"?: string | null;
  "issuingOrg": string;
  "certNumber"?: Record<string, unknown> | null;
  "issuedAt": string;
  "expiredAt"?: Record<string, unknown> | null;
  "certStatusCode": string;
  "isInternal": boolean;
  "verifyNote"?: Record<string, unknown> | null;
  "verifiedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppMyInsuranceDto {
  "id": string;
  "insurerName": string;
  "policyNumber": string;
  "coverageStart"?: Record<string, unknown> | null;
  "coverageEnd": string;
  "createdAt": string;
  "reviewStatusCode": string;
  "version": number;
  "reviewedAt"?: Record<string, unknown> | null;
}

export interface AppMyParticipationLedgerTotalsDto {
  "committedServiceHours": string;
  "committedContributionPoints": string;
  "inFlightServiceHours": string;
  "inFlightContributionPoints": string;
}

export interface AppMyParticipationSummaryDto {
  "totalServiceHours": string;
  "activityCount": number;
  "recordCount": number;
  "contributionPoints": string;
  "ledgerTotals": AppMyParticipationLedgerTotalsDto;
}

export interface AppMyPendingActivityPublishReviewDto {
  "id": string;
  "activityId": string;
  "requestType": "initial" | "change";
  "requestVersion": number;
  "submittedAt": string;
  "title": string | null;
}

export interface AppMyRegistrationDetailDto {
  "id": string;
  "activityId": string;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt"?: Record<string, unknown> | null;
  "reviewNote"?: Record<string, unknown> | null;
  "extras"?: Record<string, unknown> | null;
  "cancelledAt"?: Record<string, unknown> | null;
  "cancelReason"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
  "activityTitle": string;
  "sessionResults": AppMyRegistrationSessionResultDto[];
}

export interface AppMyRegistrationDto {
  "id": string;
  "activityId": string;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt"?: Record<string, unknown> | null;
  "reviewNote"?: Record<string, unknown> | null;
  "extras"?: Record<string, unknown> | null;
  "cancelledAt"?: Record<string, unknown> | null;
  "cancelReason"?: Record<string, unknown> | null;
  "createdAt": string;
  "updatedAt": string;
}

export interface AppMyRegistrationListItemDto {
  "id": string;
  "activityId": string;
  "activityTitle": string;
  "activityStartAt": string;
  "activityEndAt": string;
  "activityCoverImageUrl"?: Record<string, unknown> | null;
  "statusCode": string;
  "waitlistPosition": number | null;
  "registeredAt": string;
  "reviewedAt"?: Record<string, unknown> | null;
  "cancelledAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppMyRegistrationSessionResultDto {
  "sessionId": string;
  "sessionName": string;
  "positionName": string | null;
  "statusCode": "allocated" | "waitlisted" | "unallocated";
}

export interface AppOutcomeCorrectionValueDto {
  "metricDefinitionId": string;
  "sourceKind": "manual" | "system";
  "value"?: number | string | boolean;
  "sourceValueId"?: string;
  "evidenceAttachmentIds": string[];
}

export interface AppOutcomeFinalizationAnchorsDto {
  "operationKey": string;
  "expectedLatestRevision": number;
  "expectedConfirmedRevision": number;
}

export interface AppOutcomeFinalizationSelectionDto {
  "metricDefinitionId": string;
  "sourceKind": "manual" | "system";
  "sourceValueId": string;
  "evidenceAttachmentIds": string[];
}

export interface AppParticipationLedgerEntryDto {
  "entryKey": string;
  "activityId": string;
  "sessionId": string;
  "activityTitle": string | null;
  "sessionName": string | null;
  "participationIdentityId": string;
  "ledgerDate": string;
  "entryTypeCode": string;
  "serviceHoursDelta": number;
  "recognizedPointsDelta": number;
  "creditedPointsDelta": number;
  "cappedOutPointsDelta": number;
  "attendanceSegments"?: AppLedgerAttendanceSegmentDto[];
}

export interface AppParticipationTimeProofItemDto {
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

export interface AppParticipationTimeProofResponseDto {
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
  "items": AppParticipationTimeProofItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AppPatchActivityContributionPolicySelectionDto {
  "operationKey": string;
  "expectedRevision": number;
  "changes": AppActivityContributionPolicySelectionChangeDto[];
}

export interface AppPatchActivityTimePolicySelectionDto {
  "operationKey": string;
  "expectedRevision": number;
  "changes": AppActivityTimePolicySelectionChangeDto[];
}

export interface AppPrepareActivityOutcomeCorrectionDto {
  "operationKey": string;
  "expectedLatestRevision": number;
  "expectedConfirmedRevision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "candidateId"?: string | null;
  "values": AppOutcomeCorrectionValueDto[];
}

export interface AppPrepareActivityTimeCorrectionDto {
  "expectedBaseSettlementVersionId": string;
  "operationKey": string;
}

export interface AppPrepareTimeSettlementDto {
  "operationKey": string;
  "expectedDraftVersion": number;
  "expectedEvidenceSealId": string;
  "expectedTimeRevision": number;
}

export interface AppProfessionalActivityCreationDto {
  "operationKey": string;
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "metricSelection"?: AppActivityMetricSelectionInputDto;
  "timePolicySelection"?: AppCreationTimePolicySelectionInputDto;
  "contributionPolicySelection"?: AppCreationContributionPolicySelectionInputDto;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "initiatorMemberId"?: string;
  "description"?: string;
  "capacity"?: number | null;
  "genderRequirementCode"?: string;
  "registrationDeadline"?: string | null;
  "registrationNotes"?: string;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
  "locationSupplement"?: string;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultLocationRequired"?: boolean;
  "defaultCheckInRadiusMeters"?: number;
  "archiveWaitingDays"?: number;
  "sessions": AppProfessionalCreationSessionDto[];
  "places"?: AppActivityCreationPlaceDto[];
  "form"?: ManagedRegistrationFormDefinitionInputDto;
  "qualificationRuleSets"?: AppCreationQualificationRuleSetDto[];
}

export interface AppProfessionalCreationSessionDto {
  "session": CreateAppManagedActivitySessionDto;
  "positions": CreateAppManagedActivitySessionPositionDto[];
}

export interface AppQuickActivityCreationDto {
  "operationKey": string;
  "title": string;
  "organizationId": string;
  "startAt": string;
  "endAt": string;
  "location": string;
  "isOnline"?: boolean;
  "gradeCodes"?: string[];
  "visibilityCode"?: "internal" | "department" | "invitation";
  "useActivityScheduleForSimpleTemplate"?: boolean;
  "useActivityLocationForUnmappedSessions"?: boolean;
  "registrationDeadline"?: string | null;
  "templateVersionId": string;
  "initiatorMemberId"?: string;
  "confirmedCapacity"?: number | null;
  "defaultPlaceVisibilityCode"?: "public" | "accepted" | "staff" | "command";
  "places"?: AppActivityCreationPlaceDto[];
}

export interface AppRecognizeTimeSettlementDto {
  "operationKey": string;
  "expectedDraftVersion": number;
  "expectedEvidenceSealId": string;
  "sourceSegmentId": string;
  "expectedRevision": number;
  "expectedEvidenceRevision": number;
  "expectedPopulationRevision": number;
  "expectedWorkflowRevision": number;
  "recognitionModeCode": "automatic" | "manual";
  "evidenceAttachmentIds": string[];
  "manualReason"?: string;
  "slices"?: AppTimeSettlementManualSliceDto[];
}

export interface AppRecordActivityOutcomeDto {
  "operationKey": string;
  "expectedRevision": number;
  "metricSetVersionId": string;
  "metricSetDefinitionHash": string;
  "values": AppActivityOutcomeValueInputDto[];
}

export interface AppRegistrationFormDto {
  "version": number;
  "fields": AppRegistrationFormFieldDto[];
}

export interface AppRegistrationFormFieldDto {
  "fieldCode": string;
  "typeCode": "short_text" | "long_text" | "number" | "date" | "single_choice" | "multi_choice" | "file" | "confirmation";
  "label": string;
  "helpText"?: string | null;
  "required": boolean;
  "visibilityCode": "self_and_registration_staff" | "self_and_owner" | "self_only";
  "exportable": boolean;
  "sortOrder": number;
  "minValue"?: string | null;
  "maxValue"?: string | null;
  "minLength"?: number | null;
  "maxLength"?: number | null;
  "maxSelections"?: number | null;
  "options"?: AppRegistrationFormChoiceDto[] | null;
}

export interface AppRegistrationInsuranceEligibilityDto {
  "required": boolean;
  "eligible": boolean;
}

export interface AppRegistrationMemberOptionDto {
  "id": string;
  "label": string;
}

export interface AppRegistrationUploadAttachmentDto {
  "attachmentId": string;
  "originalName": string;
  "mime": string;
  "size": number;
  "createdAt": string;
}

export interface AppRegistrationUploadSessionCreatedDto {
  "id": string;
  "token": string;
  "expiresAt": string;
  "formVersion": number;
}

export interface AppReviewActivityTimeCorrectionDto {
  "actionCode": "approve" | "return" | "reject";
  "expectedRequestVersion": number;
  "note"?: string;
}

export interface AppRosterContactRequestDto {
  "memberNo": string;
}

export interface AppRosterContactResponseDto {
  "mobile": string | null;
}

export interface AppSaveActivityPlaceDto {
  "addressText": string;
  "longitude": number;
  "latitude": number;
  "instruction"?: string;
}

export interface AppSavedActivityPlaceDto {
  "id": string;
  "addressText": string;
  "longitude": number;
  "latitude": number;
  "instruction": string | null;
}

export interface AppSelectActivityMetricSetDto {
  "operationKey": string;
  "expectedRevision": number;
  "metricSelection": AppActivityMetricSelectionInputDto;
}

export interface AppSelfProfileDto {
  "userId": string;
  "memberId": string;
  "username": string;
  "nickname": Record<string, unknown> | null;
  "memberNo": string;
  "realName": string;
  "memberLabel": string;
  "memberStatus": "ACTIVE" | "INACTIVE";
  "hasMemberProfile": boolean;
}

export interface AppSettlementBatchItemDto {
  "resultCode": "present" | "leave" | "absent" | "cancelled" | "not_selected" | "waitlist_expired" | "review_expired" | "invitation_expired" | "exempt";
  "recognizedServiceHours": number;
  "recognizedContributionPoints"?: number;
  "identityId": string;
}

export interface AppSettlementBatchResponseDto {
  "items": AppSettlementUpdatedDraftItemResponseDto[];
}

export interface AppSettlementBatchUpdateDto {
  "expectedDraftVersion": number;
  "items": AppSettlementBatchItemDto[];
  "reason": string;
}

export interface AppSettlementCloseCheckDto {
  "gapCode": string;
  "bizCode": number;
  "passed": boolean;
  "count": number;
}

export interface AppSettlementCloseCommandDto {
  "operationKey": string;
  "expectedSettlementVersionId": string;
  "expectedPostingBatchId": string;
}

export interface AppSettlementCloseGapDto {
  "gapCode": string;
  "bizCode": number;
  "message": string;
  "count": number;
}

export interface AppSettlementCloseResponseDto {
  "outcome": "closed" | "blocked";
  "activityId": string;
  "settlementRunId"?: string | null;
  "closureRevisionId"?: string | null;
  "revision"?: number | null;
  "settlementVersionId"?: string | null;
  "postingBatchId"?: string | null;
  "closedAt"?: string | null;
  "archiveWaitingUntil"?: string | null;
  "checks": AppSettlementCloseCheckDto[];
  "gaps": AppSettlementCloseGapDto[];
  "replayed"?: boolean | null;
}

export interface AppSettlementClosureSummaryDto {
  "id": string;
  "revision": number;
  "statusCode": string;
  "settlementVersionId": string;
  "postingBatchId": string;
  "closedAt": string;
}

export interface AppSettlementDraftConfirmationDto {
  "hash": string;
  "items": AppSettlementItemDto[];
  "returnedVersionId": string | null;
  "returnReason": string | null;
}

export interface AppSettlementDraftGenerationJobDto {
  "jobId": string;
  "statusCode": string;
  "settlementVersionId": string | null;
}

export interface AppSettlementGapDto {
  "gapCode": string;
  "count": number;
}

export interface AppSettlementGenerateCommandDto {
  "operationKey": string;
}

export interface AppSettlementGenerateResponseDto {
  "outcome": "draft" | "job";
  "activityId": string;
  "settlementRunId"?: string | null;
  "settlementVersionId"?: string | null;
  "settlementVersion"?: number | null;
  "personCount"?: number | null;
  "sessionParticipationCount"?: number | null;
  "jobId"?: string | null;
  "statusCode"?: string | null;
  "total"?: number | null;
  "replayed": boolean;
}

export interface AppSettlementItemDto {
  "identityId": string;
  "decisionCode": "pending" | "determined";
  "session": AppSettlementItemSessionDto;
  "member": AppSettlementItemMemberDto;
  "resultCode"?: "present" | "leave" | "absent" | "cancelled" | "not_selected" | "waitlist_expired" | "review_expired" | "invitation_expired" | "exempt" | "early_departure_zero" | null;
  "recognizedServiceHours"?: number | null;
  "recognizedContributionPoints"?: number | null;
  "calculatedServiceHours"?: number | null;
  "evidenceHoursLimit"?: number | null;
  "calculatedContributionPoints"?: number | null;
  "adjustmentReason"?: string | null;
  "lateFlag"?: boolean | null;
  "earlyLeaveFlag"?: boolean | null;
}

export interface AppSettlementItemMemberDto {
  "id": string;
  "memberNo": string;
  "realName": string;
  "nickname": string | null;
  "label": string;
}

export interface AppSettlementItemSessionDto {
  "startAt"?: string;
  "endAt"?: string;
  "id": string;
  "code": string;
  "name": string;
}

export interface AppSettlementPostedVersionPointerDto {
  "id": string;
  "version": number;
  "statusCode": string;
  "evidenceSealId": string;
  "submittedAt"?: string | null;
  "postingBatchId": string | null;
}

export interface AppSettlementPreparationDto {
  "canReadRoster": boolean;
  "canAddOnsiteParticipation": boolean;
}

export interface AppSettlementResubmitCommandDto {
  "operationKey": string;
  "evidenceSealId": string;
  "expectedDraftVersion": number;
  "confirmation": boolean;
  "expectedDraftHash"?: string;
}

export interface AppSettlementRunSummaryDto {
  "id": string;
  "statusCode": string;
  "currentDraftVersion"?: number | null;
  "currentSubmittedVersion"?: number | null;
  "currentPostedVersion"?: number | null;
  "currentClosureRevision"?: number | null;
}

export interface AppSettlementSealRevisionDto {
  "id": string;
  "sealRevision": number;
  "statusCode": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "manualReviewPendingCount": number;
  "sealedAt": string;
}

export interface AppSettlementSealSummaryDto {
  "id": string;
  "sealRevision": number;
  "statusCode": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "manualReviewPendingCount": number;
}

export interface AppSettlementSubmitCommandDto {
  "operationKey": string;
  "expectedDraftVersion": number;
  "evidenceSealId": string;
  "confirmation": boolean;
  "expectedDraftHash"?: string;
}

export interface AppSettlementSubmitResponseDto {
  "activityId": string;
  "settlementRunId": string;
  "settlementVersionId": string;
  "settlementVersion": number;
  "priorVersionId": string | null;
  "draftVersionId": string | null;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "sealRevision": number;
  "personCount": number;
  "sessionParticipationCount": number;
  "serviceSegmentCount": number;
  "resultRowCount": number;
  "contentHash": string;
  "replayed": boolean;
}

export interface AppSettlementUpdateDraftItemDto {
  "resultCode": "present" | "leave" | "absent" | "cancelled" | "not_selected" | "waitlist_expired" | "review_expired" | "invitation_expired" | "exempt";
  "recognizedServiceHours": number;
  "recognizedContributionPoints"?: number;
  "expectedDraftVersion": number;
  "reason": string;
}

export interface AppSettlementUpdatedDraftItemResponseDto {
  "settlementVersionId": string;
  "settlementVersion": number;
  "identityId": string;
  "resultCode": "present" | "leave" | "absent" | "cancelled" | "not_selected" | "waitlist_expired" | "review_expired" | "invitation_expired" | "exempt" | "early_departure_zero";
  "recognizedServiceHours": number;
  "recognizedContributionPoints": number;
  "calculatedServiceHours": number;
  "calculatedContributionPoints": number;
  "adjustmentReason"?: string | null;
  "lateFlag": boolean;
  "earlyLeaveFlag": boolean;
}

export interface AppSettlementVersionDetailHeaderDto {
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

export interface AppSettlementVersionDetailResponseDto {
  "draftConfirmation"?: AppSettlementDraftConfirmationDto;
  "contributionProof"?: AppContributionProofDto;
  "version": AppSettlementVersionDetailHeaderDto;
  "diff": AppSettlementVersionDiffDto;
  "sealRevisions": AppSettlementSealRevisionDto[];
}

export interface AppSettlementVersionDiffDto {
  "priorVersionId"?: string | null;
  "addedItemCount": number;
  "removedItemCount": number;
  "changedItemCount": number;
}

export interface AppSettlementVersionPointerDto {
  "id": string;
  "version": number;
  "statusCode": string;
  "evidenceSealId": string;
  "submittedAt"?: string | null;
}

export interface AppSettlementWithdrawCommandDto {
  "operationKey": string;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "contentHash": string;
}

export interface AppSettlementWithdrawResponseDto {
  "activityId": string;
  "settlementRunId": string;
  "settlementVersionId": string;
  "withdrawnAt": string;
  "replayed": boolean;
}

export interface AppSettlementWorkbenchResponseDto {
  "withdrawableVersionId"?: string;
  "withdrawnVersionId"?: string;
  "activityStatusCode": string;
  "canUnlockAttendance": boolean;
  "attendancePreparation"?: AppSettlementPreparationDto;
  "canEditDraftItems"?: boolean;
  "draftGenerationJob"?: AppSettlementDraftGenerationJobDto;
  "contributionProof"?: AppContributionProofDto;
  "activityId": string;
  "run"?: (AppSettlementRunSummaryDto | null);
  "seal"?: (AppSettlementSealSummaryDto | null);
  "draft"?: (AppSettlementVersionPointerDto | null);
  "submitted"?: (AppSettlementVersionPointerDto | null);
  "posted"?: (AppSettlementPostedVersionPointerDto | null);
  "closure"?: (AppSettlementClosureSummaryDto | null);
  "gaps": AppSettlementGapDto[];
}

export interface AppSubmitActivityChangeReviewDto {
  "activity": UpdateAppManagedActivityDto;
  "positions"?: AppActivityChangePositionDto[];
}

export interface AppSubmitActivityTimeCorrectionDto {
  "participationIdentityId": Record<string, unknown> | null;
  "requestTypeCode": "result" | "service" | "time" | "points" | "person_identity" | "other";
  "requestedChangeJson": Record<string, unknown>;
  "reason": string;
  "attachmentIds"?: string[];
  "operationKey": string;
}

export interface AppSubmitTimeSettlementDto {
  "operationKey": string;
  "expectedDraftVersion": number;
  "expectedEvidenceSealId": string;
  "timeRevisionId": string;
  "expectedBucketContentHash": string;
}

export interface AppSupervisedRosterMemberDto {
  "memberNo": string;
  "realName": string;
  "gradeLabel": string | null;
  "departmentName": string | null;
  "groupName": string | null;
}

export interface AppSupervisedRosterOptionDto {
  "organizationId": string;
  "organizationName": string;
  "includeDescendants": boolean;
}

export interface AppTeamJoinApplicationDto {
  "id": string;
  "cycleId": string;
  "cycleName": string;
  "cycleYear": number;
  "statusCode": string;
  "targetOrganizationIds": string[];
  "openOrganizationIds": string[];
  "maxTargetOrgs": number;
  "selectedOrganizationId"?: Record<string, unknown> | null;
  "gates": AppGateStatusDto[];
  "generalGatesSatisfied": boolean;
  "contributionPoints": string;
  "contributionSatisfied": boolean;
  "evaluationNote"?: Record<string, unknown> | null;
  "eliminationStage"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface AppTeamJoinCurrentApplicationDto {
  "id": string;
  "cycleId": string;
  "cycleName": string;
  "cycleYear": number;
  "statusCode": string;
  "targetOrganizationIds": string[];
  "openOrganizationIds": string[];
  "maxTargetOrgs": number;
  "selectedOrganizationId"?: Record<string, unknown> | null;
  "gates": AppGateStatusDto[];
  "generalGatesSatisfied": boolean;
  "contributionPoints": string;
  "contributionSatisfied": boolean;
  "evaluationNote"?: Record<string, unknown> | null;
  "eliminationStage"?: Record<string, unknown> | null;
  "createdAt": string;
  "organizationLabels": AppTeamJoinOrganizationLabelDto[];
}

export interface AppTeamJoinOrganizationLabelDto {
  "id": string;
  "name": string;
}

export interface AppTerminatedCheckoutDto {
  "title": string;
  "sessions": AppTerminatedCheckoutSessionDto[];
}

export interface AppTerminatedCheckoutSessionDto {
  "id": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationRequired": boolean;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
}

export interface AppTimeCorrectionCategoryDto {
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "reversalSecondsTotal": string;
  "replacementSecondsTotal": string;
  "netSecondsDelta": string;
}

export interface AppTimeCorrectionEntryDto {
  "id": string;
  "rootEntryId": string;
  "reversesCorrectionEntryId": string | null;
  "participationIdentityId": string;
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "entryTypeCode": "reversal" | "credit";
  "secondsDelta": number;
}

export interface AppTimeCorrectionPageDto {
  "page": number;
  "pageSize": number;
  "total": number;
  "items": AppTimeCorrectionEntryDto[];
}

export interface AppTimeCorrectionReportDto {
  "manifestId": string;
  "postingBatchId": string;
  "settlementVersionId": string;
  "baseSettlementVersionId": string;
  "rootManifestId": string;
  "predecessorManifestId": string | null;
  "formatVersion": 1;
  "contentHash": string;
  "reversalSecondsTotal": string;
  "replacementSecondsTotal": string;
  "netSecondsDelta": string;
  "categories": AppTimeCorrectionCategoryDto[];
  "resultPage": AppTimeCorrectionPageDto;
}

export interface AppTimeLedgerCategoryTotalDto {
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "recognizedSecondsTotal": string;
}

export interface AppTimeLedgerEntryDto {
  "id": string;
  "bucketId": string;
  "participationIdentityId": string;
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "recognizedSeconds": number;
}

export interface AppTimeLedgerPageDto {
  "page": number;
  "pageSize": number;
  "total": number;
  "items": AppTimeLedgerEntryDto[];
}

export interface AppTimeLedgerReportDto {
  "postingBatchId": string;
  "manifestId": string;
  "timeRevisionId": string;
  "formatVersion": 1;
  "contentHash": string;
  "entryCount": number;
  "recognizedSecondsTotal": string;
  "categories": AppTimeLedgerCategoryTotalDto[];
  "resultPage": AppTimeLedgerPageDto;
}

export interface AppTimeSettlementAllocationDetailDto {
  "allocationRevisionId": string;
  "activityId": string;
  "sourceSegmentId": string;
  "sourceSegmentRevision": number;
  "revision": number;
  "recognitionModeCode": "automatic" | "manual";
  "allocationHash": string;
  "sliceCount": number;
  "createdAt": string;
  "slices": AppTimeSettlementSliceDto[];
  "evidence": AppTimeSettlementEvidenceDto[];
  "participationIdentityId": string;
  "manualReason": string | null;
  "settlementDraftVersionId": string | null;
  "settlementEvidenceSealId": string | null;
  "policyVersionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
  "policy": AppTimeSettlementPolicyDto;
  "effectiveFrom": string;
  "effectiveUntil": string | null;
}

export interface AppTimeSettlementAllocationResultDto {
  "schemaVersion": 1;
  "activityId": string;
  "allocationRevisionId": string;
  "revision": number;
  "sourceSegmentId": string;
  "sourceSegmentRevision": number;
  "recognitionModeCode": "automatic" | "manual";
  "allocationHash": string;
  "sliceCount": number;
  "evidenceCount": number;
  "createdAt": string;
}

export interface AppTimeSettlementBlockerDto {
  "code": string;
  "count": number;
}

export interface AppTimeSettlementBucketDto {
  "bucketId": string;
  "timeRevisionId": string;
  "participationIdentityId": string;
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "calculatedSeconds": number | null;
  "recognizedSeconds": number;
  "rawCalculatedMilliseconds": string | null;
  "rawRecognizedMilliseconds": string;
  "timePolicyVersionId": string | null;
  "definitionHash": string | null;
  "evaluatorVersion": number | null;
  "quantumSeconds": number | null;
  "hasAdjustment": boolean;
  "emptyReasonCode": "no_valid_segment" | null;
}

export interface AppTimeSettlementBucketSourceDto {
  "sourceId": string;
  "bucketId": string;
  "timeRevisionId": string;
  "allocationRevisionId": string;
  "sourceSegmentId": string;
  "sourceSegmentRevision": number;
  "rawCalculatedMilliseconds": string | null;
  "rawRecognizedMilliseconds": string;
}

export interface AppTimeSettlementDraftDto {
  "settlementVersionId": string;
  "version": number;
  "evidenceSealId": string | null;
  "evidenceRevision": number | null;
  "populationRevision": number | null;
  "workflowRevision": number | null;
  "sealCurrent": boolean;
}

export interface AppTimeSettlementEvidenceDto {
  "attachmentId": string;
  "ordinal": number;
}

export interface AppTimeSettlementEvidencePolicyDto {
  "requiredSources": ("punch_event" | "service_segment" | "attachment")[];
  "requireManualRecognition": boolean;
}

export interface AppTimeSettlementManualPolicyDto {
  "enabled": boolean;
  "reasonRequired"?: true;
  "evidenceRequired"?: boolean;
}

export interface AppTimeSettlementManualSliceDto {
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "startAt": string;
  "endAt": string;
}

export interface AppTimeSettlementPolicyDto {
  "defaultCategory": "volunteer_service" | "training" | "organization" | "non_creditable";
  "roleMappings": AppTimeSettlementRoleMappingDto[];
  "allowSplit": boolean;
  "specialIntervals": AppTimeSettlementSpecialIntervalsDto;
  "rounding": AppTimeSettlementRoundingDto;
  "evidence": AppTimeSettlementEvidencePolicyDto;
  "manualAdjustment": AppTimeSettlementManualPolicyDto;
}

export interface AppTimeSettlementResultDto {
  "schemaVersion": 1;
  "activityId": string;
  "timeRevisionId": string;
  "revision": number;
  "kindCode": "draft" | "submitted";
  "settlementRunId": string;
  "settlementVersionId": string;
  "settlementVersion": number;
  "contentHash": string;
  "bucketContentHash": string;
  "bucketCount": number;
  "sourceCount": number;
  "createdAt": string;
}

export interface AppTimeSettlementRevisionDto {
  "activityId": string;
  "timeRevisionId": string;
  "settlementRunId": string;
  "settlementVersionId": string;
  "revision": number;
  "kindCode": "draft" | "submitted";
  "sourceDraftTimeRevisionId": string | null;
  "evidenceSealId": string;
  "evidenceRevision": number;
  "populationRevision": number;
  "workflowRevision": number;
  "bucketContentHash": string;
  "bucketCount": number;
  "sourceCount": number;
  "createdAt": string;
}

export interface AppTimeSettlementRoleMappingDto {
  "attendanceRoleCode": string;
  "category": "volunteer_service" | "training" | "organization" | "non_creditable";
}

export interface AppTimeSettlementRoundingDto {
  "mode": "floor";
  "quantumSeconds": number;
}

export interface AppTimeSettlementRunDto {
  "settlementRunId": string;
  "statusCode": string;
  "currentDraftVersion": number | null;
  "currentSubmittedVersion": number | null;
  "currentPostedVersionId"?: string;
  "viewerIsOwner"?: boolean;
  "correctionBackgroundDisabled"?: boolean;
}

export interface AppTimeSettlementSliceDto {
  "categoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "startAt": string;
  "endAt": string;
  "intervalKindCode": "service_segment";
}

export interface AppTimeSettlementSourceDto {
  "sourceSegmentId": string;
  "participationIdentityId": string;
  "sessionId": string;
  "sourceSegmentRevision": number;
  "statusCode": string;
  "resultCode": string;
  "checkInAt": string;
  "checkOutAt": string | null;
  "allocationRevisionId": string | null;
  "allocationRevision": number;
  "exclusionReasonCode": string | null;
  "blockerCode": string | null;
}

export interface AppTimeSettlementSpecialIntervalDto {
  "mode": "exclude" | "manual" | "category";
  "category"?: "volunteer_service" | "training" | "organization" | "non_creditable";
}

export interface AppTimeSettlementSpecialIntervalsDto {
  "preparation": AppTimeSettlementSpecialIntervalDto;
  "duty": AppTimeSettlementSpecialIntervalDto;
  "travel": AppTimeSettlementSpecialIntervalDto;
}

export interface AppTimeSettlementWorkbenchDto {
  "contributionProof"?: AppContributionProofDto;
  "activityId": string;
  "run": (AppTimeSettlementRunDto | null);
  "draft": (AppTimeSettlementDraftDto | null);
  "latestRevision": (AppTimeSettlementRevisionDto | null);
  "ready": boolean;
  "blockers": AppTimeSettlementBlockerDto[];
}

export interface AppTimeShadowCategoryDto {
  "bucketId": string;
  "categoryCode": string;
  "calculatedSeconds": number | null;
  "recognizedSeconds": number;
  "manuallyAdjusted": boolean;
}

export interface AppTimeShadowItemDto {
  "participationIdentityId": string;
  "status": "matched" | "different" | "not_comparable";
  "reasons": string[];
  "legacyCalculatedSeconds": number | null;
  "legacyRecognizedSeconds": number | null;
  "calculatedDifferenceSeconds": number | null;
  "recognizedDifferenceSeconds": number | null;
  "categories": AppTimeShadowCategoryDto[];
}

export interface AppTimeShadowPageDto {
  "items": AppTimeShadowItemDto[];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface AppTimeShadowReportDto {
  "formatVersion": 1;
  "comparatorVersion": 1;
  "activityId": string;
  "settlementRunId": string;
  "settlementVersionId": string;
  "timeRevisionId": string;
  "legacyContentHash": string;
  "draftContentHash": string;
  "sourceSetHash": string;
  "bucketContentHash": string;
  "inputFingerprint": string;
  "summary": AppTimeShadowSummaryDto;
  "resultPage": AppTimeShadowPageDto;
}

export interface AppTimeShadowSummaryDto {
  "total": number;
  "matched": number;
  "different": number;
  "notComparable": number;
  "empty": boolean;
}

export interface AppUnlockAttendanceDto {
  "expectedSealId": string;
}

export interface AppUnlockAttendanceResultDto {
  "activityId": string;
  "supersededSealId": string;
}

export interface AppWithdrawMyActivityPublishReviewDto {
  "activityId": string;
}

export interface ApproveAppManagedRegistrationDto {
  "reviewNote"?: string;
}

export interface BindMyPhoneDto {
  "phone": string;
  "code": string;
  "stepUpToken": string;
}

export interface BindMyWechatDto {
  "code": string;
  "stepUpToken": string;
}

export interface BindMyWecomDto {
  "code": string;
  "state": string;
  "stepUpToken": string;
}

export interface BulkReviewAppManagedRegistrationsDto {
  "ids": string[];
  "reviewNote"?: string;
}

export interface CancelAppManagedRegistrationDto {
  "cancelReason"?: string;
}

export interface CancelAppMyRegistrationDto {
  "cancelReason"?: string;
}

export interface ChangeMyPasswordDto {
  "oldPassword": string;
  "newPassword": string;
}

export interface ChangeReviewContributionPolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
  "evaluatorVersion": number;
}

export interface ChangeReviewContributionPolicySelectionChangeDto {
  "scope": ChangeReviewContributionPolicySelectionScopeDto;
  "selection": ChangeReviewContributionPolicySelectionValueDto;
}

export interface ChangeReviewContributionPolicySelectionScopeDto {
  "layerCode": "activity" | "position";
  "sessionId"?: string;
  "sessionClientRef"?: string;
  "positionId"?: string;
  "positionClientRef"?: string;
}

export interface ChangeReviewContributionPolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (ChangeReviewContributionPolicyPointerDto | null);
}

export interface ChangeReviewDto {
  "operationKey": string;
  "confirmation": boolean;
  "expectedWorkflowRevision"?: number;
  "activityPatch": UpdateAppManagedActivityDto;
  "sessions": ChangeReviewSessionCollectionsDto;
  "positions": ChangeReviewSessionPositionCollectionsDto;
  "registrationForm"?: (ManagedRegistrationFormDefinitionInputDto | null);
  "qualificationRuleSets"?: ChangeReviewQualificationRuleSetCollectionsDto;
  "metricSelection"?: AppActivityMetricSelectionInputDto;
  "expectedMetricSelectionRevision"?: number;
  "timePolicySelectionChanges"?: ChangeReviewTimePolicySelectionChangeDto[];
  "expectedTimePolicySelectionRevision"?: number;
  "contributionPolicySelectionChanges"?: ChangeReviewContributionPolicySelectionChangeDto[];
  "expectedContributionPolicySelectionRevision"?: number;
}

export interface ChangeReviewQualificationRuleScopeDto {
  "sessionId": string | null;
  "positionId": string | null;
}

export interface ChangeReviewQualificationRuleSetCancelDto {
  "scope": ChangeReviewQualificationRuleScopeDto;
}

export interface ChangeReviewQualificationRuleSetCollectionsDto {
  "create": ChangeReviewQualificationRuleSetUpsertDto[];
  "update": ChangeReviewQualificationRuleSetUpsertDto[];
  "cancel": ChangeReviewQualificationRuleSetCancelDto[];
}

export interface ChangeReviewQualificationRuleSetUpsertDto {
  "scope": ChangeReviewQualificationRuleScopeDto;
  "rules": AppActivityQualificationRuleInputDto[];
}

export interface ChangeReviewSessionCancelDto {
  "sessionId": string;
}

export interface ChangeReviewSessionCollectionsDto {
  "create": ChangeReviewSessionCreateDto[];
  "update": ChangeReviewSessionUpdateDto[];
  "cancel": ChangeReviewSessionCancelDto[];
}

export interface ChangeReviewSessionCreateDto {
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationSupplement"?: string;
  "meetingPoint"?: string | null;
  "executionPoint"?: string | null;
  "evacuationPoint"?: string | null;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
  "checkInOpenAt": string;
  "checkInCloseAt": string;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
  "preparationStartAt"?: string | null;
  "locationRequired": boolean;
  "radiusMeters"?: number | null;
  "lateGraceMinutes"?: number;
  "earlyLeaveThresholdMinutes"?: number;
  "sortOrder"?: number;
  "clientRef"?: string;
}

export interface ChangeReviewSessionPositionCancelDto {
  "sessionId": string;
  "positionId": string;
}

export interface ChangeReviewSessionPositionCollectionsDto {
  "create": ChangeReviewSessionPositionCreateDto[];
  "update": ChangeReviewSessionPositionUpdateDto[];
  "cancel": ChangeReviewSessionPositionCancelDto[];
}

export interface ChangeReviewSessionPositionCreateDto {
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: boolean | null;
  "radiusMeters"?: number | null;
  "leaderMemberId"?: string | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder"?: number;
  "sessionId": string;
  "clientRef"?: string;
}

export interface ChangeReviewSessionPositionUpdateDto {
  "name"?: string;
  "attendanceRoleCode"?: string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: boolean | null;
  "radiusMeters"?: number | null;
  "leaderMemberId"?: string | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder"?: number;
  "sessionId": string;
  "positionId": string;
}

export interface ChangeReviewSessionUpdateDto {
  "name"?: string;
  "startAt"?: string;
  "endAt"?: string;
  "locationText"?: string;
  "locationSupplement"?: string;
  "meetingPoint"?: string | null;
  "executionPoint"?: string | null;
  "evacuationPoint"?: string | null;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
  "checkInOpenAt"?: string;
  "checkInCloseAt"?: string;
  "checkOutOpenAt"?: string;
  "checkOutCloseAt"?: string;
  "preparationStartAt"?: string | null;
  "locationRequired"?: boolean;
  "radiusMeters"?: number | null;
  "lateGraceMinutes"?: number;
  "earlyLeaveThresholdMinutes"?: number;
  "sortOrder"?: number;
  "sessionId": string;
}

export interface ChangeReviewTimePolicyPointerDto {
  "policyId": string;
  "versionId": string;
  "definitionHash": string;
}

export interface ChangeReviewTimePolicySelectionChangeDto {
  "scope": ChangeReviewTimePolicySelectionScopeDto;
  "selection": ChangeReviewTimePolicySelectionValueDto;
}

export interface ChangeReviewTimePolicySelectionScopeDto {
  "layerCode": "activity" | "session" | "position";
  "sessionId"?: string;
  "sessionClientRef"?: string;
  "positionId"?: string;
  "positionClientRef"?: string;
}

export interface ChangeReviewTimePolicySelectionValueDto {
  "mode": "inherit" | "explicit";
  "pointer": (ChangeReviewTimePolicyPointerDto | null);
}

export interface CommitAppManagedActivityAllocationBatchDto {
  "operationKey": string;
}

export interface CorrectAppManagedOnsitePunchDto {
  "operationKey": string;
  "reason": string;
}

export interface CreateAppManagedActivityDto {
  "operationKey"?: string;
  "title": string;
  "activityTypeCode": string;
  "allocationModeCode": "first_come" | "qualification_rank" | "lottery";
  "organizationId": string;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultLocationRequired"?: boolean;
  "defaultCheckInRadiusMeters"?: number | null;
  "archiveWaitingDays"?: number;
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
  "registrationSchema"?: Record<string, unknown>;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
}

export interface CreateAppManagedActivityInvitationDto {
  "memberId": string;
  "sessionId"?: Record<string, unknown> | null;
  "positionId"?: Record<string, unknown> | null;
  "expiresAt": string;
}

export interface CreateAppManagedActivityOnsiteParticipationDto {
  "operationKey": string;
  "memberId": string;
  "sessionId": string;
  "positionId"?: string;
  "reason": string;
}

export interface CreateAppManagedActivityPositionDto {
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder"?: number;
}

export interface CreateAppManagedActivitySessionDto {
  "code": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationSupplement"?: string;
  "meetingPoint"?: string | null;
  "executionPoint"?: string | null;
  "evacuationPoint"?: string | null;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
  "checkInOpenAt": string;
  "checkInCloseAt": string;
  "checkOutOpenAt": string;
  "checkOutCloseAt": string;
  "preparationStartAt"?: string | null;
  "locationRequired": boolean;
  "radiusMeters"?: number | null;
  "lateGraceMinutes"?: number;
  "earlyLeaveThresholdMinutes"?: number;
  "sortOrder"?: number;
}

export interface CreateAppManagedActivitySessionPositionDto {
  "code": string;
  "name": string;
  "attendanceRoleCode": string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: boolean | null;
  "radiusMeters"?: number | null;
  "leaderMemberId"?: string | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder"?: number;
}

export interface CreateAppManagedActivityVisitorDto {
  "operationKey": string;
  "confirmDuplicate"?: boolean;
  "sessionId": string;
  "name": string;
  "organization"?: Record<string, unknown> | null;
  "invitedByMemberId"?: Record<string, unknown> | null;
  "note"?: Record<string, unknown> | null;
}

export interface CreateAppManagedCollaboratorDto {
  "memberId": string;
  "canManageRegistrations": boolean;
  "canManageAttendance": boolean;
  "reason"?: string;
}

export interface CreateAppMeInsuranceDto {
  "insurerName": string;
  "policyNumber": string;
  "coverageStart"?: string;
  "coverageEnd": string;
}

export interface CreateAppMyRegistrationDto {
  "activityId": string;
  "activityPositionId"?: string;
  "extras"?: Record<string, unknown>;
}

export interface CreateAppTeamJoinApplicationDto {
  "targetOrganizationIds": string[];
}

export interface DeclineAppMyActivityInvitationDto {
  "operationKey": string;
  "reason"?: Record<string, unknown> | null;
}

export interface EarlyDepartureCloseAppManagedOnsitePunchDto {
  "participationIdentityId": string;
  "reason": string;
  "eventKey": string;
}

export interface EarlyDepartureCloseReceiptLookupDto {
  "status": "committed" | "unknown";
  "eventId"?: string;
  "occurredAt"?: string;
  "participationIdentityId"?: string;
  "actionCode"?: "early_departure_close";
}

export interface EarlyDepartureCloseReceiptQueryDto {
  "eventKey": string;
}

export interface IssueAppManagedAttendanceQrDto {
  "operationKey": string;
}

export interface ManagedRegistrationAnswerDto {
  "label": string;
  "displayValue": string;
}

export interface ManualAttendanceDto {
  "operationKey": string;
  "reason": string;
  "mode": "paper" | "short";
  "confirmed": boolean;
  "items": ManualAttendanceItemDto[];
}

export interface ManualAttendanceItemDto {
  "participationIdentityId": string;
  "checkInAt": string;
  "checkOutAt": string;
  "sourceCheckInEventId"?: string;
}

export interface MarkNotificationReadResponseDto {
  "read": boolean;
}

export interface NotificationReadDetailDto {
  "activityId"?: string;
  "id": string;
  "title": string;
  "body": string;
  "notificationTypeCode": string;
  "visibilityCode": string;
  "pinned": boolean;
  "read": boolean;
  "publishedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface NotificationReadListItemDto {
  "id": string;
  "title": string;
  "notificationTypeCode": string;
  "pinned": boolean;
  "read": boolean;
  "publishedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface NotificationUnreadCountDto {
  "unreadCount": number;
}

export interface PatchAppManagedActivityDto {
  "title"?: string;
  "activityTypeCode"?: string;
  "allocationModeCode"?: "first_come" | "qualification_rank" | "lottery";
  "organizationId"?: string;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultLocationRequired"?: boolean;
  "defaultCheckInRadiusMeters"?: number | null;
  "archiveWaitingDays"?: number;
  "startAt"?: string;
  "endAt"?: string;
  "location"?: string;
  "isOnline"?: boolean;
  "locationSupplement"?: string;
  "description"?: string;
  "capacity"?: number | null;
  "genderRequirementCode"?: string;
  "registrationDeadline"?: string | null;
  "registrationNotes"?: string;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationSchema"?: Record<string, unknown>;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
  "gradeCodes"?: string[];
  "expectedUpdatedAt"?: string;
}

export interface PostEndCheckoutItemDto {
  "participationIdentityId": string;
  "checkOutAt"?: string;
  "sourceCheckInEventId"?: string;
}

export interface PostEndCheckoutReceiptItemDto {
  "participationIdentityId": string;
  "eventId": string;
  "occurredAt": string;
  "receivedAt": string;
}

export interface PostEndCheckoutsDto {
  "operationKey": string;
  "reason": string;
  "items": PostEndCheckoutItemDto[];
}

export interface PostEndCheckoutsReceiptDto {
  "items": PostEndCheckoutReceiptItemDto[];
}

export interface PrepareAppManagedActivityAllocationBatchDto {
  "operationKey": string;
  "sessionId": string;
  "positionId"?: string | null;
}

export interface PutAppManagedActivityQualificationRulesDto {
  "expectedVersions"?: AppActivityQualificationExpectedVersionDto[];
  "ruleSets": AppActivityQualificationRuleSetInputDto[];
}

export interface RejectAppManagedRegistrationDto {
  "reviewNote": string;
}

export interface ResolveAttendanceQrReferenceDto {
  "qrToken": string;
}

export interface ResolvedAttendanceQrReferenceDto {
  "activityId": string;
  "sessionId": string;
  "actionCode": "check_in" | "check_out";
}

export interface RevokeAppManagedActivityInvitationDto {
  "reason": string;
}

export interface RevokeAppManagedAttendanceQrDto {
  "operationKey": string;
  "reason": string;
}

export interface SendMyPhoneCodeDto {
  "phone": string;
}

export interface SendMyPhoneCodeResponseDto {
  "expiresInSeconds": number;
}

export interface SetAppManagedActivityCoverDto {
  "expectedUpdatedAt"?: string;
  "attachmentId": string | null;
}

export interface SetAppManagedActivityGalleryDto {
  "expectedUpdatedAt"?: string;
  "attachmentIds": string[];
}

export interface SubmitAppInitialActivityPublishReviewDto {
  "operationKey": string;
  "confirmation": boolean;
  "expectedInitialDraftHash"?: string;
  "expectedRegistrationFormVersion"?: number | null;
}

export interface TransferAppManagedActivityInitiatorDto {
  "newInitiatorMemberId": string;
  "reason": string;
}

export interface TransferAppManagedActivityOwnerDto {
  "newOwnerMemberId": string;
  "reason": string;
  "retainPreviousOwnerAsCollaborator": boolean;
}

export interface UpdateAppManagedActivityDto {
  "title"?: string;
  "activityTypeCode"?: string;
  "allocationModeCode"?: "first_come" | "qualification_rank" | "lottery";
  "organizationId"?: string;
  "registrationModeCode"?: "open_apply" | "invitation_only" | "admin_only" | "paused";
  "visibilityCode"?: "internal" | "department" | "invitation";
  "defaultLocationRequired"?: boolean;
  "defaultCheckInRadiusMeters"?: number | null;
  "archiveWaitingDays"?: number;
  "startAt"?: string;
  "endAt"?: string;
  "location"?: string;
  "isOnline"?: boolean;
  "locationSupplement"?: string;
  "description"?: string;
  "capacity"?: number | null;
  "genderRequirementCode"?: string;
  "registrationDeadline"?: string | null;
  "registrationNotes"?: string;
  "isPublicRegistration"?: boolean;
  "requiresInsurance"?: boolean;
  "registrationSchema"?: Record<string, unknown>;
  "content"?: { "format"?: "markdown";
  "body"?: string };
  "locationLongitude"?: number;
  "locationLatitude"?: number;
}

export interface UpdateAppManagedActivityPositionDto {
  "name"?: string;
  "attendanceRoleCode"?: string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "description"?: string | null;
  "sortOrder"?: number;
}

export interface UpdateAppManagedActivitySessionDto {
  "name"?: string;
  "startAt"?: string;
  "endAt"?: string;
  "locationText"?: string;
  "locationSupplement"?: string;
  "meetingPoint"?: string | null;
  "executionPoint"?: string | null;
  "evacuationPoint"?: string | null;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
  "checkInOpenAt"?: string;
  "checkInCloseAt"?: string;
  "checkOutOpenAt"?: string;
  "checkOutCloseAt"?: string;
  "preparationStartAt"?: string | null;
  "locationRequired"?: boolean;
  "radiusMeters"?: number | null;
  "lateGraceMinutes"?: number;
  "earlyLeaveThresholdMinutes"?: number;
  "sortOrder"?: number;
}

export interface UpdateAppManagedActivitySessionPositionDto {
  "name"?: string;
  "attendanceRoleCode"?: string;
  "capacity"?: number | null;
  "startAt"?: string | null;
  "endAt"?: string | null;
  "genderRequirementCode"?: string | null;
  "locationRequired"?: boolean | null;
  "radiusMeters"?: number | null;
  "leaderMemberId"?: string | null;
  "description"?: string | null;
  "equipmentNotes"?: string | null;
  "sortOrder"?: number;
}

export interface UpdateAppMeInsuranceDto {
  "expectedVersion": number;
  "insurerName"?: string;
  "policyNumber"?: string;
  "coverageStart"?: string;
  "coverageEnd"?: string;
}

export interface UpdateAppSelfProfileDto {
  "nickname"?: string;
}

export interface UpdateAppTeamJoinTargetsDto {
  "targetOrganizationIds": string[];
}

export interface UpsertActivityFeedbackDto {
  "rating": number;
  "comment"?: string | null;
}

export interface VoidAppManagedActivityAllocationBatchDto {
  "operationKey": string;
  "reason": string;
}

export interface WechatQuotaItemDto {
  "templateId": string;
  "availableCount": number;
}

export interface WechatSubscriptionAckDto {
  "templateIds": string[];
}

export interface WechatSubscriptionAckResponseDto {
  "quotas": WechatQuotaItemDto[];
}

export interface WechatSubscriptionStatusResponseDto {
  "quotas": WechatQuotaItemDto[];
}
