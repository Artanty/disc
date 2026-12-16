"""Shared request parsing — py twin of http.ts helpers."""
from errors import HttpError


def expect_object(body):
    data = body
    if data is None:
        data = {}
    if not isinstance(data, dict):
        raise HttpError(400, "invalid_request", "A JSON object body is required.")
    return data


def required_string(body, field, max_len):
    value = body.get(field)
    if not isinstance(value, str) or not value.strip():
        raise HttpError(400, "invalid_request", "Field '%s' is required." % field)
    value = value.strip()
    if len(value) > max_len:
        raise HttpError(400, "invalid_request",
                        "Field '%s' must be at most %d characters." % (field, max_len))
    return value


def id_param(raw, what):
    try:
        value = int(raw)
        if value <= 0:
            raise ValueError
    except (TypeError, ValueError):
        raise HttpError(400, "invalid_request", "The %s id must be a positive integer." % what)
    return value


def query_int(args, name):
    raw = args.get(name)
    if raw in (None, ""):
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def optional_string(body, field, max_len):
    value = body.get(field)
    if value is None:
        return None
    if not isinstance(value, str):
        raise HttpError(400, "invalid_request", "Field '%s' must be a string." % field)
    value = value.strip()
    if not value:
        return None
    if len(value) > max_len:
        raise HttpError(400, "invalid_request",
                        "Field '%s' must be at most %d characters." % (field, max_len))
    return value
