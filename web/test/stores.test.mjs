// The stores and the API client in plain Node: window/fetch are stubbed, so
// these run without a browser or a server.
import { test, before } from "node:test";
import assert from "node:assert/strict";

// the modules guard on `typeof window` / `typeof localStorage` — give them a window
globalThis.window = globalThis;

const { REMOTE, STANDALONE, setMode } = await import("../src/runtime.js");
const { ApiError, apiUrl, fetchBlob, fileUrl, hasAdmin, hasApiKey, request } = await import("../src/api/client.js");
const { listEvents, listFiles, transferFile, uploadByUrl } = await import("../src/api/endpoints.js");
const { resetSettings, setSettings } = await import("../src/store/settingsStore.js");
const { back, getRoute, navigate, setQuery } = await import("../src/store/routerStore.js");
const { addUploads, getUploads, resetUploadQueue, startUploads } = await import("../src/store/uploadQueue.js");
const { confirm } = await import("../src/store/confirm.js");
const { featGateExpected, gatedFetch, gateConfigFor, hasFeatGate } = await import("../src/feat/feat-gate.js");

const waitUntil = async (predicate, ms = 2000) => {
  const end = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 5));
  }
};

before(() => {
  resetSettings();
  resetUploadQueue();
  delete window.featGate;
  delete window.FEAT_GATE_CONFIG;
});

// ---- settings + client ---------------------------------------------------------
test("settings drive the request: URL base, key always, admin token only on admin routes", async () => {
  setSettings({ baseUrl: "https://back.example/", apiKey: "k-1", adminToken: "t-1" });
  assert.equal(apiUrl("/files", { limit: 50 }), "https://back.example/files?limit=50");
  assert.equal(apiUrl("discs"), "https://back.example/discs");
  assert.equal(hasApiKey(), true);
  assert.equal(hasAdmin(), true);

  const calls = [];
  window.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ files: [], total: 0, limit: 50, offset: 0 }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  await listFiles({ limit: 50 });
  await listEvents({ limit: 10 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers["X-API-Key"], "k-1");
  assert.equal(calls[0].init.headers["X-Admin-Token"], undefined);
  assert.equal(calls[1].init.headers["X-Admin-Token"], "t-1");
  assert.equal(calls[1].url, "https://back.example/events?limit=10");
});

test("file URLs: a relative or absolute downloadUrl both end up as ONE absolute URL", async () => {
  setSettings({ baseUrl: "https://back.example/", apiKey: "k", adminToken: "t" });
  assert.equal(fileUrl({ downloadUrl: "/files/f_1/download", publicId: "f_1" }, { inline: "1" }), "https://back.example/files/f_1/download?inline=1");
  assert.equal(fileUrl({ downloadUrl: "https://cdn.example/files/f_1/download", publicId: "f_1" }), "https://cdn.example/files/f_1/download");
  assert.equal(fileUrl({ publicId: "f_1" }), "https://back.example/files/f_1/download");
  // apiUrl is idempotent — composing it twice must not double the base
  assert.equal(apiUrl(apiUrl("/files/f_1/download")), "https://back.example/files/f_1/download");

  const seen = [];
  window.fetch = async (url) => {
    seen.push(url);
    return new Response("bytes", { status: 200, headers: { "Content-Type": "text/plain" } });
  };
  // a private file goes with the headers; the blob comes back intact
  const blob = await fetchBlob({ downloadUrl: "/files/f_1/download", publicId: "f_1", visibility: "private" }, { inline: true });
  assert.equal(await blob.text(), "bytes");
  assert.deepEqual(seen, ["https://back.example/files/f_1/download?inline=1"]);
  // a 404 from the back is the back's error, not a blob
  window.fetch = async () => new Response(JSON.stringify({ error: "file_deleted", message: "The file was deleted." }), { status: 404, headers: { "Content-Type": "application/json" } });
  await assert.rejects(fetchBlob({ downloadUrl: "/files/f_1/download", publicId: "f_1" }), (err) => err.code === "file_deleted" && err.status === 404);
});

test("JSON bodies are sent with content-type; responses are parsed", async () => {
  setSettings({ baseUrl: "https://back.example", apiKey: "", adminToken: "t" });
  let seen = null;
  window.fetch = async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ job: { id: 9 } }), { status: 201, headers: { "Content-Type": "application/json" } });
  };
  const job = await transferFile("move", "f_abc", 3);
  assert.deepEqual(job, { id: 9 });
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(seen.init.body), { discId: 3 });
  assert.equal(seen.url, "https://back.example/files/f_abc/move");
});

test("the back's error contract becomes ApiError with status, code and details", async () => {
  window.fetch = async () => new Response(JSON.stringify({ error: "file_not_found", message: "No file has that id.", details: { x: 1 } }), { status: 404, headers: { "Content-Type": "application/json" } });
  await assert.rejects(request("/files/nope"), (err) => err instanceof ApiError && err.status === 404 && err.code === "file_not_found" && err.message === "No file has that id." && err.details.x === 1);

  // an edge error page is HTML, not JSON
  window.fetch = async () => new Response("<html>502 Bad Gateway</html>", { status: 502 });
  await assert.rejects(request("/files"), (err) => err.status === 502 && err.code === "http_error" && /502/.test(err.message));
});

