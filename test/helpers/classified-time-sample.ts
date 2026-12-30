import { strict as assert } from 'node:assert';
import type { Prisma } from '@prisma/client';

// Normal single-activity workload. Do not derive expectations from production limits,
// the stored buckets, or the settlement evaluator.
export const REGULAR_PARTICIPANTS = 1000;
export const SETTLEMENT_SAMPLE_SIZES = [1, 100, REGULAR_PARTICIPANTS] as const;

const split = [
  'volunteer_service',
  'training',
  'organization',
  'non_creditable',
  'volunteer_service',
];
const categories = [...new Set(split)];

export function timeSample(population: number, hourIdentity: string, minuteIdentities: string[]) {
  const people = new Map([[hourIdentity, { segments: 1, duration: 3_600_000 }]]);
  minuteIdentities.forEach((id, i) =>
    people.set(id, { segments: i === 0 ? 9 : 5, duration: 60_000 }),
  );
  assert.equal(people.size, population);
  const segmentCount = population === 1 ? 1 : population * 5;
  assert.equal(
    [...people.values()].reduce((sum, person) => sum + person.segments, 0),
    segmentCount,
  );
  return {
    people,
    segmentCount,
    bucketCount: population * 4,
    sourceCount: segmentCount * 4,
    sliceCount: segmentCount * 5,
  };
}

export type TimeSample = ReturnType<typeof timeSample>;
type Person = { segments: number; duration: number };

// Old attendance stores hundredths of an hour PER SEGMENT. Classified settlement
// instead sums raw milliseconds per identity and category, then floors full minutes.
export function oldHours({ segments, duration }: Person) {
  return (segments * Math.round(duration / 36_000)) / 100;
}
export function sampleCategories({ segments, duration }: Person) {
  return categories.map((categoryCode) => {
    const calculated = categoryCode === 'volunteer_service' ? duration : 0;
    const recognized = (duration / 5) * split.filter((code) => code === categoryCode).length;
    return {
      categoryCode,
      calculated,
      recognized,
      calculatedSeconds: Math.floor((calculated * segments) / 60_000) * 60,
      recognizedSeconds: Math.floor((recognized * segments) / 60_000) * 60,
    };
  });
}

export async function assertSampleBuckets(
  db: Prisma.TransactionClient,
  sample: TimeSample,
  activityId: string,
  timeRevisionId: string,
  settlementVersionId: string,
) {
  const buckets = await db.participantSettlementTimeBucket.findMany({
    where: { activityId, timeRevisionId },
    select: {
      id: true,
      participationIdentityId: true,
      categoryCode: true,
      calculatedSeconds: true,
      recognizedSeconds: true,
      rawCalculatedMilliseconds: true,
      rawRecognizedMilliseconds: true,
      quantumSeconds: true,
    },
  });
  const byKey = new Map(buckets.map((b) => [b.participationIdentityId + '/' + b.categoryCode, b]));
  assert.equal(buckets.length, sample.bucketCount);
  assert.equal(byKey.size, buckets.length);
  const results = await db.participantSettlementResultRevision.findMany({
    where: { settlementVersionId },
    select: {
      participationIdentityId: true,
      id: true,
      resultCode: true,
      calculatedServiceHours: true,
      recognizedServiceHours: true,
      calculatedContributionPoints: true,
      recognizedContributionPoints: true,
    },
  });
  const byIdentity = new Map(results.map((r) => [r.participationIdentityId, r]));
  assert.equal(results.length, sample.people.size);
  assert.equal(byIdentity.size, results.length);
  let raw = 0n,
    recognized = 0n,
    calculatedSeconds = 0,
    recognizedSeconds = 0,
    points = 0;
  for (const [id, person] of sample.people) {
    const old = byIdentity.get(id);
    assert(old);
    assert.equal(old.resultCode, 'present');
    assert.equal(old.calculatedServiceHours.toNumber(), oldHours(person));
    assert.equal(old.recognizedServiceHours.toNumber(), oldHours(person));
    // This fixture explicitly registers a flat 2-point event_support/service rule.
    assert.equal(old.calculatedContributionPoints.toNumber(), 2);
    assert.equal(old.recognizedContributionPoints.toNumber(), 2);
    points += old.recognizedContributionPoints.toNumber();
    for (const expected of sampleCategories(person)) {
      const bucket = byKey.get(id + '/' + expected.categoryCode);
      assert(bucket);
      assert.equal(bucket.quantumSeconds, 60);
      assert.equal(bucket.rawCalculatedMilliseconds, BigInt(expected.calculated * person.segments));
      assert.equal(bucket.rawRecognizedMilliseconds, BigInt(expected.recognized * person.segments));
      assert.equal(bucket.calculatedSeconds, expected.calculatedSeconds);
      assert.equal(bucket.recognizedSeconds, expected.recognizedSeconds);
      raw += bucket.rawCalculatedMilliseconds;
      recognized += bucket.rawRecognizedMilliseconds;
      calculatedSeconds += bucket.calculatedSeconds;
      recognizedSeconds += bucket.recognizedSeconds;
    }
  }
  const actualSeconds = 3600 + (sample.segmentCount - 1) * 60;
  assert.equal(raw, BigInt(actualSeconds * 1000));
  assert.equal(recognized, raw);
  assert.equal(calculatedSeconds, actualSeconds);
  // Nine one-minute segments lose three minutes when the four categories floor separately.
  assert.equal(recognizedSeconds, actualSeconds - (sample.people.size === 1 ? 0 : 180));
  assert.equal(points, 2 * sample.people.size);
  return { byKey, byIdentity, calculatedSeconds, recognizedSeconds, points };
}

