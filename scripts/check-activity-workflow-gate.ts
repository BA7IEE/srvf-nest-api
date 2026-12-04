/**
 * 活动 v1.1 单一 cutover gate 的**结构判据实现**(合同 §16.2 的执行位)。
 *
 * 合同红线:「不能拆成多个可独立开启的开关让同一实例进入『新打卡＋旧结算』混合状态。
 * 子能力可以有 UI 灰度,但业务真相切换必须单轨。」
 *
 * **光有一个布尔变量不构成执行位** —— 必须能证明三项受控面读的是同一个值、且没有写路径绕开它。
 * 本模块就是那个证明;断言与正对照在 activity-workflow-gate.criteria.spec.ts。
 *
 * 判据放在 `src/**` 的 spec 里而不是 `scripts/`,有两个理由:
 *   1. `scripts/**` 属执法层红区,新增守卫要维护者授权 + CI 环境审批;
 *   2. 更重要的是**接线**:unit 配置按 `src/.*\.spec\.ts` 自动收集,判据天然进
 *      `pnpm test` / `agent:check:quick` / CI。本仓栽过「命令写在 package.json 却没接 CI ⇒
 *      闸红了没人消费 = 没有执法」的账,这里不再造第二条需要单独接线的路。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import * as ts from 'typescript';

// ⚠️ 本文件从 `src/common/activity-workflow/` 搬进 `scripts/` 时,这里的层级从三级变一级。
export const REPO_ROOT = join(__dirname, '..');
const SRC = join(REPO_ROOT, 'src');

export const CONFIG_DEF_FILE = 'src/config/app.config.ts';
export const GATE_FILE = 'src/common/activity-workflow/activity-workflow.gate.ts';
/**
 * C1 的豁免名单 —— **当前为空,且这是结构性结论,不是「暂时没人要豁免」**。
 *
 * 历史:判据正文原先住在 `src/common/activity-workflow/activity-workflow-gate.criteria.ts`,
 * 而判据按构造必须**指名它所禁止的东西**,否则无从检查 ⇒ 当时必须自我豁免。
 * 该文件已于 #1165 删除、判据搬进 `scripts/`,而 `collectProdFiles()` 只走 `SRC`
 * ⇒ 判据自身**永远不在扫描面内**,豁免失去存在理由。
 *
 * ⚠️ 那条豁免在文件被删后**继续挂了下来,指着一个不存在的路径**:
 * `includes(r)` 永远不匹配 ⇒ **不报错、不改判定、也没有任何机器发现它烂了**。
 * 「豁免名单静默腐烂」是一类缺陷而不是一次疏忽 —— 故补了自证,见 `exemptionRot()`。
 */
const C1_EXEMPT: readonly string[] = [];

/**
 * 自证:豁免名单里每一条都必须**真的存在**。
 *
 * 判据每次运行先自证再报数 —— 豁免指着不存在的文件时,它既不生效也不报错,
 * 只会让人以为「这里已经豁免过了」。让它直接判红,腐烂就无处藏。
 */
export function exemptionRot(exempt: readonly string[] = C1_EXEMPT): string[] {
  return exempt.filter((p) => !existsSync(join(REPO_ROOT, p)));
}

/** 结算真相链 —— 合同点名「新打卡＋旧结算」的两端都在这里。 */
export const V11_DELEGATES = [
  'attendancePunchEvent',
  'evidenceSeal',
  'participantServiceSegmentRevision',
  'attendanceSettlementRun',
  'attendanceSettlementVersion',
  'settlementReviewAction',
  'participantSettlementResultRevision',
  'ledgerPostingBatch',
  'participationLedgerEntry',
  'ledgerEntryReversalClaim',
  'attendanceCorrectionRequest',
  'activitySettlementClosureRevision',
] as const;

/** Prisma members removed by attendance retirement. */
export const LEGACY_DELEGATES = ['activityCheckIn', 'attendanceSheet', 'attendanceRecord'] as const;

const WRITE_METHODS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'upsert',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
]);

export const V11_ASSERT = 'assertV11WriteAllowed';
export const LEGACY_ASSERT = 'assertLegacyWriteAllowed';
export const CONVERSION_ASSERT = 'assertLegacyLedgerConversionAllowed';
export const READ_SOURCE = 'participationReadSource';

