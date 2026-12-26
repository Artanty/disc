// The ONE module that imports React.
//
// disc/web runs in two places: on its own origin (React bundled) and inside the
// ext host, where `react` and `react-dom/client` stay BARE imports that the
// host's import map resolves to its shared lane. That lane is an ESM bundle of
// React's CJS build with a DEFAULT export only — `import { useState } from
// "react"` dies there with "does not provide an export named". So React is
// imported here by default and re-exported under its names, and every JSX
// module does `import React from "./react.js"` to keep `React` in scope: the
// build uses the CLASSIC transform (React.createElement). The automatic runtime
// would import "react/jsx-runtime", a specifier the host does not map.
import React from "react";

export default React;
export const {
  Children,
  createContext,
  useContext,
  createElement,
  cloneElement,
  isValidElement,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} = React;
