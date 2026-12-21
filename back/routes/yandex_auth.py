"""Yandex connect flow — device-code grant (no redirect callback, so no
Passenger state-store problem). /auth/yandex/start (admin) shows the code +
verification URL; the same admin then calls /auth/yandex/poll with the
device_code until Yandex answers with tokens (page auto-polls when viewed
as HTML)."""
import json

import flask
import requests

import config
import store_discs
import store_events
from auth import require_admin
from errors import HttpError
from providers.types import DiscRef
from services import discs as disc_services
from providers import registry

DEVICE_URL = "https://oauth.yandex.ru/device/code"
TOKEN_URL = "https://oauth.yandex.ru/token"


def _escape_html(text):
    return (str(text).replace("&", "&amp;").replace("<", "&lt;")
            .replace(">", "&gt;").replace('"', "&quot;").replace("'", "&#39;"))


def _page(pairs, headline):
    rows = "".join("<dt>%s</dt><dd>%s</dd>" % (_escape_html(k), _escape_html(v))
                   for k, v in pairs if v is not None)
    return flask.Response(
        '<!doctype html><html><head><meta charset="utf-8">'
        '<meta http-equiv="refresh" content="5"></head>'
        '<body style="font-family:system-ui,sans-serif;max-width:44rem;'
        'margin:3rem auto;padding:0 1rem"><h2>' + _escape_html(headline) + "</h2>"
        "<dl>" + rows + "</dl>"
        "<p>This page re-polls every 5s until you confirm on the verification "
        "URL.</p></body></html>", mimetype="text/html")


def _request_device_code():
    if not config.YANDEX_CLIENT_ID or not config.YANDEX_CLIENT_SECRET:
        raise HttpError(503, "yandex_oauth_not_configured",
                        "PRJ_YANDEX_CLIENT_ID and PRJ_YANDEX_CLIENT_SECRET are not set.")
    r = requests.post(DEVICE_URL, data={
        "client_id": config.YANDEX_CLIENT_ID,
        "scope": config.YANDEX_OAUTH_SCOPES,
    }, timeout=15)
    if r.status_code != 200:
        raise HttpError(502, "device_code_failed",
                        "Yandex did not issue a device code: HTTP %d." % r.status_code)
    data = r.json()
    for key in ("device_code", "user_code", "verification_url"):
        if not data.get(key):
            raise HttpError(502, "device_code_failed",
                            "Yandex device-code response is missing '%s'." % key)
    return data


def _poll_token(device_code):
    """(tokens, seconds_left) — None tokens while the user has not confirmed."""
    r = requests.post(TOKEN_URL, data={
        "client_id": config.YANDEX_CLIENT_ID,
        "client_secret": config.YANDEX_CLIENT_SECRET,
        "grant_type": "device_code",
        "code": device_code,
    }, timeout=15)
    try:
        data = r.json()
    except Exception:  # noqa: BLE001
        raise HttpError(502, "token_poll_failed",
                        "Yandex token endpoint answered HTTP %d." % r.status_code)
    if r.status_code == 200 and data.get("access_token"):
        return data
    error = data.get("error")
    if error in ("authorization_pending", "slow_down"):
        return None
    if error == "expired_token":
        raise HttpError(400, "device_code_expired",
                        "The device code expired — start the connect again.")
    if error == "access_denied":
        raise HttpError(400, "access_denied",
                        "The Yandex connect was refused — start again.")
    raise HttpError(502, "token_poll_failed",
                    "Yandex token endpoint error: %s." % error)


def _connect(tokens):
    creds = {"kind": "oauth2", "refreshToken": tokens.get("refresh_token")}
    if not creds["refreshToken"]:
        raise HttpError(502, "no_refresh_token",
                        "Yandex did not return a refresh token — start the connect again.")
    provider = registry.provider_for("yandex")
    probe = DiscRef(0, "yandex", "oauth2", creds, None)
    info = provider.inspect(probe)
    existing = store_discs.get_disc_by_account("yandex", info.acc_email)
    if existing:
        store_discs.update_disc(existing["id"], {"creds": creds, "status": "active"})
        disc_id = existing["id"]
    else:
        disc_id = store_discs.insert_disc({
            "name": info.acc_email,
            "accEmail": info.acc_email,
            "accPass": None,
            "discType": "yandex",
            "authType": "oauth2",
            "creds": creds,
            "rootFolderId": None,
            "priority": 0,
        })
    row = disc_services.sync_disc(disc_services.get_disc_or_throw(disc_id))
    store_events.log_event("connect", row["status"] == "active",
                           disc_id=row["id"], message=row["acc_email"])
    return disc_services.disc_json(row, config.API_PREFIX)


def register(app):
    @app.get("/auth/yandex/start", endpoint="yandex_start")
    def start():
        require_admin(allow_query=True)
        data = _request_device_code()
        wants_html = "text/html" in flask.request.headers.get("Accept", "")
        payload = {
            "userCode": data["user_code"],
            "verificationUrl": data["verification_url"],
            "interval": data.get("interval", 5),
            "deviceCode": data["device_code"],
        }
        if wants_html:
            return _page([("User code", data["user_code"]),
                          ("Confirm at", data["verification_url"]),
                          ("Device code (for /auth/yandex/poll)",
                           data["device_code"])],
                         "Open the verification URL, enter the code, then poll.")
        return flask.jsonify(payload)

    @app.get("/auth/yandex/poll", endpoint="yandex_poll")
    def poll():
        require_admin(allow_query=True)
        device_code = flask.request.args.get("device_code", "")
        if not device_code:
            raise HttpError(400, "invalid_request",
                            "Query parameter device_code is required.")
        tokens = _poll_token(device_code)
        if tokens is None:
            wants_html = "text/html" in flask.request.headers.get("Accept", "")
            if wants_html:
                return _page([("Status", "waiting for confirmation")],
                             "Still waiting — confirm on the verification URL.")
            return flask.jsonify({"status": "pending"}), 202
        disc = _connect(tokens)
        wants_html = "text/html" in flask.request.headers.get("Accept", "")
        if wants_html:
            return _page([("Status", "connected"), ("Account", disc["accEmail"])],
                         "Yandex account connected.")
        return flask.jsonify({"status": "connected", "disc": disc})
