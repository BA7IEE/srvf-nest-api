import type { INestApplication } from '@nestjs/common';
import type { Express } from 'express';
import request from 'supertest';
import { BizCode } from '../../src/common/exceptions/biz-code.constant';
import { PrismaService } from '../../src/database/prisma.service';
import { createTestUser } from '../fixtures/users.fixture';
import { expectBizError } from '../helpers/biz-code.assert';
import { httpServer } from '../helpers/http-server';
import { resetDb } from '../setup/reset-db';
import { createTestApp } from '../setup/test-app';

describe('H5 SMS cookie session', () => {
  let app: INestApplication;
  const host = 'h5.example.test';
  const origin = `https://${host}`;
  const phone = '13910000011';
  const code = '888888';
  const post = (path: string, from = origin) =>
    request(httpServer(app))
      .post(`/api/auth/v1/${path}`)
      .set('Host', host)
      .set('Origin', from)
      .set('X-Forwarded-Proto', 'https');

  beforeAll(async () => {
    process.env.LOGIN_SMS_THROTTLE_LIMIT = '100';
    app = await createTestApp();
    (app.getHttpAdapter().getInstance() as Express).set('trust proxy', 'loopback');
    await resetDb(app);
    const prisma = app.get(PrismaService);
    await prisma.smsSettings.create({ data: { providerType: 'DEV_STUB', enabled: true } });
    const user = await createTestUser(app, { username: 'h5sms_session_test' });
    await prisma.user.update({
      where: { id: user.id },
      data: { phone, phoneVerifiedAt: new Date() },
    });
  });
  afterAll(async () => {
    delete process.env.LOGIN_SMS_THROTTLE_LIMIT;
    await app?.close();
  });

  it('does not consume cross-origin OTP and then rotates and revokes the resulting cookie', async () => {
    await post('login-sms/send-code').send({ phone }).expect(200);
    const denied = await post('h5/login-sms', 'https://other.example.test').send({ phone, code });
    expectBizError(denied, BizCode.FORBIDDEN);
    expect(denied.get('Set-Cookie')).toBeUndefined();

    const login = await post('h5/login-sms').send({ phone, code }).expect(200);
    expect(Object.keys(login.body.data as object).sort()).toEqual([
      'accessToken',
      'expiresIn',
      'tokenType',
    ]);
    expect(login.headers['cache-control']).toBe('no-store');
    const cookie = login.get('Set-Cookie')?.[0] ?? '';
    expect(cookie).toContain('__Host-srvf_h5_refresh=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    const pair = cookie.split(';')[0];
    const refresh = await post('h5/refresh').set('Cookie', pair).expect(200);
    const rotated = (refresh.get('Set-Cookie')?.[0] ?? '').split(';')[0];
    expect(rotated).not.toEqual(pair);
    await post('h5/logout').set('Cookie', rotated).expect(200);
    expectBizError(await post('h5/refresh').set('Cookie', rotated), BizCode.REFRESH_TOKEN_INVALID);
    expectBizError(await post('h5/login-sms').send({ phone, code }), BizCode.SMS_CODE_INVALID);
  });
});
