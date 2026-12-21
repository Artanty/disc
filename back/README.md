# disc back (python)

One HTTP API in front of many cloud storage accounts — the Python rewrite of
`../back-nodejs/` for **Timeweb VH (Passenger)**. Same API, same MySQL schema,
same sealed-credential format (interop-tested against the Node backend).

VH restrictions applied throughout (from the seer KB):

- **py3.6 syntax** — the VH host python (3.6) runs the slot venv.
- **requirements.txt floor pins only** — never floors the py3.6 pip can't satisfy.
  No google-api-python-client: Google Drive goes through plain `requests`.
- **Flask ≤ 2.1 in the slot** — never return a bare JSON list.
- **Passenger never chdirs** — dotenv is loaded by absolute path anchored on `__file__`.
- **Apache strips the Authorization header** — `.htaccess` carries `CGIPassAuth On`.
- **The boot never breaks on DB trouble** — `/get-updates` and `/openapi.json` answer
  while API routes answer 503.
- **PRJ_DB_HOST must be `localhost` on the slot** — the MySQL user is IP-bound and
  rejects the VH's own public IP.

## Layout

```
app.py            entry — Flask app, module level (wsgi boot has no main())
config.py         env rows (safe api v2: PRJ_*/HST_*/FEAT_*, _prj fallback)
db.py             pymysql, strict+UTC session, ping-reconnect
crypto.py         AES-256-GCM seal/open, Node-compatible (v1.<iv>.<tag>.<b64url>)
auth.py           ONE before_request gate replacing the Node middleware order
prefix.py         HST_API_PREFIX middleware (no-op on VH — .htaccess strips it)
migrate.py        numbered-SQL migrations (GET_LOCK + schema_migrations)
providers/        google.py, yandex.py (device-code OAuth, refresh-rotation persisted),
                  capabilities.py (region/size/cost), registry.py, types.py, errors.py
routes/           pages, google_auth, yandex_auth, transfers (replicate/move/drain/tick),
                  admin (api_keys/discs/events), files
services/         router.py (StorageRouter: placement + replica read chain),
                  placement.py (priority_free/round_robin/prefer_region/spread),
                  discs.py, files.py
store_*.py        SQL per table — sealed fields sealed against their row id
worker.py         transfer saga drainer (python worker.py --once | --interval N)
features/loader.py  vendored feat py loader (re-vendor, don't edit)
index.wsgi        Passenger entry (logging first, venv site-packages)
.htaccess         CGIPassAuth + rewrite into /index.wsgi
```

## Run

```bash
cd back
python3 -m venv venv
venv/bin/pip install -r requirements.txt
cp .env.example .env          # fill it in
venv/bin/python scripts/migrate.py          # apply migrations (idempotent)
venv/bin/python scripts/migrate.py --status
venv/bin/python app.py                      # http://localhost:3021
```

On the slot the serf VH python branch does all of this: rsync, slot venv pip
install, `touch tmp/restart.txt`.

## Differences from back-nodejs

- Service-account discs are not supported here: their auth needs RS256 signing,
  which the py3.6 stdlib cannot do. Connect accounts through the OAuth browser
  flow (`GET /auth/google/start?token=<ADMIN_TOKEN>`).
- The feat py loader has no middleware anchors, so the Node `pre-auth`/`post-auth`
  anchors became the single `before_request` classification in `auth.py`.
- The OAuth `state` store is in-memory — a Passenger process recycle between
  `/auth/google/start` and the callback means starting the connect again.