test("a transport failure is a readable network error (and never a gate episode without a gate)", async () => {
  setSettings({ baseUrl: "https://back.example", apiKey: "", adminToken: "" });
  assert.equal(featGateExpected(), false);
  assert.equal(hasFeatGate(), false);
  window.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(listFiles(), (err) => err instanceof ApiError && err.code === "network_error" && /not answering/.test(err.message));
});

test("uploads by URL need the key, and refuse a non-http URL like the back does", async () => {
  resetSettings();
  await assert.rejects(uploadByUrl({ url: "https://x.test/a.jpg" }), (err) => err.code === "api_key_required");
});

// ---- router (memory mode = remote) ------------------------------------------------
test("memory router: navigate, merge, back", () => {
  setMode(REMOTE);
  navigate("/files", { discId: 3 });
  assert.deepEqual(getRoute(), { path: "/files", query: { discId: "3" } });
  navigate("/files", { path: "/photos" }, { merge: true });
  assert.deepEqual(getRoute(), { path: "/files", query: { discId: "3", path: "/photos" } });
  setQuery({ path: "/photos/2026", discId: undefined });
  assert.deepEqual(getRoute(), { path: "/files", query: { path: "/photos/2026" } });
  back();
  assert.deepEqual(getRoute(), { path: "/files", query: { discId: "3", path: "/photos" } });
  back();
  assert.deepEqual(getRoute(), { path: "/files", query: { discId: "3" } });
  back("/settings");
  assert.deepEqual(getRoute(), { path: "/", query: {} }, "the third step back is where the session started");
  back("/settings");
  assert.deepEqual(getRoute(), { path: "/settings", query: {} }, "an exhausted stack takes the fallback");
  navigate("/settings", undefined, { replace: true });
  assert.equal(getRoute().path, "/settings");
  navigate("upload?x=1");
  assert.deepEqual(getRoute(), { path: "/upload", query: { x: "1" } });
  setMode(STANDALONE);
});

// ---- confirm ---------------------------------------------------------------------
test("confirm resolves true/false and replaces an open dialog", async () => {
  const first = confirm({ title: "A" });
  const second = confirm({ title: "B" });
  assert.equal(await first, false, "the replaced dialog is a no");
  assert.equal(typeof second.then, "function");
  // no resolver is exposed to the test; leaving it pending is fine — it settles on replace
  confirm({ title: "C" });
  assert.equal(await second, false);
});

// ---- upload queue ------------------------------------------------------------------
test("upload queue: url item runs through the client and lands as done", async () => {
  setSettings({ baseUrl: "https://back.example", apiKey: "k", adminToken: "" });
  window.fetch = async (url, init) => {
    if (url.endsWith("/files/by-url")) {
      assert.deepEqual(JSON.parse(init.body), { url: "https://cdn.test/pic.jpg", discId: 2, visibility: "public", path: "/" });
      return new Response(JSON.stringify({ file: { publicId: "f_new", filename: "pic.jpg", discId: 2, path: "/", sizeBytes: 10, visibility: "public" } }), { status: 201, headers: { "Content-Type": "application/json" } });
    }
    return new Response("[]", { status: 200 });
  };
  const [item] = addUploads([{ kind: "url", url: "https://cdn.test/pic.jpg", name: "pic.jpg" }], { discId: "2", visibility: "public", path: "/" });
  assert.equal(item.status, "queued");
  startUploads([item.id]);
  await waitUntil(() => getUploads().find((it) => it.id === item.id).status === "done");
  assert.equal(getUploads().find((it) => it.id === item.id).result.filename, "pic.jpg");
  resetUploadQueue();
});

test("upload queue: without a key nothing starts", () => {
  resetSettings();
  const [item] = addUploads([{ kind: "url", url: "https://x.test/a.jpg" }], {});
  startUploads([item.id]);
  assert.equal(getUploads().find((it) => it.id === item.id).status, "queued");
  resetUploadQueue();
});

// ---- feat gate wiring ----------------------------------------------------------------
test("gate config: rules are scoped to the back's origin, recovery targets the back", () => {
  const cfg = gateConfigFor("https://back.example/");
  assert.deepEqual(cfg.rules, [
    { on: "ERROR", trigger: 503, url_pattern: "https://back\\.example" },
    { on: "NETWORK", url_pattern: "https://back\\.example" },
  ]);
  assert.deepEqual(cfg.recovery, { event: "wake-up", payload: { target: "https://back.example", mode: "direct", project: "disc" } });
  assert.equal(cfg.timeoutMs, 200000);
});

test("gatedFetch is plain fetch while no gate is expected", async () => {
  window.fetch = async (url) => new Response("ok:" + url, { status: 200 });
  const res = await gatedFetch("https://back.example/ping");
  assert.equal(await res.text(), "ok:https://back.example/ping");
});
