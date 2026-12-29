import { verifyWorktrees } from '../scripts/verify-worktrees';

const roots: [string, string, string] = ['/api', '/app', '/admin'];
const pair = ['a', 'b', 'c'].map((id) => id.repeat(40)).join('/');

function fixture() {
  const heads = new Map(roots.map((root, i) => [root, pair.split('/')[i]]));
  const changes = new Map<string, string>();
  const git = (root: string, ...args: string[]) => {
    if (args[0] === 'status') return changes.get(root) ?? '';
    if (args.includes('--show-toplevel')) return root;
    return heads.get(root) ?? '';
  };
  return { git, heads, changes };
}

describe('三仓提交核对', () => {
  it('按 API、队员端、后台的顺序输出，可按原记录再次核对', () => {
    const { git } = fixture();
    const report = jest.fn();
    expect(verifyWorktrees(roots, undefined, git, report)).toBe(pair);
    expect(verifyWorktrees(roots, pair, git, report)).toBe(pair);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith(roots);
  });

  it.each(roots)('%s 换版后拒绝旧记录', (root) => {
    const { git, heads } = fixture();
    heads.set(root, 'd'.repeat(40));
    const report = jest.fn();
    expect(() => verifyWorktrees(roots, pair, git, report)).toThrow('原记录不符');
    expect(report).not.toHaveBeenCalled();
  });

  it.each([' M changed', 'A  staged', '?? new', 'UU conflict'])(
    '保留并拒绝未提交的改动 %s',
    (status) => {
      const { git, changes } = fixture();
      changes.set('/app', status);
      expect(() => verifyWorktrees(roots, pair, git, jest.fn())).toThrow('SRVFApp 有未提交');
      expect(changes.get('/app')).toBe(status);
    },
  );

  it('拒绝重复目录和仓库子目录', () => {
    const { git } = fixture();
    expect(() => verifyWorktrees(['/api', '/app', '/app'], pair, git, jest.fn())).toThrow('独立');
    expect(() => verifyWorktrees(roots, pair, () => '/other', jest.fn())).toThrow('根目录');
  });

  it('不把契约校验失败当成版本通过', () => {
    const { git } = fixture();
    const fail = () => {
      throw new Error('CONTRACT_DRIFT');
    };
    expect(() => verifyWorktrees(roots, pair, git, fail)).toThrow('CONTRACT_DRIFT');
  });

  it('检查中途换提交或开始编辑，原组合都失效', () => {
    const { git, heads, changes } = fixture();
    expect(() =>
      verifyWorktrees(roots, pair, git, () => heads.set('/admin', 'd'.repeat(40))),
    ).toThrow('期间');
    heads.set('/admin', 'c'.repeat(40));
    expect(() => verifyWorktrees(roots, pair, git, () => changes.set('/api', '?? new'))).toThrow(
      'API 有未提交',
    );
  });
});
