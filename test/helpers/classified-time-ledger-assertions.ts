import { strict as assert } from 'node:assert';
import type { Prisma, ParticipationTimeLedgerEntry } from '@prisma/client';
import {
  assertSampleBuckets,
  oldHours,
  sampleCategories,
  type TimeSample,
} from './classified-time-sample';

export async function assertSampleCredits(
  db: Prisma.TransactionClient,
  postingBatchId: string,
  sample: TimeSample,
  results: ReadonlyMap<string, { id: string }>,
) {
  // One day, one session per member. No previous credits, ceilings or cross-day carry.
  const entries = await db.participationLedgerEntry.findMany({
    where: { postingBatchId },
    select: {
      participationIdentityId: true,
      entryTypeCode: true,
      resultRevisionId: true,
      serviceHoursDelta: true,
      recognizedPointsDelta: true,
      creditedPointsDelta: true,
      cappedOutPointsDelta: true,
    },
  });
  assertCreditSources(entries, results);
  const credits = new Map(
    entries.map((row) => [row.participationIdentityId + '/' + row.entryTypeCode, row]),
  );
  assert.equal(entries.length, 2 * sample.people.size);
  assert.equal(credits.size, entries.length);
  for (const [id, person] of sample.people) {
    const service = credits.get(id + '/service_credit');
    const points = credits.get(id + '/contribution_credit');
    assert(service && points);
    assert.equal(service.resultRevisionId, points.resultRevisionId);
    assert.equal(service.serviceHoursDelta.toNumber(), oldHours(person));
    assert.equal(service.recognizedPointsDelta.toNumber(), 0);
    assert.equal(service.creditedPointsDelta.toNumber(), 0);
    assert.equal(service.cappedOutPointsDelta.toNumber(), 0);
    assert.equal(points.serviceHoursDelta.toNumber(), 0);
    assert.equal(points.recognizedPointsDelta.toNumber(), 2);
    assert.equal(points.creditedPointsDelta.toNumber(), 2);
    assert.equal(points.cappedOutPointsDelta.toNumber(), 0);
  }
}

type FrozenBuckets = ReadonlyMap<string, { id: string; recognizedSeconds: number }>;

export async function assertPostedRoots(
  db: Prisma.TransactionClient,
  roots: ParticipationTimeLedgerEntry[],
  sample: TimeSample | null,
  revision: { id: string; activityId: string; settlementVersionId: string },
  manifest: {
    id: string;
    postingBatchId: string;
    timeRevisionId: string;
    settlementVersionId: string;
  },
) {
  assert.equal(manifest.timeRevisionId, revision.id);
  assert.equal(manifest.settlementVersionId, revision.settlementVersionId);
  for (const row of roots) {
    assert.equal(row.activityId, revision.activityId);
    assert.equal(row.manifestId, manifest.id);
    assert.equal(row.postingBatchId, manifest.postingBatchId);
  }
  assert.equal(new Set(roots.map((r) => r.id)).size, roots.length);
  if (sample) {
    const check = await assertSampleBuckets(
      db,
      sample,
      revision.activityId,
      revision.id,
      revision.settlementVersionId,
    );
    assertSampleRoots(roots, sample, check.byKey, revision.id);
    await assertSampleCredits(db, manifest.postingBatchId, sample, check.byIdentity);
  } else {
    const buckets = await db.participantSettlementTimeBucket.findMany({
      where: { timeRevisionId: revision.id },
    });
    const results = await db.participantSettlementResultRevision.findMany({
      where: { settlementVersionId: revision.settlementVersionId },
    });
    const entries = await db.participationLedgerEntry.findMany({
      where: { postingBatchId: manifest.postingBatchId },
    });
    assert.equal(results.length, 1);
    assert.equal(entries.length, 2);
    assertCreditSources(entries, new Map(results.map((row) => [row.participationIdentityId, row])));
    assertRootSources(
      roots,
      new Map(buckets.map((row) => [row.participationIdentityId + '/' + row.categoryCode, row])),
      revision.id,
    );
    assert(
      roots.every((row) => row.participationIdentityId === results[0].participationIdentityId),
    );
  }
}

