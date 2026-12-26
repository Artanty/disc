// Where the app is: { path, query } in an external store.
//
// standalone: the location hash owns the URL ("#/files?discId=3") — the app is
// served from one index.html under its slot (/disc-web/), so a path router
// would need the server to rewrite every deep link; the hash needs nothing and
// deep links, back/forward and reload all work as expected.
// remote:     the ext host owns the URL — navigation lives in memory here.
import { useSyncExternalStore } from "../react.js";
import { REMOTE, getMode } from "../runtime.js";
import { parseLocation, stringifyQuery, toHref } from "../core/router.js";

let current = { path: "/", query: {} };
const listeners = new Set();
const stack = []; // memory history of the remote mode
let started = false;

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The current route — the store's snapshot, readable outside React too. */
export function getRoute() {
  return current;
}

function sameRoute(a, b) {
  return a.path === b.path && stringifyQuery(a.query) === stringifyQuery(b.query);
}

function syncFromLocation() {
  const next = parseLocation(window.location.hash);
  if (!sameRoute(next, current)) {
    current = next;
    emit();
  }
}

/** Bind to the hash (standalone). Called once from the standalone entry. */
export function startRouter() {
  if (started) return;
  started = true;
  if (getMode() !== REMOTE && typeof window !== "undefined") {
    window.addEventListener("hashchange", syncFromLocation);
    syncFromLocation();
  }
}

/** One target out of a path string, a "{path, query}" object, plus overrides. */
function resolveTarget(to, query, { merge } = {}) {
  const parsed = typeof to === "object" && to !== null ? to : parseLocation(String(to ?? "/"));
  // merge: the current route's query is the base; else only what the call carries
  const base = merge ? current.query : {};
  return {
    path: parsed.path || "/",
    query: { ...base, ...(parsed.query || {}), ...(query && typeof query === "object" ? query : {}) },
  };
}

/**
 * navigate("/files") · navigate("/files", { offset: 40 }, { merge: true }) ·
 * navigate({ path: "/files", query: { discId: 3 } }).
 * merge: keep the current query and apply the given keys on top; a key set to
 * undefined is removed. replace: no history entry (standalone) / no stack entry.
 */
export function navigate(to, query, { merge = false, replace = false } = {}) {
  let target = resolveTarget(to, query, { merge });
  // like a URL would: no null/undefined keys, and every value a string
  target = {
    path: target.path,
    query: Object.fromEntries(
      Object.entries(target.query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)]),
    ),
  };
  const memory = getMode() === REMOTE || typeof window === "undefined";
  if (memory) {
    if (!replace && !sameRoute(target, current)) stack.push(current);
    current = target;
    emit();
    return;
  }
  const href = "#" + toHref(target.path, target.query);
  current = target;
  emit();
  // location.hash = … fires hashchange (which then sees no difference);
  // replaceState changes the URL without an event.
  if (replace) {
    if (window.location.hash !== href) window.history.replaceState(null, "", href);
  } else if (window.location.hash !== href) {
    window.location.hash = href.slice(1);
  }
}

/** Change query keys of the CURRENT route, keeping everything else. */
export function setQuery(patch, opts = {}) {
  navigate(current.path, patch, { merge: true, ...opts });
}

/** Back within the app: the memory stack in remote mode, browser history otherwise. */
export function back(fallback = "/") {
  if (getMode() === REMOTE || typeof window === "undefined") {
    current = stack.pop() || parseLocation(fallback);
    emit();
    return;
  }
  // a deep link opened in a fresh tab has nothing behind it: fall back inside the app
  if (window.history.length > 1) window.history.back();
  else navigate(fallback, undefined, { replace: true });
}

export function backTarget() {
  return stack[stack.length - 1] || null;
}

export function getRoutePath() {
  return current.path;
}

export function useRoute() {
  return useSyncExternalStore(subscribe, getRoute, getRoute);
}
