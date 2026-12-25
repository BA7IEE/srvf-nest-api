import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MemberStatus,
  Prisma,
  Role,
  UserStatus,
  type MemberAccountGrantItem,
} from '@prisma/client';
import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import type { JwtConfig } from '../../config/jwt.config';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AuthzService } from '../authz/authz.service';
import { loadActiveUserIdentityInTx } from '../users/user-active-identity.query';
import { lockMemberLifecycle } from './member-lifecycle-lock';
import { MembersQueryService } from './members-query.service';
import type {
  BulkGrantAccountItemDto,
  BulkGrantMemberAccountsDto,
  GrantAccountReviewDto,
  GrantAccountReviewResultDto,
} from './members.dto';

type Tx = Prisma.TransactionClient;
type Actor = CurrentUserPayload;
type Intent = BulkGrantAccountItemDto;
type Result = GrantAccountReviewResultDto;
type Status = Result['status'];
export type GrantAttempt = {
  operationHash: string;
  expected: 'pending' | 'retrying';
};
const action = 'member.grant.account';
const throttleEvent = 'member.account-grant.throttled';
const reviewEvent = 'member.account-grant.review';
// 即便进程在交接前终止，旧执行者也只能在本批受理后的有限时间内领取下一行。
const dispatchWindow = 15 * 60_000;
const resumeWindow = 5 * 60_000;
const hashKey = (key: string) => createHash('sha256').update(key.toLowerCase()).digest('hex');

function emptyResult(status: Status): Result {
  return {
    status,
    userId: null,
    matched: false,
    markedVerified: null,
    occupied: null,
    isolated: null,
    active: null,
    canResume: false,
  };
}

// 只为自带批次标识的请求保留受控进度。旧账户、登录、换号和认证均不消费回执。
// 受理与逐行办理分离，意外中断时始终能区分已入账、明确失败和未确认行。
@Injectable()
export class MemberGrantReceiptService {
  private readonly key: Buffer;

  constructor(
    private readonly db: PrismaService,
    private readonly authz: AuthzService,
    private readonly members: MembersQueryService,
    private readonly audit: AuditLogsService,
    config: ConfigService,
  ) {
    const jwt = config.get<JwtConfig>('jwt');
    if (!jwt?.secret) throw new Error('jwt.config 未加载');
    // 域分离的服务端密钥。轮换后旧批次只能人工复核，不回退为无密钥的号码摘要。
    this.key = Buffer.from(
      hkdfSync('sha256', jwt.secret, 'srvf.member-account-grant.v1', 'batch-item', 32),
    );
  }

  private tag(actor: Actor, operationHash: string, item: Intent) {
    return createHmac('sha256', this.key)
      .update(
        JSON.stringify([
          operationHash,
          actor.id,
          actor.role,
          actor.memberId,
          item.memberId,
          item.phone,
        ]),
      )
      .digest('hex');
  }

  private owned(
    row: MemberAccountGrantItem | null,
    actor: Actor,
    operationHash: string,
    item: Intent,
  ): row is MemberAccountGrantItem {
    return (
      !!row &&
      row.actorUserId === actor.id &&
      row.operationHash === operationHash &&
      row.memberId === item.memberId &&
      /^[0-9a-f]{64}$/.test(row.intentTag) &&
      timingSafeEqual(Buffer.from(row.intentTag), Buffer.from(this.tag(actor, operationHash, item)))
    );
  }

  private async identity(tx: Tx, authenticated: Actor) {
    const actor = await loadActiveUserIdentityInTx(tx, authenticated.id);
    if (!actor || actor.role !== authenticated.role || actor.memberId !== authenticated.memberId)
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    return actor;
  }

