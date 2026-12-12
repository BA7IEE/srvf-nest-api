# 队员组织归属

只使用 memberships。主归属按有效 PRIMARY 读取，兼任、临时、支援及历史任期分开显示。
创建、结束、迁移都在单一事务内完成，迁移只能调用 transfer，禁止先结束再分两次请求创建。
先结束原任期以释放 PRIMARY 唯一槽位，再创建目标任期。保留历史及审计。
- membership-term-state-machine是任期唯一纯决策源：ACTIVE为startedAt<=now且endedAt=null，
  ENDED为startedAt<=endedAt<=now，SUSPENDED为endedAt=null且从不视为当前有效。
  不做定时生效/结束；结束只ACTIVE→ENDED，写前锁Member。
- transfer是单事务唯一写编排，不拆成end()+create()。
  源组织不查存在/ACTIVE（用于迁出无效组织），源=目标400；P2002整体回滚。
  组织成员options复用MembersService投影；expand缺省不展开，静态路由先于:id。
  conflicts只诊断多ACTIVE PRIMARY、悬空队员、悬空组织、停用组织四类。

## 入队身份锁

归属变更在 runMemberLinearizedTransaction 内执行。需要校验入队身份时先锁 member 键，再锁 Member 生命周期，避免和最终入队锁倒置。
live 入队申请期间，end 在读归属前检查；create/transfer 仅 PRIMARY 检查；update 显式带 membershipType 时检查。失败返回 28211。

## 审计

创建与结束分别为 membership.set 和 membership.end，viaPath 为 membership。
transfer 使用 membership.transfer，viaPath 为 membership-transfer，记录新旧归属和组织。
PATCH 不生成建、终事件。审计失败整笔回滚。权限投影只读取有效任期。
