"""Mail.ru Cloud provider — rclone-proven path (no official API exists).

Auth: app-password grant at o2.mail.ru/token (client_id 'cloud-win', NO
client secret); the refresh token rides creds_enc as kind oauth2, the app
password rides acc_pass_enc for re-auth. Tokens are short-lived (~1h) and
cached in memory; a rotated refresh token is persisted via the same
DiscRef.on_refresh_rotated hook as Yandex.

Wire format notes (from the rclone backend, the only maintained client):
- m1 JSON API: token goes in the access_token QUERY param, never a header.
- dispatcher.cloud.mail.ru /m /u /d hand out meta/upload/download server
  URLs as the first whitespace-delimited word of the body.
- uploads: whole-file PUT to the shard (response first word = 20-byte
  Mailru hash as hex), then bin op 103 'addFile' registers the path.
- bin protocol: unsigned LEB128 varints; strings are varint(len+1) + bytes
  + NUL.
"""
import json
import re
import time as _time

import requests

import config
from errors import HttpError
from providers.errors import ProviderError
from providers.types import (DiscRef, InspectResult, OpenedFile, StorageProvider,
                             UploadInput, UploadResult)

OAUTH = "https://o2.mail.ru/token"
API = "https://cloud.mail.ru"
DISPATCH = "https://dispatcher.cloud.mail.ru"
CLIENT_ID = "cloud-win"
_TIMEOUT = 30
# free accounts cap per file; also our whole-file PUT buffer ceiling
_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024
# download servers 404 for non-rclone User-Agents (found live) — keep the rclone UA
_UA = "rclone/v1.71.2"
# upload shards refuse PUT bodies below this ("request body too short" —
# live-probed: 17 bytes fails, 32 passes)
_MIN_UPLOAD_BYTES = 32

_OP_ADD_FILE = 103
_OP_CREATE_FOLDER = 106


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
            payload = resp.json()
            message = payload.get("body") or payload.get("message") or ""
            if message:
                text = message if isinstance(message, str) else json.dumps(message)
        except Exception:  # noqa: BLE001
            # shards answer plain text, not json — keep their body too or a
            # 400 from /u is undiagnosable ("HTTP 400" and nothing else)
            if resp.text:
                text = resp.text.strip()[:300]
    detail = {"provider": "mailru", "status": status, "message": text[:300]}
    if status in (401, 403) or re.search(r"[Uu]nauthorized|invalid_grant|captcha", text):
        return ProviderError(502, "disc_auth_error",
                             what + ": Mail.ru rejected the stored credentials — "
                             "reconnect the account (captcha or bad app password).",
                             "auth_error", detail)
    if re.search(r"[Nn]o free space|not enough space|quota", text):
        return ProviderError(507, "disc_full",
                             what + ": the Mail.ru Cloud account has no storage left.",
                             "full", detail)
    if status == 404 or "not exists" in text or "не найден" in text:
        return ProviderError(404, "remote_file_missing",
                             what + ": the file no longer exists on Mail.ru Cloud.",
                             None, detail)
    return ProviderError(502, "storage_provider_error",
                         what + ": Mail.ru Cloud request failed.", None, detail)


def _uvarint(value):
    """Unsigned LEB128, the bin protocol's integer encoding."""
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _bin_string(text):
    data = text.encode("utf-8")
    return _uvarint(len(data) + 1) + data + b"\x00"


