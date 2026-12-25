"""disc back (python) — one HTTP API in front of many cloud storage accounts.

Flask rewrite of back-nodejs/ (TypeScript/Express) for Timeweb VH (Passenger).
Same API, same MySQL schema, same sealed-credential format. VH restrictions
(seer KB): py3.6 syntax, floor-pin requirements, Flask <=2.1 in the slot (no
bare-list returns), explicit-Path dotenv (Passenger never chdirs), boot never
breaks on DB failure so /get-updates + /openapi.json keep answering.
"""
import os
import sys


from dotenv import load_dotenv

# explicit path: Passenger/wsgi does not chdir into the slot — bare
# load_dotenv() searches from the CWD and finds nothing (seer gotcha, broke 3x).
# BEFORE the config import.
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

import flask  # noqa: E402

import config  # noqa: E402
from errors import HttpError, register_error_handler  # noqa: E402

app = flask.Flask(__name__)
# openapi feature title override (feat openapi/v2/py) — else info.title falls
# back to the import name "app" and noy imports it as 'app'.
app.config["OPENAPI_TITLE"] = "disc@back"


@app.after_request
def cors(resp):
    resp.headers["Access-Control-Allow-Origin"] = "*"
    resp.headers["Access-Control-Allow-Headers"] = "Content-Type, X-API-Key, X-Admin-Token"
    resp.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    return resp


# ---------------------------------------------------------------------------
# routes. Registration order mirrors the Node pipeline semantics:
#   public pages -> own-auth routes (public download, google auth, admin)
#   -> api-key gate (before_request hook) -> the API -> 404 -> error handler.
# The py feat loader has no middleware anchors, so the Node pre-auth/post-auth
# anchors become the before_request classification in auth.py.
from routes.pages import register as register_pages  # noqa: E402
from routes.google_auth import register as register_google_auth  # noqa: E402
from routes.yandex_auth import register as register_yandex_auth  # noqa: E402
from routes.admin import register as register_admin  # noqa: E402  (discs+api_keys+events)
from routes.transfers import register as register_transfers  # noqa: E402
from routes.files import register as register_files  # noqa: E402

register_pages(app)
register_google_auth(app)
register_yandex_auth(app)
register_admin(app)  # own auth (X-Admin-Token) — must precede the api-key gate
register_transfers(app)  # transfer admin actions (own auth, same position)
register_files(app)

# providers (google only for now; a new backend plugs in by registering)
from providers import registry  # noqa: E402

registry.register_defaults()

import auth  # noqa: E402

app.before_request(auth.gate)

register_error_handler(app)

# prefix middleware LAST, wrapping the whole app (no-op on VH — .htaccess
# already strips the prefix; active when the app runs behind a path-based
# proxy, e.g. the VDS nginx or local tests).
import prefix  # noqa: E402

if prefix.PREFIX:
    app.wsgi_app = prefix.PrefixMiddleware(app.wsgi_app, prefix.PREFIX)

# feat backend slots (know rules #4): the loader is the only vendored feat
# file; features arrive by env config (FEAT_<ID>_SLOT rows + FEAT_URL) and
# resolve remotely at boot. Silent-fail per feature — boot never breaks.
import features.loader as feat_loader  # noqa: E402

try:
    FEAT_MOUNTED = feat_loader.mount_backend_features(app)
except Exception as exc:  # noqa: BLE001
    print("[disc] feat mount failed:", exc, file=sys.stderr)
    FEAT_MOUNTED = []


def main():
    if hasattr(sys.stdout, "reconfigure"):  # py3.7+; VH host python is 3.6
        sys.stdout.reconfigure(line_buffering=True)
    app.run(host=config.HOST, port=config.PORT)


if __name__ == "__main__":
    main()
