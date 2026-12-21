"""Router + replica integration tests — placement, read fallback, delete
removes every copy. Runs with the gate off (in-route guards carry auth)."""
import hashlib
import io

import pytest

from conftest import TEST_ADMIN_TOKEN, TEST_DISC_TYPE, TEST_DISC_TYPE2

BYTES = b"router test payload \xf0\x9f\x90\x88"
SHA = hashlib.sha256(BYTES).hexdigest()


def _hdr(key=None, admin=None):
    h = {}
    if key:
        h["X-API-Key"] = key
    if admin:
        h["X-Admin-Token"] = admin
    return h


def _make_key(client, name="test-router-key"):
    res = client.post("/api-keys", json={"name": name, "host": "router-app"},
                      headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["apiKey"]["key"]


def _add_disc(client, disc_type=TEST_DISC_TYPE, email="r1@test.invalid",
              priority=0):
    res = client.post("/discs", json={
        "discType": disc_type, "authType": "oauth2",
        "accEmail": email, "creds": {"refresh_token": "rt:" + email},
        "priority": priority,
    }, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["disc"]["id"]


def _upload(client, key, data=BYTES, filename="r.bin", fields=None):
    data_map = dict(fields or {})
    data_map["file"] = (io.BytesIO(data), filename, "application/octet-stream")
    return client.post("/files", data=data_map, headers=_hdr(key=key),
                       content_type="multipart/form-data")


def test_upload_creates_initial_replica(harness):
    c = harness.client
    key = _make_key(c)
    _add_disc(c)
    res = _upload(c, key)
    assert res.status_code == 201, res.get_data(as_text=True)
    f = res.get_json()["file"]
    replicas = harness.db.query("SELECT * FROM file_replicas WHERE file_id = %s",
                                (f["id"],))
    assert len(replicas) == 1
    assert replicas[0]["disc_id"] == f["discId"]
    assert replicas[0]["state"] == "active"
    assert replicas[0]["sha256"] == SHA


def test_upload_picks_highest_priority_through_router(harness):
    c = harness.client
    key = _make_key(c)
    _add_disc(c, email="r-low@test.invalid", priority=0)
    _add_disc(c, email="r-high@test.invalid", priority=7)
    f = _upload(c, key).get_json()["file"]
    discs = {d["id"]: d for d in harness.db.query("SELECT id, acc_email FROM discs")}
    assert discs[f["discId"]]["acc_email"] == "r-high@test.invalid"


def test_read_falls_back_to_second_replica(harness):
    """Upload, replicate to disc2, poison disc1's copy — download still works
    from the replica, and the broken one is marked stale."""
    from providers.errors import ProviderError
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="rb1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="rb2@test.invalid")
    f = _upload(c, key).get_json()["file"]
    # replicate via the transfer queue + inline tick
    res = c.post("/files/%s/replicate" % f["publicId"], json={"discId": d2},
                 headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    assert c.post("/transfers/tick", headers=_hdr(admin=TEST_ADMIN_TOKEN)) \
        .get_json()["processed"] is True
    replicas = harness.db.query(
        "SELECT * FROM file_replicas WHERE file_id = %s AND state = 'active'",
        (f["id"],))
    assert sorted(r["disc_id"] for r in replicas) == sorted([d1, d2])
    assert harness.provider2.store  # disc2 physically holds bytes

    # poison the primary copy
    harness.provider.store = {}
    got = c.get("/files/%s/download" % f["publicId"], headers=_hdr(key=key))
    assert got.status_code == 200, got.get_data(as_text=True)
    assert got.data == BYTES
    stale = harness.db.query(
        "SELECT state FROM file_replicas WHERE file_id = %s AND disc_id = %s",
        (f["id"], d1))
    assert stale[0]["state"] == "stale"


def test_delete_removes_all_replicas(harness):
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="rd1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="rd2@test.invalid")
    f = _upload(c, key).get_json()["file"]
    c.post("/files/%s/replicate" % f["publicId"], json={"discId": d2},
           headers=_hdr(admin=TEST_ADMIN_TOKEN))
    c.post("/transfers/tick", headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert harness.provider2.store  # both fakes hold a copy
    assert harness.provider.store

    res = c.delete("/files/%s" % f["publicId"],
                   headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 200
    assert not harness.provider.store
    assert not harness.provider2.store
    left = harness.db.query("SELECT COUNT(*) AS n FROM file_replicas WHERE file_id = %s",
                            (f["id"],))
    assert int(left[0]["n"]) == 0
