// 由 scripts/generate-fe-client.ts 生成,请勿手改。
// surface: Admin 管理后台
// contractVersion: 0.72.0
// generatorVersion: 1.0.0
// inputDigest: sha256:77c28b2f2db17646ee3f4988a5eab7070d7894c29bd96b31efe534c00983fe3d
//
// ⚠️ 本文件**只有类型与调用签名**:不含 baseURL、不含令牌、不含任何鉴权逻辑。
//    登录态怎么带、令牌怎么刷新,由消费方在注入的 Fetcher 里自理
//    (登录/刷新的三步接线见 docs/handoff/admin-web.md §3.1)。

import type {
  ApiEnvelope,
  PageResult,
  FetchRequest,
  Fetcher,
  ActionStateBatchDto,
  ActionStateBatchResponseDto,
  ActionStateItemDto,
  ActionStateResultItemDto,
  ActivityDetailResponseDto,
  ActivityFeedbackAggregateDto,
  ActivityFeedbackRatingBucketDto,
  ActivityListItemDto,
  ActivityOptionItemDto,
  ActivityOptionsResponseDto,
  ActivityParticipationSummaryDto,
  ActivityPositionResponseDto,
  ActivityPublishReviewReferencedContributionPolicyDto,
  ActivityPublishReviewReferencedPoliciesResponseDto,
  ActivityPublishReviewReferencedTimePolicyDto,
  ActivityPublishReviewResponseDto,
  ActivityReconciliationDto,
  ActivityReconciliationRegisteredParticipantDto,
  ActivityReconciliationTemporaryParticipantDto,
  ActivityRegistrationActivityPositionDto,
  ActivityRegistrationCountsDto,
  ActivityRegistrationListItemDto,
  ActivityRegistrationResponseDto,
  ActivityResponseDto,
  ActivityResponsibilitiesResponseDto,
  ActivityResponsibilityAssignmentDto,
  ActivityResponsibilityMemberDto,
  AddAllActiveCoverageResultDto,
  AddTeamInsuranceCoverageDto,
  AdminActivateTimePolicyVersionDto,
  AdminActivityAuthoringOptionDto,
  AdminActivityCheckInListItemDto,
  AdminActivityCheckInMemberDto,
  AdminActivityContributionPolicyPointerDto,
  AdminActivityContributionPolicySelectionChangeDto,
  AdminActivityContributionPolicySelectionItemDto,
  AdminActivityContributionPolicySelectionResponseDto,
  AdminActivityContributionPolicySelectionResultDto,
  AdminActivityContributionPolicySelectionScopeDto,
  AdminActivityContributionPolicySelectionValueDto,
  AdminActivityFeedbackListItemDto,
  AdminActivityFeedbackSummaryDto,
  AdminActivityMetricCommandResponseDto,
  AdminActivityMetricDefinitionResponseDto,
  AdminActivityMetricRuleBindingResultDto,
  AdminActivityMetricSelectionInputDto,
  AdminActivityMetricSelectionResponseDto,
  AdminActivityMetricSelectionResultDto,
  AdminActivityMetricSetPointerDto,
  AdminActivityMetricSetResponseDto,
  AdminActivityMetricVersionCommandDto,
  AdminActivityPublishReviewReadResponseDto,
  AdminActivityRegistrationsPageDto,
  AdminActivityTemplateDefinitionV1Dto,
  AdminActivityTemplateDefinitionV2Dto,
  AdminActivityTemplateDefinitionV3Dto,
  AdminActivityTemplateDefinitionV4Dto,
  AdminActivityTemplateDefinitionV5Dto,
  AdminActivityTemplateFamilySummaryDto,
  AdminActivityTemplateVersionCommandDto,
  AdminActivityTemplateVersionCommandResultDto,
  AdminActivityTemplateVersionResponseDto,
  AdminActivityTemplateVersionSummaryDto,
  AdminActivityTimePolicyPointerDto,
  AdminActivityTimePolicySelectionChangeDto,
  AdminActivityTimePolicySelectionItemDto,
  AdminActivityTimePolicySelectionResponseDto,
  AdminActivityTimePolicySelectionResultDto,
  AdminActivityTimePolicySelectionScopeDto,
  AdminActivityTimePolicySelectionValueDto,
  AdminAttendanceSettlementListItemDto,
  AdminContributionProofDto,
  AdminContributionProofEvaluationDto,
  AdminCreateActivityMetricDefinitionDto,
  AdminCreateActivityMetricRuleBindingDto,
  AdminCreateActivityMetricSetDto,
  AdminCreateActivityTemplateVersionDto,
  AdminCreateDirectActivityDto,
  AdminCreateSimpleActivityDto,
  AdminCreateTimePolicyDto,
  AdminCreateTimePolicyVersionDto,
  AdminMeResponseDto,
  AdminMetricBooleanConfigurationDto,
  AdminMetricChoiceConfigurationDto,
  AdminMetricChoiceOptionDto,
  AdminMetricDecimalConfigurationDto,
  AdminMetricDefinitionV1Dto,
  AdminMetricIntegerConfigurationDto,
  AdminMetricSetDefinitionV1Dto,
  AdminMetricSetItemDto,
  AdminMetricTextConfigurationDto,
  AdminMyActivityPublishReviewWithdrawalDto,
  AdminMyPendingActivityPublishReviewDto,
  AdminParticipationLedgerEntryDto,
  AdminParticipationTimeProofItemDto,
  AdminParticipationTimeProofResponseDto,
  AdminPatchActivityContributionPolicySelectionDto,
  AdminPatchActivityTimePolicySelectionDto,
  AdminRegistrationExpandedActivityDto,
  AdminRegistrationExpandedMemberDto,
  AdminRegistrationListItemDto,
  AdminRetireTimePolicyVersionDto,
  AdminSaveActivityPlaceDto,
  AdminSaveSimpleActivityDto,
  AdminSavedActivityPlaceDto,
  AdminSelectActivityMetricSetDto,
  AdminSettlementActivitySummaryDto,
  AdminSettlementApproveCommandDto,
  AdminSettlementContributionChangeDto,
  AdminSettlementFirstApproveCommandDto,
  AdminSettlementFrozenResultDto,
  AdminSettlementFrozenResultsPageDto,
  AdminSettlementFrozenTimeBucketDto,
  AdminSettlementPostingBatchDto,
  AdminSettlementResultMemberDto,
  AdminSettlementResultSessionDto,
  AdminSettlementReturnCommandDto,
  AdminSettlementReviewDetailDto,
  AdminSettlementReviewDiffDto,
  AdminSettlementReviewGapDto,
  AdminSettlementReviewResponseDto,
  AdminSettlementReviewVersionDto,
  AdminSettlementSealRevisionDto,
  AdminSettlementSubmitterDto,
  AdminSimpleActivityCreationResultDto,
  AdminSimpleActivityInstanceDto,
  AdminSimpleActivityPlaceDto,
  AdminSimpleDraftPolicyDto,
  AdminSimpleDraftPositionDto,
  AdminSimpleDraftResponseDto,
  AdminSimpleDraftReviewDto,
  AdminSimpleDraftSessionDto,
  AdminSimpleInlinePlaceDto,
  AdminSimpleOrganizationOptionDto,
  AdminSimplePlaceCoordinateDto,
  AdminSimpleTemplateFamilyOptionDto,
  AdminSimpleTemplateVersionOptionDto,
  AdminSubmitSimpleActivityReviewDto,
  AdminTemplateActivityDefinitionDto,
  AdminTemplateContributionPolicyExplicitSelectionDto,
  AdminTemplateContributionPolicyPositionOverrideDto,
  AdminTemplateContributionPolicySelectionDto,
  AdminTemplateEditorOptionsDto,
  AdminTemplateFormChoiceDto,
  AdminTemplateFormFieldDto,
  AdminTemplateFormGovernanceDto,
  AdminTemplatePositionDefinitionDto,
  AdminTemplateRegistrationFormDto,
  AdminTemplateSessionDefinitionDto,
  AdminTemplateTimePolicyPositionOverrideDto,
  AdminTemplateTimePolicySelectionDto,
  AdminTemplateTimePolicySessionOverrideDto,
  AdminTimePolicyCommandResponseDto,
  AdminTimePolicyResponseDto,
  AdminTimePolicyVersionResponseDto,
  AdminTimePolicyVersionSummaryDto,
  AdminUpdateActivityMetricDefinitionDto,
  AdminUpdateActivityMetricSetDto,
  AdminUpdateActivityTemplateVersionDto,
  AdminWithdrawMyActivityPublishReviewDto,
  AnnouncementImportRequestDto,
  AnnouncementImportResultDto,
  AppManagedRegistrationFormDto,
  AppManagedRegistrationFormFieldDto,
  AppManagedRegistrationFormFieldGovernanceDto,
  AppRegistrationFormChoiceDto,
  ApproveActivityPublishReviewDto,
  ApproveRegistrationDto,
  AssignLegacyActivityInitiatorDto,
  AttachmentResponseDto,
  AuthzDecisionDto,
  BatchCreateRoleBindingsDto,
  BatchCreateRoleBindingsResponseDto,
  BatchMarkThresholdDto,
  BatchMarkThresholdMatchDto,
  BatchMarkThresholdResultDto,
  BatchMarkThresholdRowResultDto,
  BindMemberAccountDto,
  BulkGrantAccountItemDto,
  BulkGrantAccountResultItemDto,
  BulkGrantMemberAccountsDto,
  BulkGrantMemberAccountsResponseDto,
  BulkGrantSummaryDto,
  BulkReviewFailureDto,
  BulkReviewRegistrationsDto,
  BulkReviewRegistrationsResponseDto,
  CancelActivityDto,
  CancelRegistrationDto,
  CertificateEvidenceUrlsResponseDto,
  CertificateListItemDto,
  CertificateRecognitionIssuerInputDto,
  CertificateRecognitionIssuerResponseDto,
  CertificateRecognitionPolicyListResponseDto,
  CertificateRecognitionPolicyResponseDto,
  CertificateResponseDto,
  CertificateStandardDisplayDto,
  CertificateStandardOptionIssuerDto,
  CertificateStandardOptionItemDto,
  CertificateStandardOptionPolicyDto,
  CertificateStandardOptionsResponseDto,
  CertificateStandardResponseDto,
  CertificateWorkbenchItemDto,
  CertificateWorkbenchStatsDto,
  ClaimLegacyActivityDto,
  ClaimStandardSummaryDto,
  ConfirmEffectiveDto,
  ConfirmUploadDto,
  ContentAdminDetailDto,
  ContentAdminListItemDto,
  ContentAttachmentConfirmDto,
  ContentAttachmentDto,
  ContentAttachmentUploadUrlDto,
  ContributionPolicyCategoryRuleDto,
  ContributionPolicyDefinitionDto,
  ContributionPolicyDurationBandDto,
  ContributionPolicyResultDto,
  ContributionPolicyRoleRuleDto,
  CorrectMemberIdentityDto,
  CreateActivityCollaboratorDto,
  CreateActivityDto,
  CreateActivityPositionDto,
  CreateAttachmentDto,
  CreateCertificateDto,
  CreateCertificateRecognitionPolicyDto,
  CreateCertificateStandardDto,
  CreateContentDto,
  CreateEmergencyContactDto,
  CreateMemberDto,
  CreateMemberProfileDto,
  CreateMembershipDto,
  CreateNotificationDto,
  CreateOrganizationDto,
  CreatePositionAssignmentDto,
  CreatePositionDto,
  CreatePositionRuleDto,
  CreateRecruitmentCycleDto,
  CreateRegistrationDto,
  CreateRoleBindingDto,
  CreateSupervisionAssignmentDto,
  CreateTeamInsurancePolicyDto,
  CreateTeamJoinCycleDto,
  CreateUserDto,
  DashboardActivitiesSummaryDto,
  DashboardActivityPublishReviewsSummaryDto,
  DashboardRegistrationsSummaryDto,
  DashboardSummaryResponseDto,
  DurationHistogramDto,
  EffectiveComparisonDto,
  EffectiveOverviewDto,
  EffectivePreviewDto,
  EffectiveReceiptDto,
  EffectiveSessionDto,
  EffectiveTargetDto,
  EffectiveTargetsDto,
  EmergencyContactInputDto,
  EmergencyContactResponseDto,
  EvaluateRecruitmentApplicationDto,
  EvaluateTeamJoinApplicationDto,
  ExplainAuthzBatchDto,
  ExplainAuthzBatchResponseDto,
  ExplainAuthzDto,
  ExplainAuthzResponseDto,
  ExplainBatchItemDto,
  ExplainBatchResultItemDto,
  ExplainResourceRefDto,
  ExplainTargetUserDto,
  ExportRecruitmentApplicationsDto,
  GateStatusDto,
  GenerateUploadUrlDto,
  GrantAccountReviewDto,
  GrantAccountReviewResultDto,
  GrantMemberAccountDto,
  GrantMemberAccountResponseDto,
  GroupRosterMemberDto,
  GroupRosterOptionDto,
  IdCardImageUrlResponseDto,
  IdParamDto,
  ImportOrganizationRowDto,
  ImportOrganizationRowResultDto,
  ImportPositionRowDto,
  ImportPositionRowResultDto,
  ImportRowIssueDto,
  ImportSummaryDto,
  ImportSupervisionRowDto,
  ImportSupervisionRowResultDto,
  JoinTeamJoinApplicationDto,
  ManagedRegistrationFormDefinitionInputDto,
  ManagedRegistrationFormFieldGovernanceInputDto,
  ManagedRegistrationFormFieldInputDto,
  MarkGateDto,
  MarkThresholdDto,
  MatchedGrantDto,
  MedicalNoteItemDto,
  MemberAudienceTagDto,
  MemberAudienceTagsResponseDto,
  MemberContributionSummaryDto,
  MemberInsuranceAdminResponseDto,
  MemberInsuranceOverviewResponseDto,
  MemberInsuranceOverviewSelfItemDto,
  MemberInsuranceOverviewSummaryDto,
  MemberInsuranceOverviewTeamItemDto,
  MemberInsuranceWorkbenchItemDto,
  MemberInsuranceWorkbenchMemberDto,
  MemberOffboardActivityClosureDto,
  MemberOffboardActivityImpactItemDto,
  MemberOffboardImpactResponseDto,
  MemberOffboardRegistrationImpactItemDto,
  MemberOffboardResponseDto,
  MemberOfficialPortraitDto,
  MemberOptionItemDto,
  MemberOptionsResponseDto,
  MemberParticipationLedgerTotalsDto,
  MemberParticipationSummaryDto,
  MemberPhoneChallengeResponseDto,
  MemberPhoneChangeDto,
  MemberPhoneIsolationDto,
  MemberPhoneReviewDto,
  MemberPhoneReviewResponseDto,
  MemberProfileResponseDto,
  MemberResponseDto,
  MembershipConflictItemDto,
  MembershipConflictsResponseDto,
  MembershipExpandedMemberDto,
  MembershipExpandedOrganizationDto,
  MembershipResponseDto,
  MoveOrganizationDto,
  NotificationAdminDetailDto,
  NotificationAdminListItemDto,
  NotificationSmsSendResultDto,
  NotificationWecomReplayItemDto,
  NotificationWecomReplayResultDto,
  OrganizationOptionItemDto,
  OrganizationOptionsResponseDto,
  OrganizationReadDto,
  OrganizationResponseDto,
  OrganizationSupervisorDto,
  OrganizationTreeNodeDto,
  OrganizationTreeOptionItemDto,
  OrganizationTreeWithSummaryNodeDto,
  PageResultDto,
  ParticipationOverviewMonthDto,
  ParticipationOverviewResponseDto,
  PositionAssignmentExpandedMemberDto,
  PositionAssignmentExpandedOrganizationDto,
  PositionAssignmentExpandedPositionDto,
  PositionAssignmentPreviewResponseDto,
  PositionAssignmentResponseDto,
  PositionAssignmentViolationDto,
  PositionOptionItemDto,
  PositionOptionsResponseDto,
  PositionResponseDto,
  PositionRuleResponseDto,
  PreviewPositionAssignmentDto,
  PromotePrecheckResultDto,
  PromotePrecheckRowDto,
  PromoteResultDto,
  PromoteSingleResultDto,
  PromoteSkippedItemDto,
  PromotedItemDto,
  PublicityListItemDto,
  PublicityListResponseDto,
  PublishActivityDto,
  PublishActivityWithAudienceTagsDto,
  PutAppManagedRegistrationFormDto,
  QualificationFlagResponseDto,
  RecruitmentApplicationAdminDto,
  RecruitmentCertificateClaimAdminDto,
  RecruitmentCertificateClaimImageUrlsResponseDto,
  RecruitmentCertificateClaimListResponseDto,
  RecruitmentCycleResponseDto,
  RecruitmentCycleStatsDto,
  RecruitmentStatsEvaluationDto,
  RecruitmentStatsIssuanceDto,
  RecruitmentStatsPendingDto,
  RecruitmentStatsThresholdDto,
  RecruitmentStatsThresholdItemDto,
  RecruitmentStatsTodayDto,
  RegistrationAttachmentDto,
  RegistrationFormChoiceInputDto,
  RegistrationSessionApproveDto,
  RegistrationSessionRejectDto,
  RegistrationSessionReviewReceiptDto,
  RegistrationSessionReviewTargetDto,
  RejectCertificateDto,
  RejectRegistrationDto,
  ReplaceMemberAudienceTagsDto,
  ReplayNotificationWecomDto,
  ResetUserPasswordDto,
  ResolveLabelRefDto,
  ResolveLabelsDto,
  ResolveLabelsResponseDto,
  ResolveRecruitmentApplicationDto,
  ResolvedResourceDto,
  ReturnActivityPublishReviewDto,
  ReviewCertificateClaimDto,
  ReviewMemberInsuranceDto,
  ReviewMetricDefinitionDto,
  ReviewMetricSetDto,
  RevokeCertificateClaimReviewDto,
  RoleBindingBatchItemResultDto,
  RoleBindingBatchSummaryDto,
  RoleBindingExpandedPrincipalDto,
  RoleBindingExpandedRoleDto,
  RoleBindingPreviewConflictDto,
  RoleBindingPreviewResponseDto,
  RoleBindingResolvedScopeDto,
  RoleBindingResponseDto,
  RosterContactRequestDto,
  RosterContactResponseDto,
  ScheduleEditDto,
  ScheduleRootEditDto,
  SendNotificationSmsDto,
  SetActivityCoverDto,
  SetActivityGalleryDto,
  SetContentCoverDto,
  SupervisedRosterMemberDto,
  SupervisedRosterOptionDto,
  SupervisionAssignmentResponseDto,
  SupervisionCoveragePreviewDto,
  SupervisionCoveragePreviewResponseDto,
  SupervisionExpandedOrganizationDto,
  SupervisionExpandedSupervisorDto,
  SupervisionScopeEntryDto,
  TeamInsuranceCoverageResponseDto,
  TeamInsurancePolicyResponseDto,
  TeamJoinApplicationAdminDto,
  TeamJoinCycleResponseDto,
  TimePolicyDefinitionDto,
  TimePolicyEvidenceDto,
  TimePolicyManualAdjustmentDto,
  TimePolicyRoleMappingDto,
  TimePolicyRoundingDto,
  TimePolicySpecialIntervalDto,
  TimePolicySpecialIntervalsDto,
  TransferActivityOwnerDto,
  TransferMembershipDto,
  UpdateActivityDto,
  UpdateActivityPositionDto,
  UpdateAttachmentDto,
  UpdateCertificateDto,
  UpdateCertificateRecognitionPolicyDto,
  UpdateCertificateRecognitionPolicyStatusDto,
  UpdateCertificateStandardDto,
  UpdateCertificateStandardStatusDto,
  UpdateContentDto,
  UpdateEmergencyContactDto,
  UpdateMemberAccountStatusDto,
  UpdateMemberDto,
  UpdateMemberProfileDto,
  UpdateMemberStatusDto,
  UpdateMembershipDto,
  UpdateNotificationDto,
  UpdateOrganizationDto,
  UpdateOrganizationStatusDto,
  UpdatePositionDto,
  UpdatePositionRuleDto,
  UpdateRecruitmentApplicationDto,
  UpdateRecruitmentCycleDto,
  UpdateRoleBindingDto,
  UpdateSupervisionAssignmentDto,
  UpdateTeamInsurancePolicyDto,
  UpdateTeamJoinCycleDto,
  UpdateUserDto,
  UpdateUserRoleDto,
  UpdateUserStatusDto,
  UploadUrlResponseDto,
  UpsertWechatSubscribeTemplateDto,
  UserLinkedMemberDto,
  UserOptionItemDto,
  UserOptionsResponseDto,
  UserResponseDto,
  VerifyCertificateDto,
  VoidMemberOfficialPortraitDto,
  WechatSubscribeTemplateDto,
  WechatSubscribeTemplateListItemDto,
  WithdrawTeamJoinEvaluationDto,
  WorkbenchMemberSummaryDto,
  WorkbenchStandardSummaryDto,
} from './types';

