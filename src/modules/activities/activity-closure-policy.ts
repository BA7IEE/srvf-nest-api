import { Injectable } from '@nestjs/common';
import type { AppManagedActivityClosureDto } from './dto/app/app-managed-activity.dto';

export type ActivityClosureInput = {
  statusCode: string;
  endAt: Date;
  currentClosureRevision: number | null;
  latestPublishReviewStatus: string | null;
};

export type ActivityClosureDecision = Pick<AppManagedActivityClosureDto, 'status' | 'nextAction'>;

@Injectable()
export class ActivityClosurePolicy {
  decide(input: ActivityClosureInput, now: Date = new Date()): ActivityClosureDecision {
    if (input.statusCode === 'draft') {
      return input.latestPublishReviewStatus === 'pending'
        ? { status: 'publish-review-pending', nextAction: '等待发布审核' }
        : { status: 'draft', nextAction: '提交发布审核' };
    }

    if (input.statusCode === 'cancelled') {
      return { status: 'cancelled', nextAction: null };
    }

    if (input.statusCode === 'archived') {
      return { status: 'archived', nextAction: null };
    }

    if (input.currentClosureRevision != null) {
      return { status: 'closed', nextAction: null };
    }

    return {
      status: 'published',
      nextAction: input.endAt.getTime() < now.getTime() ? '处理活动结算' : null,
    };
  }
}
