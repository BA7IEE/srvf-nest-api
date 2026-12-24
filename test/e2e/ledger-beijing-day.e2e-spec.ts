import type { INestApplication } from '@nestjs/common';
import { Role } from '@prisma/client';
import request from 'supertest';
import { PrismaService } from '../../src/database/prisma.service';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { RbacService } from '../../src/modules/permissions/rbac.service';
import { AppIdentityResolver } from '../../src/modules/users/app-identity.resolver';
import { createTestUser } from '../fixtures/users.fixture';
import { loginAs } from '../fixtures/auth.fixture';
import { seedParticipationLedger } from '../fixtures/participation-ledger.fixture';
import { seedClosedSegment } from '../fixtures/registration-participation.fixture';
import { httpServer } from '../helpers/http-server';
import { memberIdentityData } from '../helpers/member-identity.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

describe('本人账本的北京自然日与数据库会话时区', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createTestApp();
    await resetDb(app);
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app.close();
  });

  it('同一批已入账的多场次明细按北京半开区间匹配，积分行不挂打卡', async () => {
    const admin = await createTestUser(app, {
      username: 'zoned-ledger-admin',
      role: Role.SUPER_ADMIN,
    });
    const adminAuth = (await loginAs(app, admin.username)).authHeader;
    const org = await prisma.organization.create({
      data: { name: '时区回归', nodeTypeCode: 'team' },
    });
    const activity = await prisma.activity.create({
      data: {
        title: '跨日值勤',
        activityTypeCode: 'zoned-ledger',
        organizationId: org.id,
        startAt: new Date('2020-02-28T14:00:00Z'),
        endAt: new Date('2020-03-01T18:00:00Z'),
        location: '合成场地',
        statusCode: 'completed',
      },
    });
    const cases = [
      ['2020-02-28T16:00:00.000Z', 1, true],
      ['2020-02-28T17:30:00.000Z', 0.5, true],
      ['2020-02-28T21:00:00.000Z', 1, true],
      ['2020-02-29T03:00:00.000Z', 1, true],
      ['2020-02-28T15:30:00.000Z', 1, true],
      ['2020-02-29T15:30:00.000Z', 1, true],
      ['2020-02-28T15:00:00.000Z', 1, false],
      ['2020-02-29T16:00:00.000Z', 1, false],
    ] as const;
    const people = await Promise.all(
      cases.map(async ([start, hours, visible], i) => {
        const member = await prisma.member.create({
          data: { ...memberIdentityData('合成队员' + i), memberNo: 'TZ' + i, gradeCode: 'level-2' },
        });
        const user = await createTestUser(app, { username: 'ledger-day-' + i, role: Role.USER });
        const actor = await prisma.user.update({
          where: { id: user.id },
          data: { memberId: member.id },
        });
        return { actor, memberId: member.id, start: new Date(start), hours, visible };
      }),
    );
    const batch = await seedParticipationLedger(prisma, {
      activityId: activity.id,
      actorUserId: admin.id,
      rows: people.map((p) => ({
        memberId: p.memberId,
        date: new Date('2020-02-29T00:00:00Z'),
        hours: '0.50',
        points: '1',
      })),
    });
    const readLedger = () =>
      prisma.participationLedgerEntry.findMany({
        where: { postingBatchId: batch.id },
        orderBy: { entryKey: 'asc' },
      });
    const entries = await readLedger();
    const fixtures = await Promise.all(
      people.map(async (p) => {
        const own = entries.filter((e) => e.memberId === p.memberId);
        const service = own.find((e) => e.entryTypeCode === 'service_credit')!;
        const points = own.find((e) => e.entryTypeCode === 'contribution_credit')!;
        const identity = await prisma.activityParticipationIdentity.findUniqueOrThrow({
          where: { id: service.participationIdentityId },
        });
        const segment = await seedClosedSegment(
          prisma,
          identity,
          admin.id,
          p.start,
          p.hours,
          'draft',
        );
        await prisma.participantServiceSegmentRevision.update({
          where: { id: segment.id },
          data: { statusCode: 'committed', effectiveBatchId: batch.id },
        });
        return { ...p, service, points, segment };
      }),
    );
    const counts: number[] = [];
    const allIntervals = [];
    for (const zone of ['Asia/Shanghai', 'UTC', 'Asia/Shanghai']) {
      const url = new URL(process.env.DATABASE_URL ?? '');
      url.searchParams.set('options', '-c TimeZone=' + zone);
      const db = new PrismaService({ datasourceUrl: url.toString() });
      try {
        expect(await db.$queryRaw`SELECT current_setting('TimeZone') AS tz`).toEqual([
          { tz: zone },
        ]);
        const ledger = new LedgerQueryService(
          db,
          app.get(AuthzService),
          app.get(RbacService),
          new AppIdentityResolver(db),
        );
        const segments = [];
        for (const f of fixtures) {
          const read = async (entryKey: string) =>
            (await ledger.listForCurrentMember({ page: 1, pageSize: 1, entryKey }, f.actor))
              .items[0].attendanceSegments;
          segments.push(await read(f.service.entryKey));
          expect(await read(f.points.entryKey)).toEqual([]);
        }
        counts.push(segments.slice(0, 3).filter((v) => v?.length === 1).length);
        allIntervals.push(segments);
      } finally {
        await db.$disconnect();
      }
    }
    expect(counts).toEqual([3, 3, 3]);
    for (const segments of allIntervals)
      expect(segments).toEqual(
        fixtures.map((f) =>
          f.visible
            ? [
                {
                  checkInAt: f.segment.checkInAt,
                  checkOutAt: f.segment.checkOutAt,
                  closeKind: 'check_out',
                },
              ]
            : [],
        ),
      );
    for (const f of fixtures.slice(0, 3)) {
      const auth = (await loginAs(app, f.actor.username)).authHeader;
      const detail = await request(httpServer(app))
        .get('/api/app/v1/my/participation-ledger')
        .set('Authorization', auth)
        .query({ entryKey: f.service.entryKey })
        .expect(200);
      expect(detail.body.data.items[0]).toMatchObject({
        attendanceSegments: [
          {
            checkInAt: f.start.toISOString(),
            checkOutAt: f.segment.checkOutAt!.toISOString(),
            closeKind: 'check_out',
          },
        ],
      });
      for (const axis of ['members/' + f.memberId, 'activities/' + activity.id]) {
        const result = await request(httpServer(app))
          .get('/api/admin/v1/' + axis + '/participation-ledger')
          .set('Authorization', adminAuth)
          .query({ page: 1, pageSize: 50 })
          .expect(200);
        expect(result.body.data.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ entryKey: f.service.entryKey }),
            expect.objectContaining({ entryKey: f.points.entryKey }),
          ]),
        );
      }
    }
    expect(await readLedger()).toEqual(entries);
  });
});
