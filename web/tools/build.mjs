// One build, three artifacts — this is what serf's slave runs as `npm run build`:
//   dist/                 standalone app (index.html + assets; public/ is copied in,
//                         so serf's feat.json / version.json stamps land at the root)
//   dist/remote/          the same app as a native-federation remote for the ext host
//   dist/remoteEntry.json the remote's manifest (tools/remote-entry.mjs)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { REMOTE_DIR, writeRemoteEntry } from './remote-entry.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// via package.json: vite's exports map does not expose bin/vite.js
const viteBin = path.join(path.dirname(createRequire(import.meta.url).resolve('vite/package.json')), 'bin', 'vite.js');

function vite(args) {
  const r = spawnSync(process.execPath, [viteBin, ...args], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`[disc-web] build step failed: vite ${args.join(' ')} (exit ${r.status})`);
    process.exit(r.status ?? 1);
  }
}

vite(['build']);                                   // empties dist/
vite(['build', '--config', 'vite.remote.config.js']); // adds dist/remote/
writeRemoteEntry(path.join(root, 'dist'));

const size = (dir) => {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? size(p) : fs.statSync(p).size;
  }
  return total;
};
const kb = (n) => (n / 1024).toFixed(1) + ' KB';
console.log(`[disc-web] build ok -> dist/ ${kb(size(path.join(root, 'dist')))} (remote ${kb(size(path.join(root, 'dist', REMOTE_DIR)))})`);
