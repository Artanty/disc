#!/usr/bin/env node
// Static sanity check. The bundler turns this source into three artifacts
// without ever asking whether every identifier exists — a misspelled helper or
// a `const` used above its declaration builds fine and dies in the browser.
// TypeScript in checkJs mode answers exactly those questions; everything else
// it has to say about untyped code is noise and is ignored.
//
//   npm run check
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// typescript's exports map hides its package.json: resolve the entry point, the CLI sits next to it
const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript')), '..', 'bin', 'tsc');

// diagnostics that mean "this code cannot run":
const REAL = new Set([
  'TS2304', // Cannot find name
  'TS2305', // Module declares no exported member
  'TS2307', // Cannot find module
  'TS2448', // Block-scoped variable used before its declaration
  'TS2449', // Class used before its declaration
  'TS2454', // Variable used before being assigned
  'TS2552', // Cannot find name (did you mean …)
  'TS2686', // refers to a UMD global, but the current file is a module
  'TS2724', // Module has no exported member (default import)
]);
// build-time constants injected with `define` — unknown to the compiler by design
const ALLOWED = [
  { code: 'TS2304', test: /'__DISC_BUILD__'/ },
];

const run = spawnSync(process.execPath, [tsc, '-p', 'tsconfig.check.json', '--pretty', 'false'], { cwd: root, encoding: 'utf8' });
const lines = (run.stdout + '\n' + run.stderr).split(/\r?\n/);
const problems = [];
for (const line of lines) {
  const m = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(line);
  if (!m || !REAL.has(m[4])) continue;
  if (ALLOWED.some((a) => a.code === m[4] && a.test.test(line))) continue;
  problems.push(line);
}
if (run.status !== 0 && !run.stdout && !run.stderr) {
  console.error('[disc-web] check: tsc did not run', run.error || run.status);
  process.exit(2);
}
if (problems.length) {
  console.error('[disc-web] check: ' + problems.length + ' problem' + (problems.length === 1 ? '' : 's'));
  for (const p of problems) console.error('  ' + p);
  process.exit(1);
}
console.log('[disc-web] check ok (identifiers, imports, declaration order)');
