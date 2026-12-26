// The ONE module that imports react-dom/client (same reason as ./react.js:
// under the ext host the specifier stays bare and resolves to the shared lane,
// which has a default export).
import ReactDOM from "react-dom/client";

export default ReactDOM;
export const createRoot = ReactDOM.createRoot;
