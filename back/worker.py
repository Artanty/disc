"""Transfer worker — drains transfer_jobs one saga at a time. Run standalone
(`python worker.py [--once] [--interval N]`) or via `POST /transfers/tick`
(routes/transfers.py), which calls run_once() in-process for cron setups
without CLI access.

Saga per job (state persists in the row, so a crash resumes where it left
off and a source is NEVER deleted before its target is verified):
  queued -> copying -> verifying -> cleanup (move/rebalance only) -> done
A failure re-queues the job with attempts+1; after MAX_ATTEMPTS it lands in
'failed' and stays there for an admin to look at.
"""
import os
import sys
import time

# same explicit-path dotenv as app.py — Passenger/cron never chdir into back/
from dotenv import load_dotenv
load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

import store_discs  # noqa: E402
import store_files
import store_replicas
import store_transfers
from providers.errors import ProviderError
from providers.types import UploadInput
from services import discs as disc_services
from services import files as file_services
from services import router as router_mod

MAX_ATTEMPTS = 5


class _Stop(Exception):
    """The job cannot proceed and has been resolved (cancelled) — move on."""


class _StreamReader(object):
    """Adapt a streamed response (iter_content) to the .read() file-like
    interface HashingSink/providers expect."""

    def __init__(self, stream, chunk=65536):
        self._stream = stream
        self._it = None  # ONE iterator — iter_content() restarts if re-called
        self._chunk = chunk
        self._buf = b""
        self._done = False

    def _next(self):
        if self._it is None:
            self._it = self._stream.iter_content(chunk_size=self._chunk)
        try:
            return next(self._it)
        except StopIteration:
            self._done = True
            return None

    def read(self, size=-1):
        while not self._done and (size < 0 or len(self._buf) < size):
            chunk = self._next()
            if not chunk:
                break
            self._buf += chunk
        if size < 0:
            out, self._buf = self._buf, b""
        else:
            out, self._buf = self._buf[:size], self._buf[size:]
        return out

    def close(self):
        try:
            self._stream.close()
        except Exception:  # noqa: BLE001
            pass


def _load_file(job):
    file_row = store_files.get_file_by_id(job["file_id"])
    if not file_row or file_row["status"] == "deleted":
        store_transfers.set_job_state(job["id"], "cancelled", last_error="file gone")
        raise _Stop()
    return file_row


def _target_ctx(job):
    target_disc = disc_services.get_disc_or_throw(job["target_disc_id"])
    provider = disc_services.provider_for(target_disc["disc_type"])
    return target_disc, provider, disc_services.disc_ref_of(target_disc)


def _source_stream(file_row, job):
    """(disc, provider, disc_ref, remote_file_id, opened) for the best source
    (the pinned source_replica_id when set, else any readable replica)."""
    if job["source_replica_id"]:
        replica = store_replicas.get_replica(job["source_replica_id"])
        if not replica or replica["state"] != "active":
            raise RuntimeError("source replica #%s is not active"
                               % job["source_replica_id"])
        disc = disc_services.get_disc_or_throw(replica["disc_id"])
        provider = disc_services.provider_for(disc["disc_type"])
        disc_ref = disc_services.disc_ref_of(disc)
        return disc, provider, disc_ref, replica["remote_file_id"], \
            provider.open_read(disc_ref, replica["remote_file_id"])
    for disc, provider, disc_ref, remote_file_id in \
            router_mod.router.resolve_readers(file_row):
        if disc["id"] == job["target_disc_id"]:
            continue  # already there — pick a different source
        try:
            return disc, provider, disc_ref, remote_file_id, \
                provider.open_read(disc_ref, remote_file_id)
        except Exception:  # noqa: BLE001 — try the next replica
            continue
    raise RuntimeError("no readable source replica")


