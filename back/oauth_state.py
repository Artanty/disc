"""Pending /auth/google/start -> callback handshakes. The `state` ties the two
requests together, so a forged callback cannot connect an account to this
service. Single process, in memory — a restart (or Passenger recycle) just
means starting the connect again."""
import os
import time


class OauthStateStore(object):
    def __init__(self, ttl_ms):
        self._pending = {}
        self._ttl_ms = ttl_ms

    def issue(self):
        state = os.urandom(24).hex()
        self._pending[state] = time.time() * 1000 + self._ttl_ms
        self._sweep()
        return state

    def consume(self, state):
        """True exactly once for a live state; expired and replayed are refused."""
        if not isinstance(state, str):
            return False
        until = self._pending.pop(state, None)
        if until is None:
            return False
        return time.time() * 1000 <= until

    def _sweep(self):
        now = time.time() * 1000
        for state in [s for s, until in self._pending.items() if until < now]:
            del self._pending[state]
