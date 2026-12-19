import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { StorageObjectLedgerService } from '../storage/storage-object-ledger.service';
import {
  STORAGE_OPERATION_CLAIM_BATCH,
  type StorageOperationKind,
} from '../storage/storage-consistency.types';
import { AttachmentStorageOrchestrator } from './attachment-storage-orchestrator';

export interface StorageConsistencyDrainOptions {
  objectKey?: string;
  kind?: StorageOperationKind;
  manualOnly?: boolean;
  limit?: number;
  runReconcile?: boolean;
}

export interface StorageConsistencyDrainResult {
  backfilled: number;
  claimed: number;
  succeeded: number;
  pending: number;
  dead: number;
}

@Injectable()
export class StorageConsistencyWorker implements OnApplicationShutdown {
  private readonly logger = new Logger(StorageConsistencyWorker.name);
  private readonly workerId = `storage-consistency:${process.pid}:${randomUUID()}`;
  private stopping = false;
  private nextReconcileAt = 0;

  constructor(
    private readonly ledger: StorageObjectLedgerService,
    private readonly orchestrator: AttachmentStorageOrchestrator,
  ) {}

  onApplicationShutdown(): void {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log('storage consistency worker started');
    let retryDelayMs = 500;
    while (!this.stopping) {
      const now = Date.now();
      const runReconcile = now >= this.nextReconcileAt;
      try {
        const result = await this.drainOnce({ runReconcile });
        if (runReconcile) this.nextReconcileAt = now + 30_000;
        retryDelayMs = 500;
        if (result.claimed === 0 && !this.stopping) await delay(500);
      } catch (error) {
        const kind = error instanceof Error ? error.name : 'UnknownError';
        this.logger.warn(`storage consistency drain failed error=${kind}`);
        if (!this.stopping) await delay(retryDelayMs);
        retryDelayMs = Math.min(retryDelayMs * 2, 5_000);
      }
    }
  }

  async drainOnce(
    options: StorageConsistencyDrainOptions = {},
  ): Promise<StorageConsistencyDrainResult> {
    const runReconcile = options.runReconcile ?? true;
    const backfilled = runReconcile ? await this.orchestrator.reconcileRolloutAttachments(100) : 0;
    const limit = Math.min(Math.max(options.limit ?? STORAGE_OPERATION_CLAIM_BATCH, 1), 100);
    const result: StorageConsistencyDrainResult = {
      backfilled,
      claimed: 0,
      succeeded: 0,
      pending: 0,
      dead: 0,
    };

    while (!this.stopping && result.claimed < limit) {
      const [operation] = await this.ledger.claim(this.workerId, {
        limit: 1,
        objectKey: options.objectKey,
        kind: options.kind,
        manualOnly: options.manualOnly,
      });
      if (!operation) break;
      result.claimed += 1;
      await this.orchestrator.executeClaimed(operation);
      const current = await this.ledger.findOperationByEventKey(operation.eventKey);
      if (current?.status === 'succeeded') result.succeeded += 1;
      else if (current?.status === 'dead') result.dead += 1;
      else result.pending += 1;
    }
    return result;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
