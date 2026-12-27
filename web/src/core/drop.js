// Getting files and links INTO the upload queue.
import { nameFromUrl } from "./format.js";

const isHttpUrl = (s) => /^https?:\/\/\S+$/i.test(String(s || "").trim());

/**
 * Upload items out of a drop's DataTransfer. Files come straight from the OS;
 * links/images dragged from a page arrive as text flavors (text/uri-list, or an
 * HTML fragment with an <img src> / <a href>).
 */
export function itemsFromDataTransfer(dt) {
  const out = [];
  if (!dt) return out;
  if (dt.files && dt.files.length) {
    for (const f of dt.files) {
      out.push({ kind: "file", file: f, name: f.name, size: f.size, mime: f.type });
    }
    return out;
  }
  // Images dragged off a page (Google Images etc.) arrive as an HTML fragment
  // with <img src>; the uri-list alongside it is the wrapping PAGE's link.
  // The <img> is what the user visually dragged — it wins over the uri-list.
  const html = dt.getData("text/html");
  if (html && typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const img = doc.querySelector("img[src]");
    const imgSrc = img ? img.getAttribute("src") : "";
    if (isHttpUrl(imgSrc)) {
      out.push({ kind: "url", url: imgSrc, name: nameFromUrl(imgSrc), size: null, mime: "" });
      return out;
    }
  }
  const uri = (dt.getData("text/uri-list") || dt.getData("text/plain") || "").trim();
  if (isHttpUrl(uri)) {
    // a uri-list carries one URL per line; comments start with '#'
    for (const line of uri.split(/\r?\n/)) {
      const url = line.trim();
      if (isHttpUrl(url)) out.push({ kind: "url", url, name: nameFromUrl(url), size: null, mime: "" });
    }
    return out;
  }
  if (html && typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const link = doc.querySelector("a[href]");
    const href = link ? link.getAttribute("href") : "";
    if (isHttpUrl(href)) out.push({ kind: "url", url: href, name: nameFromUrl(href), size: null, mime: "" });
  }
  return out;
}

/** Upload items out of a paste event: clipboard files, else a pasted link. */
export function itemsFromClipboard(clipboardData) {
  const out = [];
  if (!clipboardData) return out;
  for (const f of clipboardData.files || []) {
    out.push({ kind: "file", file: f, name: f.name, size: f.size, mime: f.type });
  }
  if (out.length) return out;
  const text = (clipboardData.getData("text/plain") || "").trim();
  if (isHttpUrl(text)) {
    out.push({ kind: "url", url: text, name: nameFromUrl(text), size: null, mime: "" });
  }
  return out;
}

export const isUrl = isHttpUrl;
