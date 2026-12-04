import { Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Prisma, type SmsSettings as SmsSettingsRow } from '@prisma/client';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import appConfig from '../../config/app.config';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import type { RbacService } from '../permissions/rbac.service';
import { SmsCryptoDecryptError, SmsCryptoService } from './sms-crypto.service';
import { SmsSettingsService } from './sms-settings.service';
import { SmsCredentialStatus } from './sms.types';

function makeRow(overrides: Partial<SmsSettingsRow> = {}): SmsSettingsRow {
  const now = new Date('2026-07-20T00:00:00.000Z');
  return {
    id: 'sms-settings-1',
    providerType: 'TENCENT_SMS',
    enabled: true,
    sdkAppId: '1400000000',
    signName: 'SRVF',
    region: 'ap-guangzhou',
    templateIdVerifyCode: 'verify-old',
    templateIdBirthday: 'birthday-old',
    templateIdNotification: 'notification-old',
    secretIdEncrypted: 'enc-id',
    secretKeyEncrypted: 'enc-key',
    credentialConfigured: true,
    remarks: null,
    updatedBy: null,
    updatedAt: now,
    createdAt: now,
    ...overrides,
  };
}

function makeService(rows: Array<SmsSettingsRow | null>, decrypt = (value: string) => value) {
  const findFirst = jest.fn<Promise<SmsSettingsRow | null>, []>();
  for (const row of rows) findFirst.mockResolvedValueOnce(row);
  const prisma = { smsSettings: { findFirst } } as unknown as PrismaService;
  const crypto = {
    encrypt: (value: string) => value,
    decrypt,
  } as unknown as SmsCryptoService;
  const rbac = { can: jest.fn().mockResolvedValue(true) } as unknown as RbacService;
  const auditLogs = { log: jest.fn().mockResolvedValue(undefined) } as unknown as AuditLogsService;
  const cfg = { env: 'development' } as ConfigType<typeof appConfig>;
  return {
    service: new SmsSettingsService(prisma, crypto, rbac, auditLogs, cfg),
    findFirst,
  };
}

