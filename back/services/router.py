"""StorageRouter — the one component upload/download paths talk to. It picks
a disc for new bytes (candidates + placement policy) and resolves a readable
provider for a stored file (replica chain once file_replicas exists). The
router knows discs and policies; it never speaks provider wire formats."""
import config
import db
from errors import HttpError
from services import placement as placement_mod
from providers import registry


def _active_policy():
    name = (config.ENV.get("PRJ_DISC_PLACEMENT_POLICY")
            or config.ENV.get("DISC_PLACEMENT_POLICY") or "priority_free").strip()
    return placement_mod.policy_by_name(name)


def candidates(disc_types, size_bytes):
    """Active discs with room, ranked: priority DESC, most free, oldest id.
    Region comes from the provider's capabilities (none -> stays absent)."""
    if not disc_types:
        return []
    placeholders = ",".join(["%s"] * len(disc_types))
    rows = db.query(
        "SELECT * FROM discs "
        "WHERE status = 'active' AND disc_type IN (" + placeholders + ") "
        "AND (quota_total_bytes IS NULL OR quota_total_bytes - quota_used_bytes >= %s) "
        "ORDER BY priority DESC, (quota_total_bytes - quota_used_bytes) DESC, id ASC",
        tuple(disc_types) + (size_bytes,))
    out = []
    for row in rows:
        try:
            provider = registry.provider_for(row["disc_type"])
            caps = provider.capabilities()
        except HttpError:
            continue  # unregistered type — the disc can't take uploads
        if not provider.is_configured():
            continue  # provider registered but its env rows are missing
        if caps is not None and not caps.fits(size_bytes):
            continue
        if caps is not None:
            row = dict(row)
            row["_region"] = caps.region
        out.append(row)
    return out


class StorageRouter(object):
    def __init__(self, policy=None):
        self.policy = policy  # None = resolve per call from env (tests pin one)

    def pick_for_upload(self, size_bytes, prefer_disc_id=None, exclude_disc_ids=()):
        """The disc new bytes go to. An explicit prefer_disc_id short-circuits
        the policy (the caller already chose)."""
        if prefer_disc_id is not None:
            from services import discs as disc_services
            return disc_services.get_disc_or_throw(prefer_disc_id)
        rows = candidates(registry.disc_types(), size_bytes)
        policy = self.policy or _active_policy()
        return policy.select(rows, placement_mod.PlacementContext(
            size_bytes=size_bytes, exclude_disc_ids=exclude_disc_ids))

    def resolve_readers(self, file_row, exclude_disc_ids=()):
        """Ordered (disc_row, provider, disc_ref, remote_file_id) candidates
        for reading a file: active replicas by disc priority first, then the
        file's primary pointer as the pre-replica fallback."""
        from services import discs as disc_services
        import store_replicas
        out = []
        excluded = set(exclude_disc_ids or ())
        for replica in store_replicas.replicas_for_file(file_row["id"], state="active"):
            if replica["disc_id"] in excluded or replica["disc_status"] == "disabled":
                continue
            try:
                disc = disc_services.get_disc_or_throw(replica["disc_id"])
                provider = disc_services.provider_for(disc["disc_type"])
                out.append((disc, provider, disc_services.disc_ref_of(disc),
                            replica["remote_file_id"]))
            except Exception:  # noqa: BLE001 — unreadable replica, try the next
                continue
        if file_row["disc_id"] not in excluded \
                and file_row["disc_id"] not in [t[0]["id"] for t in out]:
            disc = disc_services.get_disc_or_throw(file_row["disc_id"])
            provider = disc_services.provider_for(disc["disc_type"])
            out.append((disc, provider, disc_services.disc_ref_of(disc),
                        file_row["remote_file_id"]))
        return out


router = StorageRouter()
