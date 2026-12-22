import { cleanSupplement, invalidMapLocation, validMapLocation } from './activity-map-location';
import { type ActivityPlace, Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CreationPlaceCommand } from './activity-creation-command';
import {
  projectPlaceCoordinate,
  selectActivityLegacyCoordinate,
  selectSessionLegacyCoordinate,
} from './activity-place-coordinate-projection';
import {
  CREATION_PLACE_ROLES,
  CREATION_PLACE_VISIBILITIES,
} from './dto/app/app-managed-activity-creation-place.dto';

export interface CreationSessionPlaceScope {
  id: string;
  code: string;
  locationText: string;
  hasLegacyCoordinates?: boolean;
  savedPoint?: { longitude: number; latitude: number };
}

function badPlace(): never {
  throw new BizException(BizCode.BAD_REQUEST);
}

interface CreationPlacesInput {
  actorUserId?: string;
  isOnline?: boolean;
  activityId: string;
  sessions: readonly CreationSessionPlaceScope[];
  places: readonly CreationPlaceCommand[];
  fallback?: {
    location: string;
    visibilityCode: (typeof CREATION_PLACE_VISIBILITIES)[number];
    inheritSameAddressPoint?: boolean;
  };
  revalidate?: () => Promise<void>;
  simpleLocationPolicy?: {
    locationRequired: boolean;
    radiusMeters: number | null;
    locationPolicySourceCode: string;
  };
}

/** Existing local rows keep their identities. Simple edits cannot silently remove place structure. */
export async function writeSimpleDraftPlaces(
  tx: Prisma.TransactionClient,
  input: CreationPlacesInput,
) {
  const existing = await tx.activityPlace.findMany({
    where: { activityId: input.activityId },
    orderBy: { id: 'asc' },
  });
  return writeLocalPlaces(tx, input, existing);
}

/** Activity-local snapshot writer. Caller owns a newly created Activity and its root transaction. */
export async function writeCreationPlaces(
  tx: Prisma.TransactionClient,
  input: CreationPlacesInput,
): Promise<number> {
  return writeLocalPlaces(tx, input);
}

/** Keep the primary place in the same scope in sync with ordinary draft edits. */
export async function syncOrdinaryPrimaryPlace(
  tx: Prisma.TransactionClient,
  input: {
    activityId: string;
    sessionId: string | null;
    addressText?: string;
    instruction?: string | null;
    coordinate?: { longitude: Prisma.Decimal | null; latitude: Prisma.Decimal | null };
  },
): Promise<void> {
  if (
    input.addressText === undefined &&
    input.coordinate === undefined &&
    input.instruction === undefined
  )
    return;
  const coordinate = input.coordinate;
  const hasPair = coordinate?.longitude != null && coordinate.latitude != null;
  await tx.activityPlace.updateMany({
    where: { activityId: input.activityId, sessionId: input.sessionId, roleCode: 'primary' },
    data: {
      ...(input.addressText === undefined ? {} : { addressText: input.addressText }),
      ...(input.instruction === undefined ? {} : { instruction: input.instruction }),
      ...(coordinate === undefined
        ? {}
        : {
            longitude: hasPair ? coordinate.longitude : null,
            latitude: hasPair ? coordinate.latitude : null,
            coordinateSystemCode: hasPair ? 'wgs84' : null,
            providerCode: null,
            providerPlaceId: null,
            sourcePresetId: null,
          }),
      workflowRevision: { increment: 1 },
    },
  });
}

