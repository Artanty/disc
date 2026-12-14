import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

/** Thrown when a sealed value cannot be opened — wrong key, or the row was tampered with. */
export class DecryptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DecryptError';
  }
}

/**
 * AES-256-GCM. `aad` binds the ciphertext to its place (`disc:12:creds`), so a sealed value
 * copied into another row or column refuses to open.
 * Output: `v1.<iv hex>.<tag hex>.<ciphertext base64url>`.
 */
export function seal(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('hex'), cipher.getAuthTag().toString('hex'), enc.toString('base64url')].join('.');
}

export function open(sealed: string, key: Buffer, aad: string): string {
  const [version, ivHex, tagHex, data] = sealed.split('.');
  if (version !== VERSION || !ivHex || !tagHex || !data) {
    throw new DecryptError('malformed sealed value');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(data, 'base64url'), decipher.final()]).toString('utf8');
  } catch {
    throw new DecryptError('cannot open sealed value — ENCRYPTION_KEY changed or the row was tampered with');
  }
}

export function sealJson(value: unknown, key: Buffer, aad: string): string {
  return seal(JSON.stringify(value), key, aad);
}

export function openJson<T>(sealed: string, key: Buffer, aad: string): T {
  return JSON.parse(open(sealed, key, aad)) as T;
}
