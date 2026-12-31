import { MemberStatus, Prisma, type Role } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import { lockAndReadLiveMemberLifecycle } from '../members/member-lifecycle-lock';
import { compareUtf8 } from './activity-allocation-request-hash';
import type { ActivityRegistrationAuditRecorder } from './activity-registration-audit-recorder';
import {
  registrationStatusAfterReview,
  reviewPlans,
  sessionReviewOpen,
} from './activity-registration-session-review';

type PrismaTx = Prisma.TransactionClient;
type Restored = { registrationId: string; memberId: string };

// Activity is locked by the caller. Expansion has already locked the affected members
// before projecting buckets. The cancellation path retains its existing lifecycle check.
export async function restoreReviewQueue(
  tx: PrismaTx,
  activity: { id: string; statusCode: string; endAt: Date },
  input: { promotedAt: Date; actorUser: { id: string; role: Role }; auditMeta: AuditMeta },
  audit: Pick<ActivityRegistrationAuditRecorder, 'logAllocationPromotion'>,
  targets?: ReadonlySet<string>,
): Promise<Restored[]> {
  if (activity.statusCode !== 'published' || activity.endAt <= input.promotedAt) return [];
  if (
    await tx.evidenceSeal.findFirst({
      where: { activityId: activity.id, statusCode: 'active' },
      select: { id: true },
    })
  )
    return [];
  const plan = (await reviewPlans(tx, [activity.id], false, input.promotedAt)).get(activity.id);
  if (!plan) return [];
  const promoted = new Map<string, { registrationId: string; memberId: string }>();
  for (const row of plan.queue) {
    if (row.statusCode !== 'waitlisted' || !plan.allowed(row)) continue;
    if (targets) {
      if (!targets.has(row.id)) continue;
    } else {
      const member = await lockAndReadLiveMemberLifecycle(tx, row.memberId);
      if (member?.status !== MemberStatus.ACTIVE) continue;
    }
    // 这里只恢复人工审核入口。资料失效的队首仍须能被拒绝或撤回，不能跳过或占实位。
    // 通过时由新旧审批命令在锁内重新核验资格和实际容量。
    const revision = row.revision + 1;
    await tx.activityParticipationRevision.create({
      data: {
        identityId: row.id,
        revision,
        statusCode: 'pending',
        positionId: row.positionId,
        preferenceSnapshot: row.preferenceSnapshot ?? Prisma.JsonNull,
        effectiveAt: input.promotedAt,
        createdByUserId: input.actorUser.id,
        sourceCode: row.sourceCode,
        requestKey: row.requestKey,
        requestHash: row.requestHash,
      },
    });
    const changed = await tx.activityParticipationIdentity.updateMany({
      where: {
        id: row.id,
        currentRevision: row.revision,
        currentStatusCode: 'waitlisted',
        version: row.version,
        capacityReservationId: null,
        currentPositionId: null,
        populationIncluded: false,
      },
      data: {
        currentRevision: revision,
        currentStatusCode: 'pending',
        version: { increment: 1 },
      },
    });
    if (changed.count !== 1)
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    promoted.set(row.registrationId, {
      registrationId: row.registrationId,
      memberId: row.memberId,
    });
    await audit.logAllocationPromotion({
      registrationId: row.registrationId,
      activityId: activity.id,
      allocationBatchId: null,
      modeCode: 'first_come',
      actorUserId: input.actorUser.id,
      actorRoleSnap: input.actorUser.role,
      tx,
      auditMeta: input.auditMeta,
    });
  }
  await reconcileRegistrationHeaders(tx, new Set(promoted.keys()));
  return [...promoted.values()];
}

export async function reconcileRegistrationHeaders(
  tx: PrismaTx,
  registrationIds: ReadonlySet<string>,
): Promise<void> {
  for (const registrationId of [...registrationIds].sort(compareUtf8)) {
    const identities = await tx.activityParticipationIdentity.findMany({
      where: { registrationId },
      select: { currentStatusCode: true },
    });
    if (identities.length === 0)
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
    const statusCode = registrationStatusAfterReview(
      identities.map((identity) => identity.currentStatusCode),
    );
    const updated = await tx.activityRegistration.updateMany({
      where: { id: registrationId, deletedAt: null },
      data: {
        statusCode,
        statusSummaryCode: statusCode === 'reject' ? 'not_selected' : 'active',
      },
    });
    if (updated.count !== 1)
      throw new BizException(BizCode.ACTIVITY_CAPACITY_RECONCILIATION_FAILED);
  }
}

// The published activity root is locked by the caller. Physical session/position rows
// already contain the approved target, while the buckets still contain the old limits.
export async function lockExpandedReviewTargets(tx: PrismaTx, activityId: string, at: Date) {
  const rows = await tx.$queryRaw<Array<{ id: string; memberId: string }>>(Prisma.sql`
    SELECT i.id,i."memberId"
    FROM "ActivityRegistration" r
    JOIN "ActivityParticipationIdentity" i ON i."registrationId"=r.id AND r."memberId"=i."memberId"
    JOIN "Activity" a ON a.id=i."activityId" AND a.id=r."activityId"
    JOIN "ActivitySession" s ON s.id=i."sessionId" AND s."activityId"=a.id
    JOIN "ActivityParticipationRevision" pr ON pr."identityId"=i.id AND pr.revision=i."currentRevision"
    LEFT JOIN "ActivitySessionPosition" pos ON pos.id=pr."positionId" AND pos."sessionId"=s.id AND pos."deletedAt" IS NULL
    WHERE a.id=${activityId} AND a."allocationModeCode"='first_come'
      AND ${sessionReviewOpen(at)}
      AND i."currentStatusCode"='waitlisted' AND pr."statusCode"='waitlisted'
      AND pr."allocationBatchId" IS NULL AND pr."sourceCode" IN ('self','invitation')
      AND r."deletedAt" IS NULL AND (pr."positionId" IS NULL OR pos.id IS NOT NULL)
      AND EXISTS (SELECT 1 FROM "ActivityCapacityBucket" b WHERE b."activityId"=a.id
        AND b.capacity IS NOT NULL AND (
          (b."scopeTypeCode"='activity_person' AND b."scopeId"=a.id AND (a.capacity IS NULL OR a.capacity>b.capacity))
          OR (b."scopeTypeCode"='session_participation' AND b."scopeId"=s.id AND (s.capacity IS NULL OR s.capacity>b.capacity))
          OR (b."scopeTypeCode"='position_participation' AND b."scopeId"=pos.id AND (pos.capacity IS NULL OR pos.capacity>b.capacity))
        ))
    ORDER BY r.id COLLATE "C",i.id COLLATE "C" FOR UPDATE OF r,i
  `);
  if (!rows.length) return new Set<string>();
  const members = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM "Member" WHERE id=ANY(${[...new Set(rows.map((r) => r.memberId))]}::text[])
      AND status='ACTIVE' AND "deletedAt" IS NULL ORDER BY id COLLATE "C" FOR UPDATE
  `);
  const live = new Set(members.map((m) => m.id));
  return new Set(rows.filter((row) => live.has(row.memberId)).map((row) => row.id));
}
