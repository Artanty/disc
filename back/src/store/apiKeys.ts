import type mysql from 'mysql2/promise';
import { type ResultSetHeader } from 'mysql2/promise';
import { type ApiKeyRow } from '../db.js';

export async function createApiKey(
  pool: mysql.Pool,
  input: { name: string; host: string; hash: string; prefix: string },
): Promise<number> {
  const [result] = await pool.query<ResultSetHeader>(
    'INSERT INTO api_keys (name, host, key_hash, key_prefix) VALUES (?, ?, ?, ?)',
    [input.name, input.host, input.hash, input.prefix],
  );
  return Number(result.insertId);
}

export interface ApiKeyContext {
  id: number;
  name: string;
  host: string;
}

/** Lookup by the sha256 of the presented key — the plaintext is never stored or compared. */
export async function findActiveApiKey(pool: mysql.Pool, keyHash: string): Promise<ApiKeyContext | null> {
  const [rows] = await pool.query<ApiKeyRow[]>(
    'SELECT id, name, host FROM api_keys WHERE key_hash = ? AND is_active = 1 AND revoked_at IS NULL LIMIT 1',
    [keyHash],
  );
  const row = rows[0];
  return row ? { id: row.id, name: row.name, host: row.host } : null;
}

export async function listApiKeys(pool: mysql.Pool): Promise<Omit<ApiKeyRow, 'key_hash'>[]> {
  const [rows] = await pool.query<ApiKeyRow[]>(
    'SELECT id, name, host, key_prefix, is_active, last_used_at, created_at, revoked_at FROM api_keys ORDER BY id ASC',
  );
  return rows;
}

export async function getApiKey(pool: mysql.Pool, id: number): Promise<ApiKeyContext | null> {
  const [rows] = await pool.query<ApiKeyRow[]>('SELECT id, name, host FROM api_keys WHERE id = ? LIMIT 1', [id]);
  const row = rows[0];
  return row ? { id: row.id, name: row.name, host: row.host } : null;
}

export async function revokeApiKey(pool: mysql.Pool, id: number): Promise<boolean> {
  const [result] = await pool.query<ResultSetHeader>(
    'UPDATE api_keys SET is_active = 0, revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL',
    [id],
  );
  return result.affectedRows > 0;
}

export async function touchApiKey(pool: mysql.Pool, id: number): Promise<void> {
  await pool.query('UPDATE api_keys SET last_used_at = NOW() WHERE id = ?', [id]);
}

/** Maintenance and tests only. */
export async function hardDeleteApiKeysNamed(pool: mysql.Pool, namePrefix: string): Promise<void> {
  await pool.query('DELETE FROM api_keys WHERE name LIKE ?', [`${namePrefix}%`]);
}
