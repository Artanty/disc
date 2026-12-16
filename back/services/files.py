"""File services — py twin of services/files.ts."""
import hashlib
import re

import db
import store_files
from errors import HttpError


def pick_disc(disc_types, size_bytes):
    """The disc an upload goes to when the caller does not choose: active,
    with room for the file when the quota is known, highest priority first,
    then the most free space."""
    if not disc_types:
        return None
    placeholders = ",".join(["%s"] * len(disc_types))
    rows = db.query(
        "SELECT * FROM discs "
        "WHERE status = 'active' AND disc_type IN (" + placeholders + ") "
        "AND (quota_total_bytes IS NULL OR quota_total_bytes - quota_used_bytes >= %s) "
        "ORDER BY priority DESC, (quota_total_bytes - quota_used_bytes) DESC, id ASC LIMIT 1",
        tuple(disc_types) + (size_bytes,))
    return rows[0] if rows else None


def file_json(row, api_prefix):
    metadata = row.get("metadata")
    if isinstance(metadata, str) and metadata:
        import json
        try:
            metadata = json.loads(metadata)
        except ValueError:
            pass
    return {
        "id": row["id"],
        "publicId": row["public_id"],
        "discId": row["disc_id"],
        "filename": row["filename"],
        "path": row["path"],
        "host": row["host"],
        "mimeType": row["mime_type"],
        "sizeBytes": int(row["size_bytes"] or 0),
        "sha256": row["sha256"],
        "visibility": row["visibility"],
        "status": row["status"],
        "metadata": metadata,
        "createdAt": db.iso_utc(row["created_at"]),
        "updatedAt": db.iso_utc(row["updated_at"]),
        "deletedAt": db.iso_utc(row["deleted_at"]),
        "downloadUrl": api_prefix + "/files/" + row["public_id"] + "/download",
    }


def get_file_or_throw(public_id):
    row = store_files.get_file_by_public_id(public_id, include_deleted=True) \
        if public_id else None
    if not row:
        raise HttpError(404, "file_not_found", "No file has that id.")
    if row["status"] == "deleted":
        raise HttpError(404, "file_deleted", "The file was deleted.")
    return row


def sanitize_filename(original):
    """A stored name is a name, not a path: keep the last segment, drop
    control characters."""
    base = re.split(r"[\\/]", original)[-1] if original else ""
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", base).strip()[:255]
    return cleaned or "file"


class HashingSink(object):
    """Wrap a file-like body, hashing bytes on their way to the provider."""
    def __init__(self, body):
        self.body = body
        self._hash = hashlib.sha256()

    def read(self, size=-1):
        chunk = self.body.read(size)
        if chunk:
            self._hash.update(chunk)
        return chunk

    def digest_hex(self):
        return self._hash.hexdigest()
