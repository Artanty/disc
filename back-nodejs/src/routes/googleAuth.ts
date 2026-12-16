import type { Application, Request, Response } from 'express';
import type { AppContext } from '../context.js';
import { asyncHandler, HttpError } from '../errors.js';
import { CONNECTED_DISC_EXAMPLE } from '../openapiExamples.js';
import { route } from '../openapi.js';
import type { DiscRef } from '../providers/types.js';
import { requireAdmin } from '../auth.js';
import { discJson, getDiscOrThrow, providerFor, syncDisc } from '../services/discs.js';
import { getDiscByAccount, insertDisc, updateDisc } from '../store/discs.js';
import { logEvent } from '../store/events.js';
import type { Creds } from '../types.js';

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/** The callback is a browser trip: answer with a small page unless the client asked for JSON. */
function finishConnect(req: Request, res: Response, payload: unknown, headline: string): void {
  if (req.accepts(['html', 'json']) === 'json') {
    res.status(200).json(payload);
    return;
  }
  const body = escapeHtml(JSON.stringify(payload, null, 2));
  res.status(200).type('html').send(
    `<!doctype html><html><head><meta charset="utf-8"><title>disc — ${escapeHtml(headline)}</title></head>`
      + '<body style="font-family:system-ui,sans-serif;max-width:44rem;margin:3rem auto;padding:0 1rem">'
      + `<h2>${escapeHtml(headline)}</h2><pre style="white-space:pre-wrap;word-break:break-all">${body}</pre></body></html>`,
  );
}

export function registerGoogleAuthRoutes(app: Application, ctx: AppContext): void {
  route(app, 'get', '/auth/google/start', {
    summary: 'Start connecting a Google account (admin)',
    description: 'Redirects the browser to the Google consent screen. Whoever signs in becomes a disc. '
      + 'The admin token travels as ?token= because a redirect cannot carry headers.',
    responses: { '302': { location: 'https://accounts.google.com/o/oauth2/auth?client_id=…' } },
  }, requireAdmin(ctx, { allowQuery: true }), (_req, res) => {
    const state = ctx.oauthStates.issue();
    res.redirect(ctx.oauth.buildAuthUrl(state));
  });

  route(app, 'get', '/auth/google/callback', {
    summary: 'Finish connecting a Google account',
    description: 'Google sends the browser back with an authorization code. The code becomes a refresh token, '
      + 'the account is identified, an app folder is made sure of, and the disc is created or refreshed.',
    responses: {
      '200': CONNECTED_DISC_EXAMPLE,
      '400': { error: 'invalid_oauth_state', message: 'Unknown or expired OAuth state — start the connect again.' },
    },
  }, asyncHandler(async (req, res) => {
    const denied = typeof req.query.error === 'string' ? req.query.error : '';
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (denied) throw new HttpError(400, 'access_denied', `Google reported "${denied}" — the account was not connected.`);
    if (!ctx.oauthStates.consume(req.query.state)) {
      throw new HttpError(400, 'invalid_oauth_state', 'Unknown or expired OAuth state — start the connect again.');
    }
    if (!code) throw new HttpError(400, 'invalid_oauth_code', 'Google did not return an authorization code.');
    const { refreshToken } = await ctx.oauth.exchangeCode(code);
    if (!refreshToken) {
      throw new HttpError(502, 'no_refresh_token', 'Google did not return a refresh token — start the connect again.');
    }

    const creds: Creds = { kind: 'oauth2', refreshToken };
    const provider = providerFor(ctx, 'google');
    const probe: DiscRef = { id: 0, discType: 'google', authType: 'oauth2', creds, rootFolderId: null };
    const info = await provider.inspect(probe);

    // one disc per account: reconnecting only replaces the token
    const key = ctx.config.encryptionKey;
    const existing = await getDiscByAccount(ctx.pool, 'google', info.accEmail);
    let id: number;
    if (existing) {
      await updateDisc(ctx.pool, key, existing.id, { creds, status: 'active' });
      id = existing.id;
    } else {
      id = await insertDisc(ctx.pool, key, {
        name: info.accEmail.split('@')[0] || info.accEmail,
        accEmail: info.accEmail,
        accPass: null,
        discType: 'google',
        authType: 'oauth2',
        creds,
        rootFolderId: null,
        priority: 0,
      });
    }
    const row = await syncDisc(ctx, await getDiscOrThrow(ctx, id));
    logEvent(ctx.pool, { discId: row.id, action: 'connect', ok: row.status === 'active', message: row.acc_email });
    finishConnect(req, res, { disc: discJson(row, ctx.config.apiPrefix) }, `Google account ${row.acc_email} connected.`);
  }));
}
