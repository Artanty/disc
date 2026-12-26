// Connection settings — what the UI needs to talk to a disc back. Pure helpers
// (no browser globals beyond a guarded localStorage) so they run in node tests.
import { BUILD } from "../config.js";

/** Unchanged key: settings stored by the ext-host panel keep working. */
export const SETTINGS_KEY = "disc.remote.settings";

export function defaultSettings() {
  return {
    baseUrl: BUILD.backendUrl,
    apiKey: "",
    adminToken: "",
    theme: "auto",
  };
}

const isHttpUrl = (s) => /^https?:\/\/\S+$/i.test(s);

/** Merge anything onto the defaults and drop anything malformed. */
export function normalizeSettings(raw) {
  const out = defaultSettings();
  if (!raw || typeof raw !== "object") return out;
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim().replace(/\/+$/, "") : "";
  out.baseUrl = isHttpUrl(baseUrl) ? baseUrl : defaultSettings().baseUrl;
  for (const key of ["apiKey", "adminToken"]) {
    out[key] = typeof raw[key] === "string" ? raw[key].trim() : "";
  }
  out.theme = ["auto", "dark", "light"].includes(raw.theme) ? raw.theme : "auto";
  return out;
}

export function parseSettings(text) {
  try {
    return normalizeSettings(JSON.parse(text));
  } catch {
    return defaultSettings();
  }
}

export function readStoredSettings(storage) {
  try {
    return parseSettings(storage.getItem(SETTINGS_KEY));
  } catch {
    return defaultSettings();
  }
}

export function writeStoredSettings(settings, storage) {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* private mode / quota: the settings still live for this page */
  }
}

export function clearStoredSettings(storage) {
  try {
    storage.removeItem(SETTINGS_KEY);
  } catch {
    /* ignore */
  }
}
