#!/usr/bin/env node
// In-memory mock of the disc back for local development and browser tests —
// same routes and JSON shapes as back/routes/*.py, nothing persisted, nothing
// leaves the machine. Never talks to a real provider or database.
//
//   node tools/mock-api.mjs [--port 4190]
//   MOCK_ADMIN_TOKEN  the only admin token it accepts (default "mock-admin-token")
//   MOCK_LATENCY_MS   base delay per request (default 120; 0 for fast tests)
import http from "node:http";

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};
const PORT = Number(argOf("--port", process.env.MOCK_PORT || 4190));
const ADMIN_TOKEN = process.env.MOCK_ADMIN_TOKEN || "mock-admin-token";
const LATENCY = Number(process.env.MOCK_LATENCY_MS ?? 120);
const UPLOAD_KEY_PREFIX = "disc_mock_";
const MAX_LIMIT = 200;

// ---- state ------------------------------------------------------------------
const now = () => new Date().toISOString();
const rid = () => Math.random().toString(36).slice(2, 10);
const pid = () => "f_" + rid() + rid();

let seq = { file: 100, disc: 3, job: 0, event: 0, key: 0 };

const discs = [
  { id: 1, name: "yandex-main", accEmail: "owner@yandex.ru", discType: "yandex", authType: "oauth2", priority: 10, status: "active", lastError: null, rootFolderId: "ya-root", quota: { totalBytes: 40 * 2 ** 30, usedBytes: 0, freeBytes: 0 }, lastSyncedAt: "2026-12-20T10:00:00Z", createdAt: "2026-11-02T09:00:00Z" },
  { id: 2, name: "google.backup", accEmail: "owner@gmail.com", discType: "google", authType: "oauth2", priority: 5, status: "active", lastError: null, rootFolderId: null, quota: { totalBytes: 60 * 2 ** 30, usedBytes: 0, freeBytes: 0 }, lastSyncedAt: "2026-12-19T08:30:00Z", createdAt: "2026-11-10T12:00:00Z" },
  { id: 3, name: "mailru", accEmail: "owner@mail.ru", discType: "mailru", authType: "oauth2", priority: 1, status: "auth_error", lastError: "refresh token expired (mock)", rootFolderId: null, quota: { totalBytes: null, usedBytes: null, freeBytes: null }, lastSyncedAt: "2026-12-01T00:00:00Z", createdAt: "2026-12-05T18:00:00Z" },
];

const FILES = [
  ["report-2026.pdf", "application/pdf", 240_000, "/docs", 1, "public"],
  ["notes.txt", "text/plain", 1200, "/docs", 1, "private"],
  ["holiday.mp4", "video/mp4", 180_000_000, "/videos", 2, "private"],
  ["avatar.png", "image/png", 84_000, "/", 1, "public"],
  ["logo.svg", "image/svg+xml", 4200, "/", 1, "public"],
  ["song.mp3", "audio/mpeg", 7_500_000, "/music", 2, "private"],
  ["archive.zip", "application/zip", 52_000_000, "/", 2, "private"],
  ["data.json", "application/json", 900, "/docs/2026", 1, "private"],
  ["big-iso.img", "application/octet-stream", 4_700_000_000, "/", 1, "private"],
];
const files = [];
for (let i = 0; i < 57; i++) {
  const [filename, mimeType, sizeBytes, path, discId, visibility] = FILES[i % FILES.length];
  seq.file += 1;
  files.push({
    id: seq.file,
    publicId: pid(),
    discId,
    filename: i < FILES.length ? filename : filename.replace(/(\.[a-z0-9]+)$/, "-" + (i + 1) + "$1"),
    path,
    host: "mock-host",
    mimeType,
    sizeBytes,
    sha256: (i.toString(16).padStart(4, "0") + "").padEnd(64, "0"),
    visibility,
    status: i === 5 ? "failed" : "active",
    metadata: null,
    createdAt: new Date(Date.parse("2026-12-24T12:00:00Z") - i * 37 * 60 * 1000).toISOString(),
    updatedAt: new Date(Date.parse("2026-12-24T12:00:00Z") - i * 37 * 60 * 1000).toISOString(),
    deletedAt: null,
    bytes: Buffer.alloc(0),
  });
}
for (const d of discs) {
  if (d.quota.totalBytes) {
    d.quota.usedBytes = files.filter((f) => f.discId === d.id).reduce((s, f) => s + f.sizeBytes, 0);
    d.quota.freeBytes = Math.max(0, d.quota.totalBytes - d.quota.usedBytes);
  }
}

