import type { Prisma } from '@prisma/client';
import type { Response } from 'supertest';
import type { PrismaService } from '../../src/database/prisma.service';

type Blocker =
  | { activityId: string }
  | { templateId: string }
  | { userId: string; operationKey: string }
  | { userId: string; lockedActivityId: string };

/** Commit the change only after PostgreSQL sees this transaction blocking the HTTP request. */
export async function duringCreationWait(
  prisma: PrismaService,
  blocker: Blocker,
  send: () => PromiseLike<Response>,
  change: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<Response> {
  let pending: Promise<Response> | undefined;
  try {
    await prisma.$transaction(async (tx) => {
      const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      let query: string;
      if ('activityId' in blocker) {
        await tx.$queryRaw`SELECT id FROM "Activity" WHERE id = ${blocker.activityId} FOR UPDATE`;
        query = '%FROM "Activity"%FOR %';
      } else if ('templateId' in blocker) {
        await tx.$queryRaw`SELECT id FROM "ActivityTemplate" WHERE id = ${blocker.templateId} FOR UPDATE`;
        query = '%FROM "ActivityTemplate"%FOR UPDATE%';
      } else if ('operationKey' in blocker) {
        const key = JSON.stringify(['create_managed_draft', blocker.userId, blocker.operationKey]);
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
        query = '%pg_advisory_xact_lock%';
      } else {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${blocker.userId} FOR UPDATE`;
        query = '%FROM "User"%FOR SHARE OF u, m%';
      }
      pending = Promise.resolve(send());
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const waiting = await prisma.$queryRaw<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND ${pid}::int = ANY(pg_blocking_pids(pid)) AND query LIKE ${query}
        `;
        if (waiting.length) {
          if ('lockedActivityId' in blocker) {
            // Reverse contention. The reader must already hold the activity before User.
            expect(
              await tx.$queryRaw`SELECT id FROM "Activity"
              WHERE id = ${blocker.lockedActivityId} FOR UPDATE SKIP LOCKED`,
            ).toEqual([]);
          }
          await change(tx);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Creation request did not block on ${query}`);
    });
  } finally {
    // Drain the HTTP request even if checking the wait or changing the fixture failed.
    await pending;
  }
  if (!pending) throw new Error('Creation request was not started');
  return pending;
}
