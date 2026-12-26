// Small hooks shared by the views. Everything here is stale-safe: requests are
// never cancelled (see feat/feat-gate.js) — a result that arrives after the
// inputs changed is simply dropped.
import { useCallback, useEffect, useRef, useState } from "./react.js";

/**
 * Run an async function on mount and whenever `deps` change.
 * → { data, error, loading, reload, setData }
 */
export function useAsync(fn, deps) {
  const [state, setState] = useState({ data: undefined, error: null, loading: true });
  const tick = useRef(0);

  const reload = useCallback(() => {
    const id = ++tick.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    Promise.resolve()
      .then(fn)
      .then(
        (data) => {
          if (id === tick.current) setState({ data, error: null, loading: false });
        },
        (error) => {
          if (id === tick.current) setState((s) => ({ ...s, error, loading: false }));
        },
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  useEffect(() => {
    reload();
  }, [reload]);

  const setData = useCallback((updater) => {
    setState((s) => ({ ...s, data: typeof updater === "function" ? updater(s.data) : updater }));
  }, []);

  return { ...state, reload, setData };
}

/** `fn` every `delay` ms while delay is a positive number (null pauses). */
export function useInterval(fn, delay) {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (!delay || delay < 0) return undefined;
    const t = setInterval(() => saved.current(), delay);
    return () => clearInterval(t);
  }, [delay]);
}

export function useDebouncedValue(value, delay = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(t);
  }, [value, delay]);
  return debounced;
}

/** A small JSON preference in localStorage (view mode, last upload target …). */
export function useLocalPref(key, fallback) {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  });
  const set = useCallback(
    (next) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        try {
          if (resolved === fallback) localStorage.removeItem(key);
          else localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* ignore */
        }
        return resolved;
      });
    },
    [key, fallback],
  );
  return [value, set];
}
