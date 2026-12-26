// The HTTP layer's side of the feature slots: the config for feat http-gate
// (a build/runtime-time global, set BEFORE the gate's bundle loads — the gate
// never fetches config) and `gatedFetch`, the fetch wrapper every disc API
// call goes through.
//
// standalone: a failed request to the disc back means the back may be a cold
// Passenger app. http-gate parks the failed request, asks over the bus for
// `wake-up` (the app-init slot's dormant provider, which polls the back until
// it answers), then replays. global-loading (app-infra) shows its backdrop
// meanwhile — the gate signals it, not us.
// remote:     the ext host owns its own gate and wake target (a different
// backend) — disc traffic goes through plain fetch so it never triggers the
// host's recovery.
import { BUILD } from "../config.js";
import { escapeRegex } from "../core/format.js";
import { isRemote } from "../runtime.js";
import { getSettings } from "../store/settingsStore.js";
import { featGateExpected } from "./featStore.js";

export { featGateExpected };

const BOOT_GATE_WAIT_MS = 1200; // healthy back: about the longest the first request may wait for the gate
const LATE_GATE_WAIT_MS = 15000; // the request failed and the gate is still landing

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/** The config http-gate reads: disc back failures are recoverable, nothing else is. */
export function gateConfigFor(backendUrl) {
  const target = String(backendUrl ?? "").trim().replace(/\/+$/, "");
  const origin = escapeRegex(originOf(target));
  return {
    // ERROR 503 = the sleeping-provider answer where it is readable; NETWORK =
    // preflighted calls dying as transport errors while the edge does not answer
    rules: origin
      ? [
          { on: "ERROR", trigger: 503, url_pattern: origin },
          { on: "NETWORK", url_pattern: origin },
        ]
      : [{ on: "ERROR", trigger: 503 }, { on: "NETWORK" }],
    recovery: { event: "wake-up", payload: { target, mode: "direct", project: "disc" } },
    // the bus default is 5s; a cold start can run minutes — stay above wake-up's own budget
    timeoutMs: 200000,
  };
}

let ours = null;

/**
 * Create or refresh window.FEAT_GATE_CONFIG. In place when it is ours: the
 * gate's adapter keeps the object it saw at script load, and reads
 * rules[].url_pattern and recovery.payload at request time — so a server URL
 * changed in Settings applies to the next request without reloading the page.
 * A config set by someone else (a hosting page) is left alone.
 */
export function installFeatGateConfig() {
  if (isRemote() || typeof window === "undefined") return null;
  const next = gateConfigFor(getSettings().baseUrl);
  if (!ours) {
    if (window.FEAT_GATE_CONFIG) return window.FEAT_GATE_CONFIG;
    ours = next;
    window.FEAT_GATE_CONFIG = ours;
    return ours;
  }
  const rules = ours.rules;
  for (let i = 0; i < rules.length && i < next.rules.length; i++) {
    if (rules[i] && next.rules[i]) rules[i].url_pattern = next.rules[i].url_pattern;
  }
  ours.recovery.payload.target = next.recovery.payload.target;
  return ours;
}

export function hasFeatGate() {
  return typeof window !== "undefined" && typeof window.featGate?.request === "function";
}

function waitForGate(budgetMs) {
  const started = Date.now();
  return new Promise((resolve) => {
    (function poll() {
      if (hasFeatGate() || Date.now() - started > budgetMs) return resolve();
      setTimeout(poll, 50);
    })();
  });
}

/**
 * fetch for disc API calls. The app's first requests race the app-infra script
 * loads, so:
 *  - no gate expected (remote mode, no http-gate row) → plain fetch at once;
 *  - gate expected → give it BOOT_GATE_WAIT_MS, then plain fetch if it is late;
 *  - plain fetch fails at transport level while the gate is still late (the
 *    feat host was cold too) → wait longer and route the retry through the
 *    gate, so a cold back still gets its wake.
 * Never pass an AbortSignal here on purpose: the gate reads any transport
 * rejection as a NETWORK failure and would open a recovery episode for a
 * request the user simply cancelled.
 */
export async function gatedFetch(url, init) {
  const gate = featGateExpected() && !isRemote();
  if (gate) await waitForGate(BOOT_GATE_WAIT_MS);
  if (hasFeatGate() && gate) return window.featGate.request(url, init);
  try {
    return await fetch(url, init);
  } catch (err) {
    if (!gate) throw err;
    await waitForGate(LATE_GATE_WAIT_MS);
    if (hasFeatGate()) return window.featGate.request(url, init);
    throw err;
  }
}
