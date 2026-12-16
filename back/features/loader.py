"""backend-slots loader feature — named-slot feature mounting (py, v4 semantics).

VENDED from feat `back/features/loader/v4/py/loader.py` — the ONE file this
consumer vendors (know rules #4: features live in feat; everything else arrives
by env config + remote resolution). Re-vendor deliberately; do not edit here.

Contract: back/spec/backend-slots.md (py loader section). WHO fills a slot is
CONFIG (env); WHERE the slot sits is HOST CODE; a feature declares its kind +
defaults. py port of the js-node loader v4 — same config rows, same resolution
order, same silent-fail doctrine:

    FEAT_<ID>_SLOT=<slotName>     # required toggle: which slot fills with <id>
    FEAT_<ID>_VERSION=vN|latest   # optional: version pin; default latest
    FEAT_<ID>_MOUNT=<path|true>   # route slot, optional: path override; true =
                                   #   the feature's own defaultMount (canonical)
    FEAT_<ID>_<SETTING>           # feature settings, passed through verbatim
    FEAT_URL=<feat host>          # remote resolution for not-vendored features

Feature module entries (a py module exposes ONE of these):

    KIND = 'route' + DEFAULT_MOUNT + register(app, settings)
        # the py-native entry: the feature registers its routes itself, so the
        # loader can hand it settings (mount, slot, app_root + FEAT rows) —
        # Flask has no express-style (req, res) handler map to register for it
    KIND = 'route' + DEFAULT_MOUNT + ROUTES = {'GET /': view}
        # static map: Flask views (return (body, status, headers)); paths are
        # RELATIVE to the mount
    attach(app, settings)         # legacy entry (pre-loader features)

Host API (py v1 — route slot + legacy attach only; Flask before_request hooks
make express-style middleware anchors a separate design, no py residents yet):

    from features import loader
    loader.mount_backend_features(app)   # at boot, after the app's own routes

v4 semantics: FEAT_<ID>_VERSION pins the fetched module (default latest); before
mounting, every env the feature's /catalog.json entry marks required must be set
(non-empty), else the feature is skipped with an error naming the rows. Catalog
unreachable -> mount proceeds unvalidated (warning; the module fetch needs the
same host anyway) with the manifest as the latest-version fallback.

PLATFORM RULE: the namespace segment (py) is THIS loader's identity — it always
requests py modules; a js consumer vendors the js-node loader. Never serf or env
knowledge (opts['namespace'] exists for tests only).

Module resolution is LOCAL-FIRST (<vendoredDir>/<id>/<id>.py — a deliberate
version pin); otherwise the module is fetched from the feat host
(<FEAT_URL>/<id>/<version>/py/<id>.py) and imported by exec into a fresh module
(the data:-URL import analog) — nothing is written to the consumer repo.
Failures are logged (stderr) and skipped per feature — a broken feature (or an
unreachable feat host) never breaks the host boot.

app_root: the loader also injects settings['app_root'] = the directory ABOVE its
own vendored location (the consumer app root). Passenger/wsgi hosts do not chdir
into the app dir — features reading consumer files (requirements.txt, ...) must
anchor on app_root, not os.getcwd() (found live on seer@VH 2026-11-30).

py3.6-compatible (Timeweb VH host python) and dependency-free (stdlib only).
"""
import importlib.util
import json
import os
import re
import sys
import types
import urllib.request

SLOT_RE = re.compile(r'^FEAT_([A-Z0-9]+(?:_[A-Z0-9]+)*)_SLOT$')
HTTP_METHODS = ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD')
NAMESPACE = 'py'  # this loader's platform identity (see header)
FETCH_TIMEOUT_S = 10  # feat host is same-DC in prod; cold VH spawns answer in a few s


def _dir_id(id_upper):
    """GET_UPDATES -> get-updates (vendored dir/file name); single-word ids unchanged."""
    return id_upper.lower().replace('_', '-')


def _read_row(env, name):
    raw = (env.get(name) or '').strip()
    return raw or None


