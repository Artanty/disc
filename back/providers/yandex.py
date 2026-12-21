"""Yandex Disk provider — requests against the REST API (cloud-api.yandex.net).
Path-addressed: remote_file_id is a full Disk path ("disk:/DISC/name.txt"),
root_folder_id is the root folder path. Auth: Yandex ID device-code flow
(routes/yandex_auth.py) leaves an oauth2-kind refresh token; tokens are
refreshed via oauth.yandex.ru (py3.6-safe, requests only)."""
import re

import requests

import config
from errors import HttpError
from providers.errors import ProviderError
from providers.types import (DiscRef, InspectResult, OpenedFile, StorageProvider,
                             UploadInput, UploadResult)

API = "https://cloud-api.yandex.net/v1/disk"
OAUTH = "https://oauth.yandex.ru"
_TIMEOUT = 30
# free-tier caps per file; kept conservative
_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024


def translate(err, what):
    if isinstance(err, ProviderError):
        return err
    status = 0
    text = str(err)
    message = ""
    resp = getattr(err, "response", None)
    if resp is not None:
        status = resp.status_code
        try:
            message = (resp.json() or {}).get("message") or ""
            if message:
                text = message
        except Exception:  # noqa: BLE001
            pass
    detail = {"provider": "yandex", "status": status, "message": text}
    if "DiskUnsupportedUserAccountTypeError" in message or "UnsupportedUserAccount" in text:
        return ProviderError(502, "disc_account_type_unsupported",
                             what + ": this Yandex login is an external/federated "
                             "account (e.g. mail.ru) — the Disk API only serves "
                             "native Yandex accounts. Reconnect with a @yandex.ru login.",
                             "disabled", detail)
    if status == 404 or "notFound" in message or "не найден" in text:
        return ProviderError(404, "remote_file_missing",
                             what + ": the file no longer exists on Yandex Disk.",
                             None, detail)
    if status == 401 or status == 403 or re.search(r"[Uu]nauthorized|invalid_grant|OAuth", text):
        return ProviderError(502, "disc_auth_error",
                             what + ": Yandex rejected the stored credentials — reconnect the account.",
                             "auth_error", detail)
    if status == 507 or "DiskResourceLimitExceeded" in message \
            or "не хватает места" in text:
        return ProviderError(507, "disc_full",
                             what + ": the Yandex Disk account has no storage left.",
                             "full", detail)
    return ProviderError(502, "storage_provider_error",
                         what + ": Yandex Disk request failed.", None, detail)


def _join(folder_path, filename):
    base = (folder_path or "disk:/").rstrip("/")
    return base + "/" + filename.lstrip("/")


def _body_chunks(body, chunk=65536):
    """requests won't stream an arbitrary read()-able in `data=` on every
    pinned version — hand it a generator instead (hashing still rides read)."""
    while True:
        piece = body.read(chunk)
        if not piece:
            break
        yield piece


