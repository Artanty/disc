import type { Application, RequestHandler } from 'express';

/**
 * Documentation the feat `openapi` feature (FEAT_OPENAPI_SLOT=route) reads at request time
 * from the route table. It builds the spec from `app._router.stack`, so every route must be
 * registered on the app itself through `route()` — a route hidden inside an `express.Router()`
 * would be invisible to /openapi.json.
 */
export interface OpenApiMeta {
  summary: string;
  description?: string;
  /** JSON example of the request body */
  body?: unknown;
  /** status code -> JSON example response */
  responses?: Record<string, unknown>;
  /** `x-noy-auth`: header name + template. Templates only — never a real token. */
  auth?: { header: string; template: string };
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

type DocumentedHandler = RequestHandler & { openapi?: OpenApiMeta };

/** Register a route on the app and tag its final handler with the documentation above. */
export function route(app: Application, method: Method, path: string, meta: OpenApiMeta, ...handlers: RequestHandler[]): void {
  const last = handlers[handlers.length - 1];
  if (!last) throw new Error(`route ${method.toUpperCase()} ${path} needs a handler`);
  (last as DocumentedHandler).openapi = meta;
  // bind: the method must run with the app as its receiver
  (app[method] as (p: string, ...h: RequestHandler[]) => unknown).call(app, path, ...handlers);
}
