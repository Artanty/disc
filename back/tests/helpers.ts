import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Application } from 'express';
import type mysql from 'mysql2/promise';
import { type RowDataPacket } from 'mysql2/promise';
import { loadConfig, loadDbConfig, type Config, type Env } from '../src/config.js';
import { createAppContext, type AppContext } from '../src/context.js';
import { createDbPool } from '../src/db.js';
import { HttpError } from '../src/errors.js';
import type { GoogleOauth } from '../src/googleOauth.js';
import { ProviderError } from '../src/providers/errors.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { DiscRef, InspectResult, OpenedFile, StorageProvider, UploadInput, UploadResult } from '../src/providers/types.js';
import { hardDeleteApiKeysNamed } from '../src/store/apiKeys.js';

export const TEST_ADMIN_TOKEN = 'test-admin-token';
/** disc_type used only by tests, so test rows never mix with real accounts */
export const TEST_DISC_TYPE = 'gfake';

/** An in-memory stand-in for Google Drive. Refresh token `rt:<email>` names the account. */
export class FakeProvider implements StorageProvider {
  store = new Map<string, Buffer>();
  folders = new Map<string, string>();
  disconnected: string[] = [];
  calls: string[] = [];
  totalBytes = 4096;
  /** when set, the next upload / remove throws this */
  failWith: Error | null = null;
  private seq = 0;

  private account(disc: DiscRef): string {
    return disc.creds.kind === 'oauth2' ? disc.creds.refreshToken.slice(3) : disc.creds.clientEmail;
  }

  private usedBytes(): number {
    let n = 0;
    for (const bytes of this.store.values()) n += bytes.length;
    return n;
  }

  async inspect(disc: DiscRef): Promise<InspectResult> {
    this.calls.push('inspect');
    if (disc.creds.kind === 'oauth2' && disc.creds.refreshToken.startsWith('rt:dead')) {
      throw new ProviderError(502, 'disc_auth_error', 'inspect: Google rejected the stored credentials — reconnect the account.', 'auth_error');
    }
    return { accEmail: this.account(disc), quotaTotalBytes: this.totalBytes, quotaUsedBytes: this.usedBytes() };
  }

  async ensureFolder(disc: DiscRef, name: string): Promise<string> {
    this.calls.push('ensureFolder');
    const id = `folder:${this.account(disc)}:${name}`;
    this.folders.set(this.account(disc), id);
    return id;
  }

  async upload(_disc: DiscRef, input: UploadInput): Promise<UploadResult> {
    this.calls.push(`upload:${input.folderId ?? ''}/${input.filename}`);
    if (this.failWith) {
      const err = this.failWith;
      this.failWith = null;
      throw err;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of input.body) chunks.push(Buffer.from(chunk as Buffer));
    const bytes = Buffer.concat(chunks);
    const remoteFileId = `remote-${++this.seq}`;
    this.store.set(remoteFileId, bytes);
    return { remoteFileId, sizeBytes: bytes.length, mimeType: input.mimeType };
  }

  async openRead(_disc: DiscRef, remoteFileId: string): Promise<OpenedFile> {
    const bytes = this.store.get(remoteFileId);
    if (!bytes) throw new ProviderError(404, 'remote_file_missing', 'download: the file no longer exists.', null);
    return { stream: Readable.from([bytes]), sizeBytes: bytes.length, mimeType: null, filename: null };
  }

  async remove(_disc: DiscRef, remoteFileId: string): Promise<void> {
    if (this.failWith) {
      const err = this.failWith;
      this.failWith = null;
      throw err;
    }
    this.store.delete(remoteFileId);
  }

  async disconnect(disc: DiscRef): Promise<void> {
    this.disconnected.push(this.account(disc));
  }
}

/** Codes are the account email: `code@domain` -> refresh token `rt:code@domain`. */
export class FakeOauth implements GoogleOauth {
  exchanges = 0;

  buildAuthUrl(state: string): string {
    return `http://consent.test/authorize?state=${state}`;
  }

  async exchangeCode(code: string): Promise<{ refreshToken: string | null }> {
    this.exchanges += 1;
    if (code === 'bad') {
      throw new HttpError(400, 'invalid_oauth_code', 'The Google authorization code is invalid or already used — start the connect again.');
    }
    if (code === 'none') return { refreshToken: null };
    return { refreshToken: `rt:${code}` };
  }
}

export function isDbConfigured(): boolean {
  try {
    return loadDbConfig().host !== '';
  } catch {
    return false;
  }
}

export interface Harness {
  ctx: AppContext;
  pool: mysql.Pool;
  config: Config;
  provider: FakeProvider;
  oauth: FakeOauth;
  tmpDir: string;
  /** highest disc_events id when the harness was made — everything above it is the run's */
  eventFloor: number;
}

async function newestEventId(pool: mysql.Pool): Promise<number> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT COALESCE(MAX(id), 0) AS id FROM disc_events');
  return Number(rows[0]?.id ?? 0);
}

/**
 * Remove every row a test could have left behind. With `eventFloor`, also the events whose
 * disc the test itself removed through the API: the FK sets their disc_id to NULL, so the
 * disc lookup below cannot see them.
 */
