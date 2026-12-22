import { Prisma } from '@prisma/client';
import {
  assertLocationEdit,
  assertMapLocations,
  cleanSupplement,
  validMapLocation,
} from './activity-map-location';
import { BizException } from '../../common/exceptions/biz.exception';

const point = { address: '深圳市福田区红荔路', longitude: 114.0612, latitude: 22.5461 };
const activity = {
  location: point.address,
  locationLongitude: point.longitude,
  locationLatitude: point.latitude,
};
describe('activity location and attendance are separate rules', () => {
  it.each([
    { longitude: undefined },
    { latitude: null },
    { longitude: 0, latitude: 0 },
    { longitude: 181 },
    { latitude: -91 },
    { latitude: NaN },
    { longitude: Infinity },
    { address: '   ' },
    { address: '市'.repeat(201) },
  ])('rejects an incomplete or invalid offline selection %p', (patch) => {
    expect(validMapLocation(false, { ...point, ...patch })).toBe(false);
  });
  it('uses WGS84 decimals, allows equator and meridian, and keeps instructions separate', () => {
    expect(
      validMapLocation(false, { ...point, latitude: 0, longitude: new Prisma.Decimal('114.0612') }),
    ).toBe(true);
    expect(validMapLocation(false, { ...point, longitude: 0 })).toBe(true);
    expect(cleanSupplement('  北门停车场  ')).toBe('北门停车场');
    expect(cleanSupplement('   ')).toBeNull();
    expect(() =>
      assertLocationEdit(false, point, { locationSupplement: '北门停车场' }),
    ).not.toThrow();
    expect(() => assertLocationEdit(false, point, { address: '新地址' })).toThrow(BizException);
    expect(() => assertLocationEdit(false, point, { latitude: 23, longitude: 113 })).toThrow(
      BizException,
    );
    expect(() => assertLocationEdit(false, { address: '旧记录' }, {})).not.toThrow();
    expect(() =>
      assertLocationEdit(false, { address: '旧记录', required: true }, {}),
    ).not.toThrow();
    expect(() => assertLocationEdit(true, point, { modeChanged: true })).toThrow(BizException);
    expect(() => assertLocationEdit(false, { address: '旧记录' }, { address: '旧记录' })).toThrow(
      BizException,
    );
  });
  it('validates all active sessions; cancelled sessions cannot prevent publication', () => {
    const session = {
      locationText: point.address,
      longitude: point.longitude,
      latitude: point.latitude,
    };
    expect(() => assertMapLocations(activity, [session, { locationText: '未选点' }])).toThrow(
      BizException,
    );
    expect(() =>
      assertMapLocations(activity, [session, { locationText: '已取消', statusCode: 'cancelled' }]),
    ).not.toThrow();
    expect(() => assertMapLocations({ location: '没有选点' }, [session])).toThrow(BizException);
  });
  it('forbids online coordinates or geofencing at every level', () => {
    const online = { location: '线上直播室', isOnline: true };
    const session = { locationText: '会议室 A' };
    expect(() => assertMapLocations(online, [session])).not.toThrow();
    expect(() => assertMapLocations({ ...activity, isOnline: true }, [session])).toThrow(
      BizException,
    );
    expect(() =>
      assertMapLocations({ ...online, defaultLocationRequired: true }, [session]),
    ).toThrow(BizException);
    expect(() => assertMapLocations(online, [{ ...session, locationRequired: true }])).toThrow(
      BizException,
    );
    expect(() =>
      assertMapLocations(online, [{ ...session, positions: [{ locationRequired: true }] }]),
    ).toThrow(BizException);
  });
});
