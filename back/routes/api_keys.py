"""API-key admin routes — py twin of routes/apiKeys.ts (admin auth via the
gate in auth.py)."""
import flask

import store_api_keys
from routes.http_helpers import expect_object, id_param, required_string
import db


def register(app):
    @app.post("/api-keys", endpoint="api_keys_create")
    def api_keys_create():
        body = expect_object(flask.request.get_json(silent=True))
        name = required_string(body, "name", 120)
        host = required_string(body, "host", 255)
        generated = store_api_keys.generate_api_key()
        key_id = store_api_keys.create_api_key(name, host, generated["hash"],
                                               generated["prefix"])
        return flask.jsonify({
            "apiKey": {"id": key_id, "name": name, "host": host, "key": generated["key"]},
            "notice": "The key is shown only once — store it now.",
        }), 201

    @app.get("/api-keys", endpoint="api_keys_list")
    def api_keys_list():
        rows = store_api_keys.list_api_keys()
        return flask.jsonify({"apiKeys": [{
            "id": row["id"],
            "name": row["name"],
            "host": row["host"],
            "keyPrefix": row["key_prefix"],
            "isActive": row["is_active"] == 1,
            "lastUsedAt": db.iso_utc(row["last_used_at"]),
            "createdAt": db.iso_utc(row["created_at"]),
            "revokedAt": db.iso_utc(row["revoked_at"]),
        } for row in rows]})

    @app.delete("/api-keys/<int:key_id>", endpoint="api_keys_revoke")
    def api_keys_revoke(key_id):
        if not store_api_keys.get_api_key(key_id):
            import errors
            raise errors.HttpError(404, "api_key_not_found",
                                   "API key #%d does not exist." % key_id)
        return flask.jsonify({"revoked": store_api_keys.revoke_api_key(key_id), "id": key_id})
