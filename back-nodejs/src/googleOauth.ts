import { OAuth2Client } from 'google-auth-library';
import type { GoogleConfig } from './config.js';
import { HttpError } from './errors.js';

/**
 * The Google side of "connect an account". ONE oauth client serves every connected
 * account: each account authorizes the same app once and gets its own refresh token.
 */
export interface GoogleOauth {
  /** consent-screen URL; `state` is echoed back by Google on the callback */
  buildAuthUrl(state: string): string;
  /** authorization code -> long-lived refresh token (null when Google withheld one) */
  exchangeCode(code: string): Promise<{ refreshToken: string | null }>;
}

export function createGoogleOauth(google: GoogleConfig): GoogleOauth {
  const assertConfigured = (): void => {
    if (!google.clientId || !google.clientSecret) {
      throw new HttpError(503, 'google_oauth_not_configured', 'PRJ_GOOGLE_CLIENT_ID and PRJ_GOOGLE_CLIENT_SECRET are not set.');
    }
  };
  const client = () => new OAuth2Client({ clientId: google.clientId, clientSecret: google.clientSecret, redirectUri: google.redirectUri });

  return {
    buildAuthUrl(state) {
      assertConfigured();
      return client().generateAuthUrl({
        // offline: a refresh token comes back; consent: it comes back every time, not only the first
        access_type: 'offline',
        prompt: 'consent',
        include_granted_scopes: true,
        scope: google.scopes,
        state,
      });
    },

    async exchangeCode(code) {
      assertConfigured();
      try {
        const { tokens } = await client().getToken(code);
        return { refreshToken: tokens.refresh_token ?? null };
      } catch (err) {
        const data = (err as { response?: { data?: { error?: string } } } | null)?.response?.data;
        if (data?.error === 'invalid_grant') {
          throw new HttpError(400, 'invalid_oauth_code', 'The Google authorization code is invalid or already used — start the connect again.');
        }
        throw new HttpError(502, 'google_token_exchange_failed', 'Google did not exchange the authorization code.', data ?? undefined);
      }
    },
  };
}
