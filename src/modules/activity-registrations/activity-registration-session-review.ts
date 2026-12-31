import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

export interface SessionReviewCommand {
  activityId: string;
  registrationId: string;
  sessionId: string;
  participationIdentityId: string;
  expectedIdentityRevision: number;
  operationKey: string;
  reviewNote?: string;
  action: 'approve' | 'reject';
}

function digest(parts: readonly unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

// 所有提交、接邀、现场和批次的原始键至多 128 字符。服务端键超过此长度，
// 限于本次审核的参与修订。活动锁串行同键检查，不占用原报名的 requestKey。
export function sessionReviewKey(command: SessionReviewCommand, actor: string) {
  const {
    activityId,
    registrationId,
    sessionId,
    participationIdentityId,
    expectedIdentityRevision,
    operationKey,
    reviewNote,
    action,
  } = command;
  const requestKey = 'session-review:v1:' + digest([activityId]) + ':' + digest([operationKey]);
  const requestHash = digest([
    requestKey,
    actor,
    action,
    activityId,
    registrationId,
    sessionId,
    participationIdentityId,
    expectedIdentityRevision,
    reviewNote ?? null,
  ]);
  return { requestKey, requestHash };
}

type DecisionRow = {
  identityId: string;
  revision: number;
  requestHash: string | null;
  reviewedByUserId: string | null;
  reviewedAt: Date | null;
  statusCode: string;
  sourceCode: string;
  allocationBatchId: string | null;
  identity: { registrationId: string; sessionId: string };
};

export function sessionDecision(command: SessionReviewCommand, actor: string, rows: DecisionRow[]) {
  if (!rows.length) return null;
  const row = rows[0];
  const statusCode = command.action === 'approve' ? 'pass' : 'rejected';
  if (
    rows.length !== 1 ||
    row.requestHash !== sessionReviewKey(command, actor).requestHash ||
    row.identityId !== command.participationIdentityId ||
    row.identity.registrationId !== command.registrationId ||
    row.identity.sessionId !== command.sessionId ||
    row.revision !== command.expectedIdentityRevision + 1 ||
    row.reviewedByUserId !== actor ||
    !row.reviewedAt ||
    row.statusCode !== statusCode ||
    row.sourceCode !== 'admin' ||
    row.allocationBatchId !== null
  ) {
    throw new BizException(BizCode.ACTIVITY_REGISTRATION_OPERATION_KEY_CONFLICT);
  }
  return {
    registrationId: row.identity.registrationId,
    sessionId: row.identity.sessionId,
    participationIdentityId: row.identityId,
    identityRevision: row.revision,
    statusCode,
    reviewedAt: row.reviewedAt,
  };
}

export function registrationStatusAfterReview(statuses: string[]) {
  if (statuses.some((s) => ['pass', 'attended', 'settled'].includes(s))) return 'pass';
  if (statuses.includes('pending')) return 'pending';
  if (statuses.includes('waitlisted')) return 'waitlisted';
  return 'reject';
}

type QueueItem = { id: string; memberId: string; sessionId: string; positionId: string | null };
type Budget = { scopeTypeCode: string; scopeId: string; capacity: number | null; occupied: number };

// 同一人在多个场次只扣一次活动人数。仅本地试算，不写桶、不提前预留。
export function reviewBudget(
  activityId: string,
  queue: QueueItem[],
  buckets: Budget[],
  active: string[],
) {
  const people = new Set(active);
  const available = new Map(
    buckets.map((b) => [
      b.scopeTypeCode + ':' + b.scopeId,
      b.capacity === null ? Infinity : b.capacity - b.occupied,
    ]),
  );
  const keys = ({ memberId, sessionId, positionId }: QueueItem) => [
    'session_participation:' + sessionId,
    ...(positionId === null ? [] : ['position_participation:' + positionId]),
    ...(people.has(memberId) ? [] : ['activity_person:' + activityId]),
  ];
  const fits = (row: QueueItem) => keys(row).every((k) => (available.get(k) ?? 0) > 0);
  const protectedIds = new Map<string, string | null>();
  for (const row of queue) {
    if (!fits(row)) continue;
    protectedIds.set(row.id, row.positionId);
    for (const k of keys(row)) available.set(k, (available.get(k) ?? 0) - 1);
    people.add(row.memberId);
  }
  return (row: QueueItem) =>
    protectedIds.has(row.id) ? protectedIds.get(row.id) === row.positionId : fits(row);
}

// 调用方持有活动根锁。正式候补和由候补恢复的优先待审沿用原申请时间。
export async function lockedReviewBudget(tx: Prisma.TransactionClient, activityId: string) {
  const queue = await tx.$queryRaw<QueueItem[]>(Prisma.sql`
    SELECT i.id,i."memberId",i."sessionId",p."positionId"
    FROM "ActivityParticipationIdentity" i
    JOIN "ActivityRegistration" r ON r.id=i."registrationId" AND r."activityId"=i."activityId"
      AND r."memberId"=i."memberId" AND r."deletedAt" IS NULL AND r."statusCode" IN ('pending','pass','waitlisted')
    JOIN "ActivitySession" s ON s.id=i."sessionId" AND s."activityId"=i."activityId"
      AND s."deletedAt" IS NULL AND s."statusCode"='scheduled' AND s."endAt">=CURRENT_TIMESTAMP
    JOIN "ActivityParticipationRevision" p ON p."identityId"=i.id AND p.revision=i."currentRevision"
      AND p."statusCode"=i."currentStatusCode" AND p."allocationBatchId" IS NULL AND p."sourceCode" IN ('self','invitation')
    JOIN "ActivityRegistrationRevision" rr ON rr."registrationId"=r.id
      AND rr."requestKey"=p."requestKey" AND rr."requestHash"=p."requestHash"
    WHERE i."activityId"=${activityId} AND (p."statusCode"='waitlisted' OR
      (p."statusCode"='pending' AND EXISTS (SELECT 1 FROM "ActivityParticipationRevision" w
        WHERE w."identityId"=i.id AND w.revision=p.revision-1 AND w."statusCode"='waitlisted'
        AND w."requestKey"=p."requestKey" AND w."requestHash"=p."requestHash")))
      AND (p."positionId" IS NULL OR EXISTS (SELECT 1 FROM "ActivitySessionPosition" pos
        WHERE pos.id=p."positionId" AND pos."sessionId"=s.id AND pos."deletedAt" IS NULL))
    ORDER BY rr."submittedAt",i.id COLLATE "C"
  `);
  if (!queue.length) return null;
  const buckets = await tx.activityCapacityBucket.findMany({ where: { activityId } });
  const active = await tx.capacityReservation.findMany({
    where: { activityId, reservationType: 'activity_person', status: 'active' },
    select: { memberId: true },
  });
  return reviewBudget(
    activityId,
    queue,
    buckets,
    active.flatMap((r) => (r.memberId ? [r.memberId] : [])),
  );
}
