// Toast messages — an external store so plain modules (upload runners) can
// report without React; <Toaster/> renders them once in the app shell.
import { useSyncExternalStore } from "../react.js";

let items = [];
let seq = 0;
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

export function dismissToast(id) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/**
 * toast("Saved") · toast.error(err) · toast.success("…") · toast.info("…") ·
 * toast.warn("…"). An Error becomes its message, with HTTP status / code as a
 * detail line.
 */
export function toast(input, tone = "info", { timeout = 4500 } = {}) {
  let message = input;
  let detail = "";
  if (input instanceof Error || (input && typeof input === "object" && "message" in input)) {
    message = input.message || String(input);
    const bits = [];
    if (input.status) bits.push("HTTP " + input.status);
    if (input.code && input.code !== "http_error" && input.code !== "error") bits.push(input.code);
    detail = bits.join(" · ");
  }
  const id = ++seq;
  items = [...items.slice(-4), { id, message: String(message), detail, tone }];
  emit();
  window.setTimeout(() => dismissToast(id), timeout);
  return id;
}

for (const [name, tone] of [
  ["success", "success"],
  ["error", "error"],
  ["warn", "warn"],
  ["info", "info"],
]) {
  toast[name] = (input, opts) => toast(input, tone, opts);
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const getSnapshot = () => items;

export function useToasts() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