  async begin(
    dto: BulkGrantMemberAccountsDto,
    actor: Actor,
    meta: AuditMeta,
  ): Promise<GrantAttempt | undefined> {
    if (!dto.operationKey) {
      if (dto.resume !== undefined) throw new BizException(BizCode.BAD_REQUEST);
      return undefined;
    }
    const operationHash = hashKey(dto.operationKey);
    const ids = dto.items.map((row) => row.memberId);
    if (
      new Set(ids).size !== ids.length ||
      new Set(dto.items.map((row) => row.phone)).size !== ids.length
    )
      throw new BizException(BizCode.BAD_REQUEST);
    if (dto.resume) {
      if (dto.items.length !== 1) throw new BizException(BizCode.BAD_REQUEST);
      await this.inspect(operationHash, dto.items[0], actor, meta, true);
      return { operationHash, expected: 'retrying' };
    }
    await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
      const operator = await this.identity(tx, actor);
      const scope = await this.authz.getVisibleOrganizationScope(operator, action, tx);
      if (!scope.hasPermission) throw new BizException(BizCode.RBAC_FORBIDDEN);
      const filter = await this.members.buildOrganizationScopeFilter(scope, undefined, undefined);
      const found = await tx.member.count({
        where: notDeletedWhere<Prisma.MemberWhereInput>({ ...filter, id: { in: ids } }),
      });
      if (found !== ids.length) throw new BizException(BizCode.RBAC_FORBIDDEN);
      // 行号从一开始，整批一起保留。两批即使目标完全不重叠，复用标识也会冲突。
      try {
        await tx.memberAccountGrantItem.createMany({
          data: dto.items.map((item, i) => ({
            operationHash,
            ordinal: i + 1,
            actorUserId: operator.id,
            memberId: item.memberId,
            intentTag: this.tag(operator, operationHash, item),
          })),
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
          throw new BizException(BizCode.MEMBER_ACCOUNT_BATCH_CONFLICT);
        throw error;
      }
      await this.audit.log({
        tx,
        actorUserId: operator.id,
        actorRoleSnap: operator.role,
        meta: { ...meta, ua: null },
        event: 'member.account-grant.begin',
        resourceType: 'member_account_grant',
        resourceId: null,
        extra: { count: ids.length, operation: 'begin', batchRef: operationHash.slice(0, 20) },
      });
    });
    return { operationHash, expected: 'pending' };
  }

  // 只在原执行循环已异常终止时交接剩余行。进程整体中断或 DB 不可用则等待受理租期结束。
  async interrupt(actor: Actor, attempt: GrantAttempt) {
    if (attempt.expected !== 'pending') return;
    await this.db.memberAccountGrantItem.updateMany({
      where: { operationHash: attempt.operationHash, actorUserId: actor.id, stage: 'pending' },
      data: { stage: 'interrupted' },
    });
  }

  private async dbNow(tx: Tx) {
    const [{ now }] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    return now;
  }

  // 当前调用者已取得目标 Member 锁。回执从不转移给另一位操作人或另一号码。
  async requireItem(tx: Tx, actor: Actor, item: Intent, attempt: GrantAttempt) {
    const row = await this.find(tx, attempt.operationHash, item.memberId);
    if (!this.owned(row, actor, attempt.operationHash, item) || row.stage !== attempt.expected)
      throw new BizException(BizCode.MEMBER_ACCOUNT_BATCH_CONFLICT);
    const now = await this.dbNow(tx);
    const start = attempt.expected === 'pending' ? row.createdAt : row.reviewedAt;
    const timeout = attempt.expected === 'pending' ? dispatchWindow : resumeWindow;
    if (!start || now.getTime() - start.getTime() >= timeout)
      throw new BizException(BizCode.MEMBER_ACCOUNT_BATCH_CONFLICT);
  }

  private find(tx: Tx, operationHash: string, memberId: string) {
    return tx.memberAccountGrantItem.findUnique({
      where: { operationHash_memberId: { operationHash, memberId } },
    });
  }