def _do_copy(job, file_row):
    """queued/copying -> verifying (replicate: done): stream source -> target,
    hash on the way, verify against files.sha256, mark the replica active."""
    target_disc, target_provider, target_ref = _target_ctx(job)

    # resume: redo any half-made target replica from an earlier run
    for replica in store_replicas.replicas_for_file(file_row["id"]):
        if replica["disc_id"] == target_disc["id"]:
            if replica["state"] == "active":
                store_transfers.set_job_state(job["id"], "verifying")
                return
            try:
                target_provider.remove(target_ref, replica["remote_file_id"])
            except Exception:  # noqa: BLE001
                pass
            store_replicas.delete_replica(replica["id"])

    _, _, _, _, opened = _source_stream(file_row, job)
    hasher = file_services.HashingSink(_StreamReader(opened.stream))
    stored = target_provider.upload(target_ref, UploadInput(
        folder_id=target_disc["root_folder_id"],
        filename=file_row["filename"],
        mime_type=file_row["mime_type"] or "application/octet-stream",
        body=hasher,
        size_bytes=opened.size_bytes
        if opened.size_bytes is not None else int(file_row["size_bytes"] or 0)))

    expected = file_row["sha256"]
    digest = hasher.digest_hex()
    if expected and digest != expected:
        # bad copy: take the target bytes back, leave the source untouched
        try:
            target_provider.remove(target_ref, stored.remote_file_id)
        except Exception:  # noqa: BLE001
            pass
        raise RuntimeError("sha256 mismatch: source %s, copy %s" % (expected, digest))

    store_replicas.insert_replica(
        file_id=file_row["id"], disc_id=target_disc["id"],
        remote_file_id=stored.remote_file_id,
        size_bytes=int(stored.size_bytes or 0),
        sha256=digest, state="active")
    store_discs.bump_disc_used_bytes(target_disc["id"], int(stored.size_bytes or 0))
    store_transfers.set_job_state(job["id"],
                                  "cleanup" if job["kind"] in ("move", "rebalance")
                                  else "done")


def _do_cleanup(job, file_row):
    """verifying/cleanup -> done: for move/rebalance drop the other replicas
    and repoint the file's home pointer at the target. replicate keeps both."""
    targets = [r for r in store_replicas.replicas_for_file(file_row["id"],
                                                           state="active")
               if r["disc_id"] == job["target_disc_id"]]
    if not targets:
        raise RuntimeError("target replica vanished before cleanup")
    target = targets[0]
    for replica in store_replicas.replicas_for_file(file_row["id"]):
        if replica["disc_id"] == job["target_disc_id"]:
            continue
        disc = disc_services.get_disc_or_throw(replica["disc_id"])
        provider = disc_services.provider_for(disc["disc_type"])
        try:
            provider.remove(disc_services.disc_ref_of(disc), replica["remote_file_id"])
        except ProviderError as err:
            if err.status != 404:
                raise
        store_replicas.delete_replica(replica["id"])
        store_discs.bump_disc_used_bytes(disc["id"], -int(replica["size_bytes"] or 0))
    store_files.set_file_primary(file_row["id"], job["target_disc_id"],
                                 target["remote_file_id"])
    store_transfers.set_job_state(job["id"], "done")


_STEPS = {"queued": _do_copy, "copying": _do_copy,
          "verifying": _do_cleanup, "cleanup": _do_cleanup}


def run_once():
    """Drain one job through to a terminal/resumable state; True when a job
    was processed (call again), False when the queue is empty."""
    job = store_transfers.claim_next_job()
    if job is None:
        return False
    if int(job["attempts"] or 0) >= MAX_ATTEMPTS and job["state"] != "queued":
        store_transfers.set_job_state(job["id"], "failed",
                                      last_error="max attempts reached")
        return True
    step = _STEPS.get(job["state"])
    try:
        if step is None:
            store_transfers.set_job_state(job["id"], "failed",
                                          last_error="unknown state %s" % job["state"])
            return True
        file_row = _load_file(job)
        step(job, file_row)
        return True
    except _Stop:
        return True
    except Exception as err:  # noqa: BLE001 — a failed job must not kill the loop
        store_transfers.set_job_state(job["id"], "queued", last_error=str(err))
        return True


def main(argv):
    once = "--once" in argv
    interval = 30
    if "--interval" in argv:
        interval = int(argv[argv.index("--interval") + 1])
    while True:
        try:
            if not run_once():
                if once:
                    return 0
                time.sleep(interval)
        except KeyboardInterrupt:
            return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
