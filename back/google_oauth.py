"""Google OAuth — one client serves every connected account; each account
authorizes the same app once and gets its own refresh token. py twin of
googleOauth.ts (requests-based)."""
import urllib.parse

import requests

import config
from errors import HttpError

AUTH_URL = "https://accounts.google.com/o/oauth2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def assert_configured():
    if not config.GOOGLE_CLIENT_ID or not config.GOOGLE_CLIENT_SECRET:
        raise HttpError(503, "google_oauth_not_configured",
                        "PRJ_GOOGLE_CLIENT_ID and PRJ_GOOGLE_CLIENT_SECRET are not set.")


def build_auth_url(state):
    assert_configured()
    params = {
        # offline: a refresh token comes back; consent: it comes back every
        # time, not only the first
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true",
        "scope": " ".join(config.GOOGLE_SCOPES),
        "state": state,
        "response_type": "code",
        "client_id": config.GOOGLE_CLIENT_ID,
        "redirect_uri": config.GOOGLE_REDIRECT_URI,
    }
    return AUTH_URL + "?" + urllib.parse.urlencode(params)


def exchange_code(code):
    """Authorization code -> long-lived refresh token (None when withheld)."""
    assert_configured()
    try:
        r = requests.post(TOKEN_URL, data={
            "code": code,
            "client_id": config.GOOGLE_CLIENT_ID,
            "client_secret": config.GOOGLE_CLIENT_SECRET,
            "redirect_uri": config.GOOGLE_REDIRECT_URI,
            "grant_type": "authorization_code",
        }, timeout=30)
        data = r.json() if r.status_code == 200 else {}
        if r.status_code != 200:
            error = data.get("error")
            if error == "invalid_grant":
                raise HttpError(400, "invalid_oauth_code",
                                "The Google authorization code is invalid or already used — "
                                "start the connect again.")
            raise HttpError(502, "google_token_exchange_failed",
                            "Google did not exchange the authorization code.", data)
        return {"refreshToken": data.get("refresh_token")}
    except HttpError:
        raise
    except Exception as err:  # noqa: BLE001
        raise HttpError(502, "google_token_exchange_failed",
                        "Google did not exchange the authorization code.", str(err))
