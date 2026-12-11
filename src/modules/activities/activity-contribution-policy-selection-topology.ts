import type { Prisma } from '@prisma/client';
import type { ActivityContributionPolicySelectionDocument } from './activity-contribution-policy-selection';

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
