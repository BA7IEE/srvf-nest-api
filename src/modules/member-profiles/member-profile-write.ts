import { isDeepStrictEqual } from 'node:util';
import { type MemberProfile, Prisma } from '@prisma/client';
import { beijingDateOnly, normalizeDateOnly } from '../../common/datetime/date-only.util';
import { BizCode, PROFILE_MESSAGES } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import type { CreateMemberProfileDto } from './dto/create-member-profile.dto';
import type { UpdateMemberProfileDto } from './dto/update-member-profile.dto';

type Field = Exclude<keyof CreateMemberProfileDto, 'writeProtocol'>;
type Current = Pick<MemberProfile, Field>;

// 与读侧脱敏字段一致。新建沿用原有首次录入权限，PATCH 即使只传 null 也要判权。
const sensitiveFields = [
  'documentNumber',
  'mobile',
  'birthDate',
  'landline',
  'email',
  'qq',
  'wechat',
  'heightCm',
  'weightKg',
  'bloodTypeCode',
  'eyesight',
  'medicalNotes',
] as const satisfies readonly Field[];

// PostgreSQL text 和 jsonb 都无法表示 NUL 和孤立的代理字符。
// 校验时不拼接原文，避免驱动的写入错误把敏感内容带入日志。
function assertStorable(value: unknown): void {
  if (typeof value === 'string') {
    if (value.includes(String.fromCharCode(0)) || /[\uD800-\uDFFF]/u.test(value))
      throw new BizException(BizCode.BAD_REQUEST);
  } else if (value && typeof value === 'object') {
    for (const field of Object.values(value)) assertStorable(field);
  }
}

function profileDate(input: string | null | undefined) {
  if (input == null) return input;
  // 无时区的本地时间一律按北京解释，避免受服务进程所在时区影响。
  const value =
    input.includes('T') && !/(?:Z|[+-]\d\d:?\d\d)$/iu.test(input) ? input + '+08:00' : input;
  if (!Number.isFinite(Date.parse(value))) throw new BizException(BizCode.BAD_REQUEST);
  try {
    return normalizeDateOnly(value);
  } catch {
    throw new BizException(BizCode.BAD_REQUEST);
  }
}

function consentDate(dto: CreateMemberProfileDto, current: Current | null) {
  const status =
    dto.privacyConsentSigned === undefined
      ? current?.privacyConsentSigned
      : dto.privacyConsentSigned;
  if (dto.privacyConsentSignedAt != null && status !== true) {
    throw new BizException(PROFILE_MESSAGES.unsignedDate);
  }
  if (dto.privacyConsentSignedAt !== undefined) {
    const day = profileDate(dto.privacyConsentSignedAt);
    // 招新留痕精确到时刻。旧表单回传相同授权日时保留原始精度。
    if (
      day &&
      current?.privacyConsentSigned &&
      current.privacyConsentSignedAt &&
      beijingDateOnly(current.privacyConsentSignedAt).getTime() === day.getTime()
    )
      return undefined;
    return day;
  }
  // 单改其他资料时不改历史记录，包括旧版曾允许的未授权但有日期的记录。
  // 明确撤销、改回未确认或重新登记授权时不沿用旧凭据时间。
  if (dto.privacyConsentSigned !== undefined && status !== current?.privacyConsentSigned)
    return null;
  return undefined;
}

// 条件补录按请求键判断，先于同值去重。false、0、已有字符串都不是空值。
// 多字段要么全部可补，要么一项也不写。不给调用方返回原值、冲突字段或敏感线索。
function assertFillEmpty(dto: UpdateMemberProfileDto, current: Current) {
  const fields = (Object.keys(dto) as (keyof UpdateMemberProfileDto)[]).filter(
    (key): key is Field =>
      key !== 'writeProtocol' &&
      key !== 'writeMode' &&
      key !== 'expectedRevision' &&
      dto[key] !== undefined,
  );
  const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
  if (!fields.length || fields.some((key) => empty(dto[key]))) {
    throw new BizException(PROFILE_MESSAGES.fillRequiresValues);
  }
  if (
    fields.some((key) => !empty(current[key])) ||
    // 改变状态会连带清空旧日期。仅补空值时也不能清掉遗留凭据。
    (dto.privacyConsentSigned !== undefined && current.privacyConsentSignedAt != null)
  ) {
    throw new BizException(BizCode.MEMBER_PROFILE_FILL_CONFLICT);
  }
}

