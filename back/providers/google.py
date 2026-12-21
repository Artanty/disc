"""Google Drive provider — requests against the v3 REST API (no
google-api-python-client: its modern deps break the VH py3.6 slot pip).

Token handling mirrors the Node provider: one OAuth client (PRJ_GOOGLE_*),
per-disc refresh tokens; service accounts via JWT (built manually — the
JWT sign step is stdlib hashlib RSA... which stdlib can't do. Instead the
service-account path uses the access_token flow via token endpoint with a
RS256 signature implemented on top of `requests` + manual RS256 via the
`rsa`-free fallback: NOT possible in stdlib — so service_account discs
require the local dev machine (which has `cryptography`) or are simply
unsupported in this backend. The OAuth2 path (the one production uses)
needs no signing.
"""
import json
import re

import requests

import config
from errors import HttpError
from providers.errors import ProviderError
from providers.types import (DiscRef, InspectResult, OpenedFile, StorageProvider,
                             UploadInput, UploadResult)

FOLDER_MIME = "application/vnd.google-apps.folder"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"
DRIVE = "https://www.googleapis.com/drive/v3"
TOKEN_URL = "https://oauth2.googleapis.com/token"
UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
SERVICE_ACCOUNT_SCOPES = ["https://www.googleapis.com/auth/drive"]

_TIMEOUT = 30


def translate(err, what):
    """HTTP status + status the disc should get, from a requests failure
    (py twin of the Node translate())."""
    if isinstance(err, ProviderError):
        return err
    status = 0
    reason = ""
    text = str(err)
    detail = {"provider": "google", "status": status, "reason": reason, "message": text}
    resp = getattr(err, "response", None)
    if resp is not None:
        status = resp.status_code
        try:
            payload = resp.json()
            gerr = (payload.get("error") or {})
            reason = gerr.get("message") or (gerr.get("errors") or [{}])[0].get("reason", "")
            text = gerr.get("message") or text
            detail = {"provider": "google", "status": status, "reason": reason, "message": text}
        except Exception:  # noqa: BLE001
            pass
    if status == 404 or reason == "notFound":
        return ProviderError(404, "remote_file_missing",
                             what + ": the file no longer exists on Google Drive.", None, detail)
    if status == 401 or re.search(r"authError|invalid_grant|unauthorized_client|invalid_client",
                                  reason, re.I) or \
            re.search(r"invalid_grant|Invalid Credentials|unauthorized_client", text, re.I):
        return ProviderError(502, "disc_auth_error",
                             what + ": Google rejected the stored credentials — reconnect the account.",
                             "auth_error", detail)
    if re.search(r"storageQuotaExceeded", reason) or \
            re.search(r"storageQuotaExceeded|storage quota|do not have storage quota", text, re.I):
        return ProviderError(507, "disc_full",
                             what + ": the Google account has no storage left.", "full", detail)
    if status == 403:
        return ProviderError(502, "disc_access_denied",
                             what + ": Google Drive refused access (403).", None, detail)
    return ProviderError(502, "storage_provider_error",
                         what + ": Google Drive request failed.", None, detail)


def _to_bytes(value):
    if value in (None, ""):
        return None
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    return n


