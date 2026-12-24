import { DictItemStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { PrismaService } from '../../database/prisma.service';
import type { RbacService } from '../permissions/rbac.service';
import { DictionariesService } from './dictionaries.service';

describe('DictionariesService.listOptions', () => {
  const findFirst = jest.fn();
  const service = new DictionariesService(
    { dictType: { findFirst } } as unknown as PrismaService,
    {} as RbacService,
  );

  it('只查询四个业务字段，保留停用项，排除软删类型和条目', async () => {
    const items = [
      { code: 'past', label: '旧选项', status: DictItemStatus.INACTIVE, sortOrder: 1 },
    ];
    findFirst.mockResolvedValueOnce({ items });
    await expect(service.listOptions('member_grade')).resolves.toEqual(items);
    expect(findFirst).toHaveBeenCalledWith({
      where: { code: 'member_grade', deletedAt: null },
      select: {
        items: {
          where: { deletedAt: null },
          select: { code: true, label: true, status: true, sortOrder: true },
          orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        },
      },
    });
  });

  it('区分空字典和不存在的类型', async () => {
    findFirst.mockResolvedValueOnce({ items: [] }).mockResolvedValueOnce(null);
    await expect(service.listOptions('empty')).resolves.toEqual([]);
    await expect(service.listOptions('missing')).rejects.toMatchObject({
      biz: BizCode.DICT_TYPE_NOT_FOUND,
    });
  });
});
