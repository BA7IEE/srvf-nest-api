# 场次考勤、权限与企业微信接入

| 要核对的问题 | 当前实现与查阅入口 |
| --- | --- |
| 哪些考勤入口仍可接入？ | 按[模块注册](../../src/modules/attendances/attendances.module.ts)和 [OpenAPI 路径](../handoff/openapi.json)核对。队员使用[活动打卡控制器](../../src/modules/attendances/controllers/app-activity-punches.controller.ts)，现场负责人按场次[代签](../../src/modules/attendances/controllers/app-managed-activity-onsite-operations.controller.ts)。 |
| 提前离场如何处理？ | 正常早退按实际到离时间签退，仍须满足场次时间和最短时长。缺卡待核，误签到由有权人员说明原因后[更正](../../src/modules/attendances/controllers/app-managed-activity-onsite-punches.controller.ts)。旧清零入口仅供仍有权限且绑定未变的原操作人按原号原参查回回执，新请求不会清零或代签退。历史清零结果保留。 |
| 室内无法定位怎么办？ | 有考勤职责的工作人员核实身份、填写原因后，可在单人代签到或代签退时省略 location，记录保留经办人和原因，定位标记为未核验。提供坐标时仍按场次或岗位校验。本人扫码、工作人员扫码、批量、导入和离线打卡继续遵守原[定位要求](../../src/modules/attendances/attendance-punch-location-policy.ts)。 |
| 旧单据与只读证据如何区分？ | [退役迁移](../../prisma/migrations/20261205030000_retire_legacy_attendance/migration.sql)已删除旧表 AttendanceSheet、AttendanceRecord 和 activity_check_ins。旧单据提交、双审、草稿流程仅供历史对账。[后台 check-ins 读取](../../src/modules/attendances/controllers/admin-activity-check-ins.controller.ts)仍注册，要求 attendance.read.sheet。结算读取仍使用 attendance-sheet.read.other 留痕。现有权限码和审计事件不代表存在旧单据写入口。 |
| 服务时长和贡献在哪里核对？ | 当前时长以有效认定和更正后的结果为准，原始分录只解释变化。单独更正一人的贡献分时，保留原结算时长和最近一次认定的各类时长。贡献按已提交账本净额汇总。[结算草稿](../../src/modules/activities/settlement-draft.service.ts)负责预填，[关账检查](../../src/modules/activities/activity-closure.service.ts)核实结算与遗留任务。 |
| 谁能执行？ | 从[路由授权声明](../ai-harness/ROUTE_AUTHZ.md)找到具体方法，再看对应 service 的成员、资源范围与职责判断。[有效权限入口](../../src/modules/authz/effective-permissions.controller.ts)用于查当前授权；前端菜单、演示角色和历史角色矩阵都不能授予资源权限。 |
| 企微返回哪里？ | 新队员端使用[后端固定回调选择](../../src/modules/wecom/wecom.constants.ts)，新版回调路径为 `/auth/wecom/callback?client=srvf-app`。扫码回接见[返回状态处理](../../src/modules/wecom/wecom-scan-return.ts)。客户端不能自行指定任意回调地址。 |
| 后台企微登录返回哪里？ | 电脑扫码与企微内登录共用 `/auth/wecom/callback?client=srvf-admin`，由回调桥转回固定后台站点。见[后台接入](../handoff/admin-web.md#后台登录入口)。 |
| 如何验证企微？ | [配置步骤](../ops/wecom-backend-configuration-sop.md)、[消息通道](../ops/wecom-message-channel-rollout.md)分别用于身份和发送。连通测试、手机授权返回、单收件人实际送达各保留自己的回执。部署现场开关和批准范围由环境维护者核对。 |
