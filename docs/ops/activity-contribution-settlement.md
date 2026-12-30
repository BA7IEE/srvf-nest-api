# E4 贡献政策结算：配置、证明读取与失败边界

首发阶段一的常规验证环境关闭 E4。创建活动时可以选择贡献政策。新结算第一次生成草稿时，`ActivityContributionSettlementService.draftRegime` 再根据运行配置选定制度。选择政策本身不会启用政策结算。

`off` 下新结算实际使用 `legacy`。草稿生成会调用 [ContributionCalculator](../../src/modules/attendances/contribution-calculator.ts) 按活动类型和岗位查有效的 `ContributionRule`，再按 [V6](../../src/modules/attendances/contribution-v6.ts) 计算建议分。核定记录经两级审核后，按分类上限和每日合计 3 分入账。见[首发验证](../stage1/PROGRESS.md)。空库的 [seed](../../prisma/seed.ts) 不预填真实规则，需核实适用规则和预期积分。后续更正继续使用原结算冻结的制度。核对一笔业务时看结算版本的 `contributionRegimeCode` 和入账分录。

切换为 `active` 需要单独确认适用政策、规则初始化和运行条件，验证新活动、结算、更正、限额和积分入账后才能替换当前路径。隔离测试结果不能代替启用批准。

D4 至 D7 日常单场的样本、等待、逐人对账和失败恢复，按 [分类时长单场验收](activity-time-ledger.md#单场分类时长验收) 执行。下文 E4 专项的 maximum 取证、受限准入、审批条件和旧回执仍以各自对象和版本为准。

## 1. 配置与制度

配置归 `src/config/app.config.ts` 的 `contributionSettlementMode`，环境变量为 `ACTIVITY_E4_CONTRIBUTION_SETTLEMENT_MODE`。

| 输入                                                    | 行为与边界                                             |
| ------------------------------------------------------- | ------------------------------------------------------ |
| 未设置或严格 `off`                                      | 配置合法，默认关闭；新普通结算仍用原制度               |
| 严格 `fixture` 且 `APP_ENV=test`                        | 仅在维护者批准的隔离测试进程使用，不代表实际环境已启用 |
| `fixture` 且 development／smoke／production             | 启动拒绝，不允许将真实服务改成 test 绕过               |
| 严格 `active` | E5 工程准入；仍要求独立 v1.1／maintenance 写门，部署须单独批准 |
| 空值、空白、大小写／首尾空格变体、`shadow` 等 | 启动拒绝，不能把非法值默认成 off |

新版本固定 `legacy` 或 `policy_v1`，不根据后续环境重新解释历史版本。off 不删除已有原生证据；已有证明读取和合法幂等回执保留，新原生写入仍拒绝。已冻结为 legacy 的结算及其更正保持原制度，不转换旧 ContributionRule、不补写原生证明、不重算旧积分。

E5 工程扩展仅让新 run 在原锁内来源链和冻结政策校验下选择 policy_v1。active 首发准入按全活动实际来源限制为500身份／500 current段／500 current allocation、2500物理slice、2000桶／桶来源／评价单元；政策正文最多8192字节，另有历史修订数、政策结构、来源／评价字节和跨日展开等限制。全部维度以 [NATIVE_CONTRIBUTION_LAUNCH_LIMITS](../../src/modules/activities/activity-contribution-launch-policy.ts) 及其调用处为准，超界拒绝，不能只凭人数判断可受理。原2000身份／10000段／50000切片等上限属于保留的原规模验证口径，不是受限首发准入或已验收容量。显式零政策、缺失阻塞、更正继承和 off 行为沿冻结规则，不重新拍板。active 下旧规则 create／update／softDelete 在 RBAC 后、数据库事务前返回23013／HTTP409，列表／详情和旧制度计算读取保留。active→off 恢复既有旧规则管理写；本刀没有持久化永久只读 latch，恢复执行仍需发布阶段批准。

本配置不继承 E3 shadow、B6 控制面模式或 v1.1 Gate，也不自动开启它们。E5 正式启用、D8-OPS、真实映射登记、前端发布和生产操作各有独立前置，本轮均未执行。

## 2. 证明如何读取和解释

只沿既有 Human App managed 和 Admin 审核读面读取指定版本，使用原权限和当前资格复核；不会因为有证明、SUPER_ADMIN、前端按钮或测试模式而取得写入权限。调用面见[小程序交接](../handoff/miniapp.md#e4-负责人工作台贡献证明)和[Admin 交接](../handoff/admin-web.md#e4-原生贡献证明)，字段以生成的 OpenAPI/client 为准。

- legacy 省略 `contributionProof`，不能把它当作缺失原生证据，更不能重解释旧积分。
- native 的 `pending=true` 或空认定总分表示未准备／来源陈旧，不得显示为 0、按旧规则兜底或视作正式入账。
- 明确零分须有有效政策版本、来源和解释的完整证据；未配置政策继续阻塞，不新增 `not_required` 选择。
- 贡献积分与志愿服务小时独立；训练可有贡献但志愿小时为零，志愿服务有时长也可因明确零分政策为零。不能互相换算。
- `evaluations` 最多 100 项，只是解释预览；`hasMore=true` 时不能用预览求和代替根的总分／总数，也不能当作全量导出。
- 不从较新版本借证明覆盖历史。已准备、已提交、已审核和 committed 账本分别判断，证明存在不代表已经入账。

## 3. 失败取证与数据保留

业务预算保持原五秒／七秒／三十秒及查询上限。预算失败或完整性错误先停下收束证据，不能加超时、缩容量、关守卫、拆事务、减少权限复核或凭单次绿宣布根因关闭。

诊断只在具名、已授权的隔离库和写集内执行；当前目标必须由本执行环境的 `deriveTestDbName()` 与实际连接身份核对，不复制旧工作树的库名。测试 fixture、受控清理及数据库生命周期须按本轮明确授权和租约规则运行，不触达模板、其他 worker、真实业务或生产，不使用 FORCE 或主动终止连接。本文不授予额外执行次数。

取证前校准字段和实际物理名：时间根没有 `operationKey`；通过 `ActivitySettlementTimeCommandReceipt` 的 actor／operation／key、`timeRevisionId` 和 `requestHash` 关联同活动证据。AuditLog 模型映射物理表 `audit_logs`，裸 SQL 不能照抄模型名。空目标查询通过不证明满额业务已通过。

错误后需区分客户端返回和独立连接看到的数据库最终状态，记录根、明细、命令收据及同链审计是否齐备；不能用单个根计数直接认定半提交。只保留固定阶段、计数、白名单错误、耗时和脱敏计划节点，不输出原业务 JSON、SQL 参数、身份、凭证或连接。

业务证据是保留资产：不得删除贡献证明、修改不可变评价、回滚已入账业务或重算历史以消除错误。未来如需恢复 off，只阻止新原生写，不能当作删除／降级旧证据的许可；可读取已产生原生证据的兼容版本才可进入未来恢复评审，不执行 migration down。

常规 maximum 的新增阶段取证使用同步私有 JSONL 和直接 stderr，记录真实 UTC／单调耗时、固定阶段和白名单错误码。PREPARE 收据写入失败不会进入旧业务回滚诊断；任一 FAILED／INCOMPLETE 都不能形成可靠完成闭合。CLEANUP 仅表示 observed 客户端断开，不代表 Nest、数据库或租约四零。600000ms 仍是包含 fixture 的原整例 Jest 窗口，不是取消机制；挂起阶段只有 ENTER 时业务最终状态 UNKNOWN。本轮未运行 maximum，也未改变 workflow artifact 收集，JSONL不是已证明可下载的 CI artifact。

## 4. 完整验收与交付边界

原生fresh prepare的两项末尾校验按已批准§12.18前移：仅在同一事务内写齐事实、当前收据和审计后执行具名SET CONSTRAINTS，再做原最终资格复核并等待实际COMMIT。重放／legacy／off与其他业务路径不前移，不禁用守卫、不用ALL、不自动补写或重发命令。屏障后注入异常和实际成员失效的两种数据库回滚已在本轮小链验证；这不证明任意断网、COMMIT确认丢失或未知native错误必然零落库。客户端结果与独立数据库事实矛盾仍NO-GO，不凭收据可见把原失败改成功。

§12.26已实施但未完整验收的一审窄分支，仅针对精确新鲜原生first／approve：保留原Prisma版本更新及updatedAt，锁后核对最新证明和真实数据库guard闭包，版本更新后在同一15秒事务内再次核对并执行该版本的具名完整约束；成功才写原审核、通知和审计。它不是摘要替代全文、跳过最终guard或客户端重试方案。终审／退回／重放／旧版和资格不符的证明保留原完整路径。当前fixture以既有owner／superuser连接验证，不证明真实受限生产执行面；原最大规模及历史超时对应的“失败响应无持久化分歧”尚未验收，不关闭旧P2028／UNKNOWN。

2026-10-18补证仅覆盖明确的小夹具边界：实际first-review native guard成功后，授权callback观察到事务内真实UPDATE、独立连接仍见旧版本，随后拒绝；外层事务回滚后196张业务表的完整指纹恢复。另一用例在preparing批次、pending原job/item下退出真实worker进程并重启API，再由另一PID的实际worker接续同一任务，恰一次入账，重放不改变账本、日状态、通知或证明。这两项不替代原满额、真实受限生产角色或生产重启演练。

2026-10-04历史测试计划的一项追加formal-root负例曾被原唯一索引提前拒绝并暂停送审；不能为了让测试到达完整guard而关索引、改迁移或删除已提交证明。实际新负例更正及剩余一次完整交付边界见评审稿§12.26.12–.13，本文不授予它的实施或补跑权限。

小链、纯计算单测、离线契约生成和类型检查不能替代真实数据库满额、并发／撤权／重放／故障原子性、HTTP、非空升级及全量 CI。必须按[实施计划 §7](../plans/activity-os-r5-e4-contribution-settlement-review-and-plan.md#7-风险表与验证顺序)逐项登记，不按已改文件数估算完成率。

当前3b已按维护者本轮明确回复“我已审阅并认可3b，授权据此登记137–147”追加正式记录，计数对拍147；见[CUTOVER_SIGNOFF §3b](../ai-harness/CUTOVER_SIGNOFF.md)及[完整SQL摘要](../plans/activity-os-r5-migrations-137-147.json)。该记录保留旧签字历史，依据本次实质审查，不借用136旧签字；不包含Trusted批准或发布授权。实际访问或执行面若变更，4b另行核对。现有获授权Draft PR不代表完整验收；剩余验收与签字闭合后，Ready／合并仍须另行确认。生产仍 NO-GO，本文没有改任何环境文件实际值、开关、Guard、权限、schema、migration、接口或业务数据。

## 5. 停用与恢复的工程顺序

以下是待发布评审采用的操作顺序，不授权操作任何实际环境。工程补验结果单独登记于[active矩阵证据](../plans/e5-active-matrix-validation.json)，历史合成来源不重复计为真实发布通过。本轮12项真实数据库定向用例（3项补充矩阵、1项worker恢复、8项active profile）及222项单测通过；首次审核锁后撤权错误200已修复并保留原失败。更正沿实际前驱／V3来源、冻结oracle及反冲重记断言；双场次共享同一冻结快照，单元总分2.02与逐日0.51／1.51的正式账和日状态一致。

1. 先记录 HTTP 与 worker 的精确部署 SHA、所有实例的 E4／v1.1／maintenance 配置、未终结命令和批次；停止入口新原生命令并等待在飞事务终结。改环境值不会改变已经启动实例的注入配置，必须协调全部 HTTP／worker 进程，不能混用互相矛盾的模式。
2. 启用 maintenance 或关闭 v1.1 是独立写闸，会同时影响合法重放；E4 off 自身保留已有证明读取和合法幂等回执。遇到超时／确认丢失先从独立连接核对原业务状态，保留原失败和 UNKNOWN，不自动重发新 key。
3. 恢复 off 只能采用兼容已有 policy_v1 证明的代码及 schema；不执行 migration down、不删除或重算历史。核对原版本制度、根／评价／来源和正式账。active→off 也会恢复旧 ContributionRule 的管理写，需纳入运维变更范围；当前没有永久只读 latch。
4. 再次 active 须经过发布批准，重新启动同一批准 SHA 的全部实例，独立确认 v1.1 与 maintenance 目标值。恢复原待处理命令／批次时使用既有 operationKey；先读终态，再验证没有重复正式积分、日状态增量或通知。不得用新建业务替代尚未收束的原命令。
5. 任一实例版本／模式不一致、proof 与账本不一致、最终状态 UNKNOWN 或清理不明即停止后续切换，记录具名资源和原始失败。测试的 off→active 恢复不是生产回滚演练、Trusted审查或用户业务签字。

## 6. R5受限首发与完整合同的分别核验

D1生产依赖high/critical已清零，仍有原3项COS moderate及既有接受边界，见[生产审计](production-dependency-audit.md)；不称零漏洞。D2将贡献汇总/入队进度接入同一v1.1读源，真实PG覆盖在途不可见、并发一成功一20084、同日credited2+1、跨日到5并完成入队、V3冲回重记/重放、北京cutoff和真实旧分转换对账。最终SHA CI/独立评审、6b人签和Trusted仍须逐版本核验。

- `pnpm cutover:check`：完整合同原文及9a保持严格，四项TODO仍导致失败，不能把首发决定伪装成全合同完成。
- `pnpm cutover:check --profile r5-limited500`：显式首发机器口径，仅承接原AC013/017/020/025延期；真实Jest逐项95编号+17守护、计数/退出异常、未知/缺失/重复/skip/新TODO/失败均拒。其他A项与签字缺陷仍阻断，B/C待确认不转绿，生产结论仍NO_GO。验收登记检查源码去向，不代替同SHA真实PG/CI回执。
- 本轮不改500身份/current段/current allocation、2500物理slice、2000评价等native限制；原2000/10000/50000规模NOT_VALIDATED，原超时/UNKNOWN不因小链通过而关闭。

首发无旧业务数据，不执行[旧分转换](legacy-attendance-ledger-conversion.md)。既有环境变更仍需独立核对迁移、工作器排空、读源与回退点。切换开关不能恢复退役考勤写链，也不能代替恢复演练。

<details>
<summary>2026 年 10 月的历史验证记录，仅供追溯</summary>

> 2026-10-18 历史记录：后端已通过 [PR1380](https://github.com/BA7IEE/srvf-nest-api/pull/1380) 合入main，尚未部署。首发按受限500身份范围推进，原R5最大规模仍未验收。147已补充更正来源hash非NULL约束；真实PG的非空升级、NULL整笔回滚、有效V3与重放，以及preparing/pending跨进程恢复和最终native guard后授权callback拒绝回滚通过。维护者已明确审阅认可137–147并授权登记3b，完整SQL、摘要和局限见[本轮审查记录](../plans/activity-os-r5-continuation-20261018.md)。PR合并时的[发布前核验快照](../plans/activity-os-r5-pre-release-20261018.json)保留main CI未触发、完整切换检查9a仍有5个todo、依赖审计失败等事实；后续main CI、Trusted批准和实际发布准入分别核对。实际目标旧数据盘点、转换/shadow适用性、worker排空和稳定观察均NOT_RUN，生产保持NO_GO。本文不是生产启用授权。

> 2026-10-16历史记录（不作为当前状态）：候选位于 [Draft PR1380](https://github.com/BA7IEE/srvf-nest-api/pull/1380)，未合入或部署。本地146修复仅把完整函数的 policy_bands 改为 NOT MATERIALIZED；非空145→146、冻结 oracle、小夹具正例和14项负例控制、新迁移7项与定向307项单测通过。fresh E5 已通过一次真实 V9 发布、HTTP prepare／submit／两级审核、部署 worker 首次 commit（539.788ms），正式积分0.50且零重试；详见[146证据](../plans/e4-146-validation.json)。该 fresh 基础链本轮不重跑。旧144/C专用满额run38721554302失败、145常规CI maximum prepare29.271秒后整例600秒超时及其UNKNOWN保留；145专用满额未派发；146 maximum、required CI、3b／Trusted／人工批准及 E5 生产准入当时仍未完成。

> 2026-10-04历史记录（不作为当前状态）：§12.20同日SQL及请求内重复工作候选已实施，125项单测、38项冷回放／守卫／旧新对拍和14项基础／回滚／更正通过；固定8,000单元／40,000引用收益probe只在AB顺序快、BA顺序慢，尚未证明一致收益。本轮原满额业务未运行，完整结算／账本、HTTP／实际锁并发及非空历史升级仍待验收，原P2028／迟提交UNKNOWN不关闭。原隔离生命周期普通回收后具名库／连接／租约均0；未重跑、最终签字、提交推送／创建PR、部署或启用任何开关。

</details>
