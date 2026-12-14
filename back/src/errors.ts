import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** An error that maps 1:1 to a JSON API response. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Express does not catch rejected promises — route every async handler through this. */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}

interface DbErr extends Error {
  code?: string;
  errno?: number;
}

const DB_UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EPIPE',
  'PROTOCOL_CONNECTION_LOST',
  'ER_ACCESS_DENIED_ERROR',
  'ER_DBACCESS_DENIED_ERROR',
  'ER_HOST_NOT_PRIVILEGED',
  'ER_TOO_MANY_USER_CONNECTIONS',
]);

export type DbFailure = 'database_unavailable' | 'database_not_migrated' | null;

/** What a MySQL error means to an API caller: nothing they sent was wrong. */
export function dbFailure(err: unknown): DbFailure {
  const code = (err as DbErr | null)?.code;
  if (code === 'ER_NO_SUCH_TABLE') return 'database_not_migrated';
  return typeof code === 'string' && DB_UNAVAILABLE_CODES.has(code) ? 'database_unavailable' : null;
}

function isMulterLimit(err: unknown): boolean {
  return typeof (err as { code?: unknown } | null)?.code === 'string'
    && String((err as { code: string }).code).startsWith('LIMIT_');
}

export function isBodyTooLarge(err: unknown): boolean {
  return (err as { type?: unknown } | null)?.type === 'entity.too.large'
    || (err as { code?: unknown } | null)?.code === 'LIMIT_FILE_SIZE';
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    // mid-stream: headers are out, so cut the response instead of sending JSON
    res.destroy();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.code, message: err.message, ...(err.details !== undefined && { details: err.details }) });
    return;
  }
  const failure = dbFailure(err);
  if (failure === 'database_not_migrated') {
    res.status(503).json({ error: failure, message: 'Database tables are missing — run `npm run migrate`.' });
    return;
  }
  if (failure === 'database_unavailable') {
    console.error('[disc] database unavailable', err);
    const code = (err as DbErr).code;
    const hint = code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_HOST_NOT_PRIVILEGED'
      ? ' Allow this host IP for the MySQL user.'
      : '';
    res.status(503).json({ error: failure, message: `Database is unavailable.${hint}` });
    return;
  }
  if (isBodyTooLarge(err)) {
    res.status(413).json({ error: 'payload_too_large', message: 'File exceeds the upload size limit.' });
    return;
  }
  if (isMulterLimit(err)) {
    res.status(400).json({ error: 'bad_multipart', message: (err as Error).message });
    return;
  }
  if ((err as { type?: unknown } | null)?.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'invalid_json', message: 'Request body is not valid JSON.' });
    return;
  }
  console.error('[disc] unhandled error', err);
  res.status(500).json({ error: 'internal_error', message: 'Internal server error.' });
}
