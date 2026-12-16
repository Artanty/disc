"""HTTP helpers — py twin of http.ts (normalizePath, contentDisposition,
query parsing)."""
import re

from errors import HttpError

MAX_PATH_LENGTH = 1024


def normalize_path(raw):
    """Logical folder path of a file: '/a/b'. Leading slash added, trailing
    dropped, '.'/'..' segments rejected — the value is addressable, so it
    must not traverse."""
    if raw in (None, ""):
        return "/"
    if len(raw) > MAX_PATH_LENGTH:
        raise HttpError(400, "invalid_request",
                        "Path is longer than %d characters." % MAX_PATH_LENGTH)
    if "\0" in raw:
        raise HttpError(400, "invalid_request", "Path contains a NUL byte.")
    segments = []
    for part in raw.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            raise HttpError(400, "invalid_request", "Path must not contain '..' segments.")
        segments.append(part)
    return "/" + "/".join(segments)


_NON_ASCII_FALLBACK = re.compile(r"[^\x20-\x7e]|\"|\\")


def _urlencode_rfc6266(text):
    import urllib.parse
    encoded = urllib.parse.quote(text, safe="")
    # quote() leaves '()* unescaped; RFC 5987 wants them escaped
    return encoded.replace("'", "%27").replace("(", "%28").replace(")", "%29") \
                   .replace("*", "%2A")


def content_disposition(disposition, filename):
    """RFC 6266 value: ASCII fallback plus the UTF-8 `filename*` form for
    non-ASCII names."""
    fallback = _NON_ASCII_FALLBACK.sub("_", filename).strip() or "file"
    return "%s; filename=\"%s\"; filename*=UTF-8''%s" % (
        disposition, fallback, _urlencode_rfc6266(filename))


def query_string(args, name):
    raw = args.get(name)
    return raw if isinstance(raw, str) and raw != "" else None


def optional_enum(obj, field, allowed):
    value = obj.get(field)
    if value is None:
        return None
    if value not in allowed:
        raise HttpError(400, "invalid_request",
                        "Field '%s' must be one of: %s." % (field, ", ".join(allowed)))
    return value