export type { ApiEnvelope, PageResult, FetchRequest, Fetcher };

export function createAdminClient(fetcher: Fetcher) {
  return {
    /** 列出活动(分页 + 多字段过滤;Q-A7 USER 强制只见 published/completed,忽略入参 statusCode) [auth] */
    ActivitiesControllerList(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "activityTypeCode"?: string; "organizationId"?: string; "isPublicRegistration"?: boolean; "q"?: string; "dateFrom"?: string; "dateTo"?: string; "includeDescendants"?: boolean; "includeStats"?: boolean; "includeArchived"?: boolean; "initiatedByMe"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": ActivityListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": ActivityListItemDto[] }>({ method: "GET", path: "/api/admin/v1/activities", query });
    },
    /** 创建活动(initial statusCode=draft;禁 statusCode / audit 字段) [rbac: activity.create.record] */
    ActivitiesControllerCreate(body: CreateActivityDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "POST", path: "/api/admin/v1/activities", body });
    },
    /** 本人直接创建可选的已启用活动类型，与队员端同源 [auth] */
    AdminSimpleActivitiesControllerActivityTypes(): Promise<ApiEnvelope<AdminActivityAuthoringOptionDto[]>> {
      return fetcher<AdminActivityAuthoringOptionDto[]>({ method: "GET", path: "/api/admin/v1/activities/activity-type-options" });
    },
    /** 本人从精确模板原子创建单场次草稿 [rbac: activity.create.record] */
    AdminSimpleActivitiesControllerCreate(body: AdminCreateSimpleActivityDto): Promise<ApiEnvelope<AdminSimpleActivityCreationResultDto>> {
      return fetcher<AdminSimpleActivityCreationResultDto>({ method: "POST", path: "/api/admin/v1/activities/from-template", body });
    },
    /** 活动选择器投影(q 模糊 title;USER 强制只见 published/completed) [auth] */
    ActivitiesControllerOptions(query?: { "q"?: string; "statusCode"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "limit"?: number; "includeArchived"?: boolean; "initiatedByMe"?: boolean }): Promise<ApiEnvelope<ActivityOptionsResponseDto>> {
      return fetcher<ActivityOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/activities/options", query });
    },
    /** 当前正式成员本人可发起组织，不授予 GLOBAL 权限 [auth] */
    AdminSimpleActivitiesControllerOrganizationOptions(): Promise<ApiEnvelope<AdminSimpleOrganizationOptionDto[]>> {
      return fetcher<AdminSimpleOrganizationOptionDto[]>({ method: "GET", path: "/api/admin/v1/activities/organization-options" });
    },
    /** 本人不使用模板，原子创建单场次、单岗位草稿 [rbac: activity.create.record] */
    AdminSimpleActivitiesControllerCreateDirect(body: AdminCreateDirectActivityDto): Promise<ApiEnvelope<AdminSimpleActivityCreationResultDto>> {
      return fetcher<AdminSimpleActivityCreationResultDto>({ method: "POST", path: "/api/admin/v1/activities/simple-direct", body });
    },
    /** 本人可发起组织的安全模板版本摘要，与 App 同源 [auth] */
    AdminSimpleActivitiesControllerTemplateOptions(query: { "page"?: number; "pageSize"?: number; "organizationId": string }): Promise<ApiEnvelope<PageResultDto & { "items": AdminSimpleTemplateVersionOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminSimpleTemplateVersionOptionDto[] }>({ method: "GET", path: "/api/admin/v1/activities/template-version-options", query });
    },
    /** 分页查看活动 GPS 打卡证据 [rbac: attendance.read.sheet] */
    AdminActivityCheckInsControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityCheckInListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityCheckInListItemDto[] }>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/check-ins`, query });
    },
    /** 查看活动评价均分、直方图与评价率 [rbac: attendance.read.sheet] */
    AdminActivityFeedbacksControllerSummary(activityId: string): Promise<ApiEnvelope<AdminActivityFeedbackSummaryDto>> {
      return fetcher<AdminActivityFeedbackSummaryDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/feedback-summary` });
    },
    /** 分页查看活动评价与评价人摘要 [rbac: attendance.read.sheet] */
    AdminActivityFeedbacksControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityFeedbackListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityFeedbackListItemDto[] }>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/feedbacks`, query });
    },
    /** 活动已生效参与账本（分页） [rbac: attendance.read.sheet] */
    AdminActivityParticipationControllerParticipationLedger(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AdminParticipationLedgerEntryDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminParticipationLedgerEntryDto[] }>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/participation-ledger`, query });
    },
    /** 活动参与合计(报名状态/实到/到场率/approved 时长与贡献/固定时长桶；需同时持 attendance.read.sheet 与 activity-registration.read.record，按活动资源范围判定) [auth] */
    AdminActivityParticipationControllerParticipationSummary(activityId: string): Promise<ApiEnvelope<ActivityParticipationSummaryDto>> {
      return fetcher<ActivityParticipationSummaryDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/participation-summary` });
    },
    /** 活动岗位列表(sortOrder/createdAt/id 升序) [auth] */
    AdminActivityPositionsControllerList(activityId: string): Promise<ApiEnvelope<ActivityPositionResponseDto[]>> {
      return fetcher<ActivityPositionResponseDto[]>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/positions` });
    },
    /** 创建活动岗位 [rbac: activity.update.record] */
    AdminActivityPositionsControllerCreate(activityId: string, body: CreateActivityPositionDto): Promise<ApiEnvelope<ActivityPositionResponseDto>> {
      return fetcher<ActivityPositionResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/positions`, body });
    },
    /** 活动岗位详情(软删/跨活动统一 20002) [auth] */
    AdminActivityPositionsControllerFindOne(activityId: string, activityPositionId: string): Promise<ApiEnvelope<ActivityPositionResponseDto>> {
      return fetcher<ActivityPositionResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/positions/${activityPositionId}` });
    },
    /** 部分更新活动岗位(容量锁后重读) [rbac: activity.update.record] */
    AdminActivityPositionsControllerUpdate(activityId: string, activityPositionId: string, body: UpdateActivityPositionDto): Promise<ApiEnvelope<ActivityPositionResponseDto>> {
      return fetcher<ActivityPositionResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/positions/${activityPositionId}`, body });
    },
    /** 软删活动岗位(pending/pass/waitlisted 报名守卫) [rbac: activity.update.record] */
    AdminActivityPositionsControllerSoftDelete(activityId: string, activityPositionId: string): Promise<ApiEnvelope<ActivityPositionResponseDto>> {
      return fetcher<ActivityPositionResponseDto>({ method: "DELETE", path: `/api/admin/v1/activities/${activityId}/positions/${activityPositionId}` });
    },
    /** 活动报名×实到核对(completed only；pass 逐人 attended/no-show + 临时参加名单；需同时持 attendance.read.sheet 与 activity-registration.read.record，按活动资源范围判定) [auth] */
    AdminActivityParticipationControllerReconciliation(activityId: string): Promise<ApiEnvelope<ActivityReconciliationDto>> {
      return fetcher<ActivityReconciliationDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/reconciliation` });
    },
    /** 列出该活动所有报名(分页;含已取消 / 已拒绝) [rbac: activity-registration.read.record] */
    ActivityRegistrationsAdminControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "q"?: string; "memberQ"?: string; "activityQ"?: string; "memberId"?: string; "activityId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "dateFrom"?: string; "dateTo"?: string; "expand"?: string; "reviewPendingOnly"?: boolean }): Promise<ApiEnvelope<AdminActivityRegistrationsPageDto>> {
      return fetcher<AdminActivityRegistrationsPageDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/registrations`, query });
    },
    /** ADMIN 代报名(Q-A3 与 USER 自助拆开;必填 memberId;校验 capacity + 公开报名 + 未重复) [rbac: activity-registration.create.record] */
    ActivityRegistrationsAdminControllerCreate(activityId: string, body: CreateRegistrationDto): Promise<ApiEnvelope<ActivityRegistrationResponseDto>> {
      return fetcher<ActivityRegistrationResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/registrations`, body });
    },
    /** 批量审核通过(ids 1–100；逐条独立事务/判权/capacity/audit/通知；部分成功) [rbac: activity-registration.approve.record] */
    ActivityRegistrationsAdminControllerBulkApprove(activityId: string, body: BulkReviewRegistrationsDto): Promise<ApiEnvelope<BulkReviewRegistrationsResponseDto>> {
      return fetcher<BulkReviewRegistrationsResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/bulk-approve`, body });
    },
    /** 批量审核拒绝(ids 1–100；逐条独立事务/判权/audit/通知；部分成功；空备注默认“批量驳回”) [rbac: activity-registration.reject.record] */
    ActivityRegistrationsAdminControllerBulkReject(activityId: string, body: BulkReviewRegistrationsDto): Promise<ApiEnvelope<BulkReviewRegistrationsResponseDto>> {
      return fetcher<BulkReviewRegistrationsResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/bulk-reject`, body });
    },
    /** 报名名单 CSV，另需同一活动的查看权，默认 pass，可选 all [rbac: activity-registration.export.record] */
    ActivityRegistrationsAdminControllerExportRegistrations(activityId: string, query?: { "format"?: "csv"; "scope"?: "pass" | "all" }): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/registrations/export`, query });
    },
    /** 审核通过(pending → pass;capacity 复核) [rbac: activity-registration.approve.record] */
    ActivityRegistrationsAdminControllerApprove(activityId: string, id: string, body: ApproveRegistrationDto): Promise<ApiEnvelope<ActivityRegistrationResponseDto>> {
      return fetcher<ActivityRegistrationResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/approve`, body });
    },
    /** 查看审批权限范围内的报名附件清单 [rbac: activity-registration.approve.record] */
    ReviewRegistrationAttachmentsControllerList(activityId: string, id: string): Promise<ApiEnvelope<RegistrationAttachmentDto[]>> {
      return fetcher<RegistrationAttachmentDto[]>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/attachments` });
    },
    /** 下载审批权限范围内的报名附件 [rbac: activity-registration.approve.record] */
    ReviewRegistrationAttachmentsControllerDownload(activityId: string, id: string, answerId: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/attachments/${answerId}/download` });
    },
    /** 管理员代取消(pending|pass → cancelled;cancelled 释放名额;已有考勤记录 → 拒) [rbac: activity-registration.cancel.record] */
    ActivityRegistrationsAdminControllerCancel(activityId: string, id: string, body: CancelRegistrationDto): Promise<ApiEnvelope<ActivityRegistrationResponseDto>> {
      return fetcher<ActivityRegistrationResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/cancel`, body });
    },
    /** 审核拒绝(pending → reject;reviewNote 必填) [rbac: activity-registration.reject.record] */
    ActivityRegistrationsAdminControllerReject(activityId: string, id: string, body: RejectRegistrationDto): Promise<ApiEnvelope<ActivityRegistrationResponseDto>> {
      return fetcher<ActivityRegistrationResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/reject`, body });
    },
    /** 撤销驳回、回待审(reject → pending;清空审核字段;不发通知) [rbac: activity-registration.reopen.record] */
    ActivityRegistrationsAdminControllerReopen(activityId: string, id: string): Promise<ApiEnvelope<ActivityRegistrationResponseDto>> {
      return fetcher<ActivityRegistrationResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/reopen` });
    },
    /** 通过指定场次的待审报名 [rbac: activity-registration.approve.record] */
    ActivityRegistrationsAdminControllerApproveSession(activityId: string, id: string, sessionId: string, body: RegistrationSessionApproveDto): Promise<ApiEnvelope<RegistrationSessionReviewReceiptDto>> {
      return fetcher<RegistrationSessionReviewReceiptDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/sessions/${sessionId}/approve`, body });
    },
    /** 拒绝指定场次的待审报名 [rbac: activity-registration.reject.record] */
    ActivityRegistrationsAdminControllerRejectSession(activityId: string, id: string, sessionId: string, body: RegistrationSessionRejectDto): Promise<ApiEnvelope<RegistrationSessionReviewReceiptDto>> {
      return fetcher<RegistrationSessionReviewReceiptDto>({ method: "PATCH", path: `/api/admin/v1/activities/${activityId}/registrations/${id}/sessions/${sessionId}/reject`, body });
    },
    /** 查看活动当前负责人和协办人 [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerList(activityId: string): Promise<ApiEnvelope<ActivityResponsibilitiesResponseDto>> {
      return fetcher<ActivityResponsibilitiesResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${activityId}/responsibilities` });
    },
    /** 为 legacy draft 活动补录正式发起人 [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerAssignInitiator(activityId: string, body: AssignLegacyActivityInitiatorDto): Promise<ApiEnvelope<ActivityResponsibilitiesResponseDto>> {
      return fetcher<ActivityResponsibilitiesResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/responsibilities/assign-initiator`, body });
    },
    /** 为 legacy published 活动认领当前负责人 [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerClaim(activityId: string, body: ClaimLegacyActivityDto): Promise<ApiEnvelope<ActivityResponsibilityAssignmentDto>> {
      return fetcher<ActivityResponsibilityAssignmentDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/responsibilities/claim`, body });
    },
    /** 新增活动协办人(owner 或 override；至少一项管理能力) [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerAddCollaborator(activityId: string, body: CreateActivityCollaboratorDto): Promise<ApiEnvelope<ActivityResponsibilityAssignmentDto>> {
      return fetcher<ActivityResponsibilityAssignmentDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/responsibilities/collaborators`, body });
    },
    /** 结束活动协办职责并同步摘除 scoped RoleBinding [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerEndCollaborator(activityId: string, assignmentId: string): Promise<ApiEnvelope<ActivityResponsibilityAssignmentDto>> {
      return fetcher<ActivityResponsibilityAssignmentDto>({ method: "DELETE", path: `/api/admin/v1/activities/${activityId}/responsibilities/collaborators/${assignmentId}` });
    },
    /** 移交活动负责人并原子切换 scoped RoleBinding [rbac: activity-responsibility.override.record] */
    AdminActivityResponsibilitiesControllerTransfer(activityId: string, body: TransferActivityOwnerDto): Promise<ApiEnvelope<ActivityResponsibilitiesResponseDto>> {
      return fetcher<ActivityResponsibilitiesResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${activityId}/responsibilities/transfer`, body });
    },
    /** 活动详情(Q-A7 USER 仅可见 published/completed,其他 → 404) [auth] */
    ActivitiesControllerFindOne(id: string): Promise<ApiEnvelope<ActivityDetailResponseDto>> {
      return fetcher<ActivityDetailResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${id}` });
    },
    /** 部分更新活动(completed/cancelled 仅展示字段可改;事实字段锁定) [rbac: activity.update.record] */
    ActivitiesControllerUpdate(id: string, body: UpdateActivityDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}`, body });
    },
    /** 软删活动（有待审核发布、有效报名或参与身份时拒绝） [rbac: activity.delete.record] */
    ActivitiesControllerSoftDelete(id: string): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "DELETE", path: `/api/admin/v1/activities/${id}` });
    },
    /** 取消活动(draft|published → cancelled；pending 报名联动取消，pass 保留) [rbac: activity.cancel.record] */
    ActivitiesControllerCancel(id: string, body: CancelActivityDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}/cancel`, body });
    },
    /** 手动完结活动(published → completed；唯一完结通路，非 published → 20030) [rbac: activity.complete.record] */
    ActivitiesControllerComplete(id: string): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${id}/complete` });
    },
    /** 分页读取活动贡献政策选择、解析来源与问题 [rbac: activity.contribution-policy.read] */
    AdminActivityContributionPolicySelectionControllerGet(id: string, query?: { "page"?: number; "pageSize"?: number; "revision"?: number }): Promise<ApiEnvelope<AdminActivityContributionPolicySelectionResponseDto>> {
      return fetcher<AdminActivityContributionPolicySelectionResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${id}/contribution-policy-selection`, query });
    },
    /** 增量设置草稿活动的贡献政策选择 [rbac: activity.contribution-policy.select] */
    AdminActivityContributionPolicySelectionControllerPatch(id: string, body: AdminPatchActivityContributionPolicySelectionDto): Promise<ApiEnvelope<AdminActivityContributionPolicySelectionResultDto>> {
      return fetcher<AdminActivityContributionPolicySelectionResultDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}/contribution-policy-selection`, body });
    },
    /** 设 / 清活动封面(attachmentId 须为本活动的 activity 类型附件;传 null 清空) [rbac: activity.update.record] */
    ActivitiesControllerSetCover(id: string, body: SetActivityCoverDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PUT", path: `/api/admin/v1/activities/${id}/cover`, body });
    },
    /** 设 / 清活动图集(每个 attachmentId 须为本活动的 activity 类型附件;传 [] 清空) [rbac: activity.update.record] */
    ActivitiesControllerSetGallery(id: string, body: SetActivityGalleryDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PUT", path: `/api/admin/v1/activities/${id}/gallery`, body });
    },
    /** 查询活动当前指标选择与历史指针 [auth] */
    AdminActivityMetricSelectionControllerGet(id: string): Promise<ApiEnvelope<AdminActivityMetricSelectionResponseDto>> {
      return fetcher<AdminActivityMetricSelectionResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${id}/metric-selection` });
    },
    /** 完整设置草稿活动指标选择 [rbac: activity.update.record] */
    AdminActivityMetricSelectionControllerSelect(id: string, body: AdminSelectActivityMetricSetDto): Promise<ApiEnvelope<AdminActivityMetricSelectionResultDto>> {
      return fetcher<AdminActivityMetricSelectionResultDto>({ method: "PUT", path: `/api/admin/v1/activities/${id}/metric-selection`, body });
    },
    /** 发布活动(draft → published;请求体须显式确认保险，且活动/报名截止时间有效) [rbac: activity.publish.record] */
    ActivitiesControllerPublish(id: string, body: PublishActivityDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}/publish`, body });
    },
    /** 本人用客户端幂等键提交现行发布审核，成功不代表已发布 [auth] */
    AdminSimpleActivitiesControllerSubmit(id: string, body: AdminSubmitSimpleActivityReviewDto): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/admin/v1/activities/${id}/publish-reviews`, body });
    },
    /** 按会员受众标签发布活动(空数组面向全部有效会员；开关关闭时 503) [rbac: activity.publish.record] */
    ActivitiesControllerPublishWithAudienceTags(id: string, body: PublishActivityWithAudienceTagsDto): Promise<ApiEnvelope<ActivityResponseDto>> {
      return fetcher<ActivityResponseDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}/publish-with-audience-tags`, body });
    },
    /** 读取有权编辑的活动报名表 [rbac: activity.update.record] */
    AdminActivityRegistrationFormControllerGet(id: string): Promise<ApiEnvelope<(AppManagedRegistrationFormDto | null)>> {
      return fetcher<(AppManagedRegistrationFormDto | null)>({ method: "GET", path: `/api/admin/v1/activities/${id}/registration-form` });
    },
    /** 更新活动草稿的报名表版本 [rbac: activity.update.record] */
    AdminActivityRegistrationFormControllerPut(id: string, body: PutAppManagedRegistrationFormDto): Promise<ApiEnvelope<(AppManagedRegistrationFormDto | null)>> {
      return fetcher<(AppManagedRegistrationFormDto | null)>({ method: "PUT", path: `/api/admin/v1/activities/${id}/registration-form`, body });
    },
    /** 本人简单活动最终事实、并发指纹和真实审核状态 [auth] */
    AdminSimpleActivitiesControllerGet(id: string): Promise<ApiEnvelope<AdminSimpleDraftResponseDto>> {
      return fetcher<AdminSimpleDraftResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${id}/simple-draft` });
    },
    /** 保存本人简单草稿，原组织内无待审发布单时也可凭 activity.create.record [rbac: activity.update.record] */
    AdminSimpleActivitiesControllerSave(id: string, body: AdminSaveSimpleActivityDto): Promise<ApiEnvelope<AdminSimpleDraftResponseDto>> {
      return fetcher<AdminSimpleDraftResponseDto>({ method: "PUT", path: `/api/admin/v1/activities/${id}/simple-draft`, body });
    },
    /** 分页读取活动时长政策选择及解析摘要 [rbac: activity.time-policy.read] */
    AdminActivityTimePolicySelectionControllerGet(id: string, query?: { "page"?: number; "pageSize"?: number; "revision"?: number }): Promise<ApiEnvelope<AdminActivityTimePolicySelectionResponseDto>> {
      return fetcher<AdminActivityTimePolicySelectionResponseDto>({ method: "GET", path: `/api/admin/v1/activities/${id}/time-policy-selection`, query });
    },
    /** 增量设置草稿活动的时长政策选择 [rbac: activity.time-policy.select] */
    AdminActivityTimePolicySelectionControllerPatch(id: string, body: AdminPatchActivityTimePolicySelectionDto): Promise<ApiEnvelope<AdminActivityTimePolicySelectionResultDto>> {
      return fetcher<AdminActivityTimePolicySelectionResultDto>({ method: "PATCH", path: `/api/admin/v1/activities/${id}/time-policy-selection`, body });
    },
    /** 分页查询指标定义 [rbac: activity-metric.read.catalog] */
    AdminActivityMetricDefinitionsControllerList(query?: { "page"?: number; "pageSize"?: number; "code"?: string; "statusCode"?: "draft" | "active" | "retired"; "kindCode"?: "non_negative_integer" | "non_negative_decimal" | "boolean" | "short_text" | "single_choice" }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityMetricDefinitionResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityMetricDefinitionResponseDto[] }>({ method: "GET", path: "/api/admin/v1/activity-metric-definitions", query });
    },
    /** create 指标定义版本 [rbac: activity-metric.manage.definition] */
    AdminActivityMetricDefinitionsControllerCreate(body: AdminCreateActivityMetricDefinitionDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: "/api/admin/v1/activity-metric-definitions", body });
    },
    /** 查看指标定义版本 [rbac: activity-metric.read.catalog] */
    AdminActivityMetricDefinitionsControllerGet(id: string): Promise<ApiEnvelope<AdminActivityMetricDefinitionResponseDto>> {
      return fetcher<AdminActivityMetricDefinitionResponseDto>({ method: "GET", path: `/api/admin/v1/activity-metric-definitions/${id}` });
    },
    /** activate 指标定义版本 [rbac: activity-metric.manage.definition] */
    AdminActivityMetricDefinitionsControllerActivate(id: string, body: AdminActivityMetricVersionCommandDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-metric-definitions/${id}/activate`, body });
    },
    /** update 指标定义版本 [rbac: activity-metric.manage.definition] */
    AdminActivityMetricDefinitionsControllerUpdate(id: string, body: AdminUpdateActivityMetricDefinitionDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "PUT", path: `/api/admin/v1/activity-metric-definitions/${id}/draft`, body });
    },
    /** retire 指标定义版本 [rbac: activity-metric.manage.definition] */
    AdminActivityMetricDefinitionsControllerRetire(id: string, body: AdminActivityMetricVersionCommandDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-metric-definitions/${id}/retire`, body });
    },
    /** 分页读取安全规则绑定 [rbac: activity-metric.read.catalog] */
    AdminActivityMetricRuleBindingsControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityMetricRuleBindingResultDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityMetricRuleBindingResultDto[] }>({ method: "GET", path: "/api/admin/v1/activity-metric-rule-bindings", query });
    },
    /** 创建不可变的指标规则绑定 [rbac: activity-metric.manage.rule-binding] */
    AdminActivityMetricRuleBindingsControllerCreate(body: AdminCreateActivityMetricRuleBindingDto): Promise<ApiEnvelope<AdminActivityMetricRuleBindingResultDto>> {
      return fetcher<AdminActivityMetricRuleBindingResultDto>({ method: "POST", path: "/api/admin/v1/activity-metric-rule-bindings", body });
    },
    /** 分页查询指标集 [rbac: activity-metric.read.catalog] */
    AdminActivityMetricSetsControllerList(query?: { "page"?: number; "pageSize"?: number; "code"?: string; "statusCode"?: "draft" | "active" | "retired" }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityMetricSetResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityMetricSetResponseDto[] }>({ method: "GET", path: "/api/admin/v1/activity-metric-sets", query });
    },
    /** create 指标集版本 [rbac: activity-metric.manage.set] */
    AdminActivityMetricSetsControllerCreate(body: AdminCreateActivityMetricSetDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: "/api/admin/v1/activity-metric-sets", body });
    },
    /** 查看指标集版本 [rbac: activity-metric.read.catalog] */
    AdminActivityMetricSetsControllerGet(id: string): Promise<ApiEnvelope<AdminActivityMetricSetResponseDto>> {
      return fetcher<AdminActivityMetricSetResponseDto>({ method: "GET", path: `/api/admin/v1/activity-metric-sets/${id}` });
    },
    /** activate 指标集版本 [rbac: activity-metric.manage.set] */
    AdminActivityMetricSetsControllerActivate(id: string, body: AdminActivityMetricVersionCommandDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-metric-sets/${id}/activate`, body });
    },
    /** update 指标集版本 [rbac: activity-metric.manage.set] */
    AdminActivityMetricSetsControllerUpdate(id: string, body: AdminUpdateActivityMetricSetDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "PUT", path: `/api/admin/v1/activity-metric-sets/${id}/draft`, body });
    },
    /** retire 指标集版本 [rbac: activity-metric.manage.set] */
    AdminActivityMetricSetsControllerRetire(id: string, body: AdminActivityMetricVersionCommandDto): Promise<ApiEnvelope<AdminActivityMetricCommandResponseDto>> {
      return fetcher<AdminActivityMetricCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-metric-sets/${id}/retire`, body });
    },
    /** 发布审核工作台(按显式 reviewer RoleBinding 的组织范围过滤) [rbac: activity-review.read.request] */
    AdminActivityPublishReviewsControllerList(query?: { "page"?: number; "pageSize"?: number; "status"?: "pending" | "approved" | "returned" | "withdrawn" | "cancelled"; "requestType"?: "initial" | "change"; "organizationId"?: string; "includeDescendants"?: boolean; "initiatorQ"?: string; "activityQ"?: string; "submittedFrom"?: string; "submittedTo"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityPublishReviewReadResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityPublishReviewReadResponseDto[] }>({ method: "GET", path: "/api/admin/v1/activity-publish-reviews", query });
    },
    /** 查询有发布权的普通草稿 [rbac: activity.publish.record] */
    AdminActivityPublishReviewsControllerListEffectiveDrafts(): Promise<ApiEnvelope<EffectiveTargetsDto>> {
      return fetcher<EffectiveTargetsDto>({ method: "GET", path: "/api/admin/v1/activity-publish-reviews/effective/drafts" });
    },
    /** 明确确认直接生效，不处理待审申请 [rbac: activity.publish.record] */
    AdminActivityPublishReviewsControllerConfirmEffective(id: string, body: ConfirmEffectiveDto): Promise<ApiEnvelope<EffectiveReceiptDto>> {
      return fetcher<EffectiveReceiptDto>({ method: "POST", path: `/api/admin/v1/activity-publish-reviews/effective/${id}/confirm`, body });
    },
    /** 核对直接发布或场次变更，不生效 [rbac: activity.publish.record] */
    AdminActivityPublishReviewsControllerPreviewEffective(id: string, body: EffectivePreviewDto): Promise<ApiEnvelope<EffectiveComparisonDto>> {
      return fetcher<EffectiveComparisonDto>({ method: "POST", path: `/api/admin/v1/activity-publish-reviews/effective/${id}/preview`, body });
    },
    /** 读取本活动直接操作范围 [rbac: activity.publish.record] */
    AdminActivityPublishReviewsControllerGetEffectiveTarget(id: string): Promise<ApiEnvelope<EffectiveTargetsDto>> {
      return fetcher<EffectiveTargetsDto>({ method: "GET", path: `/api/admin/v1/activity-publish-reviews/effective/${id}/target` });
    },
    /** 发布审核详情 [rbac: activity-review.read.request] */
    AdminActivityPublishReviewsControllerFindOne(id: string): Promise<ApiEnvelope<AdminActivityPublishReviewReadResponseDto>> {
      return fetcher<AdminActivityPublishReviewReadResponseDto>({ method: "GET", path: `/api/admin/v1/activity-publish-reviews/${id}` });
    },
    /** 通过待处理发布审核并发布活动 [rbac: activity.publish.record] */
    AdminActivityPublishReviewsControllerApprove(id: string, body: ApproveActivityPublishReviewDto): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/admin/v1/activity-publish-reviews/${id}/approve`, body });
    },
    /** 仅读取本审核冻结base和target实际引用的完整政策版本；不授予政策目录读取权 [rbac: activity-review.read.request] */
    AdminActivityPublishReviewsControllerReferencedPolicies(id: string): Promise<ApiEnvelope<ActivityPublishReviewReferencedPoliciesResponseDto>> {
      return fetcher<ActivityPublishReviewReferencedPoliciesResponseDto>({ method: "GET", path: `/api/admin/v1/activity-publish-reviews/${id}/referenced-policies` });
    },
    /** 退回待处理发布审核 [rbac: activity-review.return.request] */
    AdminActivityPublishReviewsControllerReturnReview(id: string, body: ReturnActivityPublishReviewDto): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/admin/v1/activity-publish-reviews/${id}/return`, body });
    },
    /** 分页读取全局模板版本目录 [rbac: activity-template.read.catalog] */
    AdminActivityTemplateVersionsControllerList(query?: { "page"?: number; "pageSize"?: number; "familyId"?: string; "statusCode"?: "draft" | "active" | "retired"; "schemaVersion"?: 1 | 2 | 3 | 4 | 5 }): Promise<ApiEnvelope<PageResultDto & { "items": AdminActivityTemplateVersionSummaryDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminActivityTemplateVersionSummaryDto[] }>({ method: "GET", path: "/api/admin/v1/activity-template-versions", query });
    },
    /** 新建全局模板 V3/V4/V5 或从精确版本复制 [rbac: activity-template.manage.version] */
    AdminActivityTemplateVersionsControllerCreate(body: AdminCreateActivityTemplateVersionDto): Promise<ApiEnvelope<AdminActivityTemplateVersionCommandResultDto>> {
      return fetcher<AdminActivityTemplateVersionCommandResultDto>({ method: "POST", path: "/api/admin/v1/activity-template-versions", body });
    },
    /** 模板编辑所需的启用分类、活动类型和考勤角色 [rbac: activity-template.read.catalog] */
    AdminActivityTemplateVersionsControllerEditorOptions(): Promise<ApiEnvelope<AdminTemplateEditorOptionsDto>> {
      return fetcher<AdminTemplateEditorOptionsDto>({ method: "GET", path: "/api/admin/v1/activity-template-versions/editor-options" });
    },
    /** 读取精确模板版本定义 [rbac: activity-template.read.catalog] */
    AdminActivityTemplateVersionsControllerGet(id: string): Promise<ApiEnvelope<AdminActivityTemplateVersionResponseDto>> {
      return fetcher<AdminActivityTemplateVersionResponseDto>({ method: "GET", path: `/api/admin/v1/activity-template-versions/${id}` });
    },
    /** 复验并激活 draft V3/V4/V5 [rbac: activity-template.manage.version] */
    AdminActivityTemplateVersionsControllerActivate(id: string, body: AdminActivityTemplateVersionCommandDto): Promise<ApiEnvelope<AdminActivityTemplateVersionCommandResultDto>> {
      return fetcher<AdminActivityTemplateVersionCommandResultDto>({ method: "POST", path: `/api/admin/v1/activity-template-versions/${id}/activate`, body });
    },
    /** 整份更新 draft V3/V4/V5 定义 [rbac: activity-template.manage.version] */
    AdminActivityTemplateVersionsControllerUpdate(id: string, body: AdminUpdateActivityTemplateVersionDto): Promise<ApiEnvelope<AdminActivityTemplateVersionCommandResultDto>> {
      return fetcher<AdminActivityTemplateVersionCommandResultDto>({ method: "PUT", path: `/api/admin/v1/activity-template-versions/${id}/draft`, body });
    },
    /** 退役 active V3/V4/V5，保留历史引用 [rbac: activity-template.manage.version] */
    AdminActivityTemplateVersionsControllerRetire(id: string, body: AdminActivityTemplateVersionCommandDto): Promise<ApiEnvelope<AdminActivityTemplateVersionCommandResultDto>> {
      return fetcher<AdminActivityTemplateVersionCommandResultDto>({ method: "POST", path: `/api/admin/v1/activity-template-versions/${id}/retire`, body });
    },
    /** 分页查询时长政策 [rbac: activity-time-policy.read.catalog] */
    AdminActivityTimePoliciesControllerList(query?: { "page"?: number; "pageSize"?: number; "code"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AdminTimePolicyResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminTimePolicyResponseDto[] }>({ method: "GET", path: "/api/admin/v1/activity-time-policies", query });
    },
    /** createPolicy 时长政策 [rbac: activity-time-policy.manage.version] */
    AdminActivityTimePoliciesControllerCreatePolicy(body: AdminCreateTimePolicyDto): Promise<ApiEnvelope<AdminTimePolicyCommandResponseDto>> {
      return fetcher<AdminTimePolicyCommandResponseDto>({ method: "POST", path: "/api/admin/v1/activity-time-policies", body });
    },
    /** 查看时长政策 [rbac: activity-time-policy.read.catalog] */
    AdminActivityTimePoliciesControllerGet(id: string): Promise<ApiEnvelope<AdminTimePolicyResponseDto>> {
      return fetcher<AdminTimePolicyResponseDto>({ method: "GET", path: `/api/admin/v1/activity-time-policies/${id}` });
    },
    /** 分页查询时长政策版本 [rbac: activity-time-policy.read.catalog] */
    AdminActivityTimePoliciesControllerListVersions(id: string, query?: { "page"?: number; "pageSize"?: number; "statusCode"?: "draft" | "active" | "retired" }): Promise<ApiEnvelope<PageResultDto & { "items": AdminTimePolicyVersionSummaryDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminTimePolicyVersionSummaryDto[] }>({ method: "GET", path: `/api/admin/v1/activity-time-policies/${id}/versions`, query });
    },
    /** createVersion 时长政策 [rbac: activity-time-policy.manage.version] */
    AdminActivityTimePoliciesControllerCreateVersion(id: string, body: AdminCreateTimePolicyVersionDto): Promise<ApiEnvelope<AdminTimePolicyCommandResponseDto>> {
      return fetcher<AdminTimePolicyCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-time-policies/${id}/versions`, body });
    },
    /** 查看时长政策版本 [rbac: activity-time-policy.read.catalog] */
    AdminActivityTimePoliciesControllerGetVersion(id: string, versionId: string): Promise<ApiEnvelope<AdminTimePolicyVersionResponseDto>> {
      return fetcher<AdminTimePolicyVersionResponseDto>({ method: "GET", path: `/api/admin/v1/activity-time-policies/${id}/versions/${versionId}` });
    },
    /** activate 时长政策 [rbac: activity-time-policy.manage.version] */
    AdminActivityTimePoliciesControllerActivate(id: string, versionId: string, body: AdminActivateTimePolicyVersionDto): Promise<ApiEnvelope<AdminTimePolicyCommandResponseDto>> {
      return fetcher<AdminTimePolicyCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-time-policies/${id}/versions/${versionId}/activate`, body });
    },
    /** retire 时长政策 [rbac: activity-time-policy.manage.version] */
    AdminActivityTimePoliciesControllerRetire(id: string, versionId: string, body: AdminRetireTimePolicyVersionDto): Promise<ApiEnvelope<AdminTimePolicyCommandResponseDto>> {
      return fetcher<AdminTimePolicyCommandResponseDto>({ method: "POST", path: `/api/admin/v1/activity-time-policies/${id}/versions/${versionId}/retire`, body });
    },
    /** 公告导入执行(逐行落库,幂等可重跑,单行失败不影响其它行)[rbac: announcement-import.execute.record] */
    AnnouncementImportControllerExecute(body: AnnouncementImportRequestDto): Promise<ApiEnvelope<AnnouncementImportResultDto>> {
      return fetcher<AnnouncementImportResultDto>({ method: "POST", path: "/api/admin/v1/announcement-import/execute", body });
    },
    /** 公告导入预览(零写入,逐行回显 ok/blocked/already-exists/needs-manual)[rbac: announcement-import.preview.record] */
    AnnouncementImportControllerPreview(body: AnnouncementImportRequestDto): Promise<ApiEnvelope<AnnouncementImportResultDto>> {
      return fetcher<AnnouncementImportResultDto>({ method: "POST", path: "/api/admin/v1/announcement-import/preview", body });
    },
    /** 列出附件(分页;可选 ownerType / ownerId / uploadedBy / mime / accessLevel / tags 过滤;tags OR 语义;total 按可见数量返;默认排序 createdAt DESC) [rbac: attachment.view.*] */
    AttachmentsControllerList(query?: { "page"?: number; "pageSize"?: number; "ownerType"?: string; "ownerId"?: string; "uploadedBy"?: string; "mime"?: string; "accessLevel"?: "PUBLIC" | "INTERNAL" | "SENSITIVE"; "tags"?: string[] }): Promise<ApiEnvelope<PageResultDto & { "items": AttachmentResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AttachmentResponseDto[] }>({ method: "GET", path: "/api/admin/v1/attachments", query });
    },
    /** 创建附件元数据(先落 durable storage intent,按 pinned locator 校验对象,再将 Attachment + audit + storage available 原子提交;存储状态不确定返 13034;其余校验:ownerType 13010 / ownerId 13011 / RBAC 30100 / MIME 13033或13012 / size 13013 / key 13014 / PII 13015) [rbac: attachment.upload.*] */
    AttachmentsControllerCreate(body: CreateAttachmentDto): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "POST", path: "/api/admin/v1/attachments", body });
    },
    /** 按 ownerType + ownerId 列出某业务对象的全部附件(业务模块常用入口;ownerType / ownerId 必填;逐条 ownership 过滤) [rbac: attachment.view.*] */
    AttachmentsControllerListByOwner(query: { "page"?: number; "pageSize"?: number; "ownerType": string; "ownerId": string }): Promise<ApiEnvelope<PageResultDto & { "items": AttachmentResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": AttachmentResponseDto[] }>({ method: "GET", path: "/api/admin/v1/attachments/by-owner", query });
    },
    /** 确认上传完成(模式 B;验 uploadToken,按 intent 的 pinned locator 校验 HEAD/size/文件签名,再原子提交 Attachment + audit + available;同 token 幂等;不确定态返 13034) [rbac: attachment.upload.*] */
    AttachmentsControllerConfirmUpload(body: ConfirmUploadDto): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "POST", path: "/api/admin/v1/attachments/confirm-upload", body });
    },
    /** 申请 signed upload URL(模式 B;先预写 durable storage intent,再按 pinned locator 签 URL;尚不创建 Attachment/不写业务 audit;存储状态不确定返 13034) [rbac: attachment.upload.*] */
    AttachmentsControllerCreateUploadUrl(body: GenerateUploadUrlDto): Promise<ApiEnvelope<UploadUrlResponseDto>> {
      return fetcher<UploadUrlResponseDto>({ method: "POST", path: "/api/admin/v1/attachments/upload-url", body });
    },
    /** 附件详情(不存在 / 无权统一返 13001;Q13 v1.0 信息泄漏防御) [rbac: attachment.view.*] */
    AttachmentsControllerGetById(id: string): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "GET", path: `/api/admin/v1/attachments/${id}` });
    },
    /** 更新附件元数据(仅 description / accessLevel / tags / expireAt;不存在返 13001;无权返 30100;PII 命中返 13015) [rbac: attachment.update.*] */
    AttachmentsControllerUpdate(id: string, body: UpdateAttachmentDto): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "PATCH", path: `/api/admin/v1/attachments/${id}`, body });
    },
    /** 删除附件(content-* 另需 Content 更新权且仅草稿未引用;durable delete + HEAD absent 后原子 finalize;未完成返 13034) [rbac: attachment.delete.*] */
    AttachmentsControllerDelete(id: string): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "DELETE", path: `/api/admin/v1/attachments/${id}` });
    },
    /** 跨活动结算审核列表（分页、搜索、组织与状态过滤） [rbac: attendance.read.sheet] */
    AdminAttendanceSettlementsControllerList(query?: { "page"?: number; "pageSize"?: number; "q"?: string; "activityQ"?: string; "activityId"?: string; "statusCode"?: "draft" | "submitted" | "returned" | "approved" | "voided"; "reviewStage"?: "first" | "final"; "organizationId"?: string; "includeDescendants"?: boolean; "dateFrom"?: string; "dateTo"?: string; "expand"?: "activity" }): Promise<ApiEnvelope<PageResultDto & { "items": AdminAttendanceSettlementListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminAttendanceSettlementListItemDto[] }>({ method: "GET", path: "/api/admin/v1/attendance-settlements", query });
    },
    /** 终审通过结算版本并准备账本批次 [rbac: activity.settlement-final-review.record] */
    AdminAttendanceSettlementsControllerFinalApprove(id: string, body: AdminSettlementApproveCommandDto): Promise<ApiEnvelope<AdminSettlementReviewResponseDto>> {
      return fetcher<AdminSettlementReviewResponseDto>({ method: "POST", path: `/api/admin/v1/attendance-settlements/${id}/final-approve`, body });
    },
    /** 终审退回结算版本 [rbac: activity.settlement-final-review.record] */
    AdminAttendanceSettlementsControllerFinalReturn(id: string, body: AdminSettlementReturnCommandDto): Promise<ApiEnvelope<AdminSettlementReviewResponseDto>> {
      return fetcher<AdminSettlementReviewResponseDto>({ method: "POST", path: `/api/admin/v1/attendance-settlements/${id}/final-return`, body });
    },
    /** 一审通过结算版本 [rbac: activity.settlement-first-review.record] */
    AdminAttendanceSettlementsControllerFirstApprove(id: string, body: AdminSettlementFirstApproveCommandDto): Promise<ApiEnvelope<AdminSettlementReviewResponseDto>> {
      return fetcher<AdminSettlementReviewResponseDto>({ method: "POST", path: `/api/admin/v1/attendance-settlements/${id}/first-approve`, body });
    },
    /** 一审退回结算版本 [rbac: activity.settlement-first-review.record] */
    AdminAttendanceSettlementsControllerFirstReturn(id: string, body: AdminSettlementReturnCommandDto): Promise<ApiEnvelope<AdminSettlementReviewResponseDto>> {
      return fetcher<AdminSettlementReviewResponseDto>({ method: "POST", path: `/api/admin/v1/attendance-settlements/${id}/first-return`, body });
    },
    /** 查看结算版本账本批次进度 [rbac: attendance.read.sheet] */
    AdminAttendanceSettlementsControllerPostingBatch(id: string): Promise<ApiEnvelope<AdminSettlementPostingBatchDto>> {
      return fetcher<AdminSettlementPostingBatchDto>({ method: "GET", path: `/api/admin/v1/attendance-settlements/${id}/posting-batch` });
    },
    /** 查看结算版本及分页逐人冻结结果、seal、差异与缺口 [rbac: attendance.read.sheet] */
    AdminAttendanceSettlementsControllerReviewDetail(settlementVersionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AdminSettlementReviewDetailDto>> {
      return fetcher<AdminSettlementReviewDetailDto>({ method: "GET", path: `/api/admin/v1/attendance-settlements/${settlementVersionId}/review-detail`, query });
    },
    /** 批量业务态闸(诊断读):调用者对一组 action×资源 的 allowed + reason(authz 11 值 ∪ state_forbidden);items 回显 action/resourceType/resourceId 且顺序 = 请求顺序;可选 key 逐 item 透传回显(仅请求携带时出现,不参与判定);deny 是 200 数据非错误 [rbac: authz.action-state.decision] */
    ActionStateControllerBatch(body: ActionStateBatchDto): Promise<ApiEnvelope<ActionStateBatchResponseDto>> {
      return fetcher<ActionStateBatchResponseDto>({ method: "POST", path: "/api/admin/v1/authz/action-state/batch", body });
    },
    /** 权限解释(诊断读):目标用户对 action(+可选 resourceRef)的 allow/deny + reason + matchedGrant;deny 是 200 数据非错误 [rbac: authz.explain.decision] */
    AuthzControllerExplain(body: ExplainAuthzDto): Promise<ApiEnvelope<ExplainAuthzResponseDto>> {
      return fetcher<ExplainAuthzResponseDto>({ method: "POST", path: "/api/admin/v1/authz/explain", body });
    },
    /** 批量权限解释(诊断读):逐条返 allow/deny + reason(同单条 11 值枚举)+ matchedGrant;deny 是 200 数据非错误 [rbac: authz.explain-batch.decision] */
    AuthzControllerExplainBatch(body: ExplainAuthzBatchDto): Promise<ApiEnvelope<ExplainAuthzBatchResponseDto>> {
      return fetcher<ExplainAuthzBatchResponseDto>({ method: "POST", path: "/api/admin/v1/authz/explain-batch", body });
    },
    /** 认定规则详情(含认可机构集合) [rbac: certificate-recognition-policy.read.record] */
    CertificateRecognitionPoliciesControllerFindOne(id: string): Promise<ApiEnvelope<CertificateRecognitionPolicyResponseDto>> {
      return fetcher<CertificateRecognitionPolicyResponseDto>({ method: "GET", path: `/api/admin/v1/certificate-recognition-policies/${id}` });
    },
    /** 修改 DRAFT 认定规则(传 issuers 即整体替换;ACTIVE / RETIRED 恒 18036) [rbac: certificate-recognition-policy.update.record] */
    CertificateRecognitionPoliciesControllerUpdate(id: string, body: UpdateCertificateRecognitionPolicyDto): Promise<ApiEnvelope<CertificateRecognitionPolicyResponseDto>> {
      return fetcher<CertificateRecognitionPolicyResponseDto>({ method: "PATCH", path: `/api/admin/v1/certificate-recognition-policies/${id}`, body });
    },
    /** 软删 DRAFT 认定规则(ACTIVE / RETIRED 恒 18036) [rbac: certificate-recognition-policy.delete.record] */
    CertificateRecognitionPoliciesControllerSoftDelete(id: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: `/api/admin/v1/certificate-recognition-policies/${id}` });
    },
    /** 激活 / 退役认定规则(ACTIVE 会原子退役该标准当前生效版;不接受 DRAFT) [rbac: certificate-recognition-policy.update.record] */
    CertificateRecognitionPoliciesControllerUpdateStatus(id: string, body: UpdateCertificateRecognitionPolicyStatusDto): Promise<ApiEnvelope<CertificateRecognitionPolicyResponseDto>> {
      return fetcher<CertificateRecognitionPolicyResponseDto>({ method: "PATCH", path: `/api/admin/v1/certificate-recognition-policies/${id}/status`, body });
    },
    /** 列出证书标准(分页 + kind / category / level / status / parentId / q) [rbac: certificate-standard.read.record] */
    CertificateStandardsControllerList(query?: { "page"?: number; "pageSize"?: number; "kind"?: "FAMILY" | "CREDENTIAL"; "categoryCode"?: string; "levelCode"?: string; "status"?: "DRAFT" | "ACTIVE" | "INACTIVE"; "parentId"?: string; "q"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": CertificateStandardResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": CertificateStandardResponseDto[] }>({ method: "GET", path: "/api/admin/v1/certificate-standards", query });
    },
    /** 创建证书标准(初始恒 DRAFT;code 唯一且不可复用) [rbac: certificate-standard.create.record] */
    CertificateStandardsControllerCreate(body: CreateCertificateStandardDto): Promise<ApiEnvelope<CertificateStandardResponseDto>> {
      return fetcher<CertificateStandardResponseDto>({ method: "POST", path: "/api/admin/v1/certificate-standards", body });
    },
    /** 证书标准选择器(只返 CREDENTIAL;带当前 ACTIVE 认定规则摘要与机构选项;recognizedOnly=true 只返可认定的;§16.4 替代入口码:certificate.create.record / certificate.verify.record / recruitment-application.review.certificate 任一即可) [rbac: certificate-standard.read.record] */
    CertificateStandardsControllerOptions(query?: { "recognizedOnly"?: boolean; "categoryCode"?: string; "q"?: string; "limit"?: number }): Promise<ApiEnvelope<CertificateStandardOptionsResponseDto>> {
      return fetcher<CertificateStandardOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/certificate-standards/options", query });
    },
    /** 证书标准详情(软删返 404) [rbac: certificate-standard.read.record] */
    CertificateStandardsControllerFindOne(id: string): Promise<ApiEnvelope<CertificateStandardResponseDto>> {
      return fetcher<CertificateStandardResponseDto>({ method: "GET", path: `/api/admin/v1/certificate-standards/${id}` });
    },
    /** 修正证书标准文案与排序(只接受 name / description / sortOrder;身份字段永不可改) [rbac: certificate-standard.update.record] */
    CertificateStandardsControllerUpdate(id: string, body: UpdateCertificateStandardDto): Promise<ApiEnvelope<CertificateStandardResponseDto>> {
      return fetcher<CertificateStandardResponseDto>({ method: "PATCH", path: `/api/admin/v1/certificate-standards/${id}`, body });
    },
    /** 软删证书标准(被子节点 / 认定规则 / 申报 / 证书引用时禁删 → 18032) [rbac: certificate-standard.delete.record] */
    CertificateStandardsControllerSoftDelete(id: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: `/api/admin/v1/certificate-standards/${id}` });
    },
    /** 证书标准状态迁移(DRAFT→ACTIVE / ACTIVE→INACTIVE / INACTIVE→ACTIVE;恢复 ACTIVE 前重校验字典与父级) [rbac: certificate-standard.update.record] */
    CertificateStandardsControllerUpdateStatus(id: string, body: UpdateCertificateStandardStatusDto): Promise<ApiEnvelope<CertificateStandardResponseDto>> {
      return fetcher<CertificateStandardResponseDto>({ method: "PATCH", path: `/api/admin/v1/certificate-standards/${id}/status`, body });
    },
    /** 列出某证书标准的全部认定规则版本(version DESC;含 DRAFT / ACTIVE / RETIRED) [rbac: certificate-recognition-policy.read.record] */
    CertificateRecognitionPoliciesControllerList(standardId: string): Promise<ApiEnvelope<CertificateRecognitionPolicyListResponseDto>> {
      return fetcher<CertificateRecognitionPolicyListResponseDto>({ method: "GET", path: `/api/admin/v1/certificate-standards/${standardId}/recognition-policies` });
    },
    /** 为某证书标准新建认定规则版本(恒 DRAFT;version 服务端在 Standard 行锁内分配) [rbac: certificate-recognition-policy.create.record] */
    CertificateRecognitionPoliciesControllerCreate(standardId: string, body: CreateCertificateRecognitionPolicyDto): Promise<ApiEnvelope<CertificateRecognitionPolicyResponseDto>> {
      return fetcher<CertificateRecognitionPolicyResponseDto>({ method: "POST", path: `/api/admin/v1/certificate-standards/${standardId}/recognition-policies`, body });
    },
    /** 全局证书工作台列表(跨队员;可见组织范围先下推 SQL 再分页与计数;q 只搜队员编号/展示名/标准名称与 code/发证机构 —— **不搜完整证书编号**;出参恒不含完整编号/审核备注/审核人/图片 key;含 effectiveStatusCode 当前有效展示状态) [rbac: certificate.read.record] */
    CertificatesWorkbenchControllerList(query?: { "q"?: string; "memberId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "standardCode"?: string; "categoryCode"?: string; "levelCode"?: string; "certStatusCode"?: "pending" | "verified" | "expired" | "rejected"; "sourceCode"?: "ADMIN" | "RECRUITMENT"; "issuedFrom"?: string; "issuedTo"?: string; "expiresFrom"?: string; "expiresTo"?: string; "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": CertificateWorkbenchItemDto[] }>> {
      return fetcher<PageResultDto & { "items": CertificateWorkbenchItemDto[] }>({ method: "GET", path: "/api/admin/v1/certificates", query });
    },
    /** 全局证书工作台统计(六个计数器:pending/verified/expired/rejected/expiringWithin60Days/permanent;接受与列表**完全相同**的非分页过滤;按北京 today 计算且**不依赖到期 cron 已翻态**〔expired 含「verified 但 expiredAt<today」〕;scope 先下推再计数) [rbac: certificate.read.record] */
    CertificatesWorkbenchControllerStats(query?: { "q"?: string; "memberId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "standardCode"?: string; "categoryCode"?: string; "levelCode"?: string; "certStatusCode"?: "pending" | "verified" | "expired" | "rejected"; "sourceCode"?: "ADMIN" | "RECRUITMENT"; "issuedFrom"?: string; "issuedTo"?: string; "expiresFrom"?: string; "expiresTo"?: string }): Promise<ApiEnvelope<CertificateWorkbenchStatsDto>> {
      return fetcher<CertificateWorkbenchStatsDto>({ method: "GET", path: "/api/admin/v1/certificates/stats", query });
    },
    /** 内容分页列表(status/type/visibility/keyword/tags/pinned 过滤;admin 见全部状态全可见档) [rbac: content.read.record] */
    ContentAdminControllerList(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "contentTypeCode"?: string; "visibilityCode"?: string; "keyword"?: string; "tags"?: string[]; "pinned"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": ContentAdminListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": ContentAdminListItemDto[] }>({ method: "GET", path: "/api/admin/v1/contents", query });
    },
    /** 新建内容草稿(create → draft) [rbac: content.create.record] */
    ContentAdminControllerCreate(body: CreateContentDto): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "POST", path: "/api/admin/v1/contents", body });
    },
    /** 内容详情(含附件签名 URL + 正文占位改写 + viewCount〔不自增〕) [rbac: content.read.record] */
    ContentAdminControllerDetail(id: string): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "GET", path: `/api/admin/v1/contents/${id}` });
    },
    /** 更新内容(draft/published 可改,archived 冻结 → 29030) [rbac: content.update.record] */
    ContentAdminControllerUpdate(id: string, body: UpdateContentDto): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "PATCH", path: `/api/admin/v1/contents/${id}`, body });
    },
    /** 软删内容(任意态) [rbac: content.delete.record] */
    ContentAdminControllerRemove(id: string): Promise<ApiEnvelope<Record<string, unknown> | null>> {
      return fetcher<Record<string, unknown> | null>({ method: "DELETE", path: `/api/admin/v1/contents/${id}` });
    },
    /** 归档内容(published → archived,终态不可逆) [rbac: content.publish.record] */
    ContentAdminControllerArchive(id: string): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "POST", path: `/api/admin/v1/contents/${id}/archive` });
    },
    /** 确认附件上传(token 校验 + headObject；按 token ownerType 要求 attachment.upload.content-image 或 attachment.upload.content-file；落 Attachment 行 + audit attachment.upload) [auth] */
    ContentAdminControllerConfirm(id: string, body: ContentAttachmentConfirmDto): Promise<ApiEnvelope<AttachmentResponseDto>> {
      return fetcher<AttachmentResponseDto>({ method: "POST", path: `/api/admin/v1/contents/${id}/attachments/confirm`, body });
    },
    /** 取附件上传 URL(kind=image|file;先验内容存在;附件写权由 AttachmentsService 判) [rbac: attachment.upload.*] */
    ContentAdminControllerUploadUrl(id: string, body: ContentAttachmentUploadUrlDto): Promise<ApiEnvelope<UploadUrlResponseDto>> {
      return fetcher<UploadUrlResponseDto>({ method: "POST", path: `/api/admin/v1/contents/${id}/attachments/upload-url`, body });
    },
    /** 删草稿未引用附件(另需 content.update.record;Content 根锁 + durable storage delete) [rbac: attachment.delete.*] */
    ContentAdminControllerRemoveAttachment(id: string, attachmentId: string): Promise<ApiEnvelope<Record<string, unknown> | null>> {
      return fetcher<Record<string, unknown> | null>({ method: "DELETE", path: `/api/admin/v1/contents/${id}/attachments/${attachmentId}` });
    },
    /** 设 / 清封面({attachmentId|null};非本文章 content-image 附件 → 404) [rbac: content.update.record] */
    ContentAdminControllerSetCover(id: string, body: SetContentCoverDto): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "PUT", path: `/api/admin/v1/contents/${id}/cover`, body });
    },
    /** 发布内容(draft → published,置 publishedAt) [rbac: content.publish.record] */
    ContentAdminControllerPublish(id: string): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "POST", path: `/api/admin/v1/contents/${id}/publish` });
    },
    /** 撤回内容(published → draft,保留 publishedAt) [rbac: content.publish.record] */
    ContentAdminControllerUnpublish(id: string): Promise<ApiEnvelope<ContentAdminDetailDto>> {
      return fetcher<ContentAdminDetailDto>({ method: "POST", path: `/api/admin/v1/contents/${id}/unpublish` });
    },
    /** 后台读取本人可看的小组名册选项 [auth] */
    GroupRosterControllerOptions(): Promise<ApiEnvelope<GroupRosterOptionDto[]>> {
      return fetcher<GroupRosterOptionDto[]>({ method: "GET", path: "/api/admin/v1/group-rosters" });
    },
    /** 后台主动查看本组一名队员的档案联系电话 [rbac: member.read.roster-contact] */
    GroupRosterControllerContact(id: string, body: RosterContactRequestDto): Promise<ApiEnvelope<RosterContactResponseDto>> {
      return fetcher<RosterContactResponseDto>({ method: "POST", path: `/api/admin/v1/group-rosters/${id}/contact`, body });
    },
    /** 后台分页查本人有效任职的小组成员 [rbac: member.read.group-roster] */
    GroupRosterControllerList(id: string, query?: { "page"?: number; "pageSize"?: number; "keyword"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": GroupRosterMemberDto[] }>> {
      return fetcher<PageResultDto & { "items": GroupRosterMemberDto[] }>({ method: "GET", path: `/api/admin/v1/group-rosters/${id}/members`, query });
    },
    /** Admin 视角本人身份摘要(只读 bootstrap;不内联角色/权限——权限走 rbac/me/permissions) [auth] */
    AdminMeControllerGetMe(): Promise<ApiEnvelope<AdminMeResponseDto>> {
      return fetcher<AdminMeResponseDto>({ method: "GET", path: "/api/admin/v1/me" });
    },
    /** 保险审核工作列表(跨队员;按 reviewStatusCode 筛,**不传 = 不筛**;软删记录与软删队员均不出;createdAt desc)。出参保单号**恒掩码**,跨队员面永不返明文 —— 需要明文走 `GET /admin/v1/members/:memberId/insurances`。解锁 `INSURANCE_ENFORCEMENT_ENABLED` 的前置:开关前先把已录的保险审一遍 [rbac: member-insurance.read.other] */
    MemberInsurancesWorkbenchControllerList(query?: { "page"?: number; "pageSize"?: number; "reviewStatusCode"?: "pending" | "verified" | "rejected" }): Promise<ApiEnvelope<PageResultDto & { "items": MemberInsuranceWorkbenchItemDto[] }>> {
      return fetcher<PageResultDto & { "items": MemberInsuranceWorkbenchItemDto[] }>({ method: "GET", path: "/api/admin/v1/member-insurances", query });
    },
    /** 列出队员(分页;memberNo 精确查询 / gradeCode / status 过滤) [rbac: member.read.record] */
    MembersControllerList(query?: { "page"?: number; "pageSize"?: number; "memberNo"?: string; "gradeCode"?: string; "status"?: "ACTIVE" | "INACTIVE"; "q"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "hasAccount"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": MemberResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": MemberResponseDto[] }>({ method: "GET", path: "/api/admin/v1/members", query });
    },
    /** 创建队员(memberNo 必填,全局唯一不复用;不接收任何敏感字段) [rbac: member.create.record] */
    MembersControllerCreate(body: CreateMemberDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "POST", path: "/api/admin/v1/members", body });
    },
    /** 批量开户（≤200 行，逐行处理，整体撤权或异常中断时停止，显式批次须先核对后恢复） [rbac: member.grant.account] */
    MembersControllerBulkGrantAccounts(body: BulkGrantMemberAccountsDto): Promise<ApiEnvelope<BulkGrantMemberAccountsResponseDto>> {
      return fetcher<BulkGrantMemberAccountsResponseDto>({ method: "POST", path: "/api/admin/v1/members/accounts/bulk-grant", body });
    },
    /** 原经办人复核同批次指定开户结果与恢复条件 [rbac: member.grant.account] */
    MembersControllerReviewGrantAccount(body: GrantAccountReviewDto): Promise<ApiEnvelope<GrantAccountReviewResultDto>> {
      return fetcher<GrantAccountReviewResultDto>({ method: "POST", path: "/api/admin/v1/members/accounts/bulk-grant/review", body });
    },
    /** 队员选择器投影(q 模糊 memberNo+realName+nickname,与列表同一套五级相关性;limit≤100,默认 20) [rbac: member.read.record] */
    MembersControllerOptions(query?: { "q"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "limit"?: number }): Promise<ApiEnvelope<MemberOptionsResponseDto>> {
      return fetcher<MemberOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/members/options", query });
    },
    /** 队员详情(返回 memberNo) [rbac: member.read.record] */
    MembersControllerFindOne(id: string): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "GET", path: `/api/admin/v1/members/${id}` });
    },
    /** 更新队员(realName / nickname / gradeCode;**禁止改 memberNo / status / memberSinceDate / memberOriginCode**) [rbac: member.update.record] */
    MembersControllerUpdate(id: string, body: UpdateMemberDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${id}`, body });
    },
    /** 软删队员(码不绑 biz-admin,仅 SUPER_ADMIN 短路;有在任主归属、绑定账号或进行中的入队申请则拒绝;非常规离队入口) [rbac: member.delete.record] */
    MembersControllerSoftDelete(id: string): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "DELETE", path: `/api/admin/v1/members/${id}` });
    },
    /** 给已存在队员开通登录账号(手机验证码登录,不设密码;队员已有绑定账号则拒绝) [rbac: member.grant.account] */
    MembersControllerGrantAccount(id: string, body: GrantMemberAccountDto): Promise<ApiEnvelope<GrantMemberAccountResponseDto>> {
      return fetcher<GrantMemberAccountResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account`, body });
    },
    /** 绑定既有悬空账号到队员(账号保留原登录方式,不强制手机号) [rbac: member.bind.account] */
    MembersControllerBindAccount(id: string, body: BindMemberAccountDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account/bind`, body });
    },
    /** 凭本人核验结果在原账号更换登录手机号 [rbac: member.change.login-phone] */
    MemberLoginPhoneControllerApply(id: string, body: MemberPhoneChangeDto): Promise<ApiEnvelope<Record<string, unknown> | null>> {
      return fetcher<Record<string, unknown> | null>({ method: "POST", path: `/api/admin/v1/members/${id}/account/phone-change/confirm`, body });
    },
    /** 疑似错绑先停用并隔离 [rbac: member.change.login-phone] */
    MemberLoginPhoneControllerIsolate(id: string, body: MemberPhoneIsolationDto): Promise<ApiEnvelope<Record<string, unknown> | null>> {
      return fetcher<Record<string, unknown> | null>({ method: "POST", path: `/api/admin/v1/members/${id}/account/phone-change/isolate`, body });
    },
    /** 读取协助换号信息与本次核验结果 [rbac: member.change.login-phone] */
    MemberLoginPhoneControllerReview(id: string, body: MemberPhoneReviewDto): Promise<ApiEnvelope<MemberPhoneReviewResponseDto>> {
      return fetcher<MemberPhoneReviewResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account/phone-change/review`, body });
    },
    /** 发起协助换号，向新号码发送本人验证码 [rbac: member.change.login-phone] */
    MemberLoginPhoneControllerRequestCode(id: string, body: MemberPhoneChangeDto): Promise<ApiEnvelope<MemberPhoneChallengeResponseDto>> {
      return fetcher<MemberPhoneChallengeResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account/phone-change/send-code`, body });
    },
    /** 退号重开（同一事务软删旧账号并以新号开户，原账号直接授权不转移，原号仍可能被占用。只更换登录号请走队员换号核验流程） [rbac: member.grant.account] */
    MembersControllerReopenAccount(id: string, body: GrantMemberAccountDto): Promise<ApiEnvelope<GrantMemberAccountResponseDto>> {
      return fetcher<GrantMemberAccountResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account/reopen`, body });
    },
    /** 队员面启/停关联账号(禁自我操作;置 DISABLED 时联动撤销 refresh) [rbac: user.update.status] */
    MembersControllerUpdateAccountStatus(id: string, body: UpdateMemberAccountStatusDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${id}/account/status`, body });
    },
    /** 解绑队员账号(只断链,不停用/软删账号) [rbac: member.bind.account] */
    MembersControllerUnbindAccount(id: string): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/account/unbind` });
    },
    /** 查询会员受众标签 [rbac: member.read.record] */
    MembersControllerAudienceTags(id: string): Promise<ApiEnvelope<MemberAudienceTagsResponseDto>> {
      return fetcher<MemberAudienceTagsResponseDto>({ method: "GET", path: `/api/admin/v1/members/${id}/audience-tags` });
    },
    /** 全量替换会员受众标签(空数组撤销全部) [rbac: member.update.record] */
    MembersControllerReplaceAudienceTags(id: string, body: ReplaceMemberAudienceTagsDto): Promise<ApiEnvelope<MemberAudienceTagsResponseDto>> {
      return fetcher<MemberAudienceTagsResponseDto>({ method: "PUT", path: `/api/admin/v1/members/${id}/audience-tags`, body });
    },
    /** 订正队员身份事实(memberNo / memberSinceDate / memberOriginCode;必填订正理由,改编号需二次确认;写 1 条 member.identity.correct 审计) [rbac: member.correct.identity] */
    MembersControllerCorrectIdentity(id: string, body: CorrectMemberIdentityDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/identity-corrections`, body });
    },
    /** 一键离队并结束全部当前授权来源(归属/账号/任职/分管/直接绑定) [rbac: member.offboard.record] */
    MembersControllerOffboard(id: string): Promise<ApiEnvelope<MemberOffboardResponseDto>> {
      return fetcher<MemberOffboardResponseDto>({ method: "POST", path: `/api/admin/v1/members/${id}/offboard` });
    },
    /** 离队影响预检(活动发起/负责人/协办及当前未来报名安全摘要) [rbac: member.offboard.record] */
    MembersControllerOffboardImpact(id: string): Promise<ApiEnvelope<MemberOffboardImpactResponseDto>> {
      return fetcher<MemberOffboardImpactResponseDto>({ method: "GET", path: `/api/admin/v1/members/${id}/offboard-impact` });
    },
    /** 当前生效的队员标准照(无则返 null;另按调用者的组织数据范围过滤) [rbac: member.read.record] */
    MembersControllerGetOfficialPortrait(id: string): Promise<ApiEnvelope<(MemberOfficialPortraitDto | null)>> {
      return fetcher<(MemberOfficialPortraitDto | null)>({ method: "GET", path: `/api/admin/v1/members/${id}/official-portrait` });
    },
    /** 上传 / 替换队员标准照(multipart;旧版转 SUPERSEDED 同事务保留;另按组织数据范围判权) [rbac: member-portrait.manage.record] */
    MembersControllerUploadOfficialPortrait(id: string): Promise<ApiEnvelope<MemberOfficialPortraitDto>> {
      return fetcher<MemberOfficialPortraitDto>({ method: "POST", path: `/api/admin/v1/members/${id}/official-portrait` });
    },
    /** 作废当前队员标准照(ACTIVE → VOIDED,必填 reason;**不**自动回退到上一版;另按组织数据范围判权) [rbac: member-portrait.manage.record] */
    MembersControllerVoidOfficialPortrait(id: string, body: VoidMemberOfficialPortraitDto): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: `/api/admin/v1/members/${id}/official-portrait`, body });
    },
    /** 队员标准照版本历史(含已顶替 / 已作废,version 倒序;另按组织数据范围过滤) [rbac: member-portrait.read.history] */
    MembersControllerListOfficialPortraits(id: string): Promise<ApiEnvelope<MemberOfficialPortraitDto[]>> {
      return fetcher<MemberOfficialPortraitDto[]>({ method: "GET", path: `/api/admin/v1/members/${id}/official-portraits` });
    },
    /** 切换队员 status；置 INACTIVE 时同步结束全部当前授权来源 [rbac: member.update.status] */
    MembersControllerUpdateStatus(id: string, body: UpdateMemberStatusDto): Promise<ApiEnvelope<MemberResponseDto>> {
      return fetcher<MemberResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${id}/status`, body });
    },
    /** 列出队员证书(无分页;按 certStatusCode ASC, createdAt DESC 排序;软删过滤;精简字段) [rbac: certificate.read.record] */
    CertificatesControllerList(memberId: string): Promise<ApiEnvelope<CertificateListItemDto[]>> {
      return fetcher<CertificateListItemDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/certificates` });
    },
    /** 新增一条证书(默认 certStatusCode=pending / isInternal=false) [rbac: certificate.create.record] */
    CertificatesControllerCreate(memberId: string, body: CreateCertificateDto): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "POST", path: `/api/admin/v1/members/${memberId}/certificates`, body });
    },
    /** 资质判定(已核验 + 未过期 + 未软删 = qualified=true;只返布尔 + 摘要) [rbac: certificate.read.record] */
    CertificatesControllerQualificationFlag(memberId: string, query: { "criterionType": "category" | "standard"; "criterionCode": string }): Promise<ApiEnvelope<QualificationFlagResponseDto>> {
      return fetcher<QualificationFlagResponseDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/certificates/qualification-flag`, query });
    },
    /** 查证书详情(含敏感字段;不返 deletedAt) [rbac: certificate.read.record] */
    CertificatesControllerFindOne(memberId: string, id: string): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/certificates/${id}` });
    },
    /** 部分更新证书(全字段 optional;**禁止** id / memberId / certStatusCode / verifiedBy / verifiedAt / verifyNote / isInternal / supersededByCertId / expireNotifyDueAt) [rbac: certificate.update.record] */
    CertificatesControllerUpdate(memberId: string, id: string, body: UpdateCertificateDto): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/certificates/${id}`, body });
    },
    /** 软删证书(写 deletedAt;不物理删除) [rbac: certificate.delete.record] */
    CertificatesControllerSoftDelete(memberId: string, id: string): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "DELETE", path: `/api/admin/v1/members/${memberId}/certificates/${id}` });
    },
    /** 取证书证据短 TTL signed-URL(只返 URL 不返 key;no-store;URL 不入日志/审计/snapshot;RECRUITMENT 来源读 sourceClaim.imageKeys〔TTL 300s〕,ADMIN 来源经 AttachmentsService 的可读性与 pinned ledger 解析且**另需 attachment.view**;provider/ledger 不确定的项 fail-closed 不出现在数组里,绝不回退裸 key) [rbac: certificate.read.sensitive] */
    CertificatesControllerEvidenceUrls(memberId: string, id: string): Promise<ApiEnvelope<CertificateEvidenceUrlsResponseDto>> {
      return fetcher<CertificateEvidenceUrlsResponseDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/certificates/${id}/evidence-urls` });
    },
    /** 核验拒绝(pending → rejected;verifyNote 必填;不接收其他系统字段) [rbac: certificate.reject.record] */
    CertificatesControllerReject(memberId: string, id: string, body: RejectCertificateDto): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/certificates/${id}/reject`, body });
    },
    /** 核验通过(pending → verified;不接收 issuedAt / expiredAt / certStatusCode / verifiedBy / verifiedAt) [rbac: certificate.verify.record] */
    CertificatesControllerVerify(memberId: string, id: string, body: VerifyCertificateDto): Promise<ApiEnvelope<CertificateResponseDto>> {
      return fetcher<CertificateResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/certificates/${id}/verify`, body });
    },
    /** 某队员生涯贡献汇总(队员 360；按 committed 账本已记分；不叠加，无 cutoff；不存在/软删 → MEMBER_NOT_FOUND) [rbac: attendance.read.sheet] */
    AdminMemberAttendanceControllerContributionSummary(memberId: string): Promise<ApiEnvelope<MemberContributionSummaryDto>> {
      return fetcher<MemberContributionSummaryDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/contribution-summary` });
    },
    /** 列出队员紧急联系人(无分页;按 priority ASC, createdAt ASC 排序;软删项不返回) [rbac: emergency-contact.read.record] */
    EmergencyContactsControllerList(memberId: string): Promise<ApiEnvelope<EmergencyContactResponseDto[]>> {
      return fetcher<EmergencyContactResponseDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/emergency-contacts` });
    },
    /** 新增一条紧急联系人 [rbac: emergency-contact.create.record] */
    EmergencyContactsControllerCreate(memberId: string, body: CreateEmergencyContactDto): Promise<ApiEnvelope<EmergencyContactResponseDto>> {
      return fetcher<EmergencyContactResponseDto>({ method: "POST", path: `/api/admin/v1/members/${memberId}/emergency-contacts`, body });
    },
    /** 更新一条紧急联系人(全字段 optional;**禁止** memberId / id 入参) [rbac: emergency-contact.update.record] */
    EmergencyContactsControllerUpdate(memberId: string, id: string, body: UpdateEmergencyContactDto): Promise<ApiEnvelope<EmergencyContactResponseDto>> {
      return fetcher<EmergencyContactResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/emergency-contacts/${id}`, body });
    },
    /** 软删一条紧急联系人(写 deletedAt;不物理删除) [rbac: emergency-contact.delete.record] */
    EmergencyContactsControllerSoftDelete(memberId: string, id: string): Promise<ApiEnvelope<EmergencyContactResponseDto>> {
      return fetcher<EmergencyContactResponseDto>({ method: "DELETE", path: `/api/admin/v1/members/${memberId}/emergency-contacts/${id}` });
    },
    /** 列出队员自购保险(无分页;coverageEnd desc;软删过滤;本人侧走 app/v1/me/insurances) [rbac: member-insurance.read.other] */
    AdminMemberInsurancesControllerList(memberId: string): Promise<ApiEnvelope<MemberInsuranceAdminResponseDto[]>> {
      return fetcher<MemberInsuranceAdminResponseDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/insurances` });
    },
    /** 获取队员统一保险概览（个人自购 + 队内统一覆盖安全投影） [rbac: member-insurance.read.other] */
    AdminMemberInsurancesControllerOverview(memberId: string): Promise<ApiEnvelope<MemberInsuranceOverviewResponseDto>> {
      return fetcher<MemberInsuranceOverviewResponseDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/insurances/overview` });
    },
    /** 记录队员自购保险审核结论(expectedVersion 必填;仅 pending 可审) [rbac: member-insurance.review.record] */
    AdminMemberInsurancesControllerReview(memberId: string, insuranceId: string, body: ReviewMemberInsuranceDto): Promise<ApiEnvelope<MemberInsuranceAdminResponseDto>> {
      return fetcher<MemberInsuranceAdminResponseDto>({ method: "POST", path: `/api/admin/v1/members/${memberId}/insurances/${insuranceId}/review`, body });
    },
    /** 列出队员全部组织归属(主/兼/临时/支援 + 任期;含历史) [rbac: membership.list.record] */
    MembershipsControllerList(memberId: string): Promise<ApiEnvelope<MembershipResponseDto[]>> {
      return fetcher<MembershipResponseDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/memberships` });
    },
    /** 新增队员归属(指定 membershipType) [rbac: membership.set.record] */
    MembershipsControllerCreate(memberId: string, body: CreateMembershipDto): Promise<ApiEnvelope<MembershipResponseDto>> {
      return fetcher<MembershipResponseDto>({ method: "POST", path: `/api/admin/v1/members/${memberId}/memberships`, body });
    },
    /** 改归属类型 / 任期 / 原因(不改 status) [rbac: membership.set.record] */
    MembershipsControllerUpdate(memberId: string, id: string, body: UpdateMembershipDto): Promise<ApiEnvelope<MembershipResponseDto>> {
      return fetcher<MembershipResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/memberships/${id}`, body });
    },
    /** 结束队员归属(status=ENDED + endedAt,保留留痕) [rbac: membership.end.record] */
    MembershipsControllerEnd(memberId: string, id: string): Promise<ApiEnvelope<MembershipResponseDto>> {
      return fetcher<MembershipResponseDto>({ method: "DELETE", path: `/api/admin/v1/members/${memberId}/memberships/${id}` });
    },
    /** 某队员已生效参与账本（分页，可选 ledgerDate 区间） [rbac: attendance.read.sheet] */
    AdminMemberParticipationLedgerControllerList(memberId: string, query?: { "page"?: number; "pageSize"?: number; "dateFrom"?: string; "dateTo"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AdminParticipationLedgerEntryDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminParticipationLedgerEntryDto[] }>({ method: "GET", path: `/api/admin/v1/members/${memberId}/participation-ledger`, query });
    },
    /** 某队员参与累计(时长/活动次数/记录数；生涯贡献：按 committed 账本已记分；不叠加，无 cutoff；member ref 点判) [rbac: attendance.read.sheet] */
    AdminMemberAttendanceControllerParticipationSummary(memberId: string): Promise<ApiEnvelope<MemberParticipationSummaryDto>> {
      return fetcher<MemberParticipationSummaryDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/participation-summary` });
    },
    /** 某队员正式参与时长证明（scoped/GLOBAL） [rbac: attendance.read.sheet] */
    AdminMemberParticipationLedgerControllerProof(memberId: string, query: { "page"?: number; "pageSize"?: number; "dateFrom": string; "dateTo": string }): Promise<ApiEnvelope<AdminParticipationTimeProofResponseDto>> {
      return fetcher<AdminParticipationTimeProofResponseDto>({ method: "GET", path: `/api/admin/v1/members/${memberId}/participation-time-proof`, query });
    },
    /** 列出某队员任职(含 ENDED / REVOKED 历史) [rbac: position-assignment.read.record] */
    PositionAssignmentsControllerListByMember(memberId: string): Promise<ApiEnvelope<PositionAssignmentResponseDto[]>> {
      return fetcher<PositionAssignmentResponseDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/position-assignments` });
    },
    /** 查询个人档案，无档案返回 null。sensitiveMasked 表示本次按队员范围脱敏。 [rbac: member-profile.read.record] */
    MemberProfilesControllerFindOne(memberId: string): Promise<ApiEnvelope<(MemberProfileResponseDto | null)>> {
      return fetcher<(MemberProfileResponseDto | null)>({ method: "GET", path: `/api/admin/v1/members/${memberId}/profile` });
    },
    /** 声明 writeProtocol 后按已知资料创建个人档案，至少一项，重复创建返回 16002。 [rbac: member-profile.create.record] */
    MemberProfilesControllerCreate(memberId: string, body: CreateMemberProfileDto): Promise<ApiEnvelope<MemberProfileResponseDto>> {
      return fetcher<MemberProfileResponseDto>({ method: "POST", path: `/api/admin/v1/members/${memberId}/profile`, body });
    },
    /** 修改个人档案，需同时具有该队员的档案读取权限。必传 writeProtocol。普通编辑还需原版本 expectedRevision。省略保留，null 清空。writeMode=fill_empty 仅补空值。不能提交掩码或无权查看的敏感字段。 [rbac: member-profile.update.record] */
    MemberProfilesControllerUpdate(memberId: string, body: UpdateMemberProfileDto): Promise<ApiEnvelope<MemberProfileResponseDto>> {
      return fetcher<MemberProfileResponseDto>({ method: "PATCH", path: `/api/admin/v1/members/${memberId}/profile`, body });
    },
    /** 某队员报名履历(队员 360;分页 + 可选 statusCode;item 带 activity 上下文;不存在/软删 → MEMBER_NOT_FOUND) [rbac: activity-registration.read.record] */
    AdminMemberRegistrationsControllerListForMember(memberId: string, query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "q"?: string; "memberQ"?: string; "activityQ"?: string; "memberId"?: string; "activityId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "dateFrom"?: string; "dateTo"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AdminRegistrationListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminRegistrationListItemDto[] }>({ method: "GET", path: `/api/admin/v1/members/${memberId}/registrations`, query });
    },
    /** 某分管人的分管范围(TREE 经 closure 展开含全部后代 / EXACT 仅该节点;展示读非判权) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerSupervisionScope(memberId: string): Promise<ApiEnvelope<SupervisionScopeEntryDto[]>> {
      return fetcher<SupervisionScopeEntryDto[]>({ method: "GET", path: `/api/admin/v1/members/${memberId}/supervision-scope` });
    },
    /** 分页列组织归属总表(memberId/organizationId/includeDescendants/membershipType/status/q 过滤 + expand=member,organization;缺省含 ENDED 历史) [rbac: membership.list.record] */
    MembershipsAdminControllerPage(query?: { "page"?: number; "pageSize"?: number; "memberId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "membershipType"?: "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT"; "status"?: "ACTIVE" | "ENDED" | "SUSPENDED"; "q"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": MembershipResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": MembershipResponseDto[] }>({ method: "GET", path: "/api/admin/v1/memberships", query });
    },
    /** 归属冲突只读诊断(多 ACTIVE PRIMARY / 悬空队员 / 悬空组织 / 停用组织在任归属;零写入,数据体检面) [rbac: membership.list.record] */
    MembershipsAdminControllerConflicts(query?: { "organizationId"?: string; "includeDescendants"?: boolean }): Promise<ApiEnvelope<MembershipConflictsResponseDto>> {
      return fetcher<MembershipConflictsResponseDto>({ method: "GET", path: "/api/admin/v1/memberships/conflicts", query });
    },
    /** 归属迁移(单事务:结束源组织对应类型 ACTIVE 归属 + 在目标组织建同类型新归属;源=目标 → 400;目标撞唯一 → 17004) [rbac: membership.transfer.record] */
    MembershipsAdminControllerTransfer(body: TransferMembershipDto): Promise<ApiEnvelope<MembershipResponseDto>> {
      return fetcher<MembershipResponseDto>({ method: "POST", path: "/api/admin/v1/memberships/transfer", body });
    },
    /** 查单条归属(detail;找不到未软删记录 → 17003) [rbac: membership.read.record] */
    MembershipsAdminControllerFindOne(id: string): Promise<ApiEnvelope<MembershipResponseDto>> {
      return fetcher<MembershipResponseDto>({ method: "GET", path: `/api/admin/v1/memberships/${id}` });
    },
    /** 工作台/首页待办汇总(报名/考勤/发布审核按对应 action 的授权组织范围统计;activities 无码;无权块或字段静默省略) [auth] */
    MetaControllerDashboardSummary(): Promise<ApiEnvelope<DashboardSummaryResponseDto>> {
      return fetcher<DashboardSummaryResponseDto>({ method: "GET", path: "/api/admin/v1/meta/dashboard-summary" });
    },
    /** 参与度月度总览(活动日期/类型/组织筛选；两项读权限可见组织范围求交；无可见范围返空) [auth] */
    MetaControllerParticipationOverviewSummary(query?: { "dateFrom"?: string; "dateTo"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "activityTypeCode"?: string }): Promise<ApiEnvelope<ParticipationOverviewResponseDto>> {
      return fetcher<ParticipationOverviewResponseDto>({ method: "GET", path: "/api/admin/v1/meta/participation-overview", query });
    },
    /** 批量 id→label 解析(refs≤200;per-type 读权限过滤 + 无权/不存在静默省略) [rbac: meta.resolve.label] */
    MetaControllerResolveLabels(body: ResolveLabelsDto): Promise<ApiEnvelope<ResolveLabelsResponseDto>> {
      return fetcher<ResolveLabelsResponseDto>({ method: "POST", path: "/api/admin/v1/meta/resolve-labels", body });
    },
    /** 我的常用活动地点 [auth] */
    AdminActivityPlacePresetsControllerList(): Promise<ApiEnvelope<AdminSavedActivityPlaceDto[]>> {
      return fetcher<AdminSavedActivityPlaceDto[]>({ method: "GET", path: "/api/admin/v1/my/activity-place-presets" });
    },
    /** 保存本人选中的地图地点，同一坐标更新说明 [auth] */
    AdminActivityPlacePresetsControllerSave(body: AdminSaveActivityPlaceDto): Promise<ApiEnvelope<AdminSavedActivityPlaceDto>> {
      return fetcher<AdminSavedActivityPlaceDto>({ method: "POST", path: "/api/admin/v1/my/activity-place-presets", body });
    },
    /** 移除本人的常用地点，保留活动中已使用的地点 [auth] */
    AdminActivityPlacePresetsControllerRemove(id: string): Promise<ApiEnvelope<IdParamDto>> {
      return fetcher<IdParamDto>({ method: "DELETE", path: `/api/admin/v1/my/activity-place-presets/${id}` });
    },
    /** 查询我提交且仍可撤回的活动发布申请 [auth] */
    AdminMyActivityPublishReviewsControllerPending(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AdminMyPendingActivityPublishReviewDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminMyPendingActivityPublishReviewDto[] }>({ method: "GET", path: "/api/admin/v1/my/activity-publish-reviews/pending", query });
    },
    /** 按申请号和活动 ID 撤回我提交的待审申请 [auth] */
    AdminMyActivityPublishReviewsControllerWithdraw(reviewId: string, body: AdminWithdrawMyActivityPublishReviewDto): Promise<ApiEnvelope<AdminMyActivityPublishReviewWithdrawalDto>> {
      return fetcher<AdminMyActivityPublishReviewWithdrawalDto>({ method: "POST", path: `/api/admin/v1/my/activity-publish-reviews/${reviewId}/withdraw`, body });
    },
    /** 列出启用的通知类型及订阅模板状态，保留已失效类型的现存配置 [rbac: notification.read.record] */
    NotificationWechatTemplateAdminControllerList(): Promise<ApiEnvelope<WechatSubscribeTemplateListItemDto[]>> {
      return fetcher<WechatSubscribeTemplateListItemDto[]>({ method: "GET", path: "/api/admin/v1/notification-wechat-templates" });
    },
    /** 配置某通知类型的微信模板 ID + 启用态(upsert;运营改不重部署;类型须 ∈ notification_type 字典) [rbac: notification.update.template] */
    NotificationWechatTemplateAdminControllerUpsert(typeCode: string, body: UpsertWechatSubscribeTemplateDto): Promise<ApiEnvelope<WechatSubscribeTemplateDto>> {
      return fetcher<WechatSubscribeTemplateDto>({ method: "PUT", path: `/api/admin/v1/notification-wechat-templates/${typeCode}`, body });
    },
    /** 通知分页列表(status/type/visibility/pinned 过滤;admin 见全部状态全可见档;回显 readCount) [rbac: notification.read.record] */
    NotificationAdminControllerList(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "notificationTypeCode"?: string; "visibilityCode"?: string; "pinned"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": NotificationAdminListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": NotificationAdminListItemDto[] }>({ method: "GET", path: "/api/admin/v1/notifications", query });
    },
    /** 新建通知草稿(create → draft) [rbac: notification.create.record] */
    NotificationAdminControllerCreate(body: CreateNotificationDto): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "POST", path: "/api/admin/v1/notifications", body });
    },
    /** 通知详情(回显 readCount〔不自增〕) [rbac: notification.read.record] */
    NotificationAdminControllerDetail(id: string): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "GET", path: `/api/admin/v1/notifications/${id}` });
    },
    /** 更新 admin 广播通知(published 的 Effect 字段真实变化自动回 draft;pinned/语义等价更新不撤回;archived/system-directed → 31030) [rbac: notification.update.record] */
    NotificationAdminControllerUpdate(id: string, body: UpdateNotificationDto): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "PATCH", path: `/api/admin/v1/notifications/${id}`, body });
    },
    /** 软删 admin 广播通知(system-directed → 31030) [rbac: notification.delete.record] */
    NotificationAdminControllerRemove(id: string): Promise<ApiEnvelope<Record<string, unknown> | null>> {
      return fetcher<Record<string, unknown> | null>({ method: "DELETE", path: `/api/admin/v1/notifications/${id}` });
    },
    /** 归档 admin 广播通知(published → archived,终态不可逆;system-directed → 31030) [rbac: notification.publish.record] */
    NotificationAdminControllerArchive(id: string): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "POST", path: `/api/admin/v1/notifications/${id}/archive` });
    },
    /** 发布 admin 广播通知(draft → published,publishGeneration 原子 +1,置 publishedAt = 推送时刻;system-directed → 31030) [rbac: notification.publish.record] */
    NotificationAdminControllerPublish(id: string): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "POST", path: `/api/admin/v1/notifications/${id}/publish` });
    },
    /** 重发系统定向通知的企业微信投递(建新 child + 新 eventKey;默认只放行上次是 rate-limited / provider-contract-error 的,越界需 overrideReason=true;已 SENT / 在途 attempt / 非系统定向一概拒) [rbac: notification.replay.wecom] */
    NotificationAdminControllerReplayWecom(id: string, body: ReplayNotificationWecomDto): Promise<ApiEnvelope<NotificationWecomReplayResultDto>> {
      return fetcher<NotificationWecomReplayResultDto>({ method: "POST", path: `/api/admin/v1/notifications/${id}/replay-wecom`, body });
    },
    /** 显式发起 admin 广播短信兜底(计费确认必需:confirmed=true 才真发,false 仅预览;须已发布且声明短信渠道;system-directed → 31013) [rbac: notification.send.sms] */
    NotificationAdminControllerSendSms(id: string, body: SendNotificationSmsDto): Promise<ApiEnvelope<NotificationSmsSendResultDto>> {
      return fetcher<NotificationSmsSendResultDto>({ method: "POST", path: `/api/admin/v1/notifications/${id}/send-sms`, body });
    },
    /** 撤回 admin 广播通知(published → draft,保留 publishedAt;system-directed → 31030) [rbac: notification.publish.record] */
    NotificationAdminControllerUnpublish(id: string): Promise<ApiEnvelope<NotificationAdminDetailDto>> {
      return fetcher<NotificationAdminDetailDto>({ method: "POST", path: `/api/admin/v1/notifications/${id}/unpublish` });
    },
    /** 列出组织节点(分页;parentId=null 过滤根节点) [rbac: org.read.node] */
    OrganizationsControllerList(query?: { "page"?: number; "pageSize"?: number; "parentId"?: string; "nodeTypeCode"?: string; "status"?: "ACTIVE" | "INACTIVE"; "q"?: string; "nameContains"?: string; "codeContains"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": OrganizationReadDto[] }>> {
      return fetcher<PageResultDto & { "items": OrganizationReadDto[] }>({ method: "GET", path: "/api/admin/v1/organizations", query });
    },
    /** 创建组织节点(parentId 不传 = 根节点;V2 第一阶段单根上限 1) [rbac: org.create.node] */
    OrganizationsControllerCreate(body: CreateOrganizationDto): Promise<ApiEnvelope<OrganizationResponseDto>> {
      return fetcher<OrganizationResponseDto>({ method: "POST", path: "/api/admin/v1/organizations", body });
    },
    /** 组织选择器投影(q 模糊 name+code;limit≤100,默认 20) [rbac: org.read.node] */
    OrganizationsControllerOptions(query?: { "q"?: string; "nodeTypeCode"?: string; "status"?: "ACTIVE" | "INACTIVE"; "limit"?: number }): Promise<ApiEnvelope<OrganizationOptionsResponseDto>> {
      return fetcher<OrganizationOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/organizations/options", query });
    },
    /** 组织树形(从根开始嵌套;深度无限制) [rbac: org.read.node] */
    OrganizationsControllerTree(query?: { "status"?: "ACTIVE" | "INACTIVE" }): Promise<ApiEnvelope<OrganizationTreeNodeDto[]>> {
      return fetcher<OrganizationTreeNodeDto[]>({ method: "GET", path: "/api/admin/v1/organizations/tree", query });
    },
    /** 组织树极简投影(id/label/code/children,表单级联选择器用) [rbac: org.read.node] */
    OrganizationsControllerTreeOptions(query?: { "status"?: "ACTIVE" | "INACTIVE" }): Promise<ApiEnvelope<OrganizationTreeOptionItemDto[]>> {
      return fetcher<OrganizationTreeOptionItemDto[]>({ method: "GET", path: "/api/admin/v1/organizations/tree-options", query });
    },
    /** 组织树 + 每节点归属计数(directMembershipCount 直属 / subtreeMembershipCount 含后代;ACTIVE 归属条数,展示读) [rbac: org.read.node] */
    OrganizationsControllerTreeWithSummary(query?: { "status"?: "ACTIVE" | "INACTIVE" }): Promise<ApiEnvelope<OrganizationTreeWithSummaryNodeDto[]>> {
      return fetcher<OrganizationTreeWithSummaryNodeDto[]>({ method: "GET", path: "/api/admin/v1/organizations/tree-with-summary", query });
    },
    /** 组织节点详情 [rbac: org.read.node] */
    OrganizationsControllerFindOne(id: string): Promise<ApiEnvelope<OrganizationReadDto>> {
      return fetcher<OrganizationReadDto>({ method: "GET", path: `/api/admin/v1/organizations/${id}` });
    },
    /** 更新组织节点(name / sortOrder / nodeTypeCode;**禁止改 parentId**) [rbac: org.update.node] */
    OrganizationsControllerUpdate(id: string, body: UpdateOrganizationDto): Promise<ApiEnvelope<OrganizationResponseDto>> {
      return fetcher<OrganizationResponseDto>({ method: "PATCH", path: `/api/admin/v1/organizations/${id}`, body });
    },
    /** 软删组织节点(P0-F PR-2A D3=A 放宽:ops-admin 可调;有子节点 / 成员归属 / 唯一活跃根则拒绝) [rbac: org.delete.node] */
    OrganizationsControllerSoftDelete(id: string): Promise<ApiEnvelope<OrganizationResponseDto>> {
      return fetcher<OrganizationResponseDto>({ method: "DELETE", path: `/api/admin/v1/organizations/${id}` });
    },
    /** 重挂组织节点父级(reparent;禁改根节点父级 / 目标父=自身或后代成环 → 拒;事务内重算 closure) [rbac: org.move.node] */
    OrganizationsControllerMove(id: string, body: MoveOrganizationDto): Promise<ApiEnvelope<OrganizationResponseDto>> {
      return fetcher<OrganizationResponseDto>({ method: "POST", path: `/api/admin/v1/organizations/${id}/move`, body });
    },
    /** 启停组织节点(只改 status;停用唯一活跃根 → LAST_ROOT_PROTECTED) [rbac: org.update.node] */
    OrganizationsControllerUpdateStatus(id: string, body: UpdateOrganizationStatusDto): Promise<ApiEnvelope<OrganizationResponseDto>> {
      return fetcher<OrganizationResponseDto>({ method: "PATCH", path: `/api/admin/v1/organizations/${id}/status`, body });
    },
    /** 组织轴队员下拉(该组织±后代的可选队员;复用 F1 members/options 投影;组织不存在 → 11001) [rbac: member.read.record] */
    MembershipsAdminControllerOrgMembersOptions(orgId: string, query?: { "q"?: string; "includeDescendants"?: boolean; "limit"?: number }): Promise<ApiEnvelope<MemberOptionsResponseDto>> {
      return fetcher<MemberOptionsResponseDto>({ method: "GET", path: `/api/admin/v1/organizations/${orgId}/members/options`, query });
    },
    /** 组织轴列归属(分页;includeDescendants 展开后代 + membershipType/status/q 过滤 + expand=member,organization;含历史与暂停,组织成员页请传 status=ACTIVE;组织不存在 → 11001) [rbac: membership.list.record] */
    MembershipsAdminControllerListForOrganization(orgId: string, query?: { "page"?: number; "pageSize"?: number; "includeDescendants"?: boolean; "membershipType"?: "PRIMARY" | "SECONDARY" | "TEMPORARY" | "SUPPORT"; "status"?: "ACTIVE" | "ENDED" | "SUSPENDED"; "q"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": MembershipResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": MembershipResponseDto[] }>({ method: "GET", path: `/api/admin/v1/organizations/${orgId}/memberships`, query });
    },
    /** 列出某组织当前任期内的在任职务 [rbac: position-assignment.read.record] */
    PositionAssignmentsControllerListByOrganization(orgId: string): Promise<ApiEnvelope<PositionAssignmentResponseDto[]>> {
      return fetcher<PositionAssignmentResponseDto[]>({ method: "GET", path: `/api/admin/v1/organizations/${orgId}/position-assignments` });
    },
    /** 任命(校验 active 职务/规则、严格兼任交集、人数上限、归属要求、任期；锁后重算) [rbac: position-assignment.create.record] */
    PositionAssignmentsControllerCreate(orgId: string, body: CreatePositionAssignmentDto): Promise<ApiEnvelope<PositionAssignmentResponseDto>> {
      return fetcher<PositionAssignmentResponseDto>({ method: "POST", path: `/api/admin/v1/organizations/${orgId}/position-assignments`, body });
    },
    /** 某组织被谁分管(直接分管 + 祖先 TREE 继承覆盖,标 coverage;展示读 closure 非判权) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerSupervisors(orgId: string): Promise<ApiEnvelope<OrganizationSupervisorDto[]>> {
      return fetcher<OrganizationSupervisorDto[]>({ method: "GET", path: `/api/admin/v1/organizations/${orgId}/supervisors` });
    },
    /** 全局分页任职总表(organizationId+includeDescendants/memberId/positionId/status/q 过滤 + expand=member,position,organization;缺省含 REVOKED 历史) [rbac: position-assignment.read.record] */
    PositionAssignmentsControllerPage(query?: { "page"?: number; "pageSize"?: number; "organizationId"?: string; "includeDescendants"?: boolean; "memberId"?: string; "positionId"?: string; "status"?: "ACTIVE" | "ENDED" | "REVOKED"; "effectiveOnly"?: boolean; "q"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": PositionAssignmentResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": PositionAssignmentResponseDto[] }>({ method: "GET", path: "/api/admin/v1/position-assignments", query });
    },
    /** 预检任命(dry-run:任期 + 存在性/member ACTIVE + active 配置/归属/兼任/人数上限全量收集；只读时点建议) [rbac: position-assignment.read.record] */
    PositionAssignmentsControllerPreview(body: PreviewPositionAssignmentDto): Promise<ApiEnvelope<PositionAssignmentPreviewResponseDto>> {
      return fetcher<PositionAssignmentPreviewResponseDto>({ method: "POST", path: "/api/admin/v1/position-assignments/preview", body });
    },
    /** 查单条任职(detail;找不到未软删记录 → 32020) [rbac: position-assignment.read.record] */
    PositionAssignmentsControllerFindOne(id: string): Promise<ApiEnvelope<PositionAssignmentResponseDto>> {
      return fetcher<PositionAssignmentResponseDto>({ method: "GET", path: `/api/admin/v1/position-assignments/${id}` });
    },
    /** 任职变更/历史链(以 :id 锚定人-组织-职务三元组) [rbac: position-assignment.read.history] */
    PositionAssignmentsControllerHistory(id: string): Promise<ApiEnvelope<PositionAssignmentResponseDto[]>> {
      return fetcher<PositionAssignmentResponseDto[]>({ method: "GET", path: `/api/admin/v1/position-assignments/${id}/history` });
    },
    /** 撤销任职(status=REVOKED + 撤销人 + endedAt；required/minCount 不阻断) [rbac: position-assignment.revoke.record] */
    PositionAssignmentsControllerRevoke(id: string): Promise<ApiEnvelope<PositionAssignmentResponseDto>> {
      return fetcher<PositionAssignmentResponseDto>({ method: "POST", path: `/api/admin/v1/position-assignments/${id}/revoke` });
    },
    /** 列出职务规则(分页 + 过滤 nodeTypeCode / positionId / status) [rbac: position-rule.read.record] */
    PositionRulesControllerList(query?: { "page"?: number; "pageSize"?: number; "nodeTypeCode"?: string; "positionId"?: string; "status"?: "ACTIVE" | "INACTIVE" }): Promise<ApiEnvelope<PageResultDto & { "items": PositionRuleResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": PositionRuleResponseDto[] }>({ method: "GET", path: "/api/admin/v1/position-rules", query });
    },
    /** 创建职务规则(校验字典/职务/唯一键 + required/min/max 一致性) [rbac: position-rule.create.record] */
    PositionRulesControllerCreate(body: CreatePositionRuleDto): Promise<ApiEnvelope<PositionRuleResponseDto>> {
      return fetcher<PositionRuleResponseDto>({ method: "POST", path: "/api/admin/v1/position-rules", body });
    },
    /** 部分更新职务规则(合并现值校验 required/min/max；禁改 nodeTypeCode/positionId) [rbac: position-rule.update.record] */
    PositionRulesControllerUpdate(id: string, body: UpdatePositionRuleDto): Promise<ApiEnvelope<PositionRuleResponseDto>> {
      return fetcher<PositionRuleResponseDto>({ method: "PATCH", path: `/api/admin/v1/position-rules/${id}`, body });
    },
    /** 软删职务规则 [rbac: position-rule.delete.record] */
    PositionRulesControllerSoftDelete(id: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: `/api/admin/v1/position-rules/${id}` });
    },
    /** 列出职务定义(分页 + 过滤 categoryCode / status) [rbac: position.read.definition] */
    PositionsControllerList(query?: { "page"?: number; "pageSize"?: number; "categoryCode"?: "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL"; "status"?: "ACTIVE" | "INACTIVE" }): Promise<ApiEnvelope<PageResultDto & { "items": PositionResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": PositionResponseDto[] }>({ method: "GET", path: "/api/admin/v1/positions", query });
    },
    /** 创建职务定义(code kebab 唯一) [rbac: position.create.definition] */
    PositionsControllerCreate(body: CreatePositionDto): Promise<ApiEnvelope<PositionResponseDto>> {
      return fetcher<PositionResponseDto>({ method: "POST", path: "/api/admin/v1/positions", body });
    },
    /** 职务选择器投影(q 模糊 name;limit≤100,默认 20) [rbac: position.read.definition] */
    PositionsControllerOptions(query?: { "organizationId"?: string; "categoryCode"?: "LEADER" | "DEPUTY" | "STAFF" | "TECHNICAL"; "status"?: "ACTIVE" | "INACTIVE"; "q"?: string; "limit"?: number }): Promise<ApiEnvelope<PositionOptionsResponseDto>> {
      return fetcher<PositionOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/positions/options", query });
    },
    /** 职务定义详情(软删返 404) [rbac: position.read.definition] */
    PositionsControllerFindOne(id: string): Promise<ApiEnvelope<PositionResponseDto>> {
      return fetcher<PositionResponseDto>({ method: "GET", path: `/api/admin/v1/positions/${id}` });
    },
    /** 部分更新职务定义(白名单禁改 code,由 ValidationPipe 拦截) [rbac: position.update.definition] */
    PositionsControllerUpdate(id: string, body: UpdatePositionDto): Promise<ApiEnvelope<PositionResponseDto>> {
      return fetcher<PositionResponseDto>({ method: "PATCH", path: `/api/admin/v1/positions/${id}`, body });
    },
    /** 软删职务定义(被职务规则引用时禁删 → 32003) [rbac: position.delete.definition] */
    PositionsControllerSoftDelete(id: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: `/api/admin/v1/positions/${id}` });
    },
    /** 招新报名分页列表(可按 cycleId / statusCode / riskLevel〔S4b 人工队列三栏 normal/high/system〕过滤;身份证号/手机列表掩码) [rbac: recruitment-application.read.record] */
    RecruitmentApplicationsAdminControllerList(query?: { "page"?: number; "pageSize"?: number; "cycleId"?: string; "statusCode"?: string; "riskLevel"?: "normal" | "high" | "system" }): Promise<ApiEnvelope<PageResultDto & { "items": RecruitmentApplicationAdminDto[] }>> {
      return fetcher<PageResultDto & { "items": RecruitmentApplicationAdminDto[] }>({ method: "GET", path: "/api/admin/v1/recruitment/applications", query });
    },
    /** 批量标门槛(匹配键 临时编号/手机/姓名+手机,签到记录导入由前端解析为数组;逐行复用单行 markThreshold = 逐行幂等 + 逐行容错〔某行匹配不上/状态非法不整批回滚〕+ 自动推进;返回 per-row 结果 + 批次汇总) [rbac: recruitment-application.mark.threshold] */
    RecruitmentApplicationsAdminControllerBatchMarkThreshold(body: BatchMarkThresholdDto): Promise<ApiEnvelope<BatchMarkThresholdResultDto>> {
      return fetcher<BatchMarkThresholdResultDto>({ method: "POST", path: "/api/admin/v1/recruitment/applications/batch-mark-threshold", body });
    },
    /** 批量导出 CSV(按筛选 全部/待人工/已初审/门槛未完成/待评定/公示/发号/淘汰;持 read.sensitive → 明文证件号/手机列 / 仅 read.record → 脱敏列〔S3 分级,脱敏复用 toAdminDto〕;读操作记审计) [rbac: recruitment-application.read.record] */
    RecruitmentApplicationsAdminControllerExport(body: ExportRecruitmentApplicationsDto): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "POST", path: "/api/admin/v1/recruitment/applications/export", body });
    },
    /** 列出某报名的全部证书申报(一证一行;编号默认掩码、imageCount 代替 key;明文与审核人需敏感码) [rbac: recruitment-application.read.record] */
    RecruitmentCertificateClaimsAdminControllerList(applicationId: string): Promise<ApiEnvelope<RecruitmentCertificateClaimListResponseDto>> {
      return fetcher<RecruitmentCertificateClaimListResponseDto>({ method: "GET", path: `/api/admin/v1/recruitment/applications/${applicationId}/certificate-claims` });
    },
    /** 招新报名详情(敏感分级 S3:持 read.sensitive 看明文身份证号/手机,仅 read.record 看脱敏;字段集不变;读 PII 记审计) [rbac: recruitment-application.read.record] */
    RecruitmentApplicationsAdminControllerDetail(id: string): Promise<ApiEnvelope<RecruitmentApplicationAdminDto>> {
      return fetcher<RecruitmentApplicationAdminDto>({ method: "GET", path: `/api/admin/v1/recruitment/applications/${id}` });
    },
    /** admin 改报名资料(R1 白名单:非身份字段恒可改;身份字段 realName/idCardNumber/birthDate/genderCode 仅 manual_review 或非大陆证件记录,verified 大陆 → 28045;大陆 birthDate/genderCode 恒由证件号派生不可直改;大陆改证件号 → 校验位/年龄复检 + 重派生 + 同轮去重;promoted/已脱敏行 → 28041;不含 phone/openid〔走自助换绑〕;必落 audit) [rbac: recruitment-application.update.record] */
    RecruitmentApplicationsAdminControllerUpdate(id: string, body: UpdateRecruitmentApplicationDto): Promise<ApiEnvelope<RecruitmentApplicationAdminDto>> {
      return fetcher<RecruitmentApplicationAdminDto>({ method: "PATCH", path: `/api/admin/v1/recruitment/applications/${id}`, body });
    },
    /** 综合评定/淘汰(单一人工闸;pending_evaluation 通过→公示·不通过→未通过;verified approved=false→门槛超期淘汰;他态或门槛未齐 approve→28041) [rbac: recruitment-application.evaluate.assessment] */
    RecruitmentApplicationsAdminControllerEvaluate(id: string, body: EvaluateRecruitmentApplicationDto): Promise<ApiEnvelope<RecruitmentApplicationAdminDto>> {
      return fetcher<RecruitmentApplicationAdminDto>({ method: "POST", path: `/api/admin/v1/recruitment/applications/${id}/evaluate`, body });
    },
    /** 取证件照短 TTL signed-URL(L3;不入日志/snapshot;读图记审计;敏感分级 S3) [rbac: recruitment-application.read.sensitive] */
    RecruitmentApplicationsAdminControllerIdCardImageUrl(id: string): Promise<ApiEnvelope<IdCardImageUrlResponseDto>> {
      return fetcher<IdCardImageUrlResponseDto>({ method: "GET", path: `/api/admin/v1/recruitment/applications/${id}/id-card-image-url` });
    },
    /** 单人手动建档(publicity 报名逐条发号建 User+Member;与批量共用同一建档内核/原子号段/通知派发;非大陆证件须先补齐 birthDate/genderCode,缺 → 28047;锚点择优 openid 未占用→微信 / openid 缺·占用且 phone 未占用→手机 / 双缺双占→28046;非 publicity〔含已 promoted 重跑〕→ 28041 幂等零重复) [rbac: recruitment-application.promote.single] */
    RecruitmentApplicationsAdminControllerPromoteSingle(id: string): Promise<ApiEnvelope<PromoteSingleResultDto>> {
      return fetcher<PromoteSingleResultDto>({ method: "POST", path: `/api/admin/v1/recruitment/applications/${id}/promote-single` });
    },
    /** 人工 resolve(manual_review 或 pending_verification 真卡死态〔verifyOutcome 已落库;核验在途态不可碰〕;approved→verified 发临时编号〔受容量限;mismatch 卡死态只能 reject〕/ 否→rejected;不可解或在途→28040) [rbac: recruitment-application.resolve.manual] */
    RecruitmentApplicationsAdminControllerResolve(id: string, body: ResolveRecruitmentApplicationDto): Promise<ApiEnvelope<RecruitmentApplicationAdminDto>> {
      return fetcher<RecruitmentApplicationAdminDto>({ method: "POST", path: `/api/admin/v1/recruitment/applications/${id}/resolve`, body });
    },
    /** 标/清门槛(仅巡山×2/培训三项人工门槛;⚠️ 契约收紧:急救资质 redCross 与 BSAFE 已改为证书申报审核结论的派生投影,传这两个 code 无论 completed 真假一律 28063;清标不受闸;幂等;仅 verified/pending_evaluation 态;末次完成自动→待综合评定) [rbac: recruitment-application.mark.threshold] */
    RecruitmentApplicationsAdminControllerMarkThreshold(id: string, body: MarkThresholdDto): Promise<ApiEnvelope<RecruitmentApplicationAdminDto>> {
      return fetcher<RecruitmentApplicationAdminDto>({ method: "PATCH", path: `/api/admin/v1/recruitment/applications/${id}/thresholds`, body });
    },
    /** 证书申报详情(授权不只靠 claimId —— 连带校验其报名真实且未软删) [rbac: recruitment-application.read.record] */
    RecruitmentCertificateClaimsAdminControllerFindOne(id: string): Promise<ApiEnvelope<RecruitmentCertificateClaimAdminDto>> {
      return fetcher<RecruitmentCertificateClaimAdminDto>({ method: "GET", path: `/api/admin/v1/recruitment/certificate-claims/${id}` });
    },
    /** 取证书申报证据图短 TTL signed-URL(只返 URL 不返 key;no-store;URL 不入日志/审计/snapshot) [rbac: recruitment-application.read.sensitive] */
    RecruitmentCertificateClaimsAdminControllerImageUrls(id: string): Promise<ApiEnvelope<RecruitmentCertificateClaimImageUrlsResponseDto>> {
      return fetcher<RecruitmentCertificateClaimImageUrlsResponseDto>({ method: "GET", path: `/api/admin/v1/recruitment/certificate-claims/${id}/image-urls` });
    },
    /** 审核单张证书申报(APPROVE 锁定 Standard/Policy/机构/编号/日期;REJECT 与 NEEDS_INFO 需 note;version 为 CAS) [rbac: recruitment-application.review.certificate] */
    RecruitmentCertificateClaimsAdminControllerReview(id: string, body: ReviewCertificateClaimDto): Promise<ApiEnvelope<RecruitmentCertificateClaimAdminDto>> {
      return fetcher<RecruitmentCertificateClaimAdminDto>({ method: "POST", path: `/api/admin/v1/recruitment/certificate-claims/${id}/review`, body });
    },
    /** 撤回已通过的审核结论(APPROVED → SUBMITTED;清空 Standard/Policy/机构与审核字段;note 必填,写高价值审计) [rbac: recruitment-application.review.certificate] */
    RecruitmentCertificateClaimsAdminControllerRevokeReview(id: string, body: RevokeCertificateClaimReviewDto): Promise<ApiEnvelope<RecruitmentCertificateClaimAdminDto>> {
      return fetcher<RecruitmentCertificateClaimAdminDto>({ method: "POST", path: `/api/admin/v1/recruitment/certificate-claims/${id}/revoke-review`, body });
    },
    /** 招新轮次分页列表 [rbac: recruitment-cycle.read.record] */
    RecruitmentCyclesControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": RecruitmentCycleResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": RecruitmentCycleResponseDto[] }>({ method: "GET", path: "/api/admin/v1/recruitment/cycles", query });
    },
    /** 创建招新轮次(默认 closed,需显式开轮) [rbac: recruitment-cycle.create.record] */
    RecruitmentCyclesControllerCreate(body: CreateRecruitmentCycleDto): Promise<ApiEnvelope<RecruitmentCycleResponseDto>> {
      return fetcher<RecruitmentCycleResponseDto>({ method: "POST", path: "/api/admin/v1/recruitment/cycles", body });
    },
    /** 招新轮次详情 [rbac: recruitment-cycle.read.record] */
    RecruitmentCyclesControllerDetail(id: string): Promise<ApiEnvelope<RecruitmentCycleResponseDto>> {
      return fetcher<RecruitmentCycleResponseDto>({ method: "GET", path: `/api/admin/v1/recruitment/cycles/${id}` });
    },
    /** 更新招新轮次(开/关轮、容量、见面会/QQ群/通知模板;开 open 轮要求当前无其它 open 轮) [rbac: recruitment-cycle.update.record] */
    RecruitmentCyclesControllerUpdate(id: string, body: UpdateRecruitmentCycleDto): Promise<ApiEnvelope<RecruitmentCycleResponseDto>> {
      return fetcher<RecruitmentCycleResponseDto>({ method: "PATCH", path: `/api/admin/v1/recruitment/cycles/${id}`, body });
    },
    /** 公示结束一键发号:对公示报名按拼音序批量发永久编号 {YY}{NNN} + 建 User+Member+档案+紧急联系人(单事务原子/幂等;非大陆证件资料齐备亦可批量发号;不可发项 skip+report 不 block;空集零发) [rbac: recruitment-application.promote.member] */
    RecruitmentCyclesControllerPromote(id: string): Promise<ApiEnvelope<PromoteResultDto>> {
      return fetcher<PromoteResultDto>({ method: "POST", path: `/api/admin/v1/recruitment/cycles/${id}/promote` });
    },
    /** 一键发号前预检(纯读;复用 decidePromotionIssuance 结构性保证「预检=实发」;逐行可发/跳过 + 六类跳过原因 + 重复 openid 高亮 + 缺手机/生日/性别 + 特殊证件标识 + 汇总) [rbac: recruitment-application.promote.member] */
    RecruitmentCyclesControllerPromotePrecheck(id: string): Promise<ApiEnvelope<PromotePrecheckResultDto>> {
      return fetcher<PromotePrecheckResultDto>({ method: "GET", path: `/api/admin/v1/recruitment/cycles/${id}/promote-precheck` });
    },
    /** 公示名单(姓名 + 拟发编号,拼音序,零敏感;资料或登录锚不齐的项 needsManualBuild=true 不占号) [rbac: recruitment-application.read.record] */
    RecruitmentCyclesControllerPublicityList(id: string): Promise<ApiEnvelope<PublicityListResponseDto>> {
      return fetcher<PublicityListResponseDto>({ method: "GET", path: `/api/admin/v1/recruitment/cycles/${id}/publicity-list` });
    },
    /** 招新工作台聚合 stats(今日数据/待处理事项/门槛进度/综合评定/公示发号 五组;纯读零写;各业务态计数与 stage 派生同源) [rbac: recruitment-application.read.record] */
    RecruitmentCyclesControllerStats(id: string): Promise<ApiEnvelope<RecruitmentCycleStatsDto>> {
      return fetcher<RecruitmentCycleStatsDto>({ method: "GET", path: `/api/admin/v1/recruitment/cycles/${id}/stats` });
    },
    /** 跨活动报名横扫(审批工作台;分页 + 可选 statusCode/q/memberQ/activityQ/memberId/activityId/organizationId/includeDescendants/dateFrom/dateTo/expand=member,activity;脱离 :activityId 路径段;item 带 activity 上下文) [rbac: activity-registration.read.record] */
    AdminRegistrationsControllerListAll(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string; "q"?: string; "memberQ"?: string; "activityQ"?: string; "memberId"?: string; "activityId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "dateFrom"?: string; "dateTo"?: string; "expand"?: string; "reviewPendingOnly"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": AdminRegistrationListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AdminRegistrationListItemDto[] }>({ method: "GET", path: "/api/admin/v1/registrations", query });
    },
    /** 列角色绑定(可按 principalType × principalId × role × scopeType × status 过滤;含 scoped 各型) [rbac: role-binding.read.record] */
    RoleBindingsControllerList(query?: { "principalType"?: "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM"; "principalId"?: string; "roleId"?: string; "scopeType"?: "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF"; "status"?: "ACTIVE" | "ENDED" | "SUSPENDED" }): Promise<ApiEnvelope<RoleBindingResponseDto[]>> {
      return fetcher<RoleBindingResponseDto[]>({ method: "GET", path: "/api/admin/v1/role-bindings", query });
    },
    /** 建角色绑定(principal × role × scope + 任期;GLOBAL/ORGANIZATION/TREE/ACTIVITY/RESOURCE/SELF;scoped 入库不判,判权是 PR8) [rbac: role-binding.create.record] */
    RoleBindingsControllerCreate(body: CreateRoleBindingDto): Promise<ApiEnvelope<RoleBindingResponseDto>> {
      return fetcher<RoleBindingResponseDto>({ method: "POST", path: "/api/admin/v1/role-bindings", body });
    },
    /** 批量建角色绑定(≤200 条,逐条 ok/blocked/already-exists;already-exists=幂等 skip,重跑同批不报错) [rbac: role-binding.create.record] */
    RoleBindingsControllerCreateBatch(body: BatchCreateRoleBindingsDto): Promise<ApiEnvelope<BatchCreateRoleBindingsResponseDto>> {
      return fetcher<BatchCreateRoleBindingsResponseDto>({ method: "POST", path: "/api/admin/v1/role-bindings/batch", body });
    },
    /** 分页列角色绑定(既有 5 过滤 + scopeOrgId/roleCode/principalQ/includeExpired/q + expand=role,principal;默认仅当前生效) [rbac: role-binding.read.record] */
    RoleBindingsControllerPage(query?: { "page"?: number; "pageSize"?: number; "principalType"?: "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM"; "principalId"?: string; "roleId"?: string; "scopeType"?: "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF"; "status"?: "ACTIVE" | "ENDED" | "SUSPENDED"; "scopeOrgId"?: string; "roleCode"?: string; "principalQ"?: string; "includeExpired"?: boolean; "q"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": RoleBindingResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": RoleBindingResponseDto[] }>({ method: "GET", path: "/api/admin/v1/role-bindings/page", query });
    },
    /** 预检待建角色绑定(dry-run:与 create 同参同校验,零写入;冲突/非法逐项返 conflicts,deny 是数据) [rbac: role-binding.read.record] */
    RoleBindingsControllerPreview(query: { "principalType": "USER" | "MEMBER" | "POSITION_ASSIGNMENT" | "SERVICE_PRINCIPAL" | "SYSTEM"; "principalId"?: string; "roleId": string; "scopeType": "GLOBAL" | "ORGANIZATION" | "ORGANIZATION_TREE" | "ACTIVITY" | "RESOURCE" | "SELF"; "scopeOrgId"?: string; "scopeActivityId"?: string; "scopeResourceType"?: string; "scopeResourceId"?: string; "startedAt"?: string; "endedAt"?: string; "note"?: string }): Promise<ApiEnvelope<RoleBindingPreviewResponseDto>> {
      return fetcher<RoleBindingPreviewResponseDto>({ method: "GET", path: "/api/admin/v1/role-bindings/preview", query });
    },
    /** 查单条角色绑定(detail;找不到未软删记录 → 34001) [rbac: role-binding.read.record] */
    RoleBindingsControllerFindOne(id: string): Promise<ApiEnvelope<RoleBindingResponseDto>> {
      return fetcher<RoleBindingResponseDto>({ method: "GET", path: `/api/admin/v1/role-bindings/${id}` });
    },
    /** 改角色绑定(状态 / 任期 / note;不可改 principal/role/scope) [rbac: role-binding.update.record] */
    RoleBindingsControllerUpdate(id: string, body: UpdateRoleBindingDto): Promise<ApiEnvelope<RoleBindingResponseDto>> {
      return fetcher<RoleBindingResponseDto>({ method: "PATCH", path: `/api/admin/v1/role-bindings/${id}`, body });
    },
    /** 软删角色绑定(status=ENDED + endedAt + deletedAt;保历史) [rbac: role-binding.delete.record] */
    RoleBindingsControllerRemove(id: string): Promise<ApiEnvelope<RoleBindingResponseDto>> {
      return fetcher<RoleBindingResponseDto>({ method: "DELETE", path: `/api/admin/v1/role-bindings/${id}` });
    },
    /** 后台读取本人有效的分管选项 [auth] */
    SupervisedRosterControllerOptions(): Promise<ApiEnvelope<SupervisedRosterOptionDto[]>> {
      return fetcher<SupervisedRosterOptionDto[]>({ method: "GET", path: "/api/admin/v1/supervised-rosters" });
    },
    /** 后台主动查看分管范围内一名队员的档案联系电话 [rbac: member.read.roster-contact] */
    SupervisedRosterControllerContact(id: string, body: RosterContactRequestDto): Promise<ApiEnvelope<RosterContactResponseDto>> {
      return fetcher<RosterContactResponseDto>({ method: "POST", path: `/api/admin/v1/supervised-rosters/${id}/contact`, body });
    },
    /** 后台只读分管范围内的主归属成员 [rbac: member.read.record] */
    SupervisedRosterControllerList(id: string, query?: { "page"?: number; "pageSize"?: number; "keyword"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": SupervisedRosterMemberDto[] }>> {
      return fetcher<PageResultDto & { "items": SupervisedRosterMemberDto[] }>({ method: "GET", path: `/api/admin/v1/supervised-rosters/${id}/members`, query });
    },
    /** 列出当前在任分管(status=ACTIVE) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerList(): Promise<ApiEnvelope<SupervisionAssignmentResponseDto[]>> {
      return fetcher<SupervisionAssignmentResponseDto[]>({ method: "GET", path: "/api/admin/v1/supervision-assignments" });
    },
    /** 建分管(supervisor × org × scopeMode + 任期;与职务正交,不要求 supervisor 持职务) [rbac: supervision-assignment.create.record] */
    SupervisionAssignmentsControllerCreate(body: CreateSupervisionAssignmentDto): Promise<ApiEnvelope<SupervisionAssignmentResponseDto>> {
      return fetcher<SupervisionAssignmentResponseDto>({ method: "POST", path: "/api/admin/v1/supervision-assignments", body });
    },
    /** 覆盖范围预演(dry-run:某待建分管将覆盖哪些组织;EXACT=[该节点] / TREE=closure 展开含后代;零写入,展示读非判权) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerCoveragePreview(body: SupervisionCoveragePreviewDto): Promise<ApiEnvelope<SupervisionCoveragePreviewResponseDto>> {
      return fetcher<SupervisionCoveragePreviewResponseDto>({ method: "POST", path: "/api/admin/v1/supervision-assignments/coverage-preview", body });
    },
    /** 分页分管总表(supervisorMemberId/organizationId+includeDescendants/scopeMode/status/q 过滤 + expand=supervisor,organization;缺省含 REVOKED 历史) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerPage(query?: { "page"?: number; "pageSize"?: number; "supervisorMemberId"?: string; "organizationId"?: string; "includeDescendants"?: boolean; "scopeMode"?: "EXACT" | "TREE"; "status"?: "ACTIVE" | "ENDED" | "REVOKED"; "q"?: string; "expand"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": SupervisionAssignmentResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": SupervisionAssignmentResponseDto[] }>({ method: "GET", path: "/api/admin/v1/supervision-assignments/page", query });
    },
    /** 查单条分管(detail;找不到未软删记录 → 33001) [rbac: supervision-assignment.read.record] */
    SupervisionAssignmentsControllerFindOne(id: string): Promise<ApiEnvelope<SupervisionAssignmentResponseDto>> {
      return fetcher<SupervisionAssignmentResponseDto>({ method: "GET", path: `/api/admin/v1/supervision-assignments/${id}` });
    },
    /** 改分管(scopeMode / 任期 / note;不可改 supervisor/organization) [rbac: supervision-assignment.update.record] */
    SupervisionAssignmentsControllerUpdate(id: string, body: UpdateSupervisionAssignmentDto): Promise<ApiEnvelope<SupervisionAssignmentResponseDto>> {
      return fetcher<SupervisionAssignmentResponseDto>({ method: "PATCH", path: `/api/admin/v1/supervision-assignments/${id}`, body });
    },
    /** 撤销分管(status=REVOKED + 撤销人 + endedAt) [rbac: supervision-assignment.revoke.record] */
    SupervisionAssignmentsControllerRevoke(id: string): Promise<ApiEnvelope<SupervisionAssignmentResponseDto>> {
      return fetcher<SupervisionAssignmentResponseDto>({ method: "POST", path: `/api/admin/v1/supervision-assignments/${id}/revoke` });
    },
    /** 队保单分页列表(软删过滤;createdAt desc) [rbac: team-insurance-policy.read.record] */
    TeamInsurancePoliciesControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": TeamInsurancePolicyResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": TeamInsurancePolicyResponseDto[] }>({ method: "GET", path: "/api/admin/v1/team-insurance-policies", query });
    },
    /** 创建队保单(一张 = 一条;起保 ≤ 到期否则 26010) [rbac: team-insurance-policy.create.record] */
    TeamInsurancePoliciesControllerCreate(body: CreateTeamInsurancePolicyDto): Promise<ApiEnvelope<TeamInsurancePolicyResponseDto>> {
      return fetcher<TeamInsurancePolicyResponseDto>({ method: "POST", path: "/api/admin/v1/team-insurance-policies", body });
    },
    /** 队保单详情(不含覆盖名单,名单走 :id/members) [rbac: team-insurance-policy.read.record] */
    TeamInsurancePoliciesControllerFindOne(id: string): Promise<ApiEnvelope<TeamInsurancePolicyResponseDto>> {
      return fetcher<TeamInsurancePolicyResponseDto>({ method: "GET", path: `/api/admin/v1/team-insurance-policies/${id}` });
    },
    /** 部分更新队保单(终态起保 ≤ 到期否则 26010;note 传空串清空) [rbac: team-insurance-policy.update.record] */
    TeamInsurancePoliciesControllerUpdate(id: string, body: UpdateTeamInsurancePolicyDto): Promise<ApiEnvelope<TeamInsurancePolicyResponseDto>> {
      return fetcher<TeamInsurancePolicyResponseDto>({ method: "PATCH", path: `/api/admin/v1/team-insurance-policies/${id}`, body });
    },
    /** 软删队保单(不级联覆盖行,门槛查询对被删保单自然失效) [rbac: team-insurance-policy.delete.record] */
    TeamInsurancePoliciesControllerSoftDelete(id: string): Promise<ApiEnvelope<TeamInsurancePolicyResponseDto>> {
      return fetcher<TeamInsurancePolicyResponseDto>({ method: "DELETE", path: `/api/admin/v1/team-insurance-policies/${id}` });
    },
    /** 保单覆盖名单分页列表(含队员编号/姓名摘要) [rbac: team-insurance-policy.read.record] */
    TeamInsurancePoliciesControllerListCoverage(id: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": TeamInsuranceCoverageResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": TeamInsuranceCoverageResponseDto[] }>({ method: "GET", path: `/api/admin/v1/team-insurance-policies/${id}/members`, query });
    },
    /** 覆盖名单单加队员(重复 → 26004;队员须存在未软删) [rbac: team-insurance-policy.add.member] */
    TeamInsurancePoliciesControllerAddMember(id: string, body: AddTeamInsuranceCoverageDto): Promise<ApiEnvelope<TeamInsuranceCoverageResponseDto>> {
      return fetcher<TeamInsuranceCoverageResponseDto>({ method: "POST", path: `/api/admin/v1/team-insurance-policies/${id}/members`, body });
    },
    /** 全体在册一键加入覆盖名单(仅 ACTIVE 未软删队员;幂等,已在名单跳过,二跑 addedCount=0) [rbac: team-insurance-policy.add.member] */
    TeamInsurancePoliciesControllerAddAllActiveMembers(id: string): Promise<ApiEnvelope<AddAllActiveCoverageResultDto>> {
      return fetcher<AddAllActiveCoverageResultDto>({ method: "POST", path: `/api/admin/v1/team-insurance-policies/${id}/members/add-all-active` });
    },
    /** 覆盖名单移除队员(软删覆盖行;partial unique 允许重新加入;不在名单 → 26003) [rbac: team-insurance-policy.remove.member] */
    TeamInsurancePoliciesControllerRemoveMember(id: string, memberId: string): Promise<ApiEnvelope<TeamInsuranceCoverageResponseDto>> {
      return fetcher<TeamInsuranceCoverageResponseDto>({ method: "DELETE", path: `/api/admin/v1/team-insurance-policies/${id}/members/${memberId}` });
    },
    /** 入队申请分页列表(可按 cycleId / statusCode 过滤;贡献值列表不算) [rbac: team-join-application.read.record] */
    TeamJoinApplicationsAdminControllerList(query?: { "page"?: number; "pageSize"?: number; "cycleId"?: string; "statusCode"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": TeamJoinApplicationAdminDto[] }>> {
      return fetcher<PageResultDto & { "items": TeamJoinApplicationAdminDto[] }>({ method: "GET", path: "/api/admin/v1/team-join/applications", query });
    },
    /** 入队申请详情(含各 gate 实况 + 实时贡献值汇总) [rbac: team-join-application.read.record] */
    TeamJoinApplicationsAdminControllerDetail(id: string): Promise<ApiEnvelope<TeamJoinApplicationAdminDto>> {
      return fetcher<TeamJoinApplicationAdminDto>({ method: "GET", path: `/api/admin/v1/team-join/applications/${id}` });
    },
    /** 综合评估/淘汰(单一人工闸;pending_evaluation 通过→待入队·不通过→未通过;joining approved=false→门槛超期淘汰;他态或门槛未齐 approve→冲突) [rbac: team-join-application.evaluate.assessment] */
    TeamJoinApplicationsAdminControllerEvaluate(id: string, body: EvaluateTeamJoinApplicationDto): Promise<ApiEnvelope<TeamJoinApplicationAdminDto>> {
      return fetcher<TeamJoinApplicationAdminDto>({ method: "POST", path: `/api/admin/v1/team-join/applications/${id}/evaluate`, body });
    },
    /** 标 gate(8 通用 + 4 专业队;通过/未通过 + 完成日 + dept-assessment 可延长期;幂等;仅 joining/pending_evaluation 态;末次 8 通用全过 + 贡献值≥5 自动→待综合评估) [rbac: team-join-application.mark.gate] */
    TeamJoinApplicationsAdminControllerMarkGate(id: string, body: MarkGateDto): Promise<ApiEnvelope<TeamJoinApplicationAdminDto>> {
      return fetcher<TeamJoinApplicationAdminDto>({ method: "PATCH", path: `/api/admin/v1/team-join/applications/${id}/gates`, body });
    },
    /** 一键入队(志愿者→队员):approved 申请选定单一部门 → 单事务设部门 + 级别 level-1 → joined(原子/幂等;专业队需对应 gate 过;选定部门须在候选;approved 资格不随轮关闭失效) [rbac: team-join-application.join.member] */
    TeamJoinApplicationsAdminControllerJoin(id: string, body: JoinTeamJoinApplicationDto): Promise<ApiEnvelope<TeamJoinApplicationAdminDto>> {
      return fetcher<TeamJoinApplicationAdminDto>({ method: "POST", path: `/api/admin/v1/team-join/applications/${id}/join`, body });
    },
    /** 撤回待入队申请的评定，保留原评定审计；选新部门另需 org.read.node [rbac: team-join-application.evaluate.assessment] */
    TeamJoinApplicationsAdminControllerWithdrawEvaluation(id: string, body: WithdrawTeamJoinEvaluationDto): Promise<ApiEnvelope<TeamJoinApplicationAdminDto>> {
      return fetcher<TeamJoinApplicationAdminDto>({ method: "POST", path: `/api/admin/v1/team-join/applications/${id}/withdraw-evaluation`, body });
    },
    /** 入队轮分页列表 [rbac: team-join-cycle.read.record] */
    TeamJoinCyclesControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": TeamJoinCycleResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": TeamJoinCycleResponseDto[] }>({ method: "GET", path: "/api/admin/v1/team-join/cycles", query });
    },
    /** 创建入队轮(默认 closed;可配置开放候选部门清单与候选数上限,清单 org 须 ACTIVE) [rbac: team-join-cycle.create.record] */
    TeamJoinCyclesControllerCreate(body: CreateTeamJoinCycleDto): Promise<ApiEnvelope<TeamJoinCycleResponseDto>> {
      return fetcher<TeamJoinCycleResponseDto>({ method: "POST", path: "/api/admin/v1/team-join/cycles", body });
    },
    /** 入队轮详情 [rbac: team-join-cycle.read.record] */
    TeamJoinCyclesControllerDetail(id: string): Promise<ApiEnvelope<TeamJoinCycleResponseDto>> {
      return fetcher<TeamJoinCycleResponseDto>({ method: "GET", path: `/api/admin/v1/team-join/cycles/${id}` });
    },
    /** 更新入队轮(开/关轮、轮次名、开放候选部门清单与候选数上限;开 open 轮要求当前无其它 open 轮) [rbac: team-join-cycle.update.record] */
    TeamJoinCyclesControllerUpdate(id: string, body: UpdateTeamJoinCycleDto): Promise<ApiEnvelope<TeamJoinCycleResponseDto>> {
      return fetcher<TeamJoinCycleResponseDto>({ method: "PATCH", path: `/api/admin/v1/team-join/cycles/${id}`, body });
    },
    /** 用户列表(分页;ADMIN 仅能看到 USER) [rbac: user.read.account] */
    UsersControllerList(query?: { "page"?: number; "pageSize"?: number; "q"?: string; "role"?: "SUPER_ADMIN" | "ADMIN" | "USER"; "status"?: "ACTIVE" | "DISABLED"; "memberId"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": UserResponseDto[] }>> {
      return fetcher<PageResultDto & { "items": UserResponseDto[] }>({ method: "GET", path: "/api/admin/v1/users", query });
    },
    /** 创建用户;SUPER_ADMIN 可创建 ADMIN/USER,ADMIN 只能创建 USER [rbac: user.create.account] */
    UsersControllerCreate(body: CreateUserDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "POST", path: "/api/admin/v1/users", body });
    },
    /** 用户选择器投影(q 模糊 username+nickname+email+phone;canViewUser 可见性裁剪保留) [rbac: user.read.account] */
    UsersControllerOptions(query?: { "q"?: string; "limit"?: number }): Promise<ApiEnvelope<UserOptionsResponseDto>> {
      return fetcher<UserOptionsResponseDto>({ method: "GET", path: "/api/admin/v1/users/options", query });
    },
    /** 用户详情(ADMIN 仅能查看 USER) [rbac: user.read.account] */
    UsersControllerFindOne(id: string): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "GET", path: `/api/admin/v1/users/${id}` });
    },
    /** 修改用户资料(不含 username / 密码 / 角色 / 状态) [rbac: user.update.account] */
    UsersControllerUpdate(id: string, body: UpdateUserDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "PATCH", path: `/api/admin/v1/users/${id}`, body });
    },
    /** 软删除用户(同时置 deletedAt 与 status=DISABLED) [rbac: user.delete.account] */
    UsersControllerSoftDelete(id: string): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "DELETE", path: `/api/admin/v1/users/${id}` });
    },
    /** 管理员重置用户密码(无需 oldPassword) [rbac: user.reset.password] */
    UsersControllerResetPassword(id: string, body: ResetUserPasswordDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "PUT", path: `/api/admin/v1/users/${id}/password`, body });
    },
    /** 清除已绑定的登录号及验证时间，同时撤销旧会话和相关验证码（幂等，掩码审计。队员换号请走独立核验流程） [rbac: user.phone.clear] */
    UsersControllerClearUserPhone(id: string): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "DELETE", path: `/api/admin/v1/users/${id}/phone` });
    },
    /** 修改用户角色(D1=A:仅 SUPER_ADMIN 短路;ops-admin 不绑 user.update.role) [rbac: user.update.role] */
    UsersControllerUpdateRole(id: string, body: UpdateUserRoleDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "PATCH", path: `/api/admin/v1/users/${id}/role`, body });
    },
    /** 启用/禁用用户(只改 status) [rbac: user.update.status] */
    UsersControllerUpdateStatus(id: string, body: UpdateUserStatusDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "PATCH", path: `/api/admin/v1/users/${id}/status`, body });
    },
    /** 清除用户绑定微信 openid(幂等;审计 openid 掩码) [rbac: user.wechat.clear] */
    UsersControllerClearUserWechat(id: string, query?: { "isolationVersion"?: string }): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "DELETE", path: `/api/admin/v1/users/${id}/wechat`, query });
    },
    /** 清除用户企业微信身份(幂等;审计仅掩码) [rbac: user.wecom.clear] */
    UsersControllerClearUserWecom(id: string, query?: { "isolationVersion"?: string }): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "DELETE", path: `/api/admin/v1/users/${id}/wecom`, query });
    },
  };
}
