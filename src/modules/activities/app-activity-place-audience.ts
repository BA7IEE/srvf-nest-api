import type { Prisma } from '@prisma/client';

export function selectPlaceAudience(memberId: string) {
  return {
    activityPlaces: {
      where: {
        roleCode: 'primary',
        OR: [{ sessionId: null }, { session: { deletedAt: null, statusCode: 'scheduled' } }],
      },
      select: { addressText: true, sessionId: true, visibilityCode: true },
    },
    responsibilityAssignments: {
      where: { memberId, status: 'active' },
      select: { id: true },
      take: 1,
    },
    registrations: {
      where: { memberId, statusCode: 'pass', deletedAt: null },
      select: { id: true },
      take: 1,
    },
    participationIdentities: {
      where: { memberId, currentStatusCode: 'pass', registration: { deletedAt: null } },
      select: { sessionId: true },
    },
  } as const satisfies Prisma.ActivitySelect;
}

export type PlaceAudienceSelect = ReturnType<typeof selectPlaceAudience>;
type PlaceAudience = Prisma.ActivityGetPayload<{ select: PlaceAudienceSelect }>;

export function visibleLocation(
  row: PlaceAudience,
  address: string,
  sessionId: string | null,
): string {
  const scoped = row.activityPlaces.filter((place) => place.sessionId === sessionId);
  // Approved compatible text may be newer than the primary place. If the scoped place does not
  // account for that text, also enforce the audience of any exact address match in another scope.
  const normalized = address.trim();
  const places = scoped.some((place) => place.addressText.trim() === normalized)
    ? scoped
    : [
        ...scoped,
        ...row.activityPlaces.filter(
          (place) => place.sessionId !== sessionId && place.addressText.trim() === normalized,
        ),
      ];
  const visible = places.every((place) => {
    switch (place.visibilityCode) {
      case 'public':
        return true;
      case 'staff':
        return row.responsibilityAssignments.length > 0;
      case 'accepted':
        return place.sessionId === null
          ? row.registrations.length > 0 || row.participationIdentities.length > 0
          : row.participationIdentities.some((identity) => identity.sessionId === place.sessionId);
      default:
        return false;
    }
  });
  return visible ? address : '';
}
