// The feature-row store: baked rows at once, /feat.json rows when they land,
// plus per-row load status for the Settings diagnostics. Every failure here is
// silent by design — a feature must never break the hosting page.
import { useSyncExternalStore } from "../react.js";
import { BUILD } from "../config.js";
import { assetUrl } from "../runtime.js";
import {
  WARM_TIMEOUT_MS,
  bootstrapFeatures,
  mergeFeatureRows,
  rowKey,
  rowsForSlot,
} from "./feat.js";

/** feat.json is a same-origin static file: this is how long slots wait for it before going with the baked rows. */
export const RUNTIME_WAIT_MS = 1500;

const EMPTY = Object.freeze([]);

function bakedRows() {
  return mergeFeatureRows([], bootstrapFeatures(BUILD.featUrl));
}

function initialState() {
  return {
    rows: bakedRows(),
    runtime: "pending", // pending | ready | failed
    runtimeDetail: "",
    settled: false, // feat.json loaded, failed, or timed out
    status: {}, // rowKey -> loading | ready | failed | no-element
  };
}

let state = initialState();
const listeners = new Set();
const slotCache = new Map();
let loading = null;

function emit() {
  slotCache.clear();
  for (const fn of listeners) fn();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getFeatState() {
  return state;
}

/** The whole store for diagnostics (Settings). */
export function useFeatState() {
  return useSyncExternalStore(subscribe, getFeatState, getFeatState);
}

/**
 * Rows of one slot — a stable array until the rows change. Empty until the
 * runtime rows settled: a baked row that the deploy replaces (same feature,
 * other version) would otherwise be fetched first and fetched again a tick
 * later — and every slot waits for the feat host warm-up anyway.
 */
export function slotRows(slot) {
  if (!state.settled) return EMPTY;
  let rows = slotCache.get(slot);
  if (!rows) {
    rows = rowsForSlot(state.rows, slot);
    slotCache.set(slot, rows);
  }
  return rows;
}

export function useSlotRows(slot) {
  return useSyncExternalStore(subscribe, () => slotRows(slot), () => slotRows(slot));
}

export function setRowStatus(key, status) {
  if (state.status[key] === status) return;
  state = { ...state, status: { ...state.status, [key]: status } };
  emit();
}

/**
 * Load <base>/feat.json once per page and merge its rows over the baked ones.
 * Always resolves (to the merged rows): a missing or broken file just means
 * "baked rows only".
 */
export function loadFeatConfig() {
  if (!loading) {
    setTimeout(() => {
      if (!state.settled) {
        state = { ...state, settled: true, runtime: "failed", runtimeDetail: "timeout" };
        emit();
      }
    }, RUNTIME_WAIT_MS);
    loading = fetch(assetUrl("feat.json"), { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("HTTP " + res.status))))
      .then(
        (data) => {
          state = {
            ...state,
            rows: mergeFeatureRows(data, bakedRows()),
            runtime: "ready",
            runtimeDetail: "",
            settled: true,
          };
          return state.rows;
        },
        (err) => {
          state = { ...state, runtime: "failed", runtimeDetail: String(err?.message || err), settled: true };
          return state.rows;
        },
      )
      .then((rows) => {
        emit();
        return rows;
      });
  }
  return loading;
}

const warmPromises = new Map();

/**
 * The feat host is a cold Passenger app: after idle its first requests fail
 * fast at connection level, which would kill every <script> injected into that
 * burst. Poll GET <base>/manifest.json (the cheap endpoint version-display
 * already reads cross-origin) once a second until it answers, bounded at 60s.
 * Always resolves — a cold host only delays the scripts, and after the budget
 * they get their chance anyway. One attempt per host per page.
 */
export function featHostReady(baseUrl) {
  const base = String(baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!base) return Promise.resolve();
  let promise = warmPromises.get(base);
  if (!promise) {
    promise = new Promise((resolve) => {
      const startedAt = Date.now();
      const ping = () => {
        if (Date.now() - startedAt > WARM_TIMEOUT_MS) return resolve();
        fetch(base + "/manifest.json", { cache: "no-store" }).then(
          (res) => (res.ok ? resolve() : setTimeout(ping, 1000)),
          () => setTimeout(ping, 1000),
        );
      };
      ping();
    });
    warmPromises.set(base, promise);
  }
  return promise;
}

/** Whether a http-gate bundle is expected on this page (the gate config must exist before it loads). */
export function featGateExpected() {
  return state.rows.some((f) => f.id === "http-gate");
}

/** Reset for tests / a second mount in one page. */
export function resetFeatStore() {
  state = initialState();
  loading = null;
  warmPromises.clear();
  emit();
}
