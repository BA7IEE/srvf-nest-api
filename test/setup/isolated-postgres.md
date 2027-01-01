# 本机一次性 PostgreSQL 16 验证

本机测试必须使用获准的独占副本和全新专库。缺少实例 ID 时停止。GitHub Actions 的 Linux 作业沿用原 Compose 服务和 CI 专用角色夹具，本机不能设置 CI 标志借用该路径。本机不运行全量 E2E。

## 先看计划

- 四个 `db:test:*` 命令使用项目已锁定的 ts-node 和 CommonJS，不启动 tsx 管道。仅查看计划可运行 `pnpm -s db:test:isolated --plan`，不读连接模板、不连接引擎。
- 先用 `SRVF_TEST_RUN_PLAN_ONLY=1 pnpm test:e2e --runInBand --runTestsByPath test/e2e/scratch-database-isolation.e2e-spec.ts` 查看模板和 worker 派生名。只预览时按设计非零退出。暂存库须单独核准，例如该套件另需同一模板的 `_w98`，不能拿别的检出的库名替换。
- 实跑前把已批准的精确库名用英文逗号连接成 `SRVF_TEST_RUN_SCOPE`，从启动到退出保持原值。未获准时停在计划阶段。使用合成的 `.env.test`，不继承外部数据库连接、代理、其他 Docker 和 PG 配置。不要在配置文件中写入实例选择、CI 或测试范围。

## 专库的生命周期

1. 独占期间将 `DOCKER_HOST` 固定到已确认属于本机的 Unix 套接字。仅接受系统 Docker、Docker Desktop 和 OrbStack 的标准本机路径，检查实际路径、所有者及设备和节点编号。不得使用转发套接字或切换上下文。使用 `SRVF_TEST_DOCKER_CLI` 指定已核实的 Docker 可执行文件绝对路径。按登录用户的系统账户目录定位套接字。OrbStack 使用 `/usr/local/bin/docker` 或其固定指向的 `/Applications/OrbStack.app/Contents/MacOS/xbin/docker`，两段链接必须依次指向该入口和同目录的 `docker-tools`。核实应用和真件的签名、所有者及权限后，始终按已选的 `docker` 名称调用，禁止直接执行 `docker-tools`。默认套接字须指向登录用户的 `.orbstack/run/docker.sock`。另建本批独占的 `HOME` 和空的 `HOME/.docker`，均为本人所有、权限 0700 的真实目录。各阶段固定同一组路径。Docker 只接收该私有 HOME、固定系统 PATH 和显式配置目录，创建时另传合成口令。禁止继承 `DOCKER_CONFIG`。
2. 仅在授权窗口执行 `pnpm -s db:test:isolated --start`。使用本机已有的 `postgres:16-alpine`，不拉取镜像。新建带标签的内部网络、独立容器、匿名空卷和唯一随机回环端口。核对镜像 ID、挂载、网络独占、PG16 就绪及空实例，成功后以独占写入方式在本副本的 `tmp/isolated-postgres.json` 留下不含口令的回执。把标准输出的完整容器 ID 设为 `SRVF_TEST_PG_ID`。若内部网络不能映射回环，停止，不改为默认网络。
3. `pnpm db:test:init`、Jest 全局准备和显式重置都先比对回环连接与容器内的集群标识。仅新建模板能在事务内创建迁移 155 所需的五个不可登录角色、两条成员关系和两项连接授权。重入只核对属性和关系。部分存在、额外成员、口令、登录权限或身份漂移都拒绝，不能修补后继续。初始化不执行迁移。重置须单独获准。
4. 定向运行已核准的套件，先核对模板、worker、具名暂存库和本地存储范围。原文冻结的两套 E4 测试使用 Jest 进程适配器转交原 psql 参数，仍启动真实子进程。默认收录的离线证据回归要求真实 Git 检出和单工 worker 1。独立克隆的模板为 `app_test`，worker 为 `app_test_w1`。linked worktree 按实际路径派生。子 Jest 继承整个专库范围，证据只绑定当前 worker。子、孙加载器使用锁定的 ts-node。无 Git 副本不适用，禁止伪造元数据。不得设置专门启用 E4、w98 验证或保留安装的开关。普通回收不终止其他连接，独立环境禁用共享库 prune。
5. 启动失败先保留现场并报告无法确认的阶段。仅当空实例身份全部核实、回执写入失败且无争用时，重核原容器、集群、专网、卷、连接和执行者，正常停止，确认零退出后普通删除本容器及匿名卷，最后再核空并删除本专网。禁止强停、强删。任何环节无法证明归属、超时或出现争用，都保留剩余资源并上报。已启动实例、回执和测试失败证据由本批负责人保留，按单独授权处理，不按名称猜测或执行全局清理。

连接模板不接受 `application_name` 或 `options`。只有通过专库检查的当前 worker 在对应 Jest 套件内可以从原地址派生固定格式的连接标记。组织并发套件只加本例标记，来源复用迁移套件还须精确附带 `-c jit=off`。后者含主动终止服务端会话的探针，禁止主动断连时不能运行该套件。

暂存库互斥测试只把 psql 按脚本错误退出且唯一错误码为 `55006` 的普通 DROP 视为占用拒绝。断链、超时、身份不明或迟回均停止后续写入。持锁客户端处理完最后一条只读查询后自然退出，核对原进程正常退出、原会话和锁都消失后才允许下一次操作。禁止用信号或终止服务端连接模拟掉线。

## 复验边界

无库检查可用 `pnpm test --runInBand --runTestsByPath test/setup/test-run-scope.spec.ts src/database/r5-ci-install-fixture.spec.ts`。其中模拟检查覆盖端点、拓扑和失败回收，SQL 文本检查只核对定义。实库验收需另行授权，在新卷上验证初始化两次、完整迁移、C3-1 升级后恢复、本机 worker 清理和 w98 互斥。用独立合成实例核对角色缺项或属性不符时原样拒绝，切换端口、容器 ID、套接字或缩小范围时不得执行写操作。
