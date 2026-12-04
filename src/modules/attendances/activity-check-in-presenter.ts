import { Injectable } from '@nestjs/common';
import { toMemberLabelFields } from '../../common/identity/member-label.util';
import {
  ActivityCheckInFieldPolicy,
  type AdminActivityCheckInListRow,
  type AdminActivityCheckInMemberRow,
} from './activity-check-in-field-policy';
import { AdminActivityCheckInListItemDto } from './activity-check-ins.dto';

@Injectable()
export class ActivityCheckInPresenter {
  constructor(private readonly fields: ActivityCheckInFieldPolicy) {}

  toAdminListItemDto(
    row: AdminActivityCheckInListRow,
    member: AdminActivityCheckInMemberRow,
  ): AdminActivityCheckInListItemDto {
    this.assertMatchingMember(row.memberId, member.id);
    const dto: AdminActivityCheckInListItemDto = {
      id: row.id,
      activityId: row.activityId,
      registrationId: row.registrationId,
      member: { id: member.id, ...toMemberLabelFields(member) },
      checkInAt: row.checkInAt,
      checkOutAt: row.checkOutAt,
      checkInDistance: row.checkInDistance?.toString() ?? null,
      checkOutDistance: row.checkOutDistance?.toString() ?? null,
      geoVerified: row.geoVerified,
      outOfRange: row.outOfRange,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
    this.fields.assertAdminListItemResponse(dto as unknown as Record<string, unknown>);
    return dto;
  }

  private assertMatchingMember(expectedMemberId: string, actualMemberId: string): void {
    if (expectedMemberId !== actualMemberId) {
      throw new Error('Activity check-in member join mismatch');
    }
  }
}
