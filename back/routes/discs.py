"""Disc routes — admin writes + key reads, py twin of routes/discs.ts.
Admin auth comes from the gate (auth.py); GET /discs(+/:id) also accept an
API key (the gate falls through)."""
import sys

import flask

import db
import store_discs
import store_events
import store_files
from errors import HttpError
from providers.types import DiscRef
from providers import registry
from routes.http_helpers import (expect_object, id_param, optional_string,
                                 required_string)
from services import discs as disc_services

AUTH_TYPES = ("oauth2", "service_account")
DISC_STATUSES = ("active", "full", "auth_error", "disabled")


def _optional_enum(body, field, allowed):
    value = body.get(field)
    if value is None:
        return None
    if value not in allowed:
        raise HttpError(400, "invalid_request",
                        "Field '%s' must be one of: %s." % (field, ", ".join(allowed)))
    return value


def _optional_int(body, field):
    value = body.get(field)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int):
        raise HttpError(400, "invalid_request", "Field '%s' must be an integer." % field)
    return value


def _avatar_id_or_throw(avatar_id):
    if not avatar_id:
        return None
    if not store_files.get_file_by_public_id(avatar_id, include_deleted=True):
        raise HttpError(400, "invalid_request",
                        "avatarId '%s' is not a stored file." % avatar_id)
    return avatar_id


def _disconnect_quietly(disc_id):
    row = store_discs.get_disc(disc_id)
    if not row:
        return
    try:
        provider = registry.provider_for(row["disc_type"])
    except Exception:  # noqa: BLE001
        return
    try:
        provider.disconnect(disc_services.disc_ref_of(row))
    except Exception as err:  # noqa: BLE001
        print("[disc] provider would not release disc #%d: %s" % (disc_id, err),
              file=sys.stderr)


def register(app):
    @app.post("/discs", endpoint="discs_create")
    def discs_create():
        body = expect_object(flask.request.get_json(silent=True))
        disc_type = required_string(body, "discType", 32)
        provider = registry.provider_for(disc_type)
        auth_type = _optional_enum(body, "authType", AUTH_TYPES) or "oauth2"
        creds = store_discs.parse_creds(auth_type, body.get("creds"))
        status = _optional_enum(body, "status", ("active", "disabled"))

        acc_email = optional_string(body, "accEmail", 255)
        acc_email = acc_email.lower() if acc_email else None
        if not acc_email:
            probe = DiscRef(0, disc_type, auth_type, creds, None)
            acc_email = provider.inspect(probe).acc_email
        disc_id = store_discs.insert_disc({
            "name": optional_string(body, "name", 120)
                    or (acc_email.split("@")[0] or acc_email),
            "accEmail": acc_email,
            "accPass": optional_string(body, "accPass", 1024),
            "discType": disc_type,
            "authType": auth_type,
            "creds": creds,
            "rootFolderId": optional_string(body, "rootFolderId", 255),
            "priority": _optional_int(body, "priority") or 0,
        })
        if status:
            store_discs.update_disc(disc_id, {"status": status})
        row = disc_services.sync_disc(disc_services.get_disc_or_throw(disc_id))
        store_events.log_event("connect", row["status"] == "active",
                               disc_id=row["id"], message=row["acc_email"])
        return flask.jsonify({"disc": disc_services.disc_json(row, db.config.API_PREFIX)}), 201

    @app.patch("/discs/<int:disc_id>", endpoint="discs_patch")
    def discs_patch(disc_id):
        row = disc_services.get_disc_or_throw(disc_id)
        body = expect_object(flask.request.get_json(silent=True))
        patch = {}
        if "name" in body:
            patch["name"] = optional_string(body, "name", 120)
        if "priority" in body:
            patch["priority"] = _optional_int(body, "priority")
            if patch["priority"] is None:
                patch["priority"] = 0
        if "status" in body:
            patch["status"] = _optional_enum(body, "status", DISC_STATUSES)
        if "rootFolderId" in body:
            patch["rootFolderId"] = optional_string(body, "rootFolderId", 255)
        if "accPass" in body:
            patch["accPass"] = optional_string(body, "accPass", 1024)
        if "creds" in body:
            patch["creds"] = store_discs.parse_creds(row["auth_type"], body.get("creds"))
        if "avatarId" in body:
            patch["avatarId"] = _avatar_id_or_throw(optional_string(body, "avatarId", 36))
        if not any(v is not None for v in patch.values()):
            raise HttpError(400, "invalid_request",
                            "Nothing to change — send at least one of name, priority, "
                            "status, rootFolderId, avatarId, accPass, creds.")
        store_discs.update_disc(disc_id, patch)
        return flask.jsonify({
            "disc": disc_services.disc_json(
                disc_services.get_disc_or_throw(disc_id), db.config.API_PREFIX)})

    @app.post("/discs/<int:disc_id>/sync", endpoint="discs_sync")
    def discs_sync(disc_id):
        row = disc_services.sync_disc(disc_services.get_disc_or_throw(disc_id))
        store_events.log_event("sync", row["status"] == "active",
                               disc_id=row["id"], message=row["last_error"])
        return flask.jsonify({"disc": disc_services.disc_json(row, db.config.API_PREFIX)})

    @app.delete("/discs/<int:disc_id>", endpoint="discs_delete")
    def discs_delete(disc_id):
        row = disc_services.get_disc_or_throw(disc_id)
        # counts soft-deleted rows too: the FK is RESTRICT, so a disc holding
        # only soft-deleted files would otherwise fail with a raw 500
        live = store_files.count_all_files(row["id"])
        if live > 0:
            raise HttpError(409, "disc_not_empty",
                            "Disc #%d still holds %d file(s). Delete them first."
                            % (row["id"], live))
        _disconnect_quietly(row["id"])
        store_discs.delete_disc(row["id"])
        store_events.log_event("disconnect", True, message=row["acc_email"])
        return flask.jsonify({"deleted": True, "id": row["id"]})

    # read-only views for every API key
    @app.get("/discs", endpoint="discs_list")
    def discs_list():
        rows = store_discs.list_discs(list(registry._providers.keys()))
        return flask.jsonify({"discs": [disc_services.disc_json(r, db.config.API_PREFIX)
                                        for r in rows]})

    @app.get("/discs/<int:disc_id>", endpoint="discs_get")
    def discs_get(disc_id):
        row = disc_services.get_disc_or_throw(disc_id)
        return flask.jsonify({"disc": disc_services.disc_json(row, db.config.API_PREFIX)})
