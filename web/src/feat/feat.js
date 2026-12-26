// Feature slots — WHICH features mount is data, not code.
//
// A slot is a named mount point in the app ("app-version", "project-header", …).
// What fills it comes from ROWS, each naming a feat web feature and the custom
// element its bundle defines:
//
//   { slot, id, version, element?, baseUrl, namespace, attrs? }
//
// Two sources, merged (runtime first, so deploy config wins):
//   runtime  <base>/feat.json — same-origin static file. serf master writes it on
//            every web deploy from the project's safe FEAT_* rows, so changing a
//            feature is a safe row + redeploy, never a code change.
//   baked    bootstrap rows built here from the build-time FEAT_URL — the
//            boot-critical infra (wake-up, bus, gate) that must not depend on a
//            file fetch succeeding.
//
// This module knows NOTHING about what a feature does: it resolves script URLs,
// loads rows, and reports status. FeatureSlot.jsx renders them. The feature
// contract (attrs in, events out, request/reply over the bus) lives in the feat
// repo (docs/feature-slots.md, docs/<feature>.md).
import { BUILD } from "../config.js";
import { assetUrl } from "../runtime.js";

/** Bundle namespace this app loads (the feat host serves js-web / js-ext / ng …). */
export const NAMESPACE = "js-web";

/** The app's named mount points. Rows for any other slot are ignored, never loaded. */
export const FEATURE_SLOTS = Object.freeze(["app-init", "app-infra", "app-version", "project-header"]);

export const SLOT_NOTES = Object.freeze({
  "app-init": "boot: the wake provider, resident but dormant until the gate needs it",
  "app-infra": "HTTP layer: bus, global-loading backdrop, http-gate (script-only)",
  "app-version": "chrome: the version badge",
  "project-header": "chrome: per-project header actions",
});

// A bundle that uses featBus must not run before the bus exists: whatever order
// the rows arrive in, the bus script is inserted first (scripts execute in
// insertion order).
const LOAD_FIRST = ["bus"];

const strip = (s) => String(s ?? "").trim().replace(/\/+$/, "");
const SEGMENT = /^[A-Za-z0-9._-]+$/;
const CUSTOM_ELEMENT = /^[a-z][a-z0-9.-]*-[a-z0-9.-]*$/;
const OFF = new Set(["off", "none", "disabled", "false", "skip"]);
export const WARM_TIMEOUT_MS = 60000;

/** `<baseUrl>/<id>/<version>/<namespace>/` — the feat host's script URL. */
export function featureScriptUrl(feature) {
  return `${strip(feature.baseUrl)}/${feature.id}/${feature.version}/${feature.namespace}/`;
}

export const rowKey = (f) => `${f.slot}|${f.id}`;

/**
 * Anything row-shaped into valid rows. Invalid rows are dropped, never thrown
 * (a broken feat.json must not break the app). serf's generator defaults
 * `element` to the feature id, so "element without a dash" = script-only bundle
 * (bus, http-gate, global-loading): its side effects ARE the feature.
 * `version: off` is an explicit kill switch for a baked row.
 */
export function normalizeFeatureRows(data, source = "runtime") {
  const list = Array.isArray(data) ? data : Array.isArray(data?.features) ? data.features : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id ?? "").trim().toLowerCase();
    const slot = String(item.slot ?? "").trim();
    const baseUrl = strip(item.baseUrl);
    if (!SEGMENT.test(id) || id.includes("..") || !slot || !/^https?:\/\//i.test(baseUrl)) continue;
    let version = String(item.version ?? "latest").trim() || "latest";
    if (OFF.has(version.toLowerCase())) continue;
    if (!SEGMENT.test(version) || version.includes("..")) version = "latest";
    let namespace = String(item.namespace ?? NAMESPACE).trim() || NAMESPACE;
    if (!SEGMENT.test(namespace) || namespace.includes("..")) namespace = NAMESPACE;
    const rawElement = item.element;
    const element = rawElement == null ? id : String(rawElement).trim().toLowerCase();
    const attrs = {};
    const rawAttrs = item.attrs && typeof item.attrs === "object" ? item.attrs : {};
    for (const [key, value] of Object.entries(rawAttrs)) {
      if (value === undefined || value === null || value === false || value === "") continue;
      attrs[key.toLowerCase()] = value === true ? "" : String(value);
    }
    out.push({
      slot,
      id,
      element: CUSTOM_ELEMENT.test(element) ? element : "",
      baseUrl,
      version,
      namespace,
      attrs,
      source,
    });
  }
  return out;
}

/** Boot-critical rows baked from the build-time feat host. */
export function bootstrapFeatures(featUrl) {
  const base = strip(featUrl);
  if (!base) return [];
  const row = (slot, id, version, element, attrs) => ({
    slot, id, element, baseUrl: base, version, namespace: NAMESPACE, attrs: attrs || {}, source: "baked",
  });
  return [
    row("app-init", "wake-up", "v4", "wake-server"),
    row("app-infra", "bus", "v1", ""),
    row("app-infra", "global-loading", "v1", ""),
    row("app-infra", "http-gate", "v2", ""),
  ];
}

/**
 * Runtime rows over baked ones: one row per slot+feature (the first wins), so a
 * deploy row replaces the baked version of the same feature instead of loading
 * both. A killed row (version "off") also shadows its baked twin.
 */
export function mergeFeatureRows(runtimeData, bakedData) {
  const killed = new Set();
  for (const item of Array.isArray(runtimeData) ? runtimeData : Array.isArray(runtimeData?.features) ? runtimeData.features : []) {
    if (item && typeof item === "object" && OFF.has(String(item.version ?? "").trim().toLowerCase())) {
      killed.add(`${String(item.slot ?? "").trim()}|${String(item.id ?? "").trim().toLowerCase()}`);
    }
  }
  const seen = new Set();
  const out = [];
  for (const f of [...normalizeFeatureRows(runtimeData, "runtime"), ...normalizeFeatureRows(bakedData, "baked")]) {
    const key = rowKey(f);
    if (seen.has(key) || killed.has(key) || !FEATURE_SLOTS.includes(f.slot)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

/** Rows of one slot in load order (the bus first, the rest as listed). */
export function rowsForSlot(rows, slot) {
  const rank = (f) => {
    const i = LOAD_FIRST.indexOf(f.id);
    return i === -1 ? LOAD_FIRST.length : i;
  };
  return rows.filter((f) => f.slot === slot).sort((a, b) => rank(a) - rank(b));
}
