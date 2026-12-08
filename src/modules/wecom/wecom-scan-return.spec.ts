import type { PrismaService } from '../../database/prisma.service';
import { WecomAuthAttemptService } from './wecom-auth-attempt.service';
import { sealScanReturn, unsealScanReturn } from './wecom-scan-return';

function fragment(expiry: number): string {
  return '#v2.syntheticID.' + Math.floor(expiry / 1000).toString(36) + '.' + 'A'.repeat(22);
}

describe('WeCom scan continuation', () => {
  it('seals the fragment and rejects a different nonce or an expired fragment', () => {
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    try {
      const scan = fragment(now + 60_000);
      const sealed = sealScanReturn(scan, 'a'.repeat(64));
      expect(sealed).toBeDefined();
      expect(sealed).not.toContain(scan);
      expect(unsealScanReturn(sealed!, 'b'.repeat(64))).toBeUndefined();
      expect(unsealScanReturn(sealed!, 'a'.repeat(64))).toBe(scan);
      jest.mocked(Date.now).mockReturnValue(now + 60_000);
      expect(unsealScanReturn(sealed!, 'a'.repeat(64))).toBeUndefined();
      expect(sealScanReturn(scan, 'a'.repeat(64))).toBeUndefined();
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('only the CAS winner can recover the QR, and the wrong browser cannot burn it', async () => {
    const scan = fragment(Date.now() + 60_000);
    const attempts = {
      create: jest.fn<void, [{ data: { sealedScanReturn?: string; returnPath: string } }]>(),
      updateMany: jest.fn().mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 }),
      findUnique: jest.fn(),
      update: jest.fn(),
    };
    const service = new WecomAuthAttemptService({
      wecomAuthAttempt: attempts,
    } as unknown as PrismaService);
    const { state, browserNonce } = await service.createAttempt({
      purpose: 'login',
      returnPath: '/attendance/scan',
      subjectUserId: null,
      scanFragment: scan,
    });
    const data = attempts.create.mock.calls[0][0].data;
    expect(JSON.stringify(data)).not.toContain(scan);
    expect(JSON.stringify(data)).not.toContain(browserNonce);
    attempts.findUnique.mockResolvedValue({ ...data, id: 'attempt-id' });
    await expect(
      service.consumeState({ state, purpose: 'login', browserNonce: 'b'.repeat(64) }),
    ).resolves.toBeNull();
    expect(attempts.updateMany).not.toHaveBeenCalled();
    const input = { state, purpose: 'login' as const, browserNonce };
    const results = await Promise.all([service.consumeState(input), service.consumeState(input)]);
    expect(results.filter((result) => result?.scanFragment === scan)).toHaveLength(1);
    expect(results.filter((result) => result === null)).toHaveLength(1);
    expect(attempts.update).toHaveBeenCalledWith({
      where: { id: 'attempt-id' },
      data: { sealedScanReturn: null },
      select: { id: true },
    });
  });
});
