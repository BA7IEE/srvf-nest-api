import { assertSampleRoots } from '../../test/helpers/classified-time-ledger-assertions';
import { assertAllocationMembers, timeSample } from '../../test/helpers/classified-time-sample';

describe('D7 frozen roots with equal amounts', () => {
  const sample = timeSample(4, 'p0', ['p1', 'p2', 'p3']);
  const categories = ['volunteer_service', 'training', 'organization', 'non_creditable'];
  const roots = [
    [1440, 720, 720, 720],
    [180, 60, 60, 60],
    [120, 60, 60, 60],
    [120, 60, 60, 60],
  ].flatMap((seconds, i) =>
    seconds.map((recognizedSeconds, j) => ({
      id: 'r' + i + j,
      manifestId: 'manifest',
      postingBatchId: 'batch',
      activityId: 'activity',
      timeRevisionId: 'time',
      bucketId: 'b' + i + j,
      participationIdentityId: 'p' + i,
      categoryCode: categories[j],
      recognizedSeconds,
      entryKey: 'key' + i + j,
      contentHash: 'a'.repeat(64),
      createdAt: new Date(0),
    })),
  );
  const frozen = new Map(
    roots.map((row) => [
      row.participationIdentityId + '/' + row.categoryCode,
      { id: row.bucketId, recognizedSeconds: row.recognizedSeconds },
    ]),
  );
  const verify = (rows: typeof roots) => assertSampleRoots(rows, sample, frozen, 'time');
  it('accepts the complete original', () => verify(roots));
  it.each(['bucketId', 'participationIdentityId', 'categoryCode'] as const)(
    'rejects only swapping %s while preserving every amount',
    (field) => {
      const changed = structuredClone(roots);
      const [a, b] = field === 'categoryCode' ? [9, 10] : [8, 12];
      [changed[a][field], changed[b][field]] = [changed[b][field], changed[a][field]];
      expect(() => verify(changed)).toThrow();
    },
  );
});

describe('D7 original member binding across all revisions', () => {
  const members = new Map([
    ['p3', 'm3'],
    ['p4', 'm4'],
  ]);
  const rows = ['p3', 'p4'].flatMap((participationIdentityId, index) =>
    Array.from({ length: 5 }, (_, segment) =>
      (index === 0 && segment === 0 ? [1, 2, 3] : [1, 2]).map((revision) => ({
        participationIdentityId,
        segment,
        revision,
        memberId: index === 0 ? 'm3' : 'm4',
      })),
    ).flat(),
  );
  it('keeps the 10 original segments and one correction', () => {
    expect(rows).toHaveLength(21);
    assertAllocationMembers(members, rows);
  });
  it.each(['all', 1, 2, 3])('rejects a member swap in revision %s', (revision) => {
    const changed = rows.map((row) =>
      revision === 'all' || row.revision === revision
        ? { ...row, memberId: row.memberId === 'm3' ? 'm4' : 'm3' }
        : row,
    );
    expect(() => assertAllocationMembers(members, changed)).toThrow('wrong original member');
  });
});
