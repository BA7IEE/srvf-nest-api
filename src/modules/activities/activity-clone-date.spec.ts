import { validateSync } from 'class-validator';
import { ActivityLifecycleService } from './activity-lifecycle.service';
import { AppManagedActivityCloneCommandDto } from './dto/app/app-activity-lifecycle.dto';

jest.mock('../attachments/attachment-reference-boundary', () => ({
  attachmentReferenceBoundary: { lockOwnerReferenceStorageBoundaryTrusted: jest.fn() },
}));

const start = new Date('2024-02-28T16:30:00Z');
const at = (hours: number) => new Date(start.getTime() + hours * 3600000);
const command = { newDate: '2096-02-29', operationKey: 'pub35-copy' };

function fixture() {
  const user = { id: 'user', memberId: 'member', role: 'USER', username: 'tester' };
  const source = {
    id: 'old',
    statusCode: 'published',
    organizationId: 'organization',
    title: '跨日演练',
    metricRequirementCode: null,
    selectedMetricSetVersionId: null,
    selectedMetricSetDefinitionHash: null,
    metricSelectionRevision: 0,
    startAt: start,
    endAt: at(30),
    registrationDeadline: at(-1),
    isOnline: true,
    location: '线上',
    content: { format: 'markdown', body: '![图片](attachment:photo)' },
    coverAttachmentId: 'photo',
    coverImageKey: 'old-key',
    galleryAttachmentIds: ['photo'],
    galleryImageKeys: ['old-key'],
    sessions: [0, 24].map((h) => ({
      id: String(h),
      locationText: '线上',
      startAt: at(h),
      endAt: at(h + 6),
      checkInOpenAt: at(h - 1),
      checkInCloseAt: at(h + 1),
      checkOutOpenAt: at(h + 5),
      checkOutCloseAt: at(h + 7),
      preparationStartAt: at(h - 2),
      positions: [{ id: 'p' + h, startAt: at(h + 1), endAt: at(h + 5) }],
    })),
  };
  const write = () => jest.fn<Promise<unknown>, [{ data: unknown }]>();
  const create = write().mockResolvedValue({ id: 'new' });
  const update = write().mockResolvedValue({ id: 'new' });
  const session = write().mockResolvedValue({ id: 'session' });
  const position = write().mockResolvedValue({ id: 'position' });
  const owner = jest.fn();
  const initiate = jest.fn().mockResolvedValue(user.memberId);
  const receipt = { findUnique: jest.fn(), create: write() };
  const prepare = jest.fn().mockResolvedValue([
    {
      sourceImageId: 'photo',
      input: { identity: { key: 'new-key' }, data: { accessLevel: 'private', expireAt: null } },
    },
  ]);
  const finalize = jest.fn().mockResolvedValue(new Map([['photo', 'attachment:newphoto']]));
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ authoritativeNow: new Date('2025-01-01') }]),
    user: {
      findFirst: jest
        .fn()
        .mockResolvedValue({ ...user, member: { status: 'ACTIVE', deletedAt: null } }),
    },
    activity: { findFirst: jest.fn().mockResolvedValue(source), create, update },
    attachment: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'photo', key: 'old-key', expireAt: null, accessLevel: 'private' },
        ]),
    },
    activitySession: { create: session },
    activitySessionPosition: { create: position },
    activityPlace: { findMany: jest.fn().mockResolvedValue([]) },
    activityCreationCommandReceipt: receipt,
  };
  const cloneFromSource = jest.fn();
  const service = new ActivityLifecycleService(
    ...([
      { $transaction: (run: (client: typeof tx) => unknown) => run(tx) },
      { lockActivityForLifecycle: jest.fn().mockResolvedValue(source) },
      {},
      { assertOwnerOrOverride: owner },
      { resolveOrdinaryInitiator: initiate },
      { logClone: jest.fn() },
      {},
      {},
      { cloneFromSource },
      { cloneFromSource },
      { current: jest.fn().mockResolvedValue(user) },
      {},
      { prepare, finalize },
    ] as unknown as ConstructorParameters<typeof ActivityLifecycleService>),
  );
  const copy = (input: AppManagedActivityCloneCommandDto = command) =>
    service.clone(source.id, input, user as never, { requestId: 'copy', ip: null, ua: null });
  return {
    copy,
    source,
    create,
    update,
    prepare,
    finalize,
    session,
    position,
    owner,
    initiate,
    receipt,
    tx,
    cloneFromSource,
  };
}

