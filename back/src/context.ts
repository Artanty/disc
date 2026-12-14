import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type mysql from 'mysql2/promise';
import type { Config } from './config.js';
import { createGoogleOauth, type GoogleOauth } from './googleOauth.js';
import { OauthStateStore } from './oauthState.js';
import { defaultRegistry, type ProviderRegistry } from './providers/registry.js';

/** Everything a route needs; one instance per process, swapped pieces for tests. */
export interface AppContext {
  config: Config;
  pool: mysql.Pool;
  providers: ProviderRegistry;
  oauth: GoogleOauth;
  oauthStates: OauthStateStore;
  /** multipart uploads land here before they are forwarded to the provider */
  tmpDir: string;
}

export interface ContextOverrides {
  providers?: ProviderRegistry;
  oauth?: GoogleOauth;
  tmpDir?: string;
}

export function createAppContext(config: Config, pool: mysql.Pool, overrides: ContextOverrides = {}): AppContext {
  return {
    config,
    pool,
    providers: overrides.providers ?? defaultRegistry(config.google),
    oauth: overrides.oauth ?? createGoogleOauth(config.google),
    oauthStates: new OauthStateStore(config.oauthStateTtlMs),
    tmpDir: overrides.tmpDir ?? join(tmpdir(), 'disc-uploads'),
  };
}
