import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerRequest } from '@nestjs/throttler';
import {
  CONTENT_PUBLIC_THROTTLE_KEY,
  CONTENT_PUBLIC_THROTTLER_NAME,
} from '../decorators/content-public-throttle.decorator';
import {
  LOGIN_SMS_THROTTLE_KEY,
  LOGIN_SMS_THROTTLER_NAME,
} from '../decorators/login-sms-throttle.decorator';
import { LOGIN_THROTTLE_KEY } from '../decorators/login-throttle.decorator';
import {
  LOGIN_WECHAT_THROTTLE_KEY,
  LOGIN_WECHAT_THROTTLER_NAME,
} from '../decorators/login-wechat-throttle.decorator';
import {
  LOGIN_WECOM_THROTTLE_KEY,
  LOGIN_WECOM_THROTTLER_NAME,
} from '../decorators/login-wecom-throttle.decorator';
import {
  SERVICE_TOKEN_THROTTLE_KEY,
  SERVICE_TOKEN_THROTTLER_NAME,
} from '../decorators/service-token-throttle.decorator';
import {
  RECRUITMENT_THROTTLE_KEY,
  RECRUITMENT_THROTTLER_NAME,
} from '../decorators/recruitment-throttle.decorator';
import {
  PASSWORD_CHANGE_THROTTLE_KEY,
  PASSWORD_CHANGE_THROTTLER_NAME,
} from '../decorators/password-change-throttle.decorator';
import {
  PASSWORD_RESET_THROTTLE_KEY,
  PASSWORD_RESET_THROTTLER_NAME,
} from '../decorators/password-reset-throttle.decorator';
import {
  REFRESH_THROTTLE_KEY,
  REFRESH_THROTTLER_NAME,
} from '../decorators/refresh-throttle.decorator';
import {
  SMS_SEND_THROTTLE_KEY,
  SMS_SEND_THROTTLER_NAME,
} from '../decorators/sms-send-throttle.decorator';
import {
  SMS_VERIFY_THROTTLE_KEY,
  SMS_VERIFY_THROTTLER_NAME,
} from '../decorators/sms-verify-throttle.decorator';
import { BizCode } from '../exceptions/biz-code.constant';
import { BizException } from '../exceptions/biz.exception';

