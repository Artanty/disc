// A named mount point for feat web components (the plst/stat FeatureSlot
// pattern). Rows come from the feat store: /feat.json deploy config merged
// over the baked bootstrap rows. Failure behavior is deliberate: a script that
// fails or an element the bundle does not define renders nothing — a feature
// must never break the hosting page.
//
// Attributes: the row's baked attrs (build/deploy config data) under the usage
// attrs passed at render; undefined/null/false are dropped (an attribute set to
// "undefined" would be read as a real value by the element).
import React, { createElement, useEffect, useState } from "../react.js";
import { featureScriptUrl, rowKey } from "./feat.js";
import { featHostReady, loadFeatConfig, setRowStatus, useSlotRows } from "./featStore.js";

// One script per URL no matter how many slots render or re-render.
const loadedScripts = new Map();

function loadScript(url) {
  let promise = loadedScripts.get(url);
  if (!promise) {
    promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = url;
      script.onload = () => resolve();
      script.onerror = () => {
        loadedScripts.delete(url); // allow a retry after a network blip
        reject(new Error("feature script failed to load: " + url));
      };
      document.head.appendChild(script);
    });
    loadedScripts.set(url, promise);
  }
  return promise;
}

function cleanAttrs(attrs) {
  const out = {};
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false || value === "") continue;
    out[key] = value === true ? "" : String(value);
  }
  return out;
}

export function FeatureSlot({ slot, attrs }) {
  const rows = useSlotRows(slot);
  // idempotent and cached: the first slot to mount starts the /feat.json load
  useEffect(() => {
    loadFeatConfig();
  }, []);
  return rows.map((feature) => createElement(SlotRow, { key: rowKey(feature), feature, attrs }));
}

function SlotRow({ feature, attrs }) {
  const [ready, setReady] = useState(false);
  const key = rowKey(feature);
  const url = featureScriptUrl(feature);

  useEffect(() => {
    let alive = true;
    setRowStatus(key, "loading");
    // the feat host may be a cold Passenger app: warm it before injecting scripts
    featHostReady(feature.baseUrl)
      .then(() => loadScript(url))
      .then(
        () => {
          // customElements.get() returns the element's CLASS: a truthy function, which a
          // state setter would call as an updater — so this is strictly a boolean
          const defined = !feature.element || !!customElements.get(feature.element);
          setRowStatus(key, defined ? "ready" : "no-element");
          if (alive) setReady(defined);
        },
        () => {
          setRowStatus(key, "failed");
          /* stay silent: the slot renders nothing */
        },
      );
    return () => {
      alive = false;
    };
  }, [key, url]);

  // Script-only feature (no element): the bundle's side effects ARE the feature.
  if (!feature.element || !ready) return null;
  return createElement(feature.element, { ...feature.attrs, ...cleanAttrs(attrs) });
}
