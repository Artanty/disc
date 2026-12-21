"""Provider capability descriptors — what a storage backend can do, so the
router can place files without knowing provider internals."""


class Capabilities(object):
    def __init__(self, max_file_bytes=None, stream_read=True, region="global",
                 cost_tier=1, supports_multipart=False):
        self.max_file_bytes = max_file_bytes  # None = no known per-file cap
        self.stream_read = stream_read         # open_read streams vs spools
        self.region = region                   # 'ru' | 'global' — placement hint
        self.cost_tier = cost_tier             # 1 cheapest, higher = pricier
        self.supports_multipart = supports_multipart

    def fits(self, size_bytes):
        return self.max_file_bytes is None or size_bytes <= self.max_file_bytes


DEFAULT = Capabilities()
