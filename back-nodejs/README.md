# disc back (Node — retired from prod 2026-12-16)

> This is the ORIGINAL TypeScript/Express backend, moved here when the project
> gained a Python rewrite in `back/` (VH/Passenger-deployable, same API, same
> DB). Kept runnable for reference and local use; deploys target `back/` now.

One HTTP API in front of many cloud storage accounts. Each connected Google Drive account is a
**disc**; every stored **file** is tracked in MySQL and streamed to and from its disc. TypeScript
on Node with Express 4.

```bash
cd back
npm install
cp .env.example .env     # fill it in — see "Env rows"
npm run migrate          # creates the tables (idempotent)
npm run db:check         # server version, who it thinks you are, grants, tables
npm start                # http://localhost:3021
```

| command | what it does |
|---|---|
| `npm run dev` | start, restart on change |
| `npm run typecheck` / `npm test` | type-check; run the suite (needs `PRJ_DB_*` rows) |
| `npm run migrate` / `npm run migrate:status` | apply / list SQL migrations in `migrations/` |
| `npm run db:check` | read-only look at the database this backend uses |
| `npm run key:create -- --host <host> [--name <label>]` | create an API key, prints it once |

## 1. Google: one OAuth client for every account

Done once. Every account you connect afterwards authorizes this same client and gets its own
refresh token.