it('另选北京时间日期，跨日场岗和准备、打卡窗口整体平移，清空截止', async () => {
  const f = fixture();
  await f.copy();
  const next = (h: number) => new Date(Date.parse('2096-02-28T16:30:00Z') + h * 3600000);
  expect(f.create.mock.calls[0][0].data).toMatchObject({
    startAt: next(0),
    endAt: next(30),
    registrationDeadline: null,
    initiatorMemberId: 'member',
    statusCode: 'draft',
    title: f.source.title,
  });
  expect(f.session.mock.calls[1][0].data).toMatchObject({
    startAt: next(24),
    endAt: next(30),
    preparationStartAt: next(22),
    checkInOpenAt: next(23),
    checkInCloseAt: next(25),
    checkOutOpenAt: next(29),
    checkOutCloseAt: next(31),
  });
  expect(f.position.mock.calls[1][0].data).toMatchObject({ startAt: next(25), endAt: next(29) });
  expect(f.source.startAt).toEqual(at(0));
  expect(f.cloneFromSource).toHaveBeenCalledTimes(2);
});

it('封面与图集共用一份新归属图片', async () => {
  const f = fixture();
  await f.copy();
  expect(f.prepare).toHaveBeenCalledWith('old', expect.any(String), ['photo'], expect.anything());
  expect(f.update.mock.calls[0][0].data).toMatchObject({
    content: { format: 'markdown', body: '![图片](attachment:newphoto)' },
    coverAttachmentId: 'newphoto',
    coverImageKey: 'new-key',
    galleryAttachmentIds: ['newphoto'],
    galleryImageKeys: ['new-key'],
  });
});

it.each(['2096-02-30', '2024-02-29', '2096-1-3'])('拒绝异常或过期日期 %s', async (newDate) => {
  const f = fixture();
  await expect(f.copy({ ...command, newDate })).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
});

it('同键同日期重放不重建，日期不同拒绝，失权也拒绝', async () => {
  const f = fixture();
  await f.copy();
  f.receipt.findUnique.mockResolvedValue(f.receipt.create.mock.calls[0][0].data);
  await expect(f.copy()).resolves.toEqual({ activityId: 'new' });
  await expect(f.copy({ ...command, newDate: '2096-03-01' })).rejects.toThrow();
  f.initiate.mockRejectedValue(new Error('lost'));
  await expect(f.copy()).rejects.toThrow('lost');
  expect(f.create).toHaveBeenCalledTimes(1);
});

it('新日期可传，旧请求可省略', () => {
  for (const input of [command, {}]) {
    expect(
      validateSync(Object.assign(new AppManagedActivityCloneCommandDto(), input), {
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    ).toEqual([]);
  }
});

it('旧客户端省略日期和操作键时保留时间，不沿用过期截止', async () => {
  const f = fixture();
  await f.copy({});
  expect(f.create.mock.calls[0][0].data).toMatchObject({
    startAt: start,
    endAt: at(30),
    registrationDeadline: null,
  });
  expect(f.receipt.create).not.toHaveBeenCalled();
});

it('复制期间失去负责人资格，拒绝新建', async () => {
  const f = fixture();
  f.owner.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('lost'));
  await expect(f.copy()).rejects.toThrow('lost');
  expect(f.create).not.toHaveBeenCalled();
});

it('换绑后不能以旧身份存稿', async () => {
  const f = fixture();
  f.tx.user.findFirst.mockResolvedValue({ memberId: 'other' });
  await expect(f.copy()).rejects.toThrow();
  expect(f.prepare).not.toHaveBeenCalled();
});

it('来源图不属于原活动或已过期时拒绝复制', async () => {
  const f = fixture();
  f.tx.attachment.findMany.mockResolvedValue([]);
  await expect(f.copy()).rejects.toThrow();
  expect(f.prepare).not.toHaveBeenCalled();
});

it('准备图片后访问级别变化时不写入', async () => {
  const f = fixture();
  f.tx.attachment.findMany.mockResolvedValueOnce([
    { id: 'photo', key: 'old-key', expireAt: null, accessLevel: 'restricted' },
  ]);
  await expect(f.copy()).rejects.toThrow();
  expect(f.create).not.toHaveBeenCalled();
});

it('图片落库失败向事务抛错，不写成功回执', async () => {
  const f = fixture();
  f.finalize.mockRejectedValue(new Error('storage'));
  await expect(f.copy()).rejects.toThrow('storage');
  expect(f.receipt.create).not.toHaveBeenCalled();
  expect(f.session).not.toHaveBeenCalled();
});

it('准备图片期间同键已成功，写锁后取回原结果', async () => {
  const first = fixture();
  await first.copy();
  const retry = fixture();
  const saved = first.receipt.create.mock.calls[0][0].data;
  retry.receipt.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(saved);
  await expect(retry.copy()).resolves.toEqual({ activityId: 'new' });
  expect(retry.prepare).toHaveBeenCalledTimes(1);
  expect(retry.create).not.toHaveBeenCalled();
  expect(retry.finalize).not.toHaveBeenCalled();
});
