import type mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';

export interface DiscEvent {
  discId?: number;
  fileId?: number;
  apiKeyId?: number;
  action: 'connect' | 'sync' | 'upload' | 'download' | 'delete' | 'disconnect';
  ok: boolean;
  message?: string | null;
}

/** Audit trail per disc. Fire-and-forget by design — a failed log line must never fail a request. */
export function logEvent(pool: mysql.Pool, event: DiscEvent): void {
  pool.query(
    'INSERT INTO disc_events (disc_id, file_id, api_key_id, action, ok, message) VALUES (?, ?, ?, ?, ?, ?)',
    [event.discId ?? null, event.fileId ?? null, event.apiKeyId ?? null, event.action, event.ok ? 1 : 0, event.message ?? null],
  ).catch((err: unknown) => console.error('[disc] could not write disc_events row', err));
}

export interface EventRow extends RowDataPacket {
  id: number;
  disc_id: number | null;
  file_id: number | null;
  api_key_id: number | null;
  action: string;
  ok: number;
  message: string | null;
  created_at: string;
}

export async function listEvents(pool: mysql.Pool, filter: { discId?: number; limit: number }): Promise<EventRow[]> {
  const params: unknown[] = [];
  let clause = '';
  if (filter.discId !== undefined) { clause = 'WHERE disc_id = ?'; params.push(filter.discId); }
  const [rows] = await pool.query<EventRow[]>(
    `SELECT * FROM disc_events ${clause} ORDER BY id DESC LIMIT ?`,
    [...params, filter.limit],
  );
  return rows;
}

export async function purgeEventsOfDisc(pool: mysql.Pool, discId: number): Promise<void> {
  await pool.query('DELETE FROM disc_events WHERE disc_id = ?', [discId]);
}
