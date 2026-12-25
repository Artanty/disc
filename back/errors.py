"""HTTP error contract — mirrors back-nodejs/src/errors.ts.

{error: code, message} JSON; provider/db classification identical to the
Node backend so API consumers see the same codes.
"""
import sys

import flask


class HttpError(Exception):
    def __init__(self, status, code, message, details=None):
        super(HttpError, self).__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.details = details


class ConfigError(Exception):
    pass


DB_UNAVAILABLE_CODES = frozenset([
    "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EPIPE",
    "PROTOCOL_CONNECTION_LOST", "ER_ACCESS_DENIED_ERROR",
    "ER_DBACCESS_DENIED_ERROR", "ER_HOST_NOT_PRIVILEGED",
    "ER_TOO_MANY_USER_CONNECTIONS",
])


def db_failure(err):
    """What a MySQL error means to an API caller: nothing they sent was wrong."""
    code = getattr(err, "args", [None])[0]
    # pymysql raises OperationalError(code, message)
    if isinstance(code, int):
        if code == 1146:  # ER_NO_SUCH_TABLE
            return "database_not_migrated"
        if code == 1044 or code == 1045 or code == 1130:  # access denied / host / conns
            return "database_unavailable"
        if code in (2003, 2006, 2013):  # connection errors (pymysql client codes)
            return "database_unavailable"
        return None
    name = str(code)
    if name in ("ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND"):
        return "database_unavailable"
    return None


def register_error_handler(app):
    @app.errorhandler(HttpError)
    def http_error(err):
        body = {"error": err.code, "message": err.message}
        if err.details is not None:
            body["details"] = err.details
        return flask.jsonify(body), err.status

    @app.errorhandler(404)
    def not_found(_err):
        return flask.jsonify({"error": "not_found", "message": "Unknown route."}), 404

    @app.errorhandler(405)
    def method_not_allowed(_err):
        return flask.jsonify({"error": "method_not_allowed", "message": "Method not allowed."}), 405

    @app.errorhandler(Exception)
    def unhandled(err):
        failure = db_failure(err)
        if failure == "database_not_migrated":
            return flask.jsonify({
                "error": failure,
                "message": "Database tables are missing — run migrations.",
            }), 503
        if failure == "database_unavailable":
            print("[disc] database unavailable", err, file=sys.stderr)
            code = getattr(err, "args", [None])[0]
            hint = ""
            if code in (1045, 1130):
                hint = " Allow this host IP for the MySQL user."
            return flask.jsonify({
                "error": failure,
                "message": "Database is unavailable." + hint,
            }), 503
        import werkzeug.exceptions as wexc
        if isinstance(err, wexc.RequestEntityTooLarge):
            return flask.jsonify({
                "error": "payload_too_large",
                "message": "File exceeds the upload size limit.",
            }), 413
        if isinstance(err, wexc.BadRequest) and "parse" in str(err).lower():
            return flask.jsonify({
                "error": "invalid_json",
                "message": "Request body is not valid JSON.",
            }), 400
        print("[disc] unhandled error", repr(err), file=sys.stderr)
        # VH stderr is panel-only; surface the class + short text so prod
        # crashes are diagnosable from the response (no args/secrets)
        return flask.jsonify({"error": "internal_error", "message": "Internal server error.",
                              "details": {"exception": type(err).__name__,
                                          "text": str(err)[:200]}}), 500
