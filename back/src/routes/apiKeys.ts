import type { Application } from 'express';
import { requireAdmin } from '../auth.js';
import type { AppContext } from '../context.js';
import { isoUtc } from '../db.js';
import { asyncHandler, HttpError } from '../errors.js';
import { expectObject, idParam, requiredString } from '../http.js';
import { generateApiKey } from '../keys.js';
import { ADMIN_AUTH, API_KEY_EXAMPLE } from '../openapiExamples.js';
import { route } from '../openapi.js';
import { createApiKey, getApiKey, listApiKeys, revokeApiKey } from '../store/apiKeys.js';

export function registerApiKeyRoutes(app: Application, ctx: AppContext): void {
  route(app, 'post', '/api-keys', {
    summary: 'Create an API key (admin)',
    description: 'A key stands for one client — its `host` is stamped onto every file that client stores. '
      + 'The key is returned once and stored only as a hash.',
    body: { name: 'my-app server', host: 'my-app' },
    auth: ADMIN_AUTH,
    responses: { '201': { apiKey: { id: 3, name: 'my-app server', host: 'my-app', key: 'disc_…' } } },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const body = expectObject(req.body);
    const name = requiredString(body, 'name', 120);
    const host = requiredString(body, 'host', 255);
    const generated = generateApiKey();
    const id = await createApiKey(ctx.pool, { name, host, hash: generated.hash, prefix: generated.prefix });
    res.status(201).json({
      apiKey: { id, name, host, key: generated.key },
      notice: 'The key is shown only once — store it now.',
    });
  }));

  route(app, 'get', '/api-keys', {
    summary: 'List API keys (admin)',
    description: 'Never the keys themselves — a prefix to recognise them by.',
    auth: ADMIN_AUTH,
    responses: { '200': { apiKeys: [API_KEY_EXAMPLE] } },
  }, requireAdmin(ctx), asyncHandler(async (_req, res) => {
    const rows = await listApiKeys(ctx.pool);
    res.json({
      apiKeys: rows.map((row) => ({
        id: row.id,
        name: row.name,
        host: row.host,
        keyPrefix: row.key_prefix,
        isActive: row.is_active === 1,
        lastUsedAt: isoUtc(row.last_used_at),
        createdAt: isoUtc(row.created_at),
        revokedAt: isoUtc(row.revoked_at),
      })),
    });
  }));

  route(app, 'delete', '/api-keys/:id', {
    summary: 'Revoke an API key (admin)',
    description: 'The key stops working at once. Files it stored stay where they are. '
      + '`revoked` is false when the key was already revoked.',
    auth: ADMIN_AUTH,
    responses: { '200': { revoked: true, id: 3 }, '404': { error: 'api_key_not_found', message: '…' } },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const id = idParam(req, 'API key');
    if (!await getApiKey(ctx.pool, id)) throw new HttpError(404, 'api_key_not_found', `API key #${id} does not exist.`);
    res.json({ revoked: await revokeApiKey(ctx.pool, id), id });
  }));
}
