// Feature-slot rows: what mounts is data. Normalisation, merge order, the
// kill switch and load order.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FEATURE_SLOTS,
  featureScriptUrl,
  mergeFeatureRows,
  normalizeFeatureRows,
  rowKey,
  rowsForSlot,
  bootstrapFeatures,
} from "../src/feat/feat.js";

const FEAT = "https://feat.example";

// what serf master writes into public/feat.json from the safe FEAT_* rows
const serfJson = {
  features: [
    { slot: "app-version", id: "version-display", element: "version-display", baseUrl: FEAT + "/", version: "latest", namespace: "js-web", attrs: { manifest: FEAT + "/manifest.json", refresh: "300" } },
    { slot: "project-header", id: "redeploy", element: "redeploy-button", baseUrl: FEAT, version: "v4", namespace: "js-web", attrs: { src: "https://back.example/req/retrigger", thru: FEAT + "/thru" } },
    // a BACK-end feature row (route slot) rides in the same file — ignored by this app
    { slot: "route", id: "get-updates", element: "get-updates", baseUrl: FEAT, version: "latest", namespace: "js-web", attrs: {} },
    // serf defaults element to the id; a name without a dash is not a custom element → script-only
    { slot: "app-infra", id: "bus", element: "bus", baseUrl: FEAT, version: "latest", namespace: "js-web", attrs: {} },
  ],
};

test("normalizeFeatureRows accepts serf's shape and cleans attrs", () => {
  const rows = normalizeFeatureRows(serfJson);
  assert.equal(rows.length, 4);
  const version = rows.find((r) => r.id === "version-display");
  assert.deepEqual(version, {
    slot: "app-version",
    id: "version-display",
    element: "version-display",
    baseUrl: FEAT,
    version: "latest",
    namespace: "js-web",
    attrs: { manifest: FEAT + "/manifest.json", refresh: "300" },
    source: "runtime",
  });
  assert.equal(rows.find((r) => r.id === "bus").element, "", "script-only: its side effects are the feature");
  for (const r of rows) assert.equal(r.source, "runtime");
});

test("invalid rows are dropped, never thrown", () => {
  const rows = normalizeFeatureRows([
    null,
    "x",
    { slot: "app-version" }, // no id, no baseUrl
    { slot: "app-version", id: "has spaces", baseUrl: FEAT },
    { slot: "app-version", id: "ok", baseUrl: "ftp://nope" },
    { slot: "", id: "noslot", baseUrl: FEAT },
    { slot: "app-version", id: "bad-element", element: "Not An Element", baseUrl: FEAT },
    { slot: "app-version", id: "traversal", baseUrl: FEAT, version: "../x" },
  ]);
  // the odd element name degrades to script-only; a bad version falls back to latest
  assert.deepEqual(rows.map((r) => r.id + ":" + r.version + ":" + (r.element || "script")), ["bad-element:latest:script", "traversal:latest:script"]);
});

test("attrs: null/false/empty are dropped, true becomes a bare attribute, numbers stringify", () => {
  const [row] = normalizeFeatureRows([{ slot: "app-init", id: "wake-up", element: "wake-server", baseUrl: FEAT, attrs: { manual: true, off: false, empty: "", nil: null, refresh: 300, Target: "https://x" } }]);
  assert.deepEqual(row.attrs, { manual: "", refresh: "300", target: "https://x" });
});

test("bootstrap rows: the boot-critical infra, pinned versions, only with a feat host", () => {
  assert.deepEqual(bootstrapFeatures(""), []);
  assert.deepEqual(bootstrapFeatures("https://feat.example/"), [
    { slot: "app-init", id: "wake-up", element: "wake-server", baseUrl: FEAT, version: "v4", namespace: "js-web", attrs: {}, source: "baked" },
    { slot: "app-infra", id: "bus", element: "", baseUrl: FEAT, version: "v1", namespace: "js-web", attrs: {}, source: "baked" },
    { slot: "app-infra", id: "global-loading", element: "", baseUrl: FEAT, version: "v1", namespace: "js-web", attrs: {}, source: "baked" },
    { slot: "app-infra", id: "http-gate", element: "", baseUrl: FEAT, version: "v2", namespace: "js-web", attrs: {}, source: "baked" },
  ]);
});

test("merge: deploy rows win over baked ones, one row per slot+feature", () => {
  const merged = mergeFeatureRows(serfJson, bootstrapFeatures(FEAT));
  const keys = merged.map(rowKey);
  assert.equal(new Set(keys).size, merged.length, "no duplicates");
  const bus = merged.find((r) => r.id === "bus");
  assert.equal(bus.source, "runtime", "the deploy's bus row replaces the baked one");
  assert.equal(bus.version, "latest");
  assert.equal(merged.filter((r) => r.id === "http-gate").length, 1);
  assert.equal(merged.filter((r) => r.id === "wake-up").length, 1);
  assert.equal(merged.find((r) => r.id === "redeploy").slot, "project-header");
});

test("merge: rows for slots this app does not have are never loaded", () => {
  const merged = mergeFeatureRows(serfJson, bootstrapFeatures(FEAT));
  assert.equal(merged.some((r) => r.slot === "route"), false);
  for (const r of merged) assert.ok(FEATURE_SLOTS.includes(r.slot), r.slot);
});

test("kill switch: version 'off' removes a feature AND its baked twin", () => {
  const merged = mergeFeatureRows(
    { features: [{ slot: "app-infra", id: "http-gate", baseUrl: FEAT, version: "OFF" }, { slot: "app-init", id: "wake-up", baseUrl: FEAT, version: "off" }] },
    bootstrapFeatures(FEAT),
  );
  assert.deepEqual(merged.map((r) => r.id), ["bus", "global-loading"]);
});

test("load order: the bus lands before anything that talks over it", () => {
  const rows = normalizeFeatureRows([
    { slot: "app-infra", id: "http-gate", baseUrl: FEAT },
    { slot: "app-infra", id: "global-loading", baseUrl: FEAT },
    { slot: "app-infra", id: "bus", baseUrl: FEAT },
    { slot: "app-version", id: "version-display", element: "deploy-info", baseUrl: FEAT },
  ]);
  assert.deepEqual(
    rowsForSlot(rows, "app-infra").map((r) => r.id),
    ["bus", "http-gate", "global-loading"],
  );
  assert.deepEqual(rowsForSlot(rows, "project-header"), []);
  assert.deepEqual(rowsForSlot(rows, "app-version").map((r) => r.element), ["deploy-info"]);
});

test("featureScriptUrl is the feat host's script path", () => {
  assert.equal(featureScriptUrl({ baseUrl: FEAT + "/", id: "bus", version: "v1", namespace: "js-web" }), FEAT + "/bus/v1/js-web/");
  assert.equal(featureScriptUrl({ baseUrl: FEAT, id: "version-display", version: "latest", namespace: "js-web" }), FEAT + "/version-display/latest/js-web/");
});
