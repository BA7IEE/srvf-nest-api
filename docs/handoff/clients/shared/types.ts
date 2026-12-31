// 由 scripts/generate-fe-client.ts 生成,请勿手改。
// 真相源:后端 live /api/docs-json;本文件派生自 docs/handoff/openapi.json 快照。
// surface: shared —— 被两个及以上 surface 共用的类型(唯一定义处)
// contractVersion: 0.72.0
// generatorVersion: 1.0.0
// inputDigest: sha256:cbdc7f924b184efe38d23f8730cdc820cd222045463bd5e1c900879f6ba5f557

/** 统一响应 envelope —— 全仓契约恒为 { code, message, data }。 */
export interface ApiEnvelope<T> {
  code: number;
  message: string;
  data: T;
}

/** 分页形状 —— 由 @ApiWrappedPageResponse 保证,items 元素类型逐接口指定。 */
export interface PageResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** 传输层由消费方注入 —— 生成器不产生任何网络与凭证代码。六个 surface 共用同一份定义。 */
export interface FetchRequest {
  method: string;
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
}

export type Fetcher = <T>(request: FetchRequest) => Promise<ApiEnvelope<T>>;

export interface ActivityPublishReviewResponseDto {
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
}

export interface AdminMetricBooleanConfigurationDto {
  "kindCode": "boolean";
  "unit": null | null;
}

export interface AdminMetricChoiceConfigurationDto {
  "kindCode": "single_choice";
  "unit": null | null;
  "options": AdminMetricChoiceOptionDto[];
}

export interface AdminMetricChoiceOptionDto {
  "code": string;
  "label": string;
}

export interface AdminMetricDecimalConfigurationDto {
  "kindCode": "non_negative_decimal";
  "unit": string;
  "scale": number;
  "minimum": string;
  "maximum": string;
}

export interface AdminMetricDefinitionV1Dto {
  "schemaVersion": 1;
  "code": string;
  "version": number;
  "name": string;
  "configuration": AdminMetricIntegerConfigurationDto | AdminMetricDecimalConfigurationDto | AdminMetricBooleanConfigurationDto | AdminMetricTextConfigurationDto | AdminMetricChoiceConfigurationDto;
}

export interface AdminMetricIntegerConfigurationDto {
  "kindCode": "non_negative_integer";
  "unit": string;
  "minimum": number;
  "maximum": number;
}

export interface AdminMetricSetDefinitionV1Dto {
  "schemaVersion": 1;
  "code": string;
  "version": number;
  "name": string;
  "items": AdminMetricSetItemDto[];
}

export interface AdminMetricSetItemDto {
  "key": string;
  "sortOrder": number;
  "required": boolean;
  "metricDefinitionId": string;
  "definitionHash": string;
}

export interface AdminMetricTextConfigurationDto {
  "kindCode": "short_text";
  "unit": null | null;
  "maxLength": number;
}

export interface AppManagedRegistrationFormDto {
  "version": number;
  "fields": AppManagedRegistrationFormFieldDto[];
}

export interface AppManagedRegistrationFormFieldDto {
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
  "governance"?: AppManagedRegistrationFormFieldGovernanceDto;
}

export interface AppManagedRegistrationFormFieldGovernanceDto {
  "purposeCode": "transport_logistics" | "accommodation_logistics" | "dietary_accommodation" | "equipment_clothing" | "activity_specific_note" | "file_confirmation";
  "dataClassCode": "ordinary" | "sensitive";
  "retentionPolicyCode": "activity_lifecycle";
  "maskingPolicyCode": "none";
  "prefillSourceCode": string | null;
}

export interface AppRegistrationFormChoiceDto {
  "value": string;
  "label": string;
}

export interface ConfirmEffectiveDto {
  "activityChange"?: ScheduleRootEditDto;
  "intent": "publish_now" | "change_now";
  "change"?: ScheduleEditDto;
  "confirmation": boolean;
  "expectedSnapshotHash": string;
  "operationKey": string;
}

export interface ConfirmUploadDto {
  "uploadToken": string;
  "checksum"?: string;
}

export interface ContentAttachmentDto {
  "id": string;
  "kind": string;
  "mime": string;
  "originalName": string;
  "size": number;
  "url"?: string | null;
}

export interface ContentReadDetailDto {
  "id": string;
  "title": string;
  "summary"?: Record<string, unknown> | null;
  "body": string;
  "contentTypeCode": string;
  "visibilityCode": string;
  "tags": string[];
  "coverImageUrl"?: string | null;
  "attachments": ContentAttachmentDto[];
  "pinned": boolean;
  "viewCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface ContentReadListItemDto {
  "id": string;
  "title": string;
  "summary"?: Record<string, unknown> | null;
  "contentTypeCode": string;
  "tags": string[];
  "coverImageUrl"?: string | null;
  "pinned": boolean;
  "viewCount": number;
  "publishedAt"?: Record<string, unknown> | null;
  "createdAt": string;
}

export interface ContributionPolicyCategoryRuleDto {
  "timeCategoryCode": "volunteer_service" | "training" | "organization" | "non_creditable";
  "durationBands": ContributionPolicyDurationBandDto[];
}

export interface ContributionPolicyDefinitionDto {
  "defaultResult": ContributionPolicyResultDto;
  "roleRules": ContributionPolicyRoleRuleDto[];
}

export interface ContributionPolicyDurationBandDto {
  "recognizedPoints": string;
  "explanationCode": string;
  "maxSecondsInclusive": number | null;
}

export interface ContributionPolicyResultDto {
  "recognizedPoints": string;
  "explanationCode": string;
}

export interface ContributionPolicyRoleRuleDto {
  "attendanceRoleCode": string;
  "categoryRules": ContributionPolicyCategoryRuleDto[];
}

