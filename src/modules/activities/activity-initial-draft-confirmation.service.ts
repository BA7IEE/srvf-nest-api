import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizException } from '../../common/exceptions/biz.exception';
import { extractAttachmentPlaceholderIds } from '../content/content.constants';
import { QualificationRuleSetVersionService } from './qualification-rule-set-version.service';
import { ActivityDraftService } from './activity-draft.service';
import { ActivityPublishProposalV2Service } from './activity-publish-proposal-v2.service';
import { RegistrationFormVersionService } from './registration-form-version.service';
import type {
  AppInitialDraftConfirmationDto,
  AppManagedActivityProjectionDto,
} from './dto/app/app-managed-activity.dto';

@Injectable()
export class ActivityInitialDraftConfirmationService {
  constructor(
    private readonly drafts: ActivityDraftService,
    private readonly qualifications: QualificationRuleSetVersionService,
    private readonly forms: RegistrationFormVersionService,
    private readonly proposals: ActivityPublishProposalV2Service,
  ) {}

  // Only called after the detail query establishes the live initiator in this snapshot.
  async read(
    tx: Prisma.TransactionClient,
    activityId: string,
    actor: CurrentUserPayload,
  ): Promise<AppInitialDraftConfirmationDto | undefined> {
    try {
      const structure = await this.drafts.confirmationStructure(tx, activityId);
      const registrationForm = await this.forms.draftForConfirmation(tx, activityId);
      const qualificationRules = await this.qualifications.draftForConfirmation(tx, activityId);
      const proposal = await this.proposals.initialDraftForConfirmation(tx, activityId, actor);
      return { ...structure, registrationForm, qualificationRules, ...proposal };
    } catch (error) {
      // An unfinished selection must not make the draft unreadable or prevent editing.
      if (error instanceof BizException) return undefined;
      throw error;
    }
  }
}

export function hasCompleteDraftImages(
  row: {
    coverAttachmentId: string | null;
    coverImageKey: string | null;
    galleryAttachmentIds: string[];
    galleryImageKeys: string[];
  },
  projection: AppManagedActivityProjectionDto,
): boolean {
  if (
    Boolean(row.coverAttachmentId) !== Boolean(row.coverImageKey) ||
    Boolean(row.coverImageKey) !== Boolean(projection.coverImageUrl) ||
    row.galleryAttachmentIds.length !== row.galleryImageKeys.length ||
    row.galleryImageKeys.length !== projection.galleryImageUrls?.length
  )
    return false;
  if (!projection.content) return true;
  return (
    typeof projection.content.body === 'string' &&
    extractAttachmentPlaceholderIds(projection.content.body).every((id) =>
      Boolean(projection.contentImageUrls?.[id]),
    )
  );
}
