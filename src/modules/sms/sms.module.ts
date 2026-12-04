import AliyunSmsClient from '@alicloud/dysmsapi20170525';
import { Module } from '@nestjs/common';

import { DatabaseModule } from '../../database/database.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { ALIYUN_SMS_CLIENT, AliyunSmsProvider } from './providers/aliyun-sms.provider';
import { DevStubSmsProvider } from './providers/dev-stub.provider';
import { TencentSmsProvider } from './providers/tencent-sms.provider';
import { SmsCodeService } from './sms-code.service';
import { SmsCryptoService } from './sms-crypto.service';
import { SmsProviderRouter } from './sms-provider.router';
import { SmsSendLogsController } from './sms-send-logs.controller';
import { SmsSendLogsService } from './sms-send-logs.service';
import { SmsSettingsController } from './sms-settings.controller';
import { SmsSettingsService } from './sms-settings.service';

// SMS 基础设施 T2(2026-06-10):通道层模块(冻结评审稿
// docs/archive/reviews/sms-verification-infra-review.md §5 文件计划;镜像 storage.module 范式)
//
// T2 范围:settings 三端点 + send-logs 列表 + 双 Provider + 动态路由 + 凭证加密。
// T3 已追加:SmsCodeService(签发/校验/防刷)export 供 users 模块消费(评审稿 E-30 边界:
// 本模块对 User 无感知;phone 占用 / 绑定落库 / audit 归 users 模块)。
//
// AGENTS §1 / docs/reference/naming-dto-validation.md §2 例外:providers/ 子目录经 2026-06-10 goal 拍板解锁(评审稿 §5,
// 仅限本模块本子目录;镜像 modules/storage/providers/ 形态)。
@Module({
  imports: [DatabaseModule, AuditLogsModule, PermissionsModule],
  controllers: [SmsSettingsController, SmsSendLogsController],
  providers: [
    SmsSettingsService,
    SmsSendLogsService,
    SmsCryptoService,
    SmsCodeService,
    DevStubSmsProvider,
    TencentSmsProvider,
    AliyunSmsProvider,
    {
      provide: ALIYUN_SMS_CLIENT,
      useValue: (config: ConstructorParameters<typeof AliyunSmsClient>[0]) =>
        new AliyunSmsClient(config),
    },
    SmsProviderRouter,
  ],
  exports: [SmsSettingsService, SmsProviderRouter, SmsCodeService],
})
export class SmsModule {}
