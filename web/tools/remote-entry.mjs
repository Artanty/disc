// The ext host's remote manifest for this build (native federation).
//
// The host (../ext web/src/registry.js) fetches the manifest, checks our
// `shared` ranges against the React version it packaged, then imports
// `exposes['.']` and calls `mount(el)`. Its check accepts `*`, an exact version
// or `^major.minor.patch` — and requires the HOST's version to be >= the floor.
// So the floor is the oldest React this bundle really runs on, not the version
// it happened to be built with: ^19.0.0 works in any React 19 host.

import fs from 'node:fs';
import path from 'node:path';

export const REMOTE_NAME = 'disc';
export const REMOTE_DIR = 'remote';
export const SHARED_FLOOR = { react: '19.0.0', 'react-dom/client': '19.0.0' };

export function remoteEntry() {
  return {
    name: REMOTE_NAME,
    exposes: { '.': `./${REMOTE_DIR}/index.js` },
    shared: Object.fromEntries(Object.entries(SHARED_FLOOR).map(([k, v]) => [k, '^' + v])),
  };
}

export function writeRemoteEntry(distDir) {
  const file = path.join(distDir, 'remoteEntry.json');
  fs.writeFileSync(file, JSON.stringify(remoteEntry(), null, 2) + '\n');
  return file;
}
