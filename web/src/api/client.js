// disc back API client. The server URL and keys come from the settings store
// (localStorage), so they survive remounts and are editable in Settings.
//
// Auth headers follow the back's contract: X-API-Key on every call (reads are
// public while the back's gate is off; uploads and private files need the key),
// X-Admin-Token only on the admin routes that check it.
import { getSettings } from "../store/settingsStore.js";
import { gatedFetch } from "../feat/feat-gate.js";
import { isAbort } from "../core/format.js";
import { stringifyQuery } from "../core/router.js";

export class ApiError extends Error {
  constructor(message, { status = 0, code = "error", details = null } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const NETWORK_MESSAGE =
  "The disc server is not answering. Check the server URL in Settings, or your connection.";

export function hasApiKey() {
  return !!getSettings().apiKey;
}

export function hasAdmin() {
  return !!getSettings().adminToken;
}

/**
 * Absolute URL of a back route. Idempotent: a path is prefixed with the server
 * base, an absolute URL (file.downloadUrl may be either) is kept as it is.
 */
export function apiUrl(path, query) {
  const p = String(path || "");
  const absolute = /^https?:\/\//i.test(p);
  const base = absolute ? "" : getSettings().baseUrl.replace(/\/+$/, "") + (p.startsWith("/") ? "" : "/");
  return base + p + stringifyQuery(query);
}

/** The back returns file.downloadUrl as a path ("/files/<id>/download") — prefix the server. */
export function fileUrl(file, query) {
  return apiUrl(file.downloadUrl || "/files/" + encodeURIComponent(file.publicId) + "/download", query);
}

function buildHeaders({ admin = false, json = false, extra } = {}) {
  const s = getSettings();
  const headers = { Accept: "application/json" };
  if (s.apiKey) headers["X-API-Key"] = s.apiKey;
  if (admin && s.adminToken) headers["X-Admin-Token"] = s.adminToken;
  if (json) headers["Content-Type"] = "application/json";
  return Object.assign(headers, extra);
}

async function readJson(res) {
  const text = await res.text().catch(() => "");
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function fromResponse(status, payload) {
  return new ApiError(payload?.message || "HTTP " + status, {
    status,
    code: payload?.error || "http_error",
    details: payload?.details ?? null,
  });
}

/**
 * JSON call. raw: true returns the Response (for blobs).
 * No client-side timeout and no AbortSignal on purpose (see feat-gate.js):
 * callers ignore stale results instead of cancelling them.
 */
export async function request(path, { method = "GET", query, body, admin = false, headers, raw = false } = {}) {
  const url = apiUrl(path, query);
  const isFormData = typeof FormData !== "undefined" && body instanceof FormData;
  const init = {
    method,
    headers: buildHeaders({ admin, extra: headers, json: body !== undefined && !isFormData && typeof body !== "string" }),
  };
  if (body !== undefined) init.body = isFormData || typeof body === "string" ? body : JSON.stringify(body);

  let res;
  try {
    res = await gatedFetch(url, init);
  } catch (err) {
    if (isAbort(err)) throw err;
    if (err?.code === "FEAT_GATE_RECOVERY_FAILED") {
      throw new ApiError("The disc server did not wake up. Try again in a minute.", { code: "server_unreachable" });
    }
    throw new ApiError(NETWORK_MESSAGE, { code: "network_error" });
  }
  if (raw) return res;
  const payload = await readJson(res);
  if (!res.ok) throw fromResponse(res.status, payload);
  return payload;
}

/** Fetch a stored file's bytes as a Blob (private files go with the headers). */
export async function fetchBlob(file, { inline = true } = {}) {
  const res = await request(fileUrl(file, inline ? { inline: "1" } : undefined), {
    admin: true,
    raw: true,
    headers: { Accept: "*/*" },
  });
  if (!res.ok) throw fromResponse(res.status, await readJson(res));
  return res.blob(); // Promise<Blob>
}

const abortError = () => new DOMException("Aborted", "AbortError");

/**
 * Multipart upload over XHR (fetch cannot report progress). Resolves with the
 * stored file row. `signal` really cancels: XHR does not pass through the feat
 * gate, so an abort is just an abort. Uploads always need an API key — the back
 * refuses anonymous writes even while its read gate is off.
 */
export function uploadFile({ file, discId, visibility = "private", path = "/", overwrites, onProgress, signal }) {
  if (!hasApiKey()) {
    return Promise.reject(new ApiError("Uploading needs an API key — add one in Settings.", { status: 401, code: "api_key_required" }));
  }
  const url = apiUrl("/files", overwrites ? { overwrites } : undefined);
  const form = new FormData();
  form.append("file", file, file.name);
  if (discId) form.append("discId", String(discId));
  if (visibility) form.append("visibility", visibility);
  if (path) form.append("path", path || "/");

  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = (fn, arg) => {
      signal?.removeEventListener("abort", onAbort);
      fn(arg);
    };
    xhr.open("POST", url);
    for (const [key, value] of Object.entries(buildHeaders())) xhr.setRequestHeader(key, value);
    if (onProgress && xhr.upload) {
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
      };
    }
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText || "null");
      } catch {
        data = null; // an edge error page (nginx 413/504) is HTML
      }
      if (xhr.status >= 200 && xhr.status < 300) return done(resolve, data?.file ?? data);
      const error = fromResponse(xhr.status, data);
      if (xhr.status === 504) {
        // the known big-upload shape: the provider push outlives the edge timeout
        error.message = "Gateway time-out — the upload ran past the server edge's limit (large files).";
      } else if (xhr.status === 413 && !data) {
        error.message = "File exceeds the upload size limit.";
      }
      done(reject, error);
    };
    xhr.onerror = () =>
      done(
        reject,
        // a cut upload connection is usually the edge refusing the body size
        new ApiError("The upload connection was closed before the server answered — the file may be too large for the server edge, or the network dropped.", {
          code: "network_error",
        }),
      );
    xhr.onabort = () => done(reject, abortError());
    xhr.send(form);
  });
}
