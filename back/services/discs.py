"""Disc services — py twin of services/discs.ts."""
import db
import store_discs
from errors import HttpError
from providers.errors import ProviderError
from providers import registry


def provider_for(disc_type):
    try:
        return registry.provider_for(disc_type)
    except HttpError as err:
        raise HttpError(502, err.code, err.message)


def disc_ref_of(row):
    try:
        return registry_provider_ref(row)
    except HttpError:
        raise
    except Exception as err:  # noqa: BLE001
        raise HttpError(500, "creds_unreadable", "%s (disc #%d)" % (err, row["id"]))


def registry_provider_ref(row):
    from providers.types import DiscRef
    disc_ref = DiscRef(row["id"], row["disc_type"], row["auth_type"],
                       store_discs.decrypt_creds(row), row["root_folder_id"])

    def _persist_rotated_refresh(new_refresh_token):
        """Yandex rotates refresh tokens — seal the replacement immediately or
        the disc's creds die with the process."""
        if row["auth_type"] != "oauth2":
            return
        store_discs.update_disc(row["id"], {
            "creds": {"kind": "oauth2", "refreshToken": new_refresh_token}})

    if row["disc_type"] in ("yandex", "mailru"):
        disc_ref.on_refresh_rotated = _persist_rotated_refresh
    return disc_ref


def get_disc_or_throw(id):
    row = store_discs.get_disc(id)
    if not row:
        raise HttpError(404, "disc_not_found", "Disc #%d does not exist." % id)
    return row


def note_provider_failure(disc_id, err):
    if not isinstance(err, ProviderError):
        return
    store_discs.set_disc_health(disc_id, status=err.disc_status, last_error=err.message)


def sync_disc(row):
    """Ask the provider who the account is and how much room it has, and store
    the answer. Never raises for provider trouble — the disc comes back with
    the status it earned."""
    import config
    try:
        provider = provider_for(row["disc_type"])
        disc = disc_ref_of(row)
    except HttpError as err:
        store_discs.set_disc_health(row["id"],
                                    status="disabled" if err.code == "unknown_disc_type" else "auth_error",
                                    last_error=err.message, synced=True)
        return store_discs.get_disc(row["id"]) or row

    try:
        info = provider.inspect(disc)
        if not row["root_folder_id"] and row["auth_type"] == "oauth2":
            folder_name = config.YANDEX_ROOT_FOLDER_NAME if row["disc_type"] == "yandex" \
                else config.GOOGLE_ROOT_FOLDER_NAME
            disc.root_folder_id = provider.ensure_folder(disc, folder_name)
        keep_status = "CASE WHEN status = 'disabled' THEN 'disabled' ELSE 'active' END"
        set_quota = ("quota_total_bytes = %s, quota_used_bytes = COALESCE(%s, quota_used_bytes), "
                     "root_folder_id = %s, last_error = NULL, last_synced_at = NOW()")
        values = [info.quota_total_bytes, info.quota_used_bytes, disc.root_folder_id]
        try:
            # the email the provider reports wins — unless another disc of this type already has it
            db.execute("UPDATE discs SET acc_email = %s, " + set_quota +
                       ", status = " + keep_status + " WHERE id = %s",
                       tuple([info.acc_email] + values + [row["id"]]))
        except Exception as err:  # noqa: BLE001
            if _is_dup_entry(err):
                db.execute("UPDATE discs SET " + set_quota +
                           ", status = " + keep_status + " WHERE id = %s",
                           tuple(values + [row["id"]]))
            else:
                raise
        return store_discs.get_disc(row["id"]) or row
    except ProviderError as err:
        store_discs.set_disc_health(row["id"], status=err.disc_status,
                                    last_error=err.message, synced=True)
        return store_discs.get_disc(row["id"]) or row
    except HttpError as err:
        store_discs.set_disc_health(row["id"], status=err.disc_status if hasattr(err, "disc_status") else None,
                                    last_error=err.message, synced=True)
        return store_discs.get_disc(row["id"]) or row
    except Exception as err:  # noqa: BLE001
        failure = ProviderError(502, "storage_provider_error", str(err), None)
        store_discs.set_disc_health(row["id"], status=failure.disc_status,
                                    last_error=failure.message, synced=True)
        return store_discs.get_disc(row["id"]) or row


def _is_dup_entry(err):
    code = getattr(err, "args", [None])[0]
    return code == 1062  # ER_DUP_ENTRY


def disc_json(row, api_prefix):
    total = row["quota_total_bytes"]
    used = row["quota_used_bytes"]
    free = None if total is None else max(0, total - (used or 0))
    return {
        "id": row["id"],
        "name": row["name"],
        "accEmail": row["acc_email"],
        "accPassSet": row["acc_pass_enc"] is not None,
        "discType": row["disc_type"],
        "authType": row["auth_type"],
        "rootFolderId": row["root_folder_id"],
        "avatarId": row["avatar_id"],
        "avatarUrl": (api_prefix + "/files/" + row["avatar_id"] + "/download?inline=1")
                     if row["avatar_id"] else None,
        "quota": {"totalBytes": total, "usedBytes": used, "freeBytes": free},
        "priority": row["priority"],
        "status": row["status"],
        "lastError": row["last_error"],
        "lastSyncedAt": db.iso_utc(row["last_synced_at"]),
        "createdAt": db.iso_utc(row["created_at"]),
        "updatedAt": db.iso_utc(row["updated_at"]),
    }