def _slot_rows(env):
    """Mounted feature rows [{id, id_upper, slot, mount, version}] in sorted-id order."""
    rows = []
    for key, value in env.items():
        m = SLOT_RE.match(key)
        if m and isinstance(value, str) and value.strip() != '':
            id_upper = m.group(1)
            rows.append({
                'id_upper': id_upper,
                'id': _dir_id(id_upper),
                'slot': value.strip().lower(),
                'mount': _read_row(env, 'FEAT_%s_MOUNT' % id_upper),
                'version': _read_row(env, 'FEAT_%s_VERSION' % id_upper),
            })
    rows.sort(key=lambda r: r['id'])
    return rows


def _collect_settings(env, row):
    settings = {}
    prefix = 'FEAT_%s_' % row['id_upper']
    for key, value in env.items():
        if not key.startswith(prefix) or SLOT_RE.match(key):
            continue
        if key in ('FEAT_%s_MOUNT' % row['id_upper'], 'FEAT_%s_VERSION' % row['id_upper']):
            continue
        settings[key[len(prefix):].lower()] = value
    return settings


def _http_get(url):
    """GET -> text body; raises on any fault (caller decides silent-fail)."""
    with urllib.request.urlopen(url, timeout=FETCH_TIMEOUT_S) as res:  # nosec - fixed https base
        return res.read().decode('utf-8')


def _fetch_catalog(base, fetch):
    """GET <base>/catalog.json -> dict, or None on any fault (mount proceeds unvalidated)."""
    try:
        body = json.loads(fetch(base + '/catalog.json'))
        if not isinstance(body.get('features'), dict):
            return None
        return body
    except Exception:  # noqa: BLE001 - unvalidated mount is the spec's fallback
        return None


def _required_envs(catalog, fid, version):
    entry = ((catalog.get('features') or {}).get(fid) or {}).get('versions', {}).get(version)
    if not entry:
        return []
    return [e['name'] for e in (entry.get('envs') or [])
            if isinstance(e, dict) and e.get('required') is True and e.get('name')]