class YandexDiskProvider(StorageProvider):
    def __init__(self, client_id=None, client_secret=None):
        self.client_id = client_id if client_id is not None else config.YANDEX_CLIENT_ID
        self.client_secret = (client_secret if client_secret is not None
                               else config.YANDEX_CLIENT_SECRET)
        # disc id -> (access_token, expires_at). Yandex refresh grants ROTATE
        # the refresh token (old one dies), so access tokens are minted rarely
        # and cached — each rotation is persisted via DiscRef.on_refresh_rotated.
        self._tokens = {}

    def _cache_token(self, disc, token, expires_in):
        import time as _time
        try:
            ttl = int(expires_in or 31536000)
        except (TypeError, ValueError):
            ttl = 31536000
        # renew a day early so a long upload never rides a dying token
        self._tokens[disc.id] = (token, _time.time() + max(ttl - 86400, 60))

    def capabilities(self):
        from providers.capabilities import Capabilities
        return Capabilities(max_file_bytes=_MAX_FILE_BYTES, stream_read=True,
                            region="ru", cost_tier=1, supports_multipart=False)

    def is_configured(self):
        return bool(self.client_id and self.client_secret)

    # -- auth -------------------------------------------------------------

    def _require_oauth_client(self):
        if not self.client_id or not self.client_secret:
            raise HttpError(503, "yandex_oauth_not_configured",
                            "PRJ_YANDEX_CLIENT_ID and PRJ_YANDEX_CLIENT_SECRET are not set.")

    def _access_token(self, disc):
        import time as _time
        self._require_oauth_client()
        if disc.creds.get("kind") != "oauth2":
            raise HttpError(503, "unsupported_auth_type",
                            "Yandex discs use the device-code OAuth flow (authType 'oauth2').")
        cached = self._tokens.get(disc.id)
        if cached and cached[1] > _time.time():
            return cached[0]
        try:
            r = requests.post(OAUTH + "/token", data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": disc.creds.get("refreshToken"),
                "grant_type": "refresh_token",
            }, timeout=_TIMEOUT)
            if r.status_code != 200:
                raise ProviderError(502, "disc_auth_error",
                                    "Yandex rejected the stored credentials — reconnect the account.",
                                    "auth_error", {"provider": "yandex",
                                                   "status": r.status_code})
            data = r.json()
            self._cache_token(disc, data["access_token"], data.get("expires_in"))
            # rotation: persist the replacement BEFORE anyone relies on it again
            rotated = data.get("refresh_token")
            if rotated and rotated != disc.creds.get("refreshToken") \
                    and getattr(disc, "on_refresh_rotated", None):
                disc.creds = {"kind": "oauth2", "refreshToken": rotated}
                disc.on_refresh_rotated(rotated)
            return data["access_token"]
        except ProviderError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "auth")

    def _headers(self, disc):
        return {"Authorization": "OAuth " + self._access_token(disc)}

    def _href(self, disc, endpoint, params, what):
        """GET an endpoint that answers {href: ...} (upload/download links)."""
        r = requests.get(endpoint, params=params, headers=self._headers(disc),
                         timeout=_TIMEOUT)
        if r.status_code != 200:
            raise translate(_HttpRespError(r), what)
        href = (r.json() or {}).get("href")
        if not href:
            raise ProviderError(502, "storage_provider_error",
                                what + ": Yandex returned no link.", None,
                                {"provider": "yandex"})
        return href

    # -- StorageProvider ---------------------------------------------------

    def inspect(self, disc):
        try:
            r = requests.get(API + "/", headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            data = r.json()
            user = data.get("user") or {}
            login = user.get("login") or user.get("display_name")
            if not login:
                raise ProviderError(502, "account_identity_unavailable",
                                    "inspect: Yandex did not report an account login.",
                                    None, {"provider": "yandex"})
            return InspectResult(str(login).strip().lower(),
                                 data.get("total_space"), data.get("used_space"))
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "inspect")

    def ensure_folder(self, disc, name):
        try:
            path = "disk:/" + name.strip("/")
            r = requests.put(API + "/resources", params={"path": path},
                             headers=self._headers(disc), timeout=_TIMEOUT)
            # 201 created; 409 already exists — both fine
            if r.status_code not in (200, 201, 409):
                raise _HttpRespError(r)
            return path
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "ensureFolder")

    def upload(self, disc, upload_input):
        try:
            path = _join(upload_input.folder_id, upload_input.filename)
            href = self._href(disc, API + "/resources/upload",
                              {"path": path, "overwrite": "true"}, "upload")
            # chunked transfer — a manual Content-Length on top of it gets a
            # 400 from Yandex's nginx (found live)
            r = requests.put(href, data=_body_chunks(upload_input.body),
                             timeout=_TIMEOUT)
            if r.status_code not in (200, 201, 202, 204):
                raise _HttpRespError(r)
            return UploadResult(path, upload_input.size_bytes, upload_input.mime_type)
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "upload")

    def open_read(self, disc, remote_file_id):
        try:
            # metadata first: proves access while an error status can still be sent
            meta = requests.get(API + "/resources", params={"path": remote_file_id},
                                headers=self._headers(disc), timeout=_TIMEOUT)
            if meta.status_code != 200:
                raise _HttpRespError(meta)
            info = meta.json() or {}
            size = info.get("size")
            mime = info.get("mime_type")
            name = info.get("name")
            href = self._href(disc, API + "/resources/download",
                              {"path": remote_file_id}, "download")
            res = requests.get(href, stream=True, timeout=_TIMEOUT)
            if res.status_code != 200:
                raise _HttpRespError(res)
            return OpenedFile(res, size, mime, name)
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "download")

    def remove(self, disc, remote_file_id):
        try:
            # permanently: trashed files still count against Disk quota
            r = requests.delete(API + "/resources",
                                params={"path": remote_file_id, "permanently": "true"},
                                headers=self._headers(disc), timeout=_TIMEOUT)
            if r.status_code in (200, 202, 204, 404):
                return  # gone or accepted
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
            # best-effort: revoke with the refresh token itself
            r = requests.post(OAUTH + "/revoke_token", data={
                "client_id": self.client_id,
                "client_secret": self.client_secret,
                "refresh_token": disc.creds.get("refreshToken"),
            }, timeout=15)
            if r.status_code not in (200, 400, 404):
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
