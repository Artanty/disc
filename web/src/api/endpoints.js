// One function per disc back route. See back/routes/*.py for the contract;
// `admin: true` sends X-Admin-Token (the back's admin routes check it even
// while its read gate is off).
import { ApiError, apiUrl, hasApiKey, request, uploadFile } from "./client.js";

const NEED_KEY = () =>
  new ApiError("Uploading needs an API key — add one in Settings.", { status: 401, code: "api_key_required" });

// ---- files -----------------------------------------------------------------
export const listFiles = (params = {}) => request("/files", { query: params });
export const getFile = (publicId) => request("/files/" + encodeURIComponent(publicId));
export const deleteFile = (publicId) => request("/files/" + encodeURIComponent(publicId), { method: "DELETE" });
export { uploadFile };

/** The server fetches the URL and stores it — how dragged links reach disc. Writes need the key. */
export function uploadByUrl({ url, discId, visibility = "private", path }) {
  if (!hasApiKey()) return Promise.reject(NEED_KEY());
  return request("/files/by-url", { method: "POST", body: { url, discId, visibility, path } }).then((b) => b.file);
}

/** Queue a transfer job (the worker drains it): move or replicate a file to another disc. */
export const transferFile = (kind, publicId, discId) =>
  request("/files/" + encodeURIComponent(publicId) + "/" + kind, { method: "POST", body: { discId }, admin: true }).then((b) => b.job);
export const listReplicas = (publicId) =>
  request("/files/" + encodeURIComponent(publicId) + "/replicas", { admin: true }).then((b) => b.replicas || []);

// ---- discs -----------------------------------------------------------------
export const listDiscs = () => request("/discs").then((b) => b.discs || []);
export const getDisc = (id) => request("/discs/" + id).then((b) => b.disc);
export const createDisc = (body) => request("/discs", { method: "POST", body, admin: true }).then((b) => b.disc);
export const updateDisc = (id, patch) => request("/discs/" + id, { method: "PATCH", body: patch, admin: true }).then((b) => b.disc);
export const syncDisc = (id) => request("/discs/" + id + "/sync", { method: "POST", admin: true }).then((b) => b.disc);
export const deleteDisc = (id) => request("/discs/" + id, { method: "DELETE", admin: true });
/** Queue a move of every live file on the disc to other discs (retiring it). */
export const drainDisc = (id) => request("/discs/" + id + "/drain", { method: "POST", admin: true });

// ---- transfers / events / keys (admin) --------------------------------------
export const listTransfers = ({ limit, state } = {}) => request("/transfers", { query: { limit, state }, admin: true });
/** Run one queued job inline (what a cron would do). */
export const tickTransfers = () => request("/transfers/tick", { method: "POST", admin: true });
export const listEvents = ({ discId, limit } = {}) => request("/events", { query: { discId, limit }, admin: true });
export const listApiKeys = () => request("/api-keys", { admin: true }).then((b) => b.apiKeys || []);
export const createApiKey = ({ name, host }) => request("/api-keys", { method: "POST", body: { name, host }, admin: true });
export const revokeApiKey = (id) => request("/api-keys/" + id, { method: "DELETE", admin: true });

// ---- connect flows -----------------------------------------------------------
/** Device-code grant: shows a user code to enter at Yandex; poll until confirmed. */
export const yandexStart = () => request("/auth/yandex/start", { admin: true });
export const yandexPoll = (deviceCode) =>
  request("/auth/yandex/poll", { query: { device_code: deviceCode }, admin: true });

/** Google's flow is a browser redirect; the admin token rides as ?token= (the back allows it there). */
export const googleStartUrl = (token) => apiUrl("/auth/google/start", token ? { token } : undefined);