def _import_local(path, modname):
    spec = importlib.util.spec_from_file_location(modname, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[modname] = mod
    spec.loader.exec_module(mod)
    return mod


def _import_remote(src, modname):
    """exec into a fresh module — the js data:-URL import analog (hyphen names fine)."""
    mod = types.ModuleType(modname)
    mod.__file__ = '<feat:%s>' % modname
    exec(src, mod.__dict__)  # noqa: S102 - the whole point: run the fetched feature
    return mod


def _resolve_module(row, env, vendored_dir, feat_url, catalogs, fetch, namespace):
    """Local vendored file first, else the feat host (catalog-pinned version ->
    py main file <id>.py). Also validates required envs when catalog data is at
    hand. Returns the imported module."""
    base = (feat_url or env.get('FEAT_URL') or '').rstrip('/')
    pinned = row['version'] or 'latest'

    if base:
        if base not in catalogs:
            catalogs[base] = _fetch_catalog(base, fetch)
        catalog = catalogs[base]
        if catalog:
            feature = catalog['features'].get(row['id'])
            if not feature:
                raise RuntimeError("feat host has no feature '%s'" % row['id'])
            if pinned == 'latest':
                pinned = feature.get('latest')
            if not pinned or pinned not in (feature.get('versions') or {}):
                raise RuntimeError("unknown version '%s' for '%s'" % (pinned, row['id']))
            missing = [name for name in _required_envs(catalog, row['id'], pinned)
                       if _read_row(env, name) is None]
            if missing:
                raise RuntimeError('required env rows not set: %s' % ', '.join(missing))
        elif pinned == 'latest':
            sys.stderr.write('[backend-slots] catalog unreachable — skipping env '
                             'validation and version resolution\n')

    local = os.path.join(vendored_dir, row['id'], row['id'] + '.py')
    if os.path.isfile(local):
        return _import_local(local, 'feat_%s' % row['id'].replace('-', '_'))

    if not base:
        raise RuntimeError('no vendored features/%s/%s.py and FEAT_URL is unset'
                           % (row['id'], row['id']))
    if pinned == 'latest':
        # no catalog data — fall back to the manifest for latest (v3 behavior)
        manifest = json.loads(fetch(base + '/manifest.json'))
        pinned = ((manifest.get('features') or {}).get(row['id']) or {}).get('latest')
        if not pinned:
            raise RuntimeError("feat host has no feature '%s'" % row['id'])

    src = fetch('%s/%s/%s/%s/%s.py' % (base, row['id'], pinned, namespace, row['id']))
    return _import_remote(src, 'feat_%s' % row['id'].replace('-', '_'))


def _route_path(row, mod):
    """Explicit override; `true` -> feature DEFAULT_MOUNT; else DEFAULT_MOUNT."""
    if row['mount'] is not None and row['mount'].lower() != 'true':
        return row['mount']
    default = getattr(mod, 'DEFAULT_MOUNT', None)
    if isinstance(default, str) and default.strip() != '':
        return default
    raise RuntimeError('no _MOUNT override and the feature declares no DEFAULT_MOUNT')


def _register_route_map(app, prefix, routes, fid):
    """ROUTES = {'GET /:name': view} at mount /req -> GET /req/:name."""
    if not routes:
        raise RuntimeError('ROUTES map is empty')
    for key, view in routes.items():
        m = re.match(r'^([A-Z]+)\s+(\/.*)$', key)
        if not m or m.group(1) not in HTTP_METHODS or not callable(view):
            raise RuntimeError('bad ROUTES key %r (expected "<METHOD> <relative-path>" '
                               'with a callable view)' % key)
        path = prefix if m.group(2) == '/' else prefix.rstrip('/') + m.group(2)
        app.add_url_rule(path, 'feat_%s_%s' % (fid.replace('-', '_'), m.group(1).lower()),
                         view, methods=[m.group(1)])


def mount_backend_features(app, opts=None):
    """Resolve + register every SLOT-configured feature. Returns the mounted ids.

    opts: {'env': dict (default os.environ), 'vendored_dir': str (default the
    features/ dir beside this file), 'feat_url': str override, 'fetch_impl':
    callable(url)->text (tests), 'namespace': str (tests only)}.
    """
    opts = opts or {}
    env = opts.get('env') or os.environ
    vendored_dir = opts.get('vendored_dir') or os.path.dirname(os.path.abspath(__file__))
    namespace = opts.get('namespace') or NAMESPACE
    fetch = opts.get('fetch_impl') or _http_get
    app_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    catalogs = {}  # base -> catalog-or-None (one catalog fetch per mount)
    mounted = []

    for row in _slot_rows(env):
        try:
            mod = _resolve_module(row, env, vendored_dir, opts.get('feat_url'),
                                  catalogs, fetch, namespace)
            settings = _collect_settings(env, row)
            settings['slot'] = row['slot']
            settings['app_root'] = app_root

            if callable(getattr(mod, 'attach', None)):
                # legacy entry (pre-loader): the feature registers itself
                if row['mount'] is not None:
                    settings['mount'] = row['mount']
                mod.attach(app, settings)
            elif getattr(mod, 'KIND', None) == 'route':
                if row['slot'] != 'route':
                    raise RuntimeError("kind 'route' but SLOT=%s" % row['slot'])
                settings['mount'] = _route_path(row, mod)
                register = getattr(mod, 'register', None)
                if callable(register):
                    register(app, settings)
                elif getattr(mod, 'ROUTES', None):
                    _register_route_map(app, settings['mount'], mod.ROUTES, row['id'])
                else:
                    raise RuntimeError("kind 'route' exports neither register(app, settings) "
                                       'nor a ROUTES map')
            else:
                raise RuntimeError("py loader v1 supports KIND='route' and legacy attach() "
                                   'only (no middleware anchors yet), got KIND=%r'
                                   % getattr(mod, 'KIND', None))
            mounted.append(row['id'])
        except Exception as exc:  # noqa: BLE001 - silent-fail per feature (spec)
            sys.stderr.write("[backend-slots] feature '%s' failed to mount: %s\n"
                             % (row['id'], exc))
    return mounted
