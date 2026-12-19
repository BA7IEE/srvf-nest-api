import { Injectable } from '@nestjs/common';

import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { LedgerPostingService, type LedgerCommitResult } from './ledger-posting.service';

/**
 * `ready` 批次的自动提交入口。
 *
 * 这里只负责解析责任人并调用第五刀的统一生效协议。baseline、日上限与锁槽预算
 * 仍全部由 `LedgerPostingService.commitBatch` 执行，本服务不复制任何一条判定。
 */
@Injectable()
export class LedgerReadyBatchCommitter {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: LedgerPostingService,
  ) {}

  async commitReadyBatch(postingBatchId: string): Promise<LedgerCommitResult> {
    const actor = await this.readOriginalApprover(postingBatchId);
    return this.posting.commitBatch(
      { postingBatchId, operationKey: `ledger-auto-commit:${postingBatchId}` },
      actor,
      this.auditMeta(postingBatchId),
    );
  }

  async returnTerminalOrdinaryBatch(jobId: string, activityId: string): Promise<void> {
    await this.posting.returnTerminalOrdinaryBatch(jobId, activityId);
  }

  async reprepareAfterBaselineDrift(input: {
    postingBatchId: string;
    jobId: string;
    leaseOwner: string;
    leaseGeneration: number;
    maxReplacements: number;
  }): Promise<boolean> {
    const actor = await this.readOriginalApprover(input.postingBatchId);
    return this.posting.reprepareAfterBaselineDrift(
      input,
      actor,
      this.auditMeta(input.postingBatchId),
    );
  }

  private auditMeta(postingBatchId: string) {
    return {
      requestId: `activity-batch-worker:${postingBatchId}`,
      ip: null,
      ua: 'activity-batch-worker',
    };
  }

  private async readOriginalApprover(postingBatchId: string) {
    const batch = await this.prisma.ledgerPostingBatch.findUnique({
      where: { id: postingBatchId },
      select: { settlementVersionId: true },
    });
    if (batch === null) throw new BizException(BizCode.LEDGER_COMMIT_BATCH_STATUS_INVALID);
    const correction = await this.prisma.correctionApplication.findFirst({
      where: {
        newPostingBatchId: postingBatchId,
        correctionRequest: {
          OR: [
            { requestedChangeJson: { path: ['schemaVersion'], equals: 2 } },
            { requestedChangeJson: { path: ['schemaVersion'], equals: 3 } },
          ],
        },
      },
      select: { id: true },
    });
    if (correction) throw new BizException(BizCode.ACTIVITY_TIME_LEDGER_CORRECTION_UNAVAILABLE);

    const decision = await this.prisma.settlementReviewAction.findFirst({
      where: {
        settlementVersionId: batch.settlementVersionId,
        stageCode: 'final',
        actionCode: 'approve',
      },
      select: {
        actor: {
          select: {
            id: true,
            username: true,
            role: true,
            status: true,
            memberId: true,
          },
        },
      },
      orderBy: [{ actedAt: 'desc' }, { id: 'desc' }],
    });
    if (decision === null) {
      throw new BizException(BizCode.LEDGER_COMMIT_FINAL_APPROVER_MISSING);
    }

    return decision.actor;
  }
}
