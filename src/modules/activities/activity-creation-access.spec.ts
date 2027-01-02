import { Role, UserStatus } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import { AppManagedActivitiesService } from './app-managed-activities.service';
import { ActivityWriteService } from './activity-write.service';
import { creationRequestHash, MANAGED_DRAFT_CREATION_COMMAND } from './activity-creation-command';

const user: CurrentUserPayload = {
  id: 'account-a',
  memberId: 'member-a',
  username: 'creation-test',
  role: Role.USER,
  status: UserStatus.ACTIVE,
};
const key = 'ordinary-create-1';
const dto = {
  title: '同一份普通草稿',
  organizationId: 'org-demo',
  startAt: '2099-01-01T09:00:00.000Z',
  endAt: '2099-01-01T10:00:00.000Z',
  activityTypeCode: 'training',
  allocationModeCode: 'first_come',
  location: '线上',
  isOnline: true,
};
const id = 'activity-1';

function setup() {
  const actor = { ...user };
  const member = { id: user.memberId, status: 'ACTIVE', deletedAt: null };
  const security = { loginValidFrom: null as Date | null, phoneChangeHold: false };
  const lock = jest
    .fn<Promise<{ id: string }[]>, [TemplateStringsArray, ...unknown[]]>()
    .mockResolvedValue([{ id }]);
  const current = jest
    .fn()
    .mockImplementation(() => Promise.resolve({ ...actor, member, loginSecurity: security }));
  const receipt = jest.fn().mockResolvedValue({
    activityId: id,
    requestHash: creationRequestHash(MANAGED_DRAFT_CREATION_COMMAND, user.id, dto),
  });
  const read = jest.fn().mockResolvedValue({
    id,
    organizationId: 'current-org',
    initiatorMemberId: user.memberId,
    statusCode: 'draft',
    activityPositions: [],
    locationLongitude: null,
    locationLatitude: null,
    startAt: new Date(dto.startAt),
    endAt: new Date(dto.endAt),
  });
  const tx = {
    user: { findFirst: current },
    activityCreationCommandReceipt: { findUnique: receipt, create: jest.fn() },
    activity: { findFirst: read, create: jest.fn() },
    $queryRaw: lock,
  };
  const prisma = { ...tx, $transaction: (fn: (c: typeof tx) => Promise<unknown>) => fn(tx) };
  const loadManaged = jest.fn().mockResolvedValue({ id });
  const managed = Object.create(
    AppManagedActivitiesService.prototype,
  ) as AppManagedActivitiesService;
  Object.assign(managed, { prisma, workflowQuery: { loadManaged } });
  const images = {
    signImages: jest.fn().mockResolvedValue({ coverImageUrl: null, galleryImageUrls: [] }),
  };
  const access = {
    assertStartEndValid: jest.fn(),
    assertRegistrationDeadlineValid: jest.fn(),
    assertV11DraftConfiguration: jest.fn(),
    assertCanOrThrow: jest.fn(),
  };
  const resolveInitiator = jest.fn().mockResolvedValue(user.memberId);
  const write = Object.create(ActivityWriteService.prototype) as ActivityWriteService;
  Object.assign(write, {
    prisma,
    access,
    config: { activityResponsibilityWorkflow: { enabled: true } },
    allocationModes: { assertValidMode: jest.fn() },
    initiationPolicy: { resolveOrdinaryInitiator: resolveInitiator },
    images,
  });
  return {
    actor,
    security,
    lock,
    tx,
    current,
    receipt,
    read,
    images,
    loadManaged,
    access,
    resolveInitiator,
    get: () => managed.readDraftCreationReceipt('member-a', user, key),
    post: () => write.create(dto, user, { requestId: 'req', ip: null, ua: null }, 'managed', key),
  };
}

describe('ordinary managed draft creation identity', () => {
  it('does not resolve an earlier request for another member of the same account', async () => {
    const h = setup();
    h.receipt.mockImplementationOnce(() => {
      h.actor.memberId = 'member-b';
      return Promise.resolve({ activityId: id });
    });
    await expect(h.get()).rejects.toMatchObject({ biz: BizCode.FORBIDDEN });
    expect(h.loadManaged).not.toHaveBeenCalled();
  });
  it('checks the account after waiting on the command key even if the old member still qualifies', async () => {
    const h = setup();
    h.lock.mockImplementationOnce(() => {
      h.actor.memberId = 'member-b';
      return Promise.resolve([]);
    });
    await expect(h.post()).rejects.toMatchObject({ biz: BizCode.FORBIDDEN });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.images.signImages).not.toHaveBeenCalled();
    expect(h.tx.activity.create).not.toHaveBeenCalled();
  });
  it('rejects a revoked login even after reactivation during the wait', async () => {
    const h = setup();
    h.lock.mockImplementationOnce(() => {
      h.security.loginValidFrom = new Date();
      return Promise.resolve([]);
    });
    await expect(h.post()).rejects.toMatchObject({ biz: BizCode.UNAUTHORIZED });
    expect(h.tx.activity.create).not.toHaveBeenCalled();
    expect(h.images.signImages).not.toHaveBeenCalled();
  });
  it('does not return an id once the current login is disabled or put on hold', async () => {
    for (const state of ['inactive', 'held']) {
      const h = setup();
      h.receipt.mockImplementationOnce(() => {
        if (state === 'inactive') h.current.mockResolvedValue(null);
        else h.security.phoneChangeHold = true;
        return Promise.resolve({ activityId: id });
      });
      await expect(h.get()).rejects.toMatchObject({ biz: BizCode.UNAUTHORIZED });
      expect(h.loadManaged).not.toHaveBeenCalled();
    }
  });

  it('still reads an ordinary receipt and retries without professional creation permission', async () => {
    const h = setup();
    h.receipt.mockResolvedValueOnce({ activityId: id });
    await expect(h.get()).resolves.toEqual({ activityId: id });
    await expect(h.post()).resolves.toMatchObject({ id, statusCode: 'draft' });
    expect(h.resolveInitiator).toHaveBeenCalledWith(user, 'current-org', h.tx, undefined);
    expect(h.access.assertCanOrThrow).not.toHaveBeenCalled();
    expect(h.tx.activity.create).not.toHaveBeenCalled();
    expect(h.tx.activityCreationCommandReceipt.create).not.toHaveBeenCalled();
  });
});