export async function assertSampleSources(
  db: Prisma.TransactionClient,
  sample: TimeSample,
  activityId: string,
  timeRevisionId: string,
  start: Date,
) {
  // Compare every slice against the synthetic punch times. Require all four
  // source-to-bucket links per segment, including categories with zero baseline.
  const allocations = await db.participantTimeAllocationRevision.findMany({
    where: { activityId },
    select: {
      id: true,
      participationIdentityId: true,
      sourceSegmentId: true,
      sourceSegmentRevision: true,
      segmentKey: true,
      sliceCount: true,
    },
  });
  const slices = await db.participantTimeAllocationSlice.findMany({
    where: { activityId },
    select: {
      allocationRevisionId: true,
      ordinal: true,
      categoryCode: true,
      startAt: true,
      endAt: true,
    },
  });
  const sources = await db.participantSettlementTimeBucketSource.findMany({
    where: { activityId, timeRevisionId },
    select: {
      allocationRevisionId: true,
      sourceSegmentId: true,
      sourceSegmentRevision: true,
      rawCalculatedMilliseconds: true,
      rawRecognizedMilliseconds: true,
      bucket: { select: { participationIdentityId: true, categoryCode: true } },
    },
  });
  const bySegment = new Map(
    allocations.map((a) => [a.participationIdentityId + '/' + a.segmentKey, a]),
  );
  const byOrdinal = new Map(slices.map((s) => [s.allocationRevisionId + '/' + s.ordinal, s]));
  const byCategory = new Map(
    sources.map((s) => [s.allocationRevisionId + '/' + s.bucket.categoryCode, s]),
  );
  assert.equal(allocations.length, sample.segmentCount);
  assert.equal(bySegment.size, allocations.length);
  assert.equal(new Set(allocations.map((a) => a.sourceSegmentId)).size, allocations.length);
  assert.equal(slices.length, sample.sliceCount);
  assert.equal(byOrdinal.size, slices.length);
  assert.equal(sources.length, sample.sourceCount);
  assert.equal(byCategory.size, sources.length);
  for (const [id, person] of sample.people) {
    const expected = sampleCategories(person);
    for (let j = 0; j < person.segments; j++) {
      const allocation = bySegment.get(id + '/' + String(j + 1).padStart(4, '0'));
      assert(allocation);
      assert.equal(allocation.sliceCount, 5);
      const offset = start.getTime() + j * 60001;
      split.forEach((code, i) => {
        const slice = byOrdinal.get(allocation.id + '/' + i);
        assert(slice);
        assert.equal(slice.categoryCode, code);
        assert.equal(slice.startAt.getTime(), offset + (person.duration * i) / 5);
        assert.equal(slice.endAt.getTime(), offset + (person.duration * (i + 1)) / 5);
      });
      for (const row of expected) {
        const source = byCategory.get(allocation.id + '/' + row.categoryCode);
        assert(source);
        assert.equal(source.bucket.participationIdentityId, id);
        assert.equal(source.sourceSegmentId, allocation.sourceSegmentId);
        assert.equal(source.sourceSegmentRevision, allocation.sourceSegmentRevision);
        assert.equal(source.rawCalculatedMilliseconds, BigInt(row.calculated));
        assert.equal(source.rawRecognizedMilliseconds, BigInt(row.recognized));
      }
    }
  }
}

