import type AliyunSmsClient from '@alicloud/dysmsapi20170525';
import { SendSmsRequest } from '@alicloud/dysmsapi20170525';
import { $OpenApiUtil } from '@alicloud/openapi-core';
import { RetryOptions } from '@darabonba/typescript';
import { Inject, Injectable } from '@nestjs/common';

import type { SmsProviderRoute } from '../sms-provider.router';
import { MAINLAND_PHONE_PATTERN } from '../sms.constants';
import {
  SmsChannelUnavailableError,
  SmsProviderSendError,
  type SendVerifyCodeResult,
  type SmsSettingsResolved,
} from '../sms.types';
import { isAliyunVerifyConfigured } from './aliyun-sms.config';

export const ALIYUN_SMS_CLIENT = Symbol('ALIYUN_SMS_CLIENT');
type AliyunSmsClientFactory = (config: $OpenApiUtil.Config) => Pick<AliyunSmsClient, 'sendSms'>;

@Injectable()
export class AliyunSmsProvider {
  constructor(@Inject(ALIYUN_SMS_CLIENT) private readonly createClient: AliyunSmsClientFactory) {}

  createRoute(settings: SmsSettingsResolved): SmsProviderRoute {
    if (!settings.enabled || !isAliyunVerifyConfigured(settings)) {
      throw new SmsChannelUnavailableError('阿里云验证码通道配置缺失或不匹配');
    }
    const { credentials, signName, templateIdVerifyCode } = settings;
    const { secretId, secretKey } = credentials;
    const unsupported = () => {
      throw new SmsChannelUnavailableError('阿里云通道仅支持验证码');
    };

    return {
      providerType: 'ALIYUN_SMS',
      prepareVerifyCode: ({ phone, code }) => {
        if (!MAINLAND_PHONE_PATTERN.test(phone) || !/^[0-9]{6}$/.test(code)) {
          throw new SmsProviderSendError('ALIYUN_INVALID_INPUT', '验证码或手机号格式无效');
        }
        const request = new SendSmsRequest({
          phoneNumbers: phone,
          signName,
          templateCode: templateIdVerifyCode,
          templateParam: JSON.stringify({ code }),
        });
        let submission: Promise<SendVerifyCodeResult> | undefined;
        return {
          providerType: 'ALIYUN_SMS',
          invoke: () => (submission ??= this.send(request, secretId, secretKey)),
        };
      },
      prepareBirthdayGreeting: unsupported,
      prepareNotification: unsupported,
    };
  }

  private async send(
    request: SendSmsRequest,
    accessKeyId: string,
    accessKeySecret: string,
  ): Promise<SendVerifyCodeResult> {
    let body;
    try {
      const client = this.createClient(
        new $OpenApiUtil.Config({
          endpoint: 'dysmsapi.aliyuncs.com',
          protocol: 'https',
          type: 'access_key',
          accessKeyId,
          accessKeySecret,
          connectTimeout: 3000,
          readTimeout: 5000,
          retryOptions: new RetryOptions({ retryable: false }),
        }),
      );
      ({ body } = await client.sendSms(request));
    } catch {
      // SDK exceptions can include signed request headers or template data. Never retain the cause.
      throw new SmsProviderSendError('ALIYUN_SDK_ERROR', '阿里云短信请求失败或结果未知');
    }
    if (!body?.code) {
      throw new SmsProviderSendError('ALIYUN_UNKNOWN_RESPONSE', '阿里云短信结果未知');
    }
    if (body.code !== 'OK') {
      throw new SmsProviderSendError('ALIYUN_REJECTED', '阿里云拒绝短信请求');
    }
    // BizId is the sole allowed upstream response field; do not persist arbitrary echoed strings.
    const bizId = body.bizId;
    const providerMsgId =
      bizId &&
      /^[0-9]{7,32}(?:\^[0-9]{1,10})?$/.test(bizId) &&
      bizId !== request.phoneNumbers &&
      bizId !== accessKeySecret
        ? bizId
        : null;
    return { providerMsgId };
  }
}
