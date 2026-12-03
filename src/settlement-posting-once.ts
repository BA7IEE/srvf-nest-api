import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';

import appConfig from './config/app.config';
import databaseConfig from './config/database.config';
import jwtConfig from './config/jwt.config';
import { DatabaseModule } from './database/database.module';
import { PrismaService } from './database/prisma.service';
import { ActivityBatchWorkerModule } from './modules/activities/activity-batch-worker.module';
import {
  ActivityBatchWorker,
  type SettlementPostingScope,
} from './modules/activities/activity-batch.worker';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, load: [appConfig, databaseConfig, jwtConfig] }),
    DatabaseModule,
    ActivityBatchWorkerModule,
  ],
})
export class SettlementPostingOnceModule {}

export async function postSettlementOnce(
  prisma: PrismaService,
  worker: ActivityBatchWorker,
  expectedDatabase: string,
  settlement: SettlementPostingScope,
): Promise<{ status: 'committed'; alreadyCommitted: boolean }> {
  const [identity] = await prisma.$queryRaw<[{ name: string }]>`
    SELECT current_database() AS name
  `;
  if (identity?.name !== expectedDatabase) throw new Error('SettlementPostingDatabaseMismatch');

  const read = () =>
    prisma.ledgerPostingBatch.findFirst({
      where: {
        id: settlement.postingBatchId,
        settlementRun: { activityId: settlement.activityId },
      },
      select: { statusCode: true },
    });
  const before = await read();
  if (before?.statusCode === 'committed') return { status: 'committed', alreadyCommitted: true };
  if (before?.statusCode !== 'preparing' && before?.statusCode !== 'ready') {
    throw new Error('SettlementPostingBatchUnavailable');
  }

  const first = await worker.drainOnce({ settlement });
  if (first.jobsEnqueued > 0 && !first.jobClaimed) {
    // A newly prepared job only becomes eligible after its enqueue round.
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await worker.drainOnce({ settlement });
  }
  if ((await read())?.statusCode !== 'committed') {
    throw new Error('SettlementPostingNotCommitted');
  }
  return { status: 'committed', alreadyCommitted: false };
}

async function main(args: string[]): Promise<void> {
  const [expectedDatabase, activityId, postingBatchId] = args;
  if (args.length !== 3 || args.some((arg) => arg.trim().length === 0 || arg.startsWith('-'))) {
    throw new Error(
      'Usage: node dist/settlement-posting-once <database> <activity> <posting-batch>',
    );
  }

  const app = await NestFactory.createApplicationContext(SettlementPostingOnceModule, {
    abortOnError: false,
  });
  app.enableShutdownHooks();
  try {
    const prisma = app.select(DatabaseModule).get(PrismaService, { strict: true });
    const worker = app.select(ActivityBatchWorkerModule).get(ActivityBatchWorker, { strict: true });
    const result = await postSettlementOnce(prisma, worker, expectedDatabase, {
      activityId,
      postingBatchId,
    });
    console.log(JSON.stringify(result));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void main(process.argv.slice(2)).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : '';
    console.error(
      message.startsWith('SettlementPosting') || message.startsWith('Usage:')
        ? message
        : 'SettlementPostingFailed',
    );
    process.exitCode = 1;
  });
}
