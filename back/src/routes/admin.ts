import type { Application } from 'express';
import type { AppContext } from '../context.js';
import { registerApiKeyRoutes } from './apiKeys.js';
import { registerDiscAdminRoutes } from './discs.js';
import { registerEventRoutes } from './events.js';

/**
 * Everything that runs on the admin token alone. app.ts registers these in front of the
 * API-key middleware — the first key has to be creatable without one.
 */
export function registerAdminRoutes(app: Application, ctx: AppContext): void {
  registerDiscAdminRoutes(app, ctx);
  registerApiKeyRoutes(app, ctx);
  registerEventRoutes(app, ctx);
}
