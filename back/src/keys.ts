import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const KEY_PREFIX = 'disc_';

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface NewApiKey {
  /** plaintext — shown once, never stored */
  key: string;
  /** sha256 of the plaintext — the only thing persisted */
  hash: string;
  /** first chars of the plaintext, to recognise a key in listings */
  prefix: string;
}

/** 192 bits of entropy behind a recognisable prefix. */
export function generateApiKey(): NewApiKey {
  const key = `${KEY_PREFIX}${randomBytes(24).toString('base64url')}`;
  return { key, hash: sha256Hex(key), prefix: key.slice(0, 12) };
}

/** Constant-time compare; a length mismatch is a plain false. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
