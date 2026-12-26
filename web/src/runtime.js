// How THIS instance is running: on its own origin, or mounted by the ext host.
import { BUILD } from "./config.js";

export const STANDALONE = "standalone";
export const REMOTE = "remote";

let mode = STANDALONE;

export function setMode(next) {
  mode = next === REMOTE ? REMOTE : STANDALONE;
}
export function getMode() {
  return mode;
}
export function isRemote() {
  return mode === REMOTE;
}

/**
 * Directory this build is served from, as an absolute URL.
 *  standalone: the deploy base ("/disc-web/" on a VDS slot, "/" elsewhere)
 *  remote:     derived from the entry module itself — the host loads
 *              <base>/remote/index.js from ANOTHER origin, so <base>/ is "../"
 */
export function assetBase() {
  if (mode === REMOTE) {
    try {
      // resolved by the browser from this module's own URL
      return new URL(/* @vite-ignore */ "../", import.meta.url).href;
    } catch {
      /* fall through to the document-relative base */
    }
  }
  return new URL(BUILD.viteBase || BUILD.base || "/", document.baseURI).href;
}

/** URL of a file shipped next to this build (feat.json, version.json, …). */
export function assetUrl(rel) {
  return assetBase() + String(rel).replace(/^\/+/, "");
}