/** C4 保留旧 calculator 反向约束；team-join 的只读例外在裁判内单独限制。 */
/**
 * 已登记的 jest 测试根。**每加一个 jest 配置就是加一个测试根**,必须在这里登记并写清
 * 该根的闸位姿态 —— C6 用它比对真实目录,漏登即红。
 */
export const DECLARED_TEST_CONFIGS: Record<string, string> = {
  // 单元:不起 Nest、不连库 ⇒ 不经判闸位,无需姿态声明。
  'jest-unit.config.ts': 'unit —— 不起 Nest,无闸位姿态',
  // 契约快照:只比 OpenAPI 形状,不驱动写路径。
  'jest-contract.config.ts': 'contract —— 只比契约形状,不驱动写路径',
  // e2e:27 个走结算真相链的 spec 已逐个声明闸开;其余跑默认(闸关)。
  // ⚠️ 2026-08-21 实测订正:这里原写「22 个」,而实际早已是 26 个(第六轮评审 B-01
  //    新增读面一致性 spec 后为 27)—— 这串数字**没有机器闸盯着**,是散文,会过期。
  //    真值随时可查:`grep -rl "ACTIVITY_V11_WORKFLOW_ENABLED = 'true'" test/e2e/*.ts | wc -l`。
  'jest-e2e.config.ts': 'e2e —— 27 个 spec 声明闸开,其余默认闸关',
  // 旅程金五条:独立 project,被 e2e 配置的 testPathIgnorePatterns **显式排除**
  // ⇒ 必须单独跑、单独复核。其中「考勤修正全链」走结算真相链,已声明闸开;另 4 条默认闸关。
  'jest-journeys.config.ts': 'journeys —— 考勤修正全链声明闸开,另 4 条默认闸关',
  'jest-r5-ci-authenticated.config.ts':
    '独立真实认证首发CI —— 四文件沿D13/E4显式闸开夹具,含小规模V3;不执行Native历史容量三例',
  'jest-r5-ci-authenticated-historical.config.ts':
    '显式历史容量入口 —— Native原用例保留闸开姿态,默认拒绝且不接首发required CI',
};

export const REVERSE_GATE_MARKERS = ['contribution-calculator'];

/** production-like 下空值即 fail-fast 的启动点(仓库内可见的两处)。 */
export const SMOKE_WORKFLOW_FILE = ['.github', 'workflows', 'docker-smoke.yml'].join('/');
export const ENV_EXAMPLE_FILE = '.env.example';

