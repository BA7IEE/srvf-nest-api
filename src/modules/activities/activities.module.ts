import { ActivityPlacePresetsService } from './activity-place-presets.service';
import { AppActivityPlacePresetsController } from './controllers/app-activity-place-presets.controller';
import { AdminActivityPlacePresetsController } from './controllers/admin-activity-place-presets.controller';
import {
  AdminActivityRegistrationFormController,
  AppActivityAuthoringOptionsController,
  AppManagedActivityImagesController,
} from './controllers/activity-authoring-resources.controller';
import { HumanCorrectionItemAuthority } from './human-correction-item-authority';
import { HumanCorrectionExecutionModule } from './human-correction-execution.module';
import { humanCorrectionHttpProviders } from './human-correction-http-providers';
import { forwardRef, Module } from '@nestjs/common';
import { ActivityWorkflowModule } from '../../common/activity-workflow/activity-workflow.module';
import { DatabaseModule } from '../../database/database.module';
import { ActivityFeedbacksModule } from '../activity-feedbacks/activity-feedbacks.module';
import { AuthzModule } from '../authz/authz.module';
import { DictionariesModule } from '../dictionaries/dictionaries.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { ContributionRulesModule } from '../contribution-rules/contribution-rules.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AuthModule } from '../auth/auth.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { InsurancesModule } from '../insurances/insurances.module';
import { CertificatesModule } from '../certificates/certificates.module';
import { MemberProfilesModule } from '../member-profiles/member-profiles.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { ActivitiesController } from './activities.controller';
import { ActivitiesService } from './activities.service';
import { ActivityAccessService } from './activity-access.service';
import { ActivityStatusCommandService } from './activity-status-command.service';
import { ActivityWriteService } from './activity-write.service';
import { ActivityFromTemplateService } from './activity-from-template.service';
import { ActivityCreationService } from './activity-creation.service';
import { ActivitySimpleDraftService } from './activity-simple-draft.service';
import { AdminSimpleActivitiesController } from './controllers/admin-simple-activities.controller';
import { ActivityControlPlaneGate } from './activity-control-plane.gate';
import { AppManagedActivityControlPlaneController } from './controllers/app-managed-activity-control-plane.controller';
import { ActivityCreationQuick } from './activity-creation-quick';
import { ActivityCreationProfessional } from './activity-creation-professional';
import { ActivityCreationEmergency } from './activity-creation-emergency';
import { AppManagedActivityCreationController } from './controllers/app-managed-activity-creation.controller';
import { ActivityAuditRecorder } from './activity-audit-recorder';
import { ActivitySeriesAuditRecorder } from './activity-series-audit-recorder';
import { ActivitySeriesService } from './activity-series.service';
import { ActivityMetricCommand } from './activity-metric-command';
import { ActivityTimePolicyCommand } from './activity-time-policy-command';
import { ActivityTimePolicyService } from './activity-time-policy.service';
import { ActivityTimePolicyCatalogueQueryService } from './activity-time-policy-catalogue-query.service';
import { ActivityTimePolicyAuditRecorder } from './activity-time-policy-audit-recorder';
import { AdminActivityTimePoliciesController } from './controllers/admin-activity-time-policies.controller';
import { ActivityContributionPolicyCommand } from './activity-contribution-policy-command';
import { ActivityContributionPolicyService } from './activity-contribution-policy.service';
import { ActivityContributionPolicyCatalogueQueryService } from './activity-contribution-policy-catalogue-query.service';
import { ActivityContributionPolicyAuditRecorder } from './activity-contribution-policy-audit-recorder';
import { ActivityContributionRuleConversionService } from './activity-contribution-rule-conversion.service';
import { ActivityContributionRuleConversionAuditRecorder } from './activity-contribution-rule-conversion-audit-recorder';
import { SystemContributionPoliciesController } from './controllers/system-contribution-policies.controller';
import { ActivityOutcomeService } from './activity-outcome.service';
import { ActivityOutcomeFinalizationService } from './activity-outcome-finalization.service';
import { ActivityOutcomeFinalizationAuditRecorder } from './activity-outcome-finalization-audit-recorder';
import { ActivityOutcomeConfirmedQueryService } from './activity-outcome-confirmed-query.service';
import { ActivityEndingWorkbenchQueryService } from './activity-ending-workbench-query.service';
import { ActivityOutcomeReportQueryService } from './activity-outcome-report-query.service';
import { AppManagedActivityOutcomeFinalizationsController } from './controllers/app-managed-activity-outcome-finalizations.controller';
import { ActivityMetricCandidateService } from './activity-metric-candidate.service';
import { ActivityMetricCandidateQueryService } from './activity-metric-candidate-query.service';
import { ActivityMetricCandidateSourceQuery } from './activity-metric-candidate-source.query';
import { ActivityMetricCandidateAuditRecorder } from './activity-metric-candidate-audit-recorder';
import { ActivityMetricRuleBindingService } from './activity-metric-rule-binding.service';
import { ActivityMetricRuleBindingAuditRecorder } from './activity-metric-rule-binding-audit-recorder';
import { AdminActivityMetricRuleBindingsController } from './controllers/admin-activity-metric-rule-bindings.controller';
import { AppManagedActivityMetricCandidatesController } from './controllers/app-managed-activity-metric-candidates.controller';
import { ActivityOutcomeQueryService } from './activity-outcome-query.service';
import { ActivityOutcomeAccessService } from './activity-outcome-access.service';
import { ActivityOutcomeAuditRecorder } from './activity-outcome-audit-recorder';
import { ActivityTimeAllocationAccessService } from './activity-time-allocation-access.service';
import { ActivityTimeAllocationAuditRecorder } from './activity-time-allocation-audit-recorder';
import { ActivityTimeAllocationService } from './activity-time-allocation.service';
import { ActivityTimeSettlementAccessService } from './activity-time-settlement-access.service';
import { ActivityTimeCorrectionAccessService } from './activity-time-correction-access.service';
import { AppManagedActivityTimeCorrectionJobsController } from './controllers/app-managed-activity-time-correction-jobs.controller';
import { ActivityTimeCorrectionQueryService } from './activity-time-correction-query.service';
import { ActivityTimeSettlementAuditRecorder } from './activity-time-settlement-audit-recorder';
import { ActivityTimeSettlementQueryService } from './activity-time-settlement-query.service';
import { ActivityTimeSettlementService } from './activity-time-settlement.service';
import { ActivityContributionSettlementService } from './activity-contribution-settlement.service';
import { ActivityContributionSettlementQueryService } from './activity-contribution-settlement-query.service';
import { AppManagedActivityTimeSettlementController } from './controllers/app-managed-activity-time-settlement.controller';
import { AppManagedActivityTimeCorrectionController } from './controllers/app-managed-activity-time-correction.controller';
import { AppManagedActivityOutcomesController } from './controllers/app-managed-activity-outcomes.controller';
import { ActivityMetricAuditRecorder } from './activity-metric-audit-recorder';
import { ActivityMetricDefinitionService } from './activity-metric-definition.service';
import { ActivityMetricSetService } from './activity-metric-set.service';
import { ActivityMetricCatalogueQueryService } from './activity-metric-catalogue-query.service';
import { ActivityMetricSelectionAccess } from './activity-metric-selection-access';
import { ActivityMetricSelectionService } from './activity-metric-selection.service';
import { ActivityMetricSelectionAuditRecorder } from './activity-metric-selection-audit-recorder';
import { ActivityTemplateVersionCommand } from './activity-template-version-command';
import { ActivityTemplateVersionService } from './activity-template-version.service';
import { ActivityTemplateVersionAuditRecorder } from './activity-template-version-audit-recorder';
import { ActivityMetricSelectionQueryService } from './activity-metric-selection-query.service';
import { ActivityTemplateVersionQueryService } from './activity-template-version-query.service';
import { AdminActivityMetricSelectionController } from './controllers/admin-activity-metric-selection.controller';
import { AdminActivityTemplateVersionsController } from './controllers/admin-activity-template-versions.controller';
import { AppManagedActivityMetricsController } from './controllers/app-managed-activity-metrics.controller';
import { AdminActivityTimePolicySelectionController } from './controllers/admin-activity-time-policy-selection.controller';
import { AppManagedActivityTimePolicySelectionController } from './controllers/app-managed-activity-time-policy-selection.controller';
import { ActivityTimePolicySelectionAccess } from './activity-time-policy-selection-access';
import { ActivityTimePolicySelectionAuditRecorder } from './activity-time-policy-selection-audit-recorder';
import { ActivityTimePolicySelectionQueryService } from './activity-time-policy-selection-query.service';
import { ActivityTimePolicyReadinessQueryService } from './activity-time-policy-readiness-query.service';
import { ActivityTimePolicySelectionService } from './activity-time-policy-selection.service';
import { AdminActivityContributionPolicySelectionController } from './controllers/admin-activity-contribution-policy-selection.controller';
import { AppManagedActivityContributionPolicySelectionController } from './controllers/app-managed-activity-contribution-policy-selection.controller';
import { ActivityContributionPolicySelectionAccess } from './activity-contribution-policy-selection-access';
import { ActivityContributionPolicySelectionAuditRecorder } from './activity-contribution-policy-selection-audit-recorder';
import { ActivityContributionPolicySelectionQueryService } from './activity-contribution-policy-selection-query.service';
import { ActivityContributionPolicySelectionService } from './activity-contribution-policy-selection.service';
import { ActivityContributionShadowMappingProofQuery } from './activity-contribution-shadow-mapping-proof.query';
import { ActivityContributionShadowMappingRegistrationService } from './activity-contribution-shadow-mapping-registration.service';
import { AdminActivityMetricDefinitionsController } from './controllers/admin-activity-metric-definitions.controller';
import { AdminActivityMetricSetsController } from './controllers/admin-activity-metric-sets.controller';
import { ActivityDraftAuditRecorder } from './activity-draft-audit-recorder';
import { ActivityDraftService } from './activity-draft.service';
import { ActivityStateMachine } from './activity-state-machine';
import { ActivityParticipationPolicy } from './activity-participation-policy';
import { AppActivitiesService } from './app-activities.service';
import { AppMyActivitiesService } from './app-my-activities.service';
import { AppActivitiesController } from './controllers/app-activities.controller';
import { AdminActivityParticipationController } from './controllers/admin-activity-participation.controller';
import { ActivityParticipationQueryService } from './activity-participation-query.service';
import { AdminActivityPositionsController } from './controllers/admin-activity-positions.controller';
import { ActivityPositionsService } from './activity-positions.service';
import { ActivityPositionAuditRecorder } from './activity-position-audit-recorder';
import { ActivityInitiationPolicy } from './activity-initiation-policy';
import { ActivityPublishReviewStateMachine } from './activity-publish-review-state-machine';
import { ActivityPublishReviewPresenter } from './activity-publish-review-presenter';
import { ActivityPublishReviewAuditRecorder } from './activity-publish-review-audit-recorder';
import { ActivityPublishReviewService } from './activity-publish-review.service';
import { ActivityPublishReviewSubmitService } from './activity-publish-review-submit.service';
import { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';
import { ActivityPublishReviewQueryService } from './activity-publish-review-query.service';
import { MyActivityPublishReviewsService } from './my-activity-publish-reviews.service';
import { ActivityPublishReviewPolicyQueryService } from './activity-publish-review-policy-query.service';
import { AdminActivityPublishReviewsController } from './controllers/admin-activity-publish-reviews.controller';
import { ActivityResponsibilityPolicy } from './activity-responsibility-policy';
import { ActivityResponsibilityGrantProjector } from './activity-responsibility-grant-projector';
import { ActivityResponsibilityAuditRecorder } from './activity-responsibility-audit-recorder';
import { ActivityResponsibilityService } from './activity-responsibility.service';
import { AdminActivityResponsibilitiesController } from './controllers/admin-activity-responsibilities.controller';
import { AppManagedActivitiesService } from './app-managed-activities.service';
import { AppManagedActivitiesController } from './controllers/app-managed-activities.controller';
import { AdminAttendanceSettlementsController } from './controllers/admin-attendance-settlements.controller';
import { AppManagedActivityPositionsController } from './controllers/app-managed-activity-positions.controller';
import { AppManagedActivityResponsibilitiesController } from './controllers/app-managed-activity-responsibilities.controller';
import { AppMyActivityBatchJobsController } from './controllers/app-my-activity-batch-jobs.controller';
import { AppMyActivityBatchJobsService } from './app-my-activity-batch-jobs.service';
import { AppMyParticipationLedgerController } from './controllers/app-my-participation-ledger.controller';
import { AppMyActivityPublishReviewsController } from './controllers/app-my-activity-publish-reviews.controller';
import { AdminMyActivityPublishReviewsController } from './controllers/admin-my-activity-publish-reviews.controller';
import { AdminMemberParticipationLedgerController } from './controllers/admin-member-participation-ledger.controller';
import { ActivityProposalValidator } from './activity-proposal-validator';
import { ActivityProposalApplier } from './activity-proposal-applier';
import { ActivityClosurePolicy } from './activity-closure-policy';
import { ActivityMemberOffboardImpactService } from './activity-member-offboard-impact.service';
import { ActivityInitialDraftConfirmationService } from './activity-initial-draft-confirmation.service';
import { ActivityWorkflowQueryService } from './activity-workflow-query.service';
import { ActivityNotificationProducer } from './activity-notification-producer';
import { ActivityResponsibilityNotificationProducer } from './activity-responsibility-notification-producer';
import { EvidenceSealAuditRecorder } from './evidence-seal-audit-recorder';
import { EvidenceSealService } from './evidence-seal.service';
import { ContributionCalculator } from '../attendances/contribution-calculator';
import { SettlementDraftAuditRecorder } from './settlement-draft-audit-recorder';
import { SettlementDraftService } from './settlement-draft.service';
import { SettlementDraftDispatchService } from './settlement-draft-dispatch.service';
import { SettlementDraftBatchService } from './settlement-draft-batch.service';
import { SettlementNotificationProducer } from './settlement-notification-producer';
import { SettlementReviewAuditRecorder } from './settlement-review-audit-recorder';
import { SettlementReviewService } from './settlement-review.service';
import { SettlementSubmitAuditRecorder } from './settlement-submit-audit-recorder';
import { SettlementSubmitService } from './settlement-submit.service';
import { ACTIVITY_BATCH_AUTO_COMMIT_ENABLED, ActivityBatchWorker } from './activity-batch.worker';
import { LedgerPostingAuditRecorder } from './ledger-posting-audit-recorder';
import { LedgerPostingService } from './ledger-posting.service';
import { ContributionMilestoneRecorder } from './contribution-milestone-recorder';
import { LedgerPreparationService } from './ledger-preparation.service';
import { ParticipationTimeLedgerService } from './participation-time-ledger.service';
import { ParticipationTimeCorrectionService } from './participation-time-correction.service';
import { ParticipationTimeLedgerAccessService } from './participation-time-ledger-access.service';
import { ParticipationTimeLedgerQueryService } from './participation-time-ledger-query.service';
import { ParticipationTimeCorrectionQueryService } from './participation-time-correction-query.service';
import { ActivityTimeCutoverCommand } from './activity-time-cutover-command';
import { ActivityTimeCutoverAuditRecorder } from './activity-time-cutover-audit-recorder';
import { ActivityTimeCutoverService } from './activity-time-cutover.service';
import { ParticipationTimeTruthQueryService } from './participation-time-truth-query.service';
import { ParticipationTimeProofQueryService } from './participation-time-proof-query.service';
import { ParticipationTimeProofPresenter } from './participation-time-proof.presenter';
import { LedgerQueryService } from './ledger-query.service';
import { LedgerReadyBatchCommitter } from './ledger-ready-batch-committer.service';
import { ActivityClosureAuditRecorder } from './activity-closure-audit-recorder';
import { ActivityClosureNotificationProducer } from './activity-closure-notification-producer';
import { ActivityClosureService } from './activity-closure.service';
import { CorrectionApplicationService } from './correction-application.service';
import { CorrectionAuditRecorder } from './correction-audit-recorder';
import { CorrectionTimeAllocationService } from './correction-time-allocation.service';
import { ActivitySettlementHttpService } from './activity-settlement-http.service';
import { AdminSettlementReadService } from './admin-settlement-read.service';
import { SettlementReviewQueryService } from './settlement-review-query.service';
import { SettlementReadAuditRecorder } from './settlement-read-audit-recorder';
import { ActivityLifecycleService } from './activity-lifecycle.service';
// 归档 / 撤销归档(2026-08-25 拍板;§6.6 + AC-004 / AC-064)。
import { ActivityArchivePolicy } from './activity-archive-policy';
import { ActivityArchiveService } from './activity-archive.service';
import { RegistrationFormVersionService } from './registration-form-version.service';
import { QualificationRuleSetVersionService } from './qualification-rule-set-version.service';
import { ActivityPublishReadinessService } from './activity-publish-readiness.service';
import { ActivityCapacityBucketProjector } from './activity-capacity-bucket-projector';
import { ActivityQualificationEvaluatorService } from '../activity-registrations/activity-qualification-evaluator.service';
import { ActivityAllocationModeService } from './activity-allocation-mode.service';
import { AttendanceSegmentProjectorService } from './attendance-segment-projector.service';
import { AttendancesModule } from '../attendances/attendances.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { ActivityCoverService } from './activity-cover.service';
import { ActivityImageSigningService } from './activity-image-signing.service';

// V2 批次 6 PR #4(D6 v1.1 §8 / 第二波第二步):导入 AuditLogsModule 以注入 AuditLogsService,
// activities 写操作(create / update / softDelete / publish / cancel 共 5 处共用 activity.publish)
// 调 log() 替代 auditPlaceholder。
//
// Phase 2 P2-4a(2026-05-20):追加 AppActivitiesController(`/api/app/v1/activities/available`)
// + AppActivitiesService。沿 docs/archive/reviews/app-api-p2-4-activities-review.md §1 接口清单 + §6.1 准入。
// 导入 UsersModule 获取已 exports 的 AppIdentityResolver(沿 §8.4 复用既有基础设施);
// **不**新建 AppActivitiesModule(避免模块爆炸;沿 §1 模块归属决议)。
// 既有 ActivitiesController / ActivitiesService 行为**逐字不变**(沿 §11.4 + 风险表 13.12)。
//
// Phase 2 P2-5a(2026-05-20):追加 AppMyActivitiesService。沿
// docs/archive/reviews/app-api-p2-5-registrations-review.md §6.2 + §6.3.2 + D-P2-5-4:
//   - 物理位置归 src/modules/activities/(语义"我的活动";沿 P2-4 AppActivitiesService
//     同模块隔离范式)
//   - 用于 `/api/app/v1/my/activities` 汇总查询(沿 §11 + §16.B.1 方案 A 两阶段)
//   - exports 供 ActivityRegistrationsModule 内 AppMyRegistrationsService 注入(沿
//     §6.3.1;**不**新建 AppMyActivitiesController,该 endpoint 挂在
//     AppMyRegistrationsController 上)
// 终态 scoped-authz PR12(2026-07-02;冻结稿 §11 PR12+ 逐面迁移第一批):导入 AuthzModule
// 注入 AuthzService —— 5 个写方法判权从 rbac.can 切 authz.can/explain(update/delete/publish/cancel
// 带 {type:'activity', id} ref;create 仍 no-ref)。authz 是叶子模块,不成环。
@Module({
  // 统一通知 S4/L2-L3:活动发布/变更/取消/审核结果及责任委托/移交都在主业务
  // transaction 内 enqueue durable intent；独立 worker 仅在 commit 后执行 Effect。
  imports: [
    HumanCorrectionExecutionModule,
    // 活动 v1.1 cutover gate(合同 §16.2 单轨):两个模块 import 同一个模块 ⇒ 同一个闸实例。
    ActivityWorkflowModule,
    DatabaseModule,
    AuditLogsModule,
    PermissionsModule,
    AuthModule,
    AuthzModule,
    DictionariesModule,
    UsersModule,
    InsurancesModule,
    CertificatesModule,
    MemberProfilesModule,
    NotificationsModule,
    OrganizationsModule,
    ContributionRulesModule,
    ActivityFeedbacksModule,
    // P2-14 刀 A:封面 / 图集改附件制 —— 归属校验、存储边界锁与签 URL 全部复用
    // attachments 模块的既有实现(与内容模块同一份),本模块不另写一套。
    AttachmentsModule,
    // B6 的 durable bulk worker 只能复用 Attendances 的统一 PunchCommand；双向模块关系
    // 由 forwardRef 显式声明，避免在 Activities 侧复制考勤写链。
    forwardRef(() => AttendancesModule),
  ],
  controllers: [
    AdminActivityRegistrationFormController,
    AppActivityAuthoringOptionsController,
    AppManagedActivityImagesController,
    AppActivityPlacePresetsController,
    AdminActivityPlacePresetsController,
    AppManagedActivityTimeSettlementController,
    AppManagedActivityTimeCorrectionController,
    AppManagedActivityTimeCorrectionJobsController,
    AppManagedActivityOutcomesController,
    AppManagedActivityOutcomeFinalizationsController,
    AdminActivityMetricRuleBindingsController,
    AppManagedActivityMetricCandidatesController,
    AppManagedActivityMetricsController,
    AppManagedActivityTimePolicySelectionController,
    AppManagedActivityContributionPolicySelectionController,
    AdminActivityMetricSelectionController,
    AdminActivityTimePolicySelectionController,
    AdminActivityContributionPolicySelectionController,
    AdminActivityTemplateVersionsController,
    AppManagedActivityControlPlaneController,
    AppManagedActivityCreationController,
    AdminSimpleActivitiesController,
    ActivitiesController,
    AppActivitiesController,
    AdminActivityParticipationController,
    AdminActivityPositionsController,
    AdminActivityPublishReviewsController,
    AdminActivityResponsibilitiesController,
    AdminActivityMetricDefinitionsController,
    AdminActivityTimePoliciesController,
    SystemContributionPoliciesController,
    AdminActivityMetricSetsController,
    AppManagedActivitiesController,
    AdminAttendanceSettlementsController,
    AppManagedActivityPositionsController,
    AppManagedActivityResponsibilitiesController,
    AppMyActivityBatchJobsController,
    AppMyParticipationLedgerController,
    AppMyActivityPublishReviewsController,
    AdminMyActivityPublishReviewsController,
    AdminMemberParticipationLedgerController,
  ],
  providers: [
    ActivityOutcomeService,
    ActivityOutcomeFinalizationService,
    ActivityOutcomeFinalizationAuditRecorder,
    ActivityOutcomeConfirmedQueryService,
    ActivityEndingWorkbenchQueryService,
    ActivityOutcomeReportQueryService,
    ActivityMetricCandidateService,
    ActivityMetricCandidateQueryService,
    ActivityMetricCandidateSourceQuery,
    ActivityMetricCandidateAuditRecorder,
    ActivityMetricRuleBindingService,
    ActivityMetricRuleBindingAuditRecorder,
    ActivityOutcomeQueryService,
    ActivityOutcomeAccessService,
    ActivityOutcomeAuditRecorder,
    ActivityTimeAllocationAccessService,
    ActivityTimeAllocationAuditRecorder,
    ActivityTimeAllocationService,
    ActivityTimeSettlementAccessService,
    ActivityTimeCorrectionAccessService,
    HumanCorrectionItemAuthority,
    ...humanCorrectionHttpProviders,
    ActivityTimeCorrectionQueryService,
    ActivityTimeSettlementAuditRecorder,
    ActivityTimeSettlementQueryService,
    ActivityTimeSettlementService,
    ActivityContributionSettlementService,
    ActivityContributionSettlementQueryService,
    ActivityControlPlaneGate,
    ActivityCreationService,
    ActivitySimpleDraftService,
    ActivityPlacePresetsService,
    ActivityCreationQuick,
    ActivityCreationProfessional,
    ActivityCreationEmergency,
    ActivitiesService,
    AppMyActivityBatchJobsService,
    ActivityAccessService,
    ActivityCoverService,
    ActivityImageSigningService,
    ActivityStatusCommandService,
    ActivityWriteService,
    ActivityFromTemplateService,
    ActivityAuditRecorder,
    ActivitySeriesAuditRecorder,
    ActivitySeriesService,
    ActivityMetricCommand,
    ActivityTimePolicyCommand,
    ActivityTimePolicyService,
    ActivityTimePolicyCatalogueQueryService,
    ActivityTimePolicyAuditRecorder,
    ActivityContributionPolicyCommand,
    ActivityContributionPolicyService,
    ActivityContributionPolicyCatalogueQueryService,
    ActivityContributionPolicyAuditRecorder,
    ActivityContributionRuleConversionService,
    ActivityContributionRuleConversionAuditRecorder,
    ActivityTimePolicySelectionAccess,
    ActivityTimePolicySelectionAuditRecorder,
    ActivityTimePolicySelectionService,
    ActivityTimePolicySelectionQueryService,
    ActivityTimePolicyReadinessQueryService,
    ActivityContributionPolicySelectionAccess,
    ActivityContributionPolicySelectionAuditRecorder,
    ActivityContributionPolicySelectionService,
    ActivityContributionPolicySelectionQueryService,
    ActivityContributionShadowMappingProofQuery,
    ActivityContributionShadowMappingRegistrationService,
    ActivityMetricAuditRecorder,
    ActivityMetricDefinitionService,
    ActivityMetricSetService,
    ActivityMetricCatalogueQueryService,
    ActivityMetricSelectionAccess,
    ActivityMetricSelectionService,
    ActivityMetricSelectionAuditRecorder,
    ActivityTemplateVersionCommand,
    ActivityTemplateVersionService,
    ActivityTemplateVersionAuditRecorder,
    ActivityMetricSelectionQueryService,
    ActivityTemplateVersionQueryService,
    ActivityDraftAuditRecorder,
    ActivityDraftService,
    ActivityNotificationProducer,
    ActivityResponsibilityNotificationProducer,
    ActivityStateMachine,
    ActivityParticipationPolicy,
    ActivityParticipationQueryService,
    AppActivitiesService,
    AppMyActivitiesService,
    ActivityPositionsService,
    ActivityPositionAuditRecorder,
    ActivityInitiationPolicy,
    ActivityPublishReviewStateMachine,
    ActivityPublishReviewPresenter,
    ActivityPublishReviewAuditRecorder,
    ActivityPublishProposalV2Service,
    ActivityAllocationModeService,
    // 第 5 批只能经此公开 façade 复用已冻结的服务段投影；Attendances 不得深引 projector。
    AttendanceSegmentProjectorService,
    ActivityCapacityBucketProjector,
    ActivityQualificationEvaluatorService,
    RegistrationFormVersionService,
    QualificationRuleSetVersionService,
    // B4 是内部只读、gate-off 的就绪评估基础；不 export、不接入既有发布审核或 controller。
    ActivityPublishReadinessService,
    ActivityProposalValidator,
    ActivityProposalApplier,
    ActivityClosurePolicy,
    ActivityMemberOffboardImpactService,
    ActivityInitialDraftConfirmationService,
    ActivityWorkflowQueryService,
    ActivityPublishReviewService,
    ActivityPublishReviewSubmitService,
    ActivityPublishReviewQueryService,
    MyActivityPublishReviewsService,
    ActivityPublishReviewPolicyQueryService,
    ActivityResponsibilityPolicy,
    ActivityResponsibilityGrantProjector,
    ActivityResponsibilityAuditRecorder,
    ActivityResponsibilityService,
    AppManagedActivitiesService,
    ActivityLifecycleService,
    ActivityArchivePolicy,
    ActivityArchiveService,
    ActivitySettlementHttpService,
    AdminSettlementReadService,
    SettlementReviewQueryService,
    SettlementReadAuditRecorder,
    // 活动改造 v1.1 第 2 批第一刀(合同 §5.8):证据封场。
    // 本刀零端点 —— 消费方是第 2 批第二刀(结算草稿 / 提交),故先 provider + export。
    EvidenceSealAuditRecorder,
    EvidenceSealService,
    // 活动改造 v1.1 第 2 批第二刀(合同 §5.9):结算草稿生成 + 服务段重建。
    // 本刀同样零端点 —— 消费方是第三刀(提交不可变版本)。
    //
    // 仅草稿预填使用。无需反向导入 AttendancesModule。
    ContributionCalculator,
    SettlementDraftAuditRecorder,
    SettlementDraftService,
    SettlementDraftDispatchService,
    SettlementDraftBatchService,
    // 活动改造 v1.1 第 2 批第三刀(合同 §5.10):提交不可变 SettlementVersion。
    // 同样零端点 —— 消费方是第四刀(一审/终审)。
    SettlementNotificationProducer,
    SettlementSubmitAuditRecorder,
    SettlementSubmitService,
    // 活动改造 v1.1 第 2 批第四刀(合同 §5.11):一审 / 终审。
    // 同样零端点 —— 消费方是第 2 批收尾那一刀(整条结算流程的对外入口)。
    SettlementReviewAuditRecorder,
    SettlementReviewService,
    // 活动改造 v1.1 第 2 批第五刀(合同 §5.12 + §5.13):账本分块准备 + 短事务统一生效。
    //
    // 🔴 本刀语义像钱:`LedgerPostingService.commitBatch` 成功的那一刻,
    //    `ParticipationLedgerEntry` 就是队员贡献值真值。
    //
    // `ActivityBatchWorker` 的 daemon 只由两个既有 worker 专用 module 启动；HTTP app
    // 保留 provider 只供显式 service/e2e 调用,不自启动。全仓仍零新增 cron、Redis、
    // 外部 queue 或新进程。
    LedgerPreparationService,
    ParticipationTimeLedgerService,
    ParticipationTimeCorrectionService,
    ParticipationTimeLedgerAccessService,
    ParticipationTimeLedgerQueryService,
    ParticipationTimeCorrectionQueryService,
    ActivityTimeCutoverCommand,
    ActivityTimeCutoverAuditRecorder,
    ActivityTimeCutoverService,
    ParticipationTimeTruthQueryService,
    ParticipationTimeProofQueryService,
    ParticipationTimeProofPresenter,
    LedgerReadyBatchCommitter,
    // HTTP application context 不启动 worker daemon；保留显式 drain 的第五刀测试探针为
    // prepare-only。两个真实 worker process 的专用 module 把本 token 置 true。
    { provide: ACTIVITY_BATCH_AUTO_COMMIT_ENABLED, useValue: false },
    ActivityBatchWorker,
    LedgerPostingAuditRecorder,
    LedgerPostingService,
    ContributionMilestoneRecorder,
    LedgerQueryService,
    // 活动改造 v1.1 第 2 批第六刀(合同 §5.15 + §3.26):机器关账。
    //
    // 🔴 关账的唯一依据是机器检查通过后写入的 ActivitySettlementClosureRevision。
    // ⚠️ ActivityClosurePolicy 读取 currentClosureRevision 判断关账，负责人声明不能替代该记录。
    ActivityClosureAuditRecorder,
    ActivityClosureNotificationProducer,
    ActivityClosureService,
    // 活动改造 v1.1 第 2 批第七刀(合同 §5.14 + §3.25):更正应用。
    // 🔴 **全仓唯一能改动"已生效账本"的通路**,语义像钱:它成功的那一刻,
    //    队员账上的贡献值就换了一份真值。
    // ⭐ 复用而非另写:生效走第五刀 `LedgerPostingService.commitBatchWithin`
    //    (member lock / day-state CAS / 日合计 0..3 / 零部分生效),
    //    重新关账走第六刀 `ActivityClosureService` —— 本刀两者都只调用,不复制。
    // 同样零端点 / 零 DTO / 零权限码 —— 消费方是第 ⑧ 刀。
    CorrectionAuditRecorder,
    CorrectionTimeAllocationService,
    CorrectionApplicationService,
  ],
  exports: [
    ActivitiesService,
    // E3-2 callers use activity-owned mapping reads, never cross-domain table access.
    ActivityContributionShadowMappingProofQuery,
    ActivityContributionShadowMappingRegistrationService,
    // 跨模块读侧(activity-registrations / attendances 的 App 列表)也要按 coverImageKey
    // 现签活动封面 —— 导出签名层,而不是让它们各自去调 AttachmentsService。
    ActivityImageSigningService,
    EvidenceSealService,
    SettlementDraftService,
    SettlementDraftDispatchService,
    SettlementSubmitService,
    SettlementReviewService,
    LedgerPreparationService,
    ActivityBatchWorker,
    LedgerPostingService,
    LedgerQueryService,
    // D8-2 official consumers in attendances/meta reuse the one receipt-aware truth selector.
    ParticipationTimeTruthQueryService,
    ActivityClosureService,
    CorrectionApplicationService,
    AppMyActivitiesService,
    ActivityParticipationPolicy,
    ActivityPublishReviewService,
    ActivityResponsibilityPolicy,
    ActivityResponsibilityService,
    AppManagedActivitiesService,
    ActivityWorkflowQueryService,
    ActivityMemberOffboardImpactService,
    ActivityQualificationEvaluatorService,
    AttendanceSegmentProjectorService,
  ],
})
export class ActivitiesModule {}
