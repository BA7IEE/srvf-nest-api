import { Prisma } from '@prisma/client';
import { r5CiTestDatabaseUrl } from '../setup/r5-ci-instance-scope';
import { assertConnectedTestDatabase, assertTestDatabaseUrl } from '../setup/test-db';
import { seedParticipationIdentity } from './registration-participation.fixture';

type LedgerRow = {
  memberId: string;
  date: Date;
  hours?: string;
  points: string;
  credited?: string;
};

/** Read-model fixture. Business-flow acceptance must post through the settlement API. */
export async function seedParticipationLedger(
  db: Prisma.TransactionClient,
  options: {
    activityId: string;
    actorUserId: string;
    status?: 'committed' | 'preparing';
    versionStatus?: 'approved' | 'submitted';
    submittedAt?: Date;
    rows: LedgerRow[];
  },
) {
  const { activityId, actorUserId, rows, status = 'committed' } = options;
  const now = options.submittedAt ?? new Date();
  const opKey = 'participation-ledger-fixture:' + activityId;
  const people = new Map<string, LedgerRow>();
  for (const row of rows) people.set(row.memberId, row);
  const count = rows.reduce((total, row) => total + (row.hours ? 2 : 1), 0);
  const seal = await db.evidenceSeal.create({
    data: {
      activityId,
      sealRevision: 1,
      evidenceRevision: 0,
      populationRevision: 0,
      workflowRevision: 0,
      allWindowsClosedAt: now,
      openSegmentCount: 0,
      manualReviewPendingCount: 0,
      populationCountDistinct: people.size,
      populationCountBySession: {},
      contentHash: opKey,
      statusCode: 'active',
      sealedByUserId: actorUserId,
      sealedAt: now,
    },
  });
  const run = await db.attendanceSettlementRun.create({
    data: {
      activityId,
      statusCode: status === 'committed' ? 'posted' : 'posting',
      currentSubmittedVersion: 1,
      currentPostedVersion: status === 'committed' ? 1 : null,
    },
  });
  const version = await db.attendanceSettlementVersion.create({
    data: {
      settlementRunId: run.id,
      version: 1,
      evidenceSealId: seal.id,
      evidenceRevision: 0,
      populationRevision: 0,
      workflowRevision: 0,
      contentHash: opKey,
      personCount: people.size,
      sessionParticipationCount: people.size,
      serviceSegmentCount: 0,
      createdByUserId: actorUserId,
      submittedAt: now,
      statusCode: options.versionStatus ?? 'approved',
      operationKey: opKey,
      requestHash: opKey,
    },
  });
  const batch = await db.ledgerPostingBatch.create({
    data: {
      settlementRunId: run.id,
      settlementVersionId: version.id,
      batchRevision: 1,
      statusCode: status,
      requestKey: opKey,
      requestHash: opKey,
      totalCount: count,
      preparedCount: count,
      preparedAt: now,
      preparedByUserId: actorUserId,
      ...(status === 'committed' ? { committedAt: now, committedByUserId: actorUserId } : {}),
    },
  });
  for (const [memberId, first] of people) {
    const registration =
      (await db.activityRegistration.findFirst({
        where: { activityId, memberId, deletedAt: null },
      })) ??
      (await db.activityRegistration.create({
        data: { activityId, memberId, statusCode: 'pass' },
      }));
    const identity = await seedParticipationIdentity(db, registration.id, first.date);
    const memberRows = rows.filter((row) => row.memberId === memberId);
    const serviceHours = memberRows.reduce(
      (sum, row) => sum.plus(row.hours ?? 0),
      new Prisma.Decimal(0),
    );
    const points = memberRows.reduce((sum, row) => sum.plus(row.points), new Prisma.Decimal(0));
    const revision = await db.participantSettlementResultRevision.create({
      data: {
        settlementVersionId: version.id,
        participationIdentityId: identity.id,
        revision: 1,
        resultCode: 'present',
        recognizedServiceHours: serviceHours,
        calculatedServiceHours: serviceHours,
        recognizedContributionPoints: points,
        calculatedContributionPoints: points,
        statusCode: status === 'committed' ? 'committed' : 'draft',
      },
    });
    for (const row of memberRows) {
      const credited = row.credited ?? row.points;
      const ledgerDate = new Date(row.date.getTime() + 8 * 3_600_000);
      ledgerDate.setUTCHours(0, 0, 0, 0);
      const common = {
        postingBatchId: batch.id,
        memberId,
        activityId,
        sessionId: identity.sessionId,
        participationIdentityId: identity.id,
        resultRevisionId: revision.id,
        ledgerDate,
      };
      const rowKey = opKey + ':' + memberId + ':' + ledgerDate.toISOString();
      await db.participationLedgerEntry.create({
        data: {
          ...common,
          entryKey: rowKey + ':points',
          operationKey: rowKey + ':points',
          entryTypeCode: 'contribution_credit',
          serviceHoursDelta: 0,
          recognizedPointsDelta: row.points,
          creditedPointsDelta: credited,
          cappedOutPointsDelta: new Prisma.Decimal(row.points).minus(credited),
        },
      });
      if (row.hours) {
        await db.participationLedgerEntry.create({
          data: {
            ...common,
            entryKey: rowKey + ':hours',
            operationKey: rowKey + ':hours',
            entryTypeCode: 'service_credit',
            serviceHoursDelta: row.hours,
            recognizedPointsDelta: 0,
            creditedPointsDelta: 0,
            cappedOutPointsDelta: 0,
          },
        });
      }
    }
  }
  return batch;
}