export type Finding = {
  criterion: 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8';
  detail: string;
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

function rel(f: string): string {
  return relative(REPO_ROOT, f).split('\\').join('/');
}

/**
 * 生产代码 = src 下排除 spec。判据只对生产代码执法 —— 测试里读配置、直插夹具都是正常的。
 * `overrides` 让正对照可以在**不落盘**的前提下把某个文件替换成变异版本,
 * 从而证明「判据真会红」,而不是只断言它当前是绿的。
 */
export function collectProdFiles(): string[] {
  return walk(SRC).filter((f) => !f.endsWith('.spec.ts'));
}

type MethodInfo = {
  name: string;
  isPublic: boolean;
  writesV11: boolean;
  callsV11Assert: boolean;
  /** 同文件内被本方法调用的其它方法(this.foo(...))。 */
  calls: Set<string>;
};

function analyzeFile(fileName: string, text: string): Map<string, MethodInfo> {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const methods = new Map<string, MethodInfo>();

  const visitClass = (cls: ts.ClassDeclaration): void => {
    for (const member of cls.members) {
      if (!ts.isMethodDeclaration(member) || member.name === undefined) continue;
      const name = member.name.getText(source);
      const mods = ts.getModifiers(member) ?? [];
      const isPublic = !mods.some(
        (m) => m.kind === ts.SyntaxKind.PrivateKeyword || m.kind === ts.SyntaxKind.ProtectedKeyword,
      );
      const info: MethodInfo = {
        name,
        isPublic,
        writesV11: false,
        callsV11Assert: false,
        calls: new Set(),
      };

      const scan = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const callee = node.expression;
          const fnName = callee.name.getText(source);
          // <anything>.<delegate>.<writeMethod>(...)
          if (WRITE_METHODS.has(fnName) && ts.isPropertyAccessExpression(callee.expression)) {
            const delegate = callee.expression.name.getText(source);
            if ((V11_DELEGATES as readonly string[]).includes(delegate)) info.writesV11 = true;
          }
          if (fnName === V11_ASSERT) info.callsV11Assert = true;
          // this.foo(...) —— 文件内调用图
          if (callee.expression.kind === ts.SyntaxKind.ThisKeyword) info.calls.add(fnName);
        }
        ts.forEachChild(node, scan);
      };
      if (member.body) ts.forEachChild(member.body, scan);
      methods.set(name, info);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) visitClass(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return methods;
}

/** Detect removed Prisma members and literal SQL dependencies in production source. */
function retiredAttendanceReferences(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const removed = new Set<string>([...LEGACY_DELEGATES, LEGACY_ASSERT, CONVERSION_ASSERT]);
  const findings: string[] = [];
  const visit = (node: ts.Node): void => {
    const name = ts.isPropertyAccessExpression(node)
      ? node.name.text
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression.text
        : undefined;
    const oldSql =
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      /\b(?:FROM|JOIN|INTO|UPDATE|TRUNCATE)\s+(?:(?:"public"|public)\.)?(?:"AttendanceSheet"|"AttendanceRecord"|"?activity_check_ins"?)(?=\W|$)/i.test(
        node.text,
      );
    if ((name !== undefined && removed.has(name)) || oldSql) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      findings.push(`${fileName}:${line + 1} 引用了退役考勤依赖(${name ?? 'SQL 表'})`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

function propagate(methods: Map<string, MethodInfo>): void {
  for (let i = 0; i <= methods.size; i += 1) {
    let changed = false;
    for (const info of methods.values()) {
      for (const callee of info.calls) {
        const target = methods.get(callee);
        if (target === undefined) continue;
        if (target.writesV11 && !info.writesV11) {
          info.writesV11 = true;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
}

export type Counts = {
  v11GatedEntries: number;
  v11Files: number;
  readFiles: number;
  /** C5:providers 里含受闸 service、因而必须 import 闸模块的模块数。 */
  gateDependentModules: number;
  /** C6:已登记的 jest 测试根数量。 */
  declaredTestRoots: number;
  /** C7:production-like 下空值即 fail-fast 的配置项数量。 */
  productionRequiredEnv: number;
  scannedProductionFiles: number;
};

/**
 * 跑全部四条判据。
 *
 * @param overrides 把 repo 相对路径映射成替换后的源码 —— 正对照专用。
 * @param declaredTestConfigs 覆盖 C6 的测试根清单 —— 正对照专用(真实目录不可变,只能从清单侧证伪)。
 */
export function runCriteria(
  overrides: Record<string, string> = {},
  declaredTestConfigs?: Record<string, string>,
): {
  findings: Finding[];
  counts: Counts;
} {
  const findings: Finding[] = [];
  const files = collectProdFiles();
  const readSource = (f: string): string => overrides[rel(f)] ?? readFileSync(f, 'utf8');

  // ── C0:先自证,再报数 ──
  // 豁免名单指着不存在的文件时,它既不生效也不报错(见 C1_EXEMPT 头注的实测)。
  // 不先验这一步,后面 C1 的「零命中」就分不清是「真的没人违规」还是「豁免早已烂掉」。
  for (const stale of exemptionRot()) {
    findings.push({
      criterion: 'C1',
      detail: `C1 豁免名单指向不存在的路径:${stale} —— 该豁免永远不匹配,既不生效也不报错。修法二选一:文件确已移除就把这条从 C1_EXEMPT 删掉;文件只是搬了家就把路径改对。`,
    });
  }

  // ── C1:单一真源 ──
  // 按 **AST 节点**判而不是裸文本:注释不是节点,故 biz-code 里「为什么这么设计」的说明
  // 不会误报;真正的读取(标识符 / 字符串字面量)一个也漏不掉。本仓栽过「结构断言 grep
  // 到了自己文件头的散文」,这里从判法上根除那一类假阳。
  for (const file of files) {
    const r = rel(file);
    if (r === CONFIG_DEF_FILE || r === GATE_FILE || C1_EXEMPT.includes(r)) continue;
    const source = ts.createSourceFile(r, readSource(file), ts.ScriptTarget.Latest, true);
    const hits = new Set<string>();
    const scanC1 = (node: ts.Node): void => {
      if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) {
        const t = ts.isIdentifier(node) ? node.text : node.text;
        if (t === 'ACTIVITY_V11_WORKFLOW_ENABLED' || t === 'activityV11Workflow') hits.add(t);
      }
      ts.forEachChild(node, scanC1);
    };
    ts.forEachChild(source, scanC1);
    for (const token of hits) {
      findings.push({
        criterion: 'C1',
        detail: `${r} 直接引用了 ${token} —— 闸位只允许由 ${GATE_FILE} 读取;各读各的配置正是合同 §16.2 禁止的「拆成多个开关」。`,
      });
    }
  }

  // ── C2:无漏网写路径 ──
  const counts: Counts = {
    v11GatedEntries: 0,
    v11Files: 0,
    readFiles: 0,
    gateDependentModules: 0,
    declaredTestRoots: 0,
    productionRequiredEnv: 0,
    scannedProductionFiles: files.length,
  };
  for (const file of files) {
    const r = rel(file);
    if (r === GATE_FILE) continue;
    const text = readSource(file);
    const touchesAny = V11_DELEGATES.some((d) => text.includes(`.${d}.`));
    if (!touchesAny) continue;

    const methods = analyzeFile(r, text);
    propagate(methods);

    for (const info of methods.values()) {
      if (!info.isPublic) continue;
      if (info.writesV11) {
        if (info.callsV11Assert) counts.v11GatedEntries += 1;
        else
          findings.push({
            criterion: 'C2',
            detail: `${r} 的公开入口 ${info.name}() 可达「结算真相链」写,却没有调 ${V11_ASSERT}() —— 闸关时这条写路径会绕过 cutover gate。`,
          });
      }
    }
  }

  // ── C3:三项受控面确实在闸上 ──
  for (const file of files) {
    if (rel(file) === GATE_FILE) continue;
    const text = readSource(file);
    if (text.includes(`${V11_ASSERT}(`)) counts.v11Files += 1;
    if (text.includes(`${READ_SOURCE}(`)) counts.readFiles += 1;
  }
  if (counts.v11GatedEntries === 0)
    findings.push({
      criterion: 'C2',
      detail: `没有任何受闸 v11 写入口 —— C2 这一面对当前实现是空扫(判据没扫到东西)。`,
    });
  if (counts.v11Files === 0)
    findings.push({
      criterion: 'C3',
      detail: `没有任何生产代码调用 ${V11_ASSERT}() —— 新写路径这一项没有接上闸。`,
    });
  if (counts.readFiles === 0)
    findings.push({
      criterion: 'C3',
      detail: `没有任何生产代码调用 ${READ_SOURCE}() —— 统计读面这一项没有接上闸。`,
    });

  // ── C5:受闸 service 所在模块必须能注入到闸 ──
  //
  // 🔴 这条守的是一整类**单测抓不到**的缺陷:漏 import 时所有 unit spec 照样全绿,
  //    只有真正起 Nest 的地方才会在 `createApplicationContext` 处炸。本仓实测踩到:
  //    两个 worker 进程各建独立 application context,`ActivityBatchWorkerModule` 的
  //    providers 里有账本 prepare / commit,却没 import 闸模块 ⇒ 整个 worker 起不来。
  //
  // 受闸 service 的清单**不硬编码**,而是从「谁调了闸」现场推出来 —— 将来给新 service
  // 接闸,它自动进入本条判据的看守范围,不需要有人记得来改清单。
  const gateDependentClasses = new Set<string>();
  for (const file of files) {
    const r = rel(file);
    if (r === GATE_FILE) continue;
    const text = readSource(file);
    if (!text.includes(`${V11_ASSERT}(`) && !text.includes(`${READ_SOURCE}(`)) continue;
    const src = ts.createSourceFile(r, text, ts.ScriptTarget.Latest, true);
    const collect = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node) && node.name !== undefined)
        gateDependentClasses.add(node.name.text);
      ts.forEachChild(node, collect);
    };
    ts.forEachChild(src, collect);
  }

  for (const file of files) {
    const r = rel(file);
    if (!r.endsWith('.module.ts')) continue;
    const text = readSource(file);
    const src = ts.createSourceFile(r, text, ts.ScriptTarget.Latest, true);

    // 只看 @Module({ providers: [...] }) 里出现的标识符 —— 注释里提一嘴不算(app.module 就是这种)。
    const provided = new Set<string>();
    const scanModule = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText(src) === 'providers') {
        const ids = (n: ts.Node): void => {
          if (ts.isIdentifier(n)) provided.add(n.text);
          ts.forEachChild(n, ids);
        };
        ts.forEachChild(node.initializer, ids);
      }
      ts.forEachChild(node, scanModule);
    };
    ts.forEachChild(src, scanModule);

    const needsGate = [...provided].filter((n) => gateDependentClasses.has(n));
    if (needsGate.length === 0) continue;
    counts.gateDependentModules += 1;
    if (!text.includes('ActivityWorkflowModule')) {
      findings.push({
        criterion: 'C5',
        detail: `${r} 的 providers 含受闸 service(${needsGate.sort().join(', ')}),却没有 import ActivityWorkflowModule —— 该模块建出的注入图起不来(单测不会红,只有真起 Nest 才炸)。`,
      });
    }
  }

  // ── C4:旧 calculator 不接闸；team-join 只允许统一读源，不控制写闸或另选配置 ──
  for (const file of files) {
    const r = rel(file);
    const reverse = REVERSE_GATE_MARKERS.some((g) => r.includes(g));
    const readonlyTeamJoin = r.includes('team-join');
    if (!reverse && !readonlyTeamJoin) continue;
    const text = readSource(file);
    const forbidden = [
      V11_ASSERT,
      LEGACY_ASSERT,
      CONVERSION_ASSERT,
      'isV11Enabled',
      'isReadonlyMaintenance',
    ];
    if (reverse) forbidden.push(READ_SOURCE, 'ActivityWorkflowGate');
    for (const token of forbidden) {
      if (text.includes(token)) {
        findings.push({
          criterion: 'C4',
          detail: `${r} 引用了禁止的闸操作(${token})—— team-join 仅允许 participationReadSource 选源，旧 calculator 保持独立；不得在这些读者中操作写闸或另选开关。`,
        });
      }
    }
  }

  // ── C6:测试根清单 —— 防「整个目录从没被扫到」 ──
  //
  // 🔴 这条是**事故倒逼**加的,而且事故是 CI 撞出来的、判据没抓到:
  //    闸位落地后我按「跑一遍看谁红」来定哪些 spec 需要声明闸开侧,
  //    但扫描面只覆盖了 `test/e2e/` —— 而 `jest-e2e.config.ts` 的 testPathIgnorePatterns
  //    **显式排除** `test/journeys/`,它是独立 jest project(`pnpm test:journeys`)。
  //    于是金五条③那条走结算真相链的旅程整个没被考虑,直到 CI 红。
  //
  // C1–C5 全在 `src/**` 上判,**结构上看不见测试目录** —— 那是它们的盲区,不是疏忽。
  // 本条把「有没有哪个测试根没被纳入闸位姿态复核」变成静态可判:
  // 新增任何 jest 配置(= 新增一个测试根)都会红,逼加的人回答「这个根要不要声明闸位姿态」。
  //
  // 注意它守的是**清单完整性**,不是「每个 spec 姿态正确」—— 后者只有真跑才知道
  // (翻转对照:把声明设成相反值重跑,看是不是真因 20153 而红)。
  const actualConfigs = readdirSync(join(REPO_ROOT, 'test')).filter(
    (f) => f.startsWith('jest-') && f.endsWith('.config.ts'),
  );
  const declaredConfigs = declaredTestConfigs ?? DECLARED_TEST_CONFIGS;
  counts.declaredTestRoots = Object.keys(declaredConfigs).length;
  for (const cfg of actualConfigs) {
    if (!(cfg in declaredConfigs)) {
      findings.push({
        criterion: 'C6',
        detail: `test/${cfg} 是一个未登记的测试根 —— 闸位姿态复核从没覆盖过它。请跑一遍该 project 确认哪些 spec 需要声明闸开侧,再登记进 DECLARED_TEST_CONFIGS。(本仓栽过:test/journeys/ 被 e2e 配置显式排除,整条走结算真相链的旅程直到 CI 才红。)`,
      });
    }
  }
  for (const declared of Object.keys(declaredConfigs)) {
    if (!actualConfigs.includes(declared)) {
      findings.push({
        criterion: 'C6',
        detail: `test/${declared} 已登记但不存在 —— 清单与真源脱节,请更新 DECLARED_TEST_CONFIGS。`,
      });
    }
  }

  // ── C7:production-like 启动点必须显式设置每一个 fail-fast 配置项 ──
  //
  // 🔴 又一次**判据定义域之外**的缺口(与 C6 同源,两次都是 CI 撞出来的):
  //    本刀的配置项照 P3 范式在 production / smoke 下**空值抛错拒启**(这是对的),
  //    但 smoke workflow 一处也没设它 ⇒ 容器起不来,报的还是「App not ready after 60s」
  //    —— **完全不提是哪个 env 缺了**。(本仓教训:闸的失败消息说错方向比不说更费人。)
  //
  // 必填清单**从 app.config.ts 反推**,不手写:凡是被 `isProductionLike(env)` 或
  // `env === 'production'` 守着的 `throw`,其消息里点名的 env 变量即为必填;
  // 再与 `process.env.X` 实读取交集,滤掉消息里的枚举值之类的假 token(如 JIT / STRICT)。
  //
  // ⚠️ 覆盖边界要说准,别夸大:本条只能守**仓库内**的 production-like 启动点 ——
  //    smoke workflow 的 `docker run`,以及字段权威源 `.env.example`
  //    (deployment.md 明确:生产用一份**不入仓、逐项审核**的 env-file)。
  //    **真实生产启动在维护者自己的环境里,判据结构上看不见。**
  const configText = readSource(join(SRC, 'config', 'app.config.ts'));
  const configAst = ts.createSourceFile(CONFIG_DEF_FILE, configText, ts.ScriptTarget.Latest, true);
  const thrownTokens = new Set<string>();
  const collectRequired = (node: ts.Node): void => {
    if (ts.isIfStatement(node)) {
      const cond = node.expression.getText(configAst);
      if (cond.includes('isProductionLike(') || cond.includes("env === 'production'")) {
        const scan = (n: ts.Node): void => {
          if (ts.isThrowStatement(n))
            for (const m of n.getText(configAst).matchAll(/[A-Z][A-Z0-9_]{4,}/g))
              thrownTokens.add(m[0]);
          ts.forEachChild(n, scan);
        };
        scan(node.thenStatement);
      }
    }
    ts.forEachChild(node, collectRequired);
  };
  ts.forEachChild(configAst, collectRequired);
  const requiredEnv = [...thrownTokens]
    .filter((t) => configText.includes(`process.env.${t}`))
    .sort();
  counts.productionRequiredEnv = requiredEnv.length;

  const smokeText =
    overrides[SMOKE_WORKFLOW_FILE] ?? readFileSync(join(REPO_ROOT, SMOKE_WORKFLOW_FILE), 'utf8');
  const envExampleText =
    overrides[ENV_EXAMPLE_FILE] ?? readFileSync(join(REPO_ROOT, ENV_EXAMPLE_FILE), 'utf8');
  // production-like 启动块数 = `APP_ENV=production` 注入次数;每个必填项都要在每块里设。
  const startupBlocks = (smokeText.match(/-e APP_ENV=production/g) ?? []).length;

  for (const name of requiredEnv) {
    const inSmoke = (smokeText.match(new RegExp(`-e ${name}=`, 'g')) ?? []).length;
    if (startupBlocks > 0 && inSmoke < startupBlocks) {
      findings.push({
        criterion: 'C7',
        detail: `${name} 在 production-like 下空值即拒启,但 ${SMOKE_WORKFLOW_FILE} 的 ${startupBlocks} 个启动块里只设了 ${inSmoke} 处 —— 容器会起不来,且报错只说「App not ready」不点名是谁缺了。`,
      });
    }
    if (!new RegExp(`^${name}=`, 'm').test(envExampleText)) {
      findings.push({
        criterion: 'C7',
        detail: `${name} 在 production-like 下空值即拒启,却不在 ${ENV_EXAMPLE_FILE} 里 —— 而 deployment.md 明确以它为字段权威源,维护者照它做生产 env-file 会漏掉这一项、容器起不来。`,
      });
    }
  }

  // ── C7-b:测试里**自己组装 production-like 配置**的地方,同样要设满必填项 ──
  //
  // 第三次现形(前两次:测试根、运行时 env)。`insurance-config-fail-fast` 为了验
  // 「production 下空值拒启」会自建一份 production 环境;新增一个必填项后,
  // 它**先撞上新项**才走到自己要断言的那一项 —— 断言指向的错都变了。
  //
  // 组装点**靠发现而不是硬编码**:凡 `test/**` 里把 APP_ENV 赋成 production / smoke 的文件
  // 都算。将来再冒出第 2 个这样的 spec,本条自动把它纳入看守,不需要有人记得来改清单。
  // 判定按「本文件设了」∪「.env.test 提供了」—— 后者是测试进程的既有底座。
  const envTestText = overrides['.env.test'] ?? readFileSync(join(REPO_ROOT, '.env.test'), 'utf8');
  const assemblers: string[] = [];
  const scanTestDir = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) scanTestDir(full);
      else if (full.endsWith('.ts')) {
        const rel_ = rel(full);
        const text = overrides[rel_] ?? readFileSync(full, 'utf8');
        if (/process\.env\.APP_ENV\s*=\s*'(production|smoke)'/.test(text)) assemblers.push(rel_);
      }
    }
  };
  scanTestDir(join(REPO_ROOT, 'test'));

  for (const assembler of assemblers) {
    const text = overrides[assembler] ?? readFileSync(join(REPO_ROOT, assembler), 'utf8');
    for (const name of requiredEnv) {
      const setHere = new RegExp(`process\\.env\\.${name}\\s*=`).test(text);
      const fromEnvTest = new RegExp(`^${name}=`, 'm').test(envTestText);
      if (!setHere && !fromEnvTest) {
        findings.push({
          criterion: 'C7',
          detail: `${assembler} 自建 production-like 配置,但既没设 ${name}、.env.test 也没提供 —— 装配会**先**因这一项抛错,该 spec 原本要断言的那个错根本走不到(断言指向的错被顶替)。`,
        });
      }
    }
  }

  // C8 forbids former read/write dependencies even inside helpers or gated methods.
  for (const file of files) {
    for (const detail of retiredAttendanceReferences(rel(file), readSource(file))) {
      findings.push({ criterion: 'C8', detail });
    }
  }

  return { findings, counts };
}

