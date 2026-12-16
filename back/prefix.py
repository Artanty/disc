"""HST_API_PREFIX middleware — the noy pattern. On VH it's a no-op (.htaccess
already strips the prefix); active behind a path-based proxy (VDS nginx,
local tests) and 404s anything outside the prefix.
"""
import json
import os


class PrefixMiddleware(object):
    def __init__(self, wsgi_app, prefix):
        self.wsgi_app = wsgi_app
        self.prefix = prefix

    def __call__(self, environ, start_response):
        path = environ.get("PATH_INFO", "")
        prefix = self.prefix
        if path == prefix or path.startswith(prefix + "/"):
            environ["SCRIPT_NAME"] += prefix
            environ["PATH_INFO"] = path[len(prefix):] or "/"
            return self.wsgi_app(environ, start_response)
        body = json.dumps({"error": "not_found",
                           "message": "This API lives under " + prefix}).encode("utf-8")
        start_response("404 NOT FOUND", [
            ("Content-Type", "application/json"),
            ("Content-Length", str(len(body))),
            ("Access-Control-Allow-Origin", "*"),
        ])
        return [body]


def _normalize(raw):
    p = (raw or "").strip().rstrip("/")
    if not p:
        return ""
    return p if p.startswith("/") else "/" + p


PREFIX = _normalize(os.environ.get("HST_API_PREFIX", ""))
