"""Google connect flow — /auth/google/start (admin, ?token=) and the callback
(state is the proof). py twin of routes/googleAuth.ts."""
import json

import flask

import config
import google_oauth
import oauth_state
import store_discs
import store_events
from auth import require_admin
from errors import HttpError
from providers.types import DiscRef
from services import discs as disc_services
from providers import registry

_states = oauth_state.OauthStateStore(config.OAUTH_STATE_TTL_MS)


def _escape_html(text):
    out = []
    for ch in text:
        if ch == "&":
            out.append("&amp;")
        elif ch == "<":
            out.append("&lt;")
        elif ch == ">":
            out.append("&gt;")
        elif ch == '"':
            out.append("&quot;")
        elif ch == "'":
            out.append("&#39;")
        else:
            out.append(ch)
    return "".join(out)


def _finish_connect(payload, headline):
    """The callback is a browser trip: answer with a small page unless the
    client asked for JSON."""
    accept = flask.request.headers.get("Accept", "")
    if "application/json" in accept and "text/html" not in accept:
        return flask.jsonify(payload), 200
    body = _escape_html(json.dumps(payload, indent=2))
    html = ('<!doctype html><html><head><meta charset="utf-8"><title>disc — '
            + _escape_html(headline) + '</title></head>'
            + '<body style="font-family:system-ui,sans-serif;max-width:44rem;'
              'margin:3rem auto;padding:0 1rem">'
            + "<h2>" + _escape_html(headline) + "</h2>"
            + '<pre style="white-space:pre-wrap;word-break:break-all">' + body
            + "</pre></body></html>")
    return flask.Response(html, mimetype="text/html"), 200


def register(app):
    @app.get("/auth/google/start")
    def start():
        require_admin(allow_query=True)
        state = _states.issue()
        return flask.redirect(google_oauth.build_auth_url(state))

    @app.get("/auth/google/callback")
    def callback():
        denied = flask.request.args.get("error", "")
        code = flask.request.args.get("code", "")
        if denied:
            raise HttpError(400, "access_denied",
                            'Google reported "%s" — the account was not connected.' % denied)
        if not _states.consume(flask.request.args.get("state")):
            raise HttpError(400, "invalid_oauth_state",
                            "Unknown or expired OAuth state — start the connect again.")
        if not code:
            raise HttpError(400, "invalid_oauth_code",
                            "Google did not return an authorization code.")
        refresh = google_oauth.exchange_code(code).get("refreshToken")
        if not refresh:
            raise HttpError(502, "no_refresh_token",
                            "Google did not return a refresh token — start the connect again.")

        creds = {"kind": "oauth2", "refreshToken": refresh}
        provider = registry.provider_for("google")
        probe = DiscRef(0, "google", "oauth2", creds, None)
        info = provider.inspect(probe)

        # one disc per account: reconnecting only replaces the token
        existing = store_discs.get_disc_by_account("google", info.acc_email)
        if existing:
            store_discs.update_disc(existing["id"], {"creds": creds, "status": "active"})
            disc_id = existing["id"]
        else:
            disc_id = store_discs.insert_disc({
                "name": info.acc_email.split("@")[0] or info.acc_email,
                "accEmail": info.acc_email,
                "accPass": None,
                "discType": "google",
                "authType": "oauth2",
                "creds": creds,
                "rootFolderId": None,
                "priority": 0,
            })
        row = disc_services.sync_disc(disc_services.get_disc_or_throw(disc_id))
        store_events.log_event("connect", row["status"] == "active",
                               disc_id=row["id"], message=row["acc_email"])
        return _finish_connect(
            {"disc": disc_services.disc_json(row, config.API_PREFIX)},
            "Google account %s connected." % row["acc_email"])
