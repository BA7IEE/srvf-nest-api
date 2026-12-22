import type { Prisma } from '@prisma/client';
import { BizCode } from '../../common/exceptions/biz-code.constant';
import { BizException } from '../../common/exceptions/biz.exception';
import { mapCreationPlace } from './activity-creation-command';
import { syncOrdinaryPrimaryPlace, writeSimpleDraftPlaces } from './activity-place-writer';

it('reauthorizes immediately after a preset lock wait and before any local place or compatibility write', async () => {
  const error = new BizException(BizCode.RBAC_FORBIDDEN);
  const events: string[] = [];
  const tx = {
    activityPlace: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'place-0001', sessionId: null, roleCode: 'primary' }]),
      update: jest.fn(),
      create: jest.fn(),
    },
    $queryRaw: jest.fn().mockImplementation(() => {
      events.push('lock');
      return Promise.resolve([{ id: 'preset-0001' }]);
    }),
    placePreset: { findUnique: jest.fn() },
    activity: { update: jest.fn() },
    activitySession: { update: jest.fn() },
  };
  await expect(
    writeSimpleDraftPlaces(tx as unknown as Prisma.TransactionClient, {
      activityId: 'activity-0001',
      sessions: [],
      places: [
        mapCreationPlace({ roleCode: 'primary', visibilityCode: 'staff', presetId: 'preset-0001' }),
      ],
      revalidate: () => {
        events.push('reauthorize');
        return Promise.reject(error);
      },
    }),
  ).rejects.toBe(error);
  expect(events).toEqual(['lock', 'reauthorize']);
  expect(tx.placePreset.findUnique).not.toHaveBeenCalled();
  expect(tx.activityPlace.update).not.toHaveBeenCalled();
  expect(tx.activityPlace.create).not.toHaveBeenCalled();
  expect(tx.activity.update).not.toHaveBeenCalled();
  expect(tx.activitySession.update).not.toHaveBeenCalled();
});

it('线下只提交文字时整次拒绝，不能借旧坐标保存新地址', async () => {
  const rows = [null, 'session-1'].map((sessionId, index) => ({
    id: 'place-' + index,
    sessionId,
    roleCode: 'primary',
    longitude: null,
    latitude: null,
    coordinateSystemCode: null,
  }));
  const tx = {
    activityPlace: {
      findMany: jest.fn().mockResolvedValue(rows),
      update: jest
        .fn()
        .mockImplementation(({ where, data }: { where: { id: string }; data: object }) =>
          Promise.resolve({ id: where.id, ...data }),
        ),
    },
    activity: { update: jest.fn() },
    activitySession: { update: jest.fn() },
  };
  const place = mapCreationPlace({
    roleCode: 'primary',
    visibilityCode: 'staff',
    inline: { name: '新集合点文字', addressText: '新文字地址', checkInEligible: false },
  });
  await expect(
    writeSimpleDraftPlaces(tx as unknown as Prisma.TransactionClient, {
      activityId: 'activity-0001',
      sessions: [{ id: 'session-1', code: 'single', locationText: '旧地址' }],
      places: [place, { ...place, sessionCode: 'single' }],
    }),
  ).rejects.toEqual(new BizException(BizCode.ACTIVITY_MAP_LOCATION_INVALID));
  expect(tx.activity.update).not.toHaveBeenCalled();
  expect(tx.activitySession.update).not.toHaveBeenCalled();
});

it('线下选点始终按最新有效坐标投影，不混用旧入口的数据', async () => {
  const coordinate = { longitude: 114, latitude: 22, coordinateSystemCode: 'wgs84' as const };
  const tx = {
    activityPlace: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: 'place-1', sessionId: null, roleCode: 'primary', ...coordinate },
        ]),
      update: jest.fn().mockImplementation(({ data }: { data: object }) => Promise.resolve(data)),
    },
    activity: { update: jest.fn() },
  };
  const buildInput = (longitude: number) => ({
    activityId: 'activity-0001',
    sessions: [],
    places: [
      mapCreationPlace({
        roleCode: 'primary',
        visibilityCode: 'staff',
        inline: {
          name: '集合点',
          addressText: '新文字地址',
          coordinate: { ...coordinate, longitude },
          checkInEligible: false,
        },
      }),
    ],
  });
  const transaction = tx as unknown as Prisma.TransactionClient;
  await writeSimpleDraftPlaces(transaction, buildInput(114));
  expect(tx.activity.update).toHaveBeenLastCalledWith({
    where: { id: 'activity-0001' },
    data: {
      location: '新文字地址',
      locationSupplement: null,
      locationLongitude: '114.0000000',
      locationLatitude: '22.0000000',
    },
  });
  await writeSimpleDraftPlaces(transaction, buildInput(115));
  expect(tx.activity.update).toHaveBeenLastCalledWith({
    where: { id: 'activity-0001' },
    data: {
      location: '新文字地址',
      locationSupplement: null,
      locationLongitude: '115.0000000',
      locationLatitude: '22.0000000',
    },
  });
});

it('通用编辑只同步同一场次的主地点，单独改文字不动坐标', async () => {
  const updateMany = jest.fn();
  const tx = { activityPlace: { updateMany } } as unknown as Prisma.TransactionClient;
  await syncOrdinaryPrimaryPlace(tx, {
    activityId: 'activity-0001',
    sessionId: 'session-1',
    addressText: '新文字地址',
  });
  expect(updateMany).toHaveBeenCalledWith({
    where: { activityId: 'activity-0001', sessionId: 'session-1', roleCode: 'primary' },
    data: { addressText: '新文字地址', workflowRevision: { increment: 1 } },
  });
});
