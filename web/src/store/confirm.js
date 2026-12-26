// Confirmation dialogs without prop drilling: `await confirm({...})` resolves
// true when the user confirms. <ConfirmHost/> renders the pending dialog.
import { useSyncExternalStore } from "../react.js";

let current = null;
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

function settle(answer) {
  const dialog = current;
  current = null;
  emit();
  dialog?.resolve(answer);
}

/**
 * confirm({ title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false })
 * → Promise<boolean>.
 */
export function confirm(options) {
  // a second request while one is open simply replaces it (the old one is a "no")
  if (current) settle(false);
  return new Promise((resolve) => {
    current = { message: "", confirmLabel: "Confirm", cancelLabel: "Cancel", danger: false, ...options, resolve };
    emit();
  });
}

export const answerConfirm = (answer) => settle(answer);

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const getSnapshot = () => current;

export function useConfirmDialog() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
