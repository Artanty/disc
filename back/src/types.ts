/** Storage account kinds the API understands. New providers (yandex, dropbox, s3…) add a disc_type. */
export type AuthType = 'oauth2' | 'service_account';

/** Decrypted provider credentials. Sealed into discs.creds_enc at rest. */
export type Creds =
  | { kind: 'oauth2'; refreshToken: string }
  | { kind: 'service_account'; clientEmail: string; privateKey: string };

export type DiscStatus = 'active' | 'full' | 'auth_error' | 'disabled';
export type Visibility = 'private' | 'public';
export type FileStatus = 'uploading' | 'active' | 'deleted' | 'failed';

export const DISC_STATUSES = ['active', 'full', 'auth_error', 'disabled'] as const;
export const AUTH_TYPES = ['oauth2', 'service_account'] as const;

export function isAuthType(value: unknown): value is AuthType {
  return typeof value === 'string' && (AUTH_TYPES as readonly string[]).includes(value);
}
