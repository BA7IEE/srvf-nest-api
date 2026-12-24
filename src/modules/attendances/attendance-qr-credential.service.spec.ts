import type { ConfigService } from '@nestjs/config';

import type { CurrentUserPayload } from '../../common/decorators/current-user.decorator';
import type { PrismaService } from '../../database/prisma.service';
import type { AuditMeta } from '../audit-logs/audit-logs.types';
import type { AttendancePunchAuditRecorder } from './attendance-punch-audit-recorder';
import { AttendanceQrCredentialService } from './attendance-qr-credential.service';
import type { AttendanceQrPresenter } from './attendance-qr-presenter';
import { digestAttendanceQrToken, signAttendanceQrToken } from './attendance-qr-token';

type QrOptions = { type: 'svg'; errorCorrectionLevel: 'M'; margin: number };
const qr = jest.fn<Promise<string>, [string, QrOptions]>().mockResolvedValue('<svg/>');
jest.mock('qrcode', () => ({
  toString: (value: string, options: QrOptions) => qr(value, options),
}));

const landing = 'https://attendance.example.test/h5/attendance/scan';
const secret = 'synthetic attendance test key';

function setup(
  url?: string,
  options: {
    action?: 'check_in' | 'check_out';
    terminated?: boolean;
    elapsed?: boolean;
  } = {},
) {
  const now = Date.now();
  const scope = {
    credentialId: 'cmx1234567890123456789012',
    activityId: 'synthetic-activity',
    sessionId: 'synthetic-session',
    actionCode: options.action ?? 'check_in',
    credentialVersion: 1,
    validFrom: new Date(now - 60_000),
    validUntil: new Date(now + 60 * 60_000),
  };
  const token = signAttendanceQrToken(scope, secret);
  const credential = {
    ...scope,
    id: scope.credentialId,
    statusCode: 'active',
    signingKeyVersion: 0,
    tokenDigest: digestAttendanceQrToken(token),
  };
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([
      {
        id: credential.id,
        statusCode: options.terminated ? 'terminated' : 'published',
      },
    ]),
    activitySession: {
      findFirst: jest.fn().mockResolvedValue({
        startAt: new Date(now - 60_000),
        endAt: new Date(now + 60_000),
        activity: { startAt: new Date(now - 60_000), endAt: new Date(now + 60_000) },
        terminationCheckOutDeadline: new Date(now + (options.elapsed ? -1 : 60_000)),
      }),
    },
    activityResponsibilityAssignment: { findFirst: jest.fn().mockResolvedValue({ id: 'owner' }) },
    attendanceQrCredential: { findFirst: jest.fn().mockResolvedValue(credential) },
  };
  const prisma = {
    $transaction: (run: (client: typeof tx) => Promise<string>) => run(tx),
  } as unknown as PrismaService;
  const config = {
    get: (key: string) => (key === 'jwt' ? { secret } : url),
  } as ConfigService;
  const audit = { logQr: jest.fn() } as unknown as AttendancePunchAuditRecorder;
  const service = new AttendanceQrCredentialService(
    prisma,
    {} as AttendanceQrPresenter,
    audit,
    config,
  );
  const render = () =>
    service.renderSvg({
      activityId: scope.activityId,
      credentialId: scope.credentialId,
      currentUser: { id: 'owner-user', memberId: 'owner' } as CurrentUserPayload,
      auditMeta: {} as AuditMeta,
    });
  return { service, render, scope, token, now };
}

beforeEach(() => qr.mockClear());

it.each([landing, 'https://attendance.example.test/h5/srvfapp/#/attendance/scan'])(
  'renders a separately signed short-lived reference for %s',
  async (target) => {
    const { service, render, scope, token, now } = setup(target);
    await expect(render()).resolves.toBe('<svg/>');
    const value = qr.mock.calls[0][0];
    expect(qr.mock.calls[0][1]).toEqual({ type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
    const encoder = jest.requireActual<{
      create: (
        input: string,
        options: { errorCorrectionLevel: 'M' },
      ) => { modules: { size: number } };
    }>('qrcode');
    expect(encoder.create(value, { errorCorrectionLevel: 'M' }).modules.size).toBeLessThanOrEqual(
      53,
    );
    expect(value.startsWith(target + '#v2.')).toBe(true);
    expect(value).not.toContain(token);
    const reference = service.verifyShortLink(value);
    expect(reference).toMatchObject({
      credentialId: scope.credentialId,
    });
    const expires = reference!.expiresAt.getTime();
    expect(expires).toBeGreaterThanOrEqual(now + 15 * 60_000 - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
    expect(() => service.verifyToken(value.split('#v2.')[1])).toThrow();
    expect(() => service.verifyShortLink(target + '#v2.' + token)).toThrow();
    expect(() => service.verifyShortLink(value + 'x')).toThrow();
    expect(
      service.verifyShortLink(value.replace('attendance.example.test', 'elsewhere.example.test')),
    ).toBeNull();
    expect(service.verifyToken(token)).toMatchObject({ credentialId: scope.credentialId });
  },
);

it('renders a terminated activity checkout QR only while its existing window is open', async () => {
  await expect(setup(landing, { action: 'check_out', terminated: true }).render()).resolves.toBe(
    '<svg/>',
  );
  await expect(setup(landing, { action: 'check_in', terminated: true }).render()).rejects.toThrow();
  await expect(
    setup(landing, {
      action: 'check_out',
      terminated: true,
      elapsed: true,
    }).render(),
  ).rejects.toThrow();
  expect(qr).toHaveBeenCalledTimes(1);
});

it('renders the unmodified legacy payload with no landing configuration', async () => {
  const { service, render, token } = setup();
  await render();
  expect(qr.mock.calls[0][0]).toBe(token);
  expect(service.verifyLink(token)).toBeNull();
});

it.each([
  'http://attendance.example.test/h5/attendance/scan',
  'https://attendance.example.test/h5/not-the-scan-page',
  landing + '?redirect=elsewhere',
  landing + '?',
  landing + '#',
  landing + '#fragment',
])('rejects unsafe landing configuration %s', (value) => {
  expect(() => setup(value)).toThrow('ATTENDANCE_QR_LANDING_URL');
});