1. [Google Cloud Console](https://console.cloud.google.com/) → create a project.
2. **APIs & Services → Library** → *Google Drive API* → Enable.
3. **Google Auth Platform → Audience**: External, then **Publish app**. In "Testing" the
   refresh tokens die after 7 days; published, they last until revoked. Using your own accounts
   needs no Google review — click *Advanced → continue* once on the consent screen.
4. **Google Auth Platform → Data Access**: add the scopes from `PRJ_GOOGLE_SCOPES`.
5. **Google Auth Platform → Clients → Create client**: type *Web application*, and add the
   authorized redirect URI `<PRJ_BASE_URL><HST_API_PREFIX>/auth/google/callback`
   (default `http://localhost:3021/auth/google/callback`).
6. Copy the client id and secret into `PRJ_GOOGLE_CLIENT_ID` / `PRJ_GOOGLE_CLIENT_SECRET`.

Default scope is `drive.file`: the app only touches files it created itself. Set
`PRJ_GOOGLE_SCOPES=https://www.googleapis.com/auth/drive` to also use files that already exist.

> Service accounts created after 2025-06-15 cannot own files in a personal Drive. Connect
> accounts through OAuth (above); a service account only works against a Shared Drive, added
> by hand with `POST /discs`.

## 2. Env rows (safe api v2 naming)

`PRJ_*` are the app's own rows, `HST_*` are hosting placement, `FEAT_*` configure the feat
backend-slots loader. Unprefixed `PRJ_` names work for local runs.

| row | meaning |
|---|---|
| `PRJ_DB_HOST` `PRJ_DB_PORT` `PRJ_DB_DATABASE` `PRJ_DB_USERNAME` `PRJ_DB_PASSWORD` | MySQL 5.7 database |
| `PRJ_ENCRYPTION_KEY` | seals disc credentials and account passwords in the DB. `openssl rand -hex 32`. Changing it makes stored credentials unreadable |
| `PRJ_ADMIN_TOKEN` | admin routes. `openssl rand -hex 24`. Empty = admin routes stay closed |
| `PRJ_BASE_URL` | public origin of this backend, no trailing slash |
| `PRJ_GOOGLE_CLIENT_ID` `PRJ_GOOGLE_CLIENT_SECRET` | the OAuth client from step 1 |
| `PRJ_GOOGLE_REDIRECT_URI` | default `<PRJ_BASE_URL><HST_API_PREFIX>/auth/google/callback` |
| `PRJ_GOOGLE_SCOPES` | default `drive.file` + `userinfo.email` |
| `PRJ_GOOGLE_ROOT_FOLDER_NAME` | folder the app keeps its files in on each Drive. Default `DISC` |
| `PRJ_UPLOAD_MAX_BYTES` | largest single upload. Default 1 GiB |
| `HST_PORT` | listen port. Falls back to `PORT`, then 3021 |
| `HST_API_PREFIX` | serve the whole API under one path, e.g. `/disc` behind a reverse proxy |
| `FEAT_URL` `FEAT_GET_UPDATES_SLOT` `FEAT_OPENAPI_SLOT` | feat features to mount. See "feat backend-slots" |

## 3. First key, first account

```
npm run key:create -- --host my-app --name "my app server"     # prints disc_…
```

or `POST /api-keys` with the `X-Admin-Token` header. Then, in a browser:

```
http://localhost:3021/auth/google/start?token=<ADMIN_TOKEN>
```

Sign in with the Google account to use. It becomes a disc, with an app folder and a quota
reading. The same flow again for the same account only refreshes its token.

## API

Live, always-current spec at `/openapi.json`; `/openapi/validate` reports how many routes are
documented. `X-API-Key` is a key from `/api-keys`, `X-Admin-Token` is `PRJ_ADMIN_TOKEN`.

| method & path | auth | purpose |
|---|---|---|
| `POST /files` | key | upload. Multipart `file`; optional `discId`, `path`, `visibility` |
| `GET /files` | key | list this host's files. `?path=` `?recursive=1` `?status=` `?discId=` `?limit=` |
| `GET /files/:publicId` | key | file metadata |
| `GET /files/:publicId/download` | none if public, else owner or admin | the bytes. `?inline=1` lets a browser render safe types |
| `DELETE /files/:publicId` | owner or admin | delete on the disc, mark the row deleted |
| `GET /discs` `GET /discs/:id` | key | connected accounts; never credentials |
| `POST /discs` `PATCH /discs/:id` `POST /discs/:id/sync` `DELETE /discs/:id` | admin | add by hand, change, re-check against the provider, remove |
| `POST /api-keys` `GET /api-keys` `DELETE /api-keys/:id` | admin | create (shown once), list, revoke |
| `GET /events` | admin | audit trail: connect, sync, upload, download, delete |
| `GET /auth/google/start` `GET /auth/google/callback` | admin token as `?token=` / state | the browser connect flow |
| `GET /` `GET /privacy` | none | public home page and privacy policy (Google OAuth branding points here) |
| `GET /get-updates` `GET /openapi.json` `GET /openapi/validate` | none | feat features |

Rules worth knowing:

- **A file belongs to the host of the key that stored it.** Another host's key gets a 403 on a
  private file; an admin token goes anywhere.
- **A disc is picked for an upload** when no `discId` is given: active, with room if the quota is
  known, highest `priority` first.
- **Disc status** is kept by the service: `active`, `full` (quota gone), `auth_error` (token
  rejected — reconnect), `disabled` (switched off by an admin; a sync does not wake it).
- Provider errors surface as `502 disc_auth_error`, `502 disc_access_denied`, `507 disc_full`,
  `507 no_disc_available`, `404 remote_file_missing`.

## feat backend-slots

`features/loader.js` + `loader.d.ts` are the vendored loader (v4, from `feat`). Do not edit them
here. Features are configured by env rows and fetched from `FEAT_URL` when the server boots:

```
FEAT_URL=https://feat.twc1.net
FEAT_GET_UPDATES_SLOT=route
FEAT_OPENAPI_SLOT=route
```

The host places two anchors for middleware features — `feat.slot('pre-auth')` before
authentication and `feat.slot('post-auth')` after it — so a feature can be mounted into either
with `FEAT_<ID>_SLOT=pre-auth`. A feature that fails to mount is logged and skipped; the server
still starts. A feat deploy therefore reaches this service on its next restart.

## Hosting

- Needs Node 20 or newer. `npm start` runs the TypeScript directly through `tsx`.
- Behind a reverse proxy set `HST_API_PREFIX=/disc`: the whole API, feat routes included, then
  lives under `/disc`.
- The MySQL user can be bound to allowed IPs. `npm run db:check` prints the address the server
  sees (`authenticated cs99850_disc@<ip>`); that address must be allowed in the hosting panel.
- New database connections are retried on a connect timeout, and one pooled connection is kept
  warm, because idle ones are dropped by the server after 60 s.

## Layout

```
src/app.ts              boot and request pipeline (prefix → feat → public → admin → key → API)
src/config.ts           env rows: PRJ_ first, unprefixed fallback
src/db.ts               pool: strict mode + UTC on every session, connect retry
src/crypto.ts           AES-256-GCM, sealed values bound to their row
src/providers/          StorageProvider interface, registry, Google Drive
src/routes/             one file per resource; every route documented for /openapi.json
src/services/           disc sync, file helpers
src/store/              SQL
migrations/             numbered .sql files, remembered in schema_migrations
features/               vendored feat loader
scripts/                migrate, db:check, key:create
tests/                  unit + HTTP integration against the real database with a fake provider
```
