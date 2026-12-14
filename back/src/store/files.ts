import { randomUUID } from 'node:crypto';
import type mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import type { FileRow } from '../db.js';
import type { FileStatus, Visibility } from '../types.js';

interface CountRow extends RowDataPacket {
  n: number;
}

export interface NewFile {
  discId: number;
  remoteFileId: string;
  filename: string;
  path: string;
  host: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string | null;
  visibility: Visibility;
}

/** A row is created only after the provider holds the bytes — no file row without a remote file. */
export async function insertFile(pool: mysql.Pool, file: NewFile): Promise<FileRow> {
  const publicId = randomUUID();
  await pool.query(
    `INSERT INTO files (public_id, disc_id, remote_file_id, filename, path, host, mime_type, size_bytes, sha256, visibility)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [publicId, file.discId, file.remoteFileId, file.filename, file.path, file.host, file.mimeType, file.sizeBytes, file.sha256, file.visibility],
  );
  const row = await getFileByPublicId(pool, publicId, true);
  if (!row) throw new Error(`file ${publicId} vanished right after insert`);
  return row;
}

export async function getFileByPublicId(pool: mysql.Pool, publicId: string, includeDeleted = false): Promise<FileRow | null> {
  const [rows] = await pool.query<FileRow[]>(
    `SELECT * FROM files WHERE public_id = ? ${includeDeleted ? '' : "AND status <> 'deleted'"} LIMIT 1`,
    [publicId],
  );
  return rows[0] ?? null;
}

export async function getFileById(pool: mysql.Pool, id: number): Promise<FileRow | null> {
  const [rows] = await pool.query<FileRow[]>('SELECT * FROM files WHERE id = ? LIMIT 1', [id]);
  return rows[0] ?? null;
}

export interface FileFilter {
  discId?: number;
  host?: string;
  path?: string;
  /** with a path: match that folder only (default) or everything beneath it */
  recursive?: boolean;
  /** default: everything except deleted */
  status?: FileStatus | 'all';
  visibility?: Visibility;
  limit: number;
  offset: number;
}

export interface FilePage {
  files: FileRow[];
  total: number;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function listFiles(pool: mysql.Pool, filter: FileFilter): Promise<FilePage> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.status === undefined) where.push("status <> 'deleted'");
  else if (filter.status !== 'all') { where.push('status = ?'); params.push(filter.status); }
  if (filter.discId !== undefined) { where.push('disc_id = ?'); params.push(filter.discId); }
  if (filter.host !== undefined) { where.push('host = ?'); params.push(filter.host); }
  if (filter.visibility !== undefined) { where.push('visibility = ?'); params.push(filter.visibility); }
  if (filter.path !== undefined) {
    if (filter.recursive) {
      where.push("(path = ? OR path LIKE CONCAT(?, '/%'))");
      const base = escapeLike(filter.path === '/' ? '' : filter.path);
      params.push(filter.path, base);
    } else {
      where.push('path = ?');
      params.push(filter.path);
    }
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [counts] = await pool.query<CountRow[]>(`SELECT COUNT(*) AS n FROM files ${clause}`, params);
  const [files] = await pool.query<FileRow[]>(
    `SELECT * FROM files ${clause} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, filter.limit, filter.offset],
  );
  return { files, total: Number(counts[0]?.n ?? 0) };
}

export async function softDeleteFile(pool: mysql.Pool, id: number): Promise<void> {
  await pool.query("UPDATE files SET status = 'deleted', deleted_at = NOW() WHERE id = ?", [id]);
}

export async function countLiveFiles(pool: mysql.Pool, discId: number): Promise<number> {
  const [rows] = await pool.query<CountRow[]>("SELECT COUNT(*) AS n FROM files WHERE disc_id = ? AND status <> 'deleted'", [discId]);
  return Number(rows[0]?.n ?? 0);
}

/** Hard delete — maintenance and tests only. The API soft-deletes. */
export async function purgeFilesOfDisc(pool: mysql.Pool, discId: number): Promise<void> {
  await pool.query('DELETE FROM files WHERE disc_id = ?', [discId]);
}
