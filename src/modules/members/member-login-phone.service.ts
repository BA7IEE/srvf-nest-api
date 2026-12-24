import { Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { runMemberLinearizedTransaction } from '../../common/prisma/member-advisory-lock.util';
import { PrismaService } from '../../database/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { lockAuthSessionUser } from '../auth/auth-session-lock';
import { StepUpAction } from '../auth/auth.dto';
import { IdentityStepUpService } from '../auth/identity-step-up.service';
import { lockLoginPhones, revokeLoginCredentials } from '../auth/login-revocation';
import { AuthzService } from '../authz/authz.service';
import { LastAdminProtectionPolicy } from '../permissions/last-admin-protection.policy';
import { isPrivilegedRole } from '../permissions/role-delegation.policy';
import { SmsCodeService } from '../sms/sms-code.service';
import { maskPhone, SMS_CODE_MAX_ATTEMPTS } from '../sms/sms.constants';
import { phoneIsolationVersion } from '../users/phone-isolation-precondition';
import { maskOpenid } from '../wechat/wechat.constants';
import { maskWecomUserId } from '../wecom/wecom.constants';
import { WECOM_IDENTITY_STATUS } from '../wecom/wecom.types';
import { BCRYPT_SALT_ROUNDS, MemberAccessService, type PrismaTx } from './member-access.service';
import { lockMemberLifecycle } from './member-lifecycle-lock';
import {
  type MemberPhoneChangeDto,
  type MemberPhoneIsolationDto,
  type MemberPhoneReviewResponseDto,
  PhoneChangeReason,
  PhoneChangeStatus,
} from './member-login-phone.dto';

const digest = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function intent(actorId: string, id: string, userId: string, dto: MemberPhoneChangeDto) {
  const changeKey = digest(actorId, id, userId, dto.operationKey);
  return {
    userId,
    changeKey,
    changeContextHash: digest(
      changeKey,
      dto.expectedVersion,
      dto.memberNo,
      dto.reason,
      dto.identityCheck,
      dto.accessReviewed,
      dto.phone,
      dto.stepUpToken,
    ),
  };
}

@Injectable()
export class MemberLoginPhoneService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MemberAccessService,
    private readonly authz: AuthzService,
    private readonly lastAdmin: LastAdminProtectionPolicy,
    private readonly steps: IdentityStepUpService,
    private readonly sms: SmsCodeService,
    private readonly audit: AuditLogsService,
  ) {}

  async review(
    id: string,
    actor: CurrentUserPayload,
    key?: string,
  ): Promise<MemberPhoneReviewResponseDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const { target, preview } = await this.load(tx, id, actor);
        const verification = key
          ? await this.status(tx, digest(actor.id, id, target.id, key))
          : PhoneChangeStatus.NONE;
        return { ...preview, verification };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async isolate(
    id: string,
    actor: CurrentUserPayload,
    dto: MemberPhoneIsolationDto,
    meta: AuditMeta,
  ) {
    return runMemberLinearizedTransaction(this.prisma, async (tx) => {
      const { target, preview } = await this.load(tx, id, actor, dto, 'isolate');
      if (preview.isolated) throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
      await this.lastAdmin.assertCanDeactivateOpsAdminUser(tx, target.id);
      await revokeLoginCredentials(tx, target.id);
      await tx.user.update({
        where: { id: target.id },
        data: { status: 'DISABLED', loginSecurity: { update: { phoneChangeHold: true } } },
        select: { id: true },
      });
      const revoked = await this.revokeRefresh(tx, target.id);
      await this.audit.log({
        tx,
        meta,
        actorUserId: actor.id,
        actorRoleSnap: actor.role,
        event: 'phone.isolate.by-admin',
        resourceType: 'user',
        resourceId: target.id,
        before: { status: target.status, phone: preview.maskedPhone },
        after: { status: 'DISABLED', isolated: true },
        extra: { memberId: id, reason: PhoneChangeReason.SUSPECTED, refreshTokensRevoked: revoked },
      });
      return null;
    });
  }

  async requestCode(
    id: string,
    actor: CurrentUserPayload,
    dto: MemberPhoneChangeDto,
    meta: AuditMeta,
  ) {
    if (actor.role !== Role.SUPER_ADMIN) throw new BizException(BizCode.RBAC_FORBIDDEN);
    return this.access.runWithUniqueConstraintGuard(() =>
      this.sms.issue({
        purpose: 'MEMBER_PHONE_CHANGE',
        phone: dto.phone,
        ip: meta.ip,
        userId: null,
        authorizeChange: async (tx) => {
          const { target, preview } = await this.load(tx, id, actor, dto, 'send');
          await this.checkChange(tx, preview, dto);
          const challenge = intent(actor.id, id, target.id, dto);
          if (
            await tx.smsVerificationCode.findUnique({
              where: { changeKey: challenge.changeKey },
              select: { id: true },
            })
          )
            throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
          await this.audit.log({
            tx,
            meta,
            actorUserId: actor.id,
            actorRoleSnap: actor.role,
            event: 'phone.verify-request.by-admin',
            resourceType: 'user',
            resourceId: target.id,
            extra: {
              memberId: id,
              reason: dto.reason,
              identityCheck: dto.identityCheck,
              phone: maskPhone(dto.phone),
            },
          });
          return challenge;
        },
      }),
    );
  }

  async apply(id: string, actor: CurrentUserPayload, dto: MemberPhoneChangeDto, meta: AuditMeta) {
    if (actor.role !== Role.SUPER_ADMIN) throw new BizException(BizCode.RBAC_FORBIDDEN);
    // 疑似他人知道密码。先生成不可知密码，不在持锁期间做 bcrypt，不发临时密码。
    const passwordHash =
      dto.reason === PhoneChangeReason.SUSPECTED
        ? await bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_SALT_ROUNDS)
        : undefined;
    return this.access.runWithUniqueConstraintGuard(() =>
      runMemberLinearizedTransaction(this.prisma, async (tx) => {
        const { target, preview } = await this.load(tx, id, actor, dto, 'apply');
        await this.checkChange(tx, preview, dto);
        const challenge = intent(actor.id, id, target.id, dto);
        const codeId = await this.claim(tx, dto.phone, challenge);
        await revokeLoginCredentials(tx, target.id, { phone: dto.phone, codeId });
        const now = new Date();
        await tx.user.update({
          where: { id: target.id },
          data: {
            phone: dto.phone,
            phoneVerifiedAt: now,
            loginSecurity: { update: { phoneChangeHold: false } },
            passwordHash,
          },
          select: { id: true },
        });
        const revoked = await this.revokeRefresh(tx, target.id);
        await this.audit.log({
          tx,
          meta,
          actorUserId: actor.id,
          actorRoleSnap: actor.role,
          event: 'phone.change.by-admin',
          resourceType: 'user',
          resourceId: target.id,
          before: { phone: preview.maskedPhone, status: target.status },
          after: { phone: maskPhone(dto.phone), status: target.status },
          extra: {
            memberId: id,
            reason: dto.reason,
            identityCheck: dto.identityCheck,
            ownerCheck: 'MEMBER_SMS',
            accessReviewed: dto.accessReviewed,
            passwordInvalidated: !!passwordHash,
            wechatRetained: preview.wechatBound,
            wecomRetained: preview.wecomBound,
            refreshTokensRevoked: revoked,
          },
        });
        return null;
      }),
    );
  }

  private async load(
    tx: PrismaTx,
    id: string,
    actor: CurrentUserPayload,
    dto?: MemberPhoneIsolationDto | MemberPhoneChangeDto,
    phase: 'review' | 'isolate' | 'send' | 'apply' = 'review',
  ) {
    if (actor.role !== Role.SUPER_ADMIN || actor.memberId === id)
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    if (dto) {
      if (phase === 'isolate') await this.lastAdmin.acquireOpsAdminInvariantLock(tx);
      await lockMemberLifecycle(tx, id);
      const link = await tx.user.findFirst({
        where: { memberId: id, deletedAt: null },
        select: { id: true },
      });
      for (const userId of [actor.id, ...(link ? [link.id] : [])].sort()) {
        await lockAuthSessionUser(tx, userId);
      }
    }
    const operator = await tx.user.findFirst({
      where: { id: actor.id, deletedAt: null, status: 'ACTIVE', role: 'SUPER_ADMIN' },
      select: {
        id: true,
        username: true,
        memberId: true,
        status: true,
        role: true,
        passwordHash: true,
        phone: true,
        phoneVerifiedAt: true,
        loginSecurity: { select: { loginValidFrom: true } },
        openid: true,
        deletedAt: true,
      },
    });
    if (
      !operator ||
      operator.memberId === id ||
      !(await this.authz.can(actor, 'member.change.login-phone', { type: 'member', id }, tx)) ||
      !(await tx.permission.findUnique({
        where: { code: 'member.change.login-phone' },
        select: { id: true },
      }))
    ) {
      throw new BizException(BizCode.RBAC_FORBIDDEN);
    }
    if (dto) this.steps.verifyProof(dto.stepUpToken, operator, StepUpAction.MEMBER_PHONE_CHANGE);
    const member = await tx.member.findFirst({
      where: { id, deletedAt: null },
      select: { memberNo: true, realName: true, status: true, updatedAt: true },
    });
    if (!member) throw new BizException(BizCode.MEMBER_NOT_FOUND);
    if (member.status !== 'ACTIVE') throw new BizException(BizCode.MEMBER_INACTIVE);
    const target = await tx.user.findFirst({
      where: { memberId: id, deletedAt: null },
      select: {
        id: true,
        username: true,
        memberId: true,
        status: true,
        role: true,
        passwordHash: true,
        phone: true,
        phoneVerifiedAt: true,
        openid: true,
        deletedAt: true,
        wecomIdentityVersion: true,
        loginSecurity: { select: { loginValidFrom: true, phoneChangeHold: true } },
      },
    });
    if (!target) throw new BizException(BizCode.MEMBER_HAS_NO_LINKED_USER);
    if (target.id === actor.id || target.role !== 'USER' || !target.phone) {
      throw new BizException(BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE);
    }
    // 先等待号码和核验行，再拿角色锁。锁后复查权限版本、授权范围及二次验证时效。
    if (dto && 'phone' in dto) {
      await lockLoginPhones(tx, phase === 'apply' ? [target.phone, dto.phone] : [dto.phone]);
      if (phase === 'apply') {
        const key = intent(actor.id, id, target.id, dto).changeKey;
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM "sms_verification_codes" WHERE "changeKey" = ${key} FOR UPDATE`,
        );
      }
    }
    const grants = await this.authz.activeGrantsForIdentityReview(
      {
        id: target.id,
        username: target.username,
        memberId: target.memberId,
        status: target.status,
        role: target.role,
      },
      tx,
    );
    const ids = [...new Set(grants.map((grant) => grant.roleId))].sort();
    if (dto && ids.length) {
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "roles" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR SHARE`,
      );
    }
    const roles = await tx.rbacRole.findMany({
      where: { id: { in: ids }, deletedAt: null },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        code: true,
        displayName: true,
        permissionRevision: true,
        rolePermissions: { select: { permission: { select: { code: true } } } },
      },
    });
    if (
      roles.some(
        (role) =>
          isPrivilegedRole(role) ||
          role.code === 'biz-admin' ||
          role.rolePermissions.some(({ permission }) =>
            ['member.grant.account', 'member.bind.account', 'user.update.status'].includes(
              permission.code,
            ),
          ),
      )
    ) {
      throw new BizException(BizCode.MEMBER_ACCOUNT_ROLE_NOT_MANAGEABLE);
    }
    const wecom = await tx.wecomIdentity.findFirst({
      where: { userId: target.id, status: WECOM_IDENTITY_STATUS.ACTIVE, revokedAt: null },
      select: { id: true, updatedAt: true, wecomUserId: true, boundAt: true },
    });
    if (dto) this.steps.verifyProof(dto.stepUpToken, operator, StepUpAction.MEMBER_PHONE_CHANGE);
    // lastLoginAt 会在队员登录手机端时异步写入，不以通用 User.updatedAt 判定身份变化。
    const expectedVersion = digest(
      id,
      member,
      target.username,
      this.steps.computeCredentialSnapshot(target),
      target.loginSecurity?.phoneChangeHold ?? false,
      target.wecomIdentityVersion,
      wecom,
      grants.map((g) => JSON.stringify(g)).sort(),
      roles.map((r) => [r.id, r.code, r.permissionRevision]),
    );
    if (dto && (dto.memberNo !== member.memberNo || dto.expectedVersion !== expectedVersion)) {
      throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
    }
    const preview = {
      userId: target.id,
      memberNo: member.memberNo,
      realName: member.realName,
      maskedPhone: maskPhone(target.phone),
      disabled: target.status === 'DISABLED',
      isolated: target.loginSecurity?.phoneChangeHold ?? false,
      isolationVersion: phoneIsolationVersion(actor.id, target, this.steps),
      wechatBound: !!target.openid,
      wecomBound: !!wecom,
      wechatMasked: target.openid ? maskOpenid(target.openid) : null,
      wecomMasked: wecom ? maskWecomUserId(wecom.wecomUserId) : null,
      wecomBoundAt: wecom?.boundAt ?? null,
      roleNames: roles.map((r) => r.displayName),
      expectedVersion,
    };
    return { target, preview };
  }

  private async checkChange(
    tx: PrismaTx,
    state: { disabled: boolean; isolated: boolean },
    dto: MemberPhoneChangeDto,
  ) {
    if (
      state.disabled !== state.isolated ||
      state.isolated !== (dto.reason === PhoneChangeReason.SUSPECTED)
    ) {
      throw new BizException(BizCode.MEMBER_PHONE_HOLD);
    }
    // 全局唯一，含历史软删行，不泄露占用者。
    if (await tx.user.findUnique({ where: { phone: dto.phone }, select: { id: true } })) {
      throw new BizException(BizCode.PHONE_ALREADY_BOUND);
    }
  }

  private async status(tx: PrismaTx, changeKey: string) {
    const row = await tx.smsVerificationCode.findUnique({
      where: { changeKey },
      select: {
        id: true,
        expiresAt: true,
        attempts: true,
        changeAppliedAt: true,
        consumedAt: true,
        supersededAt: true,
      },
    });
    if (!row) return PhoneChangeStatus.NONE;
    if (row.changeAppliedAt) return PhoneChangeStatus.APPLIED;
    if (row.supersededAt || row.attempts >= SMS_CODE_MAX_ATTEMPTS || row.expiresAt <= new Date())
      return PhoneChangeStatus.INVALID;
    const log = await tx.smsSendLog.findFirst({
      where: { codeId: row.id },
      select: { status: true },
    });
    if (log?.status === 'FAILED') return PhoneChangeStatus.INVALID;
    return row.consumedAt && log?.status === 'SENT'
      ? PhoneChangeStatus.VERIFIED
      : PhoneChangeStatus.PENDING;
  }

  private async claim(tx: PrismaTx, phone: string, input: ReturnType<typeof intent>) {
    const [row] = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      WITH locked AS MATERIALIZED (
        SELECT id FROM "sms_verification_codes" WHERE "changeKey" = ${input.changeKey} FOR UPDATE
      ), checked AS MATERIALIZED (
        SELECT id, clock_timestamp() AT TIME ZONE 'UTC' AS now FROM locked
      )
      UPDATE "sms_verification_codes" c SET "changeAppliedAt" = checked.now
      FROM checked
      WHERE c.id = checked.id AND c."changeKey" = ${input.changeKey} AND c."changeContextHash" = ${input.changeContextHash}
        AND c."userId" = ${input.userId} AND c.phone = ${phone} AND c.purpose = 'MEMBER_PHONE_CHANGE'
        AND c."changeAppliedAt" IS NULL AND c."supersededAt" IS NULL AND c."consumedAt" IS NOT NULL
        AND c."expiresAt" > checked.now
        AND EXISTS (SELECT 1 FROM "sms_send_logs" l WHERE l."codeId" = c.id AND l.status = 'SENT')
      RETURNING c.id`);
    if (!row) throw new BizException(BizCode.MEMBER_PHONE_CHANGE_STALE);
    return row.id;
  }

  private async revokeRefresh(tx: PrismaTx, userId: string) {
    return (
      await tx.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'admin-phone-identity-change' },
      })
    ).count;
  }
}
