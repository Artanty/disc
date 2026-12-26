// Pure helpers: URL/query (router), formatting, settings normalisation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { intOr, normalizePath, parentPath, parseLocation, parseQuery, queryInt, stringifyQuery, toHref } from "../src/core/router.js";
import { escapeRegex, fileKind, fmtSize, isPreviewable, nameFromUrl, pct, readTextHead, timeAgo } from "../src/core/format.js";
import { normalizeSettings, parseSettings, SETTINGS_KEY } from "../src/core/settings.js";

// ---- core/router.js -----------------------------------------------------------
test("query round-trip keeps strings and repeated keys", () => {
  const q = parseQuery("discId=3&path=%2Fphotos%2F2026&q=a%26b&tag=x&tag=y&flag");
  assert.deepEqual(q, { discId: "3", path: "/photos/2026", q: "a&b", tag: ["x", "y"], flag: "" });
  assert.equal(stringifyQuery({ discId: "3", path: "/photos/2026", q: "a&b", tag: ["x", "y"] }), "?discId=3&path=%2Fphotos%2F2026&q=a%26b&tag=x&tag=y");
});

test("stringifyQuery drops empty, null and undefined (no filter = no key)", () => {
  assert.equal(stringifyQuery({ a: undefined, b: null, c: "", d: 0, e: false }), "?d=0&e=false");
  assert.equal(stringifyQuery({}), "");
  assert.equal(stringifyQuery(null), "");
});

test("parseLocation: hash or path, with or without query", () => {
  assert.deepEqual(parseLocation("#/files?discId=1"), { path: "/files", query: { discId: "1" } });
  assert.deepEqual(parseLocation("/files"), { path: "/files", query: {} });
  assert.deepEqual(parseLocation(""), { path: "/", query: {} });
  assert.deepEqual(parseLocation("#/"), { path: "/", query: {} });
  assert.deepEqual(parseLocation("files?x=1"), { path: "/files", query: { x: "1" } });
  assert.equal(normalizePath("/a/b/"), "/a/b");
  assert.equal(normalizePath("files"), "/files");
  assert.equal(normalizePath("///"), "/");
});

test("toHref", () => {
  assert.equal(toHref("/files", { discId: 3 }), "/files?discId=3");
  assert.equal(toHref("files", {}), "/files");
});

test("parentPath", () => {
  assert.equal(parentPath("/photos/2024"), "/photos");
  assert.equal(parentPath("/photos"), "/");
  assert.equal(parentPath("/"), "/");
  assert.equal(parentPath(""), "/");
});

test("queryInt / intOr", () => {
  assert.equal(queryInt({ offset: "40" }, "offset", 0), 40);
  assert.equal(queryInt({}, "offset", 0), 0);
  assert.equal(queryInt({ offset: "abc" }, "offset", 7), 7);
  assert.equal(intOr("50", 50, 1, 200), 50);
  assert.equal(intOr("999", 50, 1, 200), 200);
  assert.equal(intOr("0", 50, 1, 200), 1);
  assert.equal(intOr(undefined, 50, 1, 200), 50);
});

// ---- core/format.js -----------------------------------------------------------
test("fmtSize", () => {
  assert.equal(fmtSize(0), "0 B");
  assert.equal(fmtSize(1023), "1023 B");
  assert.equal(fmtSize(1024), "1.0 KiB");
  assert.equal(fmtSize(1536), "1.5 KiB");
  assert.equal(fmtSize(10 * 1024 * 1024), "10.0 MiB");
  assert.equal(fmtSize(123 * 1024 * 1024), "123 MiB");
  assert.equal(fmtSize(4.7 * 1024 ** 3), "4.7 GiB");
  assert.equal(fmtSize(null), "");
  assert.equal(fmtSize("abc"), "");
});

test("timeAgo", () => {
  const now = Date.parse("2026-12-26T12:00:00Z");
  assert.equal(timeAgo(new Date(now - 3 * 1000).toISOString(), now), "just now");
  assert.equal(timeAgo(new Date(now - 42 * 1000).toISOString(), now), "42s ago");
  assert.equal(timeAgo(new Date(now - 5 * 60 * 1000).toISOString(), now), "5m ago");
  assert.equal(timeAgo(new Date(now - 3 * 3600 * 1000).toISOString(), now), "3h ago");
  assert.equal(timeAgo(new Date(now - 2 * 86400 * 1000).toISOString(), now), "2d ago");
  assert.equal(timeAgo(null), "—");
  assert.equal(timeAgo("garbage"), "—");
});

test("fileKind / isPreviewable", () => {
  assert.equal(fileKind("image/png"), "image");
  assert.equal(fileKind("", "movie.mkv"), "video");
  assert.equal(fileKind("", "song.flac"), "audio");
  assert.equal(fileKind("application/pdf"), "pdf");
  assert.equal(fileKind("text/csv"), "text");
  assert.equal(fileKind("application/zip"), "archive");
  assert.equal(fileKind("application/octet-stream", "x.bin"), "other");
  assert.equal(isPreviewable("image/png", "a.png"), true);
  // the back refuses to inline SVG (it can carry script)
  assert.equal(isPreviewable("image/svg+xml", "a.svg"), false);
  assert.equal(isPreviewable("application/zip", "a.zip"), false);
  assert.equal(isPreviewable("video/mp4", "a.mp4"), true);
});

test("nameFromUrl", () => {
  assert.equal(nameFromUrl("https://example.com/a/b/c%20d.jpg?x=1"), "c d.jpg");
  assert.equal(nameFromUrl("https://example.com"), "example.com");
  assert.equal(nameFromUrl("not a url"), "not a url");
});

test("pct / escapeRegex", () => {
  assert.equal(pct(25, 200), 13);
  assert.equal(pct(300, 200), 100);
  assert.equal(pct(1, 0), null);
  assert.equal(escapeRegex("https://disc.example.com"), "https://disc\\.example\\.com");
});

// ---- core/settings.js ---------------------------------------------------------
test("settings: junk is dropped, the build's backend is the fallback", () => {
  const clean = normalizeSettings({ baseUrl: "https://back.example/", apiKey: " k ", adminToken: 42, theme: "solarized", junk: 1 });
  assert.deepEqual(clean, { baseUrl: "https://back.example", apiKey: "k", adminToken: "", theme: "auto" });
  const fallback = normalizeSettings({ baseUrl: "javascript:alert(1)", theme: "light" });
  assert.equal(fallback.baseUrl, normalizeSettings({}).baseUrl);
  assert.equal(fallback.theme, "light");
  assert.equal(parseSettings("{not json").theme, "auto");
  assert.equal(parseSettings(null).apiKey, "");
  assert.equal(parseSettings('{"theme":"dark","apiKey":"x"}').apiKey, "x");
  assert.equal(SETTINGS_KEY, "disc.remote.settings");
});

test("readTextHead: a glance at a text file, bounded", async () => {
  assert.deepEqual(await readTextHead(new Blob(["hello disc\n"])), { text: "hello disc\n", truncated: false });
  assert.deepEqual(await readTextHead(new Blob(["abcdef"]), 3), { text: "abc", truncated: true });
  assert.deepEqual(await readTextHead(new Blob([]), 3), { text: "", truncated: false });
});
