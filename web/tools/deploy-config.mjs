// Build-time deploy config for disc@web — shared by both Vite configs.
//
// Before `npm run build` the serf slave drops the project's safe rows into
// `.env` next to this project (hosting rows HST_*, project rows PRJ_*, feature
// rows FEAT_*). Only the few PUBLIC placement rows are read here and handed to
// the bundle — never the whole env: the same file also holds secrets
// (SSH password, git PAT, admin token), and nothing in it may reach the browser.
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_BACKEND = 'https://disc-ror-gdapi.website';

/** Every row a build may look at. Anything else in .env is never read. */
export const PUBLIC_ROWS = Object.freeze([
  'BASE', 'VITE_BASE',
  'HST_SERVICE_DOMAIN', 'HST_REVERSED_PROXY_SLOT', 'HST_API_PREFIX',
  'PRJ_BACKEND_URL', 'VITE_BACKEND_URL',
  'FEAT_URL', 'VITE_FEAT_URL',
  'HST_DEPLOYMENT_URL', 'HST_HOSTING_DEPLOYMENT_URL',
  'TAG_VERSION', 'VITE_TAG',
]);

function unquote(value) {
  const v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * The public rows out of `<root>/.env` and the real environment — STRICTLY:
 * `KEY=value` to the end of the line, no ${} expansion, no logging. The
 * environment wins over the file. This replaces Vite's dotenv loader on
 * purpose: that one parses every row of the file (secrets included) through an
 * expander that reports lines it cannot resolve into the build log.
 */
export function readEnvRows(root, names = PUBLIC_ROWS) {
  const out = {};
  let text = '';
  try {
    text = fs.readFileSync(path.join(root, '.env'), 'utf8');
  } catch {
    /* no .env: a local build takes everything from the environment */
  }
  const wanted = new Set(names);
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match || !wanted.has(match[1])) continue;
    out[match[1]] = unquote(match[2]);
  }
  for (const name of wanted) {
    const fromEnv = process.env[name];
    if (fromEnv != null && fromEnv.trim() !== '') out[name] = fromEnv.trim();
  }
  return out;
}

/** A bare slot name as serf's VDS web branch validates it (never a path). */
export function plainSlotName(raw) {
  const s = String(raw ?? '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s) && s !== 'html' ? s : '';
}

/**
 * The rows of one build, merged: .env at `root` under the real environment.
 * (what the vite configs hand to deployConfig)
 */
export function buildEnv(root) {
  return readEnvRows(root);
}

/**
 * Placement facts for one build.
 *  - base: where this build is served from (Vite `base`). Explicit `BASE` row
 *    wins; on a VDS hosting the slot IS the public path (/<slot>/), exactly as
 *    serf's nginx branch serves it; anything else is served from the root.
 *  - backendUrl: the disc back (PRJ_BACKEND_URL row, else the prod default).
 *  - featUrl / publicUrl / tag: public rows used for build-time defaults.
 */
export function deployConfig(env = process.env) {
  const pick = (...keys) => {
    for (const k of keys) {
      const v = String(env[k] ?? '').trim();
      if (v) return v;
    }
    return '';
  };
  const domain = pick('HST_SERVICE_DOMAIN').toLowerCase();
  const slot = plainSlotName(env.HST_REVERSED_PROXY_SLOT);
  const rawPrefix = pick('HST_API_PREFIX').replace(/^\/+|\/+$/g, '');
  const prefix = rawPrefix ? '/' + rawPrefix : '';
  const explicit = pick('BASE', 'VITE_BASE');

  let base = '/';
  let baseWhy = 'served from the origin root';
  if (explicit.startsWith('/')) {
    base = explicit.endsWith('/') ? explicit : explicit + '/';
    baseWhy = 'BASE row';
  } else if (domain === 'vds' && slot && (!prefix || prefix === '/' + slot)) {
    base = '/' + slot + '/';
    baseWhy = `VDS web slot "${slot}" (serf serves it at /${slot}/)`;
  }

  const backendUrl = (pick('PRJ_BACKEND_URL', 'VITE_BACKEND_URL') || DEFAULT_BACKEND).replace(/\/+$/, '');
  return {
    base,
    baseWhy,
    slot: domain === 'vds' ? slot : '',
    backendUrl,
    backendIsDefault: !pick('PRJ_BACKEND_URL', 'VITE_BACKEND_URL'),
    featUrl: pick('FEAT_URL', 'VITE_FEAT_URL').replace(/\/+$/, ''),
    publicUrl: pick('HST_DEPLOYMENT_URL', 'HST_HOSTING_DEPLOYMENT_URL').replace(/\/+$/, ''),
    tag: pick('TAG_VERSION', 'VITE_TAG'),
  };
}

/** The subset the BROWSER may know (goes into the bundle through `define`). */
export function clientBuild(cfg, extra = {}) {
  return {
    base: cfg.base,
    backendUrl: cfg.backendUrl,
    featUrl: cfg.featUrl,
    publicUrl: cfg.publicUrl,
    slot: cfg.slot,
    tag: cfg.tag,
    builtAt: new Date().toISOString(),
    ...extra,
  };
}
