// 由 scripts/generate-fe-client.ts 生成,请勿手改。
// surface: App 小程序
// contractVersion: 0.72.0
// generatorVersion: 1.0.0
// inputDigest: sha256:d2f5014944ceda738114fddb2a68300a145ecfdf035240ee61b3992be7b68b01
//
// ⚠️ 本文件**只有类型与调用签名**:不含 baseURL、不含令牌、不含任何鉴权逻辑。
//    登录态怎么带、令牌怎么刷新,由消费方在注入的 Fetcher 里自理
//    (登录/刷新的三步接线见 docs/handoff/admin-web.md §3.1)。

import type {
  ApiEnvelope,
  PageResult,
  FetchRequest,
  Fetcher,
  AccountAvatarDto,
  ActivityPublishReviewResponseDto,
  ActivityTemplateResolutionResponseDto,
  AdminMetricBooleanConfigurationDto,
  AdminMetricChoiceConfigurationDto,
  AdminMetricChoiceOptionDto,
  AdminMetricDecimalConfigurationDto,
  AdminMetricDefinitionV1Dto,
  AdminMetricIntegerConfigurationDto,
  AdminMetricSetDefinitionV1Dto,
  AdminMetricSetItemDto,
  AdminMetricTextConfigurationDto,
  AppActivityAllocationBatchDto,
  AppActivityAllocationCandidateDto,
  AppActivityAllocationCommandReceiptDto,
  AppActivityArchiveResultDto,
  AppActivityChangePositionDto,
  AppActivityCompleteResultDto,
  AppActivityContributionPolicyOptionDto,
  AppActivityContributionPolicyPointerDto,
  AppActivityContributionPolicySelectionChangeDto,
  AppActivityContributionPolicySelectionItemDto,
  AppActivityContributionPolicySelectionResponseDto,
  AppActivityContributionPolicySelectionResultDto,
  AppActivityContributionPolicySelectionScopeDto,
  AppActivityContributionPolicySelectionValueDto,
  AppActivityControlPlaneStatusDto,
  AppActivityCreationDetailDto,
  AppActivityCreationPlaceDto,
  AppActivityCreationResultDto,
  AppActivityDetailDto,
  AppActivityDetailInvitationDto,
  AppActivityDetailSessionDto,
  AppActivityDetailSessionPositionDto,
  AppActivityDirectoryListItemDto,
  AppActivityEndingConfirmedSummaryDto,
  AppActivityEndingDraftSummaryDto,
  AppActivityEndingNoticeDto,
  AppActivityEndingWorkbenchDto,
  AppActivityFeedbackDto,
  AppActivityFeedbackResponseDto,
  AppActivityInitiationOrganizationOptionDto,
  AppActivityInvitationDto,
  AppActivityLifecycleResultDto,
  AppActivityMetricCandidateDetailDto,
  AppActivityMetricCandidateDirectoryDto,
  AppActivityMetricCandidateOptionDto,
  AppActivityMetricCandidateResultDto,
  AppActivityMetricCandidateSummaryDto,
  AppActivityMetricCandidateValueDto,
  AppActivityMetricSelectionInputDto,
  AppActivityMetricSelectionResponseDto,
  AppActivityMetricSelectionResultDto,
  AppActivityMetricSetOptionDto,
  AppActivityMetricSetPointerDto,
  AppActivityOutcomeConfirmedDto,
  AppActivityOutcomeDefinitionDto,
  AppActivityOutcomeDetailDto,
  AppActivityOutcomeEntryContextDto,
  AppActivityOutcomeEntryMetricDto,
  AppActivityOutcomeEvidenceDto,
  AppActivityOutcomeFinalizationResultDto,
  AppActivityOutcomeReportActionsDto,
  AppActivityOutcomeReportBatchDto,
  AppActivityOutcomeReportConfirmedDto,
  AppActivityOutcomeReportDefinitionDto,
  AppActivityOutcomeReportDetailDto,
  AppActivityOutcomeReportDto,
  AppActivityOutcomeReportMetricDto,
  AppActivityOutcomeReportQueryDto,
  AppActivityOutcomeResultDto,
  AppActivityOutcomeSummaryDto,
  AppActivityOutcomeValueDto,
  AppActivityOutcomeValueInputDto,
  AppActivityPositionDto,
  AppActivityPunchActionAvailabilityDto,
  AppActivityPunchDto,
  AppActivityPunchReceiptDto,
  AppActivityPunchStateDto,
  AppActivityQualificationDto,
  AppActivityQualificationExpectedVersionDto,
  AppActivityQualificationRuleDto,
  AppActivityQualificationRuleInputDto,
  AppActivityQualificationRuleScopeDto,
  AppActivityQualificationRuleSetDto,
  AppActivityQualificationRuleSetInputDto,
  AppActivityQualificationRulesDto,
  AppActivityQualificationUnmetRuleDto,
  AppActivityRegistrationAnswerCommandDto,
  AppActivityRegistrationCommandDto,
  AppActivityRegistrationCommandReceiptDto,
  AppActivityRegistrationPreferenceCommandDto,
  AppActivityTemplateFamilyOptionDto,
  AppActivityTemplateVersionOptionDto,
  AppActivityTimeCorrectionCommitResultDto,
  AppActivityTimeCorrectionDetailDto,
  AppActivityTimeCorrectionJobDto,
  AppActivityTimeCorrectionJobLinkDto,
  AppActivityTimeCorrectionListItemDto,
  AppActivityTimeCorrectionPrepareResultDto,
  AppActivityTimeCorrectionResubmitResultDto,
  AppActivityTimeCorrectionReviewResultDto,
  AppActivityTimeCorrectionSourceDto,
  AppActivityTimeCorrectionSubmitResultDto,
  AppActivityTimePolicyOptionDto,
  AppActivityTimePolicyPointerDto,
  AppActivityTimePolicyReadinessDto,
  AppActivityTimePolicySelectionChangeDto,
  AppActivityTimePolicySelectionItemDto,
  AppActivityTimePolicySelectionResponseDto,
  AppActivityTimePolicySelectionResultDto,
  AppActivityTimePolicySelectionScopeDto,
  AppActivityTimePolicySelectionValueDto,
  AppActivityTypeOptionDto,
  AppActivityVisitorDto,
  AppAvailableActivityListItemDto,
  AppCalculateActivityMetricCandidateDto,
  AppCapabilityAccountDto,
  AppCapabilityActivitiesDto,
  AppCapabilityAttendanceDto,
  AppCapabilityCertificatesDto,
  AppCapabilityManagedDto,
  AppCapabilityResponseDto,
  AppCapabilityTasksDto,
  AppCollaboratorOptionDto,
  AppCollaboratorOptionsResponseDto,
  AppCommitActivityTimeCorrectionDto,
  AppConfirmActivityOutcomeDto,
  AppContributionProofDto,
  AppContributionProofEvaluationDto,
  AppCreationContributionPolicyPositionOverrideDto,
  AppCreationContributionPolicySelectionInputDto,
  AppCreationPlaceCoordinateDto,
  AppCreationQualificationRuleSetDto,
  AppCreationTimePolicyPointerDto,
  AppCreationTimePolicyPositionOverrideDto,
  AppCreationTimePolicySelectionInputDto,
  AppCreationTimePolicySelectionValueDto,
  AppCreationTimePolicySessionOverrideDto,
  AppEmergencyActivityCreationDto,
  AppEmergencyContributionPolicySelectionInputDto,
  AppEmergencyCreationFollowUpDto,
  AppEmergencyTimePolicySelectionInputDto,
  AppEvidenceSealResultDto,
  AppGateStatusDto,
  AppGroupRosterMemberDto,
  AppGroupRosterOptionDto,
  AppInitialActivityPublishReviewResponseDto,
  AppInitialDraftConfirmationDto,
  AppInlineCreationPlaceDto,
  AppLedgerAttendanceSegmentDto,
  AppManagedActivityArchiveCommandDto,
  AppManagedActivityCancelCommandDto,
  AppManagedActivityCheckInDto,
  AppManagedActivityCloneCommandDto,
  AppManagedActivityCloneResultDto,
  AppManagedActivityClosureDto,
  AppManagedActivityCountsDto,
  AppManagedActivityDetailDto,
  AppManagedActivityListItemDto,
  AppManagedActivityOnsiteParticipationReceiptDto,
  AppManagedActivityPositionDto,
  AppManagedActivityProjectionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedActivityTerminateCommandDto,
  AppManagedActivityUnarchiveCommandDto,
  AppManagedAttendanceMemberDto,
  AppManagedAttendanceQrCredentialDto,
  AppManagedBulkPunchJobDto,
  AppManagedBulkPunchLookupDto,
  AppManagedBulkPunchReceiptQueryDto,
  AppManagedBulkPunchSelectionDto,
  AppManagedCorrectionReceiptDto,
  AppManagedCorrectionReceiptQueryDto,
  AppManagedDraftCreationReceiptDto,
  AppManagedImageUploadDto,
  AppManagedImageUploadReceiptDto,
  AppManagedImportExecuteDto,
  AppManagedImportPreviewDto,
  AppManagedImportPreviewItemDto,
  AppManagedImportPreviewItemPageDto,
  AppManagedImportPreviewLookupDto,
  AppManagedImportPreviewReceiptQueryDto,
  AppManagedMemberSummaryDto,
  AppManagedMyResponsibilityDto,
  AppManagedOfflineOperationDto,
  AppManagedOfflinePackageDto,
  AppManagedOfflinePackageIssueDto,
  AppManagedOfflinePackageIssueReceiptDto,
  AppManagedOfflinePackageListItemDto,
  AppManagedOfflineReviewItemDto,
  AppManagedOfflineUploadDto,
  AppManagedOnsiteBatchJobReceiptDto,
  AppManagedOnsiteLocationDto,
  AppManagedOnsiteSessionDto,
  AppManagedProxyPunchDto,
  AppManagedProxyPunchLookupDto,
  AppManagedProxyPunchReceiptQueryDto,
  AppManagedPublishReviewSummaryDto,
  AppManagedPunchEventDto,
  AppManagedRegistrationBulkFailureDto,
  AppManagedRegistrationBulkResponseDto,
  AppManagedRegistrationDto,
  AppManagedRegistrationFormDto,
  AppManagedRegistrationFormFieldDto,
  AppManagedRegistrationFormFieldGovernanceDto,
  AppManagedRegistrationListItemDto,
  AppManagedRegistrationMemberDto,
  AppManagedRegistrationPositionDto,
  AppManagedRegistrationSessionApproveDto,
  AppManagedRegistrationSessionRejectDto,
  AppManagedRegistrationSessionReviewReceiptDto,
  AppManagedRegistrationSessionReviewTargetDto,
  AppManagedResponsibilitiesDto,
  AppManagedResponsibilityAssignmentDto,
  AppManagedSessionRosterItemDto,
  AppManagedSessionRosterPageDto,
  AppManagedStaffScanDto,
  AppManagedStaffScanManualConfirmationDto,
  AppMeAccountDto,
  AppMePhoneDto,
  AppMeResponseDto,
  AppMeWechatDto,
  AppMeWecomDto,
  AppMyActivityBatchJobActivityDto,
  AppMyActivityBatchJobCreatorDto,
  AppMyActivityBatchJobDetailDto,
  AppMyActivityBatchJobItemDto,
  AppMyActivityBatchJobListItemDto,
  AppMyActivityListItemDto,
  AppMyActivityPublishReviewWithdrawalDto,
  AppMyCertificateDto,
  AppMyInsuranceDto,
  AppMyParticipationLedgerTotalsDto,
  AppMyParticipationSummaryDto,
  AppMyPendingActivityPublishReviewDto,
  AppMyRegistrationDetailDto,
  AppMyRegistrationDto,
  AppMyRegistrationListItemDto,
  AppMyRegistrationSessionResultDto,
  AppOutcomeCorrectionValueDto,
  AppOutcomeFinalizationAnchorsDto,
  AppOutcomeFinalizationSelectionDto,
  AppParticipationLedgerEntryDto,
  AppParticipationTimeProofItemDto,
  AppParticipationTimeProofResponseDto,
  AppPatchActivityContributionPolicySelectionDto,
  AppPatchActivityTimePolicySelectionDto,
  AppPrepareActivityOutcomeCorrectionDto,
  AppPrepareActivityTimeCorrectionDto,
  AppPrepareTimeSettlementDto,
  AppProfessionalActivityCreationDto,
  AppProfessionalCreationSessionDto,
  AppQuickActivityCreationDto,
  AppRecognizeTimeSettlementDto,
  AppRecordActivityOutcomeDto,
  AppRegistrationFormChoiceDto,
  AppRegistrationFormDto,
  AppRegistrationFormFieldDto,
  AppRegistrationInsuranceEligibilityDto,
  AppRegistrationMemberOptionDto,
  AppRegistrationUploadAttachmentDto,
  AppRegistrationUploadSessionCreatedDto,
  AppReviewActivityTimeCorrectionDto,
  AppRosterContactRequestDto,
  AppRosterContactResponseDto,
  AppSaveActivityPlaceDto,
  AppSavedActivityPlaceDto,
  AppSelectActivityMetricSetDto,
  AppSelfProfileDto,
  AppSettlementBatchItemDto,
  AppSettlementBatchResponseDto,
  AppSettlementBatchUpdateDto,
  AppSettlementCloseCheckDto,
  AppSettlementCloseCommandDto,
  AppSettlementCloseGapDto,
  AppSettlementCloseResponseDto,
  AppSettlementClosureSummaryDto,
  AppSettlementDraftConfirmationDto,
  AppSettlementDraftGenerationJobDto,
  AppSettlementGapDto,
  AppSettlementGenerateCommandDto,
  AppSettlementGenerateResponseDto,
  AppSettlementItemDto,
  AppSettlementItemMemberDto,
  AppSettlementItemSessionDto,
  AppSettlementPostedVersionPointerDto,
  AppSettlementPreparationDto,
  AppSettlementResubmitCommandDto,
  AppSettlementRunSummaryDto,
  AppSettlementSealRevisionDto,
  AppSettlementSealSummaryDto,
  AppSettlementSubmitCommandDto,
  AppSettlementSubmitResponseDto,
  AppSettlementUpdateDraftItemDto,
  AppSettlementUpdatedDraftItemResponseDto,
  AppSettlementVersionDetailHeaderDto,
  AppSettlementVersionDetailResponseDto,
  AppSettlementVersionDiffDto,
  AppSettlementVersionPointerDto,
  AppSettlementWithdrawCommandDto,
  AppSettlementWithdrawResponseDto,
  AppSettlementWorkbenchResponseDto,
  AppSubmitActivityChangeReviewDto,
  AppSubmitActivityTimeCorrectionDto,
  AppSubmitTimeSettlementDto,
  AppSupervisedRosterMemberDto,
  AppSupervisedRosterOptionDto,
  AppTeamJoinApplicationDto,
  AppTeamJoinCurrentApplicationDto,
  AppTeamJoinOrganizationLabelDto,
  AppTerminatedCheckoutDto,
  AppTerminatedCheckoutSessionDto,
  AppTimeCorrectionCategoryDto,
  AppTimeCorrectionEntryDto,
  AppTimeCorrectionPageDto,
  AppTimeCorrectionReportDto,
  AppTimeLedgerCategoryTotalDto,
  AppTimeLedgerEntryDto,
  AppTimeLedgerPageDto,
  AppTimeLedgerReportDto,
  AppTimeSettlementAllocationDetailDto,
  AppTimeSettlementAllocationResultDto,
  AppTimeSettlementBlockerDto,
  AppTimeSettlementBucketDto,
  AppTimeSettlementBucketSourceDto,
  AppTimeSettlementDraftDto,
  AppTimeSettlementEvidenceDto,
  AppTimeSettlementEvidencePolicyDto,
  AppTimeSettlementManualPolicyDto,
  AppTimeSettlementManualSliceDto,
  AppTimeSettlementPolicyDto,
  AppTimeSettlementResultDto,
  AppTimeSettlementRevisionDto,
  AppTimeSettlementRoleMappingDto,
  AppTimeSettlementRoundingDto,
  AppTimeSettlementRunDto,
  AppTimeSettlementSliceDto,
  AppTimeSettlementSourceDto,
  AppTimeSettlementSpecialIntervalDto,
  AppTimeSettlementSpecialIntervalsDto,
  AppTimeSettlementWorkbenchDto,
  AppTimeShadowCategoryDto,
  AppTimeShadowItemDto,
  AppTimeShadowPageDto,
  AppTimeShadowReportDto,
  AppTimeShadowSummaryDto,
  AppUnlockAttendanceDto,
  AppUnlockAttendanceResultDto,
  AppWithdrawMyActivityPublishReviewDto,
  ApproveAppManagedRegistrationDto,
  BindMyPhoneDto,
  BindMyWechatDto,
  BindMyWecomDto,
  BulkReviewAppManagedRegistrationsDto,
  CancelAppManagedRegistrationDto,
  CancelAppMyRegistrationDto,
  ChangeMyPasswordDto,
  ChangeReviewContributionPolicyPointerDto,
  ChangeReviewContributionPolicySelectionChangeDto,
  ChangeReviewContributionPolicySelectionScopeDto,
  ChangeReviewContributionPolicySelectionValueDto,
  ChangeReviewDto,
  ChangeReviewQualificationRuleScopeDto,
  ChangeReviewQualificationRuleSetCancelDto,
  ChangeReviewQualificationRuleSetCollectionsDto,
  ChangeReviewQualificationRuleSetUpsertDto,
  ChangeReviewSessionCancelDto,
  ChangeReviewSessionCollectionsDto,
  ChangeReviewSessionCreateDto,
  ChangeReviewSessionPositionCancelDto,
  ChangeReviewSessionPositionCollectionsDto,
  ChangeReviewSessionPositionCreateDto,
  ChangeReviewSessionPositionUpdateDto,
  ChangeReviewSessionUpdateDto,
  ChangeReviewTimePolicyPointerDto,
  ChangeReviewTimePolicySelectionChangeDto,
  ChangeReviewTimePolicySelectionScopeDto,
  ChangeReviewTimePolicySelectionValueDto,
  CommitAppManagedActivityAllocationBatchDto,
  ConfirmEffectiveDto,
  ConfirmUploadDto,
  ContentAttachmentDto,
  ContentReadDetailDto,
  ContentReadListItemDto,
  CorrectAppManagedOnsitePunchDto,
  CreateAppManagedActivityDto,
  CreateAppManagedActivityInvitationDto,
  CreateAppManagedActivityOnsiteParticipationDto,
  CreateAppManagedActivityPositionDto,
  CreateAppManagedActivitySessionDto,
  CreateAppManagedActivitySessionPositionDto,
  CreateAppManagedActivityVisitorDto,
  CreateAppManagedCollaboratorDto,
  CreateAppMeInsuranceDto,
  CreateAppMyRegistrationDto,
  CreateAppTeamJoinApplicationDto,
  DeclineAppMyActivityInvitationDto,
  EarlyDepartureCloseAppManagedOnsitePunchDto,
  EarlyDepartureCloseReceiptLookupDto,
  EarlyDepartureCloseReceiptQueryDto,
  EffectiveComparisonDto,
  EffectiveOverviewDto,
  EffectivePreviewDto,
  EffectiveReceiptDto,
  EffectiveSessionDto,
  EffectiveTargetDto,
  EffectiveTargetsDto,
  IdParamDto,
  IssueAppManagedAttendanceQrDto,
  ManagedRegistrationAnswerDto,
  ManagedRegistrationFormDefinitionInputDto,
  ManagedRegistrationFormFieldGovernanceInputDto,
  ManagedRegistrationFormFieldInputDto,
  ManualAttendanceDto,
  ManualAttendanceItemDto,
  MarkNotificationReadResponseDto,
  NotificationReadDetailDto,
  NotificationReadListItemDto,
  NotificationUnreadCountDto,
  PageResultDto,
  PatchAppManagedActivityDto,
  PostEndCheckoutItemDto,
  PostEndCheckoutReceiptItemDto,
  PostEndCheckoutsDto,
  PostEndCheckoutsReceiptDto,
  PrepareAppManagedActivityAllocationBatchDto,
  PutAppManagedActivityQualificationRulesDto,
  PutAppManagedRegistrationFormDto,
  RegistrationAttachmentDto,
  RegistrationFormChoiceInputDto,
  RejectAppManagedRegistrationDto,
  ResolveAttendanceQrReferenceDto,
  ResolvedAttendanceQrReferenceDto,
  ReviewMetricDefinitionDto,
  ReviewMetricSetDto,
  RevokeAppManagedActivityInvitationDto,
  RevokeAppManagedAttendanceQrDto,
  ScheduleEditDto,
  ScheduleRootEditDto,
  SendMyPhoneCodeDto,
  SendMyPhoneCodeResponseDto,
  SetAppManagedActivityCoverDto,
  SetAppManagedActivityGalleryDto,
  SubmitAppInitialActivityPublishReviewDto,
  TransferAppManagedActivityInitiatorDto,
  TransferAppManagedActivityOwnerDto,
  UpdateAppManagedActivityDto,
  UpdateAppManagedActivityPositionDto,
  UpdateAppManagedActivitySessionDto,
  UpdateAppManagedActivitySessionPositionDto,
  UpdateAppMeInsuranceDto,
  UpdateAppSelfProfileDto,
  UpdateAppTeamJoinTargetsDto,
  UploadUrlResponseDto,
  UpsertActivityFeedbackDto,
  UserLinkedMemberDto,
  UserResponseDto,
  VoidAppManagedActivityAllocationBatchDto,
  WechatQuotaItemDto,
  WechatSubscriptionAckDto,
  WechatSubscriptionAckResponseDto,
  WechatSubscriptionStatusResponseDto,
} from './types';

