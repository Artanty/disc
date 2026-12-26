# disc@web

The disc frontend — one React source tree, three consumers:

- **standalone** — its own page (`dist/index.html` + assets), deployable to a VDS
  slot through serf's VDS web branch (`HST_SERVICE_DOMAIN=vds`,
  `HST_REVERSED_PROXY_SLOT=disc-web` → served at `/<slot>/`, hashed assets
  immutable, entry files revalidate, CORS open so the remote lane below works).
- **MFE remote (Vite build)** — `dist/remote/index.js` + `dist/remoteEntry.json`,
  a native-federation remote for the ext host: `react` / `react-dom/client` stay
  BARE imports resolved by the host's import map to its shared lane, so all
  remotes share one React. The host fetches `remoteEntry.json`, checks the
  `shared` floors (`^19.0.0`) and calls `mount(el)`.
- **MFE remote (source copy)** — the same `src/` copied into
  `ext/web/remotes-dev/disc/src` (a disc-repo git hook does it on `-d` commits)
  and bundled by the ext host's own esbuild. `src/index.jsx` deliberately uses
  nothing Vite-specific (no asset imports, no `import.meta.env` outside
  `config.js`), and every JSX module starts with `import React from "./react.js"`
  because both builds use the CLASSIC transform.

## Feature slots

Which feature mounts where is **data**, not code (the shared-features pattern
from stat/plst):

- `public/feat.json` — same-origin static file. serf master writes it on every
  web deploy from the project's safe `FEAT_*` rows (`FEAT_URL` + `FEAT_<ID>_SLOT`
  toggles), so changing a feature is a safe row + redeploy.
- baked bootstrap rows — the boot-critical infra (bus, global-loading,
  http-gate, wake-up), pinned versions, only present when `FEAT_URL` was baked
  at build time. Deploy rows REPLACE baked ones; `version: "off"` kills a
  feature (and its baked twin).
- `src/feat/FeatureSlot.jsx` renders them: script cache per URL, the bus loads
  first, everything fails silently — a feature must never break the page.

Slots: `app-init` (wake provider, `manual` — dormant until the gate asks),
`app-infra` (bus + global-loading + http-gate), `app-version`
(`<deploy-info src=version.json>`), `project-header` (`<redeploy-button>`).
Standalone mounts all four; remote mode mounts only `project-header` (the ext
host owns boot/infra/version chrome and its own wake target).

The gate: `window.FEAT_GATE_CONFIG` is installed before the http-gate bundle
loads; disc API calls go through `gatedFetch` — a 503/transport failure against
the back's origin parks the request, wakes the back over the bus, retries once.
See `src/feat/feat-gate.js`.

## Commands

```sh
npm install
npm run dev        # vite dev server (port 5174) — needs a back; point Settings at the mock
npm run mock       # in-memory disc API on :4190 (admin token mock-admin-token, seed key
                   #   disc_mock_seed) + stub feat features under /feat/<id>/<v>/js-web/
npm test           # static sanity check (identifier/import/declaration-order) + node --test
npm run build      # dist/ + dist/remote/ + dist/remoteEntry.json
npm run preview    # serve dist/ at its built base (slot-aware, CORS on) — NOT vite preview
```

Full offline E2E: `npm run build` with the deploy env rows of the mock
(`HST_SERVICE_DOMAIN=vds HST_REVERSED_PROXY_SLOT=disc-web PRJ_BACKEND_URL=http://127.0.0.1:4190
FEAT_URL=http://127.0.0.1:4190/feat`), copy a serf-like `feat.json` into
`dist/`, stamp `dist/version.json`, `npm run preview` — then the app runs
exactly like the deployed slot.

## Build-time config (public rows only)

serf drops the project's safe rows into `.env` next to this package. Vite's
dotenv loader is pointed AWAY from it (`envDir: .vite-env-none`) — that file also
holds secrets, and the loader would parse and report every row. Instead
`tools/deploy-config.mjs` reads ONLY the public placement rows:
`BASE`, `HST_SERVICE_DOMAIN`, `HST_REVERSED_PROXY_SLOT`, `HST_API_PREFIX`,
`PRJ_BACKEND_URL`, `FEAT_URL`, `HST_DEPLOYMENT_URL`, `TAG_VERSION`. They reach
the bundle via `define: __DISC_BUILD__` (see `src/config.js`); everything else
is unknown to the build.

## Settings / auth

Server URL, API key and admin token live in `localStorage`
(`disc.remote.settings` — the same key the old ext panel used). The back
checks `X-API-Key` on writes and `X-Admin-Token` on the admin routes; the UI
shows the admin sections only when a token is set.

## Gotchas encoded in tests

- `customElements.get()` returns a class — never pass it to a state setter
  (React would call it as an updater): `test/feat.test.mjs` guards the shape,
  `test/source-guard.test.mjs` guards the bare-import and classic-JSX rules.
- `apiUrl` is idempotent: `file.downloadUrl` may be a path OR an absolute URL.
- `Response.blob()` is a promise; previews read text from the stored blob.
- The upload queue lives outside React (navigating away keeps uploads running);
  XHR uploads bypass the gate, so cancel really cancels — but only while bytes
  are still being sent (a sent body is stored by the server regardless).
