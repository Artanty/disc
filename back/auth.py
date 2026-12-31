"""Auth gate — the Node pipeline's requireApiKey/requireAdmin as one Flask
before_request hook (the py feat loader has no middleware anchors).

Path classification mirrors the Node pipeline ORDER:
  public: /, /privacy, /auth/google/callback, /files/<id>/download (public
          files), /get-updates, /openapi.json (feat, mounted after)
  own-auth: /auth/google/start (?token=), /files/<id>/download private part,
          admin routes (X-Admin-Token)
  key: everything else under the API.
"""
import hashlib
import hmac
import re
import time

import flask

import config
import db
from errors import HttpError

_last_touch = {}


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def safe_equal(a, b):
    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def is_admin_request(req, allow_query=False):
    expected = config.ADMIN_TOKEN
    if not expected:
        return False
    presented = (req.headers.get("X-Admin-Token") or "").strip()
    if not presented and allow_query:
        presented = (req.args.get("token") or "").strip()
    return bool(presented) and safe_equal(presented, expected)


def require_admin(allow_query=False):
    if not config.ADMIN_TOKEN:
        raise HttpError(503, "admin_disabled",
                        "ADMIN_TOKEN is not set — admin routes are disabled.")
    if not is_admin_request(flask.request, allow_query):
        raise HttpError(401, "admin_unauthorized", "A valid admin token is required.")


def find_active_key(presented):
    rows = db.query(
        "SELECT id, name, host FROM api_keys WHERE key_hash = %s AND is_active = 1 "
        "AND revoked_at IS NULL LIMIT 1",
        (sha256_hex(presented),))
    return rows[0] if rows else None


def g():
    """Per-request context (Flask's g is py2.6+ safe; simple proxy import)."""
    from flask import g as _g
    return _g


def require_api_key():
    presented = (flask.request.headers.get("X-API-Key") or "").strip()
    if not presented:
        raise HttpError(401, "api_key_required", "Send an API key in the X-API-Key header.")
    key = find_active_key(presented)
    if not key:
        raise HttpError(401, "api_key_invalid", "Unknown or revoked API key.")
    g().apiKey = key
    now = time.time()
    if now - _last_touch.get(key["id"], 0) > 60:
        _last_touch[key["id"]] = now
        try:
            db.execute("UPDATE api_keys SET last_used_at = UTC_TIMESTAMP() WHERE id = %s",
                       (key["id"],))
        except Exception:  # noqa: BLE001
            pass  # informational column only


def can_use_private_file(file_host):
    key = getattr(g(), "apiKey", None)
    return (key is not None and key["host"] == file_host) or \
        is_admin_request(flask.request)


def forbid_unless_owner(file_host):
    if not can_use_private_file(file_host):
        raise HttpError(403, "file_forbidden", "This file belongs to another host.")


# Route classification for the gate.
_ADMIN_PREFIXES = ("/discs", "/api-keys", "/events", "/transfers")
# feat routes are PUBLIC by contract (only env NAMES leak from /get-updates;
# /openapi.json is unauthenticated) — they mount at boot after this gate, so
# list their mounts explicitly (mirrors the Node pipeline where feat routes
# sat before the auth middleware).
_FEAT_PUBLIC_PATHS = ("/get-updates", "/openapi.json", "/openapi/validate")

# TEMPORARY (2026-12-20): gate fully OFF for the Google branding verification
# attempt — every attempt so far failed on crawler-facing 401s; remove every
# variable from the equation. RESTORE after verification passes: set to False
# and deploy. Private-file re-checks inside the routes remain active (they
# don't run for anonymous users — downloads of private files will 401 via the
# route's own check).
_GATE_OFF = True


def gate():
    """One before_request hook classifying every request the Node pipeline did
    by position. Runs for feat routes too — they are public by contract and
    listed here explicitly."""
    if _GATE_OFF:
        return None
    path = flask.request.path
    method = flask.request.method

    if method == "OPTIONS":
        return None  # CORS preflight

    # HEAD rides the same rules as GET (Google's verification crawler sends
    # HEAD; a 401 there reads as "behind a login page" and fails branding
    # review — found live 2026-12-19).
    read = method in ("GET", "HEAD")

    # public pages
    if path in ("/", "/privacy", "/terms", "/robots.txt", "/sitemap.xml") and read:
        return None
    # feat features (public by contract)
    if path in _FEAT_PUBLIC_PATHS and read:
        return None
    # google connect: callback proves itself by state; start takes ?token= (admin)
    if path == "/auth/google/callback":
        return None
    if path == "/auth/google/start":
        require_admin(allow_query=True)
        return None
    # yandex connect: device-code flow — start shows the code, poll finishes
    # the connect (no redirect callback to trust)
    if path in ("/auth/yandex/start", "/auth/yandex/poll"):
        require_admin(allow_query=True)
        return None
    # public download: a PUBLIC file needs no auth; a private one falls into
    # the key gate below (handled inside the route itself, which re-checks).
    m = re.match(r"^/files/[^/]+/download$", path)
    if m and read:
        return None  # the route decides: public -> stream, private -> auth
    # transfer admin actions on files (replicate/move/replicas) — own auth
    m = re.match(r"^/files/[^/]+/(replicate|move|replicas)$", path)
    if m and (read or method == "POST"):
        require_admin()
        return None
    # admin routes (own auth) — except the GET disc views, which an API key
    # may also reach (Node: registerDiscRoutes behind requireApiKey)
    for p in _ADMIN_PREFIXES:
        if not (path == p or path.startswith(p + "/")):
            continue
        read_view = (read and p == "/discs")
        if not read_view:
            require_admin()
            return None
        break  # fall through to the key gate
    # everything else = the API, behind the key
    require_api_key()
    return None