export type { ApiEnvelope, PageResult, FetchRequest, Fetcher };

export function createAppClient(fetcher: Fetcher) {
  return {
    /** App 队员内部活动目录(仅 published；invitation 仅本人受邀可见) [auth] */
    AppActivitiesControllerListDirectory(query?: { "page"?: number; "pageSize"?: number; "q"?: string; "type"?: string; "date"?: string; "organization"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityDirectoryListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityDirectoryListItemDto[] }>({ method: "GET", path: "/api/app/v1/activities", query });
    },
    /** App 视角可参加活动列表(分页;仅 published + 公开报名 + 未结束 + 未软删) [auth] */
    AppActivitiesControllerListAvailable(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppAvailableActivityListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppAvailableActivityListItemDto[] }>({ method: "GET", path: "/api/app/v1/activities/available", query });
    },
    /** App 视角公开报名活动岗位列表(含余量与当前队员是否可报) [auth] */
    AppActivitiesControllerListPositions(activityId: string): Promise<ApiEnvelope<AppActivityPositionDto[]>> {
      return fetcher<AppActivityPositionDto[]>({ method: "GET", path: `/api/app/v1/activities/${activityId}/positions` });
    },
    /** App 创建一次性报名附件上传会话；原始 token 仅本次返回，不签发 Provider upload URL [auth] */
    AppRegistrationUploadSessionsControllerCreate(activityId: string): Promise<ApiEnvelope<AppRegistrationUploadSessionCreatedDto>> {
      return fetcher<AppRegistrationUploadSessionCreatedDto>({ method: "POST", path: `/api/app/v1/activities/${activityId}/registration-upload-sessions` });
    },
    /** App 后端中转上传一次性报名附件；token/session/route/member/form/expiry 不匹配统一 13001 [auth] */
    AppRegistrationUploadSessionsControllerUpload(activityId: string, sessionId: string): Promise<ApiEnvelope<AppRegistrationUploadAttachmentDto>> {
      return fetcher<AppRegistrationUploadAttachmentDto>({ method: "POST", path: `/api/app/v1/activities/${activityId}/registration-upload-sessions/${sessionId}/files` });
    },
    /** 本人提交或审批前重提报名主链；请求含 operationKey、冻结表单答案与有序场次岗位志愿 [auth] */
    AppActivityRegistrationsControllerSubmit(activityId: string, body: AppActivityRegistrationCommandDto): Promise<ApiEnvelope<AppActivityRegistrationCommandReceiptDto>> {
      return fetcher<AppActivityRegistrationCommandReceiptDto>({ method: "POST", path: `/api/app/v1/activities/${activityId}/registrations`, body });
    },
    /** 读取本人当前服务段的安全打卡状态 [auth] */
    AppActivityPunchesControllerState(activityId: string, sessionId: string): Promise<ApiEnvelope<AppActivityPunchStateDto>> {
      return fetcher<AppActivityPunchStateDto>({ method: "GET", path: `/api/app/v1/activities/${activityId}/sessions/${sessionId}/my-punch-state` });
    },
    /** 本人扫描场次签到二维码并追加正式签到事实 [auth] */
    AppActivityPunchesControllerCheckIn(activityId: string, sessionId: string, body: AppActivityPunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/activities/${activityId}/sessions/${sessionId}/punches/check-in`, body });
    },
    /** 本人扫描场次签退二维码并追加正式签退事实 [auth] */
    AppActivityPunchesControllerCheckOut(activityId: string, sessionId: string, body: AppActivityPunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/activities/${activityId}/sessions/${sessionId}/punches/check-out`, body });
    },
    /** App 视角活动详情(仅 published；invitation 仅本人受邀；draft / cancelled / terminated / completed / 软删 / 不存在统一 → 404) [auth] */
    AppActivitiesControllerFindOne(id: string): Promise<ApiEnvelope<AppActivityDetailDto>> {
      return fetcher<AppActivityDetailDto>({ method: "GET", path: `/api/app/v1/activities/${id}` });
    },
    /** 查询本人针对可见已发布活动的报名保险资格 [auth] */
    AppActivitiesControllerRegistrationInsurance(id: string): Promise<ApiEnvelope<AppRegistrationInsuranceEligibilityDto>> {
      return fetcher<AppRegistrationInsuranceEligibilityDto>({ method: "GET", path: `/api/app/v1/activities/${id}/registration-insurance` });
    },
    /** 会员内容列表(准入 canUseApp;按 5 档可见性过滤;keyword/tags/contentTypeCode;无 body) [auth] */
    ContentAppControllerList(query?: { "page"?: number; "pageSize"?: number; "contentTypeCode"?: string; "keyword"?: string; "tags"?: string[] }): Promise<ApiEnvelope<PageResultDto & { "items": ContentReadListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": ContentReadListItemDto[] }>({ method: "GET", path: "/api/app/v1/contents", query });
    },
    /** 会员内容详情(准入 canUseApp;可见级不通过 → 404 防枚举;正文占位改写 + 附件签名 + viewCount 自增) [auth] */
    ContentAppControllerDetail(id: string): Promise<ApiEnvelope<ContentReadDetailDto>> {
      return fetcher<ContentReadDetailDto>({ method: "GET", path: `/api/app/v1/contents/${id}` });
    },
    /** App 视角本人 user + member 摘要(含 canUseApp 标志) [auth] */
    AppMeControllerGetMe(): Promise<ApiEnvelope<AppMeResponseDto>> {
      return fetcher<AppMeResponseDto>({ method: "GET", path: "/api/app/v1/me" });
    },
    /** App 视角本人账号信息(username / status / lastLoginAt / canUseApp) [auth] */
    AppMeControllerGetMeAccount(): Promise<ApiEnvelope<AppMeAccountDto>> {
      return fetcher<AppMeAccountDto>({ method: "GET", path: "/api/app/v1/me/account" });
    },
    /** App 视角读本人账号头像(短 TTL 签名 URL;无头像返 null) [auth] */
    AppMeControllerGetMyAvatar(): Promise<ApiEnvelope<AccountAvatarDto>> {
      return fetcher<AccountAvatarDto>({ method: "GET", path: "/api/app/v1/me/avatar" });
    },
    /** App 视角上传 / 替换本人账号头像(multipart;服务端规范化并清除 EXIF/GPS) [auth] */
    AppMeControllerUploadMyAvatar(): Promise<ApiEnvelope<AccountAvatarDto>> {
      return fetcher<AccountAvatarDto>({ method: "POST", path: "/api/app/v1/me/avatar" });
    },
    /** App 视角清空本人账号头像(重复清空幂等) [auth] */
    AppMeControllerClearMyAvatar(): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "DELETE", path: "/api/app/v1/me/avatar" });
    },
    /** App 视角本人 capability map(product-level;非 raw RBAC code) [auth] */
    AppMeControllerGetMeCapabilities(): Promise<ApiEnvelope<AppCapabilityResponseDto>> {
      return fetcher<AppCapabilityResponseDto>({ method: "GET", path: "/api/app/v1/me/capabilities" });
    },
    /** 我的自购保险分页列表(仅本人;软删不可见;createdAt desc) [auth] */
    AppMeInsurancesControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyInsuranceDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyInsuranceDto[] }>({ method: "GET", path: "/api/app/v1/me/insurances", query });
    },
    /** 新增自购保险后待审核。保险公司、保单号和到期日必填，起保日可选，晚于到期日时返回 26010 [auth] */
    AppMeInsurancesControllerCreate(body: CreateAppMeInsuranceDto): Promise<ApiEnvelope<AppMyInsuranceDto>> {
      return fetcher<AppMyInsuranceDto>({ method: "POST", path: "/api/app/v1/me/insurances", body });
    },
    /** 部分更新自购保险(expectedVersion 必填;旧版本 26011;实质变更重置审核为 pending;等值为空操作) [auth] */
    AppMeInsurancesControllerUpdate(id: string, body: UpdateAppMeInsuranceDto): Promise<ApiEnvelope<AppMyInsuranceDto>> {
      return fetcher<AppMyInsuranceDto>({ method: "PATCH", path: `/api/app/v1/me/insurances/${id}`, body });
    },
    /** 删除自购保险(软删;expectedVersion query 必填;旧版本 26011;保留原审核结论) [auth] */
    AppMeInsurancesControllerSoftDelete(id: string, query: { "expectedVersion": number }): Promise<ApiEnvelope<AppMyInsuranceDto>> {
      return fetcher<AppMyInsuranceDto>({ method: "DELETE", path: `/api/app/v1/me/insurances/${id}`, query });
    },
    /** App 视角本人自助改密(需 oldPassword;不主动吊销 access token;撤销全部 refresh) [auth] */
    AppMeControllerChangeMyPassword(body: ChangeMyPasswordDto): Promise<ApiEnvelope<UserResponseDto>> {
      return fetcher<UserResponseDto>({ method: "PUT", path: "/api/app/v1/me/password", body });
    },
    /** App 验码绑定 / 换绑手机号(需 PHONE_BIND step-up proof;真实变更撤销全部 refresh) [auth] */
    AppMeControllerBindMyPhone(body: BindMyPhoneDto): Promise<ApiEnvelope<AppMePhoneDto>> {
      return fetcher<AppMePhoneDto>({ method: "PUT", path: "/api/app/v1/me/phone", body });
    },
    /** App 发送手机号绑定验证码(目标号已被任何账号绑定则拒;同号限频;响应永不含验证码) [auth] */
    AppMeControllerSendMyPhoneCode(body: SendMyPhoneCodeDto): Promise<ApiEnvelope<SendMyPhoneCodeResponseDto>> {
      return fetcher<SendMyPhoneCodeResponseDto>({ method: "POST", path: "/api/app/v1/me/phone/send-code", body });
    },
    /** App 视角本人 profile(User + Member 基础摘要 + hasMemberProfile 派生;canUseApp=true 必要) [auth] */
    AppMeControllerGetMyProfile(): Promise<ApiEnvelope<AppSelfProfileDto>> {
      return fetcher<AppSelfProfileDto>({ method: "GET", path: "/api/app/v1/me/profile" });
    },
    /** App 视角本人改 profile(严格白名单:仅 nickname) [auth] */
    AppMeControllerUpdateMyProfile(body: UpdateAppSelfProfileDto): Promise<ApiEnvelope<AppSelfProfileDto>> {
      return fetcher<AppSelfProfileDto>({ method: "PATCH", path: "/api/app/v1/me/profile", body });
    },
    /** 发起入队申请(候选须属于本轮开放清单且不超过轮上限;需有 open 入队轮 + 本人未入队;同轮防重) [auth] */
    TeamJoinApplicationsAppControllerSubmit(body: CreateAppTeamJoinApplicationDto): Promise<ApiEnvelope<AppTeamJoinApplicationDto>> {
      return fetcher<AppTeamJoinApplicationDto>({ method: "POST", path: "/api/app/v1/me/team-join/applications", body });
    },
    /** 查本人当前入队进度(状态 / 各 gate 实况 / 实时贡献值 / 候选部门;无申请→404) [auth] */
    TeamJoinApplicationsAppControllerCurrent(): Promise<ApiEnvelope<AppTeamJoinCurrentApplicationDto>> {
      return fetcher<AppTeamJoinCurrentApplicationDto>({ method: "GET", path: "/api/app/v1/me/team-join/applications/current" });
    },
    /** 改候选目标部门(仅本人 + joining 态;每个 org 须存在+ACTIVE、属于本轮开放清单且不超过轮上限) [auth] */
    TeamJoinApplicationsAppControllerUpdateTargets(id: string, body: UpdateAppTeamJoinTargetsDto): Promise<ApiEnvelope<AppTeamJoinApplicationDto>> {
      return fetcher<AppTeamJoinApplicationDto>({ method: "PATCH", path: `/api/app/v1/me/team-join/applications/${id}/targets`, body });
    },
    /** App 查询本人微信绑定状态(openid 一律掩码回显) [auth] */
    AppMeControllerGetMyWechat(): Promise<ApiEnvelope<AppMeWechatDto>> {
      return fetcher<AppMeWechatDto>({ method: "GET", path: "/api/app/v1/me/wechat" });
    },
    /** App 绑定 / 换绑本人微信(需 WECHAT_BIND step-up proof;真实变更撤销全部 refresh) [auth] */
    AppMeControllerBindMyWechat(body: BindMyWechatDto): Promise<ApiEnvelope<AppMeWechatDto>> {
      return fetcher<AppMeWechatDto>({ method: "PUT", path: "/api/app/v1/me/wechat", body });
    },
    /** App 查询本人企业微信绑定状态(wecomUserId 一律掩码回显) [auth] */
    AppMeControllerGetMyWecom(): Promise<ApiEnvelope<AppMeWecomDto>> {
      return fetcher<AppMeWecomDto>({ method: "GET", path: "/api/app/v1/me/wecom" });
    },
    /** App 绑定 / 换绑本人企业微信(需 WECOM_BIND step-up proof;真实变更撤销全部 refresh) [auth] */
    AppMeControllerBindMyWecom(body: BindMyWecomDto): Promise<ApiEnvelope<AppMeWecomDto>> {
      return fetcher<AppMeWecomDto>({ method: "PUT", path: "/api/app/v1/me/wecom", body });
    },
    /** 我已建立 registration 关系的活动汇总(分页 + 可选 registrationStatusCode 过滤;每活动一行,含本人最新有效 registration 摘要) [auth] */
    AppMyRegistrationsControllerListMyActivities(query?: { "page"?: number; "pageSize"?: number; "registrationStatusCode"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyActivityListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyActivityListItemDto[] }>({ method: "GET", path: "/api/app/v1/my/activities", query });
    },
    /** 读取本人活动评价与当前提交按钮态 [auth] */
    AppActivityFeedbacksControllerGetMine(activityId: string): Promise<ApiEnvelope<AppActivityFeedbackResponseDto>> {
      return fetcher<AppActivityFeedbackResponseDto>({ method: "GET", path: `/api/app/v1/my/activities/${activityId}/feedback` });
    },
    /** 窗口内创建或更新本人活动评价 [auth] */
    AppActivityFeedbacksControllerUpsertMine(activityId: string, body: UpsertActivityFeedbackDto): Promise<ApiEnvelope<AppActivityFeedbackResponseDto>> {
      return fetcher<AppActivityFeedbackResponseDto>({ method: "PUT", path: `/api/app/v1/my/activities/${activityId}/feedback`, body });
    },
    /** 读取本人终止活动中仍可签退的场次 [auth] */
    AppTerminatedCheckoutControllerContext(activityId: string): Promise<ApiEnvelope<AppTerminatedCheckoutDto>> {
      return fetcher<AppTerminatedCheckoutDto>({ method: "GET", path: `/api/app/v1/my/activities/${activityId}/terminated-checkout` });
    },
    /** 活动创建可选的已启用类型 [auth] */
    AppActivityAuthoringOptionsControllerListActivityTypes(): Promise<ApiEnvelope<AppActivityTypeOptionDto[]>> {
      return fetcher<AppActivityTypeOptionDto[]>({ method: "GET", path: "/api/app/v1/my/activity-authoring/activity-types" });
    },
    /** App 分页查看当前责任范围内的后台批任务 [auth] */
    AppMyActivityBatchJobsControllerList(query?: { "page"?: number; "pageSize"?: number; "activityId"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyActivityBatchJobListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyActivityBatchJobListItemDto[] }>({ method: "GET", path: "/api/app/v1/my/activity-batch-jobs", query });
    },
    /** App 查看单个后台批任务详情 [auth] */
    AppMyActivityBatchJobsControllerDetail(jobId: string): Promise<ApiEnvelope<AppMyActivityBatchJobDetailDto>> {
      return fetcher<AppMyActivityBatchJobDetailDto>({ method: "GET", path: `/api/app/v1/my/activity-batch-jobs/${jobId}` });
    },
    /** App 取消后台批任务(重新判权;已完成不可取消) [auth] */
    AppMyActivityBatchJobsControllerCancel(jobId: string): Promise<ApiEnvelope<AppMyActivityBatchJobDetailDto>> {
      return fetcher<AppMyActivityBatchJobDetailDto>({ method: "POST", path: `/api/app/v1/my/activity-batch-jobs/${jobId}/cancel` });
    },
    /** App 分页查看后台批任务逐项(失败项即 status=failed) [auth] */
    AppMyActivityBatchJobsControllerListItems(jobId: string, query?: { "page"?: number; "pageSize"?: number; "status"?: "pending" | "succeeded" | "failed" | "skipped" }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyActivityBatchJobItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyActivityBatchJobItemDto[] }>({ method: "GET", path: `/api/app/v1/my/activity-batch-jobs/${jobId}/items`, query });
    },
    /** App 重试后台批任务的失败项(重新判权) [auth] */
    AppMyActivityBatchJobsControllerRetryFailed(jobId: string): Promise<ApiEnvelope<AppMyActivityBatchJobDetailDto>> {
      return fetcher<AppMyActivityBatchJobDetailDto>({ method: "POST", path: `/api/app/v1/my/activity-batch-jobs/${jobId}/retry-failed` });
    },
    /** App 队员接受自己的未过期 pending 邀请并提交 canonical 报名 [auth] */
    AppMyActivityInvitationsControllerAccept(invitationId: string, body: AppActivityRegistrationCommandDto): Promise<ApiEnvelope<AppActivityRegistrationCommandReceiptDto>> {
      return fetcher<AppActivityRegistrationCommandReceiptDto>({ method: "POST", path: `/api/app/v1/my/activity-invitations/${invitationId}/accept`, body });
    },
    /** App 队员拒绝自己的未过期 pending 邀请 [auth] */
    AppMyActivityInvitationsControllerDecline(invitationId: string, body: DeclineAppMyActivityInvitationDto): Promise<ApiEnvelope<AppActivityInvitationDto>> {
      return fetcher<AppActivityInvitationDto>({ method: "POST", path: `/api/app/v1/my/activity-invitations/${invitationId}/decline`, body });
    },
    /** 我的常用活动地点 [auth] */
    AppActivityPlacePresetsControllerList(): Promise<ApiEnvelope<AppSavedActivityPlaceDto[]>> {
      return fetcher<AppSavedActivityPlaceDto[]>({ method: "GET", path: "/api/app/v1/my/activity-place-presets" });
    },
    /** 保存本人选中的地图地点，同一坐标更新说明 [auth] */
    AppActivityPlacePresetsControllerSave(body: AppSaveActivityPlaceDto): Promise<ApiEnvelope<AppSavedActivityPlaceDto>> {
      return fetcher<AppSavedActivityPlaceDto>({ method: "POST", path: "/api/app/v1/my/activity-place-presets", body });
    },
    /** 移除本人的常用地点，保留活动中已使用的地点 [auth] */
    AppActivityPlacePresetsControllerRemove(id: string): Promise<ApiEnvelope<IdParamDto>> {
      return fetcher<IdParamDto>({ method: "DELETE", path: `/api/app/v1/my/activity-place-presets/${id}` });
    },
    /** 查询我提交且仍可撤回的活动发布申请 [auth] */
    AppMyActivityPublishReviewsControllerPending(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyPendingActivityPublishReviewDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyPendingActivityPublishReviewDto[] }>({ method: "GET", path: "/api/app/v1/my/activity-publish-reviews/pending", query });
    },
    /** 按申请号和活动 ID 撤回我提交的待审申请 [auth] */
    AppMyActivityPublishReviewsControllerWithdraw(reviewId: string, body: AppWithdrawMyActivityPublishReviewDto): Promise<ApiEnvelope<AppMyActivityPublishReviewWithdrawalDto>> {
      return fetcher<AppMyActivityPublishReviewWithdrawalDto>({ method: "POST", path: `/api/app/v1/my/activity-publish-reviews/${reviewId}/withdraw`, body });
    },
    /** 生成本人短时可信成员凭证 SVG；不返回 JSON token [auth] */
    AppMyAttendanceMemberCredentialControllerRender(): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "POST", path: "/api/app/v1/my/attendance-member-credential/render" });
    },
    /** 只读解析本人可参加的短时考勤码 [auth] */
    AppAttendanceQrReferenceControllerResolve(body: ResolveAttendanceQrReferenceDto): Promise<ApiEnvelope<ResolvedAttendanceQrReferenceDto>> {
      return fetcher<ResolvedAttendanceQrReferenceDto>({ method: "POST", path: "/api/app/v1/my/attendance/qr-reference/resolve", body });
    },
    /** 我的证书列表(本人 pending / verified / expired / rejected 全部可见;分页 + 可选 certStatusCode / certTypeCode 过滤) [auth] */
    AppMyCertificatesControllerListMyCertificates(query?: { "page"?: number; "pageSize"?: number; "certStatusCode"?: "pending" | "verified" | "expired" | "rejected"; "certCategoryCode"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyCertificateDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyCertificateDto[] }>({ method: "GET", path: "/api/app/v1/my/certificates", query });
    },
    /** 手机端读取本人可看的小组名册选项 [auth] */
    AppGroupRosterControllerOptions(): Promise<ApiEnvelope<AppGroupRosterOptionDto[]>> {
      return fetcher<AppGroupRosterOptionDto[]>({ method: "GET", path: "/api/app/v1/my/group-rosters" });
    },
    /** 手机端主动查看本组一名队员的档案联系电话 [rbac: member.read.roster-contact] */
    AppGroupRosterControllerContact(id: string, body: AppRosterContactRequestDto): Promise<ApiEnvelope<AppRosterContactResponseDto>> {
      return fetcher<AppRosterContactResponseDto>({ method: "POST", path: `/api/app/v1/my/group-rosters/${id}/contact`, body });
    },
    /** 手机端分页查本人有效任职的小组成员 [rbac: member.read.group-roster] */
    AppGroupRosterControllerList(id: string, query?: { "page"?: number; "pageSize"?: number; "keyword"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppGroupRosterMemberDto[] }>> {
      return fetcher<PageResultDto & { "items": AppGroupRosterMemberDto[] }>({ method: "GET", path: `/api/app/v1/my/group-rosters/${id}/members`, query });
    },
    /** App 我发起或承担责任的活动分页 [auth] */
    AppManagedActivitiesControllerList(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: "draft" | "published" | "cancelled" | "completed" | "archived"; "includeArchived"?: boolean }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedActivityListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedActivityListItemDto[] }>({ method: "GET", path: "/api/app/v1/my/managed-activities", query });
    },
    /** App 正式队员创建本人作为发起人的活动草稿 [auth] */
    AppManagedActivitiesControllerCreate(body: CreateAppManagedActivityDto): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "POST", path: "/api/app/v1/my/managed-activities", body });
    },
    /** 分页读取当前组织与计划区间可新选的贡献政策版本 [rbac: activity.contribution-policy.read] */
    AppManagedActivityContributionPolicySelectionControllerOptions(query: { "page"?: number; "pageSize"?: number; "organizationId": string; "plannedFrom": string; "plannedUntil": string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityContributionPolicyOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityContributionPolicyOptionDto[] }>({ method: "GET", path: "/api/app/v1/my/managed-activities/contribution-policy-options", query });
    },
    /** App 新创建控制面状态（非创建权限证明） [auth] */
    AppManagedActivityControlPlaneControllerStatus(): Promise<ApiEnvelope<AppActivityControlPlaneStatusDto>> {
      return fetcher<AppActivityControlPlaneStatusDto>({ method: "GET", path: "/api/app/v1/my/managed-activities/control-plane/status" });
    },
    /** 读取当前账号的普通草稿创建回执 [auth] */
    AppManagedActivitiesControllerGetDraftCreationReceipt(query: { "operationKey": string }): Promise<ApiEnvelope<AppManagedDraftCreationReceiptDto>> {
      return fetcher<AppManagedDraftCreationReceiptDto>({ method: "GET", path: "/api/app/v1/my/managed-activities/draft-creation-receipt", query });
    },
    /** 查询有发布权的普通草稿 [auth] */
    AppManagedActivitiesControllerListEffectiveDrafts(): Promise<ApiEnvelope<EffectiveTargetsDto>> {
      return fetcher<EffectiveTargetsDto>({ method: "GET", path: "/api/app/v1/my/managed-activities/effective/drafts" });
    },
    /** 明确确认直接生效，不处理待审申请 [auth] */
    AppManagedActivitiesControllerConfirmEffective(id: string, body: ConfirmEffectiveDto): Promise<ApiEnvelope<EffectiveReceiptDto>> {
      return fetcher<EffectiveReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/effective/${id}/confirm`, body });
    },
    /** 核对直接发布或场次变更，不生效 [auth] */
    AppManagedActivitiesControllerPreviewEffective(id: string, body: EffectivePreviewDto): Promise<ApiEnvelope<EffectiveComparisonDto>> {
      return fetcher<EffectiveComparisonDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/effective/${id}/preview`, body });
    },
    /** 读取本活动直接操作范围 [auth] */
    AppManagedActivitiesControllerGetEffectiveTarget(id: string): Promise<ApiEnvelope<EffectiveTargetsDto>> {
      return fetcher<EffectiveTargetsDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/effective/${id}/target` });
    },
    /** App 创建紧急草稿并冻结呼叫受众（不正式发布） [auth] */
    AppManagedActivityCreationControllerEmergency(body: AppEmergencyActivityCreationDto): Promise<ApiEnvelope<AppActivityCreationResultDto>> {
      return fetcher<AppActivityCreationResultDto>({ method: "POST", path: "/api/app/v1/my/managed-activities/emergency", body });
    },
    /** App 从精确模板创建草稿（含地点快照、幂等） [auth] */
    AppManagedActivityCreationControllerQuick(body: AppQuickActivityCreationDto): Promise<ApiEnvelope<AppActivityCreationResultDto>> {
      return fetcher<AppActivityCreationResultDto>({ method: "POST", path: "/api/app/v1/my/managed-activities/from-template", body });
    },
    /** 分页查询可新选指标集；候选超过 1000 条明确报错 [auth] */
    AppManagedActivityMetricsControllerMetricSetOptions(query: { "page"?: number; "pageSize"?: number; "organizationId": string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityMetricSetOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityMetricSetOptionDto[] }>({ method: "GET", path: "/api/app/v1/my/managed-activities/metric-set-options", query });
    },
    /** App 获取当前队员可发起活动的组织 options [auth] */
    AppManagedActivitiesControllerOrganizationOptions(): Promise<ApiEnvelope<AppActivityInitiationOrganizationOptionDto[]>> {
      return fetcher<AppActivityInitiationOrganizationOptionDto[]>({ method: "GET", path: "/api/app/v1/my/managed-activities/organization-options" });
    },
    /** 批量读取有权活动的正式成果报告，不跨活动求和 [rbac: activity.outcome.read] */
    AppManagedActivitiesControllerQueryOutcomeReports(body: AppActivityOutcomeReportQueryDto): Promise<ApiEnvelope<AppActivityOutcomeReportBatchDto>> {
      return fetcher<AppActivityOutcomeReportBatchDto>({ method: "POST", path: "/api/app/v1/my/managed-activities/outcome-reports/query", body });
    },
    /** App 原子创建专业活动草稿（场次、岗位、地点、表单、资格） [auth] */
    AppManagedActivityCreationControllerProfessional(body: AppProfessionalActivityCreationDto): Promise<ApiEnvelope<AppActivityCreationResultDto>> {
      return fetcher<AppActivityCreationResultDto>({ method: "POST", path: "/api/app/v1/my/managed-activities/professional", body });
    },
    /** 分页查询可新选全局模板版本；候选超过 1000 条明确报错 [auth] */
    AppManagedActivityMetricsControllerTemplateVersionOptions(query: { "page"?: number; "pageSize"?: number; "organizationId": string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityTemplateVersionOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityTemplateVersionOptionDto[] }>({ method: "GET", path: "/api/app/v1/my/managed-activities/template-version-options", query });
    },
    /** 分页读取当前组织和计划区间内可新选的时长政策版本 [rbac: activity.time-policy.read] */
    AppManagedActivityTimePolicySelectionControllerOptions(query: { "page"?: number; "pageSize"?: number; "organizationId": string; "plannedFrom": string; "plannedUntil": string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityTimePolicyOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityTimePolicyOptionDto[] }>({ method: "GET", path: "/api/app/v1/my/managed-activities/time-policy-options", query });
    },
    /** App 我管理的活动详情、责任、审核与待办摘要 [auth] */
    AppManagedActivitiesControllerDetail(activityId: string, query?: { "includeInitialDraftConfirmation"?: boolean }): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}`, query });
    },
    /** App 发起人修改 draft 活动 [auth] */
    AppManagedActivitiesControllerUpdate(activityId: string, body: PatchAppManagedActivityDto): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}`, body });
    },
    /** App 发起人删除无参与数据的 draft 活动 [auth] */
    AppManagedActivitiesControllerSoftDelete(activityId: string): Promise<ApiEnvelope<AppManagedActivityProjectionDto>> {
      return fetcher<AppManagedActivityProjectionDto>({ method: "DELETE", path: `/api/app/v1/my/managed-activities/${activityId}` });
    },
    /** 负责人冻结资格排序或抽签候选批次 [auth] */
    AppManagedActivityAllocationBatchesControllerPrepare(activityId: string, body: PrepareAppManagedActivityAllocationBatchDto): Promise<ApiEnvelope<AppActivityAllocationCommandReceiptDto>> {
      return fetcher<AppActivityAllocationCommandReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/allocation-batches`, body });
    },
    /** 负责人读取安全的分配批次与结果 [auth] */
    AppManagedActivityAllocationBatchesControllerGet(activityId: string, batchId: string): Promise<ApiEnvelope<AppActivityAllocationBatchDto>> {
      return fetcher<AppActivityAllocationBatchDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/allocation-batches/${batchId}` });
    },
    /** 负责人提交已冻结的资格排序或抽签批次 [auth] */
    AppManagedActivityAllocationBatchesControllerCommit(activityId: string, batchId: string, body: CommitAppManagedActivityAllocationBatchDto): Promise<ApiEnvelope<AppActivityAllocationCommandReceiptDto>> {
      return fetcher<AppActivityAllocationCommandReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/allocation-batches/${batchId}/commit`, body });
    },
    /** 负责人作废已冻结或未漂移的已提交批次 [auth] */
    AppManagedActivityAllocationBatchesControllerVoid(activityId: string, batchId: string, body: VoidAppManagedActivityAllocationBatchDto): Promise<ApiEnvelope<AppActivityAllocationCommandReceiptDto>> {
      return fetcher<AppActivityAllocationCommandReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/allocation-batches/${batchId}/void`, body });
    },
    /** App 归档活动(长期无人处理的草稿 / 已关账且过等待期的活动) [auth] */
    AppManagedActivitiesControllerArchive(activityId: string, body: AppManagedActivityArchiveCommandDto): Promise<ApiEnvelope<AppActivityArchiveResultDto>> {
      return fetcher<AppActivityArchiveResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/archive`, body });
    },
    /** App 发起人/负责人在首场开始前取消活动 [auth] */
    AppManagedActivitiesControllerCancel(activityId: string, body: AppManagedActivityCancelCommandDto): Promise<ApiEnvelope<AppActivityLifecycleResultDto>> {
      return fetcher<AppActivityLifecycleResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/cancel`, body });
    },
    /** App 提交已发布活动的完整场次/岗位变更审核 proposal [auth] */
    AppManagedActivitiesControllerCreateChangeReview(activityId: string, body: ChangeReviewDto): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/change-reviews`, body });
    },
    /** App 活动考勤责任人分页查看 GPS 打卡证据 [auth] */
    AppManagedActivityAttendancesControllerListCheckIns(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedActivityCheckInDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedActivityCheckInDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/check-ins`, query });
    },
    /** App 发起人/负责人复制活动配置与正文图片为新草稿 [auth] */
    AppManagedActivitiesControllerClone(activityId: string, body: AppManagedActivityCloneCommandDto): Promise<ApiEnvelope<AppManagedActivityCloneResultDto>> {
      return fetcher<AppManagedActivityCloneResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/clone`, body });
    },
    /** App 获取本活动可选协办人（到场者或活动组织有效成员；q 模糊 + page/pageSize 分页） [auth] */
    AppManagedActivityResponsibilitiesControllerCollaboratorOptions(activityId: string, query?: { "q"?: string; "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppCollaboratorOptionsResponseDto>> {
      return fetcher<AppCollaboratorOptionsResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/collaborator-options`, query });
    },
    /** App 活动负责人新增协办人 [auth] */
    AppManagedActivityResponsibilitiesControllerAddCollaborator(activityId: string, body: CreateAppManagedCollaboratorDto): Promise<ApiEnvelope<AppManagedResponsibilityAssignmentDto>> {
      return fetcher<AppManagedResponsibilityAssignmentDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/collaborators`, body });
    },
    /** App 活动负责人结束协办职责 [auth] */
    AppManagedActivityResponsibilitiesControllerEndCollaborator(activityId: string, assignmentId: string): Promise<ApiEnvelope<AppManagedResponsibilityAssignmentDto>> {
      return fetcher<AppManagedResponsibilityAssignmentDto>({ method: "DELETE", path: `/api/app/v1/my/managed-activities/${activityId}/collaborators/${assignmentId}` });
    },
    /** App 负责人完结已结束的活动，开放队员评价 [rbac: activity.complete.record] */
    AppManagedActivitiesControllerComplete(activityId: string): Promise<ApiEnvelope<AppActivityCompleteResultDto>> {
      return fetcher<AppActivityCompleteResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/complete` });
    },
    /** 分页读取本人负责活动的贡献政策选择 [rbac: activity.contribution-policy.read] */
    AppManagedActivityContributionPolicySelectionControllerGet(activityId: string, query?: { "page"?: number; "pageSize"?: number; "revision"?: number }): Promise<ApiEnvelope<AppActivityContributionPolicySelectionResponseDto>> {
      return fetcher<AppActivityContributionPolicySelectionResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/contribution-policy-selection`, query });
    },
    /** 增量设置本人负责草稿活动的贡献政策选择 [rbac: activity.contribution-policy.select] */
    AppManagedActivityContributionPolicySelectionControllerPatch(activityId: string, body: AppPatchActivityContributionPolicySelectionDto): Promise<ApiEnvelope<AppActivityContributionPolicySelectionResultDto>> {
      return fetcher<AppActivityContributionPolicySelectionResultDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/contribution-policy-selection`, body });
    },
    /** App 设 / 清本人 managed 活动封面(attachmentId 须为本活动附件;null 清空) [auth] */
    AppManagedActivitiesControllerSetCover(activityId: string, body: SetAppManagedActivityCoverDto): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "PUT", path: `/api/app/v1/my/managed-activities/${activityId}/cover`, body });
    },
    /** 旧入口仅提交发布审核 [auth] */
    AppManagedActivitiesControllerDirectPublish(activityId: string): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/direct-publish` });
    },
    /** 读取活动结束摘要，提示不代表操作权限 [rbac: activity.outcome.read] */
    AppManagedActivitiesControllerGetEndingWorkbench(activityId: string): Promise<ApiEnvelope<AppActivityEndingWorkbenchDto>> {
      return fetcher<AppActivityEndingWorkbenchDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/ending-workbench` });
    },
    /** App 负责人执行机器证据封场；缺口与 seal 结果沿既有服务透传 [auth] */
    AppManagedActivitiesControllerEvidenceSeal(activityId: string): Promise<ApiEnvelope<AppEvidenceSealResultDto>> {
      return fetcher<AppEvidenceSealResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/evidence-seals` });
    },
    /** 负责人解锁未送审或审核退回的考勤，原封场凭证失效 [auth] */
    AppManagedActivitiesControllerUnlockAttendance(activityId: string, body: AppUnlockAttendanceDto): Promise<ApiEnvelope<AppUnlockAttendanceResultDto>> {
      return fetcher<AppUnlockAttendanceResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/evidence-seals/unlock`, body });
    },
    /** App 设 / 清本人 managed 活动图集(每个 id 须为本活动附件;[] 清空) [auth] */
    AppManagedActivitiesControllerSetGallery(activityId: string, body: SetAppManagedActivityGalleryDto): Promise<ApiEnvelope<AppManagedActivityDetailDto>> {
      return fetcher<AppManagedActivityDetailDto>({ method: "PUT", path: `/api/app/v1/my/managed-activities/${activityId}/gallery`, body });
    },
    /** 确认本人活动图片上传并返回活动附件 ID [auth] */
    AppManagedActivityImagesControllerConfirm(activityId: string, body: ConfirmUploadDto): Promise<ApiEnvelope<AppManagedImageUploadReceiptDto>> {
      return fetcher<AppManagedImageUploadReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/image-confirm-upload`, body });
    },
    /** 申请本人活动图片上传地址 [auth] */
    AppManagedActivityImagesControllerUploadUrl(activityId: string, body: AppManagedImageUploadDto): Promise<ApiEnvelope<UploadUrlResponseDto>> {
      return fetcher<UploadUrlResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/image-upload-url`, body });
    },
    /** App 活动负责人或报名协办查看邀请列表 [auth] */
    AppManagedActivityGuestsControllerListInvitations(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityInvitationDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityInvitationDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/invitations`, query });
    },
    /** App 活动负责人或报名协办创建定向邀请 [auth] */
    AppManagedActivityGuestsControllerCreateInvitation(activityId: string, body: CreateAppManagedActivityInvitationDto): Promise<ApiEnvelope<AppActivityInvitationDto>> {
      return fetcher<AppActivityInvitationDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/invitations`, body });
    },
    /** App 活动负责人或报名协办撤回未过期的 pending 邀请 [auth] */
    AppManagedActivityGuestsControllerRevokeInvitation(activityId: string, invitationId: string, body: RevokeAppManagedActivityInvitationDto): Promise<ApiEnvelope<AppActivityInvitationDto>> {
      return fetcher<AppActivityInvitationDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/invitations/${invitationId}/revoke`, body });
    },
    /** 读取活动可用计算规则及候选目录 [rbac: activity.outcome.read] */
    AppManagedActivityMetricCandidatesControllerList(activityId: string, query?: { "beforeRevision"?: number }): Promise<ApiEnvelope<AppActivityMetricCandidateDirectoryDto>> {
      return fetcher<AppActivityMetricCandidateDirectoryDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/metric-candidates`, query });
    },
    /** 计算并保留指标候选；不确认成果 [rbac: activity.outcome.calculate] */
    AppManagedActivityMetricCandidatesControllerCalculate(activityId: string, body: AppCalculateActivityMetricCandidateDto): Promise<ApiEnvelope<AppActivityMetricCandidateResultDto>> {
      return fetcher<AppActivityMetricCandidateResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/metric-candidates`, body });
    },
    /** 读取候选及当前有效性，不返回原始参与明细 [rbac: activity.outcome.read] */
    AppManagedActivityMetricCandidatesControllerGet(activityId: string, candidateId: string): Promise<ApiEnvelope<AppActivityMetricCandidateDetailDto>> {
      return fetcher<AppActivityMetricCandidateDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/metric-candidates/${candidateId}` });
    },
    /** 查询本人 managed 活动指标选择 [auth] */
    AppManagedActivityMetricsControllerGet(activityId: string): Promise<ApiEnvelope<AppActivityMetricSelectionResponseDto>> {
      return fetcher<AppActivityMetricSelectionResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/metric-selection` });
    },
    /** 完整设置本人 managed 草稿的指标选择 [rbac: activity.update.record] */
    AppManagedActivityMetricsControllerSelect(activityId: string, body: AppSelectActivityMetricSetDto): Promise<ApiEnvelope<AppActivityMetricSelectionResultDto>> {
      return fetcher<AppActivityMetricSelectionResultDto>({ method: "PUT", path: `/api/app/v1/my/managed-activities/${activityId}/metric-selection`, body });
    },
    /** App 活动负责人现场临时补录参加并占用容量 [auth] */
    AppManagedActivityOnsiteParticipationsControllerCreate(activityId: string, body: CreateAppManagedActivityOnsiteParticipationDto): Promise<ApiEnvelope<AppManagedActivityOnsiteParticipationReceiptDto>> {
      return fetcher<AppManagedActivityOnsiteParticipationReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite-participations`, body });
    },
    /** 读取负责人可见的现场批量代签任务安全进度 [auth] */
    AppManagedActivityOnsiteOperationsControllerGetBulkPunchJob(activityId: string, jobId: string): Promise<ApiEnvelope<AppManagedOnsiteBatchJobReceiptDto>> {
      return fetcher<AppManagedOnsiteBatchJobReceiptDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/bulk-punch-jobs/${jobId}` });
    },
    /** 读取负责人可见的 CSV 导入预览安全摘要与分页行状态 [auth] */
    AppManagedActivityOnsiteOperationsControllerGetImportPreview(activityId: string, previewId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppManagedImportPreviewDto>> {
      return fetcher<AppManagedImportPreviewDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/import-previews/${previewId}`, query });
    },
    /** 考勤责任人按已冻结摘要排队执行 CSV 现场导入 [auth] */
    AppManagedActivityOnsiteOperationsControllerExecuteImportPreview(activityId: string, previewId: string, body: AppManagedImportExecuteDto): Promise<ApiEnvelope<AppManagedOnsiteBatchJobReceiptDto>> {
      return fetcher<AppManagedOnsiteBatchJobReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/import-previews/${previewId}/execute`, body });
    },
    /** 以防重键撤销仍可使用或待复核的离线考勤包 [auth] */
    AppManagedActivityOnsiteOperationsControllerRevokeOfflinePackage(activityId: string, packageId: string, body: AppManagedOfflineOperationDto): Promise<ApiEnvelope<AppManagedOfflinePackageDto>> {
      return fetcher<AppManagedOfflinePackageDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/offline-packages/${packageId}/revoke`, body });
    },
    /** 验证并追加单条离线现场事件，异常只进入安全复核链 [auth] */
    AppManagedActivityOnsiteOperationsControllerUploadOfflineEvent(activityId: string, packageId: string, body: AppManagedOfflineUploadDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/offline-packages/${packageId}/upload`, body });
    },
    /** 分页读取不含凭证、签名、hash 与坐标的离线复核摘要 [auth] */
    AppManagedActivityOnsiteOperationsControllerListOfflineReviewItems(activityId: string, query?: { "page"?: number; "pageSize"?: number; "sessionId"?: string; "statusCode"?: "pending" | "approved" | "rejected" }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedOfflineReviewItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedOfflineReviewItemDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/offline-review-items`, query });
    },
    /** 原子批准可批准的离线异常并复用唯一 Punch writer [auth] */
    AppManagedActivityOnsiteOperationsControllerApproveOfflineReviewItem(activityId: string, reviewItemId: string, body: AppManagedOfflineOperationDto): Promise<ApiEnvelope<AppManagedOfflineReviewItemDto>> {
      return fetcher<AppManagedOfflineReviewItemDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/offline-review-items/${reviewItemId}/approve`, body });
    },
    /** 拒绝离线异常且不创建 PunchEvent，并收束包状态 [auth] */
    AppManagedActivityOnsiteOperationsControllerRejectOfflineReviewItem(activityId: string, reviewItemId: string, body: AppManagedOfflineOperationDto): Promise<ApiEnvelope<AppManagedOfflineReviewItemDto>> {
      return fetcher<AppManagedOfflineReviewItemDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/offline-review-items/${reviewItemId}/reject`, body });
    },
    /** 考勤责任人追加替代事实，不覆盖原现场事件 [auth] */
    AppManagedActivityOnsitePunchesControllerReplaceEvent(activityId: string, eventId: string, body: CorrectAppManagedOnsitePunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/punch-events/${eventId}/replace`, body });
    },
    /** 考勤责任人追加作废事实，不覆盖原现场事件 [auth] */
    AppManagedActivityOnsitePunchesControllerVoidEvent(activityId: string, eventId: string, body: CorrectAppManagedOnsitePunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/punch-events/${eventId}/void`, body });
    },
    /** 考勤责任人分页查看现场作业场次与考勤窗口 [auth] */
    AppManagedActivityAttendancesControllerListOnsiteSessions(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedOnsiteSessionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedOnsiteSessionDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions`, query });
    },
    /** 考勤责任人创建可重放的现场批量代签任务（id 列表或 selection 选择条件，二选一） [auth] */
    AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob(activityId: string, sessionId: string, body: AppManagedBulkPunchJobDto): Promise<ApiEnvelope<AppManagedOnsiteBatchJobReceiptDto>> {
      return fetcher<AppManagedOnsiteBatchJobReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/bulk-punch-jobs`, body });
    },
    /** 按防重键只读查询本人的已创建批量代签任务；unknown 不代表未提交 [auth] */
    AppManagedActivityOnsiteOperationsControllerLookupBulkPunch(activityId: string, sessionId: string, body: AppManagedBulkPunchReceiptQueryDto): Promise<ApiEnvelope<AppManagedBulkPunchLookupDto>> {
      return fetcher<AppManagedBulkPunchLookupDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/bulk-punch-receipt`, body });
    },
    /** 按原操作键查询本人的考勤更正回执，unknown 不表示未提交 [auth] */
    AppManagedPunchReviewControllerReceipt(activityId: string, sessionId: string, body: AppManagedCorrectionReceiptQueryDto): Promise<ApiEnvelope<AppManagedCorrectionReceiptDto>> {
      return fetcher<AppManagedCorrectionReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/correction-receipt`, body });
    },
    /** 仅按原操作号和原参数查回历史提前离场回执，不再新增清零记录 [auth] */
    AppManagedActivityOnsitePunchesControllerEarlyClose(activityId: string, sessionId: string, body: EarlyDepartureCloseAppManagedOnsitePunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/early-departure-close`, body });
    },
    /** 按防重键查询本人提前离场操作回执；unknown 不表示未提交 [auth] */
    AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt(activityId: string, sessionId: string, body: EarlyDepartureCloseReceiptQueryDto): Promise<ApiEnvelope<EarlyDepartureCloseReceiptLookupDto>> {
      return fetcher<EarlyDepartureCloseReceiptLookupDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/early-departure-close-receipt`, body });
    },
    /** 按防重键只读查询本人导入预览回执；unknown 不代表未提交 [auth] */
    AppManagedActivityOnsiteOperationsControllerLookupImportPreview(activityId: string, sessionId: string, body: AppManagedImportPreviewReceiptQueryDto): Promise<ApiEnvelope<AppManagedImportPreviewLookupDto>> {
      return fetcher<AppManagedImportPreviewLookupDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/import-preview-receipt`, body });
    },
    /** 考勤责任人上传并冻结 CSV 现场导入预览 [auth] */
    AppManagedActivityOnsiteOperationsControllerCreateImportPreview(activityId: string, sessionId: string): Promise<ApiEnvelope<AppManagedOnsiteBatchJobReceiptDto>> {
      return fetcher<AppManagedOnsiteBatchJobReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/import-previews` });
    },
    /** 读取本人有权管理场次中自己签发的离线包状态；不返回令牌或摘要 [auth] */
    AppManagedActivityOnsiteOperationsControllerListOwnOfflinePackages(activityId: string, sessionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedOfflinePackageListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedOfflinePackageListItemDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/offline-packages`, query });
    },
    /** 签发冻结名单与规则的现场离线考勤包 [auth] */
    AppManagedActivityOnsiteOperationsControllerIssueOfflinePackage(activityId: string, sessionId: string, body: AppManagedOfflinePackageIssueDto): Promise<ApiEnvelope<AppManagedOfflinePackageIssueReceiptDto>> {
      return fetcher<AppManagedOfflinePackageIssueReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/offline-packages`, body });
    },
    /** 考勤责任人以明确原因代为追加单人现场签到/签退事实 [auth] */
    AppManagedActivityOnsiteOperationsControllerProxyPunch(activityId: string, sessionId: string, body: AppManagedProxyPunchDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/proxy-punch`, body });
    },
    /** 按防重键只读查询本人的已提交代签回执；unknown 不代表未提交 [auth] */
    AppManagedActivityOnsiteOperationsControllerLookupProxyPunch(activityId: string, sessionId: string, body: AppManagedProxyPunchReceiptQueryDto): Promise<ApiEnvelope<AppManagedProxyPunchLookupDto>> {
      return fetcher<AppManagedProxyPunchLookupDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/proxy-punch-receipt`, body });
    },
    /** 考勤责任人分页查看本场次可更正事件 [auth] */
    AppManagedPunchReviewControllerList(activityId: string, sessionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedPunchEventDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedPunchEventDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/punch-events`, query });
    },
    /** 考勤责任人以受控人工确认追加工作人员现场签到/签退事实 [auth] */
    AppManagedActivityOnsiteOperationsControllerStaffScan(activityId: string, sessionId: string, body: AppManagedStaffScanDto): Promise<ApiEnvelope<AppActivityPunchReceiptDto>> {
      return fetcher<AppActivityPunchReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/staff-scan`, body });
    },
    /** 确认完整成果快照 [rbac: activity.outcome.confirm] */
    AppManagedActivityOutcomeFinalizationsControllerConfirm(activityId: string, body: AppConfirmActivityOutcomeDto): Promise<ApiEnvelope<AppActivityOutcomeFinalizationResultDto>> {
      return fetcher<AppActivityOutcomeFinalizationResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/outcome-confirmations`, body });
    },
    /** 读取当前唯一正式成果，无正式成果返回 null [rbac: activity.outcome.read] */
    AppManagedActivityOutcomeFinalizationsControllerGet(activityId: string): Promise<ApiEnvelope<(AppActivityOutcomeConfirmedDto | null)>> {
      return fetcher<(AppActivityOutcomeConfirmedDto | null)>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/outcome-confirmed` });
    },
    /** 准备完整更正草稿，保留当前正式成果 [rbac: activity.outcome.correct] */
    AppManagedActivityOutcomeFinalizationsControllerPrepare(activityId: string, body: AppPrepareActivityOutcomeCorrectionDto): Promise<ApiEnvelope<AppActivityOutcomeFinalizationResultDto>> {
      return fetcher<AppActivityOutcomeFinalizationResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/outcome-corrections`, body });
    },
    /** 取消待确认更正，不删除历史数据 [rbac: activity.outcome.correct] */
    AppManagedActivityOutcomeFinalizationsControllerCancel(activityId: string, outcomeRevisionId: string, body: AppOutcomeFinalizationAnchorsDto): Promise<ApiEnvelope<AppActivityOutcomeFinalizationResultDto>> {
      return fetcher<AppActivityOutcomeFinalizationResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/outcome-corrections/${outcomeRevisionId}/cancel`, body });
    },
    /** 读取有权活动的正式成果报告 [rbac: activity.outcome.read] */
    AppManagedActivitiesControllerGetOutcomeReport(activityId: string): Promise<ApiEnvelope<AppActivityOutcomeReportDetailDto>> {
      return fetcher<AppActivityOutcomeReportDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/outcome-report` });
    },
    /** 分页读取有权活动的成果历史摘要 [rbac: activity.outcome.read] */
    AppManagedActivityOutcomesControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityOutcomeSummaryDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityOutcomeSummaryDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/outcomes`, query });
    },
    /** 追加完整人工成果草稿，重试返回原创建事实 [rbac: activity.outcome.record] */
    AppManagedActivityOutcomesControllerRecord(activityId: string, body: AppRecordActivityOutcomeDto): Promise<ApiEnvelope<AppActivityOutcomeResultDto>> {
      return fetcher<AppActivityOutcomeResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/outcomes`, body });
    },
    /** 读取有权录入的活动当前指标定义和成果修订号 [rbac: activity.outcome.record] */
    AppManagedActivityOutcomesControllerEntryContext(activityId: string): Promise<ApiEnvelope<AppActivityOutcomeEntryContextDto>> {
      return fetcher<AppActivityOutcomeEntryContextDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/outcomes/entry-context` });
    },
    /** 按历史精确指标集读取同链成果明细 [rbac: activity.outcome.read] */
    AppManagedActivityOutcomesControllerGet(activityId: string, outcomeRevisionId: string): Promise<ApiEnvelope<AppActivityOutcomeDetailDto>> {
      return fetcher<AppActivityOutcomeDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/outcomes/${outcomeRevisionId}` });
    },
    /** App 查看我管理活动的岗位 [auth] */
    AppManagedActivityPositionsControllerList(activityId: string): Promise<ApiEnvelope<AppManagedActivityPositionDto[]>> {
      return fetcher<AppManagedActivityPositionDto[]>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/positions` });
    },
    /** App 发起人为 draft 活动新增岗位 [auth] */
    AppManagedActivityPositionsControllerCreate(activityId: string, body: CreateAppManagedActivityPositionDto): Promise<ApiEnvelope<AppManagedActivityPositionDto>> {
      return fetcher<AppManagedActivityPositionDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/positions`, body });
    },
    /** App 发起人修改 draft 活动岗位 [auth] */
    AppManagedActivityPositionsControllerUpdate(activityId: string, activityPositionId: string, body: UpdateAppManagedActivityPositionDto): Promise<ApiEnvelope<AppManagedActivityPositionDto>> {
      return fetcher<AppManagedActivityPositionDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/positions/${activityPositionId}`, body });
    },
    /** App 发起人删除 draft 活动岗位 [auth] */
    AppManagedActivityPositionsControllerSoftDelete(activityId: string, activityPositionId: string): Promise<ApiEnvelope<AppManagedActivityPositionDto>> {
      return fetcher<AppManagedActivityPositionDto>({ method: "DELETE", path: `/api/app/v1/my/managed-activities/${activityId}/positions/${activityPositionId}` });
    },
    /** App 发起人提交初次发布审核；服务端冻结 canonical 快照 [auth] */
    AppManagedActivitiesControllerCreatePublishReview(activityId: string, body: SubmitAppInitialActivityPublishReviewDto): Promise<ApiEnvelope<AppInitialActivityPublishReviewResponseDto>> {
      return fetcher<AppInitialActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/publish-reviews`, body });
    },
    /** 生成受保护且不可缓存的 SVG 二维码二进制内容 [auth] */
    AppManagedActivityAttendanceQrControllerRender(activityId: string, credentialId: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/qr-credentials/${credentialId}/render` });
    },
    /** 作废场次二维码；精确 operationKey 重放原安全回执 [auth] */
    AppManagedActivityAttendanceQrControllerRevoke(activityId: string, credentialId: string, body: RevokeAppManagedAttendanceQrDto): Promise<ApiEnvelope<AppManagedAttendanceQrCredentialDto>> {
      return fetcher<AppManagedAttendanceQrCredentialDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/qr-credentials/${credentialId}/revoke`, body });
    },
    /** App 获取本人 managed 活动当前资格规则定义 [auth] */
    AppManagedActivitiesControllerGetQualificationRules(activityId: string): Promise<ApiEnvelope<AppActivityQualificationRulesDto>> {
      return fetcher<AppActivityQualificationRulesDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/qualification-rules` });
    },
    /** App 全量替换本人 draft 活动资格规则；已发布活动须走变更审核 [auth] */
    AppManagedActivitiesControllerPutQualificationRules(activityId: string, body: PutAppManagedActivityQualificationRulesDto): Promise<ApiEnvelope<AppActivityQualificationRulesDto>> {
      return fetcher<AppActivityQualificationRulesDto>({ method: "PUT", path: `/api/app/v1/my/managed-activities/${activityId}/qualification-rules`, body });
    },
    /** App 获取本人 managed 活动当前报名表定义 [auth] */
    AppManagedActivitiesControllerGetRegistrationForm(activityId: string): Promise<ApiEnvelope<(AppManagedRegistrationFormDto | null)>> {
      return fetcher<(AppManagedRegistrationFormDto | null)>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/registration-form` });
    },
    /** App 直改本人 draft 活动报名表定义；已发布活动须走变更审核 [auth] */
    AppManagedActivitiesControllerPutRegistrationForm(activityId: string, body: PutAppManagedRegistrationFormDto): Promise<ApiEnvelope<(AppManagedRegistrationFormDto | null)>> {
      return fetcher<(AppManagedRegistrationFormDto | null)>({ method: "PUT", path: `/api/app/v1/my/managed-activities/${activityId}/registration-form`, body });
    },
    /** App 报名管理选择本活动可邀请的队员 [auth] */
    AppManagedActivityGuestsControllerListRegistrationMemberOptions(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppRegistrationMemberOptionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppRegistrationMemberOptionDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/registration-member-options`, query });
    },
    /** App 活动负责人或报名协办查看报名列表 [auth] */
    AppManagedActivityRegistrationsControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number; "reviewPendingOnly"?: boolean; "statusCode"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedRegistrationListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedRegistrationListItemDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/registrations`, query });
    },
    /** App 批量通过活动报名；逐条独立事务并返回部分成功结果 [auth] */
    AppManagedActivityRegistrationsControllerBulkApprove(activityId: string, body: BulkReviewAppManagedRegistrationsDto): Promise<ApiEnvelope<AppManagedRegistrationBulkResponseDto>> {
      return fetcher<AppManagedRegistrationBulkResponseDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/bulk-approve`, body });
    },
    /** App 批量拒绝活动报名；逐条独立事务并返回部分成功结果 [auth] */
    AppManagedActivityRegistrationsControllerBulkReject(activityId: string, body: BulkReviewAppManagedRegistrationsDto): Promise<ApiEnvelope<AppManagedRegistrationBulkResponseDto>> {
      return fetcher<AppManagedRegistrationBulkResponseDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/bulk-reject`, body });
    },
    /** App 查看职责范围内的当前报名普通题回答 [auth] */
    AppManagedActivityRegistrationsControllerAnswers(activityId: string, registrationId: string): Promise<ApiEnvelope<ManagedRegistrationAnswerDto[]>> {
      return fetcher<ManagedRegistrationAnswerDto[]>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/answers` });
    },
    /** App 活动负责人或报名协办通过待审报名 [auth] */
    AppManagedActivityRegistrationsControllerApprove(activityId: string, registrationId: string, body: ApproveAppManagedRegistrationDto): Promise<ApiEnvelope<AppManagedRegistrationDto>> {
      return fetcher<AppManagedRegistrationDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/approve`, body });
    },
    /** App 活动负责人或报名协办代取消报名 [auth] */
    AppManagedActivityRegistrationsControllerCancel(activityId: string, registrationId: string, body: CancelAppManagedRegistrationDto): Promise<ApiEnvelope<AppManagedRegistrationDto>> {
      return fetcher<AppManagedRegistrationDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/cancel`, body });
    },
    /** App 活动负责人或报名协办拒绝待审或候补报名 [auth] */
    AppManagedActivityRegistrationsControllerReject(activityId: string, registrationId: string, body: RejectAppManagedRegistrationDto): Promise<ApiEnvelope<AppManagedRegistrationDto>> {
      return fetcher<AppManagedRegistrationDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/reject`, body });
    },
    /** App 活动负责人或报名协办将已拒报名重开为待审 [auth] */
    AppManagedActivityRegistrationsControllerReopen(activityId: string, registrationId: string): Promise<ApiEnvelope<AppManagedRegistrationDto>> {
      return fetcher<AppManagedRegistrationDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/reopen` });
    },
    /** 通过指定场次的待审报名 [auth] */
    AppManagedActivityRegistrationsControllerApproveSession(activityId: string, registrationId: string, sessionId: string, body: AppManagedRegistrationSessionApproveDto): Promise<ApiEnvelope<AppManagedRegistrationSessionReviewReceiptDto>> {
      return fetcher<AppManagedRegistrationSessionReviewReceiptDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/sessions/${sessionId}/approve`, body });
    },
    /** 拒绝指定场次的待审报名 [auth] */
    AppManagedActivityRegistrationsControllerRejectSession(activityId: string, registrationId: string, sessionId: string, body: AppManagedRegistrationSessionRejectDto): Promise<ApiEnvelope<AppManagedRegistrationSessionReviewReceiptDto>> {
      return fetcher<AppManagedRegistrationSessionReviewReceiptDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/sessions/${sessionId}/reject`, body });
    },
    /** App 查看我管理活动的负责人和协办人 [auth] */
    AppManagedActivityResponsibilitiesControllerList(activityId: string): Promise<ApiEnvelope<AppManagedResponsibilitiesDto>> {
      return fetcher<AppManagedResponsibilitiesDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/responsibilities` });
    },
    /** App 提交人撤回本人当前 pending 发布申请 [auth] */
    AppManagedActivitiesControllerWithdrawReview(activityId: string): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/reviews/withdraw` });
    },
    /** App 分页查看发起或有报名管理职责的活动场次 [auth] */
    AppManagedActivitiesControllerListSessions(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedActivitySessionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedActivitySessionDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/sessions`, query });
    },
    /** App 为本人 draft 活动新增场次 [auth] */
    AppManagedActivitiesControllerCreateSession(activityId: string, body: CreateAppManagedActivitySessionDto): Promise<ApiEnvelope<AppManagedActivitySessionDto>> {
      return fetcher<AppManagedActivitySessionDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/sessions`, body });
    },
    /** App 修改本人 draft 活动场次 [auth] */
    AppManagedActivitiesControllerUpdateSession(activityId: string, sessionId: string, body: UpdateAppManagedActivitySessionDto): Promise<ApiEnvelope<AppManagedActivitySessionDto>> {
      return fetcher<AppManagedActivitySessionDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}`, body });
    },
    /** App 软删本人 draft 活动场次 [auth] */
    AppManagedActivitiesControllerDeleteSession(activityId: string, sessionId: string): Promise<ApiEnvelope<AppManagedActivitySessionDto>> {
      return fetcher<AppManagedActivitySessionDto>({ method: "DELETE", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}` });
    },
    /** 考勤责任人分页查看本场次名单与代签可选动作 [auth] */
    AppManagedActivityAttendancesControllerListSessionRoster(activityId: string, sessionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppManagedSessionRosterPageDto>> {
      return fetcher<AppManagedSessionRosterPageDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/attendance-roster`, query });
    },
    /** 签退截止后、封场前按纸质表录入实际到离时间，或将单人不足半小时的签到转手工认定 [auth] */
    AppManagedActivityAttendancesControllerRecordManualAttendance(activityId: string, sessionId: string, body: ManualAttendanceDto): Promise<ApiEnvelope<PostEndCheckoutsReceiptDto>> {
      return fetcher<PostEndCheckoutsReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/manual-attendance`, body });
    },
    /** App 分页查看发起或有报名管理职责的活动场次岗位 [auth] */
    AppManagedActivitiesControllerListSessionPositions(activityId: string, sessionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppManagedActivitySessionPositionDto[] }>> {
      return fetcher<PageResultDto & { "items": AppManagedActivitySessionPositionDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/positions`, query });
    },
    /** App 为本人 draft 场次新增岗位 [auth] */
    AppManagedActivitiesControllerCreateSessionPosition(activityId: string, sessionId: string, body: CreateAppManagedActivitySessionPositionDto): Promise<ApiEnvelope<AppManagedActivitySessionPositionDto>> {
      return fetcher<AppManagedActivitySessionPositionDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/positions`, body });
    },
    /** App 修改本人 draft 场次岗位 [auth] */
    AppManagedActivitiesControllerUpdateSessionPosition(activityId: string, sessionId: string, positionId: string, body: UpdateAppManagedActivitySessionPositionDto): Promise<ApiEnvelope<AppManagedActivitySessionPositionDto>> {
      return fetcher<AppManagedActivitySessionPositionDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/positions/${positionId}`, body });
    },
    /** App 软删本人 draft 场次岗位 [auth] */
    AppManagedActivitiesControllerDeleteSessionPosition(activityId: string, sessionId: string, positionId: string): Promise<ApiEnvelope<AppManagedActivitySessionPositionDto>> {
      return fetcher<AppManagedActivitySessionPositionDto>({ method: "DELETE", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/positions/${positionId}` });
    },
    /** 考勤责任人在签退截止后、封场前按实际离开时间为一人或多人补签退 [auth] */
    AppManagedActivityAttendancesControllerPostEndCheckouts(activityId: string, sessionId: string, body: PostEndCheckoutsDto): Promise<ApiEnvelope<PostEndCheckoutsReceiptDto>> {
      return fetcher<PostEndCheckoutsReceiptDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/post-end-checkouts`, body });
    },
    /** App 考勤责任人读取场次二维码版本与状态（不返回可用 token） [auth] */
    AppManagedActivityAttendanceQrControllerList(activityId: string, sessionId: string): Promise<ApiEnvelope<AppManagedAttendanceQrCredentialDto[]>> {
      return fetcher<AppManagedAttendanceQrCredentialDto[]>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/qr-credentials` });
    },
    /** 签发或重签场次签到/签退二维码；窗口只取冻结场次配置 [auth] */
    AppManagedActivityAttendanceQrControllerIssue(activityId: string, sessionId: string, action: "check-in" | "check-out", body: IssueAppManagedAttendanceQrDto): Promise<ApiEnvelope<AppManagedAttendanceQrCredentialDto>> {
      return fetcher<AppManagedAttendanceQrCredentialDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/sessions/${sessionId}/qr-credentials/${action}/issue`, body });
    },
    /** App 查看负责人结算工作台摘要 [rbac: activity.settlement-generate.record] */
    AppManagedActivitiesControllerSettlementWorkbench(activityId: string): Promise<ApiEnvelope<AppSettlementWorkbenchResponseDto>> {
      return fetcher<AppSettlementWorkbenchResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/settlement` });
    },
    /** App 执行结算和账本检查后机器关账 [rbac: activity.settlement-close.record] */
    AppManagedActivitiesControllerCloseSettlement(activityId: string, body: AppSettlementCloseCommandDto): Promise<ApiEnvelope<AppSettlementCloseResponseDto>> {
      return fetcher<AppSettlementCloseResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/close`, body });
    },
    /** App 生成或刷新结算草稿 [rbac: activity.settlement-generate.record] */
    AppManagedActivitiesControllerGenerateSettlement(activityId: string, body: AppSettlementGenerateCommandDto): Promise<ApiEnvelope<AppSettlementGenerateResponseDto>> {
      return fetcher<AppSettlementGenerateResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/generate`, body });
    },
    /** App 分页查看负责人结算逐人结果 [rbac: activity.settlement-generate.record] */
    AppManagedActivitiesControllerSettlementItems(activityId: string, query?: { "page"?: number; "pageSize"?: number; "session"?: string; "result"?: "present" | "leave" | "absent" | "cancelled" | "not_selected" | "waitlist_expired" | "review_expired" | "invitation_expired" | "exempt" | "early_departure_zero"; "q"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppSettlementItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppSettlementItemDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/items`, query });
    },
    /** App 负责人批量认定本次结算草稿，任一人填写有误则整批不保存 [rbac: activity.settlement-update-draft.record] */
    AppManagedActivitiesControllerUpdateSettlementDraftItems(activityId: string, body: AppSettlementBatchUpdateDto): Promise<ApiEnvelope<AppSettlementBatchResponseDto>> {
      return fetcher<AppSettlementBatchResponseDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/items`, body });
    },
    /** App 负责人编辑当前 working draft 结算项 [rbac: activity.settlement-update-draft.record] */
    AppManagedActivitiesControllerUpdateSettlementDraftItem(activityId: string, identityId: string, body: AppSettlementUpdateDraftItemDto): Promise<ApiEnvelope<AppSettlementUpdatedDraftItemResponseDto>> {
      return fetcher<AppSettlementUpdatedDraftItemResponseDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/items/${identityId}`, body });
    },
    /** App 固化当前草稿为不可变结算版本 [rbac: activity.settlement-submit.record] */
    AppManagedActivitiesControllerSubmitSettlement(activityId: string, body: AppSettlementSubmitCommandDto): Promise<ApiEnvelope<AppSettlementSubmitResponseDto>> {
      return fetcher<AppSettlementSubmitResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/submit`, body });
    },
    /** App 查看结算版本、差异和封场修订，现任负责人可核对当前普通整稿 [rbac: activity.settlement-generate.record] */
    AppManagedActivitiesControllerSettlementVersionDetail(activityId: string, versionId: string, query?: { "includeDraftConfirmation"?: boolean }): Promise<ApiEnvelope<AppSettlementVersionDetailResponseDto>> {
      return fetcher<AppSettlementVersionDetailResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/versions/${versionId}`, query });
    },
    /** App 将 returned 结算版本基于当前 working draft 重新提交 [rbac: activity.settlement-submit.record] */
    AppManagedActivitiesControllerResubmitSettlement(activityId: string, versionId: string, body: AppSettlementResubmitCommandDto): Promise<ApiEnvelope<AppSettlementSubmitResponseDto>> {
      return fetcher<AppSettlementSubmitResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/versions/${versionId}/resubmit`, body });
    },
    /** App 现任负责人撤回普通待一审考勤 [rbac: activity.settlement-submit.record] */
    AppManagedActivitiesControllerWithdrawSettlement(activityId: string, versionId: string, body: AppSettlementWithdrawCommandDto): Promise<ApiEnvelope<AppSettlementWithdrawResponseDto>> {
      return fetcher<AppSettlementWithdrawResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/settlement/versions/${versionId}/withdraw`, body });
    },
    /** App 活动负责人提交已发布活动的完整变更 proposal [auth] */
    AppManagedActivitiesControllerSubmitChangeReview(activityId: string, body: AppSubmitActivityChangeReviewDto): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/submit-change-review`, body });
    },
    /** App 发起人提交初次发布审核 [auth] */
    AppManagedActivitiesControllerSubmitPublishReview(activityId: string): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/submit-publish-review` });
    },
    /** App 查看模板、活动、场次和岗位的最终解析值及来源 [auth] */
    AppManagedActivitiesControllerTemplateResolution(activityId: string): Promise<ApiEnvelope<ActivityTemplateResolutionResponseDto>> {
      return fetcher<ActivityTemplateResolutionResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/template-resolution` });
    },
    /** App 负责人提前终止已开始的 published 活动 [auth] */
    AppManagedActivitiesControllerTerminate(activityId: string, body: AppManagedActivityTerminateCommandDto): Promise<ApiEnvelope<AppActivityLifecycleResultDto>> {
      return fetcher<AppActivityLifecycleResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/terminate`, body });
    },
    /** 按活动找回本人提交的后台更正任务 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionJobsControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number; "requestId"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityTimeCorrectionJobLinkDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityTimeCorrectionJobLinkDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-correction-jobs`, query });
    },
    /** 分页读取事实更正申请摘要 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeCorrectionControllerList(activityId: string, query?: { "page"?: number; "pageSize"?: number; "baseSettlementVersionId"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityTimeCorrectionListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityTimeCorrectionListItemDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections`, query });
    },
    /** 提交事实更正。负责人须同时具备准备和提交权限，完结后也可由有效指定审核员发起。V3 另需 activity.time-allocation.recognize [rbac: activity.time-settlement.prepare] */
    AppManagedActivityTimeCorrectionControllerSubmit(activityId: string, body: AppSubmitActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionSubmitResultDto>> {
      return fetcher<AppActivityTimeCorrectionSubmitResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections`, body });
    },
    /** 分页核对已入账时段与当前有效分摊，仅限可逐段申请或终审的人员 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeCorrectionControllerSources(activityId: string, query: { "page"?: number; "pageSize"?: number; "baseSettlementVersionId": string; "participationIdentityId": string }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityTimeCorrectionSourceDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityTimeCorrectionSourceDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/segment-sources`, query });
    },
    /** 读取一条事实更正及可见范围内的冻结差异 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeCorrectionControllerDetail(activityId: string, requestId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppActivityTimeCorrectionDetailDto>> {
      return fetcher<AppActivityTimeCorrectionDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}`, query });
    },
    /** 提交精确 prepared application；仅原准备人可重放 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionControllerCommit(activityId: string, requestId: string, body: AppCommitActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionCommitResultDto>> {
      return fetcher<AppActivityTimeCorrectionCommitResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/commit`, body });
    },
    /** 后台受理精确 prepared 更正；受理不代表已生效 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionJobsControllerEnqueue(activityId: string, requestId: string, body: AppCommitActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionJobDto>> {
      return fetcher<AppActivityTimeCorrectionJobDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/commit-jobs`, body });
    },
    /** 原准备人查询后台更正进度和权威生效结果 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionJobsControllerDetail(activityId: string, requestId: string, jobId: string): Promise<ApiEnvelope<AppActivityTimeCorrectionJobDto>> {
      return fetcher<AppActivityTimeCorrectionJobDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/commit-jobs/${jobId}` });
    },
    /** 重新判权后重试已确认未生效的原任务；未知结果拒绝 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionJobsControllerRetry(activityId: string, requestId: string, jobId: string): Promise<ApiEnvelope<AppActivityTimeCorrectionJobDto>> {
      return fetcher<AppActivityTimeCorrectionJobDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/commit-jobs/${jobId}/retry` });
    },
    /** 准备已批准事实更正，保留准备人绑定 [rbac: activity.settlement-final-review.record] */
    AppManagedActivityTimeCorrectionControllerPrepare(activityId: string, requestId: string, body: AppPrepareActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionPrepareResultDto>> {
      return fetcher<AppActivityTimeCorrectionPrepareResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/prepare`, body });
    },
    /** 原发起人重提退回的更正，保留旧单并重新审核。负责人仍需准备和提交双权，完结后指定审核员核原资格。V3 另需 activity.time-allocation.recognize [rbac: activity.time-settlement.prepare] */
    AppManagedActivityTimeCorrectionControllerResubmit(activityId: string, requestId: string, body: AppSubmitActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionResubmitResultDto>> {
      return fetcher<AppActivityTimeCorrectionResubmitResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/resubmit`, body });
    },
    /** 审核事实更正。完结后依次核实指定一审、终审，申请人与两审须为三名队员。其余仍需终审资格 [rbac: activity.settlement-first-review.record] */
    AppManagedActivityTimeCorrectionControllerReview(activityId: string, requestId: string, body: AppReviewActivityTimeCorrectionDto): Promise<ApiEnvelope<AppActivityTimeCorrectionReviewResultDto>> {
      return fetcher<AppActivityTimeCorrectionReviewResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-corrections/${requestId}/review`, body });
    },
    /** 核对本人活动当前时长政策准备情况，不代表历史签到快照或发布审批 [rbac: activity.time-policy.read] */
    AppManagedActivityTimePolicySelectionControllerReadinessOf(activityId: string): Promise<ApiEnvelope<AppActivityTimePolicyReadinessDto>> {
      return fetcher<AppActivityTimePolicyReadinessDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-policy-readiness` });
    },
    /** 分页读取本人 managed 活动的时长政策选择 [rbac: activity.time-policy.read] */
    AppManagedActivityTimePolicySelectionControllerGet(activityId: string, query?: { "page"?: number; "pageSize"?: number; "revision"?: number }): Promise<ApiEnvelope<AppActivityTimePolicySelectionResponseDto>> {
      return fetcher<AppActivityTimePolicySelectionResponseDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-policy-selection`, query });
    },
    /** 增量设置本人 managed 草稿的时长政策选择 [rbac: activity.time-policy.select] */
    AppManagedActivityTimePolicySelectionControllerPatch(activityId: string, body: AppPatchActivityTimePolicySelectionDto): Promise<ApiEnvelope<AppActivityTimePolicySelectionResultDto>> {
      return fetcher<AppActivityTimePolicySelectionResultDto>({ method: "PATCH", path: `/api/app/v1/my/managed-activities/${activityId}/time-policy-selection`, body });
    },
    /** 读取分类时长结算工作台及阻塞计数 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerWorkbench(activityId: string): Promise<ApiEnvelope<AppTimeSettlementWorkbenchDto>> {
      return fetcher<AppTimeSettlementWorkbenchDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement` });
    },
    /** 显式认定有当前封印证明的草稿参与段 [rbac: activity.time-allocation.recognize] */
    AppManagedActivityTimeSettlementControllerAllocate(activityId: string, body: AppRecognizeTimeSettlementDto): Promise<ApiEnvelope<AppTimeSettlementAllocationResultDto>> {
      return fetcher<AppTimeSettlementAllocationResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/allocations`, body });
    },
    /** 读取一个冻结认定及政策理由证据 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerAllocation(activityId: string, allocationRevisionId: string): Promise<ApiEnvelope<AppTimeSettlementAllocationDetailDto>> {
      return fetcher<AppTimeSettlementAllocationDetailDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/allocations/${allocationRevisionId}` });
    },
    /** 准备完整不可变分类时长草稿 [rbac: activity.time-settlement.prepare] */
    AppManagedActivityTimeSettlementControllerPrepare(activityId: string, body: AppPrepareTimeSettlementDto): Promise<ApiEnvelope<AppTimeSettlementResultDto>> {
      return fetcher<AppTimeSettlementResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/prepare`, body });
    },
    /** 分页读取指定不可变分类版本的桶 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerBuckets(activityId: string, timeRevisionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppTimeSettlementBucketDto[] }>> {
      return fetcher<PageResultDto & { "items": AppTimeSettlementBucketDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/revisions/${timeRevisionId}/buckets`, query });
    },
    /** 读取指定分类修订的已提交正式时长账本 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerLedger(activityId: string, timeRevisionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppTimeLedgerReportDto>> {
      return fetcher<AppTimeLedgerReportDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/revisions/${timeRevisionId}/ledger`, query });
    },
    /** 读取指定提交版本的新旧时长影子对账 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerShadow(activityId: string, timeRevisionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppTimeShadowReportDto>> {
      return fetcher<AppTimeShadowReportDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/revisions/${timeRevisionId}/shadow`, query });
    },
    /** 分页追溯指定分类版本的来源，可筛选 bucketId [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerBucketSources(activityId: string, timeRevisionId: string, query?: { "page"?: number; "pageSize"?: number; "bucketId"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppTimeSettlementBucketSourceDto[] }>> {
      return fetcher<PageResultDto & { "items": AppTimeSettlementBucketSourceDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/revisions/${timeRevisionId}/sources`, query });
    },
    /** 分页读取分类结算当前来源与认定缺口 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerSources(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppTimeSettlementSourceDto[] }>> {
      return fetcher<PageResultDto & { "items": AppTimeSettlementSourceDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/sources`, query });
    },
    /** 分类送审（另需 activity.settlement-submit.record） [rbac: activity.time-settlement.prepare] */
    AppManagedActivityTimeSettlementControllerSubmit(activityId: string, body: AppSubmitTimeSettlementDto): Promise<ApiEnvelope<AppTimeSettlementResultDto>> {
      return fetcher<AppTimeSettlementResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/submit`, body });
    },
    /** 读取指定已提交版本的分类时长更正账本 [rbac: activity.time-settlement.read] */
    AppManagedActivityTimeSettlementControllerCorrectionLedger(activityId: string, settlementVersionId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<AppTimeCorrectionReportDto>> {
      return fetcher<AppTimeCorrectionReportDto>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/time-settlement/versions/${settlementVersionId}/correction-ledger`, query });
    },
    /** App 草稿活动移交发起人(当前发起人或 responsibility override) [auth] */
    AppManagedActivityResponsibilitiesControllerTransferInitiator(activityId: string, body: TransferAppManagedActivityInitiatorDto): Promise<ApiEnvelope<AppManagedResponsibilitiesDto>> {
      return fetcher<AppManagedResponsibilitiesDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/transfer-initiator`, body });
    },
    /** App 活动负责人移交责任并原子切换授权 [auth] */
    AppManagedActivityResponsibilitiesControllerTransferOwner(activityId: string, body: TransferAppManagedActivityOwnerDto): Promise<ApiEnvelope<AppManagedResponsibilitiesDto>> {
      return fetcher<AppManagedResponsibilitiesDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/transfer-owner`, body });
    },
    /** App 撤销归档,活动退回归档前的状态 [auth] */
    AppManagedActivitiesControllerUnarchive(activityId: string, body: AppManagedActivityUnarchiveCommandDto): Promise<ApiEnvelope<AppActivityArchiveResultDto>> {
      return fetcher<AppActivityArchiveResultDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/unarchive`, body });
    },
    /** App 活动负责人或报名协办查看访客名单 [auth] */
    AppManagedActivityGuestsControllerListVisitors(activityId: string, query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": AppActivityVisitorDto[] }>> {
      return fetcher<PageResultDto & { "items": AppActivityVisitorDto[] }>({ method: "GET", path: `/api/app/v1/my/managed-activities/${activityId}/visitors`, query });
    },
    /** App 活动负责人或报名协办登记外部访客 [auth] */
    AppManagedActivityGuestsControllerCreateVisitor(activityId: string, body: CreateAppManagedActivityVisitorDto): Promise<ApiEnvelope<AppActivityVisitorDto>> {
      return fetcher<AppActivityVisitorDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/visitors`, body });
    },
    /** App 提交人撤回当前 pending 发布审核 [auth] */
    AppManagedActivitiesControllerWithdrawPublishReview(activityId: string): Promise<ApiEnvelope<ActivityPublishReviewResponseDto>> {
      return fetcher<ActivityPublishReviewResponseDto>({ method: "POST", path: `/api/app/v1/my/managed-activities/${activityId}/withdraw-publish-review` });
    },
    /** 我的已生效参与账本（分页，可选 activityId） [auth] */
    AppMyParticipationLedgerControllerList(query?: { "page"?: number; "pageSize"?: number; "activityId"?: string; "entryKey"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppParticipationLedgerEntryDto[] }>> {
      return fetcher<PageResultDto & { "items": AppParticipationLedgerEntryDto[] }>({ method: "GET", path: "/api/app/v1/my/participation-ledger", query });
    },
    /** 我的参与累计（正式时长、已入账活动数、记录数及贡献净额） [auth] */
    AppMyParticipationSummaryControllerParticipationSummary(): Promise<ApiEnvelope<AppMyParticipationSummaryDto>> {
      return fetcher<AppMyParticipationSummaryDto>({ method: "GET", path: "/api/app/v1/my/participation-summary" });
    },
    /** 我的正式参与时长证明（切换后可用） [auth] */
    AppMyParticipationLedgerControllerProof(query: { "page"?: number; "pageSize"?: number; "dateFrom": string; "dateTo": string }): Promise<ApiEnvelope<AppParticipationTimeProofResponseDto>> {
      return fetcher<AppParticipationTimeProofResponseDto>({ method: "GET", path: "/api/app/v1/my/participation-time-proof", query });
    },
    /** 我的报名列表(分页 + 可选 statusCode 过滤;sensitive admin 字段不返) [auth] */
    AppMyRegistrationsControllerListMy(query?: { "page"?: number; "pageSize"?: number; "statusCode"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppMyRegistrationListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": AppMyRegistrationListItemDto[] }>({ method: "GET", path: "/api/app/v1/my/registrations", query });
    },
    /** 本人报名活动(仅 legacy 活动；v1.1 live session 或 active Form 必须走 canonical 报名命令；非 published 统一 404) [auth] */
    AppMyRegistrationsControllerCreateMy(body: CreateAppMyRegistrationDto): Promise<ApiEnvelope<AppMyRegistrationDto>> {
      return fetcher<AppMyRegistrationDto>({ method: "POST", path: "/api/app/v1/my/registrations", body });
    },
    /** 我的报名详情(owner 校验:memberId !== currentUser.memberId 统一返 404 防侧信道) [auth] */
    AppMyRegistrationsControllerFindMy(id: string): Promise<ApiEnvelope<AppMyRegistrationDetailDto>> {
      return fetcher<AppMyRegistrationDetailDto>({ method: "GET", path: `/api/app/v1/my/registrations/${id}` });
    },
    /** 查看本人当前报名附件清单 [auth] */
    MyRegistrationAttachmentsControllerList(id: string): Promise<ApiEnvelope<RegistrationAttachmentDto[]>> {
      return fetcher<RegistrationAttachmentDto[]>({ method: "GET", path: `/api/app/v1/my/registrations/${id}/attachments` });
    },
    /** 下载本人当前报名附件 [auth] */
    MyRegistrationAttachmentsControllerDownload(id: string, answerId: string): Promise<ApiEnvelope<void>> {
      return fetcher<void>({ method: "GET", path: `/api/app/v1/my/registrations/${id}/attachments/${answerId}/download` });
    },
    /** 取消本人报名(pending|pass → cancelled;reject / cancelled / 他人 / 软删 / 不存在统一返 404 防侧信道或 21030) [auth] */
    AppMyRegistrationsControllerCancelMy(id: string, body: CancelAppMyRegistrationDto): Promise<ApiEnvelope<AppMyRegistrationDto>> {
      return fetcher<AppMyRegistrationDto>({ method: "PATCH", path: `/api/app/v1/my/registrations/${id}/cancel`, body });
    },
    /** 手机端读取本人有效的分管选项 [auth] */
    AppSupervisedRosterControllerOptions(): Promise<ApiEnvelope<AppSupervisedRosterOptionDto[]>> {
      return fetcher<AppSupervisedRosterOptionDto[]>({ method: "GET", path: "/api/app/v1/my/supervised-rosters" });
    },
    /** 手机端主动查看分管范围内一名队员的档案联系电话 [rbac: member.read.roster-contact] */
    AppSupervisedRosterControllerContact(id: string, body: AppRosterContactRequestDto): Promise<ApiEnvelope<AppRosterContactResponseDto>> {
      return fetcher<AppRosterContactResponseDto>({ method: "POST", path: `/api/app/v1/my/supervised-rosters/${id}/contact`, body });
    },
    /** 手机端只读分管范围内的主归属成员 [rbac: member.read.record] */
    AppSupervisedRosterControllerList(id: string, query?: { "page"?: number; "pageSize"?: number; "keyword"?: string }): Promise<ApiEnvelope<PageResultDto & { "items": AppSupervisedRosterMemberDto[] }>> {
      return fetcher<PageResultDto & { "items": AppSupervisedRosterMemberDto[] }>({ method: "GET", path: `/api/app/v1/my/supervised-rosters/${id}/members`, query });
    },
    /** 会员通知列表(准入 canUseApp;按 4 档可见性过滤;每项带 read 已读标志) [auth] */
    NotificationAppControllerList(query?: { "page"?: number; "pageSize"?: number }): Promise<ApiEnvelope<PageResultDto & { "items": NotificationReadListItemDto[] }>> {
      return fetcher<PageResultDto & { "items": NotificationReadListItemDto[] }>({ method: "GET", path: "/api/app/v1/notifications", query });
    },
    /** 上报微信订阅授权(逐模板 quota +1,封顶 D-N2;additive 非去重幂等;前端只在真授权后上报) [auth] */
    NotificationAppControllerAckSubscriptions(body: WechatSubscriptionAckDto): Promise<ApiEnvelope<WechatSubscriptionAckResponseDto>> {
      return fetcher<WechatSubscriptionAckResponseDto>({ method: "POST", path: "/api/app/v1/notifications/subscriptions/ack", body });
    },
    /** 查微信订阅剩余配额(逐模板 availableCount;前端据此判断是否需补授权) [auth] */
    NotificationAppControllerSubscriptionStatus(query: { "templateIds": string }): Promise<ApiEnvelope<WechatSubscriptionStatusResponseDto>> {
      return fetcher<WechatSubscriptionStatusResponseDto>({ method: "GET", path: "/api/app/v1/notifications/subscriptions/status", query });
    },
    /** 会员未读通知数(badge;可见 + published − 本人已读) [auth] */
    NotificationAppControllerUnreadCount(): Promise<ApiEnvelope<NotificationUnreadCountDto>> {
      return fetcher<NotificationUnreadCountDto>({ method: "GET", path: "/api/app/v1/notifications/unread-count" });
    },
    /** 会员通知详情(准入 canUseApp;可见级不通过 → 404 防枚举;不自动已读) [auth] */
    NotificationAppControllerDetail(id: string): Promise<ApiEnvelope<NotificationReadDetailDto>> {
      return fetcher<NotificationReadDetailDto>({ method: "GET", path: `/api/app/v1/notifications/${id}` });
    },
    /** 标记通知已读(幂等 upsert;首读 readCount 原子 +1,二次 no-op;不可见 → 404 防枚举) [auth] */
    NotificationAppControllerMarkRead(id: string): Promise<ApiEnvelope<MarkNotificationReadResponseDto>> {
      return fetcher<MarkNotificationReadResponseDto>({ method: "POST", path: `/api/app/v1/notifications/${id}/read` });
    },
  };
}
