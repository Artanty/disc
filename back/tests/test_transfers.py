"""Transfer saga tests — replicate keeps both copies, move repoints the
primary pointer and drops the source, a bad hash fails the job without
touching the source, drain queues a rebalance per file."""
import hashlib
import io

from conftest import TEST_ADMIN_TOKEN, TEST_DISC_TYPE, TEST_DISC_TYPE2

BYTES = b"transfer saga payload"


def _hdr(key=None, admin=None):
    h = {}
    if key:
        h["X-API-Key"] = key
    if admin:
        h["X-Admin-Token"] = admin
    return h


def _make_key(client, name="test-xfer-key"):
    res = client.post("/api-keys", json={"name": name, "host": "xfer-app"},
                      headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["apiKey"]["key"]


def _add_disc(client, disc_type=TEST_DISC_TYPE, email="x1@test.invalid"):
    res = client.post("/discs", json={
        "discType": disc_type, "authType": "oauth2",
        "accEmail": email, "creds": {"refresh_token": "rt:" + email},
    }, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["disc"]["id"]


def _upload(client, key, data=BYTES, disc_id=None):
    fields = {"discId": str(disc_id)} if disc_id else {}
    res = client.post("/files", data=dict(fields, **{
        "file": (io.BytesIO(data), "x.bin", "application/octet-stream"),
    }), headers=_hdr(key=key), content_type="multipart/form-data")
    assert res.status_code == 201, res.get_data(as_text=True)
    return res.get_json()["file"]


def _tick(client, times=3):
    for _ in range(times):
        r = client.post("/transfers/tick", headers=_hdr(admin=TEST_ADMIN_TOKEN))
        assert r.status_code == 200
        if not r.get_json()["processed"]:
            return


def test_replicate_keeps_both_copies(harness):
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="t1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="t2@test.invalid")
    f = _upload(c, key)
    res = c.post("/files/%s/replicate" % f["publicId"], json={"discId": d2},
                 headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 201
    job_id = res.get_json()["job"]["id"]
    _tick(c)
    job = harness.db.query("SELECT * FROM transfer_jobs WHERE id = %s", (job_id,))[0]
    assert job["state"] == "done"
    # both providers hold the bytes, primary pointer untouched
    assert harness.provider.store and harness.provider2.store
    row = harness.db.query("SELECT disc_id FROM files WHERE id = %s", (f["id"],))[0]
    assert row["disc_id"] == d1
    # double-replicate is refused
    res = c.post("/files/%s/replicate" % f["publicId"], json={"discId": d2},
                 headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 409


def test_move_repoints_primary_and_drops_source(harness):
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="m1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="m2@test.invalid")
    f = _upload(c, key)
    assert c.post("/files/%s/move" % f["publicId"], json={"discId": d2},
                  headers=_hdr(admin=TEST_ADMIN_TOKEN)).status_code == 201
    _tick(c)
    row = harness.db.query("SELECT disc_id, remote_file_id FROM files WHERE id = %s",
                           (f["id"],))[0]
    assert row["disc_id"] == d2
    replicas = harness.db.query("SELECT disc_id, state FROM file_replicas WHERE file_id = %s",
                                (f["id"],))
    assert [r["disc_id"] for r in replicas if r["state"] == "active"] == [d2]
    assert not harness.provider.store       # source bytes gone
    assert harness.provider2.store          # target holds them
    got = c.get("/files/%s/download" % f["publicId"], headers=_hdr(key=key))
    assert got.status_code == 200 and got.data == BYTES


def test_bad_hash_fails_job_source_intact(harness):
    """Corrupt files.sha256 after upload: the copy hash can't match, the job
    fails, the target is cleaned, the source survives."""
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="b1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="b2@test.invalid")
    f = _upload(c, key)
    harness.db.execute("UPDATE files SET sha256 = %s WHERE id = %s",
                       ("0" * 64, f["id"]))
    job_id = c.post("/files/%s/replicate" % f["publicId"], json={"discId": d2},
                    headers=_hdr(admin=TEST_ADMIN_TOKEN)).get_json()["job"]["id"]
    _tick(c, times=6)
    job = harness.db.query("SELECT * FROM transfer_jobs WHERE id = %s", (job_id,))[0]
    assert job["state"] in ("failed", "queued")  # re-queued, never "done"
    assert "mismatch" in (job["last_error"] or "")
    assert harness.provider.store  # source untouched
    # download still works from the source
    got = c.get("/files/%s/download" % f["publicId"], headers=_hdr(key=key))
    assert got.status_code == 200 and got.data == BYTES


def test_disc_drain_queues_rebalance(harness):
    c = harness.client
    key = _make_key(c)
    d1 = _add_disc(c, email="q1@test.invalid")
    d2 = _add_disc(c, disc_type=TEST_DISC_TYPE2, email="q2@test.invalid")
    f1 = _upload(c, key, b"one", disc_id=d1)
    f2 = _upload(c, key, b"two", disc_id=d1)
    res = c.post("/discs/%d/drain" % d1, headers=_hdr(admin=TEST_ADMIN_TOKEN))
    assert res.status_code == 200
    assert res.get_json()["queued"] == 2
    _tick(c, times=6)
    for fid in (f1["id"], f2["id"]):
        row = harness.db.query("SELECT disc_id FROM files WHERE id = %s", (fid,))[0]
        assert row["disc_id"] == d2
    assert not harness.provider.store
    assert len(harness.provider2.store) == 2
