"""File routes — upload/list/get/delete + public download. py twin of
routes/files.ts. Download is reachable without a key for PUBLIC files (the
gate passes /files/<id>/download through; this route re-checks)."""
import os
import sys
import tempfile

import flask

import config
import store_discs
import store_events
import store_files
import store_replicas
from auth import forbid_unless_owner, is_admin_request, g
from errors import HttpError
from http_utils import content_disposition, normalize_path, optional_enum, query_string
from routes.http_helpers import query_int
from services import discs as disc_services
from services import files as file_services
from services import router as router_mod
from providers import registry

DEFAULT_LIMIT = 50
MAX_LIMIT = 200
VISIBILITIES = ("private", "public")
STATUSES = ("uploading", "active", "deleted", "failed", "all")

# Types a browser may render from our origin. SVG is left out on purpose —
# it can carry script.
INLINE_TYPES = (
    ("image/", True, "svg"),   # image/* except svg
    ("audio/", False, None),
    ("video/", False, None),
    ("font/", False, None),
    ("text/plain", True, None),
    ("application/pdf", False, None),
)


def _is_inline_type(mime):
    for prefix, exclude_svg, svg_marker in INLINE_TYPES:
        if mime.startswith(prefix):
            if exclude_svg and svg_marker and mime.startswith("image/svg"):
                return False
            if prefix == "text/plain" and mime != "text/plain":
                return False
            return True
    return False


def _send_stored(file_row):
    """Stream a stored file from a healthy replica straight to the client —
    nothing is written to disk here. Replicas are tried best-first; a failed
    one is marked stale and the next answers."""
    from services import router as router_mod
    failures = []
    for disc, provider, disc_ref, remote_file_id in \
            router_mod.router.resolve_readers(file_row):
        try:
            opened = provider.open_read(disc_ref, remote_file_id)
            mime = opened.mime_type or file_row["mime_type"] or "application/octet-stream"
            inline = (flask.request.args.get("inline") in ("1", "true")) \
                and _is_inline_type(mime)
            size = opened.size_bytes if opened.size_bytes is not None \
                else int(file_row["size_bytes"] or 0)

            headers = {
                "Content-Type": mime,
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": content_disposition(
                    "inline" if inline else "attachment", file_row["filename"]),
                "Cache-Control": "public, max-age=3600"
                                 if file_row["visibility"] == "public" else "private, no-store",
            }
            if size > 0:
                headers["Content-Length"] = str(size)

            resp = flask.Response(_stream_response(opened.stream),
                                  status=200, headers=headers)
            store_events.log_event("download", True, disc_id=disc["id"],
                                   file_id=file_row["id"], message=file_row["filename"])
            return resp
        except Exception as err:  # noqa: BLE001
            failures.append(err)
            disc_services.note_provider_failure(disc["id"], err)
            for replica in store_replicas.replicas_for_file(
                    file_row["id"], state="active"):
                if replica["disc_id"] == disc["id"]:
                    store_replicas.set_replica_state(replica["id"], "stale",
                                                     checked=True)
    raise failures[0] if failures else HttpError(
        404, "file_not_readable", "No readable copy of the file is left.")


class _ResponseReader(object):
    """File-like adapter over a streamed requests response so HashingSink /
    providers can pull bytes straight off the network."""

    def __init__(self, resp, chunk_size=64 * 1024):
        self._chunks = resp.iter_content(chunk_size=chunk_size)
        self._buf = b""
        self.bytes_read = 0

    def read(self, size=-1):
        while size < 0 or len(self._buf) < size:
            try:
                self._buf += next(self._chunks)
            except StopIteration:
                break
        if size < 0:
            out, self._buf = self._buf, b""
        else:
            out, self._buf = self._buf[:size], self._buf[size:]
        self.bytes_read += len(out)
        return out


def _stream_response(stream):
    """Iterate a streamed requests Response in chunks."""
    try:
        for chunk in stream.iter_content(chunk_size=64 * 1024):
            if chunk:
                yield chunk
    finally:
        stream.close()


