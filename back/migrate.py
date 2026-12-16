"""SQL migrations in back/migrations, applied in file-name order and
remembered in schema_migrations — py twin of migrate.ts. Each file runs once
as a whole (MySQL DDL commits implicitly); the files are idempotent on
purpose. One runner at a time via GET_LOCK — a deploy job and a boot may race.
"""
import os
import re

import pymysql

import config

MIGRATIONS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "migrations")
LOCK_NAME = "disc_migrate"
FILE_RE = re.compile(r"^\d+_[a-z0-9-]+\.sql$")


def _connect():
    conn = pymysql.connect(
        host=config.DB_HOST, port=config.DB_PORT, database=config.DB_DATABASE,
        user=config.DB_USERNAME, password=config.DB_PASSWORD,
        charset="utf8mb4", autocommit=True,
        connect_timeout=10, client_flag=pymysql.constants.CLIENT.MULTI_STATEMENTS)
    with conn.cursor() as cur:
        cur.execute("SET SESSION sql_mode = "
                    "'STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION', time_zone = '+00:00'")
    return conn


def _ensure_bookkeeping(conn):
    with conn.cursor() as cur:
        cur.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            "version VARCHAR(64) NOT NULL PRIMARY KEY, "
            "applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP"
            ") ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci")


def migration_status():
    config.require_db_rows()
    conn = _connect()
    try:
        _ensure_bookkeeping(conn)
        files = sorted(f for f in os.listdir(MIGRATIONS_DIR) if FILE_RE.match(f))
        with conn.cursor() as cur:
            cur.execute("SELECT version, applied_at FROM schema_migrations")
            applied = {row[0]: row[1] for row in cur.fetchall()}
        return [{"version": f, "applied_at": applied.get(f)} for f in files]
    finally:
        conn.close()


def apply_migrations():
    """Apply every pending migration; returns the versions applied."""
    config.require_db_rows()
    conn = _connect()
    try:
        _ensure_bookkeeping(conn)
        files = sorted(f for f in os.listdir(MIGRATIONS_DIR) if FILE_RE.match(f))
        with conn.cursor() as cur:
            cur.execute("SELECT version FROM schema_migrations")
            done = {row[0] for row in cur.fetchall()}
        pending = [f for f in files if f not in done]
        if not pending:
            return []
        with conn.cursor() as cur:
            cur.execute("SELECT GET_LOCK(%s, 30) AS ok", (LOCK_NAME,))
            if list(cur.fetchall()[0])[0] != 1:
                raise RuntimeError("could not acquire MySQL lock %s in 30s" % LOCK_NAME)
        try:
            applied = []
            for version in pending:
                with open(os.path.join(MIGRATIONS_DIR, version), "r",
                          encoding="utf-8") as fh:
                    sql = fh.read()
                with conn.cursor() as cur:
                    cur.execute(sql)
                    cur.execute("INSERT INTO schema_migrations (version) VALUES (%s)",
                                (version,))
                applied.append(version)
            return applied
        finally:
            with conn.cursor() as cur:
                cur.execute("SELECT RELEASE_LOCK(%s)", (LOCK_NAME,))
    finally:
        conn.close()
