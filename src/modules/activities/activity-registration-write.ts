import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

export interface RegistrationFields {
  readonly visibilityCode?: string | null;
  readonly registrationModeCode?: string | null;
  readonly isPublicRegistration?: boolean;
}

// 旧简稿不显示公开开关。省略方式、重发原方式，都不表示主动重新开放。
export function registrationWriteColumns(current: RegistrationFields, patch: RegistrationFields) {
  const { visibilityCode, registrationModeCode, isPublicRegistration } = patch;
  if (
    visibilityCode === undefined &&
    registrationModeCode === undefined &&
    isPublicRegistration === undefined
  )
    return {};

  const visibility = visibilityCode === undefined ? current.visibilityCode : visibilityCode;
  const mode =
    registrationModeCode === undefined ? current.registrationModeCode : registrationModeCode;
  const visible = visibilityCode === undefined ? {} : { visibilityCode };
  if (mode != null && mode !== 'open_apply' && mode !== 'invitation_only') {
    return { ...visible, registrationModeCode: mode, isPublicRegistration: false };
  }
  if (visibility === 'invitation') {
    const prior = current.registrationModeCode;
    return {
      ...visible,
      registrationModeCode:
        prior === 'paused' || prior === 'admin_only' ? prior : 'invitation_only',
      isPublicRegistration: false,
    };
  }
  if (mode === 'invitation_only') {
    return { ...visible, registrationModeCode: mode, isPublicRegistration: false };
  }

  // 仅改可见性也不能让旧稿里被遮蔽的 open_apply 在解除邀请限制后自动生效。
  const previousOpenMode =
    current.registrationModeCode == null || current.registrationModeCode === 'open_apply';
  if (
    current.visibilityCode === 'invitation' &&
    previousOpenMode &&
    (isPublicRegistration !== true || current.isPublicRegistration === true)
  ) {
    return { ...visible, registrationModeCode: 'invitation_only', isPublicRegistration: false };
  }
  const selected = registrationModeCode === undefined ? {} : { registrationModeCode };
  if (isPublicRegistration !== undefined) return { ...visible, ...selected, isPublicRegistration };
  if (registrationModeCode === 'open_apply') {
    return {
      ...visible,
      ...selected,
      isPublicRegistration: !previousOpenMode || current.isPublicRegistration !== false,
    };
  }
  return { ...visible, ...selected };
}

export function registrationIsConsistent(activity: RegistrationFields): boolean {
  const { visibilityCode, registrationModeCode: mode, isPublicRegistration: enabled } = activity;
  if (mode == null) return visibilityCode !== 'invitation';
  if (mode === 'open_apply') return visibilityCode !== 'invitation' && enabled === true;
  return ['invitation_only', 'admin_only', 'paused'].includes(mode) && enabled === false;
}

// 生效前只能拒绝矛盾，不能替申请人改写冻结提案、历史回执或变更基线。
export function assertRegistrationPublishable(activity: RegistrationFields): void {
  if (!registrationIsConsistent(activity)) throw new BizException(BizCode.ACTIVITY_STATUS_INVALID);
}
