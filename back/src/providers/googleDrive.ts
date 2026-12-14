import type { Readable } from 'node:stream';
import { drive } from '@googleapis/drive';
import { JWT, OAuth2Client, type AuthClient } from 'google-auth-library';
import { HttpError } from '../errors.js';
import { ProviderError } from './errors.js';
import type { DiscRef, InspectResult, OpenedFile, StorageProvider, UploadInput, UploadResult } from './types.js';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const SERVICE_ACCOUNT_SCOPES = ['https://www.googleapis.com/auth/drive'];

interface GApiError extends Error {
  code?: number;
  status?: number;
  errors?: { reason?: string; message?: string }[];
  response?: { status?: number; data?: { error?: string } };
}

/** HTTP status + status the disc should get, from a googleapis failure. */
function translate(err: unknown, what: string): ProviderError {
  if (err instanceof HttpError) return err instanceof ProviderError ? err : new ProviderError(err.status, err.code, err.message, null, err.details);
  const e = (err ?? {}) as GApiError;
  const status = Number(e.code ?? e.status ?? e.response?.status ?? 0);
  const reason = e.errors?.[0]?.reason ?? e.response?.data?.error ?? '';
  const text = String(e.message ?? err);
  const detail = { provider: 'google', status, reason, message: text };

  if (status === 404 || reason === 'notFound') {
    return new ProviderError(404, 'remote_file_missing', `${what}: the file no longer exists on Google Drive.`, null, detail);
  }
  if (status === 401 || /authError|invalid_grant|unauthorized_client|invalid_client/i.test(reason)
    || /invalid_grant|Invalid Credentials|unauthorized_client/i.test(text)) {
    return new ProviderError(502, 'disc_auth_error', `${what}: Google rejected the stored credentials — reconnect the account.`, 'auth_error', detail);
  }
  if (/storageQuotaExceeded/i.test(reason) || /storageQuotaExceeded|storage quota|do not have storage quota/i.test(text)) {
    return new ProviderError(507, 'disc_full', `${what}: the Google account has no storage left.`, 'full', detail);
  }
  if (status === 403) {
    return new ProviderError(502, 'disc_access_denied', `${what}: Google Drive refused access (403).`, null, detail);
  }
  return new ProviderError(502, 'storage_provider_error', `${what}: Google Drive request failed.`, null, detail);
}

