import type { Application } from 'express';
import { requireAdmin } from '../auth.js';
import type { AppContext } from '../context.js';
import { isoUtc } from '../db.js';
import { asyncHandler } from '../errors.js';
import { queryInt } from '../http.js';
import { ADMIN_AUTH } from '../openapiExamples.js';
import { route } from '../openapi.js';
import { getDiscOrThrow } from '../services/discs.js';
import { listEvents } from '../store/events.js';

/** What happened to each disc and why — the first place to look when an account went dark. */
export function registerEventRoutes(app: Application, ctx: AppContext): void {
  route(app, 'get', '/events', {
    summary: 'Recent audit events (admin)',
    description: 'Connects, syncs, uploads, downloads and deletes, newest first. ?discId= narrows to one disc.',
    auth: ADMIN_AUTH,
    responses: {
      '200': { events: [{ id: 12, discId: 1, fileId: 7, action: 'upload', ok: true, message: 'cat.jpg', createdAt: '2026-12-14T20:01:00Z' }] },
    },
  }, requireAdmin(ctx), asyncHandler(async (req, res) => {
    const discFilter = queryInt(req.query, 'discId');
    if (discFilter !== undefined) await getDiscOrThrow(ctx, discFilter);
    const rows = await listEvents(ctx.pool, {
      discId: discFilter,
      limit: Math.min(Math.max(queryInt(req.query, 'limit') ?? 50, 1), 500),
    });
    res.json({
      events: rows.map((row) => ({
        id: row.id,
        discId: row.disc_id,
        fileId: row.file_id,
        apiKeyId: row.api_key_id,
        action: row.action,
        ok: row.ok === 1,
        message: row.message,
        createdAt: isoUtc(row.created_at),
      })),
    });
  }));
}
