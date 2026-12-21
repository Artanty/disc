"""Transfer-job store — the persisted saga rows the worker drains."""
import db

KINDS = ("replicate", "move", "rebalance")


def insert_job(file_id, target_disc_id, kind, source_replica_id=None):
    if kind not in KINDS:
        from errors import HttpError
        raise HttpError(400, "invalid_request",
                        "kind must be one of %s." % ", ".join(KINDS))
    _, job_id = db.execute(
        "INSERT INTO transfer_jobs (file_id, source_replica_id, target_disc_id, kind) "
        "VALUES (%s, %s, %s, %s)",
        (file_id, source_replica_id, target_disc_id, kind))
    return job_id


def get_job(job_id):
    rows = db.query("SELECT * FROM transfer_jobs WHERE id = %s LIMIT 1", (job_id,))
    return rows[0] if rows else None


def claim_next_job():
    """Oldest runnable job, claimed: state -> 'copying'/'verifying'/'cleanup'
    is set by the worker as it advances; here we only pick and bump attempts."""
    rows = db.query(
        "SELECT * FROM transfer_jobs "
        "WHERE state IN ('queued','copying','verifying','cleanup') "
        "ORDER BY id ASC LIMIT 1")
    return rows[0] if rows else None


def set_job_state(job_id, state, last_error=None):
    sets = ["state = %s"]
    params = [state]
    if last_error is not None or state == "queued":
        sets.append("last_error = %s")
        params.append(last_error)
    params.append(job_id)
    db.execute("UPDATE transfer_jobs SET " + ", ".join(sets) +
               ", attempts = attempts + 1 WHERE id = %s", tuple(params))


def bump_job_attempt(job_id):
    db.execute("UPDATE transfer_jobs SET attempts = attempts + 1 WHERE id = %s",
               (job_id,))


def list_jobs(limit=50, state=None):
    sql = "SELECT * FROM transfer_jobs "
    params = []
    if state:
        sql += "WHERE state = %s "
        params.append(state)
    sql += "ORDER BY id DESC LIMIT %s"
    params.append(limit)
    return db.query(sql, tuple(params))


def cancel_pending_jobs_for_file(file_id):
    db.execute("UPDATE transfer_jobs SET state = 'cancelled' "
               "WHERE file_id = %s AND state IN ('queued','copying')", (file_id,))


def job_json(row):
    return {
        "id": row["id"],
        "fileId": row["file_id"],
        "sourceReplicaId": row["source_replica_id"],
        "targetDiscId": row["target_disc_id"],
        "kind": row["kind"],
        "state": row["state"],
        "attempts": int(row["attempts"] or 0),
        "lastError": row["last_error"],
        "createdAt": db.iso_utc(row["created_at"]),
        "updatedAt": db.iso_utc(row["updated_at"]),
    }
