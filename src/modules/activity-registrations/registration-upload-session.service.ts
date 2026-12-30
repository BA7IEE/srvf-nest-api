import { AuthzService } from '../authz/authz.service';
import { memberActivityVisibilityWhere } from '../activities/app-activity-visibility';
import { createHash, randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import {
  ActivityParticipationPolicy,
  allowsPublicApplication,
} from '../activities/activity-participation-policy';
import { InsuranceRequirementService } from '../insurances/insurance-requirement.service';
import { ActivityQualificationEvaluatorService } from './activity-qualification-evaluator.service';
import { ActivityRegistrationLifecycleService } from './activity-registration-lifecycle.service';
import { lockRegistrationAppRole } from './registration-app-admission';
import { invitationUploadUntil } from './registration-upload-invitation';
import {
  AttachmentsService,
  type RegistrationUploadAttachmentView,
} from '../attachments/attachments.service';
import type {
  AppRegistrationUploadAttachmentDto,
  AppRegistrationUploadSessionCreatedDto,
} from './dto/app/app-registration-upload-session.dto';

type PrismaTx = Prisma.TransactionClient;

const REGISTRATION_UPLOAD_SESSION_TTL_MS = 30 * 60 * 1000;
const internalOwnerType = 'registration-upload-session';

const attachmentResponseSelect = {
  id: true,
  originalName: true,
  mime: true,
  size: true,
  createdAt: true,
} as const satisfies Prisma.AttachmentSelect;

type SessionCheck = {
  activityId: string;
  sessionId: string;
  tokenHash: string;
  memberId: string;
  user: CurrentUserPayload;
};

@Injectable()
export class RegistrationUploadSessionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly participationPolicy: ActivityParticipationPolicy,
    private readonly attachments: AttachmentsService,
    private readonly authz: AuthzService,
    private readonly qualification: ActivityQualificationEvaluatorService,
    private readonly insurance: InsuranceRequirementService,
    private readonly lifecycle: ActivityRegistrationLifecycleService,
  ) {}

  async create(
    activityId: string,
    user: CurrentUserPayload,
    memberId: string,
  ): Promise<AppRegistrationUploadSessionCreatedDto> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockActivity(tx, activityId, BizCode.ACTIVITY_NOT_FOUND);
      const actor = await this.lockActor(tx, user, memberId, BizCode.ACTIVITY_NOT_FOUND);
      const form = await this.requireUploadForm(tx, activityId, memberId, actor);
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + REGISTRATION_UPLOAD_SESSION_TTL_MS);
      const session = await tx.registrationUploadSession.create({
        data: {
          activityId,
          memberId,
          formVersionId: form.id,
          tokenHash: this.hashToken(token),
          expiresAt,
          statusCode: 'active',
        },
        select: { id: true, expiresAt: true },
      });
      return { id: session.id, token, expiresAt: session.expiresAt, formVersion: form.version };
    });
  }

  async upload(input: {
    activityId: string;
    sessionId: string;
    token: string;
    file: { originalName: string; mime: string; size: number; buffer: Buffer };
    user: CurrentUserPayload;
    memberId: string;
    auditMeta: AuditMeta;
  }): Promise<AppRegistrationUploadAttachmentDto> {
    if (!input.token || typeof input.token !== 'string') {
      throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
    }
    const check: SessionCheck = {
      activityId: input.activityId,
      sessionId: input.sessionId,
      tokenHash: this.hashToken(input.token),
      memberId: input.memberId,
      user: input.user,
    };

    // Recheck before storage work, before preparing its intent, and after external I/O.
    const guarded = await this.prisma.$transaction((tx) => this.lockAndVerifySession(tx, check));
    if (guarded.existing) return this.toDto(guarded.existing);

    // All configuration, MIME/size/PII and magic-byte work is outside a transaction. The opaque
    // handle contains the only generated key/locator and cannot be forged by this module.
    const validated = await this.attachments.validateRegistrationUploadOutsideTransactionTrusted({
      sessionId: guarded.verified.id,
      originalName: input.file.originalName,
      mime: input.file.mime,
      size: input.file.size,
      body: input.file.buffer,
      uploadedByUserId: input.user.id,
      user: input.user,
      expiresAt: guarded.verified.expiresAt,
    });

    const preparedOrExisting = await this.prisma.$transaction(async (tx) => {
      const { existing } = await this.lockAndVerifySession(tx, check);
      if (existing) return { existing, prepared: null };
      return {
        existing: null,
        prepared: await this.attachments.prepareRegistrationUploadInTransactionTrusted(
          tx,
          validated,
        ),
      };
    });
    if (preparedOrExisting.existing) return this.toDto(preparedOrExisting.existing);
    if (!preparedOrExisting.prepared) throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);

    const verifiedProvider =
      await this.attachments.putRegistrationUploadAndVerifyOutsideTransactionTrusted(
        preparedOrExisting.prepared,
      );
    try {
      const finalizedOrExisting = await this.prisma.$transaction(async (tx) => {
        const { existing } = await this.lockAndVerifySession(tx, check);
        if (existing) return { existing, finalized: null };
        return {
          existing: null,
          finalized: await this.attachments.finalizeRegistrationUploadInTransactionTrusted(
            tx,
            verifiedProvider,
            input.auditMeta,
          ),
        };
      });
      if (finalizedOrExisting.existing) return this.toDto(finalizedOrExisting.existing);
      if (!finalizedOrExisting.finalized) throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
      return this.toDto(
        this.attachments.registrationUploadResponseTrusted(finalizedOrExisting.finalized),
      );
    } catch (error) {
      // The migration-level one-owner constraint is the last concurrent race fence. A loser never
      // leaks P2002; it rereads the winner's same safe projection and leaves its durable orphan
      // intent for the existing recovery chain rather than request-scoped deletion.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const { existing } = await this.prisma.$transaction((tx) =>
          this.lockAndVerifySession(tx, check),
        );
        if (existing) return this.toDto(existing);
      }
      throw error;
    }
  }

  private async lockActor(
    tx: PrismaTx,
    user: CurrentUserPayload,
    memberId: string,
    hidden: typeof BizCode.ACTIVITY_NOT_FOUND | typeof BizCode.ATTACHMENT_NOT_FOUND,
  ) {
    if (!memberId || user.memberId !== memberId) throw new BizException(hidden);
    try {
      const role = await lockRegistrationAppRole(tx, user.id, memberId);
      return { ...user, role };
    } catch (error) {
      if (error instanceof BizException) throw new BizException(hidden);
      throw error;
    }
  }

  private async lockAndVerifySession(tx: PrismaTx, input: SessionCheck) {
    await this.lockActivity(tx, input.activityId, BizCode.ATTACHMENT_NOT_FOUND);
    const actor = await this.lockActor(
      tx,
      input.user,
      input.memberId,
      BizCode.ATTACHMENT_NOT_FOUND,
    );
    const sessionRows = await tx.$queryRaw<
      Array<{
        id: string;
        activityId: string;
        memberId: string;
        formVersionId: string;
        tokenHash: string;
        expiresAt: Date;
        statusCode: string;
      }>
    >(Prisma.sql`
      SELECT "id", "activityId", "memberId", "formVersionId", "tokenHash", "expiresAt", "statusCode"
      FROM "RegistrationUploadSession"
      WHERE "id" = ${input.sessionId}
      FOR UPDATE
    `);
    const session = sessionRows[0];
    if (
      sessionRows.length !== 1 ||
      !session ||
      session.activityId !== input.activityId ||
      session.memberId !== input.memberId ||
      session.tokenHash !== input.tokenHash ||
      session.statusCode !== 'active' ||
      session.expiresAt.getTime() <= Date.now()
    ) {
      throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
    }
    const existing = await this.findSessionAttachment(tx, session.id);
    await this.requireUploadForm(
      tx,
      input.activityId,
      input.memberId,
      actor,
      session.formVersionId,
      !!existing,
    );
    if (session.expiresAt.getTime() <= Date.now())
      throw new BizException(BizCode.ATTACHMENT_NOT_FOUND);
    return { verified: { id: session.id, expiresAt: session.expiresAt }, existing };
  }

  private async lockActivity(
    tx: PrismaTx,
    activityId: string,
    biz: typeof BizCode.ACTIVITY_NOT_FOUND | typeof BizCode.ATTACHMENT_NOT_FOUND,
  ): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "Activity"
      WHERE "id" = ${activityId} AND "deletedAt" IS NULL
      FOR UPDATE
    `);
    if (rows.length !== 1) throw new BizException(biz);
  }

  private async requireUploadForm(
    tx: PrismaTx,
    activityId: string,
    memberId: string,
    actor: CurrentUserPayload,
    formVersionId?: string,
    existing = false,
  ) {
    const hidden = formVersionId ? BizCode.ATTACHMENT_NOT_FOUND : BizCode.ACTIVITY_NOT_FOUND;
    const scope = await this.authz.getActivityManagementScope(actor, tx);
    const now = new Date();
    const pending = {
      memberId,
      statusCode: 'pending',
      expiresAt: { gt: now },
      revokedAt: null,
      respondedAt: null,
      operationKey: null,
      requestHash: null,
    };
    const select = {
      id: true,
      visibilityCode: true,
      statusCode: true,
      isPublicRegistration: true,
      registrationModeCode: true,
      registrationDeadline: true,
      startAt: true,
      endAt: true,
      requiresInsurance: true,
      genderRequirementCode: true,
      invitations: {
        where: pending,
        select: { sessionId: true, positionId: true, expiresAt: true },
      },
    } as const satisfies Prisma.ActivitySelect;
    // 原有独立自报入口不能因另有一张失效或不合格的邀请而被关闭。
    const visible = await tx.activity.findFirst({
      where: {
        id: activityId,
        deletedAt: null,
        ...memberActivityVisibilityWhere(memberId, now, scope),
      },
      select,
    });
    const activity =
      visible ??
      (await tx.activity.findFirst({
        where: {
          id: activityId,
          deletedAt: null,
          visibilityCode: 'department',
          statusCode: 'published',
          invitations: { some: pending },
        },
        select,
      }));
    if (!activity) throw new BizException(hidden);
    const self = !!visible && allowsPublicApplication(activity);
    const invited = activity.invitations.length > 0;
    // 已接受记录可以保留查看权，不能凭此申请或继续上传材料。
    if (activity.visibilityCode === 'invitation' && !invited) throw new BizException(hidden);
    const form = await tx.registrationFormVersion.findFirst({
      where: {
        activityId,
        ...(formVersionId ? { id: formVersionId } : {}),
        statusCode: 'active',
        fields: { some: { typeCode: 'file' } },
      },
      select: { id: true, version: true },
    });
    // 只重读原入口中已经上传成功的本人有效会话摘要。暂停禁止收新文件，
    // 不覆盖旧的只读回执。此分支没有准备、写入或存储调用。
    const checkedAt = new Date();
    if (
      form &&
      existing &&
      visible &&
      activity.registrationModeCode === 'paused' &&
      activity.statusCode === 'published' &&
      checkedAt <= activity.endAt &&
      (!activity.registrationDeadline || checkedAt <= activity.registrationDeadline) &&
      activity.invitations.some((i) => i.expiresAt > checkedAt)
    )
      return form;
    const decision =
      self || !invited
        ? this.participationPolicy.canRegisterSelf(activity, checkedAt)
        : this.participationPolicy.canRegisterByInvitation(activity, checkedAt);
    if (!decision.allowed)
      throw new BizException(formVersionId || !visible ? hidden : decision.biz);
    if (!form) throw new BizException(visible ? BizCode.ATTACHMENT_NOT_FOUND : hidden);
    if (self) return form;
    if (!invited) throw new BizException(hidden);
    try {
      const until = await invitationUploadUntil({
        tx,
        activity,
        memberId,
        outsideDepartment: !visible,
        lifecycle: this.lifecycle,
        qualification: this.qualification,
        insurance: this.insurance,
      });
      // 资格和保险也可能等锁。不能借另一条不合格路径的期限续用旧邀请。
      const at = new Date();
      if (
        until <= at.getTime() ||
        !this.participationPolicy.canRegisterByInvitation(activity, at).allowed
      )
        throw new BizException(hidden);
    } catch (error) {
      if (error instanceof BizException) throw new BizException(hidden);
      throw error;
    }
    return form;
  }

  private async findSessionAttachment(
    tx: PrismaTx,
    sessionId: string,
  ): Promise<Prisma.AttachmentGetPayload<{ select: typeof attachmentResponseSelect }> | null> {
    return tx.attachment.findFirst({
      where: { ownerType: internalOwnerType, ownerId: sessionId },
      select: attachmentResponseSelect,
    });
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
  }

  private toDto(
    row:
      | Prisma.AttachmentGetPayload<{ select: typeof attachmentResponseSelect }>
      | RegistrationUploadAttachmentView,
  ): AppRegistrationUploadAttachmentDto {
    return {
      attachmentId: 'attachmentId' in row ? row.attachmentId : row.id,
      originalName: row.originalName,
      mime: row.mime,
      size: row.size,
      createdAt: row.createdAt,
    };
  }
}
