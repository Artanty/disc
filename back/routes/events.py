"""Audit events route — py twin of routes/events.ts."""
import flask

import db
import store_events
from routes.http_helpers import query_int
from services import discs as disc_services


def register(app):
    @app.get("/events", endpoint="events_list")
    def events_list():
        disc_filter = query_int(flask.request.args, "discId")
        if disc_filter is not None:
            disc_services.get_disc_or_throw(disc_filter)
        limit = query_int(flask.request.args, "limit")
        limit = 50 if limit is None else min(max(limit, 1), 500)
        rows = store_events.list_events(disc_id=disc_filter, limit=limit)
        return flask.jsonify({"events": [{
            "id": row["id"],
            "discId": row["disc_id"],
            "fileId": row["file_id"],
            "apiKeyId": row["api_key_id"],
            "action": row["action"],
            "ok": row["ok"] == 1,
            "message": row["message"],
            "createdAt": db.iso_utc(row["created_at"]),
        } for row in rows]})
