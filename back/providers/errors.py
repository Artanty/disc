"""ProviderError — a provider refused or failed. Mirrors
back-nodejs/src/providers/errors.ts: HTTP status/code for the API answer,
plus the disc status the failure implies (None = keep the current one)."""
from errors import HttpError


class ProviderError(HttpError):
    def __init__(self, status, code, message, disc_status=None, details=None):
        super(ProviderError, self).__init__(status, code, message, details)
        self.disc_status = disc_status
