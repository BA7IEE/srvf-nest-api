import { QualificationRuleSetVersionService } from './qualification-rule-set-version.service';
import { assertStoredMapLocations } from './activity-map-location';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { notDeletedWhere } from '../../common/prisma/soft-delete.util';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { QuickCreationCommand } from './activity-creation-command';
import { ActivityFromTemplateService } from './activity-from-template.service';
import { writeCreationPlaces } from './activity-place-writer';

@Injectable()
export class ActivityCreationQuick {
  constructor(
    private readonly templates: ActivityFromTemplateService,
    private readonly qualifications: QualificationRuleSetVersionService,
  ) {}

  async create(
    tx: Prisma.TransactionClient,
    command: QuickCreationCommand,
    user: CurrentUserPayload,
    requestHash: string,
    simple = false,
  ) {
    if (
      simple &&
      (command.places.some((place) => place.sessionCode !== undefined) ||
        new Set(command.places.map((place) => place.roleCode)).size !== command.places.length)
    ) {
      throw new BizException(BizCode.BAD_REQUEST);
    }
    const materialized = await this.templates.materializeWithinTransaction({
      tx,
      command: command.template,
      user,
      initiatorMode: 'resolve',
      creationContextHash: requestHash,
      confirmedCapacity: command.confirmedCapacity,
      ...(simple || command.visibilityCode === undefined
        ? {}
        : { quickVisibility: command.visibilityCode }),
      ...(command.useActivityScheduleForSimpleTemplate &&
      command.places.every((p) => p.sessionCode === undefined)
        ? { useActivityScheduleForSimpleTemplate: true }
        : {}),
      ...(simple
        ? { simple: true, instance: command.instance, creationSurface: 'admin' as const }
        : {}),
    });
    const sessions = await tx.activitySession.findMany({
      where: notDeletedWhere({ activityId: materialized.created.id }),
      select: { id: true, code: true, locationText: true, longitude: true, latitude: true },
    });
    let actor = materialized.actor;
    const placeCount = await writeCreationPlaces(tx, {
      actorUserId: user.id,
      activityId: materialized.created.id,
      sessions: sessions.map((session) => ({
        ...session,
        // A different template address may be replaced only by an explicit choice for this run.
        locationText:
          command.useActivityLocationForUnmappedSessions && !session.longitude && !session.latitude
            ? command.template.location
            : session.locationText,
        savedPoint:
          session.longitude && session.latitude
            ? {
                longitude: session.longitude.toNumber(),
                latitude: session.latitude.toNumber(),
              }
            : undefined,
        hasLegacyCoordinates: session.longitude !== null || session.latitude !== null,
      })),
      isOnline: command.template.isOnline,
      places:
        simple || materialized.usesSimpleLayout
          ? command.places.flatMap((place) => {
              if (place.sessionCode !== undefined) throw new BizException(BizCode.BAD_REQUEST);
              return [place, { ...place, sessionCode: sessions[0].code }];
            })
          : command.places,
      ...(materialized.simpleLocationPolicy
        ? {
            simpleLocationPolicy: {
              ...materialized.simpleLocationPolicy,
              locationPolicySourceCode: 'activity',
            },
          }
        : {}),
      fallback: {
        location: command.template.location,
        inheritSameAddressPoint: !simple,
        visibilityCode: command.defaultPlaceVisibilityCode,
      },
      ...(simple
        ? {
            revalidate: async () => {
              actor = await materialized.revalidateSimpleCreation!();
            },
          }
        : {}),
    });
    const grades = simple ? command.instance?.gradeCodes : command.gradeCodes;
    if (grades?.length)
      await this.qualifications.setDraftGrades(tx, materialized.created.id, grades);
    await assertStoredMapLocations(tx, materialized.created.id);
    return {
      activity: materialized.created,
      placeCount,
      actor,
      timePolicySelectionInitialization: materialized.timePolicySelectionInitialization,
      contributionPolicySelectionInitialization:
        materialized.contributionPolicySelectionInitialization,
    };
  }
}
