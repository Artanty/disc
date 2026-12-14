import type mysql from 'mysql2/promise';
import { DecryptError, openJson, sealJson } from '../crypto.js';
import { HttpError } from '../errors.js';
import { insertId, withTransaction, type DiscRow } from '../db.js';
import type { AuthType, Creds, DiscStatus } from '../types.js';

/*
 * Sealing is bound to the row: `disc:<id>:creds`. A sealed value copied into another
 * disc or column refuses to open. Inserts therefore go in two steps inside one
 * transaction — the row id is part of the seal.
 */

type CredsJson = { refresh_token?: unknown; client_email?: unknown; private_key?: unknown };

const credsAad = (id: number) => `disc:${id}:creds`;
const passAad = (id: number) => `disc:${id}:acc_pass`;

export function credsToJson(creds: Creds): CredsJson {
  return creds.kind === 'oauth2'
    ? { refresh_token: creds.refreshToken }
    : { client_email: creds.clientEmail, private_key: creds.privateKey };
}

/** Shape a request body must have for each auth type. */
export function parseCreds(authType: AuthType, raw: unknown): Creds {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as CredsJson;
  if (authType === 'oauth2') {
    if (typeof o.refresh_token !== 'string' || !o.refresh_token.trim()) {
      throw new HttpError(400, 'invalid_request', "creds.refresh_token is required for authType 'oauth2'.");
    }
    return { kind: 'oauth2', refreshToken: o.refresh_token.trim() };
  }
  if (typeof o.client_email !== 'string' || !o.client_email.trim()
    || typeof o.private_key !== 'string' || !o.private_key.trim()) {
    throw new HttpError(400, 'invalid_request', "creds.client_email and creds.private_key are required for authType 'service_account'.");
  }
  // keys pasted through env rows or panels often carry literal \n
  return { kind: 'service_account', clientEmail: o.client_email.trim(), privateKey: o.private_key.replace(/\\n/g, '\n') };
}

function credsFromStored(authType: string, json: unknown): Creds {
  const o = (typeof json === 'object' && json !== null ? json : {}) as CredsJson;
  if (authType === 'oauth2' && typeof o.refresh_token === 'string') return { kind: 'oauth2', refreshToken: o.refresh_token };
  if (authType === 'service_account' && typeof o.client_email === 'string' && typeof o.private_key === 'string') {
    return { kind: 'service_account', clientEmail: o.client_email, privateKey: o.private_key };
  }
  throw new DecryptError(`stored creds do not match auth_type '${authType}'`);
}

export function decryptCreds(row: Pick<DiscRow, 'id' | 'auth_type' | 'creds_enc'>, key: Buffer): Creds {
  return credsFromStored(row.auth_type, openJson(row.creds_enc, key, credsAad(row.id)));
}

export async function listDiscs(pool: mysql.Pool, types: string[]): Promise<DiscRow[]> {
  if (types.length === 0) return [];
  const [rows] = await pool.query<DiscRow[]>(
    `SELECT * FROM discs WHERE disc_type IN (${types.map(() => '?').join(',')}) ORDER BY priority DESC, id ASC`,
    types,
  );
  return rows;
}

export async function getDisc(pool: mysql.Pool, id: number): Promise<DiscRow | null> {
  const [rows] = await pool.query<DiscRow[]>('SELECT * FROM discs WHERE id = ? LIMIT 1', [id]);
  return rows[0] ?? null;
}

/** The disc that already stands for one account — uq_discs_type_email makes it at most one. */
export async function getDiscByAccount(pool: mysql.Pool, discType: string, accEmail: string): Promise<DiscRow | null> {
  const [rows] = await pool.query<DiscRow[]>('SELECT * FROM discs WHERE disc_type = ? AND acc_email = ? LIMIT 1', [discType, accEmail]);
  return rows[0] ?? null;
}

export interface NewDisc {
  name: string | null;
  accEmail: string;
  accPass: string | null;
  discType: string;
  authType: AuthType;
  creds: Creds;
  rootFolderId: string | null;
  priority: number;
}

export async function insertDisc(pool: mysql.Pool, key: Buffer, disc: NewDisc): Promise<number> {
  return withTransaction(pool, async (conn) => {
    const id = await insertId(
      conn,
      `INSERT INTO discs (name, acc_email, acc_pass_enc, disc_type, auth_type, creds_enc, root_folder_id, priority)
       VALUES (?, ?, ?, ?, ?, '', ?, ?)`,
      [disc.name, disc.accEmail, disc.accPass === null ? null : '', disc.discType, disc.authType, disc.rootFolderId, disc.priority],
    );
    await conn.query('UPDATE discs SET creds_enc = ?, acc_pass_enc = ? WHERE id = ?', [
      sealJson(credsToJson(disc.creds), key, credsAad(id)),
      disc.accPass === null ? null : sealJson({ acc_pass: disc.accPass }, key, passAad(id)),
      id,
    ]);
    return id;
  });
}

export interface DiscPatch {
  name?: string | null;
  priority?: number;
  status?: DiscStatus;
  rootFolderId?: string | null;
  avatarId?: string | null;
  accPass?: string | null;
  creds?: Creds;
}

const COLUMN_SQL: Record<Exclude<keyof DiscPatch, 'creds'>, string> = {
  name: 'name = ?',
  priority: 'priority = ?',
  status: 'status = ?',
  rootFolderId: 'root_folder_id = ?',
  avatarId: 'avatar_id = ?',
  accPass: 'acc_pass_enc = ?',
};

export async function updateDisc(pool: mysql.Pool, key: Buffer, id: number, patch: DiscPatch): Promise<void> {
  await withTransaction(pool, async (conn) => {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const field of Object.keys(COLUMN_SQL) as (keyof typeof COLUMN_SQL)[]) {
      if (patch[field] === undefined) continue;
      sets.push(COLUMN_SQL[field]);
      params.push(field === 'accPass'
        ? (patch.accPass === null ? null : sealJson({ acc_pass: patch.accPass }, key, passAad(id)))
        : patch[field]);
    }
    if (patch.creds) {
      sets.push('creds_enc = ?');
      params.push(sealJson(credsToJson(patch.creds), key, credsAad(id)));
    }
    if (sets.length === 0) return;
    params.push(id);
    await conn.query(`UPDATE discs SET ${sets.join(', ')} WHERE id = ?`, params);
  });
}

/**
 * Record the outcome of talking to a provider. A null status leaves the current one
 * alone, and a disc an admin switched off stays off whatever the provider says.
 */
export async function setDiscHealth(
  pool: mysql.Pool,
  id: number,
  health: { status?: DiscStatus | null; lastError?: string | null; synced?: boolean },
): Promise<void> {
  const sets = ["status = CASE WHEN status = 'disabled' THEN status ELSE COALESCE(?, status) END", 'last_error = ?'];
  if (health.synced) sets.push('last_synced_at = NOW()');
  await pool.query(`UPDATE discs SET ${sets.join(', ')} WHERE id = ?`, [health.status ?? null, health.lastError ?? null, id]);
}

export async function bumpDiscUsedBytes(pool: mysql.Pool, id: number, deltaBytes: number): Promise<void> {
  await pool.query(
    'UPDATE discs SET quota_used_bytes = GREATEST(0, CAST(quota_used_bytes AS SIGNED) + ?) WHERE id = ?',
    [deltaBytes, id],
  );
}

export async function deleteDisc(pool: mysql.Pool, id: number): Promise<void> {
  await pool.query('DELETE FROM discs WHERE id = ?', [id]);
}