const jobs = [];
const events = [
  { id: ++seq.event, discId: 1, fileId: files[0].id, apiKeyId: 1, action: "upload", ok: true, message: files[0].filename, createdAt: "2026-12-24T12:00:00Z" },
  { id: ++seq.event, discId: 3, fileId: null, apiKeyId: null, action: "sync", ok: false, message: "refresh token expired (mock)", createdAt: "2026-12-23T09:00:00Z" },
];
const apiKeys = [{ id: ++seq.key, name: "mock key", host: "mock-host", key: UPLOAD_KEY_PREFIX + "seed", keyPrefix: UPLOAD_KEY_PREFIX.slice(0, -4) + "se", isActive: true, lastUsedAt: null, createdAt: "2026-12-20T10:00:00Z", revokedAt: null }];

const log = (action, ok, message, extra = {}) => events.unshift({ id: ++seq.event, discId: extra.discId ?? null, fileId: extra.fileId ?? null, apiKeyId: extra.apiKeyId ?? null, action, ok, message, createdAt: now() });

// ---- helpers ----------------------------------------------------------------
class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const isAdmin = (req) => (req.headers["x-admin-token"] || "").trim() === ADMIN_TOKEN;
const requireAdmin = (req) => {
  if (!isAdmin(req)) throw new HttpError(401, "admin_unauthorized", "A valid admin token is required.");
};
const findKey = (req) => {
  const presented = (req.headers["x-api-key"] || "").trim();
  const key = apiKeys.find((k) => k.key === presented && k.isActive && !k.revokedAt);
  if (key) key.lastUsedAt = now();
  return key || null;
};
const requireKey = (req) => {
  const key = findKey(req);
  if (!key) throw new HttpError(401, "api_key_required", "Send an API key in the X-API-Key header.");
  return key;
};

const fileJson = (f) => ({
  id: f.id,
  publicId: f.publicId,
  discId: f.discId,
  filename: f.filename,
  path: f.path,
  host: f.host,
  mimeType: f.mimeType,
  sizeBytes: f.sizeBytes,
  sha256: f.sha256,
  visibility: f.visibility,
  status: f.status,
  metadata: f.metadata,
  createdAt: f.createdAt,
  updatedAt: f.updatedAt,
  deletedAt: f.deletedAt,
  downloadUrl: "/files/" + f.publicId + "/download",
});
const discJson = (d) => ({
  id: d.id,
  name: d.name,
  accEmail: d.accEmail,
  accPassSet: false,
  discType: d.discType,
  authType: d.authType,
  rootFolderId: d.rootFolderId,
  avatarId: null,
  avatarUrl: null,
  quota: { totalBytes: d.quota.totalBytes, usedBytes: d.quota.usedBytes, freeBytes: d.quota.freeBytes },
  priority: d.priority,
  status: d.status,
  lastError: d.lastError,
  lastSyncedAt: d.lastSyncedAt,
  createdAt: d.createdAt,
  updatedAt: d.createdAt,
});
const keyJson = (k) => ({ id: k.id, name: k.name, host: k.host, keyPrefix: k.keyPrefix, isActive: k.isActive, lastUsedAt: k.lastUsedAt, createdAt: k.createdAt, revokedAt: k.revokedAt });
const jobJson = (j) => ({ id: j.id, fileId: j.fileId, sourceReplicaId: null, targetDiscId: j.targetDiscId, kind: j.kind, state: j.state, attempts: j.attempts, lastError: j.lastError, createdAt: j.createdAt, updatedAt: j.updatedAt });

const normalizePath = (raw) => {
  if (raw == null || raw === "") return "/";
  return "/" + String(raw).split("/").filter((s) => s && s !== ".").join("/");
};
const norm = (p) => (p === "/" ? "" : p);

