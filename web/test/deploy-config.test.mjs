// Build-time deploy config: only PUBLIC placement rows reach the bundle, and
// the slave .env (which also holds secrets) is read strictly.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_BACKEND, PUBLIC_ROWS, buildEnv, clientBuild, deployConfig, plainSlotName, readEnvRows } from "../tools/deploy-config.mjs";
import { REMOTE_NAME, remoteEntry, writeRemoteEntry } from "../tools/remote-entry.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = path.resolve(here, "..");

test("local build: served from the root, prod back as the default", () => {
  const cfg = deployConfig({});
  assert.equal(cfg.base, "/");
  assert.equal(cfg.backendUrl, DEFAULT_BACKEND);
  assert.equal(cfg.backendIsDefault, true);
  assert.equal(cfg.slot, "");
  assert.equal(cfg.featUrl, "");
});

test("VDS slot: the slot is the public path", () => {
  const cfg = deployConfig({ HST_SERVICE_DOMAIN: "VDS", HST_REVERSED_PROXY_SLOT: "disc-web" });
  assert.equal(cfg.base, "/disc-web/");
  assert.equal(cfg.slot, "disc-web");
  assert.ok(/disc-web/.test(cfg.baseWhy));
});

test("VDS slot with a matching HST_API_PREFIX row", () => {
  const cfg = deployConfig({ HST_SERVICE_DOMAIN: "vds", HST_REVERSED_PROXY_SLOT: "disc-web", HST_API_PREFIX: "/disc-web/" });
  assert.equal(cfg.base, "/disc-web/");
});

test("VDS slot whose API prefix disagrees: served from the root (serf refuses the deploy anyway)", () => {
  const cfg = deployConfig({ HST_SERVICE_DOMAIN: "vds", HST_REVERSED_PROXY_SLOT: "disc-web", HST_API_PREFIX: "/api" });
  assert.equal(cfg.base, "/");
  assert.equal(cfg.slot, "disc-web");
});

test("an explicit BASE row wins over the slot", () => {
  assert.equal(deployConfig({ BASE: "/tools/disc", HST_SERVICE_DOMAIN: "vds", HST_REVERSED_PROXY_SLOT: "disc-web" }).base, "/tools/disc/");
});

test("only VDS hostings turn the slot into a path", () => {
  const cfg = deployConfig({ HST_SERVICE_DOMAIN: "VH", HST_REVERSED_PROXY_SLOT: "disc-web" });
  assert.equal(cfg.base, "/");
  assert.equal(cfg.slot, "");
});

test("a slot must be a plain name", () => {
  assert.equal(plainSlotName("disc-web"), "disc-web");
  assert.equal(plainSlotName("disc.web_1"), "disc.web_1");
  assert.equal(plainSlotName("html"), "");
  assert.equal(plainSlotName("../etc"), "");
  assert.equal(plainSlotName("a/b"), "");
  assert.equal(plainSlotName("-x"), "");
  assert.equal(plainSlotName(""), "");
});

test("clientBuild carries public facts only", () => {
  const keys = Object.keys(clientBuild(deployConfig({})));
  assert.deepEqual(keys.sort(), ["backendUrl", "base", "builtAt", "featUrl", "publicUrl", "slot", "tag"]);
});

test("the browser build object never carries a row that is not in PUBLIC_ROWS", () => {
  // every name deployConfig reads is in the list — nothing else can leak in
  for (const name of ["BASE", "VITE_BASE", "HST_SERVICE_DOMAIN", "HST_REVERSED_PROXY_SLOT", "HST_API_PREFIX", "PRJ_BACKEND_URL", "FEAT_URL", "TAG_VERSION", "HST_DEPLOYMENT_URL"]) {
    assert.ok(PUBLIC_ROWS.includes(name), name);
  }
  assert.ok(!PUBLIC_ROWS.some((n) => /PASS|TOKEN|SECRET|KEY|PRIVATE/.test(n)), "no secret row is public");
});

test("readEnvRows: named rows only, no expansion, the environment wins", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disc-env-"));
  try {
    fs.writeFileSync(
      path.join(dir, ".env"),
      [
        "# a comment",
        "TAG_VERSION=v3.0.11.1",
        "HST_REVERSED_PROXY_SLOT=disc-web",
        "HST_API_PREFIX=/disc-web",
        'HST_SERVICE_DOMAIN="vds"',
        "PRJ_BACKEND_URL=https://back.example/",
        "HST_USER_PASS=pas$WORD-with-${TAG_VERSION}-and-quotes'\"",
        "PRJ_ENCRYPTION_KEY=deadbeef",
        "FEAT_URL=https://feat.example/",
        "MALFORMED LINE",
      ].join("\n"),
    );
    const rows = readEnvRows(dir);
    assert.equal(rows.TAG_VERSION, "v3.0.11.1");
    assert.equal(rows.HST_REVERSED_PROXY_SLOT, "disc-web");
    assert.equal(rows.HST_API_PREFIX, "/disc-web");
    assert.equal(rows.HST_SERVICE_DOMAIN, "vds");
    assert.equal(rows.PRJ_BACKEND_URL, "https://back.example/");
    assert.equal(rows.FEAT_URL, "https://feat.example/");
    // not a public row: never read, so no secret can travel through here
    assert.equal(rows.HST_USER_PASS, undefined);
    assert.equal(rows.PRJ_ENCRYPTION_KEY, undefined);
    assert.deepEqual(Object.keys(rows).sort(), ["FEAT_URL", "HST_API_PREFIX", "HST_REVERSED_PROXY_SLOT", "HST_SERVICE_DOMAIN", "PRJ_BACKEND_URL", "TAG_VERSION"]);

    // buildEnv(root) + deployConfig = the same placement facts
    const cfg = deployConfig(rows);
    assert.equal(cfg.base, "/disc-web/");
    assert.equal(cfg.backendUrl, "https://back.example");
    assert.equal(cfg.backendIsDefault, false);
    assert.equal(cfg.featUrl, "https://feat.example");
    assert.equal(cfg.tag, "v3.0.11.1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readEnvRows: the real environment wins over the file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disc-env-"));
  try {
    fs.writeFileSync(path.join(dir, ".env"), "TAG_VERSION=from-file\nFEAT_URL=https://file.example/");
    const prev = process.env.TAG_VERSION;
    process.env.TAG_VERSION = "from-env";
    try {
      const rows = readEnvRows(dir);
      assert.equal(rows.TAG_VERSION, "from-env");
      assert.equal(rows.FEAT_URL, "https://file.example/");
    } finally {
      if (prev === undefined) delete process.env.TAG_VERSION;
      else process.env.TAG_VERSION = prev;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildEnv on a checkout without .env is an empty object (local build)", () => {
  assert.deepEqual(readEnvRows(fs.mkdtempSync(path.join(os.tmpdir(), "disc-env-"))), {});
  assert.equal(typeof buildEnv(web), "object");
});

test("remote entry: one expose, shared floors the ext host can check", () => {
  const entry = remoteEntry();
  assert.equal(entry.name, "disc");
  assert.deepEqual(entry.exposes, { ".": "./remote/index.js" });
  assert.deepEqual(entry.shared, { react: "^19.0.0", "react-dom/client": "^19.0.0" });
  assert.equal(entry.name, REMOTE_NAME);
});

test("writeRemoteEntry stamps dist/remoteEntry.json", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "disc-dist-"));
  try {
    const file = writeRemoteEntry(dir);
    assert.equal(file, path.join(dir, "remoteEntry.json"));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), remoteEntry());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
