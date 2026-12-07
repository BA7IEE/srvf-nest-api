import { forwardRef, Module } from '@nestjs/common';
import { ActivityWorkflowModule } from '../../common/activity-workflow/activity-workflow.module';
import { DatabaseModule } from '../../database/database.module';
import { AuthzModule } from '../authz/authz.module';
import { ActivitiesModule } from '../activities/activities.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AttachmentsModule } from '../attachments/attachments.module';
import { UsersModule } from '../users/users.module';
import { AdminActivityCheckInsService } from './admin-activity-check-ins.service';
import { ActivityCheckInQueryService } from './activity-check-in-query.service';
import { AppManagedActivityAttendancesService } from './app-managed-activity-attendances.service';
import { ActivityCheckInFieldPolicy } from './activity-check-in-field-policy';
import { ActivityCheckInPresenter } from './activity-check-in-presenter';
import { AttendanceAccessService } from './attendance-access.service';
import { ContributionShadowEvidenceService } from './contribution-shadow-evidence.service';
import { ContributionShadowEvidenceQueryService } from './contribution-shadow-evidence.query.service';
import { ContributionShadowEvidencePresenter } from './contribution-shadow-evidence.presenter';
import { ContributionShadowEvidenceAuditRecorder } from './contribution-shadow-evidence.audit-recorder';
import { SystemContributionShadowEvidenceController } from './controllers/system-contribution-shadow-evidence.controller';
import { AdminActivityCheckInsController } from './controllers/admin-activity-check-ins.controller';
import { AdminMemberAttendanceController } from './controllers/admin-member-attendance.controller';
import { AppMyParticipationSummaryController } from './controllers/app-my-participation-summary.controller';
import { AppManagedActivityAttendancesController } from './controllers/app-managed-activity-attendances.controller';
import { ParticipationSummaryQueryService } from './participation-summary-query.service';
import { AttendancePunchAuditRecorder } from './attendance-punch-audit-recorder';
import { AttendancePunchCommandService } from './attendance-punch-command.service';
import { AttendancePunchReviewService } from './attendance-punch-review.service';
import { AttendancePunchAccessService } from './attendance-punch-access.service';
import { AttendancePunchLocationPolicy } from './attendance-punch-location-policy';
import { AttendancePunchPresenter } from './attendance-punch-presenter';
import { AttendancePunchSegmentRevisionService } from './attendance-punch-segment-revision.service';
import { AttendanceQrCredentialService } from './attendance-qr-credential.service';
import { AttendanceQrPresenter } from './attendance-qr-presenter';
import { AttendanceMemberCredentialService } from './attendance-member-credential.service';
import { AttendanceOfflinePackageTokenService } from './attendance-offline-package-token';
import { AttendanceOfflinePackageService } from './attendance-offline-package.service';
import { AttendanceOfflinePackageAccessService } from './attendance-offline-package-access.service';
import { AttendanceOfflineReviewService } from './attendance-offline-review.service';
import { AttendanceOnsiteBatchJobService } from './attendance-onsite-batch-job.service';
import { AttendanceImportAttachmentService } from './attendance-import-attachment.service';
import { AttendanceImportPreviewService } from './attendance-import-preview.service';
import { AttendanceMetricSourceQueryService } from './attendance-metric-source-query.service';
import { AttendanceCorrectionWriteService } from './attendance-correction-write.service';
import { ParticipationSegmentFacade } from './participation-segment.facade';
import {
  AppActivityPunchesController,
  AppTerminatedCheckoutController,
} from './controllers/app-activity-punches.controller';
import { AppAttendanceQrReferenceController } from './controllers/app-attendance-qr-reference.controller';
import { AppManagedActivityAttendanceQrController } from './controllers/app-managed-activity-attendance-qr.controller';
import { AppManagedActivityOnsitePunchesController } from './controllers/app-managed-activity-onsite-punches.controller';
import { AppManagedPunchReviewController } from './controllers/app-managed-punch-review.controller';
import { AppManagedActivityOnsiteOperationsController } from './controllers/app-managed-activity-onsite-operations.controller';
import { AppMyAttendanceMemberCredentialController } from './controllers/app-my-attendance-member-credential.controller';

@Module({
  imports: [
    // 活动 v1.1 cutover gate(合同 §16.2 单轨):两个模块 import 同一个模块 ⇒ 同一个闸实例。
    ActivityWorkflowModule,
    DatabaseModule,
    AuditLogsModule,
    PermissionsModule,
    AuthzModule,
    forwardRef(() => ActivitiesModule),
    UsersModule,
    AttachmentsModule,
  ],
  controllers: [
    SystemContributionShadowEvidenceController,
    AdminActivityCheckInsController,
    AdminMemberAttendanceController,
    AppMyParticipationSummaryController,
    AppManagedActivityAttendancesController,
    AppActivityPunchesController,
    AppAttendanceQrReferenceController,
    AppTerminatedCheckoutController,
    AppManagedActivityAttendanceQrController,
    AppManagedActivityOnsitePunchesController,
    AppManagedPunchReviewController,
    AppManagedActivityOnsiteOperationsController,
    AppMyAttendanceMemberCredentialController,
  ],
  providers: [
    ContributionShadowEvidenceService,
    ContributionShadowEvidenceQueryService,
    ContributionShadowEvidencePresenter,
    ContributionShadowEvidenceAuditRecorder,
    AttendanceMetricSourceQueryService,
    AttendanceCorrectionWriteService,
    ParticipationSegmentFacade,
    AttendanceAccessService,
    AdminActivityCheckInsService,
    ActivityCheckInQueryService,
    AppManagedActivityAttendancesService,
    ActivityCheckInFieldPolicy,
    ActivityCheckInPresenter,
    ParticipationSummaryQueryService,
    AttendanceQrCredentialService,
    AttendanceQrPresenter,
    AttendanceMemberCredentialService,
    AttendanceOfflinePackageTokenService,
    AttendanceOfflinePackageService,
    AttendanceOfflinePackageAccessService,
    AttendanceOfflineReviewService,
    AttendanceOnsiteBatchJobService,
    AttendanceImportAttachmentService,
    AttendanceImportPreviewService,
    AttendancePunchCommandService,
    AttendancePunchReviewService,
    AttendancePunchAccessService,
    AttendancePunchLocationPolicy,
    AttendancePunchPresenter,
    AttendancePunchSegmentRevisionService,
    AttendancePunchAuditRecorder,
  ],
  exports: [
    AttendanceOnsiteBatchJobService,
    AttendanceImportPreviewService,
    AttendanceMetricSourceQueryService,
    AttendanceCorrectionWriteService,
    ParticipationSegmentFacade,
  ],
})
export class AttendancesModule {}
