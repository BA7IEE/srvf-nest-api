# 同步活动发布审核职务策略

新装使用常规种子。已有安装由获授权的维护者在选定环境中核实目标数据库、四个在用职务、独立发布审核角色与原只读投影。先在隔离库验证，正式库另行安排。本次 PR 不执行正式库变更。

| 职务 | 代码 | 新增角色 | 范围 |
| --- | --- | --- | --- |
| 队长 | team-leader | activity-publish-reviewer | TREE |
| 副队长 | vice-captain | activity-publish-reviewer | TREE |
| 部长 | dept-leader | activity-publish-reviewer | TREE |
| 副部长 | dept-deputy | activity-publish-reviewer | TREE |

从已安装依赖并生成 Prisma 客户端的后端目录运行以下命令。运行环境必须已安全注入目标库的 `DATABASE_URL`，不要把连接串写在命令行或日志中。

```sh
pnpm exec tsx scripts/sync-publish-review-policies.ts --apply
```

该命令仅在同一事务中补齐缺失的四条职务策略。重复运行不新增记录。角色权限、只读投影、副职映射及目标策略范围必须符合种子定义。遇到缺失、停用、软删除、条件或范围冲突时回滚，先核实异常配置，脚本不会自动恢复停用策略或改动人员绑定。并发序列化失败时先查当前状态再重试。

复验时分别用队级和部门级在任人员查看待审核活动。队级覆盖本队及下属组织，部门级覆盖本部门及下属组织，兄弟部门不可越权。提交人不能自审。手工绑定仍独立生效。记录运行前已存在的策略，若需回退，仅由维护者按原记录停用此次新增的映射，保留原有绑定和只读角色。