class MailruCloudProvider(StorageProvider):
    def __init__(self, client_id=None):
        self.client_id = client_id if client_id is not None else CLIENT_ID
        self._tokens = {}  # disc id -> (access_token, expires_at)

    def capabilities(self):
        from providers.capabilities import Capabilities
        return Capabilities(max_file_bytes=_MAX_FILE_BYTES, stream_read=True,
                            region="ru", cost_tier=1, supports_multipart=False)

    def is_configured(self):
        return True  # creds are per-disc (app password), no global env rows

    # -- auth -------------------------------------------------------------

    def _access_token(self, disc):
        cached = self._tokens.get(disc.id)
        if cached and cached[1] > _time.time():
            return cached[0]
        try:
            r = requests.post(OAUTH, data={
                "client_id": self.client_id,
                "grant_type": "refresh_token",
                "refresh_token": disc.creds.get("refreshToken"),
            }, headers={"User-Agent": _UA}, timeout=_TIMEOUT)
            if r.status_code != 200:
                raise ProviderError(502, "disc_auth_error",
                                    "Mail.ru rejected the stored credentials — "
                                    "reconnect the account.",
                                    "auth_error", {"provider": "mailru",
                                                   "status": r.status_code})
            data = r.json()
            try:
                ttl = int(data.get("expires_in") or 3600)
            except (TypeError, ValueError):
                ttl = 3600
            self._tokens[disc.id] = (data["access_token"],
                                     _time.time() + max(ttl - 300, 60))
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

    def _m1(self, disc, method, path, params=None, form=None, what="api"):
        """One m1 JSON call; the token rides the query string."""
        params = dict(params or {})
        params["access_token"] = self._access_token(disc)
        r = requests.request(method, API + path, params=params, data=form,
                             headers={"User-Agent": _UA}, timeout=_TIMEOUT)
        if r.status_code != 200:
            raise translate(_HttpRespError(r), what)
        try:
            return r.json()
        except Exception as err:  # noqa: BLE001
            raise ProviderError(502, "storage_provider_error",
                                what + ": Mail.ru answered non-JSON "
                                "(captcha challenge?).", None,
                                {"provider": "mailru", "status": r.status_code})

    def _dispatcher(self, disc, kind):
        """'/m' '/u' '/d' -> the server URL (first body word)."""
        r = requests.get(DISPATCH + kind,
                         params={"client_id": self.client_id,
                                 "token": self._access_token(disc)},
                         headers={"User-Agent": _UA}, timeout=_TIMEOUT)
        if r.status_code != 200:
            raise translate(_HttpRespError(r), "dispatcher " + kind)
        url = r.text.strip().split()[0] if r.text.strip() else ""
        if not url.startswith("http"):
            raise ProviderError(502, "storage_provider_error",
                                "dispatcher " + kind + " returned no URL.", None,
                                {"provider": "mailru"})
        return url

    def _bin_call(self, disc, body, what):
        """POST one bin-protocol op to the meta server; returns the status byte."""
        meta = self._dispatcher(disc, "/m")
        r = requests.post(meta, params={"client_id": self.client_id,
                                        "token": self._access_token(disc)},
                          data=body, headers={"User-Agent": _UA,
                                              "Content-Type": "application/x-www-form-urlencoded"},
                          timeout=_TIMEOUT)
        if r.status_code != 200:
            raise translate(_HttpRespError(r), what)
        return r.content[:1]

    # -- StorageProvider ---------------------------------------------------

    def inspect(self, disc):
        data = self._m1(disc, "GET", "/api/m1/user", what="inspect")
        body = data.get("body") if isinstance(data.get("body"), dict) else data
        email = (data.get("email") or body.get("email") or "").strip().lower()
        if not email:
            raise ProviderError(502, "account_identity_unavailable",
                                "inspect: Mail.ru did not report an account email.",
                                None, {"provider": "mailru"})
        cloud = body.get("cloud") or {}
        space = cloud.get("space") or {}
        return InspectResult(email, space.get("bytes_total"), space.get("bytes_used"))

    def ensure_folder(self, disc, name):
        path = "/" + name.strip("/")
        body = (_uvarint(_OP_CREATE_FOLDER) + _uvarint(0)  # revision
                + _bin_string(path) + _uvarint(0))
        status = self._bin_call(disc, body, "ensureFolder")
        if status not in (b"\x00", b"\x04"):  # ok / already exists
            raise ProviderError(502, "storage_provider_error",
                                "ensureFolder: bin status %d" % ord(status),
                                None, {"provider": "mailru"})
        return path

    def upload(self, disc, upload_input):
        path = ((upload_input.folder_id or "") .rstrip("/")
                + "/" + upload_input.filename.lstrip("/"))
        # whole-file PUT: the shard wants a known Content-Length (no chunked);
        # the caller's HashingSink keeps hashing as .read() drains it
        chunks = []
        while True:
            piece = upload_input.body.read(65536)
            if not piece:
                break
            chunks.append(piece)
            data = b"".join(chunks)
        # the shard PUT rejects bodies under ~32 bytes ("request body too
        # short", live-probed: 17 fails, 32 passes). Pad so the upload itself
        # succeeds, then report honestly — the file is too small for Mail.ru.
        padded = len(data) < _MIN_UPLOAD_BYTES
        try:
            payload = data + b"\x00" * (_MIN_UPLOAD_BYTES - len(data)) if padded else data
            shard = self._dispatcher(disc, "/u")
            r = requests.put(shard, params={"client_id": self.client_id,
                                            "token": self._access_token(disc)},
                             data=payload, headers={"User-Agent": _UA,
                                                    "Accept": "*/*"},
                             timeout=300)
            if r.status_code not in (200, 201):
                raise _HttpRespError(r)
            if padded:
                # honest refusal — the bytes never got registered (addFile
                # below is what makes a path point at them)
                raise ProviderError(400, "file_too_small",
                                    "Mail.ru Cloud rejects files smaller "
                                    "than %d bytes." % _MIN_UPLOAD_BYTES)
            mr_hash_hex = r.text.strip().split()[0] if r.text.strip() else ""
            mr_hash = bytes.fromhex(mr_hash_hex)
            if len(mr_hash) != 20:
                raise RuntimeError("upload shard returned no Mailru hash")

            # register the uploaded bytes at their path (bin op 103)
            body = (_uvarint(_OP_ADD_FILE) + _uvarint(0)  # revision
                    + _bin_string(path)
                    + _uvarint(len(data))
                    + _uvarint(int(_time.time()))
                    + _uvarint(0)
                    + mr_hash
                    + _uvarint(1))  # overwrite
            status = self._bin_call(disc, body, "upload addFile")
            if status not in (b"\x00", b"\x0c", b"\x04", b"\x09"):
                raise ProviderError(507 if status == b"\x07" else 502,
                                    "disc_full" if status == b"\x07"
                                    else "storage_provider_error",
                                    "upload: addFile status %d" % ord(status),
                                    "full" if status == b"\x07" else None,
                                    {"provider": "mailru"})
            return UploadResult(path, len(data), upload_input.mime_type)
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "upload")

    def open_read(self, disc, remote_file_id):
        try:
            meta = self._m1(disc, "GET", "/api/m1/file",
                            params={"home": remote_file_id}, what="download meta")
            body = meta.get("body") if isinstance(meta.get("body"), dict) else meta
            size = body.get("size")
            name = remote_file_id.rsplit("/", 1)[-1]
            server = self._dispatcher(disc, "/d")
            from requests.utils import quote
            r = requests.get(server + quote(remote_file_id),
                             params={"client_id": self.client_id,
                                     "token": self._access_token(disc)},
                             headers={"User-Agent": _UA, "Accept": "*/*"},
                             stream=True, timeout=_TIMEOUT)
            if r.status_code != 200:
                raise _HttpRespError(r)
            return OpenedFile(r, size, None, name)
        except ProviderError:
            raise
        except HttpError:
            raise
        except Exception as err:  # noqa: BLE001
            raise translate(err, "download")

    def remove(self, disc, remote_file_id):
        try:
            r = requests.post(API + "/api/m1/file/remove",
                              params={"access_token": self._access_token(disc)},
                              data={"home": remote_file_id},
                              headers={"User-Agent": _UA}, timeout=_TIMEOUT)
            if r.status_code == 200:
                return
            # m1 wraps the real status in the JSON body (404 = already gone)
            try:
                status = r.json().get("status")
            except Exception:  # noqa: BLE001
                status = None
            if status in (404, 400) or r.status_code == 404:
                return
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


class _HttpRespError(Exception):
    """Carries a requests.Response so translate() can read status + json."""
    def __init__(self, response):
        super(_HttpRespError, self).__init__("HTTP %d" % response.status_code)
        self.response = response
