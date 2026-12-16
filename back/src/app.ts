import { createRequire } from 'node:module';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type Request, type RequestHandler } from 'express';
import cors from 'cors';
import type mysql from 'mysql2/promise';
import { createFeatLoader, type MountOptions } from '../features/loader.js';
import { requireApiKey } from './auth.js';
import { loadConfig } from './config.js';
import { createAppContext, type AppContext } from './context.js';
import { createDbPool, keepPoolWarm } from './db.js';
import { dbFailure, errorHandler } from './errors.js';
import { createPrefixMiddleware } from './prefix.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerDiscRoutes } from './routes/discs.js';
import { registerFileRoutes, registerPublicFileRoutes } from './routes/files.js';
import { registerGoogleAuthRoutes } from './routes/googleAuth.js';
import { registerPageRoutes } from './routes/pages.js';





const { version } = createRequire(import.meta.url)('../package.json') as { version: string };

export interface BuildOptions {
  /** false skips the feat loader (tests) */
  mountFeat?: boolean;
  /** handed to the vendored feat loader (tests inject a fake feat host) */
  featLoader?: MountOptions;
}

/**
 * Request pipeline, in order:
 *   HST_API_PREFIX strip → cors → json
 *   → feat 'pre-auth' anchor + the FEAT_*_SLOT routes (get-updates, openapi; public by contract)
 *   → public pages · public download · Google connect · admin routes (each handles its own auth)
 *   → X-API-Key → feat 'post-auth' anchor → the API
 */
export async function buildApp(ctx: AppContext, options: BuildOptions = {}): Promise<express.Application> {
  const app = express();
  app.disable('x-powered-by');
  // read by the feat openapi feature for info.title / info.version
  app.set('openapi title', 'disc@back');
  app.set('openapi version', version);

  const prefix = createPrefixMiddleware(ctx.config.apiPrefix);
  if (prefix) app.use(prefix);
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  let postAuth: RequestHandler | null = null;
  if (options.mountFeat !== false) {
    const feat = createFeatLoader(options.featLoader);
    app.use(feat.slot('pre-auth'));
    const mounted = await feat.mount(app, options.featLoader);
    postAuth = feat.slot('post-auth');
    console.log(`[disc] feat features mounted: ${mounted.length > 0 ? mounted.join(', ') : 'none'}`);
  }

  mkdirSync(ctx.tmpDir, { recursive: true });
  registerPageRoutes(app, ctx);
  registerPublicFileRoutes(app, ctx);
  registerGoogleAuthRoutes(app, ctx);
  registerAdminRoutes(app, ctx);

  app.use(requireApiKey(ctx));
  if (postAuth) app.use(postAuth);

  registerDiscRoutes(app, ctx);
  registerFileRoutes(app, ctx);

  app.use((_req: Request, res) => {
    res.status(404).json({ error: 'not_found', message: 'No such route.' });
  });
  app.use(errorHandler);
  return app;
}

type DbState = 'ready' | 'not_migrated' | 'unavailable';

async function probeDatabase(pool: mysql.Pool): Promise<DbState> {
  try {
    await pool.query('SELECT 1 FROM discs LIMIT 1');
    return 'ready';
  } catch (err) {
    return dbFailure(err) === 'database_not_migrated' ? 'not_migrated' : 'unavailable';
  }
}

/** Drop temp uploads a crash left behind. */
function clearTmpDir(dir: string): void {
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { force: true, recursive: true });
  }
}

export async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createDbPool(config.db, config.dbPoolSize);
  const ctx = createAppContext(config, pool);
  mkdirSync(ctx.tmpDir, { recursive: true });
  clearTmpDir(ctx.tmpDir);

  const app = await buildApp(ctx);

  // the service still boots when the database is in trouble: /get-updates and /openapi.json
  // must answer, and every disc or file route reports 503 until this is fixed
  const state = await probeDatabase(pool);
  if (state === 'not_migrated') {
    console.error('[disc] tables are missing — run `npm run migrate`. Disc and file routes answer 503 until then.');
  } else if (state === 'unavailable') {
    console.error(`[disc] cannot reach the database at ${config.db.host}/${config.db.database} — disc and file routes answer 503 until it is reachable.`);
  }

  const server = app.listen(config.port, () => {
    console.log(`disc back ${version} on http://localhost:${config.port}${config.apiPrefix} — database ${state}`);
  });
  const stopKeepWarm = keepPoolWarm(pool);

  const shutdown = (): void => {
    stopKeepWarm();
    server.close(() => void pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error('[disc] failed to start:', err);
    process.exit(1);
  });
}
