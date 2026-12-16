"""Disc store — SQL + sealing, py twin of store/discs.ts. Sealing is bound to
the row (`disc:<id>:creds`); inserts go in two steps inside one transaction
because the row id is part of the seal."""
import config
import crypto
import db
from errors import HttpError


def creds_to_json(creds):
    if creds["kind"] == "oauth2":
        return {"refresh_token": creds["refreshToken"]}
    return {"client_email": creds["clientEmail"], "private_key": creds["privateKey"]}


def parse_creds(auth_type, raw):
    o = raw if isinstance(raw, dict) else {}
    if auth_type == "oauth2":
        refresh = o.get("refresh_token")
        if not isinstance(refresh, str) or not refresh.strip():
            raise HttpError(400, "invalid_request",
                            "creds.refresh_token is required for authType 'oauth2'.")
        return {"kind": "oauth2", "refreshToken": refresh.strip()}
    email = o.get("client_email")
    key = o.get("private_key")
    if not isinstance(email, str) or not email.strip() or not isinstance(key, str) or not key.strip():
        raise HttpError(400, "invalid_request",
                        "creds.client_email and creds.private_key are required for authType 'service_account'.")
    # keys pasted through env rows or panels often carry literal \n
    return {"kind": "service_account", "clientEmail": email.strip(),
            "privateKey": key.replace("\\n", "\n")}


def _creds_from_stored(auth_type, json_value):
    o = json_value if isinstance(json_value, dict) else {}
    if auth_type == "oauth2" and isinstance(o.get("refresh_token"), str):
        return {"kind": "oauth2", "refreshToken": o["refresh_token"]}
    if auth_type == "service_account" and isinstance(o.get("client_email"), str) \
            and isinstance(o.get("private_key"), str):
        return {"kind": "service_account", "clientEmail": o["client_email"],
                "privateKey": o["private_key"]}
    raise crypto.DecryptError("stored creds do not match auth_type '%s'" % auth_type)


def decrypt_creds(row):
    try:
        return _creds_from_stored(row["auth_type"],
                                  crypto.open_json(row["creds_enc"], config.ENCRYPTION_KEY,
                                                   "disc:%d:creds" % row["id"]))
    except HttpError:
        raise
    except crypto.DecryptError as err:
        raise HttpError(500, "creds_unreadable", "%s (disc #%d)" % (err, row["id"]))


def list_discs(types):
    if not types:
        return []
    placeholders = ",".join(["%s"] * len(types))
    return db.query("SELECT * FROM discs WHERE disc_type IN (%s) "
                    "ORDER BY priority DESC, id ASC" % placeholders, tuple(types))


def get_disc(id):
    rows = db.query("SELECT * FROM discs WHERE id = %s LIMIT 1", (id,))
    return rows[0] if rows else None


def get_disc_by_account(disc_type, acc_email):
    rows = db.query("SELECT * FROM discs WHERE disc_type = %s AND acc_email = %s LIMIT 1",
                    (disc_type, acc_email))
    return rows[0] if rows else None


def insert_disc(disc):
    """Two-step insert in one transaction — the id is part of the seal."""
    db.begin()
    try:
        _, disc_id = db.execute(
            "INSERT INTO discs (name, acc_email, acc_pass_enc, disc_type, auth_type, "
            "creds_enc, root_folder_id, priority) VALUES (%s, %s, %s, %s, %s, '', %s, %s)",
            (disc["name"], disc["accEmail"],
             "" if disc["accPass"] is not None else None,
             disc["discType"], disc["authType"], disc["rootFolderId"], disc["priority"]))
        db.execute("UPDATE discs SET creds_enc = %s, acc_pass_enc = %s WHERE id = %s",
                   (crypto.seal_json(creds_to_json(disc["creds"]), config.ENCRYPTION_KEY,
                                     "disc:%d:creds" % disc_id),
                    None if disc["accPass"] is None
                    else crypto.seal_json({"acc_pass": disc["accPass"]}, config.ENCRYPTION_KEY,
                                          "disc:%d:acc_pass" % disc_id),
                    disc_id))
        db.commit()
        return disc_id
    except Exception:  # noqa: BLE001
        db.rollback()
        raise


_COLUMN_SQL = [
    ("name", "name = %s"),
    ("priority", "priority = %s"),
    ("status", "status = %s"),
    ("rootFolderId", "root_folder_id = %s"),
    ("avatarId", "avatar_id = %s"),
]


def update_disc(id, patch):
    """Sealed fields (creds/accPass) seal against THIS row id."""
    sets = []
    params = []
    for field, sql in _COLUMN_SQL:
        if field not in patch:
            continue
        sets.append(sql)
        params.append(patch[field])
    if "accPass" in patch:
        sets.append("acc_pass_enc = %s")
        params.append(None if patch["accPass"] is None
                      else crypto.seal_json({"acc_pass": patch["accPass"]},
                                            config.ENCRYPTION_KEY,
                                            "disc:%d:acc_pass" % id))
    if "creds" in patch and patch["creds"] is not None:
        sets.append("creds_enc = %s")
        params.append(crypto.seal_json(creds_to_json(patch["creds"]), config.ENCRYPTION_KEY,
                                       "disc:%d:creds" % id))
    if not sets:
        return
    params.append(id)
    db.execute("UPDATE discs SET " + ", ".join(sets) + " WHERE id = %s", tuple(params))


def set_disc_health(id, status=None, last_error=None, synced=False):
    """A null status leaves the current one alone; a disc an admin switched off
    stays off whatever the provider says."""
    sets = ["status = CASE WHEN status = 'disabled' THEN status ELSE COALESCE(%s, status) END",
            "last_error = %s"]
    params = [status, last_error]
    if synced:
        sets.append("last_synced_at = NOW()")
    params.append(id)
    db.execute("UPDATE discs SET " + ", ".join(sets) + " WHERE id = %s", tuple(params))


def bump_disc_used_bytes(id, delta_bytes):
    db.execute("UPDATE discs SET quota_used_bytes = GREATEST(0, "
               "CAST(quota_used_bytes AS SIGNED) + %s) WHERE id = %s", (delta_bytes, id))


def delete_disc(id):
    db.execute("DELETE FROM discs WHERE id = %s", (id,))
