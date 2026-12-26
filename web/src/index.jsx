// Remote entry for the ext host (native federation): the host fetches
// remoteEntry.json, imports this module from its URL and calls mount(el).
// `react` and `react-dom/client` stay BARE imports: the host's import map
// resolves them to its shared lane, so all remotes share one React. The host
// also bundles this very file (copied to remotes-dev/disc/src by a disc git
// hook) with esbuild — so nothing here may rely on Vite-only features.
import React from "./react.js";
import { createRoot } from "./react-dom.js";
import App from "./App.jsx";
import { CSS } from "./styles.js";
import { BUILD } from "./config.js";
import { REMOTE, setMode } from "./runtime.js";

let styleEl = null;
let styleUsers = 0;

function acquireStyle() {
  if (!styleEl) {
    styleEl = document.querySelector("style[data-disc='app']");
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.setAttribute("data-disc", "app");
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
    }
  }
  styleUsers++;
}

function releaseStyle() {
  styleUsers = Math.max(0, styleUsers - 1);
  if (!styleUsers && styleEl) {
    styleEl.remove();
    styleEl = null;
  }
}

/** The host's bus may ask whether this remote is alive (shell.js serves host/ping the same way). */
function servePing() {
  try {
    if (typeof window !== "undefined" && typeof window.featBus?.serve === "function") {
      return window.featBus.serve("remote/disc/ping", () => ({ pong: true, version: BUILD.tag || null }));
    }
  } catch (err) {
    /* the bus belongs to the host page — a remote must never fail its mount over it */
  }
  return null;
}

export function mount(el) {
  setMode(REMOTE);
  acquireStyle();
  const unserve = servePing();
  const root = createRoot(el);
  root.render(React.createElement(App));

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    root.unmount();
    if (typeof unserve === "function") {
      try {
        unserve();
      } catch (err) {
        /* ignore */
      }
    }
    releaseStyle();
  };
}
