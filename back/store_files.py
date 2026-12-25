"""File store — py twin of store/files.ts."""
import uuid

import db


def insert_file(file):
    """A row is created only after the provider holds the bytes — no file row
    without a remote file."""
    public_id = str(uuid.uuid4())
    db.execute(
        "INSERT INTO files (public_id, disc_id, remote_file_id, filename, path, host, "
        "mime_type, size_bytes, sha256, visibility) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (public_id, file["discId"], file["remoteFileId"], file["filename"], file["path"],
         file["host"], file["mimeType"], file["sizeBytes"], file["sha256"],
         file["visibility"]))
    row = get_file_by_public_id(public_id, include_deleted=True)
    if not row:
        raise RuntimeError("file %s vanished right after insert" % public_id)
    return row


def get_file_on_disc(disc_id, remote_file_id, include_deleted=False):
    """The live row already occupying a disc slot — same (disc, remote id)
    backs the unique key, so re-uploads land here."""
    sql = "SELECT * FROM files WHERE disc_id = %s AND remote_file_id = %s"
    if not include_deleted:
        sql += " AND status <> 'deleted'"
    rows = db.query(sql + " LIMIT 1", (disc_id, remote_file_id))
    return rows[0] if rows else None


def get_file_by_public_id(public_id, include_deleted=False):
    sql = "SELECT * FROM files WHERE public_id = %s "
    if not include_deleted:
        sql += "AND status <> 'deleted' "
    rows = db.query(sql + "LIMIT 1", (public_id,))
    return rows[0] if rows else None


def get_file_by_id(id):
    rows = db.query("SELECT * FROM files WHERE id = %s LIMIT 1", (id,))
    return rows[0] if rows else None


def _escape_like(text):
    out = []
    for ch in text:
        if ch in ("\\", "%", "_"):
            out.append("\\")
        out.append(ch)
    return "".join(out)


def list_files(filter_):
    """filter_: dict(status?, discId?, host?, visibility?, path?, recursive?,
    limit, offset). Default status: everything except deleted."""
    where = []
    params = []
    status = filter_.get("status")
    if status is None:
        where.append("status <> 'deleted'")
    elif status != "all":
        where.append("status = %s")
        params.append(status)
    if filter_.get("discId") is not None:
        where.append("disc_id = %s")
        params.append(filter_["discId"])
    if filter_.get("host") is not None:
        where.append("host = %s")
        params.append(filter_["host"])
    if filter_.get("visibility") is not None:
        where.append("visibility = %s")
        params.append(filter_["visibility"])
    path = filter_.get("path")
    if path is not None:
        if filter_.get("recursive"):
            where.append("(path = %s OR path LIKE CONCAT(%s, '/%%'))")
            base = _escape_like("" if path == "/" else path)
            params.append(path)
            params.append(base)
        else:
            where.append("path = %s")
            params.append(path)
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    counts = db.query("SELECT COUNT(*) AS n FROM files " + clause, tuple(params))
    total = int(counts[0]["n"]) if counts else 0
    rows = db.query("SELECT * FROM files " + clause +
                    " ORDER BY id DESC LIMIT %s OFFSET %s",
                    tuple(params) + (filter_["limit"], filter_["offset"]))
    return rows, total


def overwrite_file(id, fields):
    """Refresh a live row whose (disc, remote) slot got new provider bytes:
    revive a tombstone too (undelete) when the caller asks for it."""
    sets = ["remote_file_id = %s", "filename = %s", "mime_type = %s",
            "size_bytes = %s", "sha256 = %s", "visibility = %s", "host = %s",
            "updated_at = NOW()"]
    params = [fields["remoteFileId"], fields["filename"], fields["mimeType"],
              fields["sizeBytes"], fields["sha256"], fields["visibility"],
              fields["host"]]
    if fields.get("revive"):
        sets += ["status = 'active'", "deleted_at = NULL"]
    params.append(id)
    db.execute("UPDATE files SET " + ", ".join(sets) + " WHERE id = %s",
               tuple(params))
    return get_file_by_id(id)


def soft_delete_file(id):
    db.execute("UPDATE files SET status = 'deleted', deleted_at = NOW() WHERE id = %s", (id,))


def set_file_primary(file_id, disc_id, remote_file_id):
    """Repoint the home pointer after a move/rebalance transfer."""
    db.execute("UPDATE files SET disc_id = %s, remote_file_id = %s, updated_at = NOW() "
               "WHERE id = %s", (disc_id, remote_file_id, file_id))


def count_live_files(disc_id):
    rows = db.query("SELECT COUNT(*) AS n FROM files WHERE disc_id = %s AND status <> 'deleted'",
                    (disc_id,))
    return int(rows[0]["n"]) if rows else 0


def count_all_files(disc_id):
    """Disc-delete guard counts soft-deleted rows too — the FK is RESTRICT, so
    deleting a disc with only soft-deleted files would 500 otherwise (the
    Node backend's latent behavior; improved here to a clear 409)."""
    rows = db.query("SELECT COUNT(*) AS n FROM files WHERE disc_id = %s", (disc_id,))
    return int(rows[0]["n"]) if rows else 0


def purge_files_of_disc(disc_id):
    """Hard delete — maintenance and tests only. The API soft-deletes."""
    db.execute("DELETE FROM files WHERE disc_id = %s", (disc_id,))