function toBytes(value: string | number | null | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function escapeQuery(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** The generated client types `auth` narrowly; any AuthClient (OAuth2Client, JWT) works there. */
const driveAuth = (auth: AuthClient): OAuth2Client => auth as OAuth2Client;

export function createGoogleDriveProvider(google: { clientId: string; clientSecret: string }): StorageProvider {
  /** oauth2 = the connected user (files are theirs, quota is theirs); service_account = a JWT client. */
  function clientFor(disc: DiscRef): AuthClient {
    if (disc.creds.kind === 'oauth2') {
      if (!google.clientId || !google.clientSecret) {
        throw new HttpError(503, 'google_oauth_not_configured', 'PRJ_GOOGLE_CLIENT_ID and PRJ_GOOGLE_CLIENT_SECRET are not set.');
      }
      const oauth2 = new OAuth2Client({ clientId: google.clientId, clientSecret: google.clientSecret });
      oauth2.setCredentials({ refresh_token: disc.creds.refreshToken });
      return oauth2;
    }
    return new JWT({ email: disc.creds.clientEmail, key: disc.creds.privateKey, scopes: SERVICE_ACCOUNT_SCOPES });
  }

  const serviceFor = (disc: DiscRef) => drive({ version: 'v3', auth: driveAuth(clientFor(disc)) });

  async function userEmail(auth: AuthClient): Promise<string | undefined> {
    const { token } = await auth.getAccessToken();
    if (!token) return undefined;
    const res = await fetch(USERINFO_URL, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return undefined;
    return ((await res.json()) as { email?: string }).email;
  }

  return {
    async inspect(disc): Promise<InspectResult> {
      const auth = clientFor(disc);
      let email: string | undefined;
      let total: number | null = null;
      let used: number | null = null;
      try {
        const about = await serviceFor(disc).about.get({ fields: 'user(emailAddress),storageQuota(limit,usage)' });
        email = about.data.user?.emailAddress ?? undefined;
        total = toBytes(about.data.storageQuota?.limit);
        used = toBytes(about.data.storageQuota?.usage);
      } catch (err) {
        // oauth2 with a narrow scope may be refused about() — userinfo then names the account.
        // Anything else (service account with a bad key, revoked refresh token, network) is fatal.
        const e = (err ?? {}) as GApiError;
        const status = Number(e.code ?? e.response?.status ?? 0);
        const soft = disc.creds.kind === 'oauth2' && (status === 403 || status === 404);
        if (!soft) throw translate(err, 'inspect');
      }
      try {
        if (!email && disc.creds.kind === 'oauth2') email = await userEmail(auth);
      } catch (err) {
        throw translate(err, 'inspect');
      }
      if (!email && disc.creds.kind === 'service_account') email = disc.creds.clientEmail;
      if (!email) {
        throw new ProviderError(502, 'account_identity_unavailable', 'inspect: Google did not report an account email.', null);
      }
      return { accEmail: email.trim().toLowerCase(), quotaTotalBytes: total, quotaUsedBytes: used };
    },

    async ensureFolder(disc, name): Promise<string> {
      try {
        const service = serviceFor(disc);
        // with drive.file only app-created files are visible, so a name match is "the folder we made"
        const list = await service.files.list({
          q: `mimeType='${FOLDER_MIME}' and name='${escapeQuery(name)}' and trashed=false`,
          fields: 'files(id,name)',
          pageSize: 5,
          includeItemsFromAllDrives: true,
          supportsAllDrives: true,
        });
        const existing = list.data.files?.find((f) => f.name === name);
        if (existing?.id) return existing.id;
        const created = await service.files.create({ requestBody: { name, mimeType: FOLDER_MIME }, fields: 'id' });
        if (!created.data.id) throw new Error('folder create returned no id');
        return created.data.id;
      } catch (err) {
        throw translate(err, 'ensureFolder');
      }
    },

    async upload(disc, input: UploadInput): Promise<UploadResult> {
      try {
        const res = await serviceFor(disc).files.create({
          requestBody: { name: input.filename, ...(input.folderId ? { parents: [input.folderId] } : {}) },
          media: { mimeType: input.mimeType, body: input.body },
          fields: 'id,size,mimeType',
          supportsAllDrives: true,
        });
        if (!res.data.id) throw new Error('upload returned no file id');
        return {
          remoteFileId: res.data.id,
          sizeBytes: toBytes(res.data.size) ?? input.sizeBytes,
          mimeType: res.data.mimeType ?? null,
        };
      } catch (err) {
        throw translate(err, 'upload');
      }
    },

    async openRead(disc, remoteFileId): Promise<OpenedFile> {
      let service: ReturnType<typeof serviceFor>;
      try {
        service = serviceFor(disc);
      } catch (err) {
        throw translate(err, 'download');
      }
      try {
        // metadata first: proves access while an error status can still be sent
        const meta = await service.files.get({ fileId: remoteFileId, fields: 'name,size,mimeType', supportsAllDrives: true });
        const res = await service.files.get(
          { fileId: remoteFileId, alt: 'media', acknowledgeAbuse: true, supportsAllDrives: true },
          { responseType: 'stream' },
        );
        return {
          stream: res.data as Readable,
          sizeBytes: toBytes(meta.data.size),
          mimeType: meta.data.mimeType ?? null,
          filename: meta.data.name ?? null,
        };
      } catch (err) {
        throw translate(err, 'download');
      }
    },

    async remove(disc, remoteFileId): Promise<void> {
      try {
        await serviceFor(disc).files.delete({ fileId: remoteFileId, supportsAllDrives: true });
      } catch (err) {
        const failure = translate(err, 'delete');
        if (failure.status === 404) return; // already gone
        throw failure;
      }
    },

    async disconnect(disc) {
      if (disc.creds.kind !== 'oauth2') return;
      const res = await fetch(REVOKE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: disc.creds.refreshToken }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`token revoke failed: HTTP ${res.status}`);
    },
  };
}
