"""Plain module constants from env (loaded via load_dotenv in app.py).

safe api v2 row reader mirrors back-nodejs/src/config.ts prj(): PRJ_<NAME>
first, unprefixed fallback for local dev (same _prj rule as seer@back).
"""
import hashlib
import os
import re
import sys

from errors import ConfigError


def _env():
    return {k: v for k, v in os.environ.items() if isinstance(v, str)}


def prj(env, name):
    """PRJ_<NAME> first, unprefixed fallback."""
    return ((env.get("PRJ_" + name) or env.get(name) or "")).strip()


def int_or(env, name, fallback):
    raw = (env.get(name) or "").strip()
    try:
        n = int(raw)
        return n if n > 0 else fallback
    except ValueError:
        return fallback


def normalize_prefix(raw):
    """'disc', '/disc', '/disc/' -> '/disc'; unset -> ''."""
    p = (raw or "").strip().rstrip("/")
    if not p:
        return ""
    return p if p.startswith("/") else "/" + p


_HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")
_B64 = re.compile(r"^[A-Za-z0-9+/]+={0,2}$")


def parse_encryption_key(raw):
    """64 hex chars or 32-byte base64 -> those bytes; anything else -> sha256 of the text."""
    import base64
    import binascii

    if _HEX64.match(raw):
        return binascii.unhexlify(raw)
    if _B64.match(raw):
        try:
            decoded = base64.b64decode(raw, validate=True)
            if len(decoded) == 32:
                return decoded
        except (binascii.Error, ValueError):
            pass
    return hashlib.sha256(raw.encode("utf-8")).digest()


ENV = _env()

HOST = "127.0.0.1"
PORT = int_or(ENV, "HST_PORT", int_or(ENV, "PORT", 3021))
API_PREFIX = normalize_prefix(ENV.get("HST_API_PREFIX"))

DB_HOST = prj(ENV, "DB_HOST")
DB_PORT = int_or(ENV, "DB_PORT", 3306)
DB_DATABASE = prj(ENV, "DB_DATABASE")
DB_USERNAME = prj(ENV, "DB_USERNAME")
DB_PASSWORD = prj(ENV, "DB_PASSWORD")
DB_POOL_SIZE = int_or(ENV, "DB_POOL_SIZE", 10)

_KEY_RAW = prj(ENV, "ENCRYPTION_KEY")
if not _KEY_RAW:
    # NOT a boot-breaker (seer rule: /get-updates must answer) — API routes
    # that need sealing raise when they reach for the key.
    ENCRYPTION_KEY = None
    print("[disc] missing env row: PRJ_ENCRYPTION_KEY — sealing disabled", file=sys.stderr)
else:
    ENCRYPTION_KEY = parse_encryption_key(_KEY_RAW)
ADMIN_TOKEN = prj(ENV, "ADMIN_TOKEN")
BASE_URL = (prj(ENV, "BASE_URL") or ("http://localhost:%d" % PORT)).rstrip("/")

DEFAULT_GOOGLE_SCOPES = [
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/userinfo.email",
]
_scopes_raw = prj(ENV, "GOOGLE_SCOPES")
GOOGLE_SCOPES = [s.strip() for s in _scopes_raw.split(",") if s.strip()] or DEFAULT_GOOGLE_SCOPES
GOOGLE_CLIENT_ID = prj(ENV, "GOOGLE_CLIENT_ID")
GOOGLE_CLIENT_SECRET = prj(ENV, "GOOGLE_CLIENT_SECRET")
GOOGLE_REDIRECT_URI = prj(ENV, "GOOGLE_REDIRECT_URI") or (BASE_URL + API_PREFIX + "/auth/google/callback")
GOOGLE_ROOT_FOLDER_NAME = prj(ENV, "GOOGLE_ROOT_FOLDER_NAME") or "DISC"

YANDEX_CLIENT_ID = prj(ENV, "YANDEX_CLIENT_ID")
YANDEX_CLIENT_SECRET = prj(ENV, "YANDEX_CLIENT_SECRET")
YANDEX_ROOT_FOLDER_NAME = prj(ENV, "YANDEX_ROOT_FOLDER_NAME") or "DISC"
YANDEX_OAUTH_SCOPES = prj(ENV, "YANDEX_OAUTH_SCOPES") \
    or "cloud_api:disk.read,cloud_api:disk.info,cloud_api:disk.write"

UPLOAD_MAX_BYTES = int_or(ENV, "UPLOAD_MAX_BYTES", 1024 * 1024 * 1024)
OAUTH_STATE_TTL_MS = int_or(ENV, "OAUTH_STATE_TTL_MS", 10 * 60 * 1000)

DB_CONFIGURED = bool(DB_HOST and DB_DATABASE and DB_USERNAME)


def require_db_rows():
    missing = [n for n in ("DB_HOST", "DB_DATABASE", "DB_USERNAME") if prj(ENV, n) == ""]
    if missing:
        raise ConfigError("missing env rows: " + ", ".join("PRJ_" + m for m in missing))


__all__ = [name for name in dir() if not name.startswith("_")]
