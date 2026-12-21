"""StorageProvider interface + DiscRef (py twin of providers/types.ts).

Implementations raise ProviderError; they never touch the database and never
see HTTP. `creds` is the opened JSON (kind: oauth2 -> refreshToken;
service_account -> clientEmail/privateKey).
"""


class DiscRef(object):
    def __init__(self, id, disc_type, auth_type, creds, root_folder_id):
        self.id = id
        self.disc_type = disc_type
        self.auth_type = auth_type
        self.creds = creds
        self.root_folder_id = root_folder_id
        # optional: providers whose OAuth rotates the refresh token (Yandex)
        # call this with the NEW refresh token; the services layer wires it to
        # a sealed DB update. Providers never touch the database themselves.
        self.on_refresh_rotated = None


class InspectResult(object):
    def __init__(self, acc_email, quota_total_bytes, quota_used_bytes):
        self.acc_email = acc_email
        self.quota_total_bytes = quota_total_bytes
        self.quota_used_bytes = quota_used_bytes


class UploadInput(object):
    def __init__(self, folder_id, filename, mime_type, body, size_bytes):
        self.folder_id = folder_id
        self.filename = filename
        self.mime_type = mime_type
        self.body = body        # file-like object
        self.size_bytes = size_bytes


class UploadResult(object):
    def __init__(self, remote_file_id, size_bytes, mime_type):
        self.remote_file_id = remote_file_id
        self.size_bytes = size_bytes
        self.mime_type = mime_type


class OpenedFile(object):
    def __init__(self, stream, size_bytes, mime_type, filename):
        self.stream = stream    # requests.Response with stream=True (iter_content)
        self.size_bytes = size_bytes
        self.mime_type = mime_type
        self.filename = filename


class StorageProvider(object):
    """One storage backend (Google Drive, later yandex/dropbox/s3)."""

    def capabilities(self):
        from providers.capabilities import DEFAULT
        return DEFAULT

    def is_configured(self):
        """False when required env rows are missing (e.g. Yandex without
        PRJ_YANDEX_CLIENT_ID) — the router then skips this provider's discs."""
        return True

    def inspect(self, disc):
        raise NotImplementedError

    def ensure_folder(self, disc, name):
        raise NotImplementedError

    def upload(self, disc, upload_input):
        raise NotImplementedError

    def open_read(self, disc, remote_file_id):
        raise NotImplementedError

    def remove(self, disc, remote_file_id):
        raise NotImplementedError

    def disconnect(self, disc):
        pass
