import { reviewEvidence, serviceHourSource } from './settlement-review-evidence';

describe('审核详情的时长来源', () => {
  const endAt = new Date('2026-12-22T07:00:00Z');
  it.each([
    ['self_qr', '扫码'],
    ['staff_scan', '扫码'],
    ['proxy', '负责人代签'],
    ['bulk', '负责人代签'],
    ['import', '导入'],
    ['offline', '离线打卡'],
    ['correction', '考勤更正'],
  ])('来源 %s', (sourceCode, label) => {
    expect(
      serviceHourSource(
        { sourceCode, eventTypeCode: 'check_out', receivedAt: endAt, reason: null },
        endAt,
      ),
    ).toBe(label);
  });
  it('按补签退标记或收到时间区分，晚到的签到不能说成签退', () => {
    const event = {
      sourceCode: 'proxy',
      eventTypeCode: 'check_out',
      receivedAt: endAt,
      reason: '【结束后补签退】书面确认',
      occurredAt: new Date(endAt.getTime() - 60_000),
    };
    expect(serviceHourSource(event, endAt)).toBe('负责人结束后补签退');
    expect(serviceHourSource({ ...event, occurredAt: endAt }, endAt)).toBe('负责人代签');
    const late = {
      ...event,
      sourceCode: 'bulk',
      receivedAt: new Date(endAt.getTime() + 1),
      reason: null,
    };
    expect(serviceHourSource(late, endAt)).toBe('负责人结束后补签退');
    expect(serviceHourSource({ ...late, eventTypeCode: 'check_in' }, endAt)).toBe('负责人代签');
  });
  it('先按封场当时的证据版本解析作废，再从服务段来源取两端，普通报名不回传备注', async () => {
    const event = { occurredAt: endAt, receivedAt: endAt, reason: null, supersedesEventId: null };
    const findMany = jest.fn<Promise<unknown[]>, [unknown]>().mockResolvedValue([
      {
        id: 'one',
        activity: { endAt },
        revisions: [{ sourceCode: 'online', reviewNote: '无关个人隐私' }],
        serviceSegmentRevisions: [
          { sourceCheckInEventId: 'a', sourceCloseEventId: 'b' },
          { sourceCheckInEventId: 'a', sourceCloseEventId: 'd' },
        ],
        punchEvents: [
          {
            ...event,
            id: 'a',
            sourceCode: 'self_qr',
            eventTypeCode: 'check_in',
            occurredAt: new Date(endAt.getTime() - 3600000),
          },
          { ...event, id: 'b', sourceCode: 'import', eventTypeCode: 'check_out' },
          {
            ...event,
            id: 'c',
            eventTypeCode: 'void',
            sourceCode: 'correction',
            supersedesEventId: 'b',
          },
          {
            ...event,
            id: 'd',
            eventTypeCode: 'check_out',
            sourceCode: 'proxy',
            receivedAt: new Date(endAt.getTime() + 1000),
          },
        ],
      },
    ]);
    const rows = await reviewEvidence(
      { activityParticipationIdentity: { findMany } } as unknown as Parameters<
        typeof reviewEvidence
      >[0],
      ['one'],
      { evidenceRevision: 4, createdAt: endAt, submittedAt: endAt },
    );
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { id: { in: ['one'] } },
      select: {
        punchEvents: { where: { evidenceRevision: { lte: 4 } } },
        revisions: { where: { effectiveAt: { lte: endAt } } },
      },
    });
    expect(rows.get('one')).toEqual({
      isOnsite: false,
      reviewNote: null,
      serviceHourSources: ['扫码', '负责人结束后补签退'],
    });
  });
});
