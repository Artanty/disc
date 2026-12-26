/* global __DISC_BUILD__ */
// Build-time facts, filled by the Vite configs from the deploy's public safe
// rows (tools/deploy-config.mjs) and injected with `define`. Under the ext
// host's own esbuild build of this source (the source-copy path) the constant
// does not exist — everything falls back to the defaults.
const B = typeof __DISC_BUILD__ !== "undefined" && __DISC_BUILD__ ? __DISC_BUILD__ : {};
// Vite-only built-ins (BASE_URL); a bare `import.meta.env` is undefined elsewhere.
const E = import.meta.env || {};

const strip = (s) => String(s || "").replace(/\/+$/, "");

export const APP_ID = "disc";
export const NAMESPACE = "web";

export const BUILD = Object.freeze({
  /** Where the standalone build is served from ("/disc-web/" on a VDS slot). */
  base: B.base || "/",
  /** Default disc back (PRJ_BACKEND_URL row when the deploy provides one). */
  backendUrl: strip(B.backendUrl) || "https://disc-ror-gdapi.website",
  /** feat host for boot-critical feature rows (FEAT_URL row). */
  featUrl: strip(B.featUrl),
  /** Public URL of this build, when the hosting row declares one. */
  publicUrl: strip(B.publicUrl),
  /** VDS slot name (serf's VDS web branch). */
  slot: B.slot || "",
  /** Deployed tag (serf's TAG_VERSION row); empty in local builds. */
  tag: B.tag || "",
  builtAt: B.builtAt || "",
  /** Vite's base (same as `base` for the standalone build). */
  viteBase: E.BASE_URL || "",
});