export function buildProfileChanges(
  dto: UpdateMemberProfileDto,
  current: Current | null,
  masked: boolean,
) {
  if (
    current &&
    masked &&
    (sensitiveFields.some((key) => dto[key] !== undefined) ||
      (current.documentNumber != null &&
        dto.documentTypeCode !== undefined &&
        dto.documentTypeCode !== current.documentTypeCode))
  ) {
    throw new BizException(BizCode.RBAC_FORBIDDEN);
  }
  assertStorable(dto);
  if (current && dto.writeMode === 'fill_empty') assertFillEmpty(dto, current);
  const documentType =
    dto.documentTypeCode === undefined ? current?.documentTypeCode : dto.documentTypeCode;
  const documentNumber =
    dto.documentNumber === undefined ? current?.documentNumber : dto.documentNumber;
  if (documentNumber != null && !documentType)
    throw new BizException(PROFILE_MESSAGES.documentTypeRequired);

  // 显式白名单，不能把系统字段或招新归档资料透传给 Prisma。
  const data = {
    genderCode: dto.genderCode,
    birthDate: profileDate(dto.birthDate),
    documentTypeCode: dto.documentTypeCode,
    documentNumber: dto.documentNumber,
    mobile: dto.mobile,
    email: dto.email,
    ethnicityCode: dto.ethnicityCode,
    politicalStatusCode: dto.politicalStatusCode,
    isVeteran: dto.isVeteran,
    maritalStatusCode: dto.maritalStatusCode,
    educationCode: dto.educationCode,
    major: dto.major,
    workNatureCode: dto.workNatureCode,
    residenceArea: dto.residenceArea,
    workArea: dto.workArea,
    landline: dto.landline,
    qq: dto.qq,
    wechat: dto.wechat,
    heightCm: dto.heightCm,
    weightKg: dto.weightKg,
    bloodTypeCode: dto.bloodTypeCode,
    eyesight: dto.eyesight,
    medicalNotes:
      dto.medicalNotes === null
        ? Prisma.DbNull
        : dto.medicalNotes?.map(({ categoryCode, note }) =>
            note === undefined ? { categoryCode } : { categoryCode, note },
          ),
    hasVehicle: dto.hasVehicle,
    vehicleType: dto.vehicleType,
    exerciseFrequencyCode: dto.exerciseFrequencyCode,
    exerciseSportCode: dto.exerciseSportCode,
    exerciseMethods: dto.exerciseMethods === null ? [] : dto.exerciseMethods,
    firstAidKnowledgeCode: dto.firstAidKnowledgeCode,
    firstAidSkills: dto.firstAidSkills === null ? [] : dto.firstAidSkills,
    otherSkills: dto.otherSkills,
    noCriminalRecordSigned: dto.noCriminalRecordSigned,
    privacyConsentSigned: dto.privacyConsentSigned,
    privacyConsentSignedAt: consentDate(dto, current),
    volunteerNo: dto.volunteerNo,
  } satisfies Record<Field, unknown>;

  const changedFields: Field[] = [];
  for (const field of Object.keys(data) as Field[]) {
    const value = data[field] === Prisma.DbNull ? null : data[field];
    const changed = current
      ? !isDeepStrictEqual(current[field], value)
      : value != null && (!Array.isArray(value) || value.length > 0);
    if (value === undefined || !changed) {
      // 同值也不回写，重复 PATCH 不改 updatedAt，不追加空审计。
      data[field] = undefined;
    } else {
      changedFields.push(field);
    }
  }
  if (!current && !changedFields.length) throw new BizException(PROFILE_MESSAGES.empty);
  return { data, changedFields };
}
