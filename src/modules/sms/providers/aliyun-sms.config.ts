import { SmsCredentialStatus, type SmsSettingsResolved } from '../sms.types';

export const ALIYUN_ACCESS_KEY_ID = /^LTAI[0-9A-Za-z]+$/;

export function hasUnsupportedAliyunFields(
  settings: Partial<
    Pick<
      SmsSettingsResolved,
      'sdkAppId' | 'region' | 'templateIdBirthday' | 'templateIdNotification'
    >
  >,
): boolean {
  return !!(
    settings.sdkAppId ||
    settings.region ||
    settings.templateIdBirthday ||
    settings.templateIdNotification
  );
}

export function isAliyunVerifyConfigured(
  settings: SmsSettingsResolved,
): settings is SmsSettingsResolved & {
  credentials: NonNullable<SmsSettingsResolved['credentials']>;
  signName: string;
  templateIdVerifyCode: string;
} {
  return (
    settings.providerType === 'ALIYUN_SMS' &&
    settings.credentialStatus === SmsCredentialStatus.CONFIGURED &&
    !!settings.credentials?.secretKey.trim() &&
    ALIYUN_ACCESS_KEY_ID.test(settings.credentials.secretId) &&
    !!settings.signName?.trim() &&
    /^SMS_[0-9]+$/.test(settings.templateIdVerifyCode ?? '') &&
    !hasUnsupportedAliyunFields(settings)
  );
}
