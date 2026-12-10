import { BizCode } from '../../common/exceptions/biz-code.constant';
import {
  ACTIVITY_MARKDOWN_BODY_MAX,
  assertActivityMarkdownReferences,
  isActivityMarkdown,
} from './activity-markdown';

describe('活动正文 Markdown 结构', () => {
  it('接受可清空正文和附件图片占位', () => {
    expect(isActivityMarkdown({ format: 'markdown', body: '' })).toBe(true);
    expect(
      isActivityMarkdown({ format: 'markdown', body: '# 名称\n![图片](attachment:sample123)' }),
    ).toBe(true);
  });

  it('rejects new references without an active same-activity image but lets text edits keep old references', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const tx = { $queryRaw: jest.fn(), attachment: { findMany } } as unknown as Parameters<
      typeof assertActivityMarkdownReferences
    >[0];
    const body = { format: 'markdown', body: '![图片](attachment:sample123)' };
    await expect(assertActivityMarkdownReferences(tx, null, body)).rejects.toMatchObject({
      biz: BizCode.BAD_REQUEST,
    });
    expect(findMany).not.toHaveBeenCalled();
    await expect(assertActivityMarkdownReferences(tx, 'act-0001', body)).rejects.toMatchObject({
      biz: BizCode.ATTACHMENT_NOT_FOUND,
    });
    expect(findMany.mock.calls.at(-1)).toMatchObject([
      { where: { ownerType: 'activity', ownerId: 'act-0001', id: { in: ['sample123'] } } },
    ]);
    findMany.mockClear();
    await expect(
      assertActivityMarkdownReferences(
        tx,
        'act-0001',
        { ...body, body: '新文字\n' + body.body },
        body,
      ),
    ).resolves.toBeUndefined();
    expect(findMany).not.toHaveBeenCalled();
  });

  it('rejects a newly published image when its existing storage object entered deletion', async () => {
    const tx = {
      $queryRaw: jest.fn(),
      attachment: { findMany: jest.fn().mockResolvedValue([{ id: 'image1', key: 'object1' }]) },
      storageObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            key: 'object1',
            resourceType: 'attachment',
            resourceId: 'image1',
            state: 'available',
            deleteRequestedAt: new Date(),
          },
        ]),
      },
    } as unknown as Parameters<typeof assertActivityMarkdownReferences>[0];
    await expect(
      assertActivityMarkdownReferences(tx, 'activity1', {
        format: 'markdown',
        body: '![图](attachment:image1)',
      }),
    ).rejects.toMatchObject({ biz: BizCode.ATTACHMENT_STORAGE_OPERATION_PENDING });
  });

  it.each([
    null,
    { format: 'html', body: '<div>正文</div>' },
    { format: 'markdown', body: '内容', html: '未知字段' },
    { format: 'markdown', body: '<img src="x">' },
    { format: 'markdown', body: '![图片](https://example.org/photo.png)' },
    { format: 'markdown', body: '![图片][ref]\n[ref]: https://example.org/photo.png' },
    { format: 'markdown', body: 'a'.repeat(ACTIVITY_MARKDOWN_BODY_MAX + 1) },
  ])('拒绝非约定结构、HTML、外部图片及超长正文 %#', (value) => {
    expect(isActivityMarkdown(value)).toBe(false);
  });
});
