import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';

import { ActivityCoverService } from './activity-cover.service';

const actor = { memberId: 'editor' } as CurrentUserPayload;
const meta = { requestId: 'local', ip: '127.0.0.1', ua: 'jest' };
const version = '2026-01-01T00:00:00.000Z';
function setup() {
  const current = { updatedAt: new Date(version) };
  const tx = { activity: { update: jest.fn() } };
  const access = {
    assertCanOrThrow: jest.fn(),
    lockAndFindActivityOrThrow: jest.fn().mockResolvedValue(current),
    lockAndFindManagedActivityOrThrow: jest.fn().mockResolvedValue(current),
  };
  const attachments = { findOwnedAttachmentsTrusted: jest.fn().mockResolvedValue(null) };
  const service = Object.assign(
    Object.create(ActivityCoverService.prototype) as ActivityCoverService,
    {
      config: { activityResponsibilityWorkflow: { enabled: true } },
      prisma: { $transaction: (fn: (c: typeof tx) => unknown) => fn(tx) },
      access,
      attachments,
    },
  ) as ActivityCoverService;
  return { service, tx, access, attachments };
}
describe('已发布活动改图', () => {
  it('锁内发现版本变化，两端均不绑定', async () => {
    const { service, tx, attachments } = setup();
    const stale = '2025-01-01T00:00:00.000Z';
    const error = new BizException(BizCode.ACTIVITY_PUBLISH_REVIEW_EXPECTED_SNAPSHOT_MISMATCH);
    await expect(service.setGalleryAdmin('a', ['b'], actor, meta, stale)).rejects.toEqual(error);
    await expect(service.setCoverManaged('a', 'b', actor, meta, stale)).rejects.toEqual(error);
    expect(attachments.findOwnedAttachmentsTrusted).not.toHaveBeenCalled();
    expect(tx.activity.update).not.toHaveBeenCalled();
  });
  it('锁内编辑权被收回或发起人归属不符，不写入', async () => {
    const { service, tx, access } = setup();
    access.assertCanOrThrow
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('revoked'));
    access.lockAndFindManagedActivityOrThrow.mockRejectedValueOnce(new Error('owner'));
    await expect(service.setGalleryAdmin('a', ['b'], actor, meta, version)).rejects.toThrow(
      'revoked',
    );
    expect(access.assertCanOrThrow).toHaveBeenLastCalledWith(
      actor,
      'activity.update.record',
      { type: 'activity', id: 'a' },
      tx,
    );
    await expect(service.setCoverManaged('a', 'b', actor, meta, version)).rejects.toThrow('owner');
    expect(tx.activity.update).not.toHaveBeenCalled();
  });
  it.each(['cover', 'gallery'])('旧客户端省略版本时，锁内撤权也不能清空 %s', async (kind) => {
    const { service, tx, access } = setup();
    access.lockAndFindActivityOrThrow.mockImplementationOnce(() => {
      access.assertCanOrThrow.mockRejectedValue(new Error('revoked'));
      return { updatedAt: new Date(version), coverAttachmentId: 'c', galleryAttachmentIds: ['g'] };
    });
    const clear =
      kind === 'cover'
        ? service.setCoverAdmin('a', null, actor, meta)
        : service.setGalleryAdmin('a', [], actor, meta);
    await expect(clear).rejects.toThrow('revoked');
    expect(tx.activity.update).not.toHaveBeenCalled();
    expect(access.assertCanOrThrow).toHaveBeenLastCalledWith(
      actor,
      'activity.update.record',
      { type: 'activity', id: 'a' },
      tx,
    );
  });
  it('别场附件不能混入', async () => {
    const { service, tx, attachments } = setup();
    await expect(service.setGalleryAdmin('a', ['foreign'], actor, meta, version)).rejects.toEqual(
      new BizException(BizCode.ACTIVITY_NOT_FOUND),
    );
    expect(attachments.findOwnedAttachmentsTrusted).toHaveBeenCalledWith(tx, {
      ownerId: 'a',
      ownerTypes: ['activity'],
      attachmentIds: ['foreign'],
    });
    expect(tx.activity.update).not.toHaveBeenCalled();
  });
});
