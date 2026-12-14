import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import type mysql from 'mysql2/promise';
import type { AppContext } from '../context.js';
import { type DiscRow, isoUtc, type FileRow } from '../db.js';
import { HttpError } from '../errors.js';
import { getFileByPublicId } from '../store/files.js';
import type { FileStatus, Visibility } from '../types.js';

/**
 * The disc an upload goes to when the caller does not choose: active, with room for the
 * file when the quota is known, highest priority first, then the most free space.
 */
export async function pickDisc(pool: mysql.Pool, discTypes: string[], sizeBytes: number): Promise<DiscRow | null> {
  if (discTypes.length === 0) return null;
  const [rows] = await pool.query<DiscRow[]>(
    `SELECT * FROM discs
     WHERE status = 'active' AND disc_type IN (${discTypes.map(() => '?').join(',')})
       AND (quota_total_bytes IS NULL OR quota_total_bytes - quota_used_bytes >= ?)
     ORDER BY priority DESC, (quota_total_bytes - quota_used_bytes) DESC, id ASC
     LIMIT 1`,
    [...discTypes, sizeBytes],
  );
  return rows[0] ?? null;
}

export interface FileJson {
  id: number;
  publicId: string;
  discId: number;
  filename: string;
  path: string;
  host: string | null;
  mimeType: string | null;
  sizeBytes: number;
  sha256: string | null;
  visibility: Visibility;
  status: FileStatus;
  metadata: unknown;
  createdAt: string | null;
  updatedAt: string | null;
  deletedAt: string | null;
  downloadUrl: string;
}

export function fileJson(row: FileRow, apiPrefix: string): FileJson {
  return {
    id: row.id,
    publicId: row.public_id,
    discId: row.disc_id,
    filename: row.filename,
    path: row.path,
    host: row.host,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    visibility: row.visibility,
    status: row.status,
    metadata: row.metadata ?? null,
    createdAt: isoUtc(row.created_at),
    updatedAt: isoUtc(row.updated_at),
    deletedAt: isoUtc(row.deleted_at),
    downloadUrl: `${apiPrefix}/files/${row.public_id}/download`,
  };
}

export async function getFileOrThrow(ctx: AppContext, publicId: string | undefined): Promise<FileRow> {
  const row = publicId ? await getFileByPublicId(ctx.pool, publicId, true) : null;
  if (!row) throw new HttpError(404, 'file_not_found', 'No file has that id.');
  if (row.status === 'deleted') throw new HttpError(404, 'file_deleted', 'The file was deleted.');
  return row;
}

/** A stored name is a name, not a path: keep the last segment, drop control characters. */
export function sanitizeFilename(original: string): string {
  const base = original.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 255);
  return cleaned || 'file';
}

/** Pass-through stream that hashes the bytes on their way to the provider. */
export function createHashingStream(): { stream: Transform; digestHex: () => string } {
  const hash = createHash('sha256');
  const stream = new Transform({
    transform(chunk: Buffer, _enc, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  return { stream, digestHex: () => hash.digest('hex') };
}
