import mysql, { type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { type Connection as CoreConnection } from 'mysql2';
import type { DbConfig } from './config.js';
import type { AuthType, DiscStatus, FileStatus, Visibility } from './types.js';

/**
 * Every session: strict mode (the server default would silently coerce bad values) and
 * UTC clocks (the server's are MSK). With the session in UTC, DATETIME columns hold UTC
 * and `dateStrings` hands them back verbatim.
 */
export const SESSION_INIT_SQL = "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION', time_zone = '+00:00'";

/** Driver options that match: Date params in UTC, DATETIME columns back as plain strings. */
export const UTC_DRIVER_OPTIONS: { timezone: 'Z'; dateStrings: ('DATETIME' | 'TIMESTAMP' | 'DATE')[] } = {
  timezone: 'Z',
  dateStrings: ['DATETIME'],
};

const CONNECT_RETRY_DELAY_MS = 1_000;

/**
 * Opening a connection to the remote MySQL stalls now and then (a connect that never
 * completes). A retry has always been enough. ETIMEDOUT is only ever raised while
 * connecting — no read timeout is configured — so nothing has been sent and a retry
 * cannot repeat a write.
 */
export async function retryOnConnectTimeout<T>(open: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await open();
    } catch (err) {
      lastError = err;
      if ((err as { code?: string } | null)?.code !== 'ETIMEDOUT' || attempt === attempts) throw err;
      console.warn(`[disc] database connect timed out (attempt ${attempt} of ${attempts}) — retrying`);
      await new Promise((resolve) => setTimeout(resolve, CONNECT_RETRY_DELAY_MS));
    }
  }
  throw lastError;
}

/** Every query or acquisition goes through the connect retry. */
function withConnectRetry(pool: mysql.Pool): mysql.Pool {
  return new Proxy(pool, {
    get(target, property, receiver) {
      if (property === 'query') {
        return (sql: string, params?: unknown[]) => retryOnConnectTimeout(() => target.query(sql, params));
      }
      if (property === 'getConnection') {
        return () => retryOnConnectTimeout(() => target.getConnection());
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** One pool per process. */
export function createDbPool(db: DbConfig, poolSize = 10): mysql.Pool {
  const pool = mysql.createPool({
    host: db.host,
    port: db.port,
    database: db.database,
    user: db.user,
    password: db.password,
    connectionLimit: poolSize,
    maxIdle: poolSize,
    // the server drops idle connections after 60s (wait_timeout) — retire them first
    idleTimeout: 30_000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10_000,
    connectTimeout: 10_000,
    ...UTC_DRIVER_OPTIONS,
  });
  // the pool emits the underlying callback connection, not the promise wrapper
  pool.on('connection', (conn) => {
    (conn as unknown as CoreConnection).query(SESSION_INIT_SQL, () => {});
  });
  pool.pool.on('error', (err: unknown) => console.error('[disc] idle pool connection error', err));
  return withConnectRetry(pool);
}

/**
 * Hold one connection open. The server drops idle connections after 60s, and every new
 * connection is a chance to hit the stall above — so a quiet `SELECT 1` every 25s keeps
 * one live connection ready for the next request. Returns the stop function.
 */
export function keepPoolWarm(pool: mysql.Pool, intervalMs = 25_000): () => void {
  const timer = setInterval(() => {
    pool.query('SELECT 1').catch(() => {});
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/** Run `body` in one transaction; rolls back on any throw, always releases the connection. */
export async function withTransaction<T>(pool: mysql.Pool, body: (conn: mysql.PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const out = await body(conn);
    await conn.commit();
    return out;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    conn.release();
  }
}

export async function insertId(conn: mysql.PoolConnection, sql: string, params: unknown[]): Promise<number> {
  const [result] = await conn.query<ResultSetHeader>(sql, params);
  return Number(result.insertId);
}

export interface DiscRow extends RowDataPacket {
  id: number;
  name: string | null;
  acc_email: string;
  acc_pass_enc: string | null;
  disc_type: string;
  auth_type: AuthType;
  creds_enc: string;
  root_folder_id: string | null;
  avatar_id: string | null;
  quota_total_bytes: number | null;
  quota_used_bytes: number;
  priority: number;
  status: DiscStatus;
  last_error: string | null;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface FileRow extends RowDataPacket {
  id: number;
  public_id: string;
  disc_id: number;
  remote_file_id: string;
  filename: string;
  path: string;
  host: string | null;
  mime_type: string | null;
  size_bytes: number;
  sha256: string | null;
  visibility: Visibility;
  metadata: unknown;
  status: FileStatus;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface ApiKeyRow extends RowDataPacket {
  id: number;
  name: string;
  host: string;
  key_hash: string;
  key_prefix: string;
  is_active: 0 | 1;
  last_used_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

/** 'YYYY-MM-DD HH:mm:ss' (UTC, as stored) -> 'YYYY-MM-DDTHH:mm:ssZ'; NULL passes through. */
export function isoUtc(value: string | null): string | null {
  return value === null ? null : `${value.replace(' ', 'T')}Z`;
}
