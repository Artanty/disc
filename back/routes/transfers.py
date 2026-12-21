"""Transfer admin routes — queue/inspect the saga jobs the worker drains.
Own auth like the other admin routes (X-Admin-Token; the gate also lists
/transfers in _ADMIN_PREFIXES). `POST /transfers/tick` runs one job inline so
cron setups without CLI access still drain the queue."""
import flask

import config
import store_files
import store_replicas
import store_transfers
from auth import require_admin
from errors import HttpError
from routes.http_helpers import query_int
from services import files as file_services
from services import discs as disc_services


def _file_or_throw(public_id):
    return file_services.get_file_or_throw(public_id)


def _queue(file_row, target_disc_id, kind):
    disc = disc_services.get_disc_or_throw(target_disc_id)
    existing = store_replicas.active_replica_disc_ids(file_row["id"])
    if disc["id"] in existing:
        raise HttpError(409, "replica_exists",
                        "Disc #%d already holds an active copy of this file." % disc["id"])
    job_id = store_transfers.insert_job(file_row["id"], disc["id"], kind)
    row = store_transfers.get_job(job_id)
    return flask.jsonify({"job": store_transfers.job_json(row)}), 201


def register(app):
    @app.post("/files/<public_id>/replicate", endpoint="file_replicate")
    def file_replicate(public_id):
        require_admin()
        body = flask.request.get_json(silent=True) or {}
        try:
            target = int(body.get("discId"))
        except (TypeError, ValueError):
            raise HttpError(400, "invalid_request", "Body discId must be an integer.")
        return _queue(_file_or_throw(public_id), target, "replicate")

    @app.post("/files/<public_id>/move", endpoint="file_move")
    def file_move(public_id):
        require_admin()
        body = flask.request.get_json(silent=True) or {}
        try:
            target = int(body.get("discId"))
        except (TypeError, ValueError):
            raise HttpError(400, "invalid_request", "Body discId must be an integer.")
        return _queue(_file_or_throw(public_id), target, "move")

    @app.post("/discs/<int:disc_id>/drain", endpoint="disc_drain")
    def disc_drain(disc_id):
        """Provider retirement: queue a rebalance (move) of every live file on
        this disc to other discs. Target per file = router's pick excluding
        this disc."""
        require_admin()
        disc_services.get_disc_or_throw(disc_id)
        from services import router as router_mod
        rows, _ = store_files.list_files({"status": "all", "discId": disc_id,
                                          "limit": 10000, "offset": 0})
        queued = 0
        blocked = 0
        for file_row in rows:
            if file_row["status"] == "deleted":
                continue
            target = router_mod.router.pick_for_upload(
                int(file_row["size_bytes"] or 0),
                exclude_disc_ids=[disc_id])
            if not target:
                blocked += 1
                continue
            store_transfers.insert_job(file_row["id"], target["id"], "rebalance")
            queued += 1
        return flask.jsonify({"queued": queued, "blocked": blocked})

    @app.get("/transfers", endpoint="transfers_list")
    def transfers_list():
        require_admin()
        limit = query_int(flask.request.args, "limit") or 50
        state = flask.request.args.get("state") or None
        rows = store_transfers.list_jobs(limit=limit, state=state)
        return flask.jsonify({
            "jobs": [store_transfers.job_json(r) for r in rows],
            "limit": limit,
        })

    @app.post("/transfers/tick", endpoint="transfers_tick")
    def transfers_tick():
        """Run one job now (cron: `curl -X POST -H 'X-Admin-Token: ...'`)."""
        require_admin()
        import worker
        processed = worker.run_once()
        return flask.jsonify({"processed": bool(processed)})

    @app.get("/files/<public_id>/replicas", endpoint="file_replicas")
    def file_replicas(public_id):
        require_admin()
        file_row = _file_or_throw(public_id)
        rows = store_replicas.replicas_for_file(file_row["id"])
        return flask.jsonify({"replicas": [store_replicas.replica_json(r)
                                           for r in rows]})