export function assertSampleRoots(
  roots: ParticipationTimeLedgerEntry[],
  sample: TimeSample,
  buckets: FrozenBuckets,
  revision: string,
) {
  assertRootSources(roots, buckets, revision);
  const byKey = new Map(
    roots.map((root) => [root.participationIdentityId + '/' + root.categoryCode, root]),
  );
  assert.equal(roots.length, sample.bucketCount);
  assert.equal(byKey.size, roots.length);
  assert.equal(new Set(roots.map((r) => r.bucketId)).size, roots.length);
  for (const [id, person] of sample.people) {
    for (const category of sampleCategories(person)) {
      const root = byKey.get(id + '/' + category.categoryCode);
      assert(root);
      assert.equal(root.recognizedSeconds, category.recognizedSeconds);
    }
  }
}

export async function assertCorrectionPairs(
  db: Prisma.TransactionClient,
  manifestId: string,
  roots: ParticipationTimeLedgerEntry[],
  seconds: number | null,
  previousSeconds: number,
  priorCredits: ReadonlyMap<string, string>,
) {
  // Keep previous credit IDs, but calculate each delta from the command and the original input.
  const entries = await db.participationTimeCorrectionEntry.findMany({
    where: { manifestId },
    select: {
      id: true,
      rootEntryId: true,
      participationIdentityId: true,
      categoryCode: true,
      entryTypeCode: true,
      secondsDelta: true,
      reversesCorrectionEntryId: true,
    },
  });
  const pairs = new Map(entries.map((row) => [row.rootEntryId + '/' + row.entryTypeCode, row]));
  assert.equal(entries.length, 2 * roots.length);
  assert.equal(pairs.size, entries.length);
  const credits = new Map<string, string>();
  for (const root of roots) {
    const undo = pairs.get(root.id + '/reversal');
    const next = pairs.get(root.id + '/credit');
    assert(undo && next);
    for (const item of [undo, next]) {
      assert.equal(item.participationIdentityId, root.participationIdentityId);
      assert.equal(item.categoryCode, root.categoryCode);
    }
    const volunteer = root.categoryCode === 'volunteer_service';
    const before =
      priorCredits.size === 0 ? root.recognizedSeconds : volunteer ? previousSeconds : 0;
    assert.equal(undo.secondsDelta, before === 0 ? 0 : -before);
    assert.equal(undo.reversesCorrectionEntryId, priorCredits.get(root.id) ?? null);
    assert.equal(
      next.secondsDelta,
      seconds === null ? root.recognizedSeconds : volunteer ? seconds : 0,
    );
    assert.equal(next.reversesCorrectionEntryId, null);
    credits.set(root.id, next.id);
  }
  assert.equal(credits.size, roots.length);
  return credits;
}

export function assertCreditSources(
  entries: readonly { participationIdentityId: string; resultRevisionId: string | null }[],
  results: ReadonlyMap<string, { id: string }>,
) {
  const used = new Set<string>();
  for (const row of entries) {
    const source = results.get(row.participationIdentityId);
    assert(source);
    assert.equal(row.resultRevisionId, source.id, 'wrong result revision');
    used.add(source.id);
  }
  assert.equal(used.size, results.size);
}

export function assertRootSources(
  roots: readonly Pick<
    ParticipationTimeLedgerEntry,
    'participationIdentityId' | 'categoryCode' | 'bucketId' | 'recognizedSeconds' | 'timeRevisionId'
  >[],
  buckets: ReadonlyMap<string, { id: string; recognizedSeconds: number }>,
  revision: string,
) {
  const remaining = new Map(buckets);
  for (const root of roots) {
    const key = root.participationIdentityId + '/' + root.categoryCode;
    const source = remaining.get(key);
    assert(source, 'missing or repeated bucket');
    assert.equal(root.timeRevisionId, revision, 'wrong time revision');
    assert.equal(root.bucketId, source.id, 'wrong bucket');
    assert.equal(root.recognizedSeconds, source.recognizedSeconds);
    remaining.delete(key);
  }
  assert.equal(remaining.size, 0);
}
