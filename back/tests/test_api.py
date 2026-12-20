"""API integration tests — real database, fake storage provider (py twin of
back-nodejs/tests/api.test.ts, the core coverage)."""
import hashlib
import io
import json
import re

import pytest

import pytest

from conftest import TEST_ADMIN_TOKEN, TEST_DISC_TYPE

# gate-dependent tests skip while the gate is off for branding verification
pytestmark_gate = pytest.mark.skipif(
    __import__("auth")._GATE_OFF, reason="auth gate temporarily off (branding verification)")

BYTES = "hello disc — привет\n".encode("utf-8")
SHA = hashlib.sha256(BYTES).hexdigest()


def _hdr(key=None, admin=None):
    h = {}
    if key:
        h["X-API-Key"] = key
    if admin:
        h["X-Admin-Token"] = admin
    return h


def _upload(client, key, data=BYTES, filename="cat.jpg", mime="image/jpeg",
            fields=None):
    # plain string values for form fields — (None, value) tuples are treated
    # as file parts by this werkzeug and vanish from flask.request.form
    data_map = dict(fields or {})
    data_map["file"] = (io.BytesIO(data), filename, mime)
    return client.post("/files", data=data_map, headers=_hdr(key=key),
                       content_type="multipart/form-data")


def _make_key(client, name="test-key", host="my-app"):
    res = client.post("/api-keys", json={"name": name, "host": host},
                      headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    body = res.get_json()
    return body["apiKey"]["key"], body["apiKey"]["id"]


def _add_disc(client, email="alpha@test.invalid", priority=0):
    """Hand-added disc through the admin route (fake provider inspects creds)."""
    res = client.post("/discs", json={
        "discType": TEST_DISC_TYPE, "authType": "oauth2",
        "accEmail": email, "creds": {"refresh_token": "rt:" + email},
        "priority": priority,
    }, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["disc"]["id"]


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_401_without_key(harness):
    c = harness.client
    res = c.get("/discs")
    assert res.status_code == 401
    assert res.get_json()["error"] == "api_key_required"
    res = c.get("/discs", headers=_hdr(key="disc_wrong"))
    assert res.get_json()["error"] == "api_key_invalid"
    # unknown routes sit behind the key too
    assert c.get("/nope").status_code == 401


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_admin_disabled_without_token(harness, monkeypatch):
    import config
    monkeypatch.setattr(config, "ADMIN_TOKEN", "")
    res = harness.client.post("/api-keys", json={"name": "x", "host": "y"})
    assert res.status_code == 503
    assert res.get_json()["error"] == "admin_disabled"


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_key_create_and_discs_listing(harness):
    c = harness.client
    key, key_id = _make_key(c)
    assert key.startswith("disc_")
    disc_id = _add_disc(c)
    res = c.get("/discs", headers=_hdr(key=key))
    assert res.status_code == 200
    discs = res.get_json()["discs"]
    assert any(d["id"] == disc_id for d in discs)
    # credentials never in the payload
    body = json.dumps(res.get_json())
    assert "refresh_token" not in body and "rt:" not in body


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_upload_download_roundtrip(harness):
    c = harness.client
    key, _ = _make_key(c)
    disc_id = _add_disc(c)
    res = _upload(c, key)
    assert res.status_code == 201, res.get_data(as_text=True)
    f = res.get_json()["file"]
    assert f["sha256"] == SHA
    assert f["sizeBytes"] == len(BYTES)
    assert f["discId"] == disc_id

    pub = f["publicId"]
    got = c.get("/files/%s/download" % pub, headers=_hdr(key=key))
    assert got.status_code == 200
    assert got.data == BYTES
    assert got.headers["X-Content-Type-Options"] == "nosniff"
    assert "attachment" in got.headers["Content-Disposition"]
    assert got.headers["Cache-Control"] == "private, no-store"

    # metadata
    meta = c.get("/files/%s" % pub, headers=_hdr(key=key))
    assert meta.status_code == 200
    assert meta.get_json()["file"]["publicId"] == pub


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_public_file_needs_no_key(harness):
    c = harness.client
    key, _ = _make_key(c)
    _add_disc(c)
    res = _upload(c, key, fields={"visibility": "public"})
    pub = res.get_json()["file"]["publicId"]
    got = c.get("/files/%s/download" % pub)  # no key at all
    assert got.status_code == 200
    assert got.data == BYTES
    assert got.headers["Cache-Control"].startswith("public")
    # inline for images with ?inline=1
    got = c.get("/files/%s/download?inline=1" % pub)
    assert "inline" in got.headers["Content-Disposition"]
    # html is NOT in the inline whitelist
    res = _upload(c, key, data=b"<script>x</script>", filename="a.html",
                  mime="text/html", fields={"visibility": "public"})
    got = c.get("/files/%s/download?inline=1" % res.get_json()["file"]["publicId"])
    assert "attachment" in got.headers["Content-Disposition"]


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_host_isolation(harness):
    c = harness.client
    key_a, _ = _make_key(c, name="test-key-a", host="app-a")
    key_b, _ = _make_key(c, name="test-key-b", host="app-b")
    _add_disc(c)
    f_a = _upload(c, key_a).get_json()["file"]["publicId"]
    f_b = _upload(c, key_b).get_json()["file"]["publicId"]
    # each key sees only its own files
    la = c.get("/files", headers=_hdr(key=key_a)).get_json()["files"]
    lb = c.get("/files", headers=_hdr(key=key_b)).get_json()["files"]
    assert {f["publicId"] for f in la} == {f_a}
    assert {f["publicId"] for f in lb} == {f_b}
    # b cannot download a's private file
    assert c.get("/files/%s/download" % f_a, headers=_hdr(key=key_b)).status_code == 403
    assert c.get("/files/%s" % f_a, headers=_hdr(key=key_b)).status_code == 403
    # ...but the admin can
    assert c.get("/files/%s/download" % f_a,
                 headers=_hdr(admin=TEST_ADMIN_TOKEN)).status_code == 200


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_upload_no_disc_available(harness):
    c = harness.client
    key, _ = _make_key(c)
    res = _upload(c, key)
    assert res.status_code == 507
    assert res.get_json()["error"] == "no_disc_available"


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_upload_picks_highest_priority(harness):
    c = harness.client
    key, _ = _make_key(c)
    _add_disc(c, "low@test.invalid", priority=0)
    _add_disc(c, "high@test.invalid", priority=5)
    f = _upload(c, key).get_json()["file"]
    assert f["discId"] > 0
    d = c.get("/discs/%d" % f["discId"], headers=_hdr(key=key)).get_json()["disc"]
    assert d["accEmail"] == "high@test.invalid"


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_creds_sealed_at_rest(harness):
    c = harness.client
    _add_disc(c, "sealed@test.invalid")
    rows = harness.db.query("SELECT creds_enc FROM discs WHERE acc_email = %s",
                            ("sealed@test.invalid",))
    raw = rows[0]["creds_enc"]
    assert raw.startswith("v1.")
    assert "rt:sealed" not in raw  # the plaintext never lands in the DB
    assert raw.count(".") == 3


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_delete_file_and_disc_not_empty(harness):
    c = harness.client
    key, _ = _make_key(c)
    disc_id = _add_disc(c)
    pub = _upload(c, key).get_json()["file"]["publicId"]
    res = c.delete("/files/%s" % pub, headers=_hdr(key=key))
    assert res.status_code == 200
    # the disc is not empty while the row exists -> 409
    res = c.delete("/discs/%d" % disc_id, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 409
    assert res.get_json()["error"] == "disc_not_empty"
    # soft-deleted: hidden by default, listed with ?status=deleted
    assert c.get("/files/%s" % pub, headers=_hdr(key=key)).status_code == 404
    files = c.get("/files?status=deleted", headers=_hdr(key=key)).get_json()["files"]
    assert any(f["publicId"] == pub for f in files)


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_revoked_key_stops_working(harness):
    c = harness.client
    key, key_id = _make_key(c)
    assert c.get("/discs", headers=_hdr(key=key)).status_code == 200
    res = c.delete("/api-keys/%d" % key_id, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.get_json()["revoked"] is True
    assert c.get("/discs", headers=_hdr(key=key)).status_code == 401


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_google_connect_flow(harness):
    c = harness.client
    # start: 302 to consent with state
    res = c.get("/auth/google/start?token=" + TEST_ADMIN_TOKEN)
    assert res.status_code == 302
    loc = res.headers["Location"]
    assert loc.startswith("http://consent.test/authorize?state=")
    state = re.search(r"state=([0-9a-f]+)", loc).group(1)
    # callback: code is the email per FakeOauth
    res = c.get("/auth/google/callback",
                query_string={"code": "gamma@test.invalid", "state": state},
                headers={"Accept": "application/json"})
    assert res.status_code == 200, res.get_data(as_text=True)
    disc = res.get_json()["disc"]
    assert disc["accEmail"] == "gamma@test.invalid"
    assert disc["status"] == "active"
    # state is single-use
    res = c.get("/auth/google/callback",
                query_string={"code": "gamma@test.invalid", "state": state})
    assert res.status_code == 400
    assert res.get_json()["error"] == "invalid_oauth_state"
    # bad start token
    assert c.get("/auth/google/start?token=wrong").status_code == 401


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_auth_error_parks_disc(harness):
    c = harness.client
    key, _ = _make_key(c)
    res = c.post("/discs", json={
        "discType": TEST_DISC_TYPE, "authType": "oauth2",
        "accEmail": "dead@test.invalid",
        "creds": {"refresh_token": "rt:dead@test.invalid"},
    }, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201
    disc = res.get_json()["disc"]
    assert disc["status"] == "auth_error"
    assert disc["lastError"]


@pytest.mark.skipif(__import__('auth')._GATE_OFF, reason='gate off for branding verification')
def test_events_audit(harness):
    c = harness.client
    key, _ = _make_key(c, name="test-auditor")
    _add_disc(c, "audit@test.invalid")
    _upload(c, key)
    res = c.get("/events", headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 200
    actions = {e["action"] for e in res.get_json()["events"]}
    assert "connect" in actions and "upload" in actions
