// The disc list as one shared cache: Upload's target picker, Files' filters,
// Discs and the sidebar status all read the same rows.
import { useEffect } from "../react.js";
import { useSyncExternalStore } from "../react.js";
import { listDiscs } from "../api/endpoints.js";

const TTL_MS = 15000;

let state = { discs: [], loading: false, error: null, loadedAt: 0 };
let inFlight = null;
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

function getSnapshot() {
  return state;
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Load the discs (once at a time); `force` skips the freshness check. */
export function loadDiscs({ force = false } = {}) {
  if (inFlight) return inFlight;
  if (!force && state.loadedAt && Date.now() - state.loadedAt < TTL_MS) return Promise.resolve(state.discs);
  state = { ...state, loading: true, error: null };
  emit();
  inFlight = listDiscs()
    .then((discs) => {
      state = { discs, loading: false, error: null, loadedAt: Date.now() };
      return discs;
    })
    .catch((error) => {
      state = { ...state, loading: false, error, loadedAt: 0 };
      return state.discs;
    })
    .then((discs) => {
      inFlight = null;
      emit();
      return discs;
    });
  return inFlight;
}

/** Drop the cache (after a mutation, or when the server URL changed). */
export function invalidateDiscs() {
  state = { ...state, loadedAt: 0 };
  emit();
}

export function replaceDisc(disc) {
  state = {
    ...state,
    discs: state.discs.some((d) => d.id === disc.id) ? state.discs.map((d) => (d.id === disc.id ? disc : d)) : [...state.discs, disc],
  };
  emit();
}

export function removeDisc(id) {
  state = { ...state, discs: state.discs.filter((d) => d.id !== id) };
  emit();
}

export function useDiscs({ auto = true } = {}) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    if (auto) loadDiscs();
  }, [auto]);
  return { ...snapshot, reload: loadDiscs };
}
