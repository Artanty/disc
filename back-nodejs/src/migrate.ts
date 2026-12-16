import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql, { type RowDataPacket } from 'mysql2/promise';
import type { DbConfig } from './config.js';
import { retryOnConnectTimeout, SESSION_INIT_SQL, UTC_DRIVER_OPTIONS } from './db.js';

/**
 * SQL migrations in back/migrations, applied in file-name order and remembered in
 * schema_migrations. Each file runs once as a whole — MySQL DDL commits implicitly, so a
 * half-applied file must be repaired by hand; the files here are idempotent on purpose.
 */

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const LOCK_NAME = 'disc_migrate';
const FILE_RE = /^\d+_[a-z0-9-]+\.sql$/;

interface AppliedRow extends RowDataPacket {
  version: string;
  applied_at: string;
}

export interface MigrationStatus {
  version: string;
  applied_at: string | null;
}

async function ensureBookkeeping(conn: mysql.Connection): Promise<void> {
  await conn.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    VARCHAR(64) NOT NULL PRIMARY KEY,
      applied_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function migrationStatus(conn: mysql.Connection): Promise<MigrationStatus[]> {
  await ensureBookkeeping(conn);
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => FILE_RE.test(f)).sort();
  const [rows] = await conn.query<AppliedRow[]>('SELECT version, applied_at FROM schema_migrations');
  const applied = new Map(rows.map((r) => [r.version, r.applied_at]));
  return files.map((version) => ({ version, applied_at: applied.get(version) ?? null }));
}

/** Apply every pending migration. Returns the versions it applied (empty when up to date). */
export async function applyMigrations(conn: mysql.Connection): Promise<string[]> {
  const status = await migrationStatus(conn);
  const pending = status.filter((m) => m.applied_at === null).map((m) => m.version);
  if (pending.length === 0) return [];

  // one runner at a time — a deploy job and a boot may race
  const [lockRows] = await conn.query<RowDataPacket[]>('SELECT GET_LOCK(?, 30) AS ok', [LOCK_NAME]);
  if (Number(lockRows[0]?.ok) !== 1) throw new Error(`could not acquire MySQL lock ${LOCK_NAME} in 30s`);
  try {
    const done: string[] = [];
    for (const version of pending) {
      const sql = await readFile(join(MIGRATIONS_DIR, version), 'utf8');
      await conn.query(sql);
      await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
      done.push(version);
    }
    return done;
  } finally {
    await conn.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]);
  }
}

/**
 * One connection with multi-statement on — a migration file holds several statements.
 * Same strict + UTC session as the app pool.
 */
export async function openMigrationConnection(db: DbConfig): Promise<mysql.Connection> {
  const conn = await retryOnConnectTimeout(() => mysql.createConnection({
    ...db,
    multipleStatements: true,
    connectTimeout: 10_000,
    ...UTC_DRIVER_OPTIONS,
  }));
  await conn.query(SESSION_INIT_SQL);
  return conn;
}
