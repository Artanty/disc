#!/usr/bin/env node
// Serve dist/ locally — what the deployed slot looks like from the browser's
// side, without nginx. Replaces `vite preview`, which takes `base` from the
// config and would need the very env rows of the build repeated on its command
// line; this reads the base out of the built index.html instead.
//
//   node tools/preview.mjs [--port 4180] [--host 127.0.0.1]
//
// Same caching policy as serf's nginx slot location: entry/config files
// (index.html, remoteEntry.json, version.json, feat.json) revalidate, hashed
// assets are immutable. CORS is open on everything so the ext host on another
// origin can load this build's remote during development.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(argOf("--port", process.env.PREVIEW_PORT || 4180));
const HOST = argOf("--host", "127.0.0.1");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const indexFile = path.join(dist, "index.html");
if (!fs.existsSync(indexFile)) {
  console.error("[disc-web] dist/index.html not found — run `npm run build` first");
  process.exit(1);
}

/** "/disc-web/assets/index-abc.js" → "/disc-web/"; "/assets/…" → "/" */
function baseOf(html) {
  const m = /src="(\/[^"]*?)assets\/[^"/]+"/.exec(html);
  const prefix = m ? m[1] : "/";
  return prefix === "/" ? "/" : "/" + prefix.replace(/^\/+|\/+$/g, "") + "/";
}
const BASE = baseOf(fs.readFileSync(indexFile, "utf8"));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
const NO_CACHE = /\/(index\.html|remoteEntry\.json|version\.json|feat\.json|env\.js)$/;
const HASHED = /[.-][A-Za-z0-9_-]{8,}\.(js|mjs|css|map|woff2?|ttf|otf|png|jpe?g|gif|svg|ico|webp|avif|webmanifest)$/;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = url.pathname;
  }
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS" };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    return res.end();
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, cors);
    return res.end();
  }
  if (BASE !== "/" && !pathname.startsWith(BASE)) {
    res.writeHead(404, { ...cors, "Content-Type": "text/plain" });
    return res.end("Not found — this build is served from " + BASE);
  }
  const rel = BASE === "/" ? pathname : pathname.slice(BASE.length - 1);
  let file = path.join(dist, rel);
  let body;
  try {
    if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      file = indexFile; // SPA fallback, like nginx's try_files
    }
    body = fs.readFileSync(file);
  } catch {
    res.writeHead(500, cors);
    return res.end();
  }
  const cache = NO_CACHE.test(rel) ? "no-cache" : HASHED.test(rel) ? "public, max-age=31536000, immutable" : "public, max-age=0, must-revalidate";
  res.writeHead(200, {
    ...cors,
    "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
    "Content-Length": body.length,
    "Cache-Control": cache,
    Vary: "Origin",
  });
  res.end(req.method === "HEAD" ? undefined : body);
});

server.listen(PORT, HOST, () => {
  console.log(`[disc-web] preview ${dist} at http://${HOST}:${PORT}${BASE} (base ${BASE})`);
});
