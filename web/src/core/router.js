// URL parsing/building for the router — pure functions, node-testable.

/** Query values are strings; a key repeated in the URL becomes an array. */
export function parseQuery(search) {
  const query = {};
  const s = String(search || "").replace(/^[?#]/, "");
  if (!s) return query;
  for (const pair of s.split("&")) {
    if (!pair) continue;
    const eq = pair.indexOf("=");
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const rawVal = eq === -1 ? "" : pair.slice(eq + 1);
    let key = rawKey;
    let val = rawVal;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      val = decodeURIComponent(rawVal.replace(/\+/g, " "));
    } catch {
      /* keep the raw pieces for a malformed escape */
    }
    if (key in query) {
      query[key] = Array.isArray(query[key]) ? [...query[key], val] : [query[key], val];
    } else {
      query[key] = val;
    }
  }
  return query;
}

/** Empty, null and undefined values are dropped — "no filter" and "filter=" are the same URL. */
export function stringifyQuery(query) {
  const parts = [];
  for (const [key, value] of Object.entries(query || {})) {
    const values = Array.isArray(value) ? value : [value];
    for (const v of values) {
      if (v === undefined || v === null || v === "") continue;
      parts.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
    }
  }
  return parts.length ? "?" + parts.join("&") : "";
}

export function normalizePath(path) {
  const trimmed = String(path || "/").replace(/\/+$/, "");
  if (trimmed === "") return "/";
  return trimmed.startsWith("/") ? trimmed : "/" + trimmed;
}

/** "#/files?discId=1", "/files?discId=1" → { path: "/files", query: { discId: "1" } } */
export function parseLocation(href) {
  let s = String(href || "");
  if (s.startsWith("#")) s = s.slice(1);
  if (!s.startsWith("/")) s = "/" + s;
  const q = s.indexOf("?");
  return {
    path: normalizePath(q === -1 ? s : s.slice(0, q)),
    query: parseQuery(q === -1 ? "" : s.slice(q + 1)),
  };
}

export function toHref(path, query) {
  return normalizePath(path) + stringifyQuery(query);
}

/** Logical folder of a file: "/photos/2024" → "/photos"; "/photos" → "/". */
export function parentPath(path) {
  const p = normalizePath(path);
  if (p === "/") return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

/** Query-int-ish values from the URL as a number, or the fallback. */
export function queryInt(query, key, fallback) {
  const raw = query?.[key];
  const n = Array.isArray(raw) ? Number(raw[0]) : Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

/** Number out of a string, clamped to [min, max]; anything else is `fallback`. */
export function intOr(value, fallback, min = -Infinity, max = Infinity) {
  const n = typeof value === "number" ? value : parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
