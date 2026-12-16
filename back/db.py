"""pymysql access — mirrors back-nodejs/src/db.ts session contract.

Per-connection: sql_mode STRICT_TRANS_TABLES + UTC (DATETIMEs hold UTC);
DictCursor; ping-reconnect on reuse (seer pattern); connect retry x3 for the
Timeweb intermittent connect stalls (vanishes on VH-localhost, kept anyway).
DATETIMEs come back as plain strings; iso_utc() converts at the JSON edge.
"""
import threading
import time

import pymysql
from pymysql.cursors import DictCursor

import config

SESSION_INIT_SQL = (
    "SET SESSION sql_mode = 'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION', "
    "time_zone = '+00:00'"
)

_conn = None
_lock = threading.Lock()
# VH Apache serves each request on a thread from a pool; requests serialize on
# the lock. The Node backend used a pool of 10; a VH slot app is single-user
# scale, so one shared guarded connection (seer pattern) is enough.


def connect(retries=3):
    last = None
    for _ in range(retries):
        try:
            return pymysql.connect(
                host=config.DB_HOST,
                port=config.DB_PORT,
                database=config.DB_DATABASE,
                user=config.DB_USERNAME,
                password=config.DB_PASSWORD,
                charset="utf8mb4",
                autocommit=True,
                cursorclass=DictCursor,
                connect_timeout=10,
            )
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.3)
    raise last


def _session(conn):
    """Pin the session the same way the Node backend does, on every checkout."""
    with conn.cursor() as cur:
        cur.execute(SESSION_INIT_SQL)


def _get():
    global _conn
    with _lock:
        if _conn is None:
            _conn = connect()
            _session(_conn)
        else:
            try:
                _conn.ping(reconnect=True)
            except Exception:  # noqa: BLE001
                _conn = connect()
                _session(_conn)
        return _conn


def query(sql, args=None):
    """SELECT -> list of dicts (DATETIMEs as raw strings)."""
    conn = _get()
    with _lock:
        with conn.cursor() as cur:
            cur.execute(sql, args or ())
            return cur.fetchall()


def execute(sql, args=None):
    """INSERT/UPDATE/DELETE -> (affected_rows, lastrowid)."""
    conn = _get()
    with _lock:
        with conn.cursor() as cur:
            cur.execute(sql, args or ())
            return cur.rowcount, cur.lastrowid


def begin():
    conn = _get()
    with _lock:
        conn.begin()


def commit():
    with _lock:
        _conn.commit()


def rollback():
    with _lock:
        if _conn is not None:
            _conn.rollback()


def iso_utc(raw):
    """'2026-12-14 20:02:00' (UTC, DATETIME string) -> '2026-12-14T20:02:00Z'."""
    if not raw:
        return None
    if isinstance(raw, str):
        return raw.replace(" ", "T") + "Z"
    # pymysql may hand back datetime objects when the type isn't annotated
    return raw.strftime("%Y-%m-%dT%H:%M:%SZ")
