import { Injectable } from '@nestjs/common';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { PrismaService } from '../../database/prisma.service';
import {
  ActivityMetricSelectionAccess,
  type MetricSelectionSurface,
} from './activity-metric-selection-access';
import { cleanSupplement, invalidMapLocation, validMapLocation } from './activity-map-location';

interface SelectedPoint {
  addressText: string;
  longitude: number;
  latitude: number;
  instruction?: string;
}
const columns = {
  id: true,
  addressText: true,
  longitude: true,
  latitude: true,
  instruction: true,
} as const;

@Injectable()
export class ActivityPlacePresetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ActivityMetricSelectionAccess,
  ) {}

  list(user: CurrentUserPayload, surface: MetricSelectionSurface) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.access.current(tx, user, surface);
      const rows = await tx.placePreset.findMany({
        where: {
          ownerUserId: actor.id,
          archivedAt: null,
          coordinateSystemCode: 'wgs84',
          longitude: { not: null },
          latitude: { not: null },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        select: columns,
      });
      return rows.flatMap((row) =>
        validMapLocation(false, { address: row.addressText, ...row })
          ? [{ ...row, longitude: Number(row.longitude), latitude: Number(row.latitude) }]
          : [],
      );
    });
  }

  save(user: CurrentUserPayload, surface: MetricSelectionSurface, point: SelectedPoint) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.access.current(tx, user, surface);
      const addressText = point.addressText.trim();
      if (!validMapLocation(false, { address: addressText, ...point })) invalidMapLocation();
      const key = { ownerUserId: actor.id, longitude: point.longitude, latitude: point.latitude };
      const value = {
        name: addressText,
        addressText,
        instruction: cleanSupplement(point.instruction),
        coordinateSystemCode: 'wgs84',
        checkInEligible: false,
        archivedAt: null,
      };
      const row = await tx.placePreset.upsert({
        where: { ownerUserId_longitude_latitude: key },
        create: { ...key, ...value },
        update: value,
        select: columns,
      });
      return { ...row, longitude: Number(row.longitude), latitude: Number(row.latitude) };
    });
  }

  remove(user: CurrentUserPayload, surface: MetricSelectionSurface, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const actor = await this.access.current(tx, user, surface);
      // Existing ActivityPlace rows own their snapshots, even after a preset is hidden.
      await tx.placePreset.updateMany({
        where: { id, ownerUserId: actor.id, archivedAt: null },
        data: { archivedAt: new Date() },
      });
      return { id };
    });
  }
}
