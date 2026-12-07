import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const WECOM_SCAN_PATH = '/attendance/scan';
export const WECOM_SCAN_FRAGMENT =
  /^#v2\.[A-Za-z0-9_-]{8,64}\.([0-9a-z]{1,10})\.[A-Za-z0-9_-]{22}$/u;

function isLive(fragment: string): boolean {
  const match = WECOM_SCAN_FRAGMENT.exec(fragment);
  if (!match) return false;
  const expiry = Number.parseInt(match[1], 36) * 1000;
  return Number.isSafeInteger(expiry) && expiry > Date.now();
}

function key(nonce: string): Buffer {
  return createHash('sha256').update('srvf:wecom:scan-return:v1:').update(nonce).digest();
}

/** The HttpOnly nonce is not in the attempt table; the table alone cannot recover the QR. */
export function sealScanReturn(fragment: string | undefined, nonce: string): string | undefined {
  if (!fragment || !isLive(fragment)) return undefined;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(nonce), iv);
  const encrypted = Buffer.concat([cipher.update(fragment, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

export function unsealScanReturn(sealed: string | null, nonce: string): string | undefined {
  if (!sealed) return undefined;
  try {
    const box = Buffer.from(sealed, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key(nonce), box.subarray(0, 12));
    decipher.setAuthTag(box.subarray(12, 28));
    const fragment = Buffer.concat([decipher.update(box.subarray(28)), decipher.final()]).toString(
      'utf8',
    );
    return isLive(fragment) ? fragment : undefined;
  } catch {
    return undefined;
  }
}
