import type { Prisma } from '@prisma/client';
import {
  contributionPolicyTemplatePositionKey,
  type ActivityContributionPolicySelectionDocument,
  type ActivityContributionPolicyStablePosition,
  type ActivityContributionPolicyTemplateSelection,
} from './activity-contribution-policy-selection';

type PositionReference = { sessionId: string; positionId: string };

export function contributionPolicyPositionReferenceKey(ref: PositionReference): string {
  return JSON.stringify([ref.sessionId, ref.positionId]);
}

/** Only a matching, physically archived position can remain in a selection without a live target. */
export async function readArchivedContributionPolicyPositions(
  tx: Prisma.TransactionClient,
  activityId: string,
  selection: ActivityContributionPolicySelectionDocument,
  liveTargets: readonly PositionReference[],
): Promise<readonly { id: string; sessionId: string }[]> {
  const live = new Set(liveTargets.map(contributionPolicyPositionReferenceKey));
  const unrepresented = new Set<string>();
  const referencedIds = new Set<string>();
  for (const { scope } of Object.values(selection.items)) {
    if (scope.layerCode !== 'position' || !scope.sessionId || !scope.positionId) continue;
    const key = contributionPolicyPositionReferenceKey({
      sessionId: scope.sessionId,
      positionId: scope.positionId,
    });
    if (live.has(key)) continue;
    unrepresented.add(key);
    referencedIds.add(scope.positionId);
  }
  if (referencedIds.size === 0) return [];
  const archived = await tx.activitySessionPosition.findMany({
    where: {
      activityId,
      id: { in: [...referencedIds] },
      session: { activityId },
      OR: [{ deletedAt: { not: null } }, { session: { deletedAt: { not: null } } }],
    },
    select: { id: true, sessionId: true },
  });
  return archived.filter((position) =>
    unrepresented.has(
      contributionPolicyPositionReferenceKey({
        sessionId: position.sessionId,
        positionId: position.id,
      }),
    ),
  );
}

/** Stable-code template intent survives the temporary absence of a proven archived slot. */
export async function readArchivedContributionPolicyTemplatePositions(
  tx: Prisma.TransactionClient,
  activityId: string,
  template: ActivityContributionPolicyTemplateSelection | null,
  liveTargets: readonly ActivityContributionPolicyStablePosition[],
): Promise<readonly ActivityContributionPolicyStablePosition[]> {
  if (!template?.positionOverrides.length) return [];
  const live = new Set(liveTargets.map(contributionPolicyTemplatePositionKey));
  const removed = template.positionOverrides.filter(
    (target) => !live.has(contributionPolicyTemplatePositionKey(target)),
  );
  if (removed.length === 0) return [];
  const positions = await tx.activitySessionPosition.findMany({
    where: {
      activityId,
      code: { in: [...new Set(removed.map(({ positionCode }) => positionCode))] },
      session: {
        activityId,
        code: { in: [...new Set(removed.map(({ sessionCode }) => sessionCode))] },
      },
      OR: [{ deletedAt: { not: null } }, { session: { deletedAt: { not: null } } }],
    },
    select: { code: true, session: { select: { code: true } } },
  });
  return positions.map(({ code, session }) => ({ sessionCode: session.code, positionCode: code }));
}