function readBody(req, limit = 1024 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new HttpError(413, "payload_too_large", "File exceeds the upload size limit."));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

/** Minimal multipart/form-data parser (file + a few text fields). */
function parseMultipart(body, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  if (!m) throw new HttpError(400, "invalid_request", "multipart boundary missing");
  const boundary = Buffer.from("--" + (m[1] || m[2]));
  const out = { fields: {}, files: {} };
  let start = body.indexOf(boundary);
  while (start !== -1) {
    start += boundary.length;
    if (body[start] === 45 && body[start + 1] === 45) break; // closing --
    start += 2; // CRLF
    const headEnd = body.indexOf("\r\n\r\n", start);
    if (headEnd === -1) break;
    const head = body.slice(start, headEnd).toString("utf8");
    const next = body.indexOf(boundary, headEnd);
    const value = body.slice(headEnd + 4, next - 2);
    const nameM = /name="([^"]*)"/.exec(head);
    const fileM = /filename="([^"]*)"/.exec(head);
    const typeM = /content-type:\s*([^\r\n]+)/i.exec(head);
    const name = nameM ? nameM[1] : "";
    if (fileM) out.files[name] = { filename: fileM[1], mimeType: typeM ? typeM[1].trim() : "application/octet-stream", data: value };
    else out.fields[name] = value.toString("utf8");
    start = next;
  }
  return out;
}

function storeFile({ discId, filename, mimeType, bytes, visibility, path, host, existing }) {
  const d = discs.find((x) => x.id === discId);
  if (!d) throw new HttpError(404, "disc_not_found", "Disc #" + discId + " does not exist.");
  if (d.status === "disabled") throw new HttpError(409, "disc_disabled", "Disc #" + discId + " is disabled.");
  const row = existing || {
    id: ++seq.file,
    publicId: pid(),
    host,
    createdAt: now(),
    metadata: null,
    status: "active",
    deletedAt: null,
  };
  Object.assign(row, {
    discId,
    filename: filename || "file",
    path: path || "/",
    mimeType,
    sizeBytes: bytes.length,
    sha256: Buffer.from(bytes.slice(0, 64)).toString("hex").padEnd(64, "0"),
    visibility,
    bytes,
    updatedAt: now(),
  });
  if (!existing) files.unshift(row);
  if (d.quota.totalBytes) {
    d.quota.usedBytes = files.filter((f) => f.discId === d.id).reduce((s, f) => s + f.sizeBytes, 0);
    d.quota.freeBytes = Math.max(0, d.quota.totalBytes - d.quota.usedBytes);
  }
  return row;
}

// ---- route table --------------------------------------------------------------
const routes = [];
const on = (method, pattern, handler) => routes.push({ method, pattern: new RegExp("^" + pattern.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), handler });

