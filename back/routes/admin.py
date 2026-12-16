"""Admin route aggregator — mirrors routes/admin.ts. Actual auth happens in
the before_request gate (auth.py); this module exists so app.py reads like
the Node pipeline."""
from routes import api_keys  # noqa: F401
from routes import discs     # noqa: F401
from routes import events    # noqa: F401


def register(app):
    api_keys.register(app)
    discs.register(app)
    events.register(app)