export interface EffectiveComparisonDto {
  "organizationName": string;
  "visibilityCode": string;
  "registrationModeCode": string;
  "isOnline": boolean;
  "overview": EffectiveOverviewDto;
  "activityId": string;
  "title": string;
  "organizationId": string;
  "statusCode": string;
  "requiresInsurance": boolean;
  "isPublicRegistration": boolean;
  "sessions": EffectiveSessionDto[];
  "previousOverview": EffectiveOverviewDto;
  "before": EffectiveSessionDto[];
  "recipientCount": number;
  "snapshotHash": string;
}

export interface EffectiveOverviewDto {
  "startAt": string;
  "endAt": string;
  "location": string;
  "locationSupplement": string;
  "locationLongitude": string | null;
  "locationLatitude": string | null;
  "capacity": number | null;
}

export interface EffectivePreviewDto {
  "activityChange"?: ScheduleRootEditDto;
  "intent": "publish_now" | "change_now";
  "change"?: ScheduleEditDto;
}

export interface EffectiveReceiptDto {
  "receiptId": string;
  "activityId": string;
}

export interface EffectiveSessionDto {
  "sessionId": string;
  "name": string;
  "startAt": string;
  "endAt": string;
  "locationText": string;
  "locationSupplement": string;
  "capacity": number | null;
  "longitude": string | null;
  "latitude": string | null;
}

export interface EffectiveTargetDto {
  "organizationName": string;
  "visibilityCode": string;
  "registrationModeCode": string;
  "isOnline": boolean;
  "overview": EffectiveOverviewDto;
  "activityId": string;
  "title": string;
  "organizationId": string;
  "statusCode": string;
  "requiresInsurance": boolean;
  "isPublicRegistration": boolean;
  "sessions": EffectiveSessionDto[];
}

export interface EffectiveTargetsDto {
  "items": EffectiveTargetDto[];
}

export interface IdParamDto {
  "id": string;
}

export interface ManagedRegistrationFormDefinitionInputDto {
  "fields": ManagedRegistrationFormFieldInputDto[];
}

export interface ManagedRegistrationFormFieldGovernanceInputDto {
  "purposeCode": "transport_logistics" | "accommodation_logistics" | "dietary_accommodation" | "equipment_clothing" | "activity_specific_note" | "file_confirmation";
  "dataClassCode": "ordinary" | "sensitive";
  "retentionPolicyCode": "activity_lifecycle";
  "maskingPolicyCode": "none";
  "prefillSourceCode": string | null;
}

export interface ManagedRegistrationFormFieldInputDto {
  "fieldCode": string;
  "typeCode": "short_text" | "long_text" | "number" | "date" | "single_choice" | "multi_choice" | "file" | "confirmation";
  "label": string;
  "helpText"?: string | null;
  "required": boolean;
  "visibilityCode": "self_and_registration_staff" | "self_and_owner" | "self_only";
  "exportable": boolean;
  "sortOrder": number;
  "minValue"?: number | null;
  "maxValue"?: number | null;
  "minLength"?: number | null;
  "maxLength"?: number | null;
  "maxSelections"?: number | null;
  "options"?: RegistrationFormChoiceInputDto[] | null;
  "governance"?: (ManagedRegistrationFormFieldGovernanceInputDto | null);
}

export interface PageResultDto {
  "items": unknown[][];
  "total": number;
  "page": number;
  "pageSize": number;
}

export interface PutAppManagedRegistrationFormDto {
  "form": (ManagedRegistrationFormDefinitionInputDto | null);
}

export interface RegistrationAttachmentDto {
  "id": string;
  "label": string;
  "originalName": string;
  "sizeBytes": number;
}

export interface RegistrationFormChoiceInputDto {
  "value": string;
  "label": string;
}

export interface ReviewMetricDefinitionDto {
  "id": string;
  "definitionHash": string;
  "definition": AdminMetricDefinitionV1Dto;
}

export interface ReviewMetricSetDto {
  "id": string;
  "code": string;
  "version": number;
  "schemaVersion": 1;
  "definitionHash": string;
  "definition": AdminMetricSetDefinitionV1Dto;
  "metrics": ReviewMetricDefinitionDto[];
}

export interface ScheduleEditDto {
  "sessionId": string;
  "startAt"?: string;
  "endAt"?: string;
  "locationText"?: string;
  "locationSupplement"?: string;
  "longitude"?: number | null;
  "latitude"?: number | null;
  "capacity"?: number | null;
}

export interface ScheduleRootEditDto {
  "startAt"?: string;
  "endAt"?: string;
  "location"?: string;
  "locationSupplement"?: string;
  "locationLongitude"?: number;
  "locationLatitude"?: number;
  "capacity"?: number | null;
}

export interface UploadUrlResponseDto {
  "key": string;
  "uploadUrl": string;
  "uploadHeaders": Record<string, unknown>;
  "uploadMethod": "PUT" | "POST";
  "expiresAt": string;
  "uploadToken": string;
}

export interface UserLinkedMemberDto {
  "memberNo": string;
  "realName": string;
  "nickname"?: Record<string, unknown> | null;
  "label": string;
}

export interface UserResponseDto {
  "id": string;
  "username": string;
  "email"?: Record<string, unknown> | null;
  "nickname"?: Record<string, unknown> | null;
  "avatarKey"?: Record<string, unknown> | null;
  "role": "SUPER_ADMIN" | "ADMIN" | "USER";
  "status": "ACTIVE" | "DISABLED";
  "createdAt": string;
  "lastLoginAt"?: Record<string, unknown> | null;
  "updatedAt": string;
  "memberId"?: Record<string, unknown> | null;
  "member"?: (UserLinkedMemberDto | null);
}
