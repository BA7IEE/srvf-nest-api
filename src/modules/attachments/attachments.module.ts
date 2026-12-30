import { Module } from '@nestjs/common';
import { StorageModule } from '../storage/storage.module';
import { DatabaseModule } from '../../database/database.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthzModule } from '../authz/authz.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AttachmentAuditRecorder } from './attachment-audit-recorder';
import { AttachmentContentValidator } from './attachment-content-validator';
import { AttachmentManualAttestService } from './attachment-manual-attest.service';
import { AttachmentManualIntakeService } from './attachment-manual-intake.service';
import { AttachmentManualRelocateService } from './attachment-manual-relocate.service';
import { AttachmentReconciliationService } from './attachment-reconciliation.service';
import { AttachmentUploadService } from './attachment-upload.service';
import { AttachmentStorageOrchestrator } from './attachment-storage-orchestrator';
import { AttachmentsController } from './attachments.controller';
import { AttachmentAccessService } from './attachment-access.service';
import { AttachmentContentUploadConfirmService } from './attachment-content-upload-confirm.service';
import { AttachmentImportPreviewUploadService } from './attachment-import-preview-upload.service';
import { AttachmentImageNormalizer } from './attachment-image-normalizer';
import { AttachmentRegistrationUploadService } from './attachment-registration-upload.service';
import { AttachmentVisualIdentityUploadService } from './attachment-visual-identity-upload.service';
import { AttachmentWriteService } from './attachment-write.service';
import { AttachmentsService } from './attachments.service';
import { ActivityMarkdownImageCopyService } from './activity-markdown-image-copy.service';

// V2.x C-7 attachments 实施 PR #6b / #6c + PR #90:attachments 主模块声明。
//
// **依赖**:
// - DatabaseModule:PrismaService(主表 + 配置三表查询 + 业务表 ownerId 校验)
// - PermissionsModule:RbacService(Service 层 rbac.can();PermissionsModule export RbacService)
// - AuditLogsModule:Attachment create/delete 的业务终态与 audit 同事务提交
// - StorageModule:durable object/operation ledger + pinned provider locator；Provider effect 永远在
//   已提交 intent 之后，download 先 HEAD，delete 仅在 HEAD absent 后提交业务终态
//
// Route B Phase 4e(2026-06-01):`AttachmentsMeLegacyController`(`GET /api/v2/attachments/me/uploaded`)
// 已删除(无生产消费者,未建 app/v1 替代;`listMyUploaded` service 保留为未来 app/v1/my/attachments
// building block)。沿 docs/archive/api-surface-migration-plan.md §3.3 / §6 Phase 4。`AttachmentsController`
// 已收为 `@Controller('admin/v1/attachments')`,无前缀共享、无注册顺序约束。
@Module({
  imports: [DatabaseModule, PermissionsModule, AuthzModule, AuditLogsModule, StorageModule],
  controllers: [AttachmentsController],
  providers: [
    AttachmentAccessService,
    AttachmentContentUploadConfirmService,
    AttachmentImportPreviewUploadService,
    AttachmentRegistrationUploadService,
    // issue #1055 T2:视觉身份可信 facade + 其依赖的图片规范化层。
    AttachmentVisualIdentityUploadService,
    AttachmentImageNormalizer,
    AttachmentWriteService,
    AttachmentsService,
    AttachmentAuditRecorder,
    AttachmentContentValidator,
    AttachmentManualRelocateService,
    AttachmentManualAttestService,
    AttachmentManualIntakeService,
    AttachmentReconciliationService,
    AttachmentUploadService,
    AttachmentStorageOrchestrator,
    ActivityMarkdownImageCopyService,
  ],
  // CMS 内容模块(2026-06-21,评审稿 §5.2):导出 AttachmentsService 供 content 模块复用
  // 上传/确认/删(写路径 rbac.can)+ listOwnerAttachmentsTrusted / resolveSignedUrlTrusted(可信只读)。
  // issue #1055 T2:视觉身份 facade 导出给 users(T3 账号头像)与 members(T4 队员标准照)——
  // 这两个 owner type 在通用端点上恒 fail-closed,本 facade 是它们唯一的入口。
  exports: [
    AttachmentsService,
    AttachmentContentValidator,
    AttachmentVisualIdentityUploadService,
    ActivityMarkdownImageCopyService,
  ],
})
export class AttachmentsModule {}
