// Formatting and small pure helpers shared by the views (node-testable).

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

export function fmtSize(n) {
  if (n == null || n === "" || Number.isNaN(Number(n))) return "";
  let v = Number(n);
  if (v < 1024) return v + " B";
  let i = 0;
  do {
    v /= 1024;
    i++;
  } while (v >= 1024 && i < UNITS.length - 1);
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + " " + UNITS[i];
}

export function fmtBytesExact(n) {
  return n == null ? "" : Number(n).toLocaleString("en-US") + " B";
}

function toDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function fmtDate(value) {
  const d = toDate(value);
  return d ? d.toLocaleString() : "—";
}

export function timeAgo(value, now = Date.now()) {
  const d = toDate(value);
  if (!d) return "—";
  const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return s + "s ago";
  const m = Math.round(s / 60);
  if (m < 60) return m + "m ago";
  const h = Math.round(m / 60);
  if (h < 24) return h + "h ago";
  const days = Math.round(h / 24);
  if (days < 30) return days + "d ago";
  return fmtDate(value);
}

export function truncate(s, max = 60) {
  s = String(s ?? "");
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function pct(used, total) {
  if (!total || total <= 0) return null;
  return clamp(Math.round((Number(used || 0) / Number(total)) * 100), 0, 100);
}

const TYPE_ICONS = {
  image: "🖼",
  video: "🎬",
  audio: "🎵",
  pdf: "📄",
  text: "📝",
  archive: "🗜",
  other: "📦",
};

/** Coarse file kind from mime type / name — drives the row icon and previews. */
export function fileKind(mime = "", name = "") {
  const m = String(mime).toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("text/")) return "text";
  if (/zip|tar|rar|7z|gzip|compressed/.test(m)) return "archive";
  const n = String(name).toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|avif|heic|bmp)$/.test(n)) return "image";
  if (/\.(mp4|mkv|webm|mov|avi|m4v)$/.test(n)) return "video";
  if (/\.(mp3|flac|ogg|wav|m4a|aac)$/.test(n)) return "audio";
  if (/\.pdf$/.test(n)) return "pdf";
  if (/\.(txt|md|csv|json|log|xml|yml|yaml|html|js|ts|py|sh)$/.test(n)) return "text";
  if (/\.(zip|tar|gz|tgz|rar|7z|bz2|xz)$/.test(n)) return "archive";
  return "other";
}

export function iconFor(mime, name) {
  return TYPE_ICONS[fileKind(mime, name)] || TYPE_ICONS.other;
}

/** Inline preview is offered for these kinds (the back streams them `inline`). */
export function isPreviewable(mime, name) {
  const m = String(mime).toLowerCase();
  if (m === "image/svg+xml") return false; // the back refuses to inline SVG
  return ["image", "video", "audio", "pdf", "text"].includes(fileKind(m, name));
}

const PROVIDERS = { google: "Google Drive", yandex: "Yandex Disk", mailru: "Mail.ru Cloud" };

export function providerLabel(type) {
  return PROVIDERS[String(type || "").toLowerCase()] || String(type || "unknown");
}

const DISC_STATUS = {
  active: ["ok", "active"],
  full: ["warn", "full"],
  auth_error: ["err", "auth error"],
  disabled: ["muted", "disabled"],
};

export function discStatus(status) {
  return DISC_STATUS[status] || ["muted", status || "unknown"];
}

const JOB_STATES = {
  queued: ["muted", "queued"],
  copying: ["busy", "copying"],
  verifying: ["busy", "verifying"],
  cleanup: ["busy", "cleanup"],
  done: ["ok", "done"],
  failed: ["err", "failed"],
  cancelled: ["muted", "cancelled"],
};

export function jobState(state) {
  return JOB_STATES[state] || ["muted", state || "unknown"];
}

/** Filename guess for a dragged link (the back re-derives it anyway). */
export function nameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : u.hostname;
  } catch {
    return String(url || "");
  }
}

const EXT_MIME = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", avif: "image/avif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", pdf: "application/pdf", txt: "text/plain",
  json: "application/json", zip: "application/zip",
};

export function mimeFromUrl(url) {
  const ext = (nameFromUrl(url).split(".").pop() || "").toLowerCase();
  return EXT_MIME[ext] || "";
}

/** First `max` bytes of a text blob as text (never more is read into memory). */
export async function readTextHead(blob, max = 256 * 1024) {
  const head = blob.slice(0, max);
  const text = await head.text();
  return { text, truncated: blob.size > max };
}

export function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

export function isAbort(err) {
  return !!err && (err.name === "AbortError" || err?.code === "ABORT_ERR");
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}
