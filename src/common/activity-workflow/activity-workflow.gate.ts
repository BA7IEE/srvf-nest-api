import { Inject, Injectable } from '@nestjs/common';

import appConfig from '../../config/app.config';
import type { AppConfig } from '../../config/app.config';
import { BizCode } from '../exceptions/biz-code.constant';
import { BizException } from '../exceptions/biz.exception';

/**
 * 活动 v1.1 上线切换闸 —— 合同 §16.2 的**单一 cutover gate**。
 *
 * 合同红线原文:「不能拆成多个可独立开启的开关让同一实例进入『新打卡＋旧结算』混合状态。
 * 子能力可以有 UI 灰度,但业务真相切换必须单轨。」
 *
 * 执行位在于**本类是 `ACTIVITY_V11_WORKFLOW_ENABLED` 在 src 生产代码里的唯一读取处**:
 * 三项受控面(新结算真相写 / 旧考勤写 / 统计读面取数)全部经由本类取值,谁都无法各读各的开关。
 * 这条「唯一读取处」由 `pnpm gate:v11:check` 机器执法:把任一项改成读别的开关或写死
 * true / false,判据立刻转红(该脚本自带正对照,见 activity-workflow-gate.spec.ts)。
 *
 * ⚠️ 闸控范围**不是**合同字面的全部五项。维护者 2026-08-19 拍板:只闸**结算真相链**
 * (Punch / Settlement / Ledger / Closure / Correction)。原因是实测发现 `ActivitySession`
 * 写是**两条路径的共用前置** —— 发布活动硬性要求 live session
 * (`ACTIVITY_PUBLISH_REVIEW_LIVE_SESSION_REQUIRED`),而旧 AttendanceSheet 链只能在
 * 已发布活动上跑;若闸关时连 Session 写一起拒绝,活动根本发布不了,旧写路径会跟着一起死,
 * 那就违反了「闸关 ⇒ 旧写路径放行(今天的行为)」这条安全底线。
 * 合同点名要防的混合态是「新打卡＋旧结算」—— 两端都在本类闸控的结算真相链里。
 *
 * ──────────────────────────────────────────────────────────────────────────
 * 第三态:只读维护(合同 §16.4,2026-08-26 维护者拍板「现在做,用现成的闸,不建镜像」)
 *
 * §16.4 给了两条路:(i) gate 切为拒绝新写;(ii) 部署只读维护镜像。选了 (i)。
 *
 * After legacy attendance retirement, neither flag can enable the old workflow.
 * Read-only maintenance only narrows modern writes; committed ledger reads remain available.
 *
 * ⚠️ **边界要说准,别读成「全站只读」**:本类的闸控范围就是结算真相链
 * (见上一段维护者 2026-08-19 的收窄),只读态**继承同一个范围** ——
 * 报名、活动编辑、通知、用户管理等等**照常可写**。合同 §16.4 那条要的「只读维护版本」
 * 若指全站,那是路 (ii) 的事,本类给不了。
 *
 * ──────────────────────────────────────────────────────────────────────────
 * 为什么只冻一半 —— 维护者 2026-08-26 拍板,原话记在这里
 *
 * > **只冻结算链,不做全站只读。**
 * > 出问题最可能出在结算(并发、关账、更正、账本这几样最复杂);
 * > 而报名、查数据这些**不产生新账**,冻它们没有止血作用,只是让人用不了。
 * > ⚠️ **随时可以再加「全站只读」,反过来很难。**
 *
 * **怎么用**:上线后发现结算在持续产生错账时,按下它立刻止血,而系统其余部分照常。
 *
 * 🔴 这一段是给**三年后问「为什么只冻一半」的那个人**看的 —— 别删,也别改写成
 * 「因为只读态继承闸的范围」那种同义反复:那说的是**怎么实现的**,不是**为什么这么定**。
 */
@Injectable()
export class ActivityWorkflowGate {
  constructor(@Inject(appConfig.KEY) private readonly config: AppConfig) {}

  /**
   * 闸位当前取值。**这是 src 生产代码里唯一一处读 `activityV11Workflow`**;
   * 三项受控面都必须经过本类,不得自己再读一遍配置(判据 C1 机器执法)。
   */
  isV11Enabled(): boolean {
    return this.config.activityV11Workflow.enabled;
  }

  /**
   * 只读维护态当前取值(合同 §16.4)。与 `isV11Enabled()` 一样,**只有本类读得到**。
   *
   * ⚠️ 它**不是第二条真相轨**:真相走哪条仍由 `isV11Enabled()` 单轨决定
   * (`participationReadSource()` 一个字都不看本方法)。本位只回答一个问题 ——
   * 「今天还收不收写入」。
   */
  isReadonlyMaintenance(): boolean {
    return this.config.activityV11Workflow.readonlyMaintenance;
  }

  /**
   * 只读维护态的**唯一**拒绝点。刻意做成 private 且由新版写闸调用 ——
   * 于是**每一条已经接了闸的写路径自动进入只读态**,一个调用点都不用改。
   * 合同 §16.4 给的是「gate 切为拒绝新写」这条路(而不是另建只读镜像),
   * 这个「零新增调用点」正是那条路的字面意思。
   */
  private assertNotReadonlyMaintenance(): void {
    if (this.isReadonlyMaintenance()) {
      throw new BizException(BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE);
    }
  }

  /**
   * 新结算真相链写路径的判闸位:只读维护态拒绝;闸关时拒绝。
   *
   * 形状沿既有 `ACTIVITY_RESPONSIBILITY_WORKFLOW_NOT_ENABLED`(20036 / 503)——
   * 「开关没开」不是「状态不对」,而是本部署还没切到 v1.1,客户端据此隐藏入口。
   */
  assertV11WriteAllowed(): void {
    this.assertNotReadonlyMaintenance();
    if (!this.isV11Enabled()) {
      throw new BizException(BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED);
    }
  }

  /** Committed ledger entries remain readable with writes disabled. */
  participationReadSource(): 'committed-ledger' {
    return 'committed-ledger';
  }
}