  async granted(
    tx: Tx,
    actor: Actor,
    memberId: string,
    attempt: GrantAttempt,
    userId: string,
    verifiedAt: Date,
  ) {
    const result = await tx.memberAccountGrantItem.updateMany({
      where: {
        operationHash: attempt.operationHash,
        memberId,
        actorUserId: actor.id,
        stage: attempt.expected,
      },
      data: { stage: 'granted', grantedUserId: userId, verifiedAt },
    });
    if (result.count !== 1) throw new BizException(BizCode.MEMBER_ACCOUNT_BATCH_CONFLICT);
  }

  // 单行预期业务拒绝是在该行事务回滚后记录的。不能覆盖已经成功或已复核的回执。
  async blocked(actor: Actor, memberId: string, attempt: GrantAttempt, error: BizException) {
    await this.db.memberAccountGrantItem.updateMany({
      where: {
        operationHash: attempt.operationHash,
        memberId,
        actorUserId: actor.id,
        stage: attempt.expected,
      },
      data: { stage: error.biz === BizCode.PHONE_ALREADY_BOUND ? 'occupied' : 'blocked' },
    });
  }

  async review(item: GrantAccountReviewDto, actor: Actor, meta: AuditMeta): Promise<Result> {
    return this.inspect(hashKey(item.operationKey), item, actor, meta, false);
  }

