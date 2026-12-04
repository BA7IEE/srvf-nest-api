import AliyunSmsClient from '@alicloud/dysmsapi20170525';
import { doAction, Response } from '@darabonba/typescript';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';

import { SmsCredentialStatus, type SmsSettingsResolved } from '../sms.types';
import { AliyunSmsProvider } from './aliyun-sms.provider';

// Run the actual generated SDK, signing and response parsing. Only the network boundary is replaced.
jest.mock('@darabonba/typescript', () => ({
  ...jest.requireActual<typeof import('@darabonba/typescript')>('@darabonba/typescript'),
  doAction: jest.fn(),
}));

const transport = jest.mocked(doAction);
const config: SmsSettingsResolved = {
  id: 'local',
  enabled: true,
  providerType: 'ALIYUN_SMS',
  sdkAppId: null,
  region: null,
  signName: 'SyntheticOnly',
  templateIdVerifyCode: 'SMS_123456',
  templateIdBirthday: null,
  templateIdNotification: null,
  credentials: { secretId: 'LTAISyntheticOnly', secretKey: 'SyntheticKeyOnly' },
  credentialStatus: SmsCredentialStatus.CONFIGURED,
  updatedAt: new Date(0),
  createdAt: new Date(0),
  updatedBy: null,
  remarks: null,
};
const input = { phone: '19900000000', code: '012345', ttlMinutes: 5 };

function reply(body: object): Response {
  const response = new IncomingMessage(new Socket());
  response.statusCode = 200;
  response.headers = { 'content-type': 'application/json' };
  response.push(Buffer.from(JSON.stringify(body)));
  response.push(null);
  return new Response(response);
}

describe('Aliyun SMS verification route', () => {
  const factory = jest.fn(
    (options: ConstructorParameters<typeof AliyunSmsClient>[0]) => new AliyunSmsClient(options),
  );
  const provider = new AliyunSmsProvider(factory);

  beforeEach(() => {
    transport.mockReset();
    factory.mockClear();
  });

  it('captures the settings and request, signs exactly one SendSms with only the code variable', async () => {
    const settings = { ...config, credentials: { ...config.credentials! } };
    const route = provider.createRoute(settings);
    const effect = route.prepareVerifyCode(input);
    expect(effect.providerType).toBe('ALIYUN_SMS');
    expect(factory).not.toHaveBeenCalled();
    settings.credentials.secretId = 'NewAccessKey';
    settings.signName = 'NewSign';
    transport.mockResolvedValueOnce(reply({ Code: 'OK', BizId: '9876543212345^0' }));
    await expect(effect.invoke()).resolves.toEqual({ providerMsgId: '9876543212345^0' });
    expect(transport).toHaveBeenCalledTimes(1);
    const [request] = transport.mock.calls[0];
    expect(request).toMatchObject({
      protocol: 'https',
      method: 'POST',
      headers: {
        host: 'dysmsapi.aliyuncs.com',
        'x-acs-action': 'SendSms',
      },
    });
    expect(request.headers.Authorization).toContain('LTAISyntheticOnly');
    expect(request.query).toEqual({
      PhoneNumbers: input.phone,
      SignName: config.signName,
      TemplateCode: config.templateIdVerifyCode,
      TemplateParam: '{"code":"012345"}',
    });
  });

  it.each([
    { enabled: false },
    { credentials: null },
    { credentials: { secretId: 'AKIDSyntheticOnly', secretKey: 'SyntheticKeyOnly' } },
    { credentialStatus: SmsCredentialStatus.INVALID },
    { signName: ' ' },
    { templateIdVerifyCode: '123456' },
    { sdkAppId: '1400000000' },
    { templateIdBirthday: 'SMS_123456' },
    { templateIdNotification: 'SMS_123456' },
  ])('rejects unusable settings before sending %#', (overrides) => {
    expect(() => provider.createRoute({ ...config, ...overrides })).toThrow(
      'SMS_CHANNEL_UNAVAILABLE',
    );
    expect(factory).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('rejects lists, malformed codes, birthday and ordinary notifications without transport', () => {
    const route = provider.createRoute(config);
    expect(() =>
      route.prepareVerifyCode({ ...input, phone: input.phone + ',' + input.phone }),
    ).toThrow('ALIYUN_INVALID_INPUT');
    expect(() => route.prepareVerifyCode({ ...input, code: 'not-a-code' })).toThrow(
      'ALIYUN_INVALID_INPUT',
    );
    expect(() => route.prepareBirthdayGreeting(input)).toThrow('SMS_CHANNEL_UNAVAILABLE');
    expect(() => route.prepareNotification(input)).toThrow('SMS_CHANNEL_UNAVAILABLE');
    expect(factory).not.toHaveBeenCalled();
  });

  it.each([
    ['9876543212345', '9876543212345'],
    [input.phone, null],
    [input.code, null],
    ['echo SyntheticKeyOnly', null],
  ])('only persists a usable receipt', async (bizId, expected) => {
    transport.mockResolvedValueOnce(reply({ Code: 'OK', BizId: bizId }));
    await expect(provider.createRoute(config).prepareVerifyCode(input).invoke()).resolves.toEqual({
      providerMsgId: expected,
    });
  });

  it('does not retain provider rejection details', async () => {
    transport.mockResolvedValueOnce(reply({ Code: input.phone, Message: input.code }));
    await expect(provider.createRoute(config).prepareVerifyCode(input).invoke()).rejects.toThrow(
      /^SMS_PROVIDER_SEND_FAILED: ALIYUN_REJECTED 阿里云拒绝短信请求$/,
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('does not retry or retain SDK details on timeout', async () => {
    const error = Object.assign(new Error('timed out: SyntheticKeyOnly 012345'), {
      code: 'ETIMEDOUT',
    });
    transport.mockRejectedValue(error);
    const effect = provider.createRoute(config).prepareVerifyCode(input);
    const submission = effect.invoke();
    await expect(submission).rejects.toThrow(
      /^SMS_PROVIDER_SEND_FAILED: ALIYUN_SDK_ERROR 阿里云短信请求失败或结果未知$/,
    );
    expect(effect.invoke()).toBe(submission);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('fails closed on an unknown response without retrying', async () => {
    transport.mockResolvedValueOnce(reply({ RequestId: 'unknown-result' }));
    await expect(provider.createRoute(config).prepareVerifyCode(input).invoke()).rejects.toThrow(
      'ALIYUN_UNKNOWN_RESPONSE',
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
