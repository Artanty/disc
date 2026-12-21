"""Placement policies — which candidate disc an upload (or replica copy)
lands on. A policy is a pure pick over candidate disc rows: it never touches
providers or the network. Selected by name via PRJ_DISC_PLACEMENT_POLICY
(services/router.py holds the table)."""
from errors import HttpError


class PlacementContext(object):
    def __init__(self, size_bytes=0, exclude_disc_ids=(), region=None):
        self.size_bytes = size_bytes
        self.exclude_disc_ids = set(exclude_disc_ids or ())
        self.region = region


def _eligible(rows, ctx):
    return [r for r in rows if r["id"] not in ctx.exclude_disc_ids]


class PriorityFreePolicy(object):
    """Current behavior: candidates arrive pre-ranked (priority DESC, most
    free first) — take the head. The default."""
    name = "priority_free"

    def select(self, rows, ctx):
        eligible = _eligible(rows, ctx)
        return eligible[0] if eligible else None


class RoundRobinPolicy(object):
    """Spread writes evenly across candidates regardless of free space."""
    name = "round_robin"

    def __init__(self):
        self._last = None

    def select(self, rows, ctx):
        eligible = _eligible(rows, ctx)
        if not eligible:
            return None
        ids = [r["id"] for r in eligible]
        start = 0
        if self._last in ids:
            start = (ids.index(self._last) + 1) % len(ids)
        chosen = eligible[start]
        self._last = chosen["id"]
        return chosen


class PreferRegionPolicy(object):
    """Prefer discs whose provider region matches (e.g. 'ru'); fall back to
    any candidate when none match."""
    name = "prefer_region"

    def __init__(self, region):
        self.region = region

    def select(self, rows, ctx):
        eligible = _eligible(rows, ctx)
        if not eligible:
            return None
        region = ctx.region or self.region
        matching = [r for r in eligible if r.get("_region") == region]
        return (matching or eligible)[0]


class SpreadReplicasPolicy(object):
    """Backup copies: avoid any disc already holding a replica of this file
    (exclude_disc_ids carries them); otherwise priority/free order."""
    name = "spread_replicas"

    def select(self, rows, ctx):
        eligible = _eligible(rows, ctx)
        return eligible[0] if eligible else None


def policy_by_name(name, region=None):
    if name == RoundRobinPolicy.name:
        return RoundRobinPolicy()
    if name == PreferRegionPolicy.name:
        return PreferRegionPolicy(region or "ru")
    if name == SpreadReplicasPolicy.name:
        return SpreadReplicasPolicy()
    if name == PriorityFreePolicy.name:
        return PriorityFreePolicy()
    raise HttpError(500, "unknown_placement_policy",
                    "Unknown DISC_PLACEMENT_POLICY '%s'." % name)
