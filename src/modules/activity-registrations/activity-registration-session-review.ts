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

type ReviewActor = { id: string; memberId: string | null };

// 所有提交、接邀、现场和批次的原始键至多 128 字符。服务端键超过此长度，
// 限于本次审核的参与修订。活动锁串行同键检查，不占用原报名的 requestKey。
export function sessionReviewKey(command: SessionReviewCommand, actor: ReviewActor) {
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
    actor.id,
    actor.memberId,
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

export function sessionDecision(
  command: SessionReviewCommand,
  actor: ReviewActor,
  rows: DecisionRow[],
) {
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
    row.reviewedByUserId !== actor.id ||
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

type Priority = QueueItem & {
  activityId: string;
  registrationId: string;
  version: number;
  revision: number;
  statusCode: string;
  requestKey: string;
  requestHash: string;
  sourceCode: string;
  preferenceSnapshot: Prisma.JsonValue;
  submittedAt: Date;
};
// 仅用于已初始化的 first_come 正式身份。写侧在活动锁后采时，读侧整次查询共用同一时刻。
export function sessionReviewOpen(at: Date, identity = Prisma.sql`i.id`) {
  return Prisma.sql`a."deletedAt" IS NULL AND a."statusCode"='published' AND a."endAt" > ${at}
    AND s."deletedAt" IS NULL AND s."statusCode"='scheduled' AND s."endAt" > ${at}
    AND NOT EXISTS (SELECT 1 FROM "EvidenceSeal" e WHERE e."activityId"=a.id AND e."statusCode"='active')
    AND NOT EXISTS (SELECT 1 FROM "AttendancePunchEvent" punch WHERE punch."participationIdentityId"=${identity})
    AND NOT EXISTS (SELECT 1 FROM "ParticipantServiceSegmentRevision" seg WHERE seg."participationIdentityId"=${identity})`;
}

export const sessionReviewInitialized = Prisma.sql`
  EXISTS (SELECT 1 FROM "ActivityCapacityBucket" b WHERE b."activityId" = a.id
    AND b."scopeTypeCode" = 'session_participation' AND b."scopeId" = s.id)
  AND EXISTS (SELECT 1 FROM "ActivityCapacityBucket" b WHERE b."activityId" = a.id
    AND b."scopeTypeCode" = 'activity_person' AND b."scopeId" = a.id)`;

// 写侧必须已持有活动根锁。读侧同批加载所有活动，不为每个报名重复读桶。
export async function reviewPlans(
  tx: Prisma.TransactionClient,
  ids: string[],
  includeEmpty = false,
  decisionAt?: Date,
) {
  const plans = new Map<string, { queue: Priority[]; allowed: ReturnType<typeof reviewBudget> }>();
  if (!ids.length) return plans;
  // 人工恢复与审拒沿用各自的判定时刻。先排除已结束的场次，避免占掉后场最后一个人数名额。
  const sessionTime = decisionAt
    ? Prisma.sql`s."endAt" > ${decisionAt}`
    : Prisma.sql`s."endAt">=CURRENT_TIMESTAMP`;
  const queue = await tx.$queryRaw<Priority[]>(Prisma.sql`
    SELECT i.id,i."memberId",i."sessionId",p."positionId",i."activityId",i."registrationId",i.version,
      p.revision,p."statusCode",p."requestKey",p."requestHash",p."sourceCode",p."preferenceSnapshot",rr."submittedAt"
    FROM "ActivityParticipationIdentity" i
    JOIN "ActivityRegistration" r ON r.id=i."registrationId" AND r."activityId"=i."activityId"
      AND r."memberId"=i."memberId" AND r."deletedAt" IS NULL AND r."statusCode" IN ('pending','pass','waitlisted')
    JOIN "ActivitySession" s ON s.id=i."sessionId" AND s."activityId"=i."activityId"
      AND s."deletedAt" IS NULL AND s."statusCode"='scheduled' AND ${sessionTime}
    JOIN "ActivityParticipationRevision" p ON p."identityId"=i.id AND p.revision=i."currentRevision"
      AND p."statusCode"=i."currentStatusCode" AND p."allocationBatchId" IS NULL AND p."sourceCode" IN ('self','invitation')
    JOIN "ActivityRegistrationRevision" rr ON rr."registrationId"=r.id
      AND rr."sourceCode"=p."sourceCode" AND rr."requestKey"=p."requestKey" AND rr."requestHash"=p."requestHash"
    JOIN "Activity" a ON a.id=i."activityId" AND a."allocationModeCode"='first_come'
      AND a."deletedAt" IS NULL AND a."statusCode"='published'
    JOIN "Member" m ON m.id=i."memberId" AND m."deletedAt" IS NULL AND m.status='ACTIVE'
    WHERE i."activityId"=ANY(${ids}::text[]) AND (p."statusCode"='waitlisted' OR
      (p."statusCode"='pending' AND EXISTS (SELECT 1 FROM "ActivityParticipationRevision" w
        WHERE w."identityId"=i.id AND w.revision=p.revision-1 AND w."statusCode"='waitlisted'
        AND w."requestKey"=p."requestKey" AND w."requestHash"=p."requestHash")))
      AND (p."positionId" IS NULL OR EXISTS (SELECT 1 FROM "ActivitySessionPosition" pos
        WHERE pos.id=p."positionId" AND pos."sessionId"=s.id AND pos."deletedAt" IS NULL))
    ORDER BY rr."submittedAt",i.id COLLATE "C"
  `);
  if (!queue.length && !includeEmpty) return plans;
  const buckets = await tx.activityCapacityBucket.findMany({
    where: { activityId: { in: ids } },
    select: {
      activityId: true,
      scopeTypeCode: true,
      scopeId: true,
      capacity: true,
      occupied: true,
    },
  });
  const active = await tx.capacityReservation.findMany({
    where: { activityId: { in: ids }, reservationType: 'activity_person', status: 'active' },
    select: { activityId: true, memberId: true },
  });
  function group<T extends { activityId: string | null }>(items: T[]) {
    const groups = new Map<string, T[]>();
    for (const item of items) {
      if (!item.activityId) continue;
      const rows = groups.get(item.activityId) ?? [];
      rows.push(item);
      groups.set(item.activityId, rows);
    }
    return groups;
  }
  const queues = group(queue),
    caps = group(buckets),
    people = group(active);
  for (const id of ids) {
    const rows = queues.get(id) ?? [];
    const allowed = reviewBudget(
      id,
      rows,
      caps.get(id) ?? [],
      (people.get(id) ?? []).flatMap((r) => (r.memberId ? [r.memberId] : [])),
    );
    plans.set(id, { queue: rows, allowed });
  }
  return plans;
}

export async function lockedReviewBudget(
  tx: Prisma.TransactionClient,
  activityId: string,
  decisionAt?: Date,
) {
  return (await reviewPlans(tx, [activityId], false, decisionAt)).get(activityId)?.allowed;
}
// pr 是本场待审修订。旧重开没有申请键，沿同一身份严格回退相邻的「驳回、重开」对。
// 跳号、分配、取消、任意 admin 代建或没有原申请的修订不能成为可审核来源。
export const sessionApplication = Prisma.sql`
  JOIN LATERAL (
    WITH RECURSIVE chain AS (
      SELECT pr.*
      UNION ALL
      SELECT earlier.* FROM chain c
      JOIN "ActivityParticipationRevision" rejected ON rejected."identityId"=c."identityId"
        AND rejected.revision=c.revision-1 AND rejected."statusCode"='rejected'
        AND rejected."sourceCode"='admin' AND rejected."allocationBatchId" IS NULL
        AND rejected."reviewedAt" IS NOT NULL AND rejected."reviewedByUserId" IS NOT NULL
      JOIN "ActivityParticipationRevision" earlier ON earlier."identityId"=c."identityId"
        AND earlier.revision=c.revision-2 AND earlier."statusCode"='pending'
        AND earlier."allocationBatchId" IS NULL
      WHERE c."sourceCode"='admin' AND c."statusCode"='pending' AND c."createdByUserId" IS NOT NULL
        AND c."requestKey" IS NULL AND c."requestHash" IS NULL AND c."allocationBatchId" IS NULL
    )
    SELECT * FROM chain WHERE "sourceCode" IN ('self','invitation')
      AND "statusCode"='pending' AND "allocationBatchId" IS NULL
  ) submitted ON TRUE
`;
