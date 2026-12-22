import type { BizCodeEntry } from './biz-code.constant';

// 构造参数类型锁死为 BizCodeEntry,禁止裸数字 / 字符串 / 临时对象。
// 详见 docs/reference/response-pagination-errors.md §5。
export class BizException extends Error {
  constructor(public readonly biz: BizCodeEntry) {
    super(biz.message);
    this.name = 'BizException';
  }
}

/** Preserve the first business status and the standard null error payload.
 * Only 1-based input positions and allowlisted reasons, never names or user text. */
export class BatchItemException extends BizException {
  constructor(readonly failures: readonly { index: number; biz: BizCodeEntry }[]) {
    super(failures[0].biz);
  }

  get summary(): string {
    return (
      '整批未保存。' +
      this.failures.map(({ index, biz }) => `第${index + 1}项：${biz.message}`).join('；')
    );
  }
}
