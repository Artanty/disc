"""Test harness — mirrors back-nodejs/tests/helpers.ts.

Real database (PRJ_DB_* rows from back/.env), fake storage provider, fake
Google OAuth, throwaway encryption key, test admin token. Purges leftover
test rows on make and on close.

Env rows are patched onto the loaded `config` module directly (its constants
were captured at import); no module reload — Flask apps register their
routes at import time and re-imports leave stale bindings behind.
"""
import os
import secrets as pysecrets

import pytest
import dotenv

# BEFORE importing auth/config: those capture os.environ at import, and this
# module (and test_api's module-level `__import__("auth")`) import them at
# collection time — without this the harness fixture would see DB_CONFIGURED
# False and skip everything.
dotenv.load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                os.pardir, ".env"))

import auth as _auth_mod

# While the auth gate is deliberately OFF (Google branding verification), the
# API tests that assert 401/403 gate behavior cannot pass — skip them.
collect_ignore = []
GATE_OFF = getattr(_auth_mod, "_GATE_OFF", False)

TEST_ADMIN_TOKEN = "test-admin-token"
# disc_type used only by tests, so test rows never mix with real accounts
TEST_DISC_TYPE = "gfake"
# a second fake (its own in-memory store) so replica/transfer tests have a
# genuinely separate destination
TEST_DISC_TYPE2 = "gfake2"


def _purge_test_rows(db):
    types = (TEST_DISC_TYPE, TEST_DISC_TYPE2)
    placeholders = ",".join(["%s"] * len(types))
    discs = db.query("SELECT id FROM discs WHERE disc_type IN (" + placeholders + ") "
                     "OR acc_email LIKE '%%@test.invalid'", types)
    for row in discs:
        db.execute("DELETE FROM disc_events WHERE disc_id = %s", (row["id"],))
        # replicas + transfer_jobs cascade on files
        db.execute("DELETE FROM files WHERE disc_id = %s", (row["id"],))
    db.execute("DELETE FROM discs WHERE disc_type IN (" + placeholders + ") "
               "OR acc_email LIKE '%%@test.invalid'", types)
    db.execute("DELETE FROM api_keys WHERE name LIKE 'test-%%'")
    db.execute("DELETE FROM disc_events WHERE message LIKE '%%@test.invalid'")


@pytest.fixture()
def harness(monkeypatch):
    here = os.path.dirname(os.path.abspath(__file__))
    env_file = os.path.join(os.path.dirname(here), ".env")
    if not os.path.exists(env_file):
        pytest.skip("needs back/.env with PRJ_DB_* rows")
    dotenv.load_dotenv(env_file, override=False)

    import config
    import app as app_mod
    import google_oauth as google_oauth_mod
    import db

    if not config.DB_CONFIGURED:
        pytest.skip("needs PRJ_DB_* rows (back/.env)")

    # patch the captured module constants in place
    monkeypatch.setattr(config, "ENCRYPTION_KEY", bytes.fromhex(pysecrets.token_hex(32)))
    monkeypatch.setattr(config, "ADMIN_TOKEN", TEST_ADMIN_TOKEN)
    monkeypatch.setattr(config, "API_PREFIX", "")
    monkeypatch.setattr(config, "GOOGLE_CLIENT_ID", "test-client")
    monkeypatch.setattr(config, "GOOGLE_CLIENT_SECRET", "test-secret")

    fake = FakeProvider()
    fake2 = FakeProvider()
    fake_oauth = FakeOauth()
    app_mod.registry.register(TEST_DISC_TYPE, fake)
    app_mod.registry.register(TEST_DISC_TYPE2, fake2)
    app_mod.registry.register("google", fake)
    # real-provider discs in the dev DB (e.g. the live yandex row) must not
    # become upload candidates: their creds are sealed with the real key, not
    # the throwaway one, and routing to them would hit the network
    real_types = [t for t in app_mod.registry.disc_types()
                  if t not in (TEST_DISC_TYPE, TEST_DISC_TYPE2, "google")]
    for t in real_types:
        app_mod.registry.unregister(t)
    monkeypatch.setattr(google_oauth_mod, "build_auth_url",
                        lambda state: "http://consent.test/authorize?state=" + state)
    monkeypatch.setattr(google_oauth_mod, "exchange_code", fake_oauth.exchange_code)

    _purge_test_rows(db)
    client = app_mod.app.test_client()

    class H(object):
        pass
    h = H()
    h.app = app_mod.app
    h.client = client
    h.provider = fake
    h.provider2 = fake2
    h.oauth = fake_oauth
    h.db = db
    h.admin = TEST_ADMIN_TOKEN
    yield h

    import time
    time.sleep(0.1)  # let the fire-and-forget event writes land
    _purge_test_rows(db)


