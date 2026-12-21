"""Replica store — one row per physical copy of a file. The primary pointer
stays on files (disc_id/remote_file_id); replicas make reads fall back and
transfers retire discs. No secrets here, so no sealing."""
import db


def insert_replica(file_id, disc_id, remote_file_id, size_bytes=0,
                   sha256=None, state="copying"):
    _, replica_id = db.execute(
        "INSERT INTO file_replicas (file_id, disc_id, remote_file_id, size_bytes, "
        "sha256, state) VALUES (%s, %s, %s, %s, %s, %s)",
        (file_id, disc_id, remote_file_id, size_bytes, sha256, state))
    return replica_id


def get_replica(replica_id):
    rows = db.query("SELECT * FROM file_replicas WHERE id = %s LIMIT 1", (replica_id,))
    return rows[0] if rows else None


def set_replica_state(replica_id, state, sha256=None, checked=False):
    sets = ["state = %s"]
    params = [state]
    if sha256 is not None:
        sets.append("sha256 = %s")
        params.append(sha256)
    if checked:
        sets.append("last_checked_at = NOW()")
    params.append(replica_id)
    db.execute("UPDATE file_replicas SET " + ", ".join(sets) + " WHERE id = %s",
               tuple(params))


def replicas_for_file(file_id, state=None):
    """All replicas of a file joined with their disc, best first: requested
    state only, disc priority DESC, then most recent."""
    sql = ("SELECT r.*, d.disc_type, d.status AS disc_status, d.priority AS disc_priority "
           "FROM file_replicas r JOIN discs d ON d.id = r.disc_id "
           "WHERE r.file_id = %s ")
    params = [file_id]
    if state is not None:
        sql += "AND r.state = %s "
        params.append(state)
    sql += "ORDER BY d.priority DESC, r.id ASC"
    return db.query(sql, tuple(params))


def active_replica_disc_ids(file_id):
    return [r["disc_id"] for r in replicas_for_file(file_id, state="active")]


def delete_replica(replica_id):
    db.execute("DELETE FROM file_replicas WHERE id = %s", (replica_id,))


def replica_json(row):
    return {
        "id": row["id"],
        "fileId": row["file_id"],
        "discId": row["disc_id"],
        "sizeBytes": int(row["size_bytes"] or 0),
        "sha256": row["sha256"],
        "state": row["state"],
        "lastCheckedAt": db.iso_utc(row["last_checked_at"]),
        "createdAt": db.iso_utc(row["created_at"]),
    }
