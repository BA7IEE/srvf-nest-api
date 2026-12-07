import type { Request, Response } from 'express';
import { deriveWecomStateFromBrowserNonce } from '../wecom/wecom-auth-attempt.service';
import { AuthController } from './auth.controller';
import { WECOM_LOGIN_NONCE_COOKIE } from './wecom-browser-nonce';

describe('H5 WeCom callback', () => {
  const code = 'synthetic-oauth-code';
  const nonce = 'a'.repeat(64);
  const state = deriveWecomStateFromBrowserNonce(nonce);

  function fixture(origin = 'https://app.example.test') {
    const login = jest.fn();
    const controller = Object.assign(Object.create(AuthController.prototype), {
      loginWecom: { login },
    }) as AuthController;
    const request = {
      secure: true,
      headers: {
        host: 'app.example.test',
        origin,
        'sec-fetch-site': 'same-origin',
        cookie: `${WECOM_LOGIN_NONCE_COOKIE}=${nonce}`,
      },
    } as unknown as Request;
    const response = {
      setHeader: jest.fn(),
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };
    return { login, controller, request, response, express: response as unknown as Response };
  }

  it('puts refresh credentials only in the existing secure H5 cookie', async () => {
    const f = fixture();
    f.login.mockResolvedValue({
      bindingRequired: false,
      bindingTicket: null,
      session: {
        accessToken: 'access',
        refreshToken: 'refresh',
        refreshExpiresAt: '2099-01-01T00:00:00Z',
        tokenType: 'Bearer',
        expiresIn: '15m',
      },
      returnPath: '/my',
    });
    await expect(
      f.controller.loginH5ByWecom({ code, state }, f.request, f.express),
    ).resolves.toEqual({
      bindingRequired: false,
      session: { accessToken: 'access', tokenType: 'Bearer', expiresIn: '15m' },
      returnPath: '/my',
    });
    expect(f.response.cookie).toHaveBeenCalledWith(
      '__Host-srvf_h5_refresh',
      'refresh',
      expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'strict', path: '/' }),
    );
    expect(f.response.clearCookie).toHaveBeenCalledWith(
      WECOM_LOGIN_NONCE_COOKIE,
      expect.any(Object),
    );
    expect(f.login).toHaveBeenCalledWith({ code, state }, nonce, expect.any(Object));
  });

  it('never exchanges a callback sent from a different origin', async () => {
    const f = fixture('https://other.example.test');
    await expect(
      f.controller.loginH5ByWecom({ code, state }, f.request, f.express),
    ).rejects.toThrow();
    expect(f.login).not.toHaveBeenCalled();
    expect(f.response.cookie).not.toHaveBeenCalled();
  });

  it('does not clear another tab’s newer OAuth cookie on a stale callback', async () => {
    const f = fixture();
    const staleState = deriveWecomStateFromBrowserNonce('b'.repeat(64));
    f.login.mockRejectedValue(new Error('invalid state'));
    await expect(
      f.controller.loginH5ByWecom({ code, state: staleState }, f.request, f.express),
    ).rejects.toThrow('invalid state');
    expect(f.response.clearCookie).not.toHaveBeenCalled();
    expect(f.response.cookie).not.toHaveBeenCalled();
  });

  it('does not expose the ticket for the separate SMS binding flow', async () => {
    const f = fixture();
    f.login.mockResolvedValue({
      bindingRequired: true,
      bindingTicket: 'must-not-be-returned-in-H5',
      session: null,
      returnPath: '/my',
    });
    await expect(
      f.controller.loginH5ByWecom({ code, state }, f.request, f.express),
    ).resolves.toEqual({
      bindingRequired: true,
      session: null,
      returnPath: '/my',
    });
    expect(f.response.cookie).not.toHaveBeenCalled();
  });
});