describe('SmsSettingsService live-read', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  it('每次 getActiveSettings 都查 DB，并直接返回下一代配置', async () => {
    const { service, findFirst } = makeService([
      makeRow({ templateIdVerifyCode: 'verify-old' }),
      makeRow({ templateIdVerifyCode: 'verify-new' }),
    ]);

    await expect(service.getActiveSettings()).resolves.toMatchObject({
      templateIdVerifyCode: 'verify-old',
    });
    await expect(service.getActiveSettings()).resolves.toMatchObject({
      templateIdVerifyCode: 'verify-new',
    });
    expect(findFirst).toHaveBeenCalledTimes(2);
    expect('invalidate' in service).toBe(false);
  });

  it('空→有→空不等待、不 reload、不 invalidate', async () => {
    const { service, findFirst } = makeService([null, makeRow(), null]);

    await expect(service.getActiveSettings()).resolves.toBeNull();
    await expect(service.getActiveSettings()).resolves.toMatchObject({ id: 'sms-settings-1' });
    await expect(service.getActiveSettings()).resolves.toBeNull();
    expect(findFirst).toHaveBeenCalledTimes(3);
  });

  it('缺失密文仍映射 MISSING', async () => {
    const { service } = makeService([
      makeRow({ credentialConfigured: true, secretIdEncrypted: null, secretKeyEncrypted: null }),
    ]);

    await expect(service.getActiveSettings()).resolves.toMatchObject({
      credentials: null,
      credentialStatus: SmsCredentialStatus.MISSING,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('解密失败仍映射 INVALID', async () => {
    const decrypt = () => {
      throw new SmsCryptoDecryptError('invalid cipher');
    };
    const { service } = makeService([makeRow()], decrypt);

    await expect(service.getActiveSettings()).resolves.toMatchObject({
      credentials: null,
      credentialStatus: SmsCredentialStatus.INVALID,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe('SmsSettingsService provider ownership', () => {
  const actor = { id: 'actor', role: 'SUPER_ADMIN' } as CurrentUserPayload;
  const auditMeta = { requestId: 'synthetic-request', ip: null, ua: null };
  const cfg = {
    env: 'production',
    sms: { encryptionKey: 'synthetic-local-key-material-at-least-32' },
  } as ConfigType<typeof appConfig>;
  const crypto = new SmsCryptoService(cfg);
  const legacy = {
    secretIdEncrypted: crypto.encrypt('AKIDSyntheticOld'),
    secretKeyEncrypted: crypto.encrypt('LegacySecret'),
  };
  const aliyun = {
    providerType: 'ALIYUN_SMS' as const,
    secretId: 'LTAISyntheticNew',
    secretKey: 'NewSecret',
  };

  function harness(initial: SmsSettingsRow) {
    let row = initial;
    const update = jest.fn(
      ({ where, data }: { where: { providerType: string }; data: Partial<SmsSettingsRow> }) => {
        expect(where.providerType).toBe(row.providerType);
        row = { ...row, ...data };
        return Promise.resolve(row);
      },
    );
    const smsSettings = { findFirst: jest.fn(() => Promise.resolve(row)), update };
    const prisma = {
      smsSettings,
      $transaction: async (
        write: (tx: { smsSettings: typeof smsSettings }) => Promise<unknown>,
      ) => {
        const before = row;
        try {
          return await write({ smsSettings });
        } catch (err) {
          row = before;
          throw err;
        }
      },
    } as unknown as PrismaService;
    const rbac = { can: jest.fn().mockResolvedValue(true) } as unknown as RbacService;
    const log = jest
      .fn<ReturnType<AuditLogsService['log']>, Parameters<AuditLogsService['log']>>()
      .mockResolvedValue(undefined);
    const audit = { log } as unknown as AuditLogsService;
    return {
      service: new SmsSettingsService(prisma, crypto, rbac, audit, cfg),
      update,
      readRow: () => row,
      log,
    };
  }

  it('moves only when disabled, clears both providers’ stale configuration, and binds new ciphertext', async () => {
    const { service, readRow, log } = harness(makeRow(legacy));
    await expect(
      service.updateSettings({ providerType: 'ALIYUN_SMS', enabled: true }, actor, auditMeta),
    ).rejects.toThrow();
    await expect(
      service.updateSettings(
        {
          providerType: 'ALIYUN_SMS',
          signName: 'SyntheticOld',
          templateIdVerifyCode: 'verify-old',
        },
        actor,
        auditMeta,
      ),
    ).rejects.toThrow();
    await expect(
      service.updateSettings({ providerType: 'ALIYUN_SMS' }, actor, auditMeta),
    ).resolves.toMatchObject({
      enabled: false,
      credentialStatus: SmsCredentialStatus.MISSING,
      signName: null,
      templateIdVerifyCode: null,
      templateIdBirthday: null,
      templateIdNotification: null,
    });
    expect(readRow()).toMatchObject({
      secretIdEncrypted: null,
      secretKeyEncrypted: null,
      sdkAppId: null,
      region: null,
    });
    await expect(
      service.resetCredentials(
        { secretId: 'AKIDSyntheticOld', secretKey: 'LegacySecret' },
        actor,
        auditMeta,
      ),
    ).rejects.toThrow();
    await expect(service.updateSettings({ enabled: true }, actor, auditMeta)).rejects.toThrow();
    expect(readRow().enabled).toBe(false);
    const reset = await service.resetCredentials(aliyun, actor, auditMeta);
    expect(reset.credentialStatus).toBe(SmsCredentialStatus.CONFIGURED);
    expect(reset).not.toHaveProperty('credentials');
    expect(reset).not.toHaveProperty('secretKeyEncrypted');
    expect(JSON.stringify(log.mock.calls.map(([args]) => args.extra))).not.toContain(
      aliyun.secretKey,
    );
    expect(() => crypto.decrypt(readRow().secretKeyEncrypted!)).toThrow();
    expect(() => crypto.decrypt(readRow().secretIdEncrypted!, 'sms:ALIYUN_SMS:key')).toThrow();

    await expect(
      service.updateSettings(
        {
          enabled: true,
          signName: 'SyntheticOnly',
          templateIdVerifyCode: 'SMS_123456',
        },
        actor,
        auditMeta,
      ),
    ).resolves.toMatchObject({ enabled: true, providerType: 'ALIYUN_SMS' });
    const inFlight = await service.getActiveSettings();
    await expect(
      service.updateSettings({ providerType: 'TENCENT_SMS' }, actor, auditMeta),
    ).resolves.toMatchObject({
      enabled: false,
      credentialStatus: SmsCredentialStatus.MISSING,
      signName: null,
      templateIdVerifyCode: null,
    });
    expect(inFlight?.credentials).toEqual({
      secretId: aliyun.secretId,
      secretKey: aliyun.secretKey,
    });
    await expect(service.resetCredentials(aliyun, actor, auditMeta)).rejects.toThrow();
    await expect(
      service.resetCredentials(
        { secretId: 'AKIDSyntheticOld', secretKey: 'LegacySecret' },
        actor,
        auditMeta,
      ),
    ).resolves.toMatchObject({ credentialStatus: SmsCredentialStatus.CONFIGURED });
  });

  it('does not accept a legacy pair stored under Aliyun or an Aliyun pair under Tencent', async () => {
    const mismatch = harness(makeRow({ ...legacy, providerType: 'ALIYUN_SMS' }));
    await expect(mismatch.service.getActiveSettings()).resolves.toMatchObject({
      credentials: null,
      credentialStatus: SmsCredentialStatus.INVALID,
    });
    await mismatch.service.resetCredentials(aliyun, actor, auditMeta);
    const flipped = harness(makeRow({ ...mismatch.readRow(), providerType: 'TENCENT_SMS' }));
    await expect(flipped.service.getActiveSettings()).resolves.toMatchObject({
      credentials: null,
      credentialStatus: SmsCredentialStatus.INVALID,
    });
  });

  it('does not replay a reset lost to a concurrent provider switch', async () => {
    const { service, update } = harness(makeRow(legacy));
    update.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('stale write', {
        code: 'P2025',
        clientVersion: '6.19.3',
      }),
    );
    await expect(
      service.resetCredentials(
        { secretId: 'AKIDSyntheticOld', secretKey: 'LegacySecret' },
        actor,
        auditMeta,
      ),
    ).rejects.not.toThrow('stale write');
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('retains the production-like DEV_STUB write protection', async () => {
    const { service, update } = harness(makeRow(legacy));
    await expect(
      service.updateSettings({ providerType: 'DEV_STUB' }, actor, auditMeta),
    ).rejects.toThrow();
    expect(update).not.toHaveBeenCalled();
  });
});
