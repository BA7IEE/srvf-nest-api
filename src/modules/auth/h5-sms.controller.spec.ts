import { createHash } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { h5ThrottleKey } from './h5-session';

describe('H5 SMS session', () => {
  const dto = { phone: '13800001234', code: '123456' };
  function fixture(origin = 'https://app.example.test') {
    const login = jest.fn();
    const controller = Object.assign(Object.create(AuthController.prototype), {
      loginSms: { login },
    }) as AuthController;
    const request = {
      secure: true,
      headers: { host: 'app.example.test', origin, 'sec-fetch-site': 'same-origin' },
    } as unknown as Request;
    const response = { setHeader: jest.fn(), cookie: jest.fn() };
    return { login, controller, request, response, express: response as unknown as Response };
  }

  it('uses the normal SMS service but keeps refresh credentials only in the secure H5 cookie', async () => {
    const f = fixture();
    f.login.mockResolvedValue({
      accessToken: 'access',
      refreshToken: 'refresh',
      refreshExpiresAt: '2099-01-01T00:00:00Z',
      tokenType: 'Bearer',
      expiresIn: '15m',
    });
    await expect(f.controller.loginH5BySms(dto, f.request, f.express)).resolves.toEqual({
      accessToken: 'access',
      tokenType: 'Bearer',
      expiresIn: '15m',
    });
    expect(f.login).toHaveBeenCalledWith(dto, expect.any(Object));
    expect(f.response.cookie).toHaveBeenCalledWith(
      '__Host-srvf_h5_refresh',
      'refresh',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' }),
    );
    expect(f.response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('rejects cross-origin before consuming a code', async () => {
    const f = fixture('https://other.example.test');
    await expect(f.controller.loginH5BySms(dto, f.request, f.express)).rejects.toThrow();
    expect(f.login).not.toHaveBeenCalled();
    expect(f.response.cookie).not.toHaveBeenCalled();
  });

  it('propagates a failed code without issuing a cookie', async () => {
    const f = fixture();
    f.login.mockRejectedValue(new Error('invalid'));
    await expect(f.controller.loginH5BySms(dto, f.request, f.express)).rejects.toThrow('invalid');
    expect(f.response.cookie).not.toHaveBeenCalled();
  });

  it('shares the existing SMS login throttling key', () => {
    const f = fixture();
    const ctx = {
      switchToHttp: () => ({ getRequest: () => f.request, getResponse: () => f.express }),
      getClass: () => AuthController,
    } as unknown as ExecutionContext;
    const expected = createHash('sha256')
      .update('AuthController-loginBySms-login-sms-127.0.0.1')
      .digest('hex');
    expect(h5ThrottleKey('loginBySms')(ctx, '127.0.0.1', 'login-sms')).toBe(expected);
  });
});
