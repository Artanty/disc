import type { Application } from 'express';
import type { AppContext } from '../context.js';
import { asyncHandler, HttpError } from '../errors.js';
import { expectObject, idParam, optionalEnum, optionalInt, optionalString, requiredString } from '../http.js';
import { API_KEY_AUTH, ADMIN_AUTH, DISC_EXAMPLE } from '../openapiExamples.js';
import { route } from '../openapi.js';
import { type DiscRef } from '../providers/types.js';
import { requireAdmin } from '../auth.js';
import { discJson, discRefOf, getDiscOrThrow, providerFor, syncDisc } from '../services/discs.js';
import { deleteDisc, getDisc, insertDisc, listDiscs, parseCreds, updateDisc, type DiscPatch } from '../store/discs.js';
import { countLiveFiles, getFileByPublicId } from '../store/files.js';
import { logEvent } from '../store/events.js';
import { AUTH_TYPES, DISC_STATUSES } from '../types.js';

const NOT_FOUND = { error: 'disc_not_found', message: 'Disc #9 does not exist.' };

const CREATE_DISC_BODY = {
  discType: 'google',
  authType: 'service_account',
  accEmail: 'uploader@my-project.iam.gserviceaccount.com',
  name: 'workspace drive',
  rootFolderId: '0AK…',
  priority: 0,
  creds: {
    client_email: 'uploader@my-project.iam.gserviceaccount.com',
    private_key: '-----BEGIN PRIVATE KEY-----\\n…',
  },
};

/** An avatar is a file this service already stores: its public id is kept, nothing new to upload. */
async function avatarIdOrThrow(ctx: AppContext, avatarId: string | undefined): Promise<string | null> {
  if (!avatarId) return null;
  const file = await getFileByPublicId(ctx.pool, avatarId, true);
  if (!file) throw new HttpError(400, 'invalid_request', `avatarId '${avatarId}' is not a stored file.`);
  return avatarId;
}

async function disconnectQuietly(ctx: AppContext, discId: number): Promise<void> {
  const row = await getDisc(ctx.pool, discId);
  const provider = row ? ctx.providers.get(row.disc_type) : undefined;
  if (!row || !provider?.disconnect) return;
  try {
    await provider.disconnect(discRefOf(ctx, row));
  } catch (err) {
    console.warn(`[disc] provider would not release disc #${discId}:`, (err as Error).message);
  }
}

/**
 * Disc management. Admin-only, on the X-Admin-Token — and so registered in front of the
 * API-key middleware (app.ts): the first key must be creatable without a key.
 */
