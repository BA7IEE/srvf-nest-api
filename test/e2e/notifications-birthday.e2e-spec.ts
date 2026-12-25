import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/database/prisma.service';
import { BirthdayGreetingService } from '../../src/modules/notifications/birthday-greeting.service';
import { NotificationOutboxWorker } from '../../src/modules/notifications/notification-outbox.worker';
import { createTestUser } from '../fixtures/users.fixture';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';
import { memberIdentityData } from '../helpers/member-identity.fixture';

// 生日祝福 job e2e(goal DoD-6/7;冻结评审稿 queue-b-otp-birthday-infra-review.md §6/§7)。
//
// **直调范式**(评审稿 E-B11):app.get(BirthdayGreetingService).runOnce()——不等真实定时;
// 选取 / 幂等 / 前置检查 / 流水落库语义全部经直调 + 真实 DB 锁定;
// @Cron 注册本身由 docker-smoke 启动锚行验证(E-B10),不在本文件覆盖。
// settings 每次直读 PostgreSQL；直插/更新提交后下一次 job 调用直接看到新值。
//
// 单条失败路径(provider 抛错)在 unit 经 mock router 锁定,e2e 走 DevStub 恒成功链路。

const PHONE_HIT = '13920000001';
const PHONE_HIT2 = '13920000007';
const PHONE_FAILED_HISTORY = '13920000008';

// 用固定 UTC+8 日界口径构造"今天生日"(出生年任意取闰年 2000;UTC 04:00 = UTC+8 12:00 稳居当日)
function birthDateTodayUtc8(): Date {
  const shifted = new Date(Date.now() + 8 * 3600 * 1000);
  return new Date(Date.UTC(2000, shifted.getUTCMonth(), shifted.getUTCDate(), 4, 0, 0));
}

// 加 40 天:任何月份长度下月日组合必然改变
function birthDateNotTodayUtc8(): Date {
  return new Date(birthDateTodayUtc8().getTime() + 40 * 86_400_000);
}

