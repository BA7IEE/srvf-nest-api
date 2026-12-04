import { relative } from 'node:path';

import * as ts from 'typescript';

import {
  REPO_ROOT,
  collectProdFiles,
  readSource,
} from '../../../scripts/check-activity-workflow-gate';
import { parseActivityWorkflowReadonly } from '../../config/app.config';
import type { AppConfig } from '../../config/app.config';
import { BizCode } from '../exceptions/biz-code.constant';
import { BizException } from '../exceptions/biz.exception';
import { ActivityWorkflowGate } from './activity-workflow.gate';

const GATE_FILE = 'src/common/activity-workflow/activity-workflow.gate.ts';
const CONFIG_FILE = 'src/config/app.config.ts';

/** 只读位在生产代码里**允许**出现的地方 —— 与 C1 对 `activityV11Workflow` 的口径同形。 */
const READONLY_TOKEN_ALLOWLIST: readonly string[] = [CONFIG_FILE, GATE_FILE];

/** 被看守的两个标识符。`ACTIVITY_WORKFLOW_READONLY_MAINTENANCE`(错误码名)是**另一个**标识符,精确相等故不误收。 */
const READONLY_TOKENS: readonly string[] = ['ACTIVITY_WORKFLOW_READONLY', 'readonlyMaintenance'];

function gate(enabled: boolean, readonlyMaintenance: boolean): ActivityWorkflowGate {
  return new ActivityWorkflowGate({
    activityV11Workflow: { enabled, readonlyMaintenance },
  } as AppConfig);
}

/** 跑一次 assert,返回 `null`(放行)或它抛出的业务码。非 BizException 一律原样抛出去 —— 500 不是「被拒」。 */
describe('ActivityWorkflowGate after attendance retirement', () => {
  it.each([
    [true, false, null],
    [false, false, BizCode.ACTIVITY_V11_WORKFLOW_NOT_ENABLED.code],
    [true, true, BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE.code],
    [false, true, BizCode.ACTIVITY_WORKFLOW_READONLY_MAINTENANCE.code],
  ])('checks modern writes with enabled=%s and readonly=%s', (enabled, readonly, code) => {
    const workflow = gate(enabled, readonly);
    if (code === null) {
      expect(() => workflow.assertV11WriteAllowed()).not.toThrow();
    } else {
      try {
        workflow.assertV11WriteAllowed();
        throw new Error('expected modern write to be denied');
      } catch (error) {
        expect(error).toBeInstanceOf(BizException);
        expect((error as BizException).biz.code).toBe(code);
      }
    }
    expect(workflow.participationReadSource()).toBe('committed-ledger');
  });

  it('只读位的两个标识符在生产代码里只出现在 app.config.ts 与闸文件(集合相等,不是子集)', () => {
    const files = collectProdFiles();
    // 非空自证:扫描面塌了会让「零违规」变成空绿。
    expect(files.length).toBeGreaterThan(100);

    const hits = new Set<string>();
    for (const file of files) {
      const rel = relative(REPO_ROOT, file).split('\\').join('/');
      const src = ts.createSourceFile(rel, readSource(rel), ts.ScriptTarget.Latest, true);
      const scan = (node: ts.Node): void => {
        if (
          (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
          READONLY_TOKENS.includes(node.text)
        ) {
          hits.add(rel);
        }
        ts.forEachChild(node, scan);
      };
      ts.forEachChild(src, scan);
    }
    expect([...hits].sort()).toEqual([...READONLY_TOKEN_ALLOWLIST].sort());
  });

  // ════════════════════════════════════════════════════════════════════════
  // 六、配置解析:严格取值 + **刻意不 fail-fast** 的那条设计决定
  // ════════════════════════════════════════════════════════════════════════

  it('未设置 ⇒ false(不在维护态)', () => {
    expect(parseActivityWorkflowReadonly(undefined)).toBe(false);
  });

  it('空串 / 纯空白 ⇒ false', () => {
    expect(parseActivityWorkflowReadonly('')).toBe(false);
    expect(parseActivityWorkflowReadonly('   ')).toBe(false);
  });

  it("'true' ⇒ true", () => {
    expect(parseActivityWorkflowReadonly('true')).toBe(true);
  });

  it("'false' ⇒ false", () => {
    expect(parseActivityWorkflowReadonly('false')).toBe(false);
  });

  it('🔴 打错字一律抛错拒启 —— 「被当成 false 静默放行写入」是只读态最不能有的失败方向', () => {
    for (const raw of ['ture', 'TRUE', 'True', '1', 'yes', 'on']) {
      expect(() => parseActivityWorkflowReadonly(raw)).toThrow(/ACTIVITY_WORKFLOW_READONLY/);
    }
  });

  it('🔴 production 下未设置**不**拒启 —— 这是刻意的设计决定,不是漏写(理由见 app.config.ts 头注)', () => {
    // 本项没有 env 参数,故「production 下的行为」= 与其它环境完全一致。
    // 这条断言的意义是:哪天有人把它改成 production 必填,这里必须当场红,
    // 逼他连同 .github/workflows/docker-smoke.yml(红区,C7 会要求)一起改。
    expect(parseActivityWorkflowReadonly.length).toBe(1);
    expect(parseActivityWorkflowReadonly(undefined)).toBe(false);
  });
});
