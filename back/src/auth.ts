import type { Request, RequestHandler, Response } from 'express';
import type { AppContext } from './context.js';
import { asyncHandler, HttpError } from './errors.js';
import { sha256Hex, safeEqual } from './keys.js';
import { type ApiKeyContext, findActiveApiKey, touchApiKey } from './store/apiKeys.js';

export function apiKeyOf(res: Response): ApiKeyContext {
  const key = res.locals.apiKey as ApiKeyContext | undefined;
  if (!key) throw new HttpError(500, 'no_api_key_context', 'This route needs requireApiKey() in front of it.');
  return key;
}

/** At most one last_used_at write per key per minute — the column is informational. */
const lastTouch = new Map<number, number>();

/** X-API-Key -> res.locals.apiKey { id, name, host }. Every file route sits behind this. */
export function requireApiKey(ctx: AppContext): RequestHandler {
  return asyncHandler(async (req: Request, res: Response, next) => {
    const presented = req.header('x-api-key')?.trim();
    if (!presented) throw new HttpError(401, 'api_key_required', 'Send an API key in the X-API-Key header.');
    const key = await findActiveApiKey(ctx.pool, sha256Hex(presented));
    if (!key) throw new HttpError(401, 'api_key_invalid', 'Unknown or revoked API key.');
    res.locals.apiKey = key;
    const now = Date.now();
    if (now - (lastTouch.get(key.id) ?? 0) > 60_000) {
      lastTouch.set(key.id, now);
      void touchApiKey(ctx.pool, key.id).catch(() => {});
    }
    next();
  });
}

export function isAdminRequest(ctx: AppContext, req: Request, options: { allowQuery?: boolean } = {}): boolean {
  const expected = ctx.config.adminToken;
  if (!expected) return false;
  const presented = req.header('x-admin-token')?.trim()
    || (options.allowQuery ? String(req.query.token ?? '').trim() : '');
  return presented !== '' && safeEqual(presented, expected);
}

/**
 * Who may use a private file: the API key of the host that stored it, or an admin.
 * (A public file is deliberately outside this rule — anyone can download it.)
 */
export function canUsePrivateFile(ctx: AppContext, req: Request, res: Response, file: { host: string | null }): boolean {
  const key = res.locals.apiKey as ApiKeyContext | undefined;
  return (key !== undefined && key.host === file.host) || isAdminRequest(ctx, req);
}

export function forbidUnlessOwner(ctx: AppContext, req: Request, res: Response, file: { host: string | null }): void {
  if (!canUsePrivateFile(ctx, req, res, file)) {
    throw new HttpError(403, 'file_forbidden', 'This file belongs to another host.');
  }
}

/**
 * Admin routes manage accounts and keys. Token: X-Admin-Token header, or `?token=` where a
 * browser is redirected (the Google connect). Without ADMIN_TOKEN configured they stay closed.
 */
export function requireAdmin(ctx: AppContext, options: { allowQuery?: boolean } = {}): RequestHandler {
  return (req, _res, next) => {
    if (!ctx.config.adminToken) {
      next(new HttpError(503, 'admin_disabled', 'ADMIN_TOKEN is not set — admin routes are disabled.'));
      return;
    }
    if (!isAdminRequest(ctx, req, options)) {
      next(new HttpError(401, 'admin_unauthorized', 'A valid admin token is required.'));
      return;
    }
    next();
  };
}
