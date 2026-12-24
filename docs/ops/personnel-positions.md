# 四项独立职务的配置与核对

数据库升级只新增可空组织外键、索引和专业技术类别。已有定义仍按原类型规则任命，新增的具体组织条件与类型规则同时生效。旧服务不能理解组织限定和 TECHNICAL，所有可写进程换新并验收前保持目录未启用。不要全量 seed，不用试创核实组织。

|独立职务及候选编码|组织和类型|职类|本批职数上限|另行审批的任职级角色|
|---|---|---|---|---|
|秘书长 secretary-general|SEC / functional-dept|LEADER|1|org-admin、activity-publish-reviewer|
|副秘书长 deputy-secretary-general|SEC / functional-dept|DEPUTY|2|org-readonly、activity-publish-reviewer|
|秘书处主管 secretariat-supervisor|SEC / functional-dept|STAFF|1|无|
|高级教练员 senior-coach|SWRT / professional-water|TECHNICAL|1|无|

四项编码需在使用前核准。主管、教练员的 isLeadership 为 false。上限来自本批人数，规则可按获批职数调整，不能把本表当作未来编制。职务不自带任何角色。秘书处三项须核对 SEC、类型和具体 ID，教练员的具体目标由目录配置。既有非专属职务、关闭规则和既有在任记录不作追溯变更。

## 最小目录增量

1. 受权操作人经管理 API 分页读取 organizations、positions、position-rules，聚合每项为 `{total,items}`，核对每页总数、ID、上级和代码。将三份完整数组封装为 `{nodes,positions,rules,approvedIds:{SEC,SWRT}}`，其中 approvedIds 填独立复核后的组织 ID。建制须读原值，formal 为正式、provisional 为筹建、null 为未登记。缺字段或未知值均暂缓。缩写和显示名称不能代替 ID。
2. 使用 [previewPersonnelPositions](../../scripts/plan-personnel-positions.ts) 预览。函数无写入和网络入口。缺页、未核准组织、同名异码、类别或规则冲突、已停用均中止。另核现有自动策略、当前在任、冲突角色及历史软删占码。目录不可见的软删占码以 API 409 为停止信号，不尝试替换编码绕过。迁移不会创建空库所需的组织或基础字典。
3. 逐项审批后，只将非空 createPosition 发至 `POST /api/admin/v1/positions`。记录请求号、响应 ID、变更前后值和经办人。每步重读重算，再将非空 createRule 发至 `POST /api/admin/v1/position-rules`。新定义无规则时不能任职。以真实 ID 生成规则，勿直接提交 expectedRule。重复预览的八个创建字段都应为 null。遇超时先核对 ID 和现值，禁止盲重放或自动修复差异。配置窗口内串行办理。
4. 范围变更需 position.update.definition、org.read.node，`PATCH /api/admin/v1/positions/{id}` 同时带 applicableOrganizationId 与 expectedApplicableOrganizationId，两键省略则保持，明确 null 表示无限定。原值冲突或仍有在任记录时拒绝改范围。秘书处专属不可清除范围。32004 核对定义，32005 刷新后人工核对，32028 重新核对具体组织。停用有问题的配置只提交 status。
5. 撤回先暂停新任命，按本次回执核对目录、规则 ID 和完整值。复核 `GET /api/admin/v1/position-assignments?positionId=…&status=ACTIVE` 及额外角色、引用。遇变更或在任先暂停并单独处理。经批准仅 PATCH 本批新增的规则和定义为 INACTIVE，依次复读。保留原有定义、历史绑定、旧策略和审计。停用不撤销既有任职。重新启用另行审批。不要物理删除枚举或列，旧版 Prisma 无法读取 TECHNICAL，停用后无筛选的旧职务目录仍会报错。目录启用后如需回退，先冻结职务与任命入口，保留支持该枚举和组织限定的后端，修复后前滚。不可仅降级 API 或直接改写历史职类。

## 任命及权限另行办理

- 逐项核验身份、真实关系和有效期。公告批量 preview/execute 和单条预览、任命均复核具体范围。秘书处专属职务要有该处当前有效 PRIMARY 或 SECONDARY，不能用上级、临时或支援代替。APD 兼任者保留 APD 主归属、原副部长主职。真实 SEC 兼属会改变组织名册、计数以及按归属选择的受众，须单独核准并核验可见范围。无依据继续 32025 暂缓。本次没有引入免成员关系、自动转主归或隐式授权。
- 按 [现有角色策略](../../prisma/seed.ts) 逐项复核部长与副部长的实际角色权限清单和变更风险，既有独立授权亦须核实。任职后经另批调用 `GET /api/admin/v1/role-bindings/preview`，主体 principalType=POSITION_ASSIGNMENT、principalId=具体任职 ID，roleId 由复核的角色目录取得，scopeType=ORGANIZATION_TREE、scopeOrgId=SEC 的 ID。仅在 valid 为真且复核通过时，按同样参数逐条 POST role-bindings。勿挂个人、全局或自动角色策略。目录预览不批准角色。主管、教练员无此步骤。
- 核验 authz/explain 及实际资源接口，跨组织、队员档案、发布及结算分别核对。撤职用 `POST /api/admin/v1/position-assignments/{id}/revoke`，按回执逐条核对绑定有效性，必要时经审批 DELETE role-bindings/{id}。复核只收回对应任职来源，确认 APD 及其他获批来源保留。独立的真实归属变动需另办。任职时核对兼属，单独结束兼属不会自动撤销仍在任者的任职及其绑定。如两者均需终止，先按批准范围撤职、核对权限，再结束兼属。
- 小组按上级 ID、组名、组码和建制逐一核对。本批只处理正式 46 组，一正多副，筹建及不明组暂缓。可单独复核 group × group-leader 的 maxCount=1 变更影响，已有超额、暂缓组、其他批次均须先核清。未经批准不统一改存量规则。原 maxCount 及 allowMultiple 取更严格限制，副组长按各组获批职数另核。原 required/minCount 不阻止缺员、撤职或退队。