  // 核对与显式恢复共享同一人额度。ReadCommitted 下每次等待锁结束后均可看到前一事务的结果。
  private async inspect(
    operationHash: string,
    item: Intent,
    actor: Actor,
    meta: AuditMeta,
    resume: boolean,
  ): Promise<Result> {
    const result = await this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
        const [clock] = await tx.$queryRaw<Array<{ ok: boolean; now: Date }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${reviewEvent}),hashtext(${actor.id})) AS ok,
               transaction_timestamp() AS now`;
        if (!clock?.ok) throw new BizException(BizCode.TOO_MANY_REQUESTS);
        const window = {
          actorUserId: actor.id,
          event: reviewEvent,
          createdAt: { gte: new Date(clock.now.getTime() - 60_000) },
        };
        if ((await tx.auditLog.count({ where: window })) >= 30) {
          if (
            !(await tx.auditLog.findFirst({
              where: { ...window, event: throttleEvent },
              select: { id: true },
            }))
          ) {
            await this.audit.log({
              tx,
              actorUserId: actor.id,
              actorRoleSnap: actor.role,
              meta: { ...meta, ua: null },
              event: throttleEvent,
              success: false,
              resourceType: 'member_account_grant',
              resourceId: null,
            });
          }
          return 'throttled' as const;
        }

        const row = await this.authorized(tx, actor, operationHash, item);
        const response = row ? await this.inspectRow(tx, row, item, resume) : null;
        const conflict = resume && !response?.canResume;
        await this.audit.log({
          tx,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          meta: { ...meta, ua: null },
          event: reviewEvent,
          resourceType: 'member',
          resourceId: row?.memberId ?? null,
          success: response && !conflict ? undefined : false,
          extra: {
            operation: resume ? 'resume' : 'review',
            ...(row ? { batchRef: operationHash.slice(0, 20) } : {}),
            outcome: !row ? 'denied' : conflict ? 'conflict' : response?.status,
          },
        });
        if (row) {
          // 读和审计可能等待其他事务。失权时撤销本次状态变更和成功审计，不交付结果。
          const current = await this.identity(tx, actor);
          if (!(await this.authz.can(current, action, { type: 'member', id: item.memberId }, tx)))
            throw new BizException(BizCode.RBAC_FORBIDDEN);
        }
        return response;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
    if (result === 'throttled') throw new BizException(BizCode.TOO_MANY_REQUESTS);
    if (!result) throw new BizException(BizCode.RBAC_FORBIDDEN);
    if (resume && !result.canResume) throw new BizException(BizCode.MEMBER_ACCOUNT_BATCH_CONFLICT);
    return result;
  }

  // 先校验操作凭据再锁队员。无权、批次未知、异人、异号、异对象不区分，也不查询输入的号码。
  private async authorized(tx: Tx, actor: Actor, operationHash: string, item: Intent) {
    if (!this.owned(await this.find(tx, operationHash, item.memberId), actor, operationHash, item))
      return null;
    await lockMemberLifecycle(tx, item.memberId);
    const current = await loadActiveUserIdentityInTx(tx, actor.id);
    if (
      !current ||
      current.role !== actor.role ||
      current.memberId !== actor.memberId ||
      !(await this.authz.can(current, action, { type: 'member', id: item.memberId }, tx))
    )
      return null;
    const row = await this.find(tx, operationHash, item.memberId);
    return this.owned(row, current, operationHash, item) ? row : null;
  }

  private async inspectRow(
    tx: Tx,
    row: MemberAccountGrantItem,
    item: Intent,
    resume: boolean,
  ): Promise<Result> {
    if (resume && row.stage !== 'reviewed') return emptyResult('manual');
    if (row.stage === 'granted') return this.confirmGranted(tx, row, item);
    // 拒绝结果是受理当时的事实，不允许经办人借历史冲突持续跟踪别人的号码。
    if (row.stage === 'occupied') return emptyResult('occupied');
    if (row.stage === 'blocked') return emptyResult('blocked');
    if (!['pending', 'interrupted', 'reviewed'].includes(row.stage)) return emptyResult('manual');

    const now = await this.dbNow(tx);
    if (row.stage === 'pending' && now.getTime() - row.createdAt.getTime() < dispatchWindow)
      return emptyResult('processing');
    const reviewedAt = row.reviewedAt ?? now;
    const elapsed = now.getTime() - reviewedAt.getTime();
    const { operationHash, memberId } = row;
    const eligible =
      elapsed >= 0 &&
      elapsed < resumeWindow &&
      (await tx.member.findFirst({
        where: notDeletedWhere({ id: memberId, status: MemberStatus.ACTIVE }),
        select: { id: true },
      })) &&
      !(await tx.user.findFirst({ where: { memberId }, select: { id: true } }));
    // 复核绝不查请求号码。仅在原经办人明确恢复、办理实际开户时检查唯一性。
    const stage = !eligible ? 'blocked' : resume ? 'retrying' : 'reviewed';
    // 原请求若在锁后迟到，只能看到非 pending。显式恢复独立提交 retrying，二次中断转人工。
    const transition = await tx.memberAccountGrantItem.updateMany({
      where: { operationHash, memberId, stage: row.stage },
      data: { stage, reviewedAt },
    });
    if (!transition.count) return emptyResult('manual');
    if (!eligible) return emptyResult('blocked');
    return { ...emptyResult('not_applied'), canResume: true };
  }

  private async confirmGranted(tx: Tx, row: MemberAccountGrantItem, item: Intent): Promise<Result> {
    // 查的是原账号与原队员的同一条有效绑定，既不回退到档案，也不返回换绑后的用户或号码。
    const user = await tx.user.findFirst({
      where: { id: row.grantedUserId!, memberId: row.memberId, deletedAt: null },
      select: {
        role: true,
        status: true,
        phone: true,
        phoneVerifiedAt: true,
        loginSecurity: { select: { phoneChangeHold: true } },
        member: { select: { status: true, deletedAt: true } },
      },
    });
    if (!user || !user.member || user.member.deletedAt) return emptyResult('changed');
    const same = user.phone === item.phone;
    const active = user.status === UserStatus.ACTIVE && user.member.status === MemberStatus.ACTIVE;
    const isolated = user.loginSecurity?.phoneChangeHold ?? false;
    const matched =
      same && !!row.verifiedAt && user.phoneVerifiedAt?.getTime() === row.verifiedAt.getTime();
    const ok = matched && active && !isolated && user.role === Role.USER;
    return {
      status: ok ? 'granted' : 'changed',
      userId: ok ? row.grantedUserId : null,
      matched,
      markedVerified: same ? !!user.phoneVerifiedAt : null,
      occupied: same ? true : null,
      active,
      isolated,
      canResume: false,
    };
  }
}
