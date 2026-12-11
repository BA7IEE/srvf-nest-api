import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import appConfig from '../../config/app.config';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { STORAGE_UNBOUND_GRACE_MS } from '../storage/storage-consistency.types';
import { StorageSettingsService } from '../storage/storage-settings.service';
import type { HeadObjectResult } from '../storage/storage.types';
import { AttachmentAccessService } from './attachment-access.service';
import { AttachmentStorageOrchestrator } from './attachment-storage-orchestrator';
import type { FinalizeAttachmentStorageUploadInput } from './attachment-storage.types';

export interface PreparedActivityMarkdownImage {
  sourceImageId: string;
  input: Omit<FinalizeAttachmentStorageUploadInput, 'auditMeta'>;
  head: HeadObjectResult;
}

@Injectable()
export class ActivityMarkdownImageCopyService {
  constructor(
    private readonly access: AttachmentAccessService,
    private readonly storage: AttachmentStorageOrchestrator,
    private readonly settings: StorageSettingsService,
    @Inject(appConfig.KEY) private readonly cfg: ConfigType<typeof appConfig>,
  ) {}

  async prepare(
    sourceActivityId: string,
    targetActivityId: string,
    imageIds: readonly string[],
    user: CurrentUserPayload,
  ): Promise<PreparedActivityMarkdownImage[]> {
    const { ownerTable } = await this.access.assertOwnerTypeAllowed('activity');
    if (ownerTable !== 'activity') throw new BizException(BizCode.ATTACHMENT_OWNER_TYPE_INVALID);
    const envPrefix = (await this.settings.getActiveSettings())?.envPrefix ?? this.cfg.env;
    const images: PreparedActivityMarkdownImage[] = [];
    for (const sourceImageId of imageIds) {
      // Keep one bounded image in memory at a time. The provider locator comes from the source ledger.
      const { image, body } = await this.storage.readActivityMarkdownCloneImageOutsideTransaction(
        sourceActivityId,
        sourceImageId,
        async ({ mime, size }) => {
          await this.access.assertMimeAllowed('activity', mime);
          await this.access.assertSizeAllowed('activity', size);
        },
      );
      this.storage.validateUploadBufferOutsideTransaction(image.mime, body);
      const identity = {
        key: this.access.generateAttachmentKey(envPrefix, image.mime),
        ownerType: 'activity',
        ownerId: targetActivityId,
        originalName: image.originalName,
        mime: image.mime,
        size: image.size,
        uploadedByUserId: user.id,
      };
      const prepared = await this.storage.prepareUpload(
        identity,
        'attachment_legacy',
        new Date(Date.now() + STORAGE_UNBOUND_GRACE_MS),
      );
      const head = await this.storage.putUploadObjectAtAndVerifyOutsideTransaction(
        identity,
        'attachment_legacy',
        prepared.locator,
        body,
      );
      images.push({
        sourceImageId,
        head,
        input: {
          identity,
          requestHash: prepared.requestHash,
          data: {
            key: identity.key,
            ownerType: identity.ownerType,
            ownerId: identity.ownerId,
            originalName: identity.originalName,
            mime: identity.mime,
            size: identity.size,
            uploadedBy: user.id,
            originalUploaderName: user.username,
            description: image.description,
            accessLevel: image.accessLevel,
            tags: image.tags,
            expireAt: image.expireAt,
            checksum: createHash('sha256').update(body).digest('hex'),
            etag: head.etag ?? null,
          },
          auditKind: 'legacy',
          actorRoleSnap: user.role,
          scope: null,
          ownerTable,
        },
      });
    }
    return images;
  }

  async finalize(
    tx: Prisma.TransactionClient,
    images: readonly PreparedActivityMarkdownImage[],
    auditMeta: AuditMeta,
  ): Promise<ReadonlyMap<string, string>> {
    const replacements = new Map<string, string>();
    for (const { sourceImageId, input, head } of images) {
      const created = await this.storage.finalizeUploadInTransaction(
        tx,
        { ...input, auditMeta },
        head,
      );
      replacements.set(sourceImageId, `attachment:${created.id}`);
    }
    return replacements;
  }
}
