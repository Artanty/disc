import { HttpError } from './errors.js';

/** Request-body validation by hand — small enough not to earn a schema library. */
export function expectObject(value: unknown, what = 'body'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'invalid_request', `Request ${what} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

export function optionalString(obj: Record<string, unknown>, field: string, max = 255): string | undefined {
  const v = obj[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') throw new HttpError(400, 'invalid_request', `Field '${field}' must be a string.`);
  if (v.length > max) throw new HttpError(400, 'invalid_request', `Field '${field}' is longer than ${max} characters.`);
  return v.trim();
}

export function requiredString(obj: Record<string, unknown>, field: string, max = 255): string {
  const v = optionalString(obj, field, max);
  if (!v) throw new HttpError(400, 'invalid_request', `Field '${field}' is required.`);
  return v;
}

export function optionalInt(obj: Record<string, unknown>, field: string): number | undefined {
  const v = obj[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v)) {
    throw new HttpError(400, 'invalid_request', `Field '${field}' must be an integer.`);
  }
  return v;
}

export function optionalEnum<T extends string>(obj: Record<string, unknown>, field: string, allowed: readonly T[]): T | undefined {
  const v = obj[field];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    throw new HttpError(400, 'invalid_request', `Field '${field}' must be one of: ${allowed.join(', ')}.`);
  }
  return v as T;
}

export function idParam(req: { params: Record<string, string | undefined> }, what: string): number {
  const n = Number(req.params.id);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'invalid_request', `${what} id must be a positive integer.`);
  return n;
}

export function queryInt(query: Record<string, unknown>, name: string): number | undefined {
  const raw = query[name];
  if (raw === undefined || raw === '' || typeof raw !== 'string') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new HttpError(400, 'invalid_request', `Query parameter '${name}' must be an integer.`);
  return n;
}

export function queryString(query: Record<string, unknown>, name: string): string | undefined {
  const raw = query[name];
  return typeof raw === 'string' && raw !== '' ? raw : undefined;
}

export const MAX_PATH_LENGTH = 1024;

/**
 * Logical folder path of a file: '/a/b'. Leading slash added, trailing slash dropped,
 * '.'/'..' segments rejected — the value is addressable, so it must not traverse.
 */
export function normalizePath(input: string | undefined | null): string {
  if (input === undefined || input === null || input === '') return '/';
  if (input.length > MAX_PATH_LENGTH) throw new HttpError(400, 'invalid_request', `Path is longer than ${MAX_PATH_LENGTH} characters.`);
  if (input.includes('\0')) throw new HttpError(400, 'invalid_request', 'Path contains a NUL byte.');
  const segments: string[] = [];
  for (const raw of input.split('/')) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') throw new HttpError(400, 'invalid_request', "Path must not contain '..' segments.");
    segments.push(raw);
  }
  return `/${segments.join('/')}`;
}

/** RFC 6266 value: ASCII fallback plus the UTF-8 `filename*` form for non-ASCII names. */
export function contentDisposition(disposition: 'attachment' | 'inline', filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\]/g, '_').trim() || 'file';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
