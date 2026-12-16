import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = dirname(fileURLToPath(import.meta.url));
let loaded = false;

function loadDotenv(): void {
  if (loaded) return;
  loaded = true;
  // anchored on back/, not the cwd — scripts and services start from anywhere.
  // compiled dist/src/ adds one more level, so fall back to the repo/slot root.
  const candidates = [join(here, '..', '.env'), join(here, '..', '..', '.env')];
  const envPath = candidates.find((p) => existsSync(p));
  if (envPath) dotenv.config({ path: envPath, quiet: true });
}

export type Env = Record<string, string | undefined>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * safe api v2 row reader: PRJ_<NAME> first, unprefixed fallback for local dev
 * (same `_prj` rule as noy@back and seer@back).
 */
export function prj(env: Env, name: string): string {
  return (env[`PRJ_${name}`] ?? env[name] ?? '').trim();
}

function intOr(raw: string | undefined, fallback: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 'disc', '/disc', '/disc/' -> '/disc'; unset -> '' (routes live at the root). */
export function normalizePrefix(raw: string | undefined): string {
  const p = (raw ?? '').trim().replace(/\/+$/, '');
  if (!p) return '';
  return p.startsWith('/') ? p : `/${p}`;
}

/** 64 hex chars or 32-byte base64 -> those bytes; anything else -> sha256 of the text. */
export function parseEncryptionKey(raw: string): Buffer {
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(raw)) {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) return decoded;
  }
  return createHash('sha256').update(raw, 'utf8').digest();
}

export interface DbConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
}

export function loadDbConfig(env: Env = process.env): DbConfig {
  loadDotenv();
  const db: DbConfig = {
    host: prj(env, 'DB_HOST'),
    port: intOr(prj(env, 'DB_PORT'), 3306),
    database: prj(env, 'DB_DATABASE'),
    user: prj(env, 'DB_USERNAME'),
    password: prj(env, 'DB_PASSWORD'),
  };
  const missing = (['DB_HOST', 'DB_DATABASE', 'DB_USERNAME'] as const).filter((name) => prj(env, name) === '');
  if (missing.length > 0) {
    throw new ConfigError(`missing env rows: ${missing.map((name) => `PRJ_${name}`).join(', ')}`);
  }
  return db;
}

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string[];
  rootFolderName: string;
}

export interface Config {
  /** HST_PORT, else PORT (Render sets it), else 3021 */
  port: number;
  /** HST_API_PREFIX — '' when the service lives at the root */
  apiPrefix: string;
  db: DbConfig;
  /** 32 bytes — seals disc creds and account passwords */
  encryptionKey: Buffer;
  /** '' disables every admin route */
  adminToken: string;
  /** public origin of this backend, no trailing slash */
  baseUrl: string;
  google: GoogleConfig;
  uploadMaxBytes: number;
  /** lifetime of a pending /auth/google/start -> callback handshake */
  oauthStateTtlMs: number;
  dbPoolSize: number;
}

export const DEFAULT_GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
];

export function loadConfig(env: Env = process.env): Config {
  loadDotenv();
  const db = loadDbConfig(env);
  const port = intOr(env.HST_PORT, intOr(env.PORT, 3021));
  const apiPrefix = normalizePrefix(env.HST_API_PREFIX);
  const keyRaw = prj(env, 'ENCRYPTION_KEY');
  if (!keyRaw) throw new ConfigError('missing env row: PRJ_ENCRYPTION_KEY (openssl rand -hex 32)');
  const baseUrl = (prj(env, 'BASE_URL') || `http://localhost:${port}`).replace(/\/+$/, '');
  const scopes = prj(env, 'GOOGLE_SCOPES')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (scopes.length === 0) scopes.push(...DEFAULT_GOOGLE_SCOPES);

  return {
    port,
    apiPrefix,
    db,
    encryptionKey: parseEncryptionKey(keyRaw),
    adminToken: prj(env, 'ADMIN_TOKEN'),
    baseUrl,
    google: {
      clientId: prj(env, 'GOOGLE_CLIENT_ID'),
      clientSecret: prj(env, 'GOOGLE_CLIENT_SECRET'),
      redirectUri:
        prj(env, 'GOOGLE_REDIRECT_URI') || `${baseUrl}${apiPrefix}/auth/google/callback`,
      scopes,
      rootFolderName: prj(env, 'GOOGLE_ROOT_FOLDER_NAME') || 'DISC',
    },
    uploadMaxBytes: intOr(prj(env, 'UPLOAD_MAX_BYTES'), 1024 * 1024 * 1024),
    oauthStateTtlMs: intOr(prj(env, 'OAUTH_STATE_TTL_MS'), 10 * 60 * 1000),
    dbPoolSize: intOr(prj(env, 'DB_POOL_SIZE'), 10),
  };
}