on("GET", "/discs", () => ({ discs: discs.map(discJson) }));
on("GET", "/discs/:id", (p) => {
  const d = discs.find((x) => x.id === Number(p.id));
  if (!d) throw new HttpError(404, "disc_not_found", "Disc #" + p.id + " does not exist.");
  return { disc: discJson(d) };
});
on("POST", "/discs", (p, q, body, req) => {
  requireAdmin(req);
  const discType = String(body.discType || "").trim();
  if (!["google", "yandex", "mailru"].includes(discType)) throw new HttpError(501, "unknown_disc_type", "No provider is registered for disc type '" + discType + "'.");
  const authType = body.authType === "service_account" ? "service_account" : "oauth2";
  if (authType === "oauth2" && !body.creds?.refresh_token) throw new HttpError(400, "invalid_request", "creds.refresh_token is required for authType 'oauth2'.");
  if (authType === "service_account" && !(body.creds?.client_email && body.creds?.private_key)) throw new HttpError(400, "invalid_request", "creds.client_email and creds.private_key are required for authType 'service_account'.");
  const accEmail = (body.accEmail || "new-" + discType + "@example.test").toLowerCase();
  const d = {
    id: ++seq.disc,
    name: body.name || accEmail.split("@")[0],
    accEmail,
    discType,
    authType,
    priority: Number(body.priority) || 0,
    status: body.status === "disabled" ? "disabled" : "active",
    lastError: null,
    rootFolderId: body.rootFolderId || null,
    quota: { totalBytes: 8 * 2 ** 30, usedBytes: 0, freeBytes: 8 * 2 ** 30 },
    lastSyncedAt: now(),
    createdAt: now(),
  };
  discs.unshift(d);
  log("connect", true, accEmail, { discId: d.id });
  return [201, { disc: discJson(d) }];
});
on("PATCH", "/discs/:id", (p, q, body) => {
  const d = discs.find((x) => x.id === Number(p.id));
  if (!d) throw new HttpError(404, "disc_not_found", "Disc #" + p.id + " does not exist.");
  if (body.name != null) d.name = body.name;
  if (body.priority != null) d.priority = Number(body.priority) || 0;
  if (body.status != null) {
    if (!["active", "full", "auth_error", "disabled"].includes(body.status)) throw new HttpError(400, "invalid_request", "Field 'status' must be one of: active, full, auth_error, disabled.");
    d.status = body.status;
  }
  if (body.rootFolderId != null) d.rootFolderId = body.rootFolderId;
  if (!Object.keys(body).length) throw new HttpError(400, "invalid_request", "Nothing to change.");
  return { disc: discJson(d) };
});
on("POST", "/discs/:id/sync", (p, _q, _b, req) => {
  requireAdmin(req);
  const d = discs.find((x) => x.id === Number(p.id));
  if (!d) throw new HttpError(404, "disc_not_found", "Disc #" + p.id + " does not exist.");
  d.lastSyncedAt = now();
  if (d.status === "auth_error") {
    d.status = "active";
    d.lastError = null;
  }
  log("sync", true, null, { discId: d.id });
  return { disc: discJson(d) };
});
on("DELETE", "/discs/:id", (p, _q, _b, req) => {
  requireAdmin(req);
  const i = discs.findIndex((x) => x.id === Number(p.id));
  if (i === -1) throw new HttpError(404, "disc_not_found", "Disc #" + p.id + " does not exist.");
  const live = files.filter((f) => f.discId === discs[i].id && f.status !== "deleted").length;
  if (live) throw new HttpError(409, "disc_not_empty", "Disc #" + p.id + " still holds " + live + " file(s). Delete them first.");
  const [d] = discs.splice(i, 1);
  log("disconnect", true, d.accEmail);
  return { deleted: true, id: d.id };
});
on("POST", "/discs/:id/drain", (p, _q, _b, req) => {
  requireAdmin(req);
  const d = discs.find((x) => x.id === Number(p.id));
  if (!d) throw new HttpError(404, "disc_not_found", "Disc #" + p.id + " does not exist.");
  let queued = 0;
  for (const f of files.filter((x) => x.discId === d.id && x.status !== "deleted")) {
    const target = discs.find((x) => x.id !== d.id && x.status === "active");
    if (!target) break;
    jobs.unshift({ id: ++seq.job, fileId: f.id, targetDiscId: target.id, kind: "rebalance", state: "queued", attempts: 0, lastError: null, createdAt: now(), updatedAt: now() });
    queued++;
  }
  return { queued, blocked: 0 };
});

