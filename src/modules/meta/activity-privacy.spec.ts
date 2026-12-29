import { Role, UserStatus } from '@prisma/client';
import { MetaService } from './meta.service';

it('filters private titles before resolving activity references for super admins', async () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const service = new MetaService(
    { activity: { findMany } } as never,
    { can: () => true } as never,
    {} as never,
  );
  const user = {
    id: 'admin',
    username: 'fixture',
    memberId: 'member',
    role: Role.SUPER_ADMIN,
    status: UserStatus.ACTIVE,
  };
  await service.resolveLabels(user, { refs: [{ type: 'activity', id: 'private' }] });
  expect(findMany.mock.calls[0]).toMatchObject([
    {
      where: {
        id: { in: ['private'] },
        AND: {
          OR: [
            { statusCode: { notIn: ['draft', 'archived', 'cancelled'] } },
            { statusCode: 'archived', archivedFromStatusCode: { not: 'draft' } },
            { statusCode: 'cancelled', publishedAt: { not: null } },
            { initiatorMemberId: 'member' },
          ],
        },
      },
    },
  ]);
});