const MILESTONE_TABLE = 'TeamJoinContributionMilestone';
const MILESTONE_TRIGGER = 'team_join_milestone_no_truncate';

/**
 * Clear the Activity fixture rows created by seedParticipationLedger and the
 * team-join contribution helpers in one guarded transaction.
 *
 * TRUNCATE "Activity" CASCADE required toggling every no-truncate trigger on
 * the Activity graph before and after each test. That catalog DDL loop could
 * exceed Prisma's 5s interactive transaction budget under CI load. These
 * suites only populate the fixture-owned tables cleared below; deleting them
 * child-first leaves the same empty state without touching unrelated
 * time-ledger guards. Any unexpected Activity child row still fails the final
 * DELETE on its foreign key instead of being left behind.
 */
export async function clearParticipationLedgerFixtures(
  tx: Prisma.TransactionClient,
): Promise<void> {
  assertTestDatabaseUrl(r5CiTestDatabaseUrl());
  await assertConnectedTestDatabase(tx);
  const milestoneRows = await tx.$queryRaw<{ enabled: string | null }[]>`
    SELECT t.tgenabled::text AS enabled
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_trigger t ON t.tgrelid = c.oid
      AND t.tgname = ${MILESTONE_TRIGGER} AND NOT t.tgisinternal
    WHERE n.nspname = 'public' AND c.relname = ${MILESTONE_TABLE}
  `;
  let milestoneState: string | undefined;
  if (milestoneRows.length > 0) {
    const enabled = milestoneRows[0].enabled;
    if (enabled === null) throw new Error('Expected fixture trigger is missing');
    if (!['O', 'A', 'R', 'D'].includes(enabled)) throw new Error('Unknown fixture trigger state');
    milestoneState = enabled;
  }
  if (milestoneState !== undefined) {
    await tx.$executeRawUnsafe(
      `ALTER TABLE "${MILESTONE_TABLE}" DISABLE TRIGGER "${MILESTONE_TRIGGER}"`,
    );
  }
  await tx.$executeRawUnsafe('TRUNCATE TABLE "ParticipationLedgerEntry" RESTART IDENTITY CASCADE');
  if (milestoneState !== undefined) {
    const clause =
      milestoneState === 'D'
        ? 'DISABLE'
        : milestoneState === 'A'
          ? 'ENABLE ALWAYS'
          : milestoneState === 'R'
            ? 'ENABLE REPLICA'
            : 'ENABLE';
    await tx.$executeRawUnsafe(
      `ALTER TABLE "${MILESTONE_TABLE}" ${clause} TRIGGER "${MILESTONE_TRIGGER}"`,
    );
    const restored = await tx.$queryRaw<{ enabled: string }[]>`
      SELECT t.tgenabled::text AS enabled
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ${MILESTONE_TABLE}
        AND t.tgname = ${MILESTONE_TRIGGER} AND NOT t.tgisinternal
    `;
    if (restored.length !== 1 || restored[0].enabled !== milestoneState) {
      throw new Error('Fixture trigger restoration failed');
    }
  }
  await tx.$executeRawUnsafe('TRUNCATE TABLE "insurance_eligibility_evidences"');
  await tx.$executeRawUnsafe('DELETE FROM "ParticipantSettlementResultRevision"');
  await tx.$executeRawUnsafe('DELETE FROM "ActivityParticipationIdentity"');
  await tx.$executeRawUnsafe('DELETE FROM "ActivityRegistration"');
  await tx.$executeRawUnsafe('DELETE FROM "ActivitySession"');
  await tx.$executeRawUnsafe('DELETE FROM "LedgerPostingBatch"');
  await tx.$executeRawUnsafe('DELETE FROM "AttendanceSettlementVersion"');
  await tx.$executeRawUnsafe('DELETE FROM "AttendanceSettlementRun"');
  await tx.$executeRawUnsafe('DELETE FROM "EvidenceSeal"');
  await tx.$executeRawUnsafe('DELETE FROM "Activity"');
}
