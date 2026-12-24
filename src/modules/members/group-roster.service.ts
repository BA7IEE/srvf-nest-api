import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AuthzService } from '../authz/authz.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { GroupRosterQueryService, type RosterScope } from './group-roster-query.service';

type Surface = 'admin' | 'app';
type Search = { keyword?: string; page: number; pageSize: number };
const snapshot = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const contactEvent = 'member.roster-contact.read';
const contactLimit = 20;

@Injectable()
export class GroupRosterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: AuthzService,
    private readonly identity: AppIdentityResolver,
    private readonly queries: GroupRosterQueryService,
    private readonly audits: AuditLogsService,
  ) {}

  options(user: CurrentUserPayload, surface: Surface) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.actor(tx, user, surface);
      return actor ? this.allowedGroups(tx, actor, new Date()) : [];
    }, snapshot);
  }

  supervisedOptions(user: CurrentUserPayload, surface: Surface) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.actor(tx, user, surface);
      if (!actor) return [];
      const scopes = await this.authz.supervisedRosterScopes(actor, tx);
      return this.queries.supervisedOptions(tx, scopes);
    }, snapshot);
  }

  list(user: CurrentUserPayload, surface: Surface, id: string, query: Search) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const scope = await this.scope(tx, user, surface, 'group', id, now, false);
      if (!scope || scope.kind !== 'group') throw new BizException(BizCode.RBAC_FORBIDDEN);
      this.assertOffset(query);
      const result = await this.queries.list(tx, scope, query, now);
      return {
        ...result,
        items: result.items.map((item) => ({ ...item, groupName: scope.groupName })),
      };
    }, snapshot);
  }

  listSupervised(user: CurrentUserPayload, surface: Surface, id: string, query: Search) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const scope = await this.scope(tx, user, surface, 'supervision', id, now, false);
      if (!scope) throw new BizException(BizCode.RBAC_FORBIDDEN);
      this.assertOffset(query);
      return this.queries.list(tx, scope, query, now);
    }, snapshot);
  }

  async contact(
    user: CurrentUserPayload,
    surface: Surface,
    kind: RosterScope['kind'],
    id: string,
    memberNo: string,
    meta: AuditMeta,
  ) {
    const result = await this.prisma.$transaction(async (tx) => {
      // 所有实例、两端、两种身份共用额度。竞争时立即拒绝，不能排队后用旧快照读取。
      const [lock] = await tx.$queryRaw<Array<{ ok: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext('member.roster-contact.read'), hashtext(${user.id})) AS ok`;
      if (!lock?.ok) throw new BizException(BizCode.TOO_MANY_REQUESTS);
      const now = new Date();
      const recent = await tx.auditLog.count({
        where: {
          actorUserId: user.id,
          event: contactEvent,
          createdAt: { gte: new Date(now.getTime() - 60_000) },
        },
      });
      if (recent >= contactLimit) throw new BizException(BizCode.TOO_MANY_REQUESTS);
      const scope = await this.scope(tx, user, surface, kind, id, now, true);
      const target = scope ? await this.queries.contact(tx, scope, memberNo, now) : null;
      // 只记录服务端确认过的标识，不记录请求中的编号、号码、个人档案或失败条件。
      await this.audits.log({
        tx,
        meta,
        event: contactEvent,
        actorUserId: user.id,
        actorRoleSnap: user.role,
        resourceType: 'member',
        resourceId: target?.id ?? null,
        extra: {
          surface,
          source: kind,
          organizationId: scope ? id : null,
          outcome: target ? 'allowed' : 'denied',
        },
      });
      return target ? { mobile: target.mobile } : null;
    }, snapshot);
    if (!result) throw new BizException(BizCode.RBAC_FORBIDDEN);
    return result;
  }

  private assertOffset(query: Search) {
    if (!Number.isSafeInteger(query.page) || (query.page - 1) * query.pageSize > 2147483647)
      throw new BizException(BizCode.BAD_REQUEST);
  }

  private async actor(tx: Prisma.TransactionClient, user: CurrentUserPayload, surface: Surface) {
    const actor = await loadActiveUserIdentityInTx(tx, user.id);
    if (!actor || actor.memberId !== user.memberId || actor.role !== user.role)
      throw new BizException(BizCode.UNAUTHORIZED);
    if (!(await this.identity.resolve(actor, tx)).canUseApp || !actor.memberId) {
      if (surface === 'app') throw new BizException(BizCode.FORBIDDEN);
      return null;
    }
    return { ...actor, memberId: actor.memberId };
  }

  private async scope(
    tx: Prisma.TransactionClient,
    user: CurrentUserPayload,
    surface: Surface,
    kind: RosterScope['kind'],
    id: string,
    now: Date,
    contact: boolean,
  ): Promise<RosterScope | null> {
    const actor = await this.actor(tx, user, surface);
    if (!actor) return null;
    const ref = { type: 'organization', id } as const;
    const code = kind === 'group' ? 'member.read.group-roster' : 'member.read.record';
    if (!(await this.authz.can(actor, code, ref, tx))) return null;
    if (contact && !(await this.authz.can(actor, 'member.read.roster-contact', ref, tx)))
      return null;
    if (kind === 'group') {
      const [group] = await this.allowedGroups(tx, actor, now, id, contact);
      return group?.groupId === id ? { kind, ...group } : null;
    }
    const scopes = await this.authz.supervisedRosterScopes(actor, tx, contact, now);
    const [org] = await this.queries.supervisedOptions(tx, scopes, id);
    return org?.organizationId === id ? { kind, ...org } : null;
  }

  private async allowedGroups(
    tx: Prisma.TransactionClient,
    actor: CurrentUserPayload & { memberId: string },
    now: Date,
    id?: string,
    contact = false,
  ) {
    const positions = await this.authz.groupRosterPositions(actor, tx, contact, now);
    if (!positions.leaders.length && !positions.deputies.length) return [];
    return this.queries.groups(tx, actor.memberId, positions, now, id);
  }
}
