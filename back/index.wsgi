import logging
import os
import sys

# Apache wsgi-script captures stderr -> hosting log. Configure first so an
# import failure below is actually visible (seer pattern).
logging.basicConfig(
    stream=sys.stderr,
    level=logging.INFO,
    format="[disc] %(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("disc.wsgi")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# A slot-side venv (created by the deploy's pip step — the Timeweb VH host
# python 3.6 has no pip of its own) is picked up here: mod_wsgi runs the
# system python, it just imports from the venv's site-packages.
_venv_sp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "venv")
if os.path.isdir(_venv_sp):
    import glob
    for _sp in sorted(glob.glob(os.path.join(_venv_sp, "lib", "python*", "site-packages"))):
        sys.path.append(_sp)
    log.info("venv site-packages appended: %s", _venv_sp)

try:
    from app import app as application
except Exception:
    # a broken import must land in the hosting log, not disappear
    log.exception("WSGI import FAILED — app will NOT serve")