// docs/reference/auth-jwt-refresh.md §9「限流契约」:
// 登录限流入口(metadata = LOGIN_THROTTLE_KEY,走 throttler `default`)。
// P0-D PR-3(2026-05-17):本人改密限流入口(metadata = PASSWORD_CHANGE_THROTTLE_KEY,走 throttler `password-change`)。
// P0-E PR-3(2026-05-18):refresh 限流入口(metadata = REFRESH_THROTTLE_KEY,走 throttler `refresh`)。
// SMS T3(2026-06-10):发码 / 验码限流入口(metadata = SMS_SEND/VERIFY_THROTTLE_KEY,
// 走 throttler `sms-send` / `sms-verify`;评审稿 D-SMS-6 / E-23,沿既有三实例同型扩展)。
// 找回密码 T2(2026-06-11):pre-auth 两端点限流入口(metadata = PASSWORD_RESET_THROTTLE_KEY,
// 走 throttler `password-reset`;评审稿 docs/archive/reviews/password-reset-by-sms-review.md D-PR-4 / E-10,同型扩展)。
// B 队列 F4-T2(2026-06-11):OTP 登录两端点限流入口(metadata = LOGIN_SMS_THROTTLE_KEY,
// 走 throttler `login-sms`;评审稿 docs/archive/reviews/queue-b-otp-birthday-infra-review.md E-O3,同型扩展)。
// 微信小程序登录 T3(2026-06-12):微信 pre-auth 三端点限流入口(metadata =
// LOGIN_WECHAT_THROTTLE_KEY,走 throttler `login-wechat`;docs/archive/reviews/wechat-mini-login-review.md E-17,同型扩展)。
//
// 企业微信接入 T3(2026-08-02):企业微信 OAuth / 绑定五端点限流入口(metadata =
// LOGIN_WECOM_THROTTLE_KEY,走 throttler `login-wecom`;冻结稿 D-WC-16,同型扩展)。
//
// 十一个 throttler 实例在 ThrottlerModule.forRootAsync 中注册(详见 bootstrap/throttle-options.ts),
// 物理隔离:登录失败爆破不消耗改密 / refresh / 发码配额,反之亦然。
//
// 与 ThrottlerGuard 的三点定制:
//   1. shouldSkip 默认 true:全局 APP_GUARD 注册后,所有未标 @LoginThrottle() / @PasswordChangeThrottle()
//      / @RefreshThrottle() 的方法直接跳过限流(反向白名单)。
//   2. handleRequest 按 throttler.name 与当前 metadata 匹配:
//      - throttler `default` 仅对标 @LoginThrottle() 的方法生效
//      - throttler `password-change` 仅对标 @PasswordChangeThrottle() 的方法生效
//      - throttler `refresh` 仅对标 @RefreshThrottle() 的方法生效
//      - 其他组合直接 return true(不消耗配额、不抛异常)
//   3. throwThrottlingException 重写:抛 BizException(BizCode.TOO_MANY_REQUESTS),
//      经 AllExceptionsFilter 输出统一 { code: 42900, message, data: null } + HTTP 429。
//      不抛 throttler 默认的 ThrottlerException(后者会绕过统一错误码体系)。
//
// 不暴露阈值/剩余配额/重置时间:通过 ThrottlerModule.forRootAsync 顶层 setHeaders: false 关闭
// X-RateLimit-* / Retry-After 头
// (沿 docs/reference/auth-jwt-refresh.md §9「限流契约」/ 评审稿 §5.4 / §5.8)。
//
// 全局 APP_GUARD 顺序:ThrottlerBizGuard → JwtAuthGuard → RolesGuard。
@Injectable()
export class ThrottlerBizGuard extends ThrottlerGuard {
  // 父类签名是 Promise<boolean>,但本实现纯同步(只读 reflector metadata),
  // 用 Promise.resolve 包装匹配签名,避免 async 关键字触发 require-await lint。
  protected shouldSkip(context: ExecutionContext): Promise<boolean> {
    const loginEnabled = this.reflector.getAllAndOverride<boolean | undefined>(LOGIN_THROTTLE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const passwordChangeEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      PASSWORD_CHANGE_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const refreshEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      REFRESH_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const smsSendEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SMS_SEND_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const smsVerifyEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SMS_VERIFY_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const passwordResetEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      PASSWORD_RESET_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginSmsEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_SMS_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginWechatEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_WECHAT_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const recruitmentEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      RECRUITMENT_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const contentPublicEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      CONTENT_PUBLIC_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginWecomEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_WECOM_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const serviceTokenEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SERVICE_TOKEN_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    // 未标任何一种 metadata 时全部跳过;任一 metadata 命中即进入限流逻辑,
    // 由 handleRequest 按 throttler.name 决定具体走哪个 throttler。
    return Promise.resolve(
      !(
        loginEnabled === true ||
        passwordChangeEnabled === true ||
        refreshEnabled === true ||
        smsSendEnabled === true ||
        smsVerifyEnabled === true ||
        passwordResetEnabled === true ||
        loginSmsEnabled === true ||
        loginWechatEnabled === true ||
        serviceTokenEnabled === true ||
        recruitmentEnabled === true ||
        contentPublicEnabled === true ||
        loginWecomEnabled === true
      ),
    );
  }

  // 父类签名为 protected handleRequest(req: ThrottlerRequest): Promise<boolean>。
  // 同 canActivate 内对每个 throttler 调用一次,返回 true 表示放过该 throttler。
  // 我们按 throttler.name 与 metadata 的对应关系判断:不匹配 → 直接放过(不计数、不抛)。
  protected handleRequest(req: ThrottlerRequest): Promise<boolean> {
    const { context, throttler } = req;
    const loginEnabled = this.reflector.getAllAndOverride<boolean | undefined>(LOGIN_THROTTLE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const passwordChangeEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      PASSWORD_CHANGE_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const refreshEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      REFRESH_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const smsSendEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SMS_SEND_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const smsVerifyEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SMS_VERIFY_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const passwordResetEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      PASSWORD_RESET_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginSmsEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_SMS_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginWechatEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_WECHAT_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const recruitmentEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      RECRUITMENT_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const contentPublicEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      CONTENT_PUBLIC_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const loginWecomEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      LOGIN_WECOM_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const serviceTokenEnabled = this.reflector.getAllAndOverride<boolean | undefined>(
      SERVICE_TOKEN_THROTTLE_KEY,
      [context.getHandler(), context.getClass()],
    );

    // throttler `default` 仅服务 LoginThrottle;否则直接放过
    if (throttler.name === 'default' && loginEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `password-change` 仅服务 PasswordChangeThrottle;否则直接放过
    if (throttler.name === PASSWORD_CHANGE_THROTTLER_NAME && passwordChangeEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `refresh` 仅服务 RefreshThrottle;否则直接放过
    if (throttler.name === REFRESH_THROTTLER_NAME && refreshEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `sms-send` 仅服务 SmsSendThrottle;否则直接放过
    if (throttler.name === SMS_SEND_THROTTLER_NAME && smsSendEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `sms-verify` 仅服务 SmsVerifyThrottle;否则直接放过
    if (throttler.name === SMS_VERIFY_THROTTLER_NAME && smsVerifyEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `password-reset` 仅服务 PasswordResetThrottle;否则直接放过
    if (throttler.name === PASSWORD_RESET_THROTTLER_NAME && passwordResetEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `login-sms` 仅服务 LoginSmsThrottle;否则直接放过
    if (throttler.name === LOGIN_SMS_THROTTLER_NAME && loginSmsEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `login-wechat` 仅服务 LoginWechatThrottle;否则直接放过
    if (throttler.name === LOGIN_WECHAT_THROTTLER_NAME && loginWechatEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `recruitment` 仅服务 RecruitmentThrottle(招新报名公开端点);否则直接放过
    if (throttler.name === RECRUITMENT_THROTTLER_NAME && recruitmentEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `content-public` 仅服务 ContentPublicThrottle(open/v1 内容读取面);否则直接放过
    if (throttler.name === CONTENT_PUBLIC_THROTTLER_NAME && contentPublicEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `login-wecom` 仅服务 LoginWecomThrottle(企业微信 OAuth / 绑定五端点);否则直接放过。
    // ⚠️ 缺了这一条,`login-wecom` 实例会对**所有已挂其他限流装饰器的端点**多计一道数 ——
    // 那是真实行为变更(T2 因此刻意把注册与本分派一起推到 T3,不拆开落)。
    if (throttler.name === LOGIN_WECOM_THROTTLER_NAME && loginWecomEnabled !== true) {
      return Promise.resolve(true);
    }
    // throttler `service-token` 仅服务 ServiceTokenThrottle(auth/v1/service-token;IF PR3)。
    if (throttler.name === SERVICE_TOKEN_THROTTLER_NAME && serviceTokenEnabled !== true) {
      return Promise.resolve(true);
    }

    return super.handleRequest(req);
  }

  // 父类签名为 protected throwThrottlingException(context, detail): Promise<void>。
  // 我们不消费 context / detail——message / httpStatus / code 全部由 BizCode 决定,
  // 故意不把限流细节带进 BizException(任务卡 15.7 + 评审稿 §5.4:不暴露阈值/剩余配额/重置时间)。
  // throw 让函数返回 never,签名上仍兼容 Promise<void>。
  protected throwThrottlingException(): Promise<void> {
    throw new BizException(BizCode.TOO_MANY_REQUESTS);
  }
}
