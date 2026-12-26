// Guards for the three ways this source ships: the standalone Vite build, the
// remote lib build, and the ext host bundling src/ with plain esbuild. A file
// that breaks one of them would still build here — these tests fail instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
const files = walk(src);
const source = (rel) => fs.readFileSync(path.join(src, rel), "utf8");
const relOf = (abs) => path.relative(src, abs).split(path.sep).join("/");
const IMPORT_RE = /import\s+(?:[^"'();]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
const specifiers = (code) => [...code.matchAll(IMPORT_RE)].map((m) => m[1] || m[2]);

test("exactly two React lane files exist and export defaults", () => {
  assert.match(source("react.js"), /^export default React;/m);
  assert.match(source("react-dom.js"), /^export default ReactDOM;/m);
});

test("only the lane files import react / react-dom (the host's shared lane has a default export only)", () => {
  for (const file of files.filter((f) => /\.jsx?$/.test(f))) {
    const rel = relOf(file);
    if (rel === "react.js" || rel === "react-dom.js") continue;
    for (const spec of specifiers(fs.readFileSync(file, "utf8"))) {
      assert.ok(!/^react(-dom)?(\/|$)/.test(spec), rel + " imports " + spec + " — import from ./react.js instead");
    }
  }
});

test("no automatic JSX runtime anywhere (the host import map does not map react/jsx-runtime)", () => {
  for (const file of files.filter((f) => /\.jsx?$/.test(f))) {
    // comments stripped: the lane file documents the runtime it deliberately avoids
    const code = fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/jsx-(dev-)?runtime/.test(code), relOf(file));
  }
});

test("every JSX module keeps React in scope for the classic transform", () => {
  for (const file of files.filter((f) => f.endsWith(".jsx"))) {
    const code = fs.readFileSync(file, "utf8");
    assert.match(code, /^import React\b.*from "\.\.?\/react\.js";/m, relOf(file) + " must start with: import React from \"./react.js\"");
  }
});

test("no Vite-only features: asset imports, import.meta.hot, env outside config.js", () => {
  for (const file of files.filter((f) => /\.jsx?$/.test(f))) {
    const rel = relOf(file);
    const code = fs.readFileSync(file, "utf8");
    for (const spec of specifiers(code)) {
      assert.ok(!/\.(css|s?css|less|svg|png|jpe?g|gif|webp|json|txt)(\?.*)?$/.test(spec), rel + " imports asset " + spec);
      assert.ok(!/[?&]raw$|[?&]url$/.test(spec), rel + " uses a Vite query import: " + spec);
    }
    assert.ok(!/import\.meta\.hot/.test(code), rel + " uses import.meta.hot");
    if (rel !== "config.js") assert.ok(!/import\.meta\.env/.test(code), rel + " reads import.meta.env (undefined under esbuild) — use config.js");
  }
});

test("relative imports resolve (esbuild and Vite both need the files to exist)", () => {
  for (const file of files.filter((f) => /\.jsx?$/.test(f))) {
    for (const spec of specifiers(fs.readFileSync(file, "utf8"))) {
      if (!spec.startsWith(".")) continue;
      const target = path.resolve(path.dirname(file), spec);
      assert.ok(fs.existsSync(target), relOf(file) + " -> " + spec + " does not exist");
    }
  }
});

test("the remote entry exposes mount(el) and returns a disposer", () => {
  assert.match(source("index.jsx"), /^export function mount\(el\)/m);
  assert.match(source("index.jsx"), /return \(\) => \{/);
  // and the standalone entry boots the same App
  assert.match(source("main.jsx"), /createRoot\(document\.getElementById\("root"\)\)\.render\(<App \/>\)/);
});

const built = (name) => path.resolve(src, "..", "dist", name);
const remoteBuilt = fs.existsSync(built(path.join("remote", "index.js")));

test("the built remote entry names the remote the ext host registry expects", { skip: !fs.existsSync(built("remoteEntry.json")) }, () => {
  const entry = JSON.parse(fs.readFileSync(path.resolve(src, "..", "dist", "remoteEntry.json"), "utf8"));
  assert.equal(entry.name, "disc");
  assert.ok(entry.exposes["."]);
  assert.deepEqual(Object.keys(entry.shared).sort(), ["react", "react-dom/client"]);
});

test("the built remote imports nothing but bare react and react-dom/client", { skip: !remoteBuilt }, () => {
  const code = fs.readFileSync(built(path.join("remote", "index.js")), "utf8");
  // works minified or not: `import e from"react"`, `import * as ns from "react"`, named lists
  const specs = [...code.matchAll(/import\s*(?:[\w$*{},\s]+?)\s*from\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.equal([...code.matchAll(/import\s*\(\s*["']([^"']+)["']/g)].length, 0, "no dynamic imports: the remote stays one file");
  assert.ok(specs.length >= 2, "the remote must import its shared React");
  for (const spec of specs) assert.ok(["react", "react-dom/client"].includes(spec), "unexpected import in the remote: " + spec);
  assert.ok(!/jsx-runtime/.test(code));
  assert.ok(!/__DISC_BUILD__/.test(code), "the build-time define must be replaced, not left as an identifier");
});