export function registerDiscAdminRoutes(app: Application, ctx: AppContext): void {
  const key = ctx.config.encryptionKey;
  const prefix = ctx.config.apiPrefix;

  route(app, 'post', '/discs', {
    summary: 'Add a storage account by hand (admin)',
    description: 'For credentials you already hold — a service account key, or a refresh token issued elsewhere. '
      + 'Google accounts are normally connected through the browser flow (GET /auth/google/start) instead. '
      + 'The provider is asked who the account is unless accEmail is given.',
    body: CREATE_DISC_BODY,
    auth: ADMIN_AUTH,
    responses: { '201': { disc: DISC_EXAMPLE }, '400': { error: 'invalid_request', message: '…' } },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const body = expectObject(req.body);
    const discType = requiredString(body, 'discType', 32);
    const provider = providerFor(ctx, discType);
    const authType = optionalEnum(body, 'authType', AUTH_TYPES) ?? 'oauth2';
    const creds = parseCreds(authType, body.creds);
    const status = optionalEnum(body, 'status', ['active', 'disabled'] as const);

    let accEmail = optionalString(body, 'accEmail', 255)?.toLowerCase();
    if (!accEmail) {
      const probe: DiscRef = { id: 0, discType, authType, creds, rootFolderId: null };
      accEmail = (await provider.inspect(probe)).accEmail;
    }
    const id = await insertDisc(ctx.pool, key, {
      name: optionalString(body, 'name', 120) ?? (accEmail.split('@')[0] || accEmail),
      accEmail,
      accPass: optionalString(body, 'accPass', 1024) ?? null,
      discType,
      authType,
      creds,
      rootFolderId: optionalString(body, 'rootFolderId', 255) ?? null,
      priority: optionalInt(body, 'priority') ?? 0,
    });
    if (status) await updateDisc(ctx.pool, key, id, { status });
    const row = await syncDisc(ctx, await getDiscOrThrow(ctx, id));
    logEvent(ctx.pool, { discId: row.id, action: 'connect', ok: row.status === 'active', message: row.acc_email });
    res.status(201).json({ disc: discJson(row, prefix) });
  }));

  route(app, 'patch', '/discs/:id', {
    summary: 'Change a storage account (admin)',
    description: 'Any of: name, priority, status (active | full | auth_error | disabled), rootFolderId, avatarId '
      + '(public id of a stored file), accPass, creds.',
    body: { name: 'work drive', priority: 5, avatarId: '3f1c9a52-6d3e-4a71-9d0b-2f6f5f0f6a11' },
    auth: ADMIN_AUTH,
    responses: { '200': { disc: DISC_EXAMPLE }, '404': NOT_FOUND },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const id = idParam(req, 'Disc');
    const row = await getDiscOrThrow(ctx, id);
    const body = expectObject(req.body);
    const patch: DiscPatch = {};
    if ('name' in body) patch.name = optionalString(body, 'name', 120) ?? null;
    if ('priority' in body) patch.priority = optionalInt(body, 'priority') ?? 0;
    if ('status' in body) patch.status = optionalEnum(body, 'status', DISC_STATUSES) ?? undefined;
    if ('rootFolderId' in body) patch.rootFolderId = optionalString(body, 'rootFolderId', 255) ?? null;
    if ('accPass' in body) patch.accPass = optionalString(body, 'accPass', 1024) ?? null;
    if ('creds' in body) patch.creds = parseCreds(row.auth_type, body.creds);
    if ('avatarId' in body) patch.avatarId = await avatarIdOrThrow(ctx, optionalString(body, 'avatarId', 36));
    if (Object.values(patch).every((value) => value === undefined)) {
      throw new HttpError(400, 'invalid_request', 'Nothing to change — send at least one of name, priority, status, rootFolderId, avatarId, accPass, creds.');
    }
    await updateDisc(ctx.pool, key, id, patch);
    res.json({ disc: discJson(await getDiscOrThrow(ctx, id), prefix) });
  }));

  route(app, 'post', '/discs/:id/sync', {
    summary: 'Re-check a storage account against its provider (admin)',
    description: 'Asks the provider who the account is and how much room it has, and stores the answer. '
      + 'The disc comes back with the status it earned: active, full or auth_error.',
    auth: ADMIN_AUTH,
    responses: { '200': { disc: DISC_EXAMPLE }, '404': NOT_FOUND },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const row = await syncDisc(ctx, await getDiscOrThrow(ctx, idParam(req, 'Disc')));
    logEvent(ctx.pool, { discId: row.id, action: 'sync', ok: row.status === 'active', message: row.last_error });
    res.json({ disc: discJson(row, prefix) });
  }));

  route(app, 'delete', '/discs/:id', {
    summary: 'Remove a storage account (admin)',
    description: 'Refused while the disc still holds files. A connected Google account is also told to forget its token.',
    auth: ADMIN_AUTH,
    responses: { '200': { deleted: true, id: 1 }, '404': NOT_FOUND, '409': { error: 'disc_not_empty', message: '…' } },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const row = await getDiscOrThrow(ctx, idParam(req, 'Disc'));
    const live = await countLiveFiles(ctx.pool, row.id);
    if (live > 0) {
      throw new HttpError(409, 'disc_not_empty', `Disc #${row.id} still holds ${live} file(s). Delete them first.`);
    }
    await disconnectQuietly(ctx, row.id);
    await deleteDisc(ctx.pool, row.id);
    logEvent(ctx.pool, { action: 'disconnect', ok: true, message: row.acc_email });
    res.json({ deleted: true, id: row.id });
  }));
}

/** Read-only views for every API key. Behind the X-API-Key middleware (app.ts). */
export function registerDiscRoutes(app: Application, ctx: AppContext): void {
  const prefix = ctx.config.apiPrefix;

  route(app, 'get', '/discs', {
    summary: 'List connected storage accounts',
    description: 'Every disc this backend has a provider for. Credentials and account passwords are never returned.',
    auth: API_KEY_AUTH,
    responses: { '200': { discs: [DISC_EXAMPLE] } },
  }, asyncHandler(async (_req, res) => {
    const rows = await listDiscs(ctx.pool, ctx.providers.types());
    res.json({ discs: rows.map((row) => discJson(row, prefix)) });
  }));

  route(app, 'get', '/discs/:id', {
    summary: 'One storage account',
    auth: API_KEY_AUTH,
    responses: { '200': { disc: DISC_EXAMPLE }, '404': NOT_FOUND },
  }, asyncHandler(async (req, res) => {
    const row = await getDiscOrThrow(ctx, idParam(req, 'Disc'));
    res.json({ disc: discJson(row, prefix) });
  }));
}
