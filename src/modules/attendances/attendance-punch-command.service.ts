import {
  attendanceWriteBarrier,
  isPostEndPunch,
  POST_END_CHECKOUT_PREFIX,
  MANUAL_REASON_PREFIX,
} from '../../common/activity-workflow/attendance-cutoff';
import type {
  PostEndCheckoutsDto,
  ManualAttendanceDto,
  PostEndCheckoutsReceiptDto,
} from './dto/app/post-end-checkouts.dto';
import { activityPunchPeriod } from './activity-punch-period';
import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ActivityWorkflowGate } from '../../common/activity-workflow/activity-workflow.gate';
import { Prisma } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import {
  ATTENDANCE_MESSAGES,
  type BizCodeEntry,
  BizCode,
} from '../../common/exceptions/biz-code.constant';
import { BatchItemException, BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AttendanceSegmentProjectorService } from '../activities/attendance-segment-projector.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { AttendancePunchAuditRecorder } from './attendance-punch-audit-recorder';
import {
  type AttendancePunchLocationDecision,
  AttendancePunchLocationPolicy,
} from './attendance-punch-location-policy';
import { AttendancePunchPresenter } from './attendance-punch-presenter';
import { punchAvailability } from './attendance-punch-availability';
import {
  createAttendancePunchRequestHash,
  createManagedOnlineAttendancePunchRequestHash,
  createOfflineAttendancePunchRequestHash,
  normalizeAttendancePunchReason,
} from './attendance-punch-request-hash';
import { AttendancePunchSegmentRevisionService } from './attendance-punch-segment-revision.service';
import { AttendanceMemberCredentialService } from './attendance-member-credential.service';
import { AttendanceQrCredentialService } from './attendance-qr-credential.service';
import {
  AttendancePunchAccessService,
  PUNCH_EVENT_SELECT,
  type LockedActivity,
  type LockedIdentity,
  type LockedSession,
  type PunchEventRow,
} from './attendance-punch-access.service';
import type {
  AppActivityPunchDto,
  AppActivityPunchReceiptDto,
  AppActivityPunchStateDto,
  AppTerminatedCheckoutDto,
} from './dto/app/app-activity-punch.dto';
import {
  MIN_ATTENDANCE_DURATION_MS,
  OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
} from './official-attendance-segment';

type PrismaTx = Prisma.TransactionClient;
const LINK_EVENT_PREFIX = 'qr-link:';

interface LockedPunchFacts {
  identity: LockedIdentity;
  priorEvents: PunchEventRow[];
  positionId: string | null;
  occurredAt: Date;
}

type PostEndPlan = LockedPunchFacts & {
  startsAt: Date;
  arrival?: Date;
  original?: PunchEventRow;
  retainArrivalId?: string;
};

type SelfAction = 'check_in' | 'check_out';
type ManagedAction = 'early_departure_close' | 'void' | 'replace';
type CommandAction = SelfAction | ManagedAction;
type ManagedOnlineSource = 'staff_scan' | 'proxy' | 'bulk' | 'import';

interface SelfPunchInput {
  activityId: string;
  sessionId: string;
  actionCode: SelfAction;
  dto: AppActivityPunchDto;
  currentUser: CurrentUserPayload;
  auditMeta: AuditMeta;
}

interface ManagedEarlyCloseInput {
  activityId: string;
  sessionId: string;
  participationIdentityId: string;
  reason: string;
  eventKey: string;
  currentUser: CurrentUserPayload;
  auditMeta: AuditMeta;
}

interface ManagedCorrectionInput {
  activityId: string;
  eventId: string;
  actionCode: 'void' | 'replace';
  reason: string;
  operationKey: string;
  currentUser: CurrentUserPayload;
  auditMeta: AuditMeta;
}

export interface ManagedOnlinePunchInput {
  activityId: string;
  sessionId: string;
  participationIdentityId: string | null;
  memberCredential: string | null;
  actionCode: SelfAction;
  sourceCode: ManagedOnlineSource;
  eventKey: string;
  reason: string | null;
  deviceId: string | null;
  longitude: number | null;
  latitude: number | null;
  accuracy: number | null;
  /** B6 import only: the timestamp must have been re-parsed from the pinned CSV object. */
  occurredAt?: Date | null;
  /**
   * 批量 / 导入 worker 的不可变 item 锚点。在线人工扫码与单人代签没有该锚点。
   * 事件表沿既有字段名 `importJobItemId` 同时承接 import 与 bulk 来源，不能由
   * worker 在命令事务外补写（PunchEvent 是 append-only）。
   */
  batchJobItemId?: string | null;
  currentUser: CurrentUserPayload;
  auditMeta: AuditMeta;
}

type NormalizedManagedOnlinePunchInput = Omit<ManagedOnlinePunchInput, 'reason' | 'occurredAt'> & {
  reason: string | null;
  occurredAt: Date | null;
};

export interface OfflinePunchWithinTransactionInput {
  activityId: string;
  sessionId: string;
  participationIdentityId: string;
  memberId: string;
  actionCode: SelfAction;
  eventKey: string;
  deviceTime: Date;
  receivedAt: Date;
  deviceId: string;
  longitude: number | null;
  latitude: number | null;
  accuracy: number | null;
  packageId: string;
  sequence: number;
  priorHash: string;
  eventPayloadHash: string;
  signatureDigest: string;
  operatorUserId: string;
  operatorMemberId: string;
  auditActor: CurrentUserPayload;
  auditMeta: AuditMeta;
}

export interface OfflinePunchWithinTransactionResult {
  receipt: AppActivityPunchReceiptDto;
  eventId: string;
  requestHash: string;
  evidenceRevision: number;
  replayed: boolean;
}

