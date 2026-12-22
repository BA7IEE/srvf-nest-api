import type { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { projectPlaceCoordinate } from './activity-place-coordinate-projection';

type Scalar = number | string | Prisma.Decimal | null;
type Address = {
  address: string;
  longitude?: Scalar;
  latitude?: Scalar;
  required?: boolean | null;
};
type ActivityLocation = {
  location: string;
  isOnline?: boolean;
  locationLongitude?: Scalar;
  locationLatitude?: Scalar;
  defaultLocationRequired?: boolean | null;
};
type SessionLocation = {
  locationText: string;
  longitude?: Scalar;
  latitude?: Scalar;
  statusCode?: string;
  locationRequired?: boolean;
  positions?: readonly { locationRequired?: boolean | null; cancelled?: boolean }[];
};

export function invalidMapLocation(): never {
  throw new BizException(BizCode.ACTIVITY_MAP_LOCATION_INVALID);
}

export function cleanSupplement(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** Validation uses the same WGS84 projection consumed by attendance. Never invent a point. */
export function validMapLocation(online: boolean, place: Address): boolean {
  if (
    typeof online !== 'boolean' ||
    typeof place.address !== 'string' ||
    !place.address.trim() ||
    place.address.length > 200
  )
    return false;
  if (online) return place.longitude == null && place.latitude == null && !place.required;
  const point = projectPlaceCoordinate({
    longitude: place.longitude?.toString() ?? null,
    latitude: place.latitude?.toString() ?? null,
    coordinateSystemCode: 'wgs84',
  });
  return (
    point.kind === 'projectable' && (Number(point.longitude) !== 0 || Number(point.latitude) !== 0)
  );
}

export function assertActivityMapLocation(activity: ActivityLocation) {
  if (
    !validMapLocation(activity.isOnline ?? false, {
      address: activity.location,
      longitude: activity.locationLongitude,
      latitude: activity.locationLatitude,
      required: activity.defaultLocationRequired,
    })
  )
    invalidMapLocation();
}

export function assertSessionMapLocation(online: boolean, session: SessionLocation) {
  if (
    !validMapLocation(online, {
      address: session.locationText,
      longitude: session.longitude,
      latitude: session.latitude,
      required:
        session.locationRequired ||
        session.positions?.some((p) => !p.cancelled && p.locationRequired),
    })
  )
    invalidMapLocation();
}

export function assertMapLocations(
  activity: ActivityLocation,
  sessions: readonly SessionLocation[],
) {
  assertActivityMapLocation(activity);
  for (const session of sessions) {
    if (session.statusCode === undefined || session.statusCode === 'scheduled')
      assertSessionMapLocation(activity.isOnline ?? false, session);
  }
}

/** A changed address may never borrow the saved pair. A partial replacement is not a point. */
export function assertLocationEdit(
  online: boolean,
  current: Address,
  patch: Partial<Address> & { locationSupplement?: string; modeChanged?: boolean },
) {
  if (patch.modeChanged && !patch.address?.trim()) invalidMapLocation();
  const coordinates = patch.longitude !== undefined || patch.latitude !== undefined;
  const moved = patch.address !== undefined && current.address !== patch.address;
  if (
    !coordinates &&
    patch.address === undefined &&
    !patch.modeChanged &&
    patch.locationSupplement === undefined &&
    !patch.required
  )
    return;
  if (
    !online &&
    (coordinates || moved || patch.modeChanged) &&
    (patch.longitude == null || patch.latitude == null || patch.address === undefined)
  )
    invalidMapLocation();
  if (
    !validMapLocation(online, {
      address: patch.address ?? current.address,
      longitude: coordinates || patch.modeChanged ? patch.longitude : current.longitude,
      latitude: coordinates || patch.modeChanged ? patch.latitude : current.latitude,
      required: patch.required ?? current.required,
    })
  )
    invalidMapLocation();
}

/** Run after template or inline/preset projection, in the same transaction as the draft. */
export async function assertStoredMapLocations(tx: Prisma.TransactionClient, id: string) {
  const activity = await tx.activity.findUniqueOrThrow({
    where: { id },
    select: {
      isOnline: true,
      location: true,
      locationLongitude: true,
      locationLatitude: true,
      defaultLocationRequired: true,
      sessions: {
        where: { deletedAt: null, statusCode: 'scheduled' },
        select: {
          locationText: true,
          longitude: true,
          latitude: true,
          locationRequired: true,
          positions: { where: { deletedAt: null }, select: { locationRequired: true } },
        },
      },
    },
  });
  assertMapLocations(activity, activity.sessions);
}

/** Internal template and recurring commands are not validated by HTTP DTOs. */
export function readTemplatePoint(input: Record<string, unknown>) {
  const { isOnline, locationLongitude, locationLatitude, locationSupplement } = input;
  if (
    (isOnline !== undefined && typeof isOnline !== 'boolean') ||
    (locationLongitude !== undefined && typeof locationLongitude !== 'number') ||
    (locationLatitude !== undefined && typeof locationLatitude !== 'number') ||
    (locationSupplement !== undefined &&
      (typeof locationSupplement !== 'string' || locationSupplement.length > 2000))
  )
    invalidMapLocation();
  return {
    ...(isOnline === undefined ? {} : { isOnline }),
    ...(locationLongitude === undefined ? {} : { locationLongitude }),
    ...(locationLatitude === undefined ? {} : { locationLatitude }),
    ...(locationSupplement === undefined ? {} : { locationSupplement }),
  };
}

/** The canonical hash format only accepts integral numbers. Bind exact selected decimals as text. */
export function templatePointHash(input: ReturnType<typeof readTemplatePoint>) {
  const { locationLongitude, locationLatitude, ...other } = readTemplatePoint({ ...input });
  return {
    ...other,
    ...(locationLongitude === undefined ? {} : { locationLongitude: locationLongitude.toString() }),
    ...(locationLatitude === undefined ? {} : { locationLatitude: locationLatitude.toString() }),
  };
}