// ============================================================================
// 供薄运行器使用的读取与变异构造
//
// 这些原先写在 `activity-workflow-gate.criteria.spec.ts` 里 —— 而 spec 不在
// selfGuard,任何 PR 都能顺手改松。搬进来后 spec 只拿结果,自己不再具备
// 「读文件 / 写正则 / 造 overrides」的能力。
// ============================================================================

/** 按仓库相对路径读源码。spec 侧唯一被允许的读取入口。 */
export function readSource(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

/** 一次内存变异的结果。`changed` 为 false 说明变异没落在目标行上 ⇒ 是空变异。 */
export interface WorkflowMutationControl {
  changed: boolean;
  findings: Finding[];
}

/** Remove remaining references to the canonical read-source API. */
export function controlAllReadFacesDetached(): WorkflowMutationControl {
  let changed = true;
  const overrides: Record<string, string> = {};
  for (const target of [
    'src/modules/team-join/team-join-applications.app.service.ts',
    'src/modules/activities/contribution-milestone-recorder.ts',
  ]) {
    const original = readSource(target);
    const next = original
      .split(`this.activityWorkflowGate.${READ_SOURCE}()`)
      .join("('approved-attendance' as const)")
      .split(`activityWorkflowGate.${READ_SOURCE}()`)
      .join("('approved-attendance' as const)")
      .split(`this.gate.${READ_SOURCE}()`)
      .join("('approved-attendance' as const)");
    if (next === original) changed = false;
    overrides[target] = next;
  }
  return { changed, findings: runCriteria(overrides).findings };
}

/** `.env.example` 里被注释掉的那个必填项 —— C7 字段权威源侧的正对照。 */
export const ENV_EXAMPLE_REQUIRED_SAMPLE = 'WECOM_ENCRYPTION_KEY';

/**
 * C7 正对照(字段权威源侧):从 `.env.example` 里删掉一个必填项 ⇒ C7 必红。
 *
 * deployment.md 明确以 `.env.example` 为字段权威源:维护者照它做生产 env-file。
 * 漏一项 ⇒ 生产容器起不来。这一侧与 smoke 侧共用同一份「必填清单」,
 * 任一侧红都证明清单是从 app.config.ts 真反推出来的,不是手写死的。
 */
export function controlEnvExampleMissingRequired(): WorkflowMutationControl {
  const original = readSource(ENV_EXAMPLE_FILE);
  const next = original.replace(
    new RegExp(`^${ENV_EXAMPLE_REQUIRED_SAMPLE}=`, 'm'),
    `#${ENV_EXAMPLE_REQUIRED_SAMPLE}=`,
  );
  return {
    changed: next !== original,
    findings: runCriteria({ [ENV_EXAMPLE_FILE]: next }).findings,
  };
}
export const MIN_SCANNED_PRODUCTION_FILES = 100;
