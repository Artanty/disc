// The upload queue lives outside React on purpose: uploads keep running (and
// reporting) while the user navigates between views, and coming back shows
// the same progress. At most two uploads run at once — uploads are long and
// provider-bound, a burst would only queue on the server.
import { useSyncExternalStore } from "../react.js";
import { uploadByUrl, uploadFile } from "../api/endpoints.js";
import { hasApiKey } from "../api/client.js";
import { invalidateDiscs } from "./discsStore.js";
import { toast } from "./toast.js";

const MAX_ACTIVE = 2;

let items = [];
let seq = 0;
let active = 0;
const waiting = [];
const controllers = new Map();
const listeners = new Set();

function emit() {
  for (const fn of listeners) fn();
}

function patch(id, changes) {
  items = items.map((it) => (it.id === id ? { ...it, ...(typeof changes === "function" ? changes(it) : changes) } : it));
  emit();
}

/** New queue entries; each carries its own target (copied from the defaults). */
export function addUploads(list, defaults) {
  const created = list.map((x) => ({
    id: ++seq,
    kind: x.kind,
    file: x.file || null,
    url: x.url || "",
    name: x.name || (x.file ? x.file.name : "link"),
    size: x.size ?? null,
    mime: x.mime || "",
    discId: defaults.discId || "",
    visibility: defaults.visibility || "private",
    path: defaults.path || "/",
    status: "queued",
    progress: 0,
    error: null,
    result: null,
  }));
  items = [...items, ...created];
  emit();
  return created;
}

export function patchUpload(id, changes) {
  patch(id, changes);
}

export function removeUpload(id) {
  cancelUpload(id);
  items = items.filter((it) => it.id !== id);
  emit();
}

export function clearFinished() {
  items = items.filter((it) => it.status === "queued" || it.status === "uploading");
  emit();
}

/** Only a multipart upload can really be cancelled (it does not pass through the feat gate). */
export function cancelUpload(id) {
  const item = items.find((it) => it.id === id);
  if (!item) return;
  const i = waiting.indexOf(id);
  if (i !== -1) waiting.splice(i, 1);
  if (item.kind === "file" && controllers.has(id)) controllers.get(id).abort();
  else if (item.status === "uploading") patch(id, { status: "cancelled", progress: 0 });
  else if (item.status === "queued") patch(id, { status: "cancelled" });
}

export function cancelAllUploads() {
  for (const it of items) {
    if (it.status === "queued" || it.status === "uploading") cancelUpload(it.id);
  }
}

export function retryUpload(id) {
  const item = items.find((it) => it.id === id);
  if (!item || item.status === "uploading") return;
  patch(id, { status: "queued", error: null, progress: 0 });
  startUploads([id]);
}

/** Queue ids for upload (deduped; running/finished items are skipped). */
export function startUploads(ids) {
  if (!hasApiKey()) {
    toast.warn("Uploading needs an API key — add one in Settings.");
    return;
  }
  for (const id of ids) {
    const item = items.find((it) => it.id === id);
    if (!item || item.status === "uploading" || item.status === "done") continue;
    if (item.status !== "queued") patch(id, { status: "queued", error: null, progress: 0 });
    if (!waiting.includes(id)) waiting.push(id);
  }
  pump();
}

export function startAllPending() {
  startUploads(items.filter((it) => it.status === "queued" || it.status === "error" || it.status === "cancelled").map((it) => it.id));
}

async function execute(id) {
  const item = items.find((it) => it.id === id);
  if (!item || item.status !== "queued") return;
  const controller = new AbortController();
  if (item.kind === "file") controllers.set(id, controller);
  patch(id, { status: "uploading", progress: 0, error: null });
  try {
    const target = {
      discId: item.discId ? Number(item.discId) : undefined,
      visibility: item.visibility,
      path: item.path || "/",
    };
    const file =
      item.kind === "url"
        ? await uploadByUrl({ url: item.url, ...target })
        : await uploadFile({
            file: item.file,
            ...target,
            signal: controller.signal,
            onProgress: (loaded, total) => {
              if (total) patch(id, { progress: Math.min(1, loaded / total) });
            },
          });
    patch(id, { status: "done", progress: 1, result: file, name: file?.filename || item.name });
    invalidateDiscs();
  } catch (error) {
    if (error?.name === "AbortError") patch(id, { status: "cancelled", progress: 0 });
    else {
      patch(id, { status: "error", error });
      toast.error(error);
    }
  } finally {
    controllers.delete(id);
  }
}

function pump() {
  while (active < MAX_ACTIVE && waiting.length) {
    const id = waiting.shift();
    const item = items.find((it) => it.id === id);
    if (!item || item.status !== "queued") continue;
    active++;
    execute(id).finally(() => {
      active--;
      pump();
    });
  }
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const getSnapshot = () => items;

/** The queue outside React (tests, other modules). */
export function getUploads() {
  return items;
}

export function useUploads() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Tests only. */
export function resetUploadQueue() {
  cancelAllUploads();
  items = [];
  waiting.length = 0;
  active = 0;
  emit();
}
