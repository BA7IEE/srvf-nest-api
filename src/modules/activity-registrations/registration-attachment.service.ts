import { Injectable, StreamableFile } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { PrismaService } from '../../database/prisma.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { AuthzService } from '../authz/authz.service';
import { AppIdentityResolver } from '../users/app-identity.resolver';
import { RegistrationAttachmentDto } from './dto/registration-attachment.dto';

type Audience = { type: 'self' } | { type: 'reviewer'; activityId: string };

const notFound = (): BizException => new BizException(BizCode.ACTIVITY_REGISTRATION_NOT_FOUND);

@Injectable()
export class RegistrationAttachmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly identity: AppIdentityResolver,
    private readonly authz: AuthzService,
    private readonly attachments: AttachmentsService,
  ) {}

  async list(
    id: string,
    user: CurrentUserPayload,
    audience: Audience,
  ): Promise<RegistrationAttachmentDto[]> {
    const files = await this.findVisible(id, user, audience);
    return files.map(({ id, label, originalName, sizeBytes }) => ({
      id,
      label,
      originalName,
      sizeBytes,
    }));
  }

  async download(
    id: string,
    answerId: string,
    user: CurrentUserPayload,
    audience: Audience,
  ): Promise<StreamableFile> {
    const [file] = await this.findVisible(id, user, audience, answerId);
    if (!file) throw notFound();
    const body = await this.attachments.readRegistrationAnswerBytesTrusted(
      file.id,
      file.attachmentId,
    );
    let encodedName = 'registration-attachment';
    try {
      encodedName = encodeURIComponent(file.originalName).replace(
        /['()*]/g,
        (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
      );
    } catch {
      // Historic filenames with malformed Unicode still have a safe download name.
    }
    return new StreamableFile(body, {
      type: 'application/octet-stream',
      disposition:
        'attachment; filename="registration-attachment"; filename*=UTF-8\'\'' + encodedName,
      length: body.length,
    });
  }

  async managedAnswers(activityId: string, id: string, user: CurrentUserPayload) {
    const memberId = user.memberId;
    if (
      !memberId ||
      !(await this.authz.can(user, 'activity-registration.approve.record', {
        type: 'activity_registration',
        id,
      }))
    )
      throw notFound();
    const active = {
      activityId,
      memberId,
      status: 'active',
      canManageRegistrations: true,
      member: { status: 'ACTIVE', deletedAt: null },
    } satisfies Prisma.ActivityResponsibilityAssignmentWhereInput;
    const role = await this.prisma.activityResponsibilityAssignment.findFirst({
      where: active,
      select: { id: true, responsibilityType: true },
    });
    if (!role) throw notFound();
    const scope = {
      id,
      activityId,
      deletedAt: null,
      activity: { deletedAt: null, responsibilityAssignments: { some: { ...active, ...role } } },
    };
    const reg = await this.prisma.activityRegistration.findFirst({
      where: scope,
      select: { currentRevision: true, currentFormVersionId: true },
    });
    if (!reg) throw notFound();
    const { currentRevision: revision, currentFormVersionId: formVersionId } = reg;
    if (!formVersionId || revision < 1) return [];
    const visibility = ['self_and_registration_staff'];
    if (role.responsibilityType === 'owner') visibility.push('self_and_owner');
    const rows = await this.prisma.registrationFormAnswer.findMany({
      where: {
        registrationRevision: {
          revision,
          formVersionId,
          registration: {
            ...scope,
            currentRevision: revision,
            currentFormVersionId: formVersionId,
          },
        },
        attachmentId: null,
        field: {
          formVersionId,
          visibilityCode: { in: visibility },
          typeCode: {
            in: [
              'short_text',
              'long_text',
              'date',
              'number',
              'single_choice',
              'multi_choice',
              'confirmation',
            ],
          },
          prefillSourceCode: null,
          OR: [
            {
              purposeCode: null,
              dataClassCode: null,
              retentionPolicyCode: null,
              maskingPolicyCode: null,
            },
            {
              purposeCode: { not: null },
              dataClassCode: 'ordinary',
              retentionPolicyCode: 'activity_lifecycle',
              maskingPolicyCode: 'none',
              exportable: false,
            },
          ],
        },
      },
      orderBy: [{ field: { sortOrder: 'asc' } }, { id: 'asc' }],
      select: {
        valueText: true,
        valueNumber: true,
        valueDate: true,
        valueJson: true,
        field: { select: { typeCode: true, label: true, optionsJson: true } },
      },
    });
    return rows.flatMap(({ field, valueText, valueNumber, valueDate, valueJson }) => {
      let displayValue: string | undefined;
      switch (field.typeCode) {
        case 'short_text':
        case 'long_text':
          displayValue = valueText ?? undefined;
          break;
        case 'number':
          displayValue = valueNumber?.toString();
          break;
        case 'date':
          displayValue = valueDate?.toISOString().slice(0, 10);
          break;
        case 'confirmation':
          if (typeof valueJson === 'boolean') displayValue = valueJson ? '是' : '否';
          break;
        case 'single_choice':
        case 'multi_choice': {
          const selected = field.typeCode === 'single_choice' ? [valueJson] : valueJson;
          if (!Array.isArray(selected) || !Array.isArray(field.optionsJson)) break;
          const labels = new Map<string, string>();
          for (const option of field.optionsJson) {
            if (
              option &&
              typeof option === 'object' &&
              !Array.isArray(option) &&
              typeof option.value === 'string' &&
              typeof option.label === 'string'
            )
              labels.set(option.value, option.label);
          }
          if (selected.every((k) => typeof k === 'string' && labels.has(k)))
            displayValue = selected
              .map((k) => (typeof k === 'string' ? labels.get(k) : undefined))
              .join('、');
        }
      }
      return displayValue ? [{ label: field.label, displayValue }] : [];
    });
  }

  private async findVisible(
    id: string,
    user: CurrentUserPayload,
    audience: Audience,
    answerId?: string,
  ) {
    let scope: Prisma.ActivityRegistrationWhereInput;
    let visibility: Prisma.RegistrationFormFieldWhereInput = {};
    if (audience.type === 'self') {
      const identity = await this.identity.resolve(user);
      if (!identity.canUseApp || !identity.member) throw notFound();
      scope = { memberId: identity.member.id };
    } else {
      if (
        !(await this.authz.can(user, 'activity-registration.approve.record', {
          type: 'activity_registration',
          id,
        }))
      )
        throw notFound();
      scope = { activityId: audience.activityId };
      const isOwner =
        user.memberId &&
        (await this.prisma.activityResponsibilityAssignment.findFirst({
          where: {
            activityId: audience.activityId,
            memberId: user.memberId,
            responsibilityType: 'owner',
            status: 'active',
            member: { status: 'ACTIVE', deletedAt: null },
          },
          select: { id: true },
        }));
      visibility = {
        visibilityCode: {
          in: isOwner
            ? ['self_and_registration_staff', 'self_and_owner']
            : ['self_and_registration_staff'],
        },
      };
    }

    const reg = await this.prisma.activityRegistration.findFirst({
      where: { id, deletedAt: null, activity: { deletedAt: null }, ...scope },
      select: { currentRevision: true, currentFormVersionId: true },
    });
    if (!reg) throw notFound();
    if (!reg.currentFormVersionId || reg.currentRevision < 1) return [];

    const rows = await this.prisma.registrationFormAnswer.findMany({
      where: {
        ...(answerId === undefined ? {} : { id: answerId }),
        registrationRevision: {
          registration: {
            id,
            deletedAt: null,
            activity: { deletedAt: null },
            currentRevision: reg.currentRevision,
            currentFormVersionId: reg.currentFormVersionId,
            ...scope,
          },
          revision: reg.currentRevision,
          formVersionId: reg.currentFormVersionId,
        },
        field: { formVersionId: reg.currentFormVersionId, typeCode: 'file', ...visibility },
        attachment: {
          ownerType: 'registration-form-answer',
          OR: [{ expireAt: null }, { expireAt: { gt: new Date() } }],
        },
      },
      orderBy: [{ field: { sortOrder: 'asc' } }, { id: 'asc' }],
      select: {
        id: true,
        field: { select: { label: true } },
        attachment: { select: { id: true, ownerId: true, originalName: true, size: true } },
      },
    });

    return rows.flatMap(({ id: idOfAnswer, field, attachment }) =>
      attachment?.ownerId === idOfAnswer
        ? [
            {
              id: idOfAnswer,
              label: field.label,
              originalName: attachment.originalName,
              sizeBytes: attachment.size,
              attachmentId: attachment.id,
            },
          ]
        : [],
    );
  }
}
