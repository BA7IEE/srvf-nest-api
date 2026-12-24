import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { MemberStatus, UserStatus } from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';
import { birthdayDateKey, birthdaySmsSkipReason } from '../sms/birthday-sms-policy';
import { OUTBOX_EVENT_BIRTHDAY_SMS, OUTBOX_PAYLOAD_VERSION } from './notification.constants';
import { NotificationOutboxService } from './notification-outbox.service';

// B 队列 F5-T2(2026-06-11):生日祝福短信 job——G-7(通知/短信/推送)首个落地点
// (冻结评审稿 docs/archive/reviews/queue-b-otp-birthday-infra-review.md §6,下称"评审稿")。
//
// no-cron 首次升级路径(拍板④):@nestjs/schedule 最初仅解锁本 job；v0.47.0 经新 D 档评审
// 追加唯一第二个 expiry-reminder cron。第三个仍须新 D 档评审；retention 永走手动 SOP(D-QB-3)。
//
// 选取口径(评审稿 E-B5,拍板⑤「仅 User.phone」),全条件同时满足:
//   MemberProfile.birthDate 月日 = 今天(固定 UTC+8 日界;没有出生日期时跳过)
//   && profile 未软删 && Member ACTIVE 未软删
//   && User 存在 && User.phone 非空 && User ACTIVE 未软删(MemberProfile.mobile 永不使用)
//   2/29 仅闰年当天发(非闰年不发,不顺延;KISS 成文 §6.4)。
//
// durable outbox(D-Outbox):cron 只以「北京时间日期 + memberId」稳定 eventKey 入队;
// 独立 worker 执行时才解析 User.phone、复用既有 sms_send_logs 幂等并在事务外调用 provider。
// claim / lease / retry / dead 均落 PostgreSQL,多实例不依赖进程内状态。
// 隐私(E-B8):不进 audit_logs(运营触达,send_logs 流水足够);应用日志一律 maskPhone;
// 首版模板零变量,无个人信息出仓。

export interface BirthdayRunSummary {
  selected: number;
  enqueued: number;
  skippedIdempotent: number;
  failed: number;
  skippedChannel: number;
  skipReason: ReturnType<typeof birthdaySmsSkipReason> | 'settings-read-failed';
}

@Injectable()
export class BirthdayGreetingService {
  private readonly logger = new Logger(BirthdayGreetingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: NotificationOutboxService,
  ) {}

  // 每日 09:00 Asia/Shanghai(评审稿 §6.3;name 供 SchedulerRegistry 识别)。
  // 薄壳:全部逻辑在 runOnce()(直调可测,E-B11;e2e / unit 不等真实定时)。
  @Cron('0 0 9 * * *', { name: 'birthday-greeting', timeZone: 'Asia/Shanghai' })
  async handleDailyCron(): Promise<void> {
    try {
      await this.runOnce();
    } catch {
      this.logger.error('birthday job failed reason=job-error');
    }
  }

  async runOnce(now: Date = new Date()): Promise<BirthdayRunSummary> {
    const dateKey = birthdayDateKey(now);
    const summary: BirthdayRunSummary = {
      selected: 0,
      enqueued: 0,
      skippedIdempotent: 0,
      failed: 0,
      skippedChannel: 0,
      skipReason: null,
    };

    // 只按有效登录号是否存在筛选，调度器不取号码或短信密钥。
    const candidates = await this.prisma.memberProfile.findMany({
      where: {
        deletedAt: null,
        birthDate: { not: null },
        member: {
          status: MemberStatus.ACTIVE,
          deletedAt: null,
          users: { some: { status: UserStatus.ACTIVE, deletedAt: null, phone: { not: null } } },
        },
      },
      select: { birthDate: true, memberId: true },
    });
    const targets = candidates.filter(
      (row) => row.birthDate && birthdayDateKey(row.birthDate).slice(5) === dateKey.slice(5),
    );
    summary.selected = targets.length;

    // 读取出错不能按停用处理。仅输出按北京日期汇总的数量和固定原因。
    try {
      const settings = await this.prisma.smsSettings.findFirst({
        select: { enabled: true, templateIdBirthday: true },
      });
      summary.skipReason = birthdaySmsSkipReason(settings);
    } catch {
      summary.skipReason = 'settings-read-failed';
      summary.failed = targets.length;
      this.logger.error(
        `birthday day=${dateKey} reason=settings-read-failed selected=${summary.selected}`,
      );
      return summary;
    }
    if (summary.skipReason) {
      summary.skippedChannel = targets.length;
      this.logger.log(
        `birthday day=${dateKey} reason=${summary.skipReason} skipped=${summary.skippedChannel}`,
      );
      return summary;
    }

    for (const { memberId } of targets) {
      const eventKey = `birthday-sms:${dateKey}:${memberId}`;
      try {
        const { inserted } = await this.outbox.enqueueWithResult({
          eventKey,
          eventType: OUTBOX_EVENT_BIRTHDAY_SMS,
          payloadVersion: OUTBOX_PAYLOAD_VERSION,
          payload: { memberId, dateKey },
          aggregateType: 'member',
          aggregateId: memberId,
          destinationType: 'member',
          destinationRef: memberId,
        });
        if (inserted) summary.enqueued += 1;
        else summary.skippedIdempotent += 1;
      } catch {
        summary.failed += 1;
      }
    }
    const message =
      `birthday day=${dateKey} selected=${summary.selected} enqueued=${summary.enqueued} ` +
      `skippedIdempotent=${summary.skippedIdempotent} failed=${summary.failed}`;
    if (summary.failed) this.logger.warn(message);
    else this.logger.log(message);
    return summary;
  }
}