describe('生日祝福 job(直调 runOnce;不等真实定时)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let job: BirthdayGreetingService;
  let worker: NotificationOutboxWorker;
  let seq = 0;

  async function createMemberWithProfile(input: {
    username: string;
    birthDate: Date | null;
    memberStatus?: 'ACTIVE' | 'INACTIVE';
    profileDeletedAt?: Date | null;
    userPhone?: string | null;
    userStatus?: 'ACTIVE' | 'DISABLED';
  }): Promise<void> {
    seq += 1;
    const member = await prisma.member.create({
      data: {
        memberNo: `BD${String(seq).padStart(4, '0')}`,
        ...memberIdentityData(`生日测试${seq}`),
        status: input.memberStatus ?? 'ACTIVE',
      },
    });
    await prisma.memberProfile.create({
      data: {
        memberId: member.id,
        genderCode: 'male',
        birthDate: input.birthDate,
        documentTypeCode: 'id_card',
        documentNumber: `11010119900101${String(seq).padStart(4, '0')}`,
        mobile: `1351000${String(seq).padStart(4, '0')}`, // MemberProfile.mobile 永不用于发送(拍板⑤)
        email: `bd${seq}@example.com`,
        privacyConsentSigned: true,
        deletedAt: input.profileDeletedAt ?? null,
      },
    });
    const user = await createTestUser(app, {
      username: input.username,
      status: input.userStatus ?? 'ACTIVE',
    });
    await prisma.user.update({
      where: { id: user.id },
      data: { memberId: member.id, phone: input.userPhone ?? null },
    });
  }

  async function drainAll(): Promise<number> {
    let claimed = 0;
    for (;;) {
      const result = await worker.drainOnce();
      claimed += result.claimed;
      if (result.claimed === 0) return claimed;
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    job = app.get(BirthdayGreetingService);
    worker = app.get(NotificationOutboxWorker);
    await resetDb(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('前置检查:settings 未配置 → 整批跳过零行;配置但 templateIdBirthday 空 → 同跳过', async () => {
    expect(await job.runOnce()).toEqual({
      selected: 0,
      enqueued: 0,
      skippedIdempotent: 0,
      failed: 0,
      skippedChannel: 0,
      skipReason: 'settings-missing',
    });

    await prisma.smsSettings.create({ data: { providerType: 'DEV_STUB', enabled: true } });
    expect(await job.runOnce()).toEqual({
      selected: 0,
      enqueued: 0,
      skippedIdempotent: 0,
      failed: 0,
      skippedChannel: 0,
      skipReason: 'template-missing',
    });
    expect(await prisma.smsSendLog.count()).toBe(0);
  });

  it('七类造数:仅全链命中者发送;send_logs 行字段正确(templateKey/providerType/codeId=null);summary 与 DB 一致', async () => {
    await prisma.smsSettings.updateMany({ data: { templateIdBirthday: 'tpl-bd-001' } });

    const today = birthDateTodayUtc8();
    await createMemberWithProfile({
      username: 'bd_unknown',
      birthDate: null,
      userPhone: '13920000009',
    });
    await createMemberWithProfile({ username: 'bd_hit', birthDate: today, userPhone: PHONE_HIT }); // ① 应发
    await createMemberWithProfile({
      username: 'bd_not_today',
      birthDate: birthDateNotTodayUtc8(),
      userPhone: '13920000002',
    }); // ② 月日不符
    await createMemberWithProfile({
      username: 'bd_member_inactive',
      birthDate: today,
      memberStatus: 'INACTIVE',
      userPhone: '13920000003',
    }); // ③ member INACTIVE
    await createMemberWithProfile({ username: 'bd_no_phone', birthDate: today, userPhone: null }); // ④ 无 phone
    await createMemberWithProfile({
      username: 'bd_user_disabled',
      birthDate: today,
      userPhone: '13920000005',
      userStatus: 'DISABLED',
    }); // ⑤ user DISABLED
    await createMemberWithProfile({
      username: 'bd_profile_deleted',
      birthDate: today,
      profileDeletedAt: new Date(),
      userPhone: '13920000006',
    }); // ⑥ profile 软删

    const summary = await job.runOnce();
    expect(summary).toEqual({
      selected: 1,
      enqueued: 1,
      skippedIdempotent: 0,
      failed: 0,
      skippedChannel: 0,
      skipReason: null,
    });
    expect(await prisma.smsSendLog.count()).toBe(0);
    expect(await prisma.notificationOutboxIntent.count({ where: { status: 'pending' } })).toBe(1);
    expect(await drainAll()).toBe(1);

    const rows = await prisma.smsSendLog.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      phone: PHONE_HIT,
      templateKey: 'birthday-greeting',
      providerType: 'DEV_STUB',
      status: 'SENT',
      codeId: null, // 非验证码类发送
    });
  });

  it('幂等:立即二跑零新增(skippedIdempotent);重启语义 = 以 DB 为准,直调即模拟重启后再跑', async () => {
    const second = await job.runOnce();
    expect(second).toEqual({
      selected: 1,
      enqueued: 0,
      skippedIdempotent: 1,
      failed: 0,
      skippedChannel: 0,
      skipReason: null,
    });
    expect(await drainAll()).toBe(0);
    expect(await prisma.smsSendLog.count({ where: { templateKey: 'birthday-greeting' } })).toBe(1); // 仍只有一行,未重发

    // FAILED 历史行不挡一个尚未成功过的 durable intent：新命中者仍会入队并发送。
    await createMemberWithProfile({
      username: 'bd_failed_history',
      birthDate: birthDateTodayUtc8(),
      userPhone: PHONE_FAILED_HISTORY,
    });
    await prisma.smsSendLog.create({
      data: {
        phone: PHONE_FAILED_HISTORY,
        templateKey: 'birthday-greeting',
        providerType: 'DEV_STUB',
        status: 'FAILED',
      },
    });
    const third = await job.runOnce();
    expect(third).toEqual({
      selected: 2,
      enqueued: 1,
      skippedIdempotent: 1,
      failed: 0,
      skippedChannel: 0,
      skipReason: null,
    });
    expect(await drainAll()).toBe(1);
    expect(
      await prisma.smsSendLog.count({
        where: { phone: PHONE_FAILED_HISTORY, status: 'SENT' },
      }),
    ).toBe(1);
  });

  it('当日新增命中者:已发者跳过、新者照发(幂等按号隔离)', async () => {
    await createMemberWithProfile({
      username: 'bd_hit2',
      birthDate: birthDateTodayUtc8(),
      userPhone: PHONE_HIT2,
    });
    const summary = await job.runOnce();
    expect(summary).toEqual({
      selected: 3,
      enqueued: 1,
      skippedIdempotent: 2,
      failed: 0,
      skippedChannel: 0,
      skipReason: null,
    });
    expect(await drainAll()).toBe(1);
    expect(
      await prisma.smsSendLog.count({
        where: { phone: PHONE_HIT2, templateKey: 'birthday-greeting', status: 'SENT' },
      }),
    ).toBe(1);
  });
  it('入队后清空或更正生日，执行时跳过且不写发送流水', async () => {
    for (const [i, date] of [null, birthDateNotTodayUtc8()].entries()) {
      const username = 'bd_cancel_' + i;
      const phone = '1392000001' + i;
      await createMemberWithProfile({
        username,
        birthDate: birthDateTodayUtc8(),
        userPhone: phone,
      });
      expect((await job.runOnce()).enqueued).toBe(1);
      const account = await prisma.user.findUniqueOrThrow({ where: { username } });
      await prisma.memberProfile.update({
        where: { memberId: account.memberId! },
        data: { birthDate: date },
      });
      expect(await drainAll()).toBe(1);
      expect(await prisma.smsSendLog.count({ where: { phone } })).toBe(0);
    }
  });

  it('有候选时空模板/停用不入队，恢复后并发调度只入一次，消费前再次停用不记送达', async () => {
    await resetDb(app);
    await createMemberWithProfile({
      username: 'bd_state',
      birthDate: birthDateTodayUtc8(),
      userPhone: PHONE_HIT,
    });
    await prisma.smsSettings.create({
      data: { enabled: true, providerType: 'DEV_STUB', templateIdBirthday: '   ' },
    });
    expect(await job.runOnce()).toMatchObject({
      selected: 1,
      skippedChannel: 1,
      skipReason: 'template-missing',
      enqueued: 0,
    });
    await prisma.smsSettings.updateMany({
      data: { enabled: false, templateIdBirthday: 'tpl-bd-001' },
    });
    expect(await job.runOnce()).toMatchObject({
      selected: 1,
      skippedChannel: 1,
      skipReason: 'channel-disabled',
      enqueued: 0,
    });
    expect(await prisma.notificationOutboxIntent.count()).toBe(0);
    await prisma.smsSettings.updateMany({ data: { enabled: true } });
    const results = await Promise.all([job.runOnce(), job.runOnce()]);
    expect(results.map((x) => x.enqueued).sort()).toEqual([0, 1]);
    expect(results.map((x) => x.skippedIdempotent).sort()).toEqual([0, 1]);
    await prisma.smsSettings.updateMany({ data: { templateIdBirthday: null } });
    expect(await worker.drainOnce()).toMatchObject({ claimed: 1, failed: 0, dead: 0 });
    expect(await prisma.notificationOutboxIntent.findFirstOrThrow()).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      sentAt: null,
    });
    await prisma.smsSettings.updateMany({ data: { templateIdBirthday: 'tpl-bd-001' } });
    expect((await job.runOnce()).skippedIdempotent).toBe(1);
    expect(await drainAll()).toBe(0);
    expect(await prisma.smsSendLog.count()).toBe(0);
  });
  it('北京日期已过，渠道恢复也不补发', async () => {
    await resetDb(app);
    const past = new Date(Date.now() - 86400000);
    await createMemberWithProfile({ username: 'bd_past', birthDate: past, userPhone: PHONE_HIT });
    await prisma.smsSettings.create({
      data: { enabled: true, providerType: 'DEV_STUB', templateIdBirthday: 'tpl-bd-001' },
    });
    expect((await job.runOnce(past)).enqueued).toBe(1);
    expect(await drainAll()).toBe(1);
    expect(await prisma.notificationOutboxIntent.findFirstOrThrow()).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      sentAt: null,
    });
    expect(await prisma.smsSendLog.count()).toBe(0);
  });
});
