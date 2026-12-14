import type { AppContext } from '../context.js';
import { DecryptError } from '../crypto.js';
import { isoUtc, type DiscRow } from '../db.js';
import { HttpError } from '../errors.js';
import { ProviderError } from '../providers/errors.js';
import type { DiscRef, StorageProvider } from '../providers/types.js';
import { decryptCreds, getDisc, setDiscHealth } from '../store/discs.js';
import type { DiscStatus } from '../types.js';

export function providerFor(ctx: AppContext, discType: string): StorageProvider {
  const provider = ctx.providers.get(discType);
  if (!provider) throw new HttpError(502, 'unknown_disc_type', `No storage provider for disc_type '${discType}'.`);
  return provider;
}

export function discRefOf(ctx: AppContext, row: DiscRow): DiscRef {
  try {
    return {
      id: row.id,
      discType: row.disc_type,
      authType: row.auth_type,
      creds: decryptCreds(row, ctx.config.encryptionKey),
      rootFolderId: row.root_folder_id,
    };
  } catch (err) {
    if (err instanceof DecryptError) throw new HttpError(500, 'creds_unreadable', `${err.message} (disc #${row.id})`);
    throw err;
  }
}

export async function getDiscOrThrow(ctx: AppContext, id: number): Promise<DiscRow> {
  const row = await getDisc(ctx.pool, id);
  if (!row) throw new HttpError(404, 'disc_not_found', `Disc #${id} does not exist.`);
  return row;
}

/** After a provider call failed: park the implied status and the reason on the disc. */
export async function noteProviderFailure(ctx: AppContext, discId: number, err: unknown): Promise<void> {
  if (!(err instanceof ProviderError)) return;
  await setDiscHealth(ctx.pool, discId, { status: err.discStatus, lastError: err.message });
}

/**
 * Ask the provider who the account is and how much room it has, and store the answer.
 * Never throws for provider trouble — the disc comes back with the status it earned.
 */
export async function syncDisc(ctx: AppContext, row: DiscRow): Promise<DiscRow> {
  const { pool } = ctx;
  const refreshed = async (): Promise<DiscRow> => (await getDisc(pool, row.id)) ?? row;

  let provider: StorageProvider;
  let disc: DiscRef;
  try {
    provider = providerFor(ctx, row.disc_type);
    disc = discRefOf(ctx, row);
  } catch (err) {
    const code = err instanceof HttpError ? err.code : 'internal_error';
    await setDiscHealth(pool, row.id, { status: code === 'unknown_disc_type' ? 'disabled' : 'auth_error', lastError: (err as Error).message, synced: true });
    return refreshed();
  }

  try {
    const info = await provider.inspect(disc);
    if (!row.root_folder_id && row.auth_type === 'oauth2') {
      disc.rootFolderId = await provider.ensureFolder(disc, ctx.config.google.rootFolderName);
    }
    const keepStatus = "CASE WHEN status = 'disabled' THEN 'disabled' ELSE 'active' END";
    const setQuota = 'quota_total_bytes = ?, quota_used_bytes = COALESCE(?, quota_used_bytes), root_folder_id = ?, last_error = NULL, last_synced_at = NOW()';
    const values = [info.quotaTotalBytes, info.quotaUsedBytes, disc.rootFolderId];
    try {
      // the email the provider reports wins — unless another disc of this type already has it
      await pool.query(`UPDATE discs SET acc_email = ?, ${setQuota}, status = ${keepStatus} WHERE id = ?`, [info.accEmail, ...values, row.id]);
    } catch (err) {
      if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
      await pool.query(`UPDATE discs SET ${setQuota}, status = ${keepStatus} WHERE id = ?`, [...values, row.id]);
    }
    return refreshed();
  } catch (err) {
    const failure = err instanceof ProviderError
      ? err
      : new ProviderError(502, 'storage_provider_error', (err as Error).message, null);
    await setDiscHealth(pool, row.id, { status: failure.discStatus, lastError: failure.message, synced: true });
    return refreshed();
  }
}

export interface DiscJson {
  id: number;
  name: string | null;
  accEmail: string;
  accPassSet: boolean;
  discType: string;
  authType: string;
  rootFolderId: string | null;
  avatarId: string | null;
  avatarUrl: string | null;
  quota: { totalBytes: number | null; usedBytes: number | null; freeBytes: number | null };
  priority: number;
  status: DiscStatus;
  lastError: string | null;
  lastSyncedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** API shape of a disc. Credentials and the account password never leave the database sealed. */
export function discJson(row: DiscRow, apiPrefix: string): DiscJson {
  const total = row.quota_total_bytes;
  return {
    id: row.id,
    name: row.name,
    accEmail: row.acc_email,
    accPassSet: row.acc_pass_enc !== null,
    discType: row.disc_type,
    authType: row.auth_type,
    rootFolderId: row.root_folder_id,
    avatarId: row.avatar_id,
    avatarUrl: row.avatar_id ? `${apiPrefix}/files/${row.avatar_id}/download?inline=1` : null,
    quota: {
      totalBytes: total,
      usedBytes: row.quota_used_bytes,
      freeBytes: total === null ? null : Math.max(0, total - row.quota_used_bytes),
    },
    priority: row.priority,
    status: row.status,
    lastError: row.last_error,
    lastSyncedAt: isoUtc(row.last_synced_at),
    createdAt: isoUtc(row.created_at),
    updatedAt: isoUtc(row.updated_at),
  };
}
