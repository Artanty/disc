// Standalone entry: disc on its own page. Vite builds this into the app bundle
// (index.html -> assets/*). The remote entry is src/index.jsx.
import React from "./react.js";
import { createRoot } from "./react-dom.js";
import App from "./App.jsx";
import { CSS } from "./styles.js";
import { STANDALONE, setMode } from "./runtime.js";
import { installFeatGateConfig } from "./feat/feat-gate.js";

setMode(STANDALONE);
// before anything else: http-gate reads window.FEAT_GATE_CONFIG when its script
// loads (the app-infra slot), so the config has to exist first
installFeatGateConfig();

const style = document.createElement("style");
style.setAttribute("data-disc", "app");
style.textContent = CSS;
document.head.appendChild(style);

createRoot(document.getElementById("root")).render(<App />);
