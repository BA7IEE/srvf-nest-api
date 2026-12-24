import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { GroupRosterQueryService } from './group-roster-query.service';

type Surface = 'admin' | 'app';
type Search = { keyword?: string; page: number; pageSize: number };

@Injectable()
export class GroupRosterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly identity: AppIdentityResolver,
    private readonly queries: GroupRosterQueryService,
  ) {}

  options(user: CurrentUserPayload, surface: Surface) {
    return this.prisma.$transaction((tx) => this.allowedGroups(tx, user, surface, new Date()), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  list(user: CurrentUserPayload, surface: Surface, id: string, query: Search) {
    return this.prisma.$transaction(
      async (tx) => {
        const now = new Date();
        const [group] = await this.allowedGroups(tx, user, surface, now, id);
        if (!group || group.groupId !== id) throw new BizException(BizCode.RBAC_FORBIDDEN);
        if (!Number.isSafeInteger(query.page) || (query.page - 1) * query.pageSize > 2147483647)
          throw new BizException(BizCode.BAD_REQUEST);
        return this.queries.list(tx, group, query, now);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async allowedGroups(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    surface: Surface,
    now: Date,
    id?: string,
  ) {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor || actor.memberId !== user.memberId) throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identity.resolve(actor, tx)).canUseApp || !actor.memberId) {
      if (surface === 'app') throw new BizException(BizCode.FORBIDDEN);
      return [];
    }
    if (
      id &&
      !(await this.authz.can(actor, 'member.read.group-roster', { type: 'organization', id }, tx))
    ) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    const positions = await this.authz.groupRosterPositions(actor, tx);
    if (!positions.leaders.length && !positions.deputies.length) return [];
    return this.queries.groups(tx, actor.memberId, positions, now, id);
  }
}
