"""API-key store + generation — py twin of store/apiKeys.ts + keys.ts."""
import base64
import hashlib
import hmac
import os

import db

KEY_PREFIX = "disc_"


def sha256_hex(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def safe_equal(a, b):
    ba = a.encode("utf-8")
    bb = b.encode("utf-8")
    return len(ba) == len(bb) and hmac.compare_digest(ba, bb)


def generate_api_key():
    """192 bits of entropy behind a recognisable prefix. Plaintext shown once,
    only the sha256 is persisted."""
    raw = base64.urlsafe_b64encode(os.urandom(24)).decode("ascii").rstrip("=")
    key = KEY_PREFIX + raw
    return {"key": key, "hash": sha256_hex(key), "prefix": key[:12]}


def create_api_key(name, host, key_hash, key_prefix):
    _, key_id = db.execute(
        "INSERT INTO api_keys (name, host, key_hash, key_prefix) VALUES (%s, %s, %s, %s)",
        (name, host, key_hash, key_prefix))
    return key_id


def list_api_keys():
    return db.query("SELECT id, name, host, key_prefix, is_active, last_used_at, "
                    "created_at, revoked_at FROM api_keys ORDER BY id ASC")


def get_api_key(id):
    rows = db.query("SELECT id, name, host FROM api_keys WHERE id = %s LIMIT 1", (id,))
    return rows[0] if rows else None


def revoke_api_key(id):
    affected, _ = db.execute(
        "UPDATE api_keys SET is_active = 0, revoked_at = NOW() "
        "WHERE id = %s AND revoked_at IS NULL", (id,))
    return affected > 0


def hard_delete_api_keys_named(name_prefix):
    db.execute("DELETE FROM api_keys WHERE name LIKE %s", (name_prefix + "%",))