export async function purgeTestRows(pool: mysql.Pool, eventFloor = Number.MAX_SAFE_INTEGER): Promise<void> {
  const [discs] = await pool.query<RowDataPacket[]>("SELECT id FROM discs WHERE disc_type = ? OR acc_email LIKE '%@test.invalid'", [TEST_DISC_TYPE]);
  for (const disc of discs) {
    await pool.query('DELETE FROM disc_events WHERE disc_id = ?', [disc.id]);
    await pool.query('DELETE FROM files WHERE disc_id = ?', [disc.id]);
  }
  await pool.query("DELETE FROM discs WHERE disc_type = ? OR acc_email LIKE '%@test.invalid'", [TEST_DISC_TYPE]);
  await pool.query(
    `DELETE FROM disc_events WHERE id > ?
       AND (message LIKE '%@test.invalid'
            OR (disc_id IS NULL AND file_id IS NULL AND api_key_id IS NULL AND message IS NULL))`,
    [eventFloor],
  );
  await hardDeleteApiKeysNamed(pool, 'test-');
}

/** Real database from PRJ_DB_* rows, fake provider + oauth, throwaway encryption key. Purges on make and on close. */
export async function makeHarness(options: { prefix?: string; adminToken?: string } = {}): Promise<Harness> {
  loadDbConfig(); // reads back/.env into process.env — before it is copied below
  const env: Env = {
    ...process.env,
    PRJ_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    PRJ_ADMIN_TOKEN: options.adminToken === undefined ? TEST_ADMIN_TOKEN : options.adminToken,
    HST_API_PREFIX: options.prefix ?? '',
  };
  const config = loadConfig(env);
  const pool = createDbPool(config.db, 4);
  await purgeTestRows(pool);
  const tmpDir = await mkdtemp(join(tmpdir(), 'disc-test-'));
  const provider = new FakeProvider();
  const oauth = new FakeOauth();
  const registry = new ProviderRegistry();
  registry.register(TEST_DISC_TYPE, provider);
  registry.register('google', provider);
  const ctx = createAppContext(config, pool, { providers: registry, oauth, tmpDir });
  return { ctx, pool, config, provider, oauth, tmpDir, eventFloor: await newestEventId(pool) };
}

export async function closeHarness(h: Harness): Promise<void> {
  try {
    // event rows are written fire-and-forget: give the last request's write a moment to land
    await new Promise((resolve) => setTimeout(resolve, 200));
    await purgeTestRows(h.pool, h.eventFloor);
  } finally {
    await h.pool.end();
    await rm(h.tmpDir, { recursive: true, force: true });
  }
}

export async function startServer(app: Application): Promise<{ url: string; close: () => Promise<void> }> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

export interface ApiCall {
  key?: string;
  admin?: string;
  body?: unknown;
  raw?: Buffer | string | Blob | FormData;
  headers?: Record<string, string>;
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  bytes: Buffer;
  text: string;
  json: any;
}

export async function call(base: string, method: string, path: string, init: ApiCall = {}): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(init.headers ?? {}) };
  if (init.key) headers['x-api-key'] = init.key;
  if (init.admin) headers['x-admin-token'] = init.admin;
  let body = init.raw;
  if (init.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(init.body);
  }
  const res = await fetch(base + path, { method, headers, body, redirect: 'manual' });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, bytes, text, json };
}

export function uploadForm(bytes: Buffer | string, filename: string, type: string, fields: Record<string, string> = {}): FormData {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), filename);
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  return form;
}

/** A route feature in the feat js-node entry shape. */
export const PING_FEATURE = `
export const kind = 'route';
export const defaultMount = '/ping';
export const routes = { 'GET /': (req, res) => res.json({ pong: true }) };`;

export interface FakeFeature {
  src: string;
  /** env rows the fake catalog marks as required for the feature */
  requiredEnvs?: string[];
}

/**
 * Enough of a feat host for the vendored backend-slots loader: /catalog.json,
 * /manifest.json and the js-node module of each feature.
 */
export function fakeFeatHost(features: Record<string, FakeFeature>): typeof fetch {
  const implement = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/catalog.json')) {
      const catalog = { features: {} as Record<string, unknown> };
      for (const [id, feature] of Object.entries(features)) {
        catalog.features[id] = {
          latest: 'v1',
          versions: { v1: { envs: (feature.requiredEnvs ?? []).map((name) => ({ name, required: true })), namespaces: ['js-node'] } },
        };
      }
      return new Response(JSON.stringify(catalog), { status: 200 });
    }
    if (url.endsWith('/manifest.json')) {
      const manifest = { features: Object.fromEntries(Object.keys(features).map((id) => [id, { latest: 'v1' }])) };
      return new Response(JSON.stringify(manifest), { status: 200 });
    }
    const id = /\/([a-z0-9-]+)\/v1\/js-node\/\1\.js$/.exec(url)?.[1];
    if (id && features[id]) return new Response(features[id].src, { status: 200 });
    return new Response('not found', { status: 404 });
  };
  return implement as typeof fetch;
}
