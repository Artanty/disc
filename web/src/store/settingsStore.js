// Settings as a tiny external store: the API client reads them without React,
// components subscribe with useSyncExternalStore.
import { useSyncExternalStore } from "../react.js";
import {
  clearStoredSettings,
  defaultSettings,
  normalizeSettings,
  readStoredSettings,
  writeStoredSettings,
} from "../core/settings.js";

const storage = typeof localStorage !== "undefined" ? localStorage : null;

let current = storage ? readStoredSettings(storage) : defaultSettings();
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

export function getSettings() {
  return current;
}

export function setSettings(patch) {
  current = normalizeSettings({ ...current, ...patch });
  if (storage) writeStoredSettings(current, storage);
  emit();
  return current;
}

export function resetSettings() {
  if (storage) clearStoredSettings(storage);
  current = defaultSettings();
  emit();
  return current;
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSettings() {
  return useSyncExternalStore(subscribe, getSettings, getSettings);
}
