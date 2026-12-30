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
