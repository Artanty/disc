import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { buildEnv, clientBuild, deployConfig } from './tools/deploy-config.mjs';

// Remote build for the ext host -> dist/remote/index.js (+ dist/remoteEntry.json,
// written by tools/build.mjs). Same source as the standalone app; `react` and
// `react-dom/client` stay BARE imports so the host's <script type="importmap">
// resolves them to its shared lane — one React instance across all remotes.
const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(() => {
  const cfg = deployConfig(buildEnv(root));
  return {
    root,
    // see vite.config.js: Vite's dotenv loader is kept away from the slave .env
    envDir: path.join(root, '.vite-env-none'),
    base: './',
    define: { __DISC_BUILD__: JSON.stringify(clientBuild(cfg)) },
    // classic JSX: see vite.config.js / src/react.js
    oxc: { jsx: { runtime: 'classic' } },
    build: {
      outDir: 'dist/remote',
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      minify: true,
      // public/ (feat.json, version.json) belongs to the standalone app only
      copyPublicDir: false,
      lib: { entry: path.resolve(root, 'src/index.jsx'), formats: ['es'], fileName: () => 'index.js' },
      rollupOptions: {
        external: ['react', 'react-dom', 'react-dom/client'],
        output: { entryFileNames: 'index.js', chunkFileNames: 'chunks/[name]-[hash].js' },
      },
    },
  };
});
