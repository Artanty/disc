"""CLI: python scripts/migrate.py [--status]"""
import os
import sys

_here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, _here)

from dotenv import load_dotenv  # noqa: E402

# explicit path — Passenger/CLI launches never chdir into the slot (seer gotcha)
load_dotenv(os.path.join(_here, ".env"))

import migrate  # noqa: E402


def main():
    if "--status" in sys.argv:
        for row in migrate.migration_status():
            at = row["applied_at"]
            print("%s  %s" % ("applied " if at else "pending  ", row["version"]))
        return
    applied = migrate.apply_migrations()
    if applied:
        print("applied:", ", ".join(applied))
    else:
        print("up to date")


if __name__ == "__main__":
    main()