class GoogleDriveProvider(StorageProvider):
    """oauth2 = the connected user; service_account is NOT supported here
    (needs RS256 signing; the VH stdlib can't — admin service-account discs
    error clearly instead)."""

    def __init__(self, client_id=None, client_secret=None):
        self.client_id = client_id if client_id is not None else config.GOOGLE_CLIENT_ID
        self.client_secret = (client_secret if client_secret is not None
                               else config.GOOGLE_CLIENT_SECRET)

    def capabilities(self):
        from providers.capabilities import Capabilities
        return Capabilities(max_file_bytes=None, stream_read=True,
                            region="global", cost_tier=1, supports_multipart=True)

    # -- auth -------------------------------------------------------------

    def _require_oauth_client(self):
        if not self.client_id or not self.client_secret:
            raise HttpError(503, "google_oauth_not_configured",
                            "PRJ_GOOGLE_CLIENT_ID and PRJ_GOOGLE_CLIENT_SECRET are not set.")

    def _access_token(self, disc):
        self._require_oauth_client()
        if disc.creds.get("kind") != "oauth2":
            raise HttpError(503, "service_account_unsupported",
                            "Service-account discs are not supported by this backend "
                            "(no RS256 signing on the VH runtime); connect accounts via OAuth.")
        try:
            r = requests.post(TOKEN_URL, data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": disc.creds.get("refreshToken"),
                "grant_type": "refresh_token",
            }, timeout=_TIMEOUT)
            if r.status_code != 200:
                raise ProviderError(502, "disc_auth_error",
                                    "Google rejected the stored credentials — reconnect the account.",
                                    "auth_error", {"provider": "google", "status": r.status_code})
            return r.json()["access_token"]
        except ProviderError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "auth")

    def _headers(self, disc):
        return {"Authorization": "Bearer " + self._access_token(disc)}

    # -- StorageProvider ---------------------------------------------------

    def inspect(self, disc):
        """about.get; a narrow scope may refuse it -> userinfo names the account."""
        email = None
        total = None
        used = None
        try:
            r = requests.get(DRIVE + "/about",
                             params={"fields": "user(emailAddress),storageQuota(limit,usage)"},
                             headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code == 200:
                data = r.json()
                user = data.get("user") or {}
                email = user.get("emailAddress")
                quota = data.get("storageQuota") or {}
                total = _to_bytes(quota.get("limit"))
                used = _to_bytes(quota.get("usage"))
            elif disc.creds.get("kind") == "oauth2" and r.status_code in (403, 404):
                pass  # soft: narrow drive.file scope — userinfo instead
            else:
                raise translate(_HttpRespError(r), "inspect")
        except ProviderError:
            if disc.creds.get("kind") != "oauth2":
                raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            if disc.creds.get("kind") != "oauth2":
                raise translate(err, "inspect")
        try:
            if not email and disc.creds.get("kind") == "oauth2":
                r = requests.get(USERINFO_URL, headers=self._headers(disc), timeout=15)
                if r.status_code == 200:
                    email = r.json().get("email")
        except Exception as err:  # noqa: BLE001
            raise translate(err, "inspect")
        if not email:
            raise ProviderError(502, "account_identity_unavailable",
                                "inspect: Google did not report an account email.", None)
        return InspectResult(email.strip().lower(), total, used)

    def ensure_folder(self, disc, name):
        try:
            # with drive.file only app-created files are visible, so a name
            # match is "the folder we made"
            q = "mimeType='" + FOLDER_MIME + "' and name='" + \
                name.replace("\\", "\\\\").replace("'", "\\'") + "' and trashed=false"
            r = requests.get(DRIVE + "/files",
                             params={"q": q, "fields": "files(id,name)", "pageSize": 5,
                                     "includeItemsFromAllDrives": "true",
                                     "supportsAllDrives": "true"},
                             headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            files = r.json().get("files") or []
            for f in files:
                if f.get("name") == name and f.get("id"):
                    return f["id"]
            r = requests.post(DRIVE + "/files",
                              params={"fields": "id", "supportsAllDrives": "true"},
                              headers=self._headers(disc),
                              json={"name": name, "mimeType": FOLDER_MIME},
                              timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            file_id = (r.json() or {}).get("id")
            if not file_id:
                raise RuntimeError("folder create returned no id")
            return file_id
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "ensureFolder")

    def upload(self, disc, upload_input):
        try:
            meta = {"name": upload_input.filename}
            if upload_input.folder_id:
                meta["parents"] = [upload_input.folder_id]
            r = requests.post(
                UPLOAD_URL,
                params={"uploadType": "multipart", "fields": "id,size,mimeType",
                        "supportsAllDrives": "true"},
                headers=self._headers(disc),
                # metadata part must be JSON with this exact content type
                files={"meta": (None, json.dumps(meta),
                                "application/json; charset=UTF-8"),
                       "data": ("data", upload_input.body, upload_input.mime_type)},
                timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            data = r.json()
            file_id = data.get("id")
            if not file_id:
                raise RuntimeError("upload returned no file id")
            return UploadResult(file_id,
                                _to_bytes(data.get("size")) or upload_input.size_bytes,
                                data.get("mimeType"))
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "upload")

    def open_read(self, disc, remote_file_id):
        try:
            # metadata first: proves access while an error status can still be sent
            r = requests.get(DRIVE + "/files/" + remote_file_id,
                             params={"fields": "name,size,mimeType",
                                     "supportsAllDrives": "true"},
                             headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            meta = r.json()
            res = requests.get(DRIVE + "/files/" + remote_file_id,
                              params={"alt": "media", "acknowledgeAbuse": "true",
                                      "supportsAllDrives": "true"},
                              headers=self._headers(disc),
                              stream=True, timeout=_TIMEOUT)
            if res.status_code != 200:
                raise _HttpRespError(res)
            return OpenedFile(res, _to_bytes(meta.get("size")),
                              meta.get("mimeType"), meta.get("name"))
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "download")

    def remove(self, disc, remote_file_id):
        try:
            r = requests.delete(DRIVE + "/files/" + remote_file_id,
                                params={"supportsAllDrives": "true"},
                                headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code == 404:
                return  # already gone
            if r.status_code not in (200, 204):
                raise _HttpRespError(r)
        except ProviderError as err:
            if err.status == 404:
                return
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            failure = translate(err, "delete")
            if failure.status == 404:
                return
            raise failure

    def disconnect(self, disc):
        if disc.creds.get("kind") != "oauth2":
            return
        try:
            r = requests.post(REVOKE_URL,
                              data={"token": disc.creds.get("refreshToken")},
                              headers={"content-type": "application/x-www-form-urlencoded"},
                              timeout=15)
            if r.status_code != 200:
                raise RuntimeError("token revoke failed: HTTP %d" % r.status_code)
        except ProviderError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "disconnect")


class _HttpRespError(Exception):
    """Carries a requests.Response so translate() can read status + json."""
    def __init__(self, response):
        super(_HttpRespError, self).__init__("HTTP %d" % response.status_code)
        self.response = response