async function writeLocalPlaces(
  tx: Prisma.TransactionClient,
  input: CreationPlacesInput,
  existing?: readonly ActivityPlace[],
): Promise<number> {
  const sessions = new Map(input.sessions.map((s) => [s.code, s]));
  const groups = new Map<string | null, CreationPlaceCommand[]>();
  for (const place of input.places) {
    if (
      !CREATION_PLACE_ROLES.includes(place.roleCode) ||
      !CREATION_PLACE_VISIBILITIES.includes(place.visibilityCode) ||
      (place.presetId === undefined) === (place.inline === undefined)
    )
      badPlace();
    const scope = place.sessionCode ?? null;
    if (scope !== null && !sessions.has(scope)) badPlace();
    const group = groups.get(scope) ?? [];
    group.push(place);
    groups.set(scope, group);
  }
  const inheritingFallbacks = new Set<string>();
  if (input.fallback) {
    const fallback = input.fallback;
    if (!CREATION_PLACE_VISIBILITIES.includes(fallback.visibilityCode)) badPlace();
    for (const scope of [null, ...sessions.keys()]) {
      if (groups.has(scope)) continue;
      const addressText = scope === null ? fallback.location : sessions.get(scope)!.locationText;
      if (
        fallback.inheritSameAddressPoint &&
        scope !== null &&
        !sessions.get(scope)?.hasLegacyCoordinates &&
        !sessions.get(scope)?.savedPoint
      ) {
        inheritingFallbacks.add(scope);
      }
      groups.set(scope, [
        {
          sessionCode: scope ?? undefined,
          roleCode: 'primary',
          visibilityCode: fallback.visibilityCode,
          presetId: undefined,
          inline: {
            name: addressText,
            addressText,
            instruction: undefined,
            coordinate:
              scope !== null && sessions.get(scope)?.savedPoint
                ? { ...sessions.get(scope)!.savedPoint!, coordinateSystemCode: 'wgs84' }
                : undefined,
            providerCode: undefined,
            providerPlaceId: undefined,
            checkInEligible: false,
            radiusMeters: undefined,
          },
        },
      ]);
    }
  }
  if (groups.size === 0) return 0;
  for (const places of groups.values()) {
    if (places.filter((p) => p.roleCode === 'primary').length !== 1) badPlace();
    for (const role of ['meeting', 'execution', 'evacuation']) {
      if (places.filter((p) => p.roleCode === role).length > 1) badPlace();
    }
  }
  // One creation command never overlays a pre-existing local snapshot.
  if (
    existing === undefined &&
    (await tx.activityPlace.count({ where: { activityId: input.activityId } }))
  )
    badPlace();
  const key = (sessionId: string | null, role: string) => JSON.stringify([sessionId, role]);
  const prior = new Map(existing?.map((row) => [key(row.sessionId, row.roleCode), row]));
  if (existing !== undefined) {
    const targets = [...groups].flatMap(([scope, places]) =>
      places.map((place) => key(scope === null ? null : sessions.get(scope)!.id, place.roleCode)),
    );
    if (
      prior.size !== existing.length ||
      targets.length !== existing.length ||
      new Set(targets).size !== targets.length ||
      targets.some((target) => !prior.has(target))
    )
      badPlace();
  }

  // Sorted locks avoid inversion when two creations select the same presets in opposite order.
  const presetIds = [
    ...new Set(input.places.flatMap((p) => (p.presetId === undefined ? [] : [p.presetId]))),
  ].sort();
  const presets = new Map<string, Awaited<ReturnType<typeof tx.placePreset.findUniqueOrThrow>>>();
  for (const id of presetIds) {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "PlacePreset" WHERE "id" = ${id} FOR SHARE
    `;
    if (locked.length !== 1) badPlace();
    await input.revalidate?.();
    const preset = await tx.placePreset.findUnique({ where: { id } });
    if (
      !preset ||
      preset.archivedAt != null ||
      (preset.ownerUserId != null && preset.ownerUserId !== input.actorUserId)
    )
      badPlace();
    presets.set(id, preset);
  }
  const activityPrimary = groups.get(null)?.find((place) => place.roleCode === 'primary');
  const activityPreset = activityPrimary?.presetId
    ? presets.get(activityPrimary.presetId)
    : undefined;
  const activityAddress = activityPreset?.addressText ?? activityPrimary?.inline?.addressText;
  const activityCoordinate = activityPreset ?? activityPrimary?.inline?.coordinate;
  const inheritedPoint =
    inheritingFallbacks.size && activityAddress && activityCoordinate
      ? projectPlaceCoordinate({
          longitude: activityCoordinate.longitude?.toString() ?? null,
          latitude: activityCoordinate.latitude?.toString() ?? null,
          coordinateSystemCode: activityCoordinate.coordinateSystemCode,
        })
      : undefined;
  let count = 0;
  for (const [scope, places] of groups) {
    const sessionId = scope === null ? null : sessions.get(scope)!.id;
    // An online meeting has no point, but its text still belongs to the same audience.
    const inheritedPrimary =
      scope !== null &&
      inheritingFallbacks.has(scope) &&
      sessions.get(scope)!.locationText.trim() === activityAddress?.trim()
        ? activityPrimary
        : undefined;
    const inheritedCoordinate =
      inheritedPrimary && inheritedPoint?.kind === 'projectable'
        ? {
            longitude: inheritedPoint.longitude,
            latitude: inheritedPoint.latitude,
            coordinateSystemCode: 'wgs84',
            instruction: cleanSupplement(
              activityPreset?.instruction ?? inheritedPrimary.inline?.instruction,
            ),
          }
        : {};
    const rows: ActivityPlace[] = [];
    for (const place of places) {
      const preset = place.presetId === undefined ? undefined : presets.get(place.presetId);
      const local =
        preset ??
        (place.inline && {
          name: place.inline.name,
          addressText: place.inline.addressText,
          instruction: place.inline.instruction ?? null,
          longitude: place.inline.coordinate?.longitude ?? null,
          latitude: place.inline.coordinate?.latitude ?? null,
          coordinateSystemCode: place.inline.coordinate?.coordinateSystemCode ?? null,
          providerCode: place.inline.providerCode ?? null,
          providerPlaceId: place.inline.providerPlaceId ?? null,
          checkInEligible: place.inline.checkInEligible,
          radiusMeters: place.inline.radiusMeters ?? null,
        });
      if (!local || !local.name.trim() || !local.addressText.trim()) badPlace();
      const data = {
        activityId: input.activityId,
        sessionId,
        roleCode: place.roleCode,
        visibilityCode: inheritedPrimary?.visibilityCode ?? place.visibilityCode,
        name: local.name,
        addressText: local.addressText.trim(),
        instruction: cleanSupplement(local.instruction),
        longitude: local.longitude,
        latitude: local.latitude,
        coordinateSystemCode: local.coordinateSystemCode,
        providerCode: local.providerCode,
        providerPlaceId: local.providerPlaceId,
        checkInEligible: local.checkInEligible,
        radiusMeters: local.radiusMeters,
        sourcePresetId: place.presetId ?? null,
        ...inheritedCoordinate,
      };
      if (input.isOnline) {
        if (
          preset ||
          data.longitude != null ||
          data.latitude != null ||
          data.checkInEligible ||
          data.radiusMeters != null
        )
          invalidMapLocation();
      } else if (place.roleCode === 'primary' || preset !== undefined) {
        const projected = projectPlaceCoordinate({
          longitude: data.longitude?.toString() ?? null,
          latitude: data.latitude?.toString() ?? null,
          coordinateSystemCode: data.coordinateSystemCode,
        });
        // A preset must always have a usable map point. An online description is not a preset.
        if (
          projected.kind !== 'projectable' ||
          !validMapLocation(false, { address: data.addressText, ...projected })
        ) {
          invalidMapLocation();
        }
      }
      rows.push(
        existing === undefined
          ? await tx.activityPlace.create({ data: { ...data, workflowRevision: 0 } })
          : await tx.activityPlace.update({
              where: { id: prior.get(key(sessionId, place.roleCode))!.id },
              data: { ...data, workflowRevision: { increment: 1 } },
            }),
      );
      count += 1;
    }
    const candidates = rows.map((row) => ({
      id: row.id,
      activityId: row.activityId,
      sessionId: row.sessionId,
      roleCode: row.roleCode,
      longitude: row.longitude?.toString() ?? null,
      latitude: row.latitude?.toString() ?? null,
      coordinateSystemCode: row.coordinateSystemCode,
    }));
    const primary = rows.filter((row) => row.roleCode === 'primary')[0];
    const projection =
      sessionId === null
        ? selectActivityLegacyCoordinate(input.activityId, candidates)
        : selectSessionLegacyCoordinate(input.activityId, sessionId, candidates);
    const coordinates =
      projection.kind === 'projectable'
        ? { longitude: projection.longitude, latitude: projection.latitude }
        : { longitude: null, latitude: null };
    if (sessionId === null) {
      await tx.activity.update({
        where: { id: input.activityId },
        data: {
          location: primary.addressText,
          locationSupplement: primary.instruction,
          locationLongitude: coordinates.longitude,
          locationLatitude: coordinates.latitude,
        },
      });
    } else {
      const roleText = (role: string) => rows.find((row) => row.roleCode === role)?.addressText;
      const policy = input.simpleLocationPolicy;
      if (
        policy?.locationRequired &&
        (policy.radiusMeters === null ||
          !Number.isInteger(policy.radiusMeters) ||
          policy.radiusMeters < 50 ||
          policy.radiusMeters > 10000 ||
          projection.kind !== 'projectable')
      ) {
        throw new BizException(BizCode.ACTIVITY_SESSION_LOCATION_POLICY_INVALID);
      }
      await tx.activitySession.update({
        where: { id: sessionId },
        data: {
          locationText: primary.addressText,
          locationSupplement: primary.instruction,
          ...coordinates,
          ...policy,
          ...(roleText('meeting') === undefined ? {} : { meetingPoint: roleText('meeting') }),
          ...(roleText('execution') === undefined ? {} : { executionPoint: roleText('execution') }),
          ...(roleText('evacuation') === undefined
            ? {}
            : { evacuationPoint: roleText('evacuation') }),
        },
      });
    }
  }
  return count;
}

type ActivityAddress = {
  location: string;
  locationSupplement?: string | null;
  locationLongitude: string | Prisma.Decimal | number | null;
  locationLatitude: string | Prisma.Decimal | number | null;
};

/** Keep the primary snapshot and its visibility intact when a reviewed change takes effect. */
export async function syncApprovedActivityPlace(
  tx: Prisma.TransactionClient,
  activityId: string,
  before: ActivityAddress,
  after: ActivityAddress,
) {
  const decimal = (value: ActivityAddress['locationLongitude']) =>
    value == null ? null : new Prisma.Decimal(value).toDecimalPlaces(7);
  const longitude = decimal(after.locationLongitude);
  const latitude = decimal(after.locationLatitude);
  const changed =
    longitude?.toString() !== decimal(before.locationLongitude)?.toString() ||
    latitude?.toString() !== decimal(before.locationLatitude)?.toString();
  await syncOrdinaryPrimaryPlace(tx, {
    activityId,
    sessionId: null,
    ...(after.location === before.location ? {} : { addressText: after.location }),
    ...(after.locationSupplement === before.locationSupplement
      ? {}
      : { instruction: after.locationSupplement ?? null }),
    ...(changed ? { coordinate: { longitude, latitude } } : {}),
  });
}