@Injectable()
export class AttendancePunchCommandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly qrCredentials: AttendanceQrCredentialService,
    private readonly memberCredentials: AttendanceMemberCredentialService,
    private readonly locationPolicy: AttendancePunchLocationPolicy,
    private readonly projector: AttendanceSegmentProjectorService,
    private readonly segments: AttendancePunchSegmentRevisionService,
    private readonly presenter: AttendancePunchPresenter,
    private readonly audit: AttendancePunchAuditRecorder,
    private readonly access: AttendancePunchAccessService,
    // 活动 v1.1 cutover gate —— 新结算真相链的判闸依据(合同 §16.2 单轨)。
    private readonly activityWorkflowGate: ActivityWorkflowGate,
  ) {}

  async lookupProxyReceipt(args: {
    activityId: string;
    sessionId: string;
    eventKey: string;
    currentUser: CurrentUserPayload;
  }): Promise<{
    status: 'committed' | 'unknown';
    eventId?: string;
    occurredAt?: Date;
    participationIdentityId?: string;
    actionCode?: SelfAction;
  }> {
    return this.prisma.$transaction(async (tx) => {
      await this.access.assertManagedAttendance(tx, args.activityId, args.currentUser);
      const activity = await tx.activity.findFirst({
        where: { id: args.activityId, deletedAt: null },
        select: { id: true },
      });
      if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      const session = await tx.activitySession.findFirst({
        where: { id: args.sessionId, activityId: args.activityId, deletedAt: null },
        select: { id: true },
      });
      if (!session) throw new BizException(BizCode.BAD_REQUEST);
      const event = await tx.attendancePunchEvent.findFirst({
        where: {
          eventKey: args.eventKey,
          activityId: args.activityId,
          sessionId: args.sessionId,
          eventTypeCode: { in: ['check_in', 'check_out'] },
          sourceCode: 'proxy',
          operatorUserId: args.currentUser.id,
          operatorMemberId: args.currentUser.memberId,
        },
        select: { id: true, occurredAt: true, participationIdentityId: true, eventTypeCode: true },
      });
      // An unknown key may still be in flight; absence is never evidence of non-commit.
      if (!event || (event.eventTypeCode !== 'check_in' && event.eventTypeCode !== 'check_out'))
        return { status: 'unknown' };
      return {
        status: 'committed',
        eventId: event.id,
        occurredAt: event.occurredAt,
        participationIdentityId: event.participationIdentityId,
        actionCode: event.eventTypeCode,
      };
    });
  }

  async lookupEarlyDepartureReceipt(args: {
    activityId: string;
    sessionId: string;
    eventKey: string;
    currentUser: CurrentUserPayload;
  }): Promise<{
    status: 'committed' | 'unknown';
    eventId?: string;
    occurredAt?: Date;
    participationIdentityId?: string;
    actionCode?: 'early_departure_close';
  }> {
    return this.prisma.$transaction(async (tx) => {
      await this.access.assertManagedAttendance(tx, args.activityId, args.currentUser);
      const activity = await tx.activity.findFirst({
        where: { id: args.activityId, deletedAt: null },
        select: { id: true },
      });
      if (!activity) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
      const session = await tx.activitySession.findFirst({
        where: { id: args.sessionId, activityId: args.activityId, deletedAt: null },
        select: { id: true },
      });
      if (!session) throw new BizException(BizCode.BAD_REQUEST);
      const event = await tx.attendancePunchEvent.findFirst({
        where: {
          eventKey: args.eventKey,
          activityId: args.activityId,
          sessionId: args.sessionId,
          eventTypeCode: 'early_departure_close',
          sourceCode: 'correction',
          operatorUserId: args.currentUser.id,
          operatorMemberId: args.currentUser.memberId,
        },
        select: { id: true, occurredAt: true, participationIdentityId: true },
      });
      // A missing event may be in flight; never claim it is safe to retry.
      if (!event) return { status: 'unknown' };
      return {
        status: 'committed',
        eventId: event.id,
        occurredAt: event.occurredAt,
        participationIdentityId: event.participationIdentityId,
        actionCode: 'early_departure_close',
      };
    });
  }

  async resolveShortQrReference(
    qrToken: string,
    user: CurrentUserPayload,
  ): Promise<{
    activityId: string;
    sessionId: string;
    actionCode: SelfAction;
  }> {
    try {
      const reference = this.qrCredentials.verifyShortLink(qrToken);
      if (!reference || user.memberId === null || new Date() >= reference.expiresAt) {
        throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
      }
      return await this.prisma.$transaction(async (tx) => {
        const target = await tx.attendanceQrCredential.findUnique({
          where: { id: reference.credentialId },
          select: { activityId: true, sessionId: true },
        });
        if (!target) throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        const activity = await this.access.lockActivity(tx, target.activityId, [
          'published',
          'terminated',
        ]);
        const session = await this.access.lockSession(tx, target.activityId, target.sessionId);
        const identity = await this.access.lockIdentityByMember(
          tx,
          target.activityId,
          target.sessionId,
          user.memberId!,
        );
        const credential = await this.access.lockQrCredential(
          tx,
          reference.credentialId,
          target.activityId,
          target.sessionId,
        );
        await this.access.assertActiveMemberCredentialSubject(tx, user.id, user.memberId!);
        const now = new Date();
        if (
          credential.statusCode !== 'active' ||
          now >= reference.expiresAt ||
          now < credential.validFrom ||
          now > credential.validUntil ||
          (credential.actionCode !== 'check_in' && credential.actionCode !== 'check_out')
        ) {
          throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        }
        this.assertActivityAllowsPunch(activity, credential.actionCode);
        this.assertSessionWindow(session, credential.actionCode, now);
        if (
          credential.actionCode === 'check_in' &&
          (!identity.populationIncluded || identity.currentStatusCode !== 'pass')
        ) {
          throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        }
        return {
          activityId: target.activityId,
          sessionId: target.sessionId,
          actionCode: credential.actionCode,
        };
      });
    } catch (error) {
      // Do not let a caller distinguish absent, expired, revoked or unauthorized references.
      if (error instanceof BizException) throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
      throw error;
    }
  }

  async selfPunch(input: SelfPunchInput): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    if (input.currentUser.memberId === null) throw new BizException(BizCode.FORBIDDEN);
    let link;
    let shortLink;
    let payload;
    try {
      shortLink = this.qrCredentials.verifyShortLink(input.dto.qrToken);
      link = shortLink ? null : this.qrCredentials.verifyLink(input.dto.qrToken);
      payload = shortLink ? null : (link ?? this.qrCredentials.verifyToken(input.dto.qrToken));
    } catch {
      throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
    }
    if (!link && !shortLink && input.dto.eventKey.startsWith(LINK_EVENT_PREFIX)) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    if (payload && payload.actionCode !== input.actionCode) {
      throw new BizException(BizCode.ATTENDANCE_QR_ACTION_MISMATCH);
    }
    if (
      payload &&
      (payload.activityId !== input.activityId || payload.sessionId !== input.sessionId)
    ) {
      throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
    }

    return this.prisma.$transaction(
      async (tx) => {
        const activity = await this.access.lockActivity(tx, input.activityId, [
          'published',
          'terminated',
        ]);
        const session = await this.access.lockSession(tx, input.activityId, input.sessionId);
        const identity = await this.access.lockIdentityByMember(
          tx,
          input.activityId,
          input.sessionId,
          input.currentUser.memberId!,
        );
        const eventKey =
          link || shortLink
            ? LINK_EVENT_PREFIX +
              createHash('sha256')
                .update(JSON.stringify([(link ?? shortLink)!.credentialId, identity.memberId]))
                .digest('hex')
            : input.dto.eventKey;
        const existing = await this.findEventByKey(tx, eventKey);
        if (existing && !link && !shortLink && payload) {
          // Verify the original request identity before revealing whether its
          // event was corrected; an unrelated reused key must still conflict.
          const receipt = this.replaySelfEvent({
            existing,
            input,
            identity,
            session,
            qrVersion: payload.credentialVersion,
          });
          const correction = await tx.attendancePunchEvent.findFirst({
            where: { supersedesEventId: existing.id, eventTypeCode: { in: ['void', 'replace'] } },
            select: { id: true },
          });
          if (correction) throw new BizException(BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
          return receipt;
        }

        this.assertActivityAllowsPunch(activity, input.actionCode);

        const now = new Date();
        const credential = await this.access.lockQrCredential(
          tx,
          (payload ?? shortLink)!.credentialId,
          input.activityId,
          input.sessionId,
        );
        if (credential.statusCode === 'revoked')
          throw new BizException(BizCode.ATTENDANCE_QR_REVOKED);
        if (credential.statusCode !== 'active')
          throw new BizException(BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW);
        if (payload && credential.credentialVersion !== payload.credentialVersion) {
          throw new BizException(BizCode.ATTENDANCE_QR_VERSION_CONFLICT);
        }
        if (credential.actionCode !== input.actionCode) {
          throw new BizException(BizCode.ATTENDANCE_QR_ACTION_MISMATCH);
        }
        if (
          !link &&
          !shortLink &&
          credential.tokenDigest !== this.qrCredentials.tokenDigest(input.dto.qrToken)
        ) {
          throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        }
        if (link && now >= new Date(link.validUntil)) {
          throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        }
        if (shortLink && now >= shortLink.expiresAt) {
          throw new BizException(BizCode.ATTENDANCE_QR_NOT_FOUND);
        }
        if (now < credential.validFrom || now > credential.validUntil) {
          throw new BizException(BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW);
        }
        this.assertSessionWindow(session, input.actionCode, now);

        if (existing) {
          const correction = await tx.attendancePunchEvent.findFirst({
            where: { supersedesEventId: existing.id, eventTypeCode: { in: ['void', 'replace'] } },
            select: { id: true },
          });
          if (correction) throw new BizException(BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
          // A QR reference identifies a credential, so an old scan and a new
          // attempt share the same key. Replay only while that original check-in
          // still owns an open segment; after checkout it must not report a new arrival.
          if ((link || shortLink) && input.actionCode === 'check_in') {
            const events = await this.eventsForIdentity(tx, identity.id);
            const projection = this.project(events, session);
            const stillOpen = projection.segments.some(
              (segment) =>
                segment.sourceCheckInEventId === existing.id && segment.checkOutAt === null,
            );
            if (!stillOpen) throw new BizException(BizCode.ATTENDANCE_QR_CHECK_IN_ALREADY_ENDED);
          }
          return this.replaySelfEvent({
            existing,
            input,
            identity,
            session,
            qrVersion: credential.credentialVersion,
          });
        }

        const priorEvents = await this.eventsForIdentity(tx, identity.id);
        const projection = this.project(priorEvents, session);
        if (
          (link || shortLink) &&
          priorEvents.some(
            (event) =>
              event.qrCredentialId === credential.id &&
              event.eventTypeCode === input.actionCode &&
              event.sourceCode === 'self_qr',
          )
        ) {
          throw new BizException(
            input.actionCode === 'check_in'
              ? BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS
              : BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT,
          );
        }

        const open = projection.segments.find((segment) => segment.checkOutAt === null) ?? null;
        if (input.actionCode === 'check_in') {
          if (!identity.populationIncluded || identity.currentStatusCode !== 'pass') {
            throw new BizException(BizCode.ATTENDANCE_REGISTRATION_INVALID);
          }
          if (open) throw new BizException(BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS);
        } else {
          if (!open)
            throw new BizException(BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT);
          if (now.getTime() - open.checkInAt.getTime() < MIN_ATTENDANCE_DURATION_MS) {
            throw new BizException(BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED);
          }
        }

        const checkInEvent = open
          ? (priorEvents.find((event) => event.id === open.sourceCheckInEventId) ?? null)
          : null;
        const positionId =
          input.actionCode === 'check_in'
            ? identity.currentPositionId
            : (checkInEvent?.positionId ?? null);
        const locationRule = await this.lockLocationRule(
          tx,
          input.activityId,
          input.sessionId,
          positionId,
        );
        const location = this.locationPolicy.evaluate({
          required: locationRule.required,
          radiusMeters: locationRule.radiusMeters,
          activityLongitude: this.numberOrNull(session.longitude),
          activityLatitude: this.numberOrNull(session.latitude),
          accuracyWarningMeters: session.accuracyWarningMeters,
          request: {
            longitude: input.dto.longitude,
            latitude: input.dto.latitude,
            accuracy: input.dto.accuracy,
          },
        });
        if (!location.allowed) throw new BizException(location.bizCode);

        const requestHash = createAttendancePunchRequestHash({
          operatorUserId: input.currentUser.id,
          memberId: identity.memberId,
          participationIdentityId: identity.id,
          activityId: input.activityId,
          sessionId: input.sessionId,
          positionId,
          eventTypeCode: input.actionCode,
          sourceCode: 'self_qr',
          deviceId: null,
          occurredAt: now,
          longitude: location.longitude,
          latitude: location.latitude,
          accuracy: location.accuracy,
          qrCredentialVersion: credential.credentialVersion,
          supersedesEventId: null,
          reason: null,
        });
        const evidenceRevision = await this.bumpEvidenceRevision(tx, input.activityId, now);
        const created = await tx.attendancePunchEvent.create({
          data: {
            activityId: input.activityId,
            sessionId: input.sessionId,
            positionId,
            participationIdentityId: identity.id,
            memberId: identity.memberId,
            eventTypeCode: input.actionCode,
            sourceCode: 'self_qr',
            occurredAt: now,
            receivedAt: now,
            operatorUserId: input.currentUser.id,
            operatorMemberId: input.currentUser.memberId,
            reason: null,
            qrCredentialId: credential.id,
            longitude: location.longitude,
            latitude: location.latitude,
            accuracy: location.accuracy,
            distance: location.distanceMeters,
            geoVerified: location.geoVerified,
            outOfRange: location.outOfRange,
            lowAccuracy: location.lowAccuracy,
            eventKey,
            requestHash,
            supersedesEventId: null,
            evidenceRevision,
          },
          select: PUNCH_EVENT_SELECT,
        });
        const afterEvents = [...priorEvents, created];
        await this.segments.rebuild({
          tx,
          identityId: identity.id,
          events: afterEvents,
          session,
          operationEventType: input.actionCode,
        });
        await this.audit.logPunch({
          operation: 'attendance-punch.create',
          activityId: input.activityId,
          sessionId: input.sessionId,
          participationIdentityId: identity.id,
          eventId: created.id,
          eventTypeCode: created.eventTypeCode,
          sourceCode: created.sourceCode,
          evidenceRevision,
          supersedesEventId: null,
          actorUserId: input.currentUser.id,
          actorRoleSnap: input.currentUser.role,
          auditMeta: input.auditMeta,
          tx,
        });
        return this.presentEvent(
          created,
          now,
          input.actionCode === 'check_in' ? 'open' : 'closed_valid',
        );
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
  }

  async earlyDepartureClose(input: ManagedEarlyCloseInput): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    const reason = normalizeAttendancePunchReason(input.reason);
    if (reason === null) throw new BizException(BizCode.ATTENDANCE_EARLY_DEPARTURE_REASON_REQUIRED);
    return this.writeManagedEvent({
      activityId: input.activityId,
      sessionId: input.sessionId,
      identityId: input.participationIdentityId,
      actionCode: 'early_departure_close',
      eventKey: input.eventKey,
      reason,
      supersedesEventId: null,
      currentUser: input.currentUser,
      auditMeta: input.auditMeta,
    });
  }

  async voidEvent(input: ManagedCorrectionInput): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return this.correctEvent(input);
  }

  async replaceEvent(input: ManagedCorrectionInput): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return this.correctEvent(input);
  }

  /**
   * 第 6 批在线工作人员入口的唯一落点。staff/proxy/bulk/import 都复用与本人扫码相同的
   * Activity → Session → ParticipationIdentity → Event 锁序、幂等、位置和服务段投影链。
   */
  async managedPunch(input: ManagedOnlinePunchInput): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return this.prisma.$transaction((tx) => this.managedPunchWithinTransaction(tx, input), {
      maxWait: 60_000,
      timeout: 60_000,
    });
  }

  /**
   * ActivityBatchWorker 的单 item 事务复用同一写核。调用方必须已经持有自己的 job/item
   * 围栏；本方法仍自行执行 Activity 根锁、责任人、场次、身份、segment、evidence 与审计。
   */
  async managedPunchWithinTransaction(
    tx: PrismaTx,
    input: ManagedOnlinePunchInput,
  ): Promise<AppActivityPunchReceiptDto> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    return this.writeManagedOnlinePunch(tx, this.normalizeManagedOnlineInput(input));
  }

  /**
   * 离线包 service 已持有 Activity 与 OfflinePackage 根锁后调用的唯一正式 writer。
   * 这里继续锁 session/identity/event，复用在线写入的窗口、服务段、定位、evidence 和审计链。
   */
  async offlinePunchWithinTransaction(
    tx: PrismaTx,
    input: OfflinePunchWithinTransactionInput,
  ): Promise<OfflinePunchWithinTransactionResult> {
    // 活动 v1.1 单一 cutover gate(合同 §16.2):闸未开时本实例仍按旧口径结算,
    // 新结算真相链禁止落库 —— 否则就是合同点名禁止的「新打卡＋旧结算」混合态。
    this.activityWorkflowGate.assertV11WriteAllowed();
    const session = await this.access.lockSession(tx, input.activityId, input.sessionId);
    const identity = await this.access.lockIdentityById(
      tx,
      input.activityId,
      input.sessionId,
      input.participationIdentityId,
    );
    if (identity.memberId !== input.memberId) {
      throw new BizException(BizCode.ATTENDANCE_REGISTRATION_INVALID);
    }
    const requestHash = createOfflineAttendancePunchRequestHash({
      activityId: input.activityId,
      sessionId: input.sessionId,
      participationIdentityId: identity.id,
      memberId: identity.memberId,
      operatorUserId: input.operatorUserId,
      packageId: input.packageId,
      sequence: input.sequence,
      priorHash: input.priorHash,
      eventPayloadHash: input.eventPayloadHash,
      signatureDigest: input.signatureDigest,
      eventKey: input.eventKey,
      actionCode: input.actionCode,
      deviceTime: input.deviceTime,
      longitude: input.longitude,
      latitude: input.latitude,
      accuracy: input.accuracy,
    });
    const existing = await this.findEventByKey(tx, input.eventKey);
    if (existing) {
      if (
        existing.requestHash !== requestHash ||
        existing.sourceCode !== 'offline' ||
        existing.offlinePackageId !== input.packageId ||
        existing.offlineSequence !== input.sequence ||
        existing.offlinePriorHash !== input.priorHash ||
        existing.offlineEventPayloadHash !== input.eventPayloadHash
      ) {
        throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
      }
      return {
        receipt: this.presentEvent(
          existing,
          existing.receivedAt,
          input.actionCode === 'check_in' ? 'open' : 'closed_valid',
        ),
        eventId: existing.id,
        requestHash,
        evidenceRevision: existing.evidenceRevision,
        replayed: true,
      };
    }

    this.assertSessionWindow(session, input.actionCode, input.deviceTime);
    const priorEvents = await this.eventsForIdentity(tx, identity.id);
    const projection = this.project(priorEvents, session);
    const open = projection.segments.find((segment) => segment.checkOutAt === null) ?? null;
    if (input.actionCode === 'check_in') {
      if (!identity.populationIncluded || identity.currentStatusCode !== 'pass') {
        throw new BizException(BizCode.ATTENDANCE_REGISTRATION_INVALID);
      }
      if (open) throw new BizException(BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS);
    } else {
      if (!open) throw new BizException(BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT);
      if (input.deviceTime.getTime() - open.checkInAt.getTime() < MIN_ATTENDANCE_DURATION_MS) {
        throw new BizException(BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED);
      }
    }
    const checkInEvent = open
      ? (priorEvents.find((event) => event.id === open.sourceCheckInEventId) ?? null)
      : null;
    const positionId =
      input.actionCode === 'check_in'
        ? identity.currentPositionId
        : (checkInEvent?.positionId ?? null);
    const locationRule = await this.lockLocationRule(
      tx,
      input.activityId,
      input.sessionId,
      positionId,
    );
    const location = this.locationPolicy.evaluate({
      required: locationRule.required,
      radiusMeters: locationRule.radiusMeters,
      activityLongitude: this.numberOrNull(session.longitude),
      activityLatitude: this.numberOrNull(session.latitude),
      accuracyWarningMeters: session.accuracyWarningMeters,
      request: {
        longitude: input.longitude,
        latitude: input.latitude,
        accuracy: input.accuracy,
      },
    });
    if (!location.allowed) throw new BizException(location.bizCode);

    const evidenceRevision = await this.bumpEvidenceRevision(
      tx,
      input.activityId,
      input.receivedAt,
    );
    const created = await tx.attendancePunchEvent.create({
      data: {
        activityId: input.activityId,
        sessionId: input.sessionId,
        positionId,
        participationIdentityId: identity.id,
        memberId: identity.memberId,
        eventTypeCode: input.actionCode,
        sourceCode: 'offline',
        occurredAt: input.deviceTime,
        receivedAt: input.receivedAt,
        operatorUserId: input.operatorUserId,
        operatorMemberId: input.operatorMemberId,
        reason: null,
        qrCredentialId: null,
        importJobItemId: null,
        offlinePackageId: input.packageId,
        offlineSequence: input.sequence,
        offlinePriorHash: input.priorHash,
        offlineEventPayloadHash: input.eventPayloadHash,
        deviceId: input.deviceId,
        longitude: location.longitude,
        latitude: location.latitude,
        accuracy: location.accuracy,
        distance: location.distanceMeters,
        geoVerified: location.geoVerified,
        outOfRange: location.outOfRange,
        lowAccuracy: location.lowAccuracy,
        eventKey: input.eventKey,
        requestHash,
        supersedesEventId: null,
        evidenceRevision,
      },
      select: PUNCH_EVENT_SELECT,
    });
    await this.segments.rebuild({
      tx,
      identityId: identity.id,
      events: [...priorEvents, created],
      session,
      operationEventType: input.actionCode,
    });
    await this.audit.logPunch({
      operation: 'attendance-punch.create',
      activityId: input.activityId,
      sessionId: input.sessionId,
      participationIdentityId: identity.id,
      eventId: created.id,
      eventTypeCode: created.eventTypeCode,
      sourceCode: created.sourceCode,
      evidenceRevision,
      supersedesEventId: null,
      actorUserId: input.auditActor.id,
      actorRoleSnap: input.auditActor.role,
      auditMeta: input.auditMeta,
      tx,
    });
    return {
      receipt: this.presentEvent(
        created,
        input.receivedAt,
        input.actionCode === 'check_in' ? 'open' : 'closed_valid',
      ),
      eventId: created.id,
      requestHash,
      evidenceRevision,
      replayed: false,
    };
  }

  async myState(args: {
    activityId: string;
    sessionId: string;
    memberId: string;
  }): Promise<AppActivityPunchStateDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const identity = await tx.activityParticipationIdentity.findFirst({
          where: {
            activityId: args.activityId,
            sessionId: args.sessionId,
            memberId: args.memberId,
          },
          select: {
            id: true,
            currentPositionId: true,
            currentStatusCode: true,
            populationIncluded: true,
          },
        });
        if (!identity) throw new BizException(BizCode.ATTENDANCE_REGISTRATION_INVALID);
        const open = await tx.participantServiceSegmentRevision.findFirst({
          where: {
            participationIdentityId: identity.id,
            ...OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
            checkOutAt: null,
          },
          select: {
            checkInAt: true,
            sourceCheckInEvent: {
              select: { distance: true, geoVerified: true, lowAccuracy: true, positionId: true },
            },
          },
          orderBy: [{ checkInAt: 'desc' }, { id: 'desc' }],
        });
        const closed = open
          ? null
          : await tx.participantServiceSegmentRevision.findFirst({
              where: {
                participationIdentityId: identity.id,
                ...OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
                checkOutAt: { not: null },
              },
              select: { checkInAt: true, checkOutAt: true, resultCode: true },
              orderBy: [{ checkOutAt: 'desc' }, { id: 'desc' }],
            });
        const positionId = open ? open.sourceCheckInEvent.positionId : identity.currentPositionId;
        const locationRule = await this.lockLocationRule(
          tx,
          args.activityId,
          args.sessionId,
          positionId,
        );
        const now = new Date();
        const session = await tx.activitySession.findFirst({
          where: { id: args.sessionId, activityId: args.activityId, deletedAt: null },
          select: {
            statusCode: true,
            checkInOpenAt: true,
            checkInCloseAt: true,
            checkOutOpenAt: true,
            checkOutCloseAt: true,
            terminationCheckOutDeadline: true,
            activity: { select: { statusCode: true, deletedAt: true, startAt: true, endAt: true } },
          },
        });
        if (!session) throw new BizException(BizCode.BAD_REQUEST);
        let workflowWritable = true;
        try {
          this.activityWorkflowGate.assertV11WriteAllowed();
        } catch (error) {
          if (
            !(error instanceof BizException) ||
            (error.biz !== BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE &&
              error.biz !== BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED)
          )
            throw error;
          workflowWritable = false;
        }
        return this.presenter.presentState({
          actionAvailability: punchAvailability({
            now,
            checkedInAt: open?.checkInAt ?? null,
            workflowWritable,
            registrationEligible:
              identity.populationIncluded && identity.currentStatusCode === 'pass',
            activityStatus: session.activity.statusCode,
            activityDeleted: session.activity.deletedAt !== null,
            sessionStatus: session.statusCode,
            activity: session.activity,
            terminationCheckOutDeadline: session.terminationCheckOutDeadline,
          }),
          lastCheckInAt: open?.checkInAt ?? closed?.checkInAt ?? null,
          lastCheckOutAt: open || closed?.resultCode !== 'valid' ? null : closed.checkOutAt,
          lastEndedAt: open ? null : (closed?.checkOutAt ?? null),
          attendanceStatus: open
            ? 'present'
            : !closed
              ? 'not_checked_in'
              : closed.resultCode === 'early_departure_zero'
                ? 'early_departed'
                : 'checked_out',
          locationRequired: locationRule.required,
          isPresent: open !== null,
          checkInAt: open?.checkInAt ?? null,
          checkOutAllowedAt: open
            ? new Date(open.checkInAt.getTime() + MIN_ATTENDANCE_DURATION_MS)
            : null,
          distanceMeters: this.numberOrNull(open?.sourceCheckInEvent.distance ?? null),
          geoVerified: open?.sourceCheckInEvent.geoVerified ?? false,
          lowAccuracy: open?.sourceCheckInEvent.lowAccuracy ?? false,
          serverTime: now,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async myTerminatedCheckout(
    activityId: string,
    memberId: string,
  ): Promise<AppTerminatedCheckoutDto> {
    const now = new Date();
    const rows = await this.prisma.activityParticipationIdentity.findMany({
      where: {
        activityId,
        memberId,
        activity: {
          deletedAt: null,
          statusCode: 'terminated',
          startAt: { lte: now },
          endAt: { gte: now },
        },
        session: {
          deletedAt: null,
          statusCode: 'scheduled',
          OR: [
            { terminationCheckOutDeadline: { gte: now } },
            { terminationCheckOutDeadline: null },
          ],
        },
        serviceSegmentRevisions: {
          some: {
            ...OFFICIAL_ATTENDANCE_SEGMENT_WHERE,
            checkOutAt: null,
          },
        },
      },
      select: {
        activity: { select: { title: true, startAt: true, endAt: true } },
        session: {
          select: {
            id: true,
            name: true,
            startAt: true,
            endAt: true,
            locationText: true,
            locationRequired: true,
            checkOutOpenAt: true,
            checkOutCloseAt: true,
            terminationCheckOutDeadline: true,
          },
        },
      },
      orderBy: { sessionId: 'asc' },
    });
    if (rows.length === 0) throw new BizException(BizCode.ACTIVITY_NOT_FOUND);
    return {
      title: rows[0].activity.title,
      sessions: rows.map(({ session, activity }) => ({
        id: session.id,
        name: session.name,
        startAt: session.startAt,
        endAt: session.endAt,
        locationText: session.locationText,
        locationRequired: session.locationRequired,
        checkOutOpenAt: activity.startAt,
        checkOutCloseAt: activityPunchPeriod(
          activity,
          'check_out',
          session.terminationCheckOutDeadline,
        ).closesAt,
      })),
    };
  }

  async postEndCheckouts(
    activityId: string,
    sessionId: string,
    dto: PostEndCheckoutsDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<PostEndCheckoutsReceiptDto> {
    this.activityWorkflowGate.assertV11WriteAllowed();
    return this.writePostEndAttendance(
      activityId,
      sessionId,
      { kind: 'checkout', dto },
      currentUser,
      auditMeta,
    );
  }

  async recordManualAttendance(
    activityId: string,
    sessionId: string,
    dto: ManualAttendanceDto,
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<PostEndCheckoutsReceiptDto> {
    this.activityWorkflowGate.assertV11WriteAllowed();
    if (dto.confirmed !== true || (dto.mode === 'short' && dto.items.length !== 1))
      throw new BizException(BizCode.BAD_REQUEST);
    return this.writePostEndAttendance(
      activityId,
      sessionId,
      { kind: 'manual', dto },
      currentUser,
      auditMeta,
    );
  }

  private async writePostEndAttendance(
    activityId: string,
    sessionId: string,
    request:
      | { kind: 'checkout'; dto: PostEndCheckoutsDto }
      | { kind: 'manual'; dto: ManualAttendanceDto },
    currentUser: CurrentUserPayload,
    auditMeta: AuditMeta,
  ): Promise<PostEndCheckoutsReceiptDto> {
    const { dto } = request;
    const manual = request.kind === 'manual' ? request.dto : null;
    const reason = dto.reason.trim();
    if (!reason || !dto.operationKey.trim() || !dto.items.length)
      throw new BizException(BizCode.BAD_REQUEST);
    // The first key is the batch anchor. Changing the count, order or a timestamp
    // cannot turn a retry into a different write. Do not hash a changing default.
    const sha = (data: string) => createHash('sha256').update(data).digest('hex');
    const batch = sha(dto.operationKey);
    const keys = dto.items.map((_, index) => `post-end:${batch}:${index}`);
    const requestHash = sha(
      JSON.stringify([
        activityId,
        sessionId,
        currentUser.id,
        currentUser.memberId,
        reason,
        ...(manual
          ? [
              manual.mode,
              manual.items.map((item) => [item.checkInAt, item.sourceCheckInEventId ?? null]),
            ]
          : []),
        dto.items.map((item) => [
          item.participationIdentityId,
          item.checkOutAt ?? null,
          item.sourceCheckInEventId ?? null,
        ]),
      ]),
    );
    const receipt = (events: PunchEventRow[]) => ({
      items: events.map(({ id, participationIdentityId, receivedAt, occurredAt }) => ({
        eventId: id,
        participationIdentityId,
        occurredAt,
        receivedAt,
      })),
    });
    return this.prisma
      .$transaction(
        async (tx) => {
          const activity = await this.access.lockActivity(tx, activityId, [
            'published',
            'terminated',
            'completed',
          ]);
          await this.access.assertManagedAttendance(tx, activityId, currentUser);
          if (!currentUser.memberId) throw new BizException(BizCode.RBAC_FORBIDDEN);
          await this.access.assertActiveMemberCredentialSubject(
            tx,
            currentUser.id,
            currentUser.memberId,
          );
          const session = await this.access.lockSession(tx, activityId, sessionId);
          const existing = await tx.attendancePunchEvent.findMany({
            where: { eventKey: { in: keys } },
            select: PUNCH_EVENT_SELECT,
          });
          if (existing.length) {
            const byKey = new Map(existing.map((e) => [e.eventKey, e]));
            return receipt(
              keys.map((key, index) => {
                const e = byKey.get(key);
                if (
                  !e ||
                  e.requestHash !== requestHash ||
                  e.activityId !== activityId ||
                  e.sessionId !== sessionId ||
                  e.operatorUserId !== currentUser.id ||
                  e.sourceCode !== 'proxy' ||
                  e.eventTypeCode !== 'check_out' ||
                  e.participationIdentityId !== dto.items[index].participationIdentityId
                )
                  throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
                return e;
              }),
            );
          }
          if (activity.statusCode !== 'published' && activity.statusCode !== 'terminated')
            throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
          const receivedAt = new Date();
          // Same bound as live checkout, even if a termination deadline was
          // issued less than thirty minutes before the planned end.
          const deadline = activityPunchPeriod(
            session.activity,
            'check_out',
            session.terminationCheckOutDeadline,
          ).closesAt;
          if (receivedAt <= deadline) throw new BizException(ATTENDANCE_MESSAGES.notYet);
          const barrier = await attendanceWriteBarrier(tx, activityId);
          if (barrier) throw new BizException(barrier);
          const errors: { index: number; biz: BizCodeEntry }[] = [];
          const planned: PostEndPlan[] = [];
          const seen = new Set<string>();
          const ordered = dto.items
            .map((item, index) => ({ ...item, index }))
            .sort((x, y) => x.participationIdentityId.localeCompare(y.participationIdentityId));
          for (const { participationIdentityId: id, checkOutAt, index } of ordered) {
            try {
              if (seen.has(id)) throw new BizException(ATTENDANCE_MESSAGES.duplicate);
              seen.add(id);
              const identity = await this.access.lockIdentityById(tx, activityId, sessionId, id);
              const priorEvents = await this.eventsForIdentity(tx, id);
              const projection = this.project(priorEvents, session);
              const open = projection.segments.find((s) => s.checkOutAt === null);
              const occurredAt = checkOutAt === undefined ? deadline : new Date(checkOutAt);
              if (manual?.mode === 'paper') {
                const row = manual.items[index];
                if (!identity.populationIncluded || identity.currentStatusCode !== 'pass')
                  throw new BizException(ATTENDANCE_MESSAGES.missing);
                if (row.sourceCheckInEventId !== undefined || projection.segments.length)
                  throw new BizException(ATTENDANCE_MESSAGES.paperRecorded);
                const arrival = new Date(row.checkInAt);
                if (
                  !Number.isFinite(arrival.getTime()) ||
                  !Number.isFinite(occurredAt.getTime()) ||
                  arrival < session.activity.startAt ||
                  (session.activity.terminatedAt && arrival > session.activity.terminatedAt) ||
                  arrival >= occurredAt ||
                  occurredAt > deadline
                )
                  throw new BizException(ATTENDANCE_MESSAGES.paperBounds);
                if (
                  dto.items.length > 1 &&
                  occurredAt.getTime() - arrival.getTime() < MIN_ATTENDANCE_DURATION_MS
                )
                  throw new BizException(ATTENDANCE_MESSAGES.shortPaper);
                planned[index] = {
                  startsAt: arrival,
                  identity,
                  priorEvents,
                  occurredAt,
                  arrival,
                  positionId: identity.currentPositionId,
                };
                continue;
              }
              if (!open) throw new BizException(ATTENDANCE_MESSAGES.noOpen);
              const expectedIn = dto.items[index].sourceCheckInEventId;
              if (expectedIn !== undefined && expectedIn !== open.sourceCheckInEventId)
                throw new BizException(ATTENDANCE_MESSAGES.staleCheckIn);
              if (
                !Number.isFinite(occurredAt.getTime()) ||
                occurredAt <= open.checkInAt ||
                occurredAt > deadline
              )
                throw new BizException(ATTENDANCE_MESSAGES.outOfRange);
              const short =
                occurredAt.getTime() - open.checkInAt.getTime() < MIN_ATTENDANCE_DURATION_MS;
              const source = priorEvents.find((e) => e.id === open.sourceCheckInEventId);
              const facts = {
                identity,
                occurredAt,
                startsAt: open.checkInAt,
                priorEvents,
                positionId: source?.positionId ?? null,
              };
              if (!manual) {
                if (short) throw new BizException(ATTENDANCE_MESSAGES.short);
                planned[index] = facts;
                continue;
              }
              // Only an explicit, single-person confirmation may retire the open
              // fact. The immutable replacement interval must use that SAME arrival.
              if (!short) throw new BizException(ATTENDANCE_MESSAGES.notShort);
              const row = manual.items[index];
              if (
                !source ||
                !['check_in', 'replace'].includes(source.eventTypeCode) ||
                row.sourceCheckInEventId !== source.id ||
                new Date(row.checkInAt).getTime() !== open.checkInAt.getTime()
              )
                throw new BizException(ATTENDANCE_MESSAGES.staleCheckIn);
              const locked = await this.access.lockEvent(tx, activityId, source.id);
              // The projection, not the stored event type, tells us which check-in is
              // effective. Never void a replacement (it would revive the old time)
              // or supersede an event twice. Mark its closing fact for manual review.
              planned[index] =
                source.eventTypeCode === 'replace' ||
                priorEvents.some((e) => e.supersedesEventId === source.id)
                  ? { ...facts, retainArrivalId: locked.id }
                  : { ...facts, arrival: open.checkInAt, original: locked };
            } catch (error) {
              if (!(error instanceof BizException)) throw error;
              errors.push({
                index,
                biz: error.biz === BizCode.BAD_REQUEST ? ATTENDANCE_MESSAGES.missing : error.biz,
              });
            }
          }
          // The activity lock serializes imports and retrospective records across sessions.
          const conflicts = await this.findSpanConflicts(tx, activityId, planned);
          for (const index of conflicts) errors.push({ index, biz: ATTENDANCE_MESSAGES.overlap });
          if (errors.length) throw new BatchItemException(errors.sort((x, y) => x.index - y.index));
          const created: PunchEventRow[] = [];
          for (const [index, facts] of planned.entries()) {
            const key = keys[index];
            // The short-transfer prefix immediately after the system prefix is
            // reserved. Separate an identical piece of user text in a normal note.
            const tag = manual
              ? MANUAL_REASON_PREFIX[manual.mode]
              : reason.startsWith(MANUAL_REASON_PREFIX.short)
                ? ' '
                : '';
            const context = { activityId, sessionId, currentUser, auditMeta };
            const events = [...facts.priorEvents];
            const append = (actionCode: SelfAction, eventKey: string, time: Date) =>
              this.appendManagedPunch(
                tx,
                {
                  ...context,
                  participationIdentityId: facts.identity.id,
                  memberCredential: null,
                  actionCode,
                  sourceCode: 'proxy',
                  eventKey,
                  reason:
                    (actionCode === 'check_out' ? POST_END_CHECKOUT_PREFIX : '') + tag + reason,
                  deviceId: null,
                  longitude: null,
                  latitude: null,
                  accuracy: null,
                  occurredAt: time,
                },
                {
                  ...facts,
                  occurredAt: time,
                  priorEvents: events,
                  session,
                  receivedAt,
                  requestHash,
                  location: {
                    allowed: true,
                    longitude: null,
                    latitude: null,
                    accuracy: null,
                    distanceMeters: null,
                    geoVerified: false,
                    outOfRange: false,
                    lowAccuracy: false,
                  },
                },
              );
            if (facts.original) {
              const input: ManagedCorrectionInput = {
                ...context,
                eventId: facts.original.id,
                actionCode: 'void',
                operationKey: `${key}:void`,
                reason: tag + reason,
              };
              events.push(
                await this.appendCorrectionEvent(
                  tx,
                  input,
                  facts.original,
                  facts.identity,
                  session,
                  events,
                  receivedAt,
                  input.reason,
                ),
              );
            }
            if (facts.arrival && manual) {
              events.push(await append('check_in', `${key}:${manual.mode}:in`, facts.arrival));
            }
            const close = await append('check_out', key, facts.occurredAt);
            // A tied timestamp or old corrected chain must never silently
            // pair the attestation with some other open segment.
            const resolved = this.project([...events, close], session);
            if (
              !resolved.segments.some(
                (s) =>
                  s.sourceCloseEventId === close.id &&
                  (!facts.arrival || s.sourceCheckInEventId === events.at(-1)?.id) &&
                  (!facts.retainArrivalId || s.sourceCheckInEventId === facts.retainArrivalId),
              )
            )
              throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
            created.push(close);
          }
          return receipt(created);
        },
        { timeout: 60_000 },
      )
      .catch((error: unknown) => {
        // Different activities take different root locks. A global operation
        // key race must not leak a unique-key error or hide unrelated failures.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
          const target = error.meta?.target;
          if (
            (Array.isArray(target) && target.includes('eventKey')) ||
            target === 'AttendancePunchEvent_eventKey_key'
          ) {
            throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
          }
        }
        throw error;
      });
  }

  // Compare half-open intervals. An open arrival inside a proposed interval is
  // evidence too. Do not block a *later* interval on an earlier unfinished one:
  // the earlier one can still close exactly when the later one begins.
  private async findSpanConflicts(
    tx: PrismaTx,
    activityId: string,
    plans: Pick<PostEndPlan, 'identity' | 'startsAt' | 'occurredAt'>[],
  ): Promise<number[]> {
    const memberIds = plans.map(({ identity }) => identity.memberId).filter(Boolean);
    if (!memberIds.length) return [];
    const spans = await tx.participantServiceSegmentRevision.findMany({
      where: {
        identity: { activityId, memberId: { in: memberIds }, populationIncluded: true },
        statusCode: { not: 'superseded' },
        resultCode: 'valid',
      },
      select: {
        identity: { select: { memberId: true } },
        participationIdentityId: true,
        checkInAt: true,
        checkOutAt: true,
      },
    });
    const conflicts: number[] = [];
    plans.forEach(({ identity, startsAt, occurredAt }, index) => {
      if (
        spans.some(
          (span) =>
            span.identity.memberId === identity.memberId &&
            span.checkInAt < occurredAt &&
            (span.checkOutAt
              ? startsAt < span.checkOutAt
              : span.participationIdentityId !== identity.id && span.checkInAt >= startsAt),
        )
      )
        conflicts.push(index);
    });
    return conflicts;
  }

  private async writeManagedOnlinePunch(
    tx: PrismaTx,
    input: NormalizedManagedOnlinePunchInput,
  ): Promise<AppActivityPunchReceiptDto> {
    const activity = await this.access.lockActivity(tx, input.activityId, [
      'published',
      'terminated',
    ]);
    await this.access.assertManagedAttendance(tx, input.activityId, input.currentUser);
    const session = await this.access.lockSession(tx, input.activityId, input.sessionId);
    const identity =
      input.memberCredential === null
        ? await this.access.lockIdentityById(
            tx,
            input.activityId,
            input.sessionId,
            input.participationIdentityId!,
          )
        : await this.access.lockIdentityForMemberCredential(
            tx,
            input.activityId,
            input.sessionId,
            input.memberCredential,
          );
    const existing = await this.findEventByKey(tx, input.eventKey);
    if (existing) {
      return this.replayManagedOnlineEvent({ existing, input, identity });
    }

    this.assertActivityAllowsPunch(activity, input.actionCode);

    const receivedAt = new Date();
    const occurredAt = input.sourceCode === 'import' ? input.occurredAt : receivedAt;
    if (occurredAt === null || !Number.isFinite(occurredAt.getTime())) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    this.assertSessionWindow(session, input.actionCode, occurredAt);
    const priorEvents = await this.eventsForIdentity(tx, identity.id);
    const projection = this.project(priorEvents, session);
    const open = projection.segments.find((segment) => segment.checkOutAt === null) ?? null;
    if (input.actionCode === 'check_in') {
      if (!identity.populationIncluded || identity.currentStatusCode !== 'pass') {
        throw new BizException(BizCode.ATTENDANCE_REGISTRATION_INVALID);
      }
      if (open) throw new BizException(BizCode.ATTENDANCE_PUNCH_OPEN_SEGMENT_EXISTS);
    } else {
      if (!open) throw new BizException(BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT);
      if (occurredAt.getTime() - open.checkInAt.getTime() < MIN_ATTENDANCE_DURATION_MS) {
        throw new BizException(BizCode.ATTENDANCE_PUNCH_MIN_DURATION_NOT_REACHED);
      }
    }
    if (input.sourceCode === 'import') {
      // A CSV can also arrive *after* a paper entry. Check an arrival as a
      // single instant; on departure check the entire resulting interval.
      const barrier = await attendanceWriteBarrier(tx, input.activityId);
      if (barrier) throw new BizException(barrier);
      const conflicts = await this.findSpanConflicts(tx, input.activityId, [
        {
          identity,
          startsAt: open?.checkInAt ?? occurredAt,
          occurredAt: open ? occurredAt : new Date(occurredAt.getTime() + 1),
        },
      ]);
      if (conflicts.length) throw new BizException(ATTENDANCE_MESSAGES.overlap);
    }
    const checkInEvent = open
      ? (priorEvents.find((event) => event.id === open.sourceCheckInEventId) ?? null)
      : null;
    const positionId =
      input.actionCode === 'check_in'
        ? identity.currentPositionId
        : (checkInEvent?.positionId ?? null);
    const locationRule = await this.lockLocationRule(
      tx,
      input.activityId,
      input.sessionId,
      positionId,
    );
    const location = this.locationPolicy.evaluate({
      required: locationRule.required,
      radiusMeters: locationRule.radiusMeters,
      activityLongitude: this.numberOrNull(session.longitude),
      activityLatitude: this.numberOrNull(session.latitude),
      accuracyWarningMeters: session.accuracyWarningMeters,
      request: {
        longitude: input.longitude,
        latitude: input.latitude,
        accuracy: input.accuracy,
      },
    });
    if (!location.allowed) throw new BizException(location.bizCode);

    const requestHash = createManagedOnlineAttendancePunchRequestHash({
      participationIdentityId: identity.id,
      activityId: input.activityId,
      sessionId: input.sessionId,
      actorUserId: input.currentUser.id,
      actionCode: input.actionCode,
      sourceCode: input.sourceCode,
      longitude: location.longitude,
      latitude: location.latitude,
      accuracy: location.accuracy,
      eventKey: input.eventKey,
      reason: input.reason,
      occurredAt: input.sourceCode === 'import' ? occurredAt : null,
    });
    const created = await this.appendManagedPunch(tx, input, {
      session,
      identity,
      priorEvents,
      positionId,
      location,
      occurredAt,
      receivedAt,
      requestHash,
    });
    return this.presentEvent(
      created,
      receivedAt,
      input.actionCode === 'check_in' ? 'open' : 'closed_valid',
    );
  }

  // Online and post-end writes use exactly the same event, projection and audit path.
  private async appendManagedPunch(
    tx: PrismaTx,
    input: NormalizedManagedOnlinePunchInput,
    {
      session,
      identity,
      priorEvents,
      positionId,
      location,
      occurredAt,
      receivedAt,
      requestHash,
    }: LockedPunchFacts & {
      session: LockedSession;
      receivedAt: Date;
      requestHash: string;
      location: Extract<AttendancePunchLocationDecision, { allowed: true }>;
    },
  ): Promise<PunchEventRow> {
    const evidenceRevision = await this.bumpEvidenceRevision(tx, input.activityId, receivedAt);
    const created = await tx.attendancePunchEvent.create({
      data: {
        activityId: input.activityId,
        sessionId: input.sessionId,
        positionId,
        participationIdentityId: identity.id,
        memberId: identity.memberId,
        eventTypeCode: input.actionCode,
        sourceCode: input.sourceCode,
        occurredAt,
        receivedAt,
        operatorUserId: input.currentUser.id,
        operatorMemberId: input.currentUser.memberId,
        reason: input.reason,
        qrCredentialId: null,
        importJobItemId: input.batchJobItemId ?? null,
        deviceId: input.deviceId,
        longitude: location.longitude,
        latitude: location.latitude,
        accuracy: location.accuracy,
        distance: location.distanceMeters,
        geoVerified: location.geoVerified,
        outOfRange: location.outOfRange,
        lowAccuracy: location.lowAccuracy,
        eventKey: input.eventKey,
        requestHash,
        supersedesEventId: null,
        evidenceRevision,
      },
      select: PUNCH_EVENT_SELECT,
    });
    await this.segments.rebuild({
      tx,
      identityId: identity.id,
      events: [...priorEvents, created],
      session,
      operationEventType: input.actionCode,
    });
    await this.audit.logPunch({
      operation: 'attendance-punch.create',
      activityId: input.activityId,
      sessionId: input.sessionId,
      participationIdentityId: identity.id,
      eventId: created.id,
      eventTypeCode: created.eventTypeCode,
      sourceCode: created.sourceCode,
      evidenceRevision,
      supersedesEventId: null,
      actorUserId: input.currentUser.id,
      actorRoleSnap: input.currentUser.role,
      auditMeta: input.auditMeta,
      tx,
    });
    return created;
  }

  private normalizeManagedOnlineInput(
    input: ManagedOnlinePunchInput,
  ): NormalizedManagedOnlinePunchInput {
    const reason = normalizeAttendancePunchReason(input.reason);
    if (input.sourceCode === 'proxy' && reason === null) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    if ((input.participationIdentityId === null) === (input.memberCredential === null)) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    const occurredAt = input.occurredAt ?? null;
    if (
      (input.sourceCode === 'import' &&
        (occurredAt === null || !Number.isFinite(occurredAt.getTime()))) ||
      (input.sourceCode !== 'import' && occurredAt !== null)
    ) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    return { ...input, reason, occurredAt };
  }

  private async writeManagedEvent(args: {
    activityId: string;
    sessionId: string;
    identityId: string;
    actionCode: 'early_departure_close';
    eventKey: string;
    reason: string;
    supersedesEventId: null;
    currentUser: CurrentUserPayload;
    auditMeta: AuditMeta;
  }): Promise<AppActivityPunchReceiptDto> {
    return this.prisma.$transaction(
      async (tx) => {
        const activity = await this.access.lockActivity(tx, args.activityId, [
          'published',
          'terminated',
        ]);
        await this.access.assertManagedAttendance(tx, args.activityId, args.currentUser);
        const session = await this.access.lockSession(tx, args.activityId, args.sessionId);
        const identity = await this.access.lockIdentityById(
          tx,
          args.activityId,
          args.sessionId,
          args.identityId,
        );
        const existing = await this.findEventByKey(tx, args.eventKey);
        if (existing) {
          return this.replayManagedEvent({ existing, args, identity, session, qrVersion: null });
        }
        const now = new Date();
        this.assertSessionWindow(session, 'check_out', now, {
          ignoreUpperBound: activity.statusCode === 'terminated',
        });
        const priorEvents = await this.eventsForIdentity(tx, identity.id);
        const projection = this.project(priorEvents, session);
        const open = projection.segments.find((segment) => segment.checkOutAt === null) ?? null;
        if (!open) throw new BizException(BizCode.ATTENDANCE_PUNCH_CHECK_OUT_REQUIRES_OPEN_SEGMENT);
        const checkInEvent =
          priorEvents.find((event) => event.id === open.sourceCheckInEventId) ?? null;
        const positionId = checkInEvent?.positionId ?? null;
        const requestHash = createAttendancePunchRequestHash({
          operatorUserId: args.currentUser.id,
          memberId: identity.memberId,
          participationIdentityId: identity.id,
          activityId: args.activityId,
          sessionId: args.sessionId,
          positionId,
          eventTypeCode: args.actionCode,
          sourceCode: 'correction',
          deviceId: null,
          occurredAt: now,
          longitude: null,
          latitude: null,
          accuracy: null,
          qrCredentialVersion: null,
          supersedesEventId: null,
          reason: args.reason,
        });
        const evidenceRevision = await this.bumpEvidenceRevision(tx, args.activityId, now);
        const created = await tx.attendancePunchEvent.create({
          data: {
            activityId: args.activityId,
            sessionId: args.sessionId,
            positionId,
            participationIdentityId: identity.id,
            memberId: identity.memberId,
            eventTypeCode: args.actionCode,
            sourceCode: 'correction',
            occurredAt: now,
            receivedAt: now,
            operatorUserId: args.currentUser.id,
            operatorMemberId: args.currentUser.memberId,
            reason: args.reason,
            qrCredentialId: null,
            longitude: null,
            latitude: null,
            accuracy: null,
            distance: null,
            geoVerified: false,
            outOfRange: false,
            lowAccuracy: false,
            eventKey: args.eventKey,
            requestHash,
            supersedesEventId: null,
            evidenceRevision,
          },
          select: PUNCH_EVENT_SELECT,
        });
        await this.segments.rebuild({
          tx,
          identityId: identity.id,
          events: [...priorEvents, created],
          session,
          operationEventType: args.actionCode,
        });
        await this.audit.logPunch({
          operation: 'attendance-punch.create',
          activityId: args.activityId,
          sessionId: args.sessionId,
          participationIdentityId: identity.id,
          eventId: created.id,
          eventTypeCode: created.eventTypeCode,
          sourceCode: created.sourceCode,
          evidenceRevision,
          supersedesEventId: null,
          actorUserId: args.currentUser.id,
          actorRoleSnap: args.currentUser.role,
          auditMeta: args.auditMeta,
          tx,
        });
        return this.presentEvent(created, now, 'closed_zero');
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
  }

  private async correctEvent(input: ManagedCorrectionInput): Promise<AppActivityPunchReceiptDto> {
    const reason = normalizeAttendancePunchReason(input.reason);
    if (reason === null) throw new BizException(BizCode.BAD_REQUEST);
    return this.prisma.$transaction(
      async (tx) => {
        await this.access.lockActivity(tx, input.activityId);
        await this.access.assertManagedAttendance(tx, input.activityId, input.currentUser);
        const targetReference = await tx.attendancePunchEvent.findFirst({
          where: { id: input.eventId, activityId: input.activityId },
          select: { sessionId: true, participationIdentityId: true },
        });
        if (!targetReference) throw new BizException(BizCode.BAD_REQUEST);
        const session = await this.access.lockSession(
          tx,
          input.activityId,
          targetReference.sessionId,
        );
        const identity = await this.access.lockIdentityById(
          tx,
          input.activityId,
          targetReference.sessionId,
          targetReference.participationIdentityId,
        );
        // Target row lock comes after the immutable aggregate/session/identity lock chain.
        const target = await this.access.lockEvent(tx, input.activityId, input.eventId);
        const existing = await this.findEventByKey(tx, input.operationKey);
        if (existing) {
          return this.replayCorrectionEvent(tx, {
            existing,
            input,
            target,
            identity,
            session,
            reason,
          });
        }
        if (target.eventTypeCode === 'void' || target.eventTypeCode === 'replace') {
          throw new BizException(BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
        }
        const directEffect = await tx.attendancePunchEvent.findFirst({
          where: { supersedesEventId: target.id },
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        if (directEffect) throw new BizException(BizCode.ATTENDANCE_PUNCH_EVENT_ALREADY_VOIDED);
        const committed = await tx.ledgerPostingBatch.findFirst({
          where: { statusCode: 'committed', settlementRun: { activityId: input.activityId } },
          select: { id: true },
        });
        if (committed) throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);

        const now = new Date();
        const priorEvents = await this.eventsForIdentity(tx, identity.id);
        // Ordinary replacement timestamps are server-now, so replacing a
        // retrospective fact would move it outside the window and could also
        // erase a short/manual decision. Replays have already returned above.
        const retrospective = new Set(priorEvents.filter(isPostEndPunch).map((event) => event.id));
        const imported = new Set(
          priorEvents.filter((e) => e.sourceCode === 'import').map((e) => e.id),
        );
        if (retrospective.size || imported.size) {
          const pair = this.project(priorEvents, session).segments.find(
            (segment) =>
              segment.sourceCheckInEventId === target.id ||
              segment.sourceCloseEventId === target.id,
          );
          const linked =
            !!pair?.sourceCloseEventId &&
            pair.sourceCheckInEventId === target.id &&
            (retrospective.has(pair.sourceCloseEventId) || retrospective.has(target.id));
          // Freeze both ends of an imported interval, even if the other
          // endpoint was a live scan. Reopening it after sealing strands it.
          const usesImport =
            imported.has(target.id) ||
            !!(
              pair &&
              (imported.has(pair.sourceCheckInEventId) ||
                (pair.sourceCloseEventId && imported.has(pair.sourceCloseEventId)))
            );
          if (linked || retrospective.has(target.id) || usesImport) {
            const barrier = await attendanceWriteBarrier(tx, input.activityId);
            if (barrier) throw new BizException(barrier);
            if (linked || (retrospective.has(target.id) && input.actionCode === 'replace'))
              throw new BizException(ATTENDANCE_MESSAGES.protectedPunch);
          }
        }
        const created = await this.appendCorrectionEvent(
          tx,
          input,
          target,
          identity,
          session,
          priorEvents,
          now,
          reason,
        );
        const afterEvents = [...priorEvents, created];
        return this.presentCorrectionReceipt(created, afterEvents, session);
      },
      { maxWait: 60_000, timeout: 60_000 },
    );
  }

  // Callers already hold the activity, session, identity and target locks.
  private async appendCorrectionEvent(
    tx: PrismaTx,
    input: ManagedCorrectionInput,
    target: PunchEventRow,
    identity: LockedIdentity,
    session: LockedSession,
    priorEvents: PunchEventRow[],
    now: Date,
    reason: string,
  ): Promise<PunchEventRow> {
    const requestHash = createAttendancePunchRequestHash({
      operatorUserId: input.currentUser.id,
      memberId: identity.memberId,
      participationIdentityId: identity.id,
      activityId: input.activityId,
      sessionId: target.sessionId,
      positionId: target.positionId,
      eventTypeCode: input.actionCode,
      sourceCode: 'correction',
      deviceId: null,
      occurredAt: now,
      longitude: null,
      latitude: null,
      accuracy: null,
      qrCredentialVersion: null,
      supersedesEventId: target.id,
      reason,
    });
    const evidenceRevision = await this.bumpEvidenceRevision(tx, input.activityId, now);
    const created = await tx.attendancePunchEvent.create({
      data: {
        activityId: input.activityId,
        sessionId: target.sessionId,
        positionId: target.positionId,
        participationIdentityId: identity.id,
        memberId: identity.memberId,
        eventTypeCode: input.actionCode,
        sourceCode: 'correction',
        occurredAt: now,
        receivedAt: now,
        operatorUserId: input.currentUser.id,
        operatorMemberId: input.currentUser.memberId,
        reason,
        qrCredentialId: null,
        longitude: null,
        latitude: null,
        accuracy: null,
        distance: null,
        geoVerified: false,
        outOfRange: false,
        lowAccuracy: false,
        eventKey: input.operationKey,
        requestHash,
        supersedesEventId: target.id,
        evidenceRevision,
      },
      select: PUNCH_EVENT_SELECT,
    });
    const afterEvents = [...priorEvents, created];
    await this.segments.rebuild({
      tx,
      identityId: identity.id,
      events: afterEvents,
      session,
      operationEventType: input.actionCode,
    });
    await this.audit.logPunch({
      operation: input.actionCode === 'void' ? 'attendance-punch.void' : 'attendance-punch.replace',
      activityId: input.activityId,
      sessionId: target.sessionId,
      participationIdentityId: identity.id,
      eventId: created.id,
      eventTypeCode: created.eventTypeCode,
      sourceCode: created.sourceCode,
      evidenceRevision,
      supersedesEventId: target.id,
      actorUserId: input.currentUser.id,
      actorRoleSnap: input.currentUser.role,
      auditMeta: input.auditMeta,
      tx,
    });
    return created;
  }

  private replaySelfEvent(args: {
    existing: PunchEventRow;
    input: SelfPunchInput;
    identity: LockedIdentity;
    session: LockedSession;
    qrVersion: number;
  }): AppActivityPunchReceiptDto {
    const expected = this.hashForExisting({
      existing: args.existing,
      operatorUserId: args.input.currentUser.id,
      memberId: args.identity.memberId,
      identityId: args.identity.id,
      activityId: args.input.activityId,
      sessionId: args.input.sessionId,
      eventTypeCode: args.input.actionCode,
      sourceCode: 'self_qr',
      deviceId: null,
      longitude: args.input.dto.longitude ?? null,
      latitude: args.input.dto.latitude ?? null,
      accuracy: args.input.dto.accuracy ?? null,
      qrCredentialVersion: args.qrVersion,
      supersedesEventId: null,
      reason: null,
    });
    if (args.existing.requestHash !== expected) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    }
    return this.presentEvent(
      args.existing,
      args.existing.occurredAt,
      args.input.actionCode === 'check_in' ? 'open' : 'closed_valid',
    );
  }

  private replayManagedEvent(args: {
    existing: PunchEventRow;
    args: {
      activityId: string;
      sessionId: string;
      identityId: string;
      actionCode: 'early_departure_close';
      eventKey: string;
      reason: string;
    };
    identity: LockedIdentity;
    session: LockedSession;
    qrVersion: null;
  }): AppActivityPunchReceiptDto {
    const expected = this.hashForExisting({
      existing: args.existing,
      operatorUserId: args.existing.operatorUserId,
      memberId: args.identity.memberId,
      identityId: args.identity.id,
      activityId: args.args.activityId,
      sessionId: args.args.sessionId,
      eventTypeCode: 'early_departure_close',
      sourceCode: 'correction',
      deviceId: null,
      longitude: null,
      latitude: null,
      accuracy: null,
      qrCredentialVersion: null,
      supersedesEventId: null,
      reason: args.args.reason,
    });
    if (args.existing.requestHash !== expected) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    }
    return this.presentEvent(args.existing, args.existing.occurredAt, 'closed_zero');
  }

  private replayManagedOnlineEvent(args: {
    existing: PunchEventRow;
    input: NormalizedManagedOnlinePunchInput;
    identity: LockedIdentity;
  }): AppActivityPunchReceiptDto {
    const expected = createManagedOnlineAttendancePunchRequestHash({
      activityId: args.input.activityId,
      sessionId: args.input.sessionId,
      actorUserId: args.input.currentUser.id,
      participationIdentityId: args.identity.id,
      actionCode: args.input.actionCode,
      sourceCode: args.input.sourceCode,
      longitude: args.input.longitude,
      latitude: args.input.latitude,
      accuracy: args.input.accuracy,
      eventKey: args.input.eventKey,
      reason: args.input.reason,
      occurredAt: args.input.sourceCode === 'import' ? args.input.occurredAt : null,
    });
    if (args.existing.requestHash !== expected) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    }
    if ((args.existing.importJobItemId ?? null) !== (args.input.batchJobItemId ?? null)) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    }
    return this.presentEvent(
      args.existing,
      args.existing.occurredAt,
      args.input.actionCode === 'check_in' ? 'open' : 'closed_valid',
    );
  }

  private async replayCorrectionEvent(
    tx: PrismaTx,
    args: {
      existing: PunchEventRow;
      input: ManagedCorrectionInput;
      target: PunchEventRow;
      identity: LockedIdentity;
      session: LockedSession;
      reason: string;
    },
  ): Promise<AppActivityPunchReceiptDto> {
    const expected = this.hashForExisting({
      existing: args.existing,
      operatorUserId: args.input.currentUser.id,
      memberId: args.identity.memberId,
      identityId: args.identity.id,
      activityId: args.input.activityId,
      sessionId: args.target.sessionId,
      eventTypeCode: args.input.actionCode,
      sourceCode: 'correction',
      deviceId: null,
      longitude: null,
      latitude: null,
      accuracy: null,
      qrCredentialVersion: null,
      supersedesEventId: args.target.id,
      reason: args.reason,
    });
    if (args.existing.requestHash !== expected) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_IDEMPOTENCY_CONFLICT);
    }
    const originalEvents = await this.eventsForIdentity(
      tx,
      args.identity.id,
      args.existing.evidenceRevision,
    );
    return this.presentCorrectionReceipt(args.existing, originalEvents, args.session);
  }

  private presentCorrectionReceipt(
    event: PunchEventRow,
    events: PunchEventRow[],
    session: LockedSession,
  ): AppActivityPunchReceiptDto {
    const projection = this.project(events, session);
    const hasOpen = projection.segments.some((segment) => segment.checkOutAt === null);
    return this.presentEvent(event, event.occurredAt, hasOpen ? 'open' : 'closed_valid');
  }

  private hashForExisting(args: {
    existing: PunchEventRow;
    operatorUserId: string;
    memberId: string;
    identityId: string;
    activityId: string;
    sessionId: string;
    eventTypeCode: CommandAction;
    sourceCode: 'self_qr' | ManagedOnlineSource | 'correction';
    deviceId: string | null;
    longitude: number | null;
    latitude: number | null;
    accuracy: number | null;
    qrCredentialVersion: number | null;
    supersedesEventId: string | null;
    reason: string | null;
  }): string {
    return createAttendancePunchRequestHash({
      operatorUserId: args.operatorUserId,
      memberId: args.memberId,
      participationIdentityId: args.identityId,
      activityId: args.activityId,
      sessionId: args.sessionId,
      positionId: args.existing.positionId,
      eventTypeCode: args.eventTypeCode,
      sourceCode: args.sourceCode,
      deviceId: args.deviceId,
      occurredAt: args.existing.occurredAt,
      longitude: args.longitude,
      latitude: args.latitude,
      accuracy: args.accuracy,
      qrCredentialVersion: args.qrCredentialVersion,
      supersedesEventId: args.supersedesEventId,
      reason: args.reason,
    });
  }

  private async eventsForIdentity(
    tx: PrismaTx,
    identityId: string,
    throughRevision?: number,
  ): Promise<PunchEventRow[]> {
    return tx.attendancePunchEvent.findMany({
      where: {
        participationIdentityId: identityId,
        evidenceRevision: throughRevision === undefined ? undefined : { lte: throughRevision },
      },
      select: PUNCH_EVENT_SELECT,
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
    });
  }

  private project(events: PunchEventRow[], session: LockedSession) {
    const projection = this.projector.rebuild(
      events.map((event) => this.asProjectionEvent(event)),
      {
        sessionStartAt: session.startAt,
        sessionEndAt: session.endAt,
        lateGraceMinutes: session.lateGraceMinutes,
        earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
      },
    );
    if (projection.chainAnomalies.length > 0) {
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    }
    return projection;
  }

  private asProjectionEvent(event: {
    id: string;
    eventTypeCode: string;
    occurredAt: Date;
    supersedesEventId: string | null;
  }) {
    return {
      id: event.id,
      eventTypeCode: event.eventTypeCode,
      occurredAt: event.occurredAt,
      supersedesEventId: event.supersedesEventId,
    };
  }

  private async lockLocationRule(
    tx: PrismaTx,
    activityId: string,
    sessionId: string,
    positionId: string | null,
  ): Promise<{ required: boolean; radiusMeters: number | null }> {
    if (positionId === null) {
      const session = await tx.activitySession.findFirst({
        where: { id: sessionId, activityId, deletedAt: null },
        select: { locationRequired: true, radiusMeters: true },
      });
      if (!session) throw new BizException(BizCode.BAD_REQUEST);
      return { required: session.locationRequired, radiusMeters: session.radiusMeters };
    }
    const position = await tx.activitySessionPosition.findFirst({
      where: { id: positionId, activityId, sessionId, deletedAt: null },
      select: {
        locationRequired: true,
        radiusMeters: true,
        session: { select: { locationRequired: true, radiusMeters: true } },
      },
    });
    if (!position) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    return {
      required: position.locationRequired ?? position.session.locationRequired,
      radiusMeters: position.radiusMeters ?? position.session.radiusMeters,
    };
  }

  private assertSessionWindow(
    session: LockedSession,
    action: SelfAction,
    now: Date,
    options: { ignoreUpperBound?: boolean } = {},
  ): void {
    const { opensAt, closesAt } = activityPunchPeriod(
      session.activity,
      action,
      session.terminationCheckOutDeadline,
    );
    // Staff can close a terminated activity's open segment after its punch period.
    if (now < opensAt || (!options.ignoreUpperBound && now > closesAt)) {
      throw new BizException(BizCode.ATTENDANCE_PUNCH_OUTSIDE_WINDOW);
    }
  }

  private assertActivityAllowsPunch(activity: LockedActivity, action: SelfAction): void {
    if (activity.statusCode === 'terminated' && action !== 'check_out') {
      throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
    }
  }

  private async bumpEvidenceRevision(tx: PrismaTx, activityId: string, now: Date): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ id: string; evidenceRevision: number }>>(Prisma.sql`
      SELECT "id", "evidenceRevision" FROM "ActivityEvidenceState"
      WHERE "activityId" = ${activityId}
      FOR UPDATE
    `);
    if (rows.length !== 1) throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    const next = rows[0].evidenceRevision + 1;
    await tx.activityEvidenceState.update({
      where: { id: rows[0].id },
      data: { evidenceRevision: next, lastEvidenceAt: now, version: { increment: 1 } },
    });
    return next;
  }

  private async findEventByKey(tx: PrismaTx, eventKey: string): Promise<PunchEventRow | null> {
    return tx.attendancePunchEvent.findUnique({ where: { eventKey }, select: PUNCH_EVENT_SELECT });
  }

  private presentEvent(
    event: PunchEventRow,
    serverTime: Date,
    segmentStatusCode: 'open' | 'closed_valid' | 'closed_zero',
  ): AppActivityPunchReceiptDto {
    return this.presenter.presentReceipt(
      {
        eventId: event.id,
        eventTypeCode: event.eventTypeCode,
        occurredAt: event.occurredAt,
        segmentStatusCode,
        distanceMeters: this.numberOrNull(event.distance),
        geoVerified: event.geoVerified,
        lowAccuracy: event.lowAccuracy,
        nextAllowedAction: segmentStatusCode === 'open' ? 'check_out' : 'check_in',
      },
      serverTime,
    );
  }

  private numberOrNull(value: Prisma.Decimal | number | null): number | null {
    return value === null ? null : Number(value);
  }
}
