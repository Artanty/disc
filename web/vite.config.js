import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { buildEnv, clientBuild, deployConfig } from './tools/deploy-config.mjs';

// Standalone app build -> dist/ (index.html + assets + everything in public/).
const root = path.dirname(fileURLToPath(import.meta.url));

// serf's slave drops the project's safe rows (secrets included) into <root>/.env
// before this build. Vite is pointed at a directory that holds no env files so
// its dotenv loader never parses it; the few public rows are read by
// tools/deploy-config.mjs instead and reach the bundle only through `define`.
const ENV_DIR = path.join(root, '.vite-env-none');

export default defineConfig(({ mode }) => {
  const cfg = deployConfig(buildEnv(root));
  return {
    root,
    envDir: ENV_DIR,
    base: cfg.base,
    define: { __DISC_BUILD__: JSON.stringify(clientBuild(cfg)) },
    // classic JSX (React.createElement): every JSX module keeps `React` in
    // scope — see src/react.js for why the automatic runtime is not an option
    oxc: { jsx: { runtime: 'classic' } },
    build: { outDir: 'dist', emptyOutDir: true, target: 'es2022', sourcemap: false },
    server: { port: 5174, strictPort: true },
    // same-origin by default; CORS lets another origin (the ext host) load this
    // build's remote from `vite preview` during development
    preview: { port: 4180, strictPort: true, headers: { 'Access-Control-Allow-Origin': '*' } },
  };
});