export function assertAllocationMembers(
  members: ReadonlyMap<string, string>,
  rows: readonly { participationIdentityId: string; memberId: string }[],
) {
  assert.equal(new Set(members.values()).size, members.size);
  for (const row of rows) {
    const member = members.get(row.participationIdentityId);
    assert(member, 'unknown participation identity');
    assert.equal(row.memberId, member, 'wrong original member');
  }
}

// Read all three immutable allocation generations in two queries. Derive the
// slice boundaries from the synthetic event times, independently of the manifest.
export async function assertFactAllocationHistory(
  db: Prisma.TransactionClient,
  activityId: string,
  sample: TimeSample & { members: ReadonlyMap<string, string> },
  start: Date,
  creator: string,
  changed: {
    baseAllocationRevisionId: string;
    targetAllocationRevisionId: string;
    targetSegmentRevisionId: string;
  },
) {
  const rows = await db.participantTimeAllocationRevision.findMany({
    where: { activityId },
    select: {
      id: true,
      participationIdentityId: true,
      memberId: true,
      segmentKey: true,
      revision: true,
      previousAllocationRevisionId: true,
      sourceSegmentId: true,
      sourceSegmentRevision: true,
      recognitionModeCode: true,
      sliceCount: true,
      settlementDraftVersionId: true,
    },
  });
  assert.equal(sample.members.size, sample.people.size);
  assertAllocationMembers(sample.members, rows);
  const slices = await db.participantTimeAllocationSlice.findMany({
    where: { activityId },
    select: {
      allocationRevisionId: true,
      ordinal: true,
      intervalKindCode: true,
      categoryCode: true,
      startAt: true,
      endAt: true,
    },
  });
  const byKey = new Map(
    rows.map((row) => [
      row.participationIdentityId + '/' + row.segmentKey + '/' + row.revision,
      row,
    ]),
  );
  const byOrder = new Map(slices.map((row) => [row.allocationRevisionId + '/' + row.ordinal, row]));
  assert.equal(rows.length, 2 * sample.segmentCount + 1);
  assert.equal(byKey.size, rows.length);
  assert.equal(byOrder.size, slices.length);
  const totals = [0, 0, 0];
  for (const [id, person] of sample.people) {
    for (let j = 0; j < person.segments; j++) {
      const prefix = id + '/' + String(j + 1).padStart(4, '0') + '/';
      const draft = byKey.get(prefix + '1');
      const original = byKey.get(prefix + '2');
      assert(draft && original);
      const edited = original.id === changed.baseAllocationRevisionId;
      if (edited) assert.notEqual(id, creator);
      assert(draft.settlementDraftVersionId);
      assert.equal(original.settlementDraftVersionId, null);
      assert.equal(original.sourceSegmentId, draft.sourceSegmentId);
      assert.equal(original.sourceSegmentRevision, draft.sourceSegmentRevision);
      const chain = [draft, original];
      if (edited) {
        const next = byKey.get(prefix + '3');
        assert(next);
        assert.equal(next.id, changed.targetAllocationRevisionId);
        assert.equal(next.sourceSegmentId, changed.targetSegmentRevisionId);
        assert.equal(next.sourceSegmentRevision, original.sourceSegmentRevision + 1);
        assert.equal(next.settlementDraftVersionId, null);
        chain.push(next);
      }
      chain.forEach((row, index) => {
        assert.equal(row.previousAllocationRevisionId, chain[index - 1]?.id ?? null);
        assert.equal(row.memberId, draft.memberId);
        const automatic = index === 2 || (index === 1 && id === creator);
        const codes = automatic ? ['volunteer_service'] : split;
        assert.equal(row.recognitionModeCode, automatic ? 'automatic' : 'manual');
        assert.equal(row.sliceCount, codes.length);
        const offset = start.getTime() + j * 60001;
        const width = (person.duration - (index === 2 ? 1000 : 0)) / codes.length;
        codes.forEach((category, k) => {
          const key = row.id + '/' + k;
          const slice = byOrder.get(key);
          assert(slice);
          assert.equal(slice.intervalKindCode, 'service_segment');
          assert.equal(slice.categoryCode, category);
          assert.equal(slice.startAt.getTime(), offset + k * width);
          assert.equal(slice.endAt.getTime(), offset + (k + 1) * width);
          byOrder.delete(key);
        });
        totals[index] += codes.length;
      });
    }
  }
  assert.equal(byOrder.size, 0);
  assert.deepEqual(totals, [sample.sliceCount, sample.sliceCount - 4, 1]);
}
