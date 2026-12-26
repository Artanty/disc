// Stored files OUT of disc. Public files stream straight from the back; private
// ones need the key/admin headers, so the browser fetches the bytes and saves
// the blob itself (the back has no signed URLs).
import { ApiError, fetchBlob, fileUrl } from "./client.js";
import { gatedFetch } from "../feat/feat-gate.js";

/** The stored bytes. `inline` asks the back for a renderable disposition (previews). */
export async function downloadBlob(file, { inline = false } = {}) {
  if (file.visibility !== "public") return fetchBlob(file, { inline });
  const res = await gatedFetch(fileUrl(file, inline ? { inline: "1" } : undefined));
  if (!res.ok) throw new ApiError("Download failed (HTTP " + res.status + ").", { status: res.status, code: "download_failed" });
  return res.blob(); // a promise — the caller awaits it
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "file";
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function downloadFile(file) {
  saveBlob(await downloadBlob(file), file.filename);
}