on("GET", "/files", (p, q) => {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), MAX_LIMIT);
  const offset = Math.max(Number(q.offset) || 0, 0);
  let rows = files.slice();
  const status = q.status && ["uploading", "active", "deleted", "failed", "all"].includes(q.status) ? q.status : null;
  if (!status) rows = rows.filter((f) => f.status !== "deleted");
  else if (status !== "all") rows = rows.filter((f) => f.status === status);
  if (q.discId) rows = rows.filter((f) => f.discId === Number(q.discId));
  if (q.visibility) rows = rows.filter((f) => f.visibility === q.visibility);
  if (q.path != null) {
    const path = normalizePath(q.path);
    const recursive = q.recursive === "1" || q.recursive === "true";
    rows = rows.filter((f) => (recursive ? norm(f.path).startsWith(norm(path)) : f.path === path));
  }
  const total = rows.length;
  return { files: rows.slice(offset, offset + limit).map(fileJson), total, limit, offset };
});
on("GET", "/files/:publicId", (p) => {
  const f = files.find((x) => x.publicId === p.publicId);
  if (!f) throw new HttpError(404, "file_not_found", "No file has that id.");
  return { file: fileJson(f) };
});
on("POST", "/files", async (p, q, _body, req, raw) => {
  const key = requireKey(req);
  if (!/multipart\/form-data/i.test(req.headers["content-type"] || "")) throw new HttpError(400, "invalid_request", "multipart/form-data required.");
  const { fields, files: parts } = parseMultipart(raw, req.headers["content-type"]);
  const part = parts.file;
  if (!part) throw new HttpError(400, "file_required", "Send the file as the multipart field 'file'.");
  // simulate the provider push: a fixed hand-shake plus ~1 ms per 400 KB (so a
  // big upload is visibly in flight and can be cancelled)
  await new Promise((r) => setTimeout(r, Math.min(8000, 1500 + part.data.length / 400_000)));
  const visibility = fields.visibility === "public" ? "public" : "private";
  const existing = q.overwrites ? files.find((x) => x.publicId === q.overwrites) : null;
  if (q.overwrites && !existing) throw new HttpError(404, "file_not_found", "No file has that id.");
  const discId = Number(fields.discId) || (discs.find((d) => d.status === "active") || {}).id;
  const row = storeFile({ discId, filename: part.filename, mimeType: part.mimeType, bytes: part.data, visibility, path: normalizePath(fields.path), host: key.host, existing });
  log("upload", true, row.filename, { discId: row.discId, fileId: row.id, apiKeyId: key.id });
  return [201, { file: fileJson(row) }];
});
on("POST", "/files/by-url", (p, _q, body, req) => {
  const key = requireKey(req);
  const url = String(body.url || "").trim();
  if (!/^https?:\/\//.test(url)) throw new HttpError(400, "invalid_url", "Field url must be an http(s) URL.");
  const visibility = body.visibility === "public" ? "public" : "private";
  const filename = decodeURIComponent((new URL(url).pathname.split("/").filter(Boolean).pop() || "index").slice(0, 255));
  const bytes = Buffer.from("fetched:" + url);
  const discId = Number(body.discId) || (discs.find((d) => d.status === "active") || {}).id;
  const row = storeFile({ discId, filename, mimeType: "application/octet-stream", bytes, visibility, path: normalizePath(body.path), host: key.host });
  log("upload", true, row.filename, { discId: row.discId, fileId: row.id, apiKeyId: key.id });
  return [201, { file: fileJson(row) }];
});
on("DELETE", "/files/:publicId", (p) => {
  const f = files.find((x) => x.publicId === p.publicId);
  if (!f) throw new HttpError(404, "file_not_found", "No file has that id.");
  f.status = "deleted";
  f.deletedAt = now();
  f.updatedAt = now();
  f.bytes = Buffer.alloc(0);
  log("delete", true, f.filename, { discId: f.discId, fileId: f.id });
  return { deleted: true, publicId: f.publicId };
});
on("GET", "/files/:publicId/download", (p, q) => {
  const f = files.find((x) => x.publicId === p.publicId);
  if (!f) throw new HttpError(404, "file_not_found", "No file has that id.");
  const inlineTypes = ["image/", "audio/", "video/", "text/plain", "application/pdf"];
  const inline = (q.inline === "1" || q.inline === "true") && inlineTypes.some((t) => f.mimeType.startsWith(t)) && !f.mimeType.startsWith("image/svg");
  const data = f.bytes.length ? f.bytes : Buffer.from("mock bytes of " + f.filename + "\n");
  return {
    raw: data,
    headers: {
      "Content-Type": f.mimeType || "application/octet-stream",
      "Content-Disposition": (inline ? "inline" : "attachment") + '; filename="' + f.filename + '"',
      "Cache-Control": f.visibility === "public" ? "public, max-age=3600" : "private, no-store",
    },
  };
});
const queue = (p, kind, req) => {
  requireAdmin(req);
  const f = files.find((x) => x.publicId === p.publicId);
  if (!f) throw new HttpError(404, "file_not_found", "No file has that id.");
  const job = { id: ++seq.job, fileId: f.id, targetDiscId: Number(kind.discId), kind: kind.kind, state: "queued", attempts: 0, lastError: null, createdAt: now(), updatedAt: now() };
  jobs.unshift(job);
  return [201, { job: jobJson(job) }];
};
on("POST", "/files/:publicId/move", (p, _q, body, req) => queue(p, { kind: "move", discId: body.discId }, req));
on("POST", "/files/:publicId/replicate", (p, _q, body, req) => queue(p, { kind: "replicate", discId: body.discId }, req));
on("GET", "/files/:publicId/replicas", (p, _q, _b, req) => {
  requireAdmin(req);
  const f = files.find((x) => x.publicId === p.publicId);
  if (!f) throw new HttpError(404, "file_not_found", "No file has that id.");
  return { replicas: [{ id: f.id * 10, fileId: f.id, discId: f.discId, sizeBytes: f.sizeBytes, sha256: f.sha256, state: "active", lastCheckedAt: null, createdAt: f.createdAt }] };
});
on("GET", "/transfers", (p, q, _b, req) => {
  requireAdmin(req);
  const limit = Number(q.limit) || 50;
  const state = q.state || null;
  return { jobs: jobs.filter((j) => !state || j.state === state).slice(0, limit).map(jobJson), limit };
});
on("POST", "/transfers/tick", (p, _q, _b, req) => {
  requireAdmin(req);
  const job = jobs.find((j) => j.state === "queued");
  if (job) {
    job.state = "done";
    job.attempts = 1;
    job.updatedAt = now();
    if (job.kind === "move") {
      const f = files.find((x) => x.id === job.fileId);
      if (f) f.discId = job.targetDiscId;
    }
  }
  return { processed: !!job };
});

on("GET", "/events", (p, q, _b, req) => {
  requireAdmin(req);
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
  const discId = q.discId ? Number(q.discId) : null;
  return { events: events.filter((e) => !discId || e.discId === discId).slice(0, limit) };
});
on("GET", "/api-keys", (p, _q, _b, req) => {
  requireAdmin(req);
  return { apiKeys: apiKeys.map(keyJson) };
});
on("POST", "/api-keys", (p, _q, body, req) => {
  requireAdmin(req);
  if (!body.name || !body.host) throw new HttpError(400, "invalid_request", "Fields 'name' and 'host' are required.");
  const key = UPLOAD_KEY_PREFIX + rid() + rid();
  const row = { id: ++seq.key, name: String(body.name), host: String(body.host), key, keyPrefix: key.slice(0, key.length - 4), isActive: true, lastUsedAt: null, createdAt: now(), revokedAt: null };
  apiKeys.unshift(row);
  return [201, { apiKey: { id: row.id, name: row.name, host: row.host, key }, notice: "The key is shown only once — store it now." }];
});
on("DELETE", "/api-keys/:id", (p, _q, _b, req) => {
  requireAdmin(req);
  const k = apiKeys.find((x) => x.id === Number(p.id));
  if (!k) throw new HttpError(404, "api_key_not_found", "API key #" + p.id + " does not exist.");
  k.isActive = false;
  k.revokedAt = now();
  return { revoked: true, id: k.id };
});

let yandexPolls = 0;
on("GET", "/auth/yandex/start", (p, _q, _b, req) => {
  requireAdmin(req);
  yandexPolls = 0;
  return { userCode: "MOCK-" + rid().toUpperCase().slice(0, 4), verificationUrl: "https://oauth.yandex.ru/device", interval: 1, deviceCode: "mock-device-" + rid() };
});
on("GET", "/auth/yandex/poll", (p, q, _b, req) => {
  requireAdmin(req);
  if (!q.device_code) throw new HttpError(400, "invalid_request", "Query parameter device_code is required.");
  yandexPolls += 1;
  if (yandexPolls < 3) return [202, { status: "pending" }];
  const d = {
    id: ++seq.disc,
    name: "fresh@yandex.ru",
    accEmail: "fresh@yandex.ru",
    discType: "yandex",
    authType: "oauth2",
    priority: 0,
    status: "active",
    lastError: null,
    rootFolderId: null,
    quota: { totalBytes: 5 * 2 ** 30, usedBytes: 0, freeBytes: 5 * 2 ** 30 },
    lastSyncedAt: now(),
    createdAt: now(),
  };
  discs.unshift(d);
  log("connect", true, d.accEmail, { discId: d.id });
  return { status: "connected", disc: discJson(d) };
});

// control endpoints for tests only
on("POST", "/__mock/reset", () => {
  jobs.length = 0;
  return { ok: true };
});
on("GET", "/__mock/jobs", () => ({ jobs: jobs.map(jobJson) }));
on("GET", "/__mock/stats", () => ({ files: files.length, jobs: jobs.length, events: events.length, discs: discs.length }));

// ---- feat host stubs ------------------------------------------------------------
// Minimal stand-ins for the feat web features the app's slots can load, served
// at /feat/<id>/<version>/js-web/ like the real host (build with
// FEAT_URL=http://127.0.0.1:<port>/feat to test the slots offline). Each one
// appends its id to window.__featLoaded — scripts run in insertion order, so
// that array shows the load order (the bus must be first).
const wrap = (id, body) => `(function(){ (window.__featLoaded = window.__featLoaded || []).push(${JSON.stringify(id)}); ${body} })();`;
const FEAT_STUBS = {
  bus: wrap("bus", `if (window.featBus) return; var servers = {}; window.__feat = { signals: [], requests: [] };
    window.featBus = {
      serve: function (name, fn) { servers[name] = fn; return function () { delete servers[name]; }; },
      request: function (name, payload) { window.__feat.requests.push({ name: name, payload: payload }); return Promise.resolve(servers[name] ? servers[name](payload) : { noHandler: true }); },
      signal: function (name) { window.__feat.signals.push(name); },
      log: function () { return window.__feat.requests.slice(); },
    };`),
  "global-loading": wrap("global-loading", `function backdrop(on) {
      var el = document.getElementById("stub-global-loading");
      if (on && !el) { el = document.createElement("div"); el.id = "stub-global-loading"; el.setAttribute("data-test", "global-loading"); el.textContent = "loading…";
        Object.assign(el.style, { position: "fixed", inset: "0", zIndex: "99999", display: "grid", placeItems: "center", background: "rgba(0,0,0,.6)", color: "#fff", fontSize: "20px" }); document.body.appendChild(el); }
      if (!on && el) el.remove();
    }
    document.addEventListener("global-loading-start", function () { backdrop(true); });
    document.addEventListener("global-loading-end", function () { backdrop(false); });`),
  "http-gate": wrap("http-gate", `if (window.featGate) return; window.__gate = { calls: [] };
    window.featGate = { request: function (url, init) { window.__gate.calls.push(url); return fetch(url, init); }, state: function () { return "idle"; } };`),
  "wake-up": wrap("wake-up", `if (customElements.get("wake-server")) return; window.__wake = { served: [] };
    customElements.define("wake-server", class extends HTMLElement {
      static get observedAttributes() { return ["target", "mode", "proxy", "project", "manual"]; }
      connectedCallback() {
        window.__wake.attrs = Object.fromEntries(this.getAttributeNames().map((n) => [n, this.getAttribute(n)]));
        // like the real element: bundles load in any order, so watch for the bus
        var self = this;
        if (!window.featBus) {
          this.__busTimer = setInterval(function () { if (window.featBus) { clearInterval(self.__busTimer); self.__unserve = self.serve(); } }, 100);
          return;
        }
        this.__unserve = this.serve();
      }
      serve() {
        var self = this;
        return window.featBus.serve("wake-up", function (payload) {
          window.__wake.served.push(payload);
          self.setAttribute("data-state", "waking"); self.textContent = "waking " + ((payload && payload.target) || "");
          return new Promise(function (resolve) { setTimeout(function () { self.setAttribute("data-state", "awake"); resolve({ awake: true, attempts: 1, elapsedMs: 600, strategy: "stub" }); }, 600); });
        });
      }
      disconnectedCallback() { if (this.__busTimer) clearInterval(this.__busTimer); if (this.__unserve) this.__unserve(); }
    });`),
  "version-display": wrap("version-display", `if (customElements.get("deploy-info")) return;
    customElements.define("deploy-info", class extends HTMLElement {
      connectedCallback() { var self = this; var src = this.getAttribute("src"); if (!src) return;
        fetch(src).then(function (r) { return r.json(); }).then(function (j) { self.textContent = "v" + (j.version || "?"); self.setAttribute("data-version", j.version || ""); self.title = (j.project || "") + "@" + (j.commit || "-"); })
          .catch(function () { self.setAttribute("data-version", "error"); }); }
    });`),
  redeploy: wrap("redeploy", `if (customElements.get("redeploy-button")) return;
    customElements.define("redeploy-button", class extends HTMLElement {
      connectedCallback() { var self = this; if (self.__button) return; self.__button = document.createElement("button"); self.__button.type = "button"; self.__button.setAttribute("data-test", "redeploy");
        self.__button.textContent = "Redeploy " + (self.getAttribute("project") || ""); self.__button.onclick = function () { self.setAttribute("data-clicked", String(Number(self.getAttribute("data-clicked") || 0) + 1)); }; self.appendChild(self.__button); }
    });`),
};

// ---- server -------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const started = Date.now();
  const url = new URL(req.url, "http://mock");
  const send = async (status, payload, extraHeaders = {}) => {
    if (LATENCY) await new Promise((r) => setTimeout(r, LATENCY));
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, X-API-Key, X-Admin-Token",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Max-Age": "600",
      ...extraHeaders,
    };
    if (payload && payload.raw) {
      res.writeHead(status, { ...headers, ...payload.headers, "Content-Length": payload.raw.length });
      res.end(payload.raw);
      return;
    }
    const body = payload == null ? "" : JSON.stringify(payload);
    res.writeHead(status, { ...headers, "Content-Type": "application/json" });
    res.end(body);
  };

  if (req.method === "OPTIONS") return send(204, null);

  // the feat host stubs: /feat/manifest.json and /feat/<id>/<version>/js-web/
  if (url.pathname === "/feat/manifest.json") return send(200, { latest: { "version-display": "v5", bus: "v1" }, stub: true });
  const featMatch = /^\/feat\/([a-z0-9-]+)\/(?:[A-Za-z0-9._-]+)\/js-web\/?$/.exec(url.pathname);
  if (featMatch) {
    const script = FEAT_STUBS[featMatch[1]];
    if (!script) return send(404, { error: "unknown_feature", message: "no stub for " + featMatch[1] });
    if (LATENCY) await new Promise((r) => setTimeout(r, LATENCY));
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    return res.end(script);
  }
  const route = routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
  if (!route) {
    console.log(new Date().toISOString().slice(11, 19), req.method, url.pathname + url.search, "404 (no route)");
    return send(404, { error: "not_found", message: "Unknown route." });
  }

  try {
    const raw = req.method === "POST" || req.method === "PATCH" || req.method === "PUT" ? await readBody(req) : Buffer.alloc(0);
    let body = null;
    if (raw.length && /application\/json/i.test(req.headers["content-type"] || "")) {
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        throw new HttpError(400, "invalid_json", "Request body is not valid JSON.");
      }
    }
    const params = route.pattern.exec(url.pathname).groups || {};
    const query = Object.fromEntries(url.searchParams);
    const out = await route.handler(params, query, body || {}, req, raw);
    if (Array.isArray(out)) return send(out[0], out[1]);
    return send(out && out.raw ? 200 : 200, out);
  } catch (err) {
    if (err instanceof HttpError) {
      const payload = { error: err.code, message: err.message };
      if (err.details != null) payload.details = err.details;
      return send(err.status, payload);
    }
    console.error("[mock] error", err);
    return send(500, { error: "internal_error", message: "Internal server error.", details: { exception: err.name, text: String(err).slice(0, 200) } });
  } finally {
    console.log(new Date(started).toISOString().slice(11, 19), req.method, url.pathname, (Date.now() - started) + "ms");
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`disc mock API on http://127.0.0.1:${PORT}  (admin token: ${ADMIN_TOKEN}, seed key: ${UPLOAD_KEY_PREFIX}seed)`);
});