class FakeProvider(object):
    """In-memory stand-in for Google Drive. Refresh token `rt:<email>` names
    the account (py twin of the Node FakeProvider)."""
    def __init__(self):
        self.store = {}
        self.folders = {}
        self.disconnected = []
        self.calls = []
        self.total_bytes = 4096
        self.fail_with = None
        self._seq = 0

    def _account(self, disc):
        if disc.creds["kind"] == "oauth2":
            return disc.creds["refreshToken"][3:]
        return disc.creds["clientEmail"]

    def _used_bytes(self):
        return sum(len(b) for b in self.store.values())

    def inspect(self, disc):
        self.calls.append("inspect")
        if disc.creds["kind"] == "oauth2" and disc.creds["refreshToken"].startswith("rt:dead"):
            from providers.errors import ProviderError
            raise ProviderError(502, "disc_auth_error",
                                "inspect: rejected stored credentials",
                                "auth_error")
        from providers.types import InspectResult
        return InspectResult(self._account(disc), self.total_bytes, self._used_bytes())

    def ensure_folder(self, disc, name):
        self.calls.append("ensureFolder")
        fid = "folder:%s:%s" % (self._account(disc), name)
        self.folders[self._account(disc)] = fid
        return fid

    def upload(self, disc, upload_input):
        self.calls.append("upload:%s/%s" % (upload_input.folder_id or "",
                                            upload_input.filename))
        if self.fail_with:
            err = self.fail_with
            self.fail_with = None
            raise err
        data = upload_input.body.read()
        if isinstance(data, str):
            data = data.encode("utf-8")
        self._seq += 1
        remote = "remote-%d" % self._seq
        self.store[remote] = data
        from providers.types import UploadResult
        return UploadResult(remote, len(data), upload_input.mime_type)

    def open_read(self, disc, remote_file_id):
        data = self.store.get(remote_file_id)
        if data is None:
            from providers.errors import ProviderError
            raise ProviderError(404, "remote_file_missing",
                                "download: the file no longer exists.", None)
        from providers.types import OpenedFile

        class _Resp(object):
            def __init__(self, data):
                self._data = data

            def iter_content(self, chunk_size=65536):
                for i in range(0, len(self._data), chunk_size):
                    yield self._data[i:i + chunk_size]

            def close(self):
                pass
        return OpenedFile(_Resp(data), len(data), None, None)

    def remove(self, disc, remote_file_id):
        if self.fail_with:
            err = self.fail_with
            self.fail_with = None
            raise err
        self.store.pop(remote_file_id, None)

    def disconnect(self, disc):
        self.disconnected.append(self._account(disc))

    def capabilities(self):
        from providers.capabilities import Capabilities
        return Capabilities(max_file_bytes=None, stream_read=True,
                            region="global", cost_tier=1)

    def is_configured(self):
        return True


class FakeOauth(object):
    """Codes are the account email: `code@domain` -> refresh token `rt:code@domain`."""
    def __init__(self):
        self.exchanges = 0

    def exchange_code(self, code):
        self.exchanges += 1
        if code == "bad":
            from errors import HttpError
            raise HttpError(400, "invalid_oauth_code",
                            "The Google authorization code is invalid or already used.")
        if code == "none":
            return {"refreshToken": None}
        return {"refreshToken": "rt:" + code}
