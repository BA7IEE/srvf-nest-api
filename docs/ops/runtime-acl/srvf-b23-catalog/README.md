# B23 审批角色目录恢复

适用对象是冻结 API `34cd29a86296218d8ec201248111a2f9d2718b33` 的专用隔离验收数据库。该库已有标准权限点，且标准考勤一审员、终审员的角色行均缺失。SQL 使用冻结 seed 中原有的角色名称、说明和 5 条、6 条权限映射，不建立绑定或岗位策略。验收由各自获准的测试人员以产品流程办理。

## 目标确认

从发布记录核对隔离 API 制品与源码版本、数据库服务和直连端点。系统标识从已核实的数据目录以 `pg_controldata` 独立取得，数据库和维护登录从受控记录取得。物理克隆可能共享系统标识和 OID，须独立核对其服务与连接。使用同一个 libpq service 和维护登录贯穿各阶段。前像、当前提交、独立审查及隔离执行授权齐备后才进入提交步骤。

## 预检、应用和回退

使用新的 psql 会话。输出为提交后的一条 JSON 目录回执。独立保存并核对其摘要，处理异常退出时先查实际库状态和操作归属。

```bash
umask 077
sql=docs/ops/runtime-acl/srvf-b23-catalog/catalog.sql
b23() {
  psql -XqAtw --dbname="service=$approved_service" \
    -v api_revision=34cd29a86296218d8ec201248111a2f9d2718b33 \
    -v expected_system_identifier="$approved_instance" \
    -v expected_database="$approved_database" -v expected_operator="$approved_operator" \
    "$@" -f "$sql"
}
b23 -v mode=capture > proposed-before.json
# 使用独立审查接受的初始回执作为 approved-before.json。
b23 -v approved_before="$(cat approved-before.json)" > preflight.json
cmp approved-before.json preflight.json
# 仅当隔离环境已批准执行。
b23 -v mode=apply -v approved_before="$(cat approved-before.json)" > committed-after.json
# 在角色仍没有下游引用时，使用同一审批和提交回执回退。
b23 -v mode=rollback -v approved_before="$(cat approved-before.json)" \
  -v committed_after="$(cat committed-after.json)" > rollback.json
cmp approved-before.json rollback.json
```

预检与抓取前像使用只读事务。应用在锁内对比前像，新增 2 条角色和 11 条关联后核对目标元数据与精确权限集合。回退要求提交后像逐项吻合且无绑定、无岗位策略。已创建业务绑定时，应通过产品入口撤销短期绑定并保留审计历史，避免删除其引用的标准角色。正式审批、入账、运行时权限和生产环境均不属于这份目录恢复交付。

## 隔离复跑

`bash test-pg16.sh` 使用本地缓存的 PostgreSQL 16 镜像，容器无网络也不挂载宿主。覆盖捕获前像、只读预检、实际提交、精确回退、无关角色与权限关联保持，以及身份错误、权限缺失、前后像漂移、重复执行和下游引用的拒绝。合成数据库验证不改变正式验收计数。
