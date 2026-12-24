import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/database/prisma.service';
import { assertTestDatabaseUrl } from '../setup/test-db';
import { LedgerQueryService } from '../../src/modules/activities/ledger-query.service';
import { AuthzService } from '../../src/modules/authz/authz.service';
import { RbacService } from '../../src/modules/permissions/rbac.service';
import { AppIdentityResolver } from '../../src/modules/users/app-identity.resolver';

// Independent, read-only consumers of the very same rows. Never change the database default.
export async function readInLedgerTimezones<T>(
  app: INestApplication,
  read: (ledger: LedgerQueryService) => Promise<T>,
): Promise<T[]> {
  assertTestDatabaseUrl(process.env.DATABASE_URL);
  const results: T[] = [];
  for (const zone of ['Asia/Shanghai', 'UTC', 'Asia/Shanghai']) {
    const url = new URL(process.env.DATABASE_URL ?? '');
    url.searchParams.set('options', '-c TimeZone=' + zone);
    const db = new PrismaService({ datasourceUrl: url.toString() });
    try {
      expect(await db.$queryRaw`SELECT current_setting('TimeZone') AS tz`).toEqual([{ tz: zone }]);
      results.push(
        await read(
          new LedgerQueryService(
            db,
            app.get(AuthzService),
            app.get(RbacService),
            new AppIdentityResolver(db),
          ),
        ),
      );
    } finally {
      await db.$disconnect();
    }
  }
  return results;
}
