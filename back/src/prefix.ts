import type { RequestHandler } from 'express';
import { normalizePrefix } from './config.js';

/**
 * safe api v2 HST_API_PREFIX: behind a reverse proxy the whole service can live under
 * one path (`/disc` on a VDS nginx location). Strips it from every request — including
 * routes the feat loader mounts — and answers 404 outside the prefix. Unset = no-op.
 */
export function createPrefixMiddleware(rawPrefix: string): RequestHandler | null {
  const prefix = normalizePrefix(rawPrefix);
  if (!prefix) return null;
  return (req, res, next) => {
    const url = req.url ?? '/';
    const q = url.indexOf('?');
    const path = q === -1 ? url : url.slice(0, q);
    const search = q === -1 ? '' : url.slice(q);
    if (path === prefix) {
      req.url = `/${search}`;
      next();
    } else if (path.startsWith(`${prefix}/`)) {
      req.url = path.slice(prefix.length) + search;
      next();
    } else {
      res.status(404).json({ error: 'not_found', message: `This API lives under ${prefix}` });
    }
  };
}
