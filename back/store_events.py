"""Audit trail — py twin of store/events.ts. Fire-and-forget by design:
a failed log line must never fail a request."""
import sys

import db


def log_event(action, ok, disc_id=None, file_id=None, api_key_id=None, message=None):
    try:
        db.execute("INSERT INTO disc_events (disc_id, file_id, api_key_id, action, ok, message) "
                   "VALUES (%s, %s, %s, %s, %s, %s)",
                   (disc_id, file_id, api_key_id, action, 1 if ok else 0, message))
    except Exception as err:  # noqa: BLE001
        print("[disc] could not write disc_events row", err, file=sys.stderr)


def list_events(disc_id=None, limit=50):
    params = []
    clause = ""
    if disc_id is not None:
        clause = "WHERE disc_id = %s"
        params.append(disc_id)
    return db.query("SELECT * FROM disc_events " + clause + " ORDER BY id DESC LIMIT %s",
                    tuple(params) + (limit,))


def purge_events_of_disc(disc_id):
    db.execute("DELETE FROM disc_events WHERE disc_id = %s", (disc_id,))