def register(app):
    # public download sits before the key gate in Node; here the auth gate
    # passes /files/<id>/download through and this handler re-checks.
    @app.get("/files/<public_id>/download", endpoint="files_download")
    def files_download(public_id):
        file_row = file_services.get_file_or_throw(public_id)
        if file_row["visibility"] != "public":
            # private file: the key of the host that stored it, or an admin
            # (Node's requireApiKey -> owner-or-admin, same shape)
            from auth import is_admin_request
            if not is_admin_request(flask.request):
                from auth import require_api_key
                require_api_key()
                forbid_unless_owner(file_row["host"])
        return _send_stored(file_row)

    @app.post("/files", endpoint="files_upload")
    def files_upload():
        # TEMPORARY (auth gate off for verification): refuse anonymous
        # uploads BEFORE looking at the body — key check first, like the gate did.
        api_key = getattr(g(), "apiKey", None)
        if api_key is None and (flask.request.headers.get("X-API-Key") or "").strip():
            from auth import find_active_key
            api_key = find_active_key(
                (flask.request.headers.get("X-API-Key") or "").strip())
        if api_key is None:
            raise HttpError(401, "api_key_required",
                            "Send an API key in the X-API-Key header.")
        if "file" not in flask.request.files:
            raise HttpError(400, "file_required",
                            "Send the file as the multipart field 'file'.")
        uploaded = flask.request.files["file"]
        # size guard mirrors multer's limit
        uploaded.stream.seek(0, 2)
        size = uploaded.stream.tell()
        uploaded.stream.seek(0)
        if size > config.UPLOAD_MAX_BYTES:
            raise HttpError(413, "payload_too_large",
                            "File exceeds the upload size limit.")
        form = flask.request.form
        visibility = optional_enum(form, "visibility", VISIBILITIES) or "private"
        path = normalize_path(form.get("path"))

        chosen_raw = form.get("discId")
        chosen = None
        if chosen_raw:
            try:
                chosen = int(chosen_raw)
                if chosen <= 0:
                    raise ValueError
            except ValueError:
                raise HttpError(400, "invalid_request",
                                "Field discId must be a positive integer.")
        disc = router_mod.router.pick_for_upload(size, prefer_disc_id=chosen)
        if not disc:
            raise HttpError(507, "no_disc_available",
                            "No active storage account has room for this file.")
        disc_id = disc["id"]
        if disc["status"] == "disabled":
            raise HttpError(409, "disc_disabled",
                            "Disc #%d is disabled." % disc["id"])

        provider = registry.provider_for(disc["disc_type"])
        disc_ref = disc_services.disc_ref_of(disc)
        filename = file_services.sanitize_filename(uploaded.filename or "file")
        mime = uploaded.mimetype or "application/octet-stream"

        # werkzeug holds the whole file in memory/temp already; hash while
        # streaming to the provider through the HashingSink
        hasher = file_services.HashingSink(uploaded.stream)
        try:
            from providers.types import UploadInput
            stored = provider.upload(disc_ref, UploadInput(
                folder_id=disc["root_folder_id"],
                filename=filename, mime_type=mime,
                body=hasher, size_bytes=size))
        except Exception as err:  # noqa: BLE001
            disc_services.note_provider_failure(disc_id, err)
            raise

        # ?overwrites=<publicId>: same logical file, new bytes — replace its
        # (disc, remote) slot instead of colliding on uq_files_disc_remote
        overwrites = (flask.request.args.get("overwrites") or "").strip() or None
        existing = None
        if overwrites:
            existing = file_services.get_file_or_throw(overwrites)
            if existing["disc_id"] != disc["id"]:
                raise HttpError(409, "invalid_request",
                                "overwrites must name a file on disc #%d." % disc["id"])
        try:
            row, _overwrote = file_services.absorb_provider_upload(
                disc, stored, filename,
                size=stored.size_bytes if stored.size_bytes is not None else size,
                sha256=hasher.digest_hex(), visibility=visibility,
                host=api_key["host"], existing=existing)
        except HttpError:
            raise
        except Exception:  # noqa: BLE001
            # the provider now holds bytes nobody tracks — take them back
            try:
                provider.remove(disc_ref, stored.remote_file_id)
            except Exception:  # noqa: BLE001
                pass
            raise
        store_events.log_event("upload", True, disc_id=disc["id"], file_id=row["id"],
                               api_key_id=api_key["id"], message=row["filename"])
        return flask.jsonify({"file": file_services.file_json(row, config.API_PREFIX)}), 201

    @app.post("/files/by-url", endpoint="files_upload_by_url")
    def files_upload_by_url():
        """Fetch a URL server-side and store it — how dragged links/images
        reach disc (the browser can't read most cross-origin URLs itself).
        Same contract as the multipart upload, minus the file field."""
        api_key = getattr(g(), "apiKey", None)
        if api_key is None and (flask.request.headers.get("X-API-Key") or "").strip():
            from auth import find_active_key
            api_key = find_active_key(
                (flask.request.headers.get("X-API-Key") or "").strip())
        if api_key is None:
            raise HttpError(401, "api_key_required",
                            "Send an API key in the X-API-Key header.")
        body = flask.request.get_json(silent=True) or {}
        url = (body.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            raise HttpError(400, "invalid_url", "Field url must be an http(s) URL.")
        visibility = body.get("visibility") or "private"
        if visibility not in VISIBILITIES:
            raise HttpError(400, "invalid_request", "Field visibility must be private or public.")
        path = normalize_path(body.get("path"))
        chosen = body.get("discId")
        if chosen is not None and (not isinstance(chosen, int) or chosen <= 0):
            raise HttpError(400, "invalid_request",
                            "Field discId must be a positive integer.")

        import re
        import requests as requests_mod
        try:
            resp = requests_mod.get(url, stream=True, timeout=(10, 30),
                                    headers={"User-Agent": "disc-fetch/1.0"})
            resp.raise_for_status()
        except requests_mod.RequestException as err:
            raise HttpError(502, "fetch_failed", "Could not fetch the URL: %s" % err)

        size = None
        length_hdr = resp.headers.get("Content-Length")
        if length_hdr and length_hdr.isdigit():
            size = int(length_hdr)
            if size > config.UPLOAD_MAX_BYTES:
                raise HttpError(413, "payload_too_large",
                                "File exceeds the upload size limit.")
        mime = (resp.headers.get("Content-Type") or "").split(";")[0].strip() \
            or "application/octet-stream"

        disposition = resp.headers.get("Content-Disposition") or ""
        match = re.search(r"filename\*?=(?:UTF-8''|\"?)([^\";]+)", disposition,
                          flags=re.IGNORECASE)
        if match:
            from urllib.parse import unquote
            filename = unquote(match.group(1).strip('"'))
        else:
            from urllib.parse import urlparse
            parsed = urlparse(url)
            filename = os.path.basename(parsed.path) or parsed.netloc
        filename = file_services.sanitize_filename(filename)

        # dragged images often live at extension-less URLs (.../wikipedia-logo);
        # the fetched Content-Type knows better — graft an extension on so the
        # file is recognized (and previewed) as what it actually is
        if "." not in filename:
            import mimetypes
            ext = mimetypes.guess_extension(mime)
            if ext:
                # guess_extension gives image/jpegs '.jpe' — prefer '.jpg'
                if ext == ".jpe":
                    ext = ".jpg"
                filename = file_services.sanitize_filename(filename + ext)

        # the stream never lands on our disk: router picks a disc for the
        # advertised size (unknown -> 0, the quota check just degrades) and
        # the HashingSink hashes bytes on their way to the provider
        disc = router_mod.router.pick_for_upload(size or 0, prefer_disc_id=chosen)
        if not disc:
            resp.close()
            raise HttpError(507, "no_disc_available",
                            "No active storage account has room for this file.")
        if disc["status"] == "disabled":
            resp.close()
            raise HttpError(409, "disc_disabled",
                            "Disc #%d is disabled." % disc["id"])

        provider = registry.provider_for(disc["disc_type"])
        disc_ref = disc_services.disc_ref_of(disc)
        reader = _ResponseReader(resp)
        hasher = file_services.HashingSink(reader)
        try:
            from providers.types import UploadInput
            stored = provider.upload(disc_ref, UploadInput(
                folder_id=disc["root_folder_id"],
                filename=filename, mime_type=mime,
                body=hasher, size_bytes=size))
        except Exception as err:  # noqa: BLE001
            disc_services.note_provider_failure(disc["id"], err)
            raise
        finally:
            resp.close()

        try:
            row, _overwrote = file_services.absorb_provider_upload(
                disc, stored, filename,
                size=stored.size_bytes if stored.size_bytes is not None
                else (size if size is not None else reader.bytes_read),
                sha256=hasher.digest_hex(), visibility=visibility,
                host=api_key["host"])
        except HttpError:
            raise
        except Exception:  # noqa: BLE001
            try:
                provider.remove(disc_ref, stored.remote_file_id)
            except Exception:  # noqa: BLE001
                pass
            raise
        store_events.log_event("upload", True, disc_id=disc["id"], file_id=row["id"],
                               api_key_id=api_key["id"], message=row["filename"])
        return flask.jsonify({"file": file_services.file_json(row, config.API_PREFIX)}), 201

    @app.get("/files", endpoint="files_list")
    def files_list():
        limit = query_int(flask.request.args, "limit")
        limit = DEFAULT_LIMIT if limit is None else min(max(limit, 1), MAX_LIMIT)
        offset = max(query_int(flask.request.args, "offset") or 0, 0)
        requested_path = query_string(flask.request.args, "path")
        disc_filter = query_int(flask.request.args, "discId")
        # TEMPORARY (auth gate off for verification): with no key context,
        # list across hosts only for an admin, else list PUBLIC files.
        api_key = getattr(g(), "apiKey", None)
        rows, total = store_files.list_files({
            "discId": disc_filter,
            "host": query_string(flask.request.args, "host")
                    if is_admin_request(flask.request)
                    else (api_key["host"] if api_key else None),
            "visibility": "public" if api_key is None
                          else optional_enum(flask.request.args, "visibility", VISIBILITIES),
            "path": None if requested_path is None else normalize_path(requested_path),
            "recursive": flask.request.args.get("recursive") in ("1", "true"),
            "status": optional_enum(flask.request.args, "status", STATUSES),
            "limit": limit,
            "offset": offset,
        })
        return flask.jsonify({
            "files": [file_services.file_json(r, config.API_PREFIX) for r in rows],
            "total": total,
            "limit": limit,
            "offset": offset,
        })

    @app.get("/files/<public_id>", endpoint="files_get")
    def files_get(public_id):
        file_row = file_services.get_file_or_throw(public_id)
        if file_row["visibility"] != "public":
            forbid_unless_owner(file_row["host"])
        return flask.jsonify({"file": file_services.file_json(file_row,
                                                              config.API_PREFIX)})

    @app.delete("/files/<public_id>", endpoint="files_delete")
    def files_delete(public_id):
        file_row = file_services.get_file_or_throw(public_id)
        forbid_unless_owner(file_row["host"])
        # every tracked copy goes: replicas plus the home pointer
        targets = {(r["disc_id"], r["remote_file_id"])
                   for r in store_replicas.replicas_for_file(file_row["id"])}
        targets.add((file_row["disc_id"], file_row["remote_file_id"]))
        for disc_id, remote_file_id in targets:
            disc = disc_services.get_disc_or_throw(disc_id)
            try:
                provider = registry.provider_for(disc["disc_type"])
                provider.remove(disc_services.disc_ref_of(disc), remote_file_id)
            except Exception as err:  # noqa: BLE001
                disc_services.note_provider_failure(disc["id"], err)
                raise
            store_discs.bump_disc_used_bytes(disc_id, -int(file_row["size_bytes"] or 0))
        for replica in store_replicas.replicas_for_file(file_row["id"]):
            store_replicas.delete_replica(replica["id"])
        store_files.soft_delete_file(file_row["id"])
        store_events.log_event("delete", True, disc_id=file_row["disc_id"],
                               file_id=file_row["id"], message=file_row["filename"])
        return flask.jsonify({"deleted": True, "publicId": file_row["public_id"]})
