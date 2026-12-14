import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DecryptError, open, seal, sealJson, openJson } from '../src/crypto.js';
import { ConfigError, loadConfig, normalizePrefix, parseEncryptionKey, prj } from '../src/config.js';
import { contentDisposition, normalizePath } from '../src/http.js';
import { HttpError } from '../src/errors.js';
import { OauthStateStore } from '../src/oauthState.js';
import { generateApiKey, safeEqual, sha256Hex } from '../src/keys.js';
import { sanitizeFilename } from '../src/services/files.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import type { StorageProvider } from '../src/providers/types.js';

const KEY = Buffer.alloc(32, 7);

test('crypto: seal/open round-trips and binds the value to its place', () => {
  const sealed = seal('{"refresh_token":"secret"}', KEY, 'disc:4:creds');
  assert.equal(open(sealed, KEY, 'disc:4:creds'), '{"refresh_token":"secret"}');
  assert.ok(sealed.startsWith('v1.'));
  assert.ok(!sealed.includes('secret'), 'plaintext must not appear in the sealed value');

  assert.throws(() => open(sealed, Buffer.alloc(32, 8), 'disc:4:creds'), DecryptError, 'another key');
  assert.throws(() => open(sealed, KEY, 'disc:5:creds'), DecryptError, 'copied to another row');
  assert.throws(() => open(sealed, KEY, 'disc:4:acc_pass'), DecryptError, 'copied to another column');
  assert.throws(() => open('garbage', KEY, 'disc:4:creds'), DecryptError, 'malformed');

  const json = openJson<{ a: number }>(sealJson({ a: 1 }, KEY, 'x'), KEY, 'x');
  assert.deepEqual(json, { a: 1 });
});

test('crypto: identical input seals differently every time (random IV)', () => {
  assert.notEqual(seal('same', KEY, 'a'), seal('same', KEY, 'a'));
});

test('config: PRJ_ row wins, unprefixed is the local fallback', () => {
  assert.equal(prj({ PRJ_DB_HOST: 'a', DB_HOST: 'b' }, 'DB_HOST'), 'a');
  assert.equal(prj({ DB_HOST: 'b' }, 'DB_HOST'), 'b');
  assert.equal(prj({ PRJ_DB_HOST: '  ' }, 'DB_HOST'), '');
  assert.equal(prj({}, 'DB_HOST'), '');
});

test('config: port order is HST_PORT, then PORT, then 3021', () => {
  const base = { PRJ_DB_HOST: 'h', PRJ_DB_DATABASE: 'd', PRJ_DB_USER: 'u', PRJ_DB_USERNAME: 'u', PRJ_ENCRYPTION_KEY: 'k' };
  assert.equal(loadConfig({ ...base, HST_PORT: '4000', PORT: '5000' }).port, 4000);
  assert.equal(loadConfig({ ...base, PORT: '5000' }).port, 5000);
  assert.equal(loadConfig(base).port, 3021);
  assert.equal(loadConfig({ ...base, PORT: 'nope' }).port, 3021);
});

test('config: missing rows are named, all at once', () => {
  assert.throws(
    () => loadConfig({}),
    (err: unknown) => err instanceof ConfigError
      && err.message.includes('PRJ_DB_HOST') && err.message.includes('PRJ_DB_DATABASE') && err.message.includes('PRJ_DB_USERNAME'),
  );
  assert.throws(() => loadConfig({ PRJ_DB_HOST: 'h', PRJ_DB_DATABASE: 'd', PRJ_DB_USERNAME: 'u' }), /PRJ_ENCRYPTION_KEY/);
});

test('config: prefix and default redirect follow the hosting prefix', () => {
  assert.equal(normalizePrefix(undefined), '');
  assert.equal(normalizePrefix('disc'), '/disc');
  assert.equal(normalizePrefix('/disc/'), '/disc');
  assert.equal(normalizePrefix('  /a/b///  '), '/a/b');

  const base = { PRJ_DB_HOST: 'h', PRJ_DB_DATABASE: 'd', PRJ_DB_USERNAME: 'u', PRJ_ENCRYPTION_KEY: 'k' };
  assert.equal(loadConfig(base).google.redirectUri, 'http://localhost:3021/auth/google/callback');
  const prefixed = loadConfig({ ...base, PRJ_BASE_URL: 'https://disc.example.com/', HST_API_PREFIX: '/disc' });
  assert.equal(prefixed.apiPrefix, '/disc');
  assert.equal(prefixed.google.redirectUri, 'https://disc.example.com/disc/auth/google/callback');
  assert.equal(loadConfig({ ...base, PRJ_GOOGLE_REDIRECT_URI: 'https://x/cb' }).google.redirectUri, 'https://x/cb');
});

test('config: encryption key accepts hex, base64 and any passphrase', () => {
  const hex = '5c467771a8c2d688e31ab2a1cbd25196267f01f6fb5303e92001b3effec75254';
  assert.deepEqual(parseEncryptionKey(hex), Buffer.from(hex, 'hex'));
  const b64 = Buffer.from(hex, 'hex').toString('base64');
  assert.deepEqual(parseEncryptionKey(b64), Buffer.from(hex, 'hex'));
  const fromPhrase = parseEncryptionKey('correct horse battery staple');
  assert.equal(fromPhrase.length, 32);
  assert.deepEqual(fromPhrase, parseEncryptionKey('correct horse battery staple'), 'stable across restarts');
});

test('http: path normalization refuses traversal', () => {
  assert.equal(normalizePath(undefined), '/');
  assert.equal(normalizePath(''), '/');
  assert.equal(normalizePath('a/b'), '/a/b');
  assert.equal(normalizePath('/a/b/'), '/a/b');
  assert.equal(normalizePath('/a//b/./c'), '/a/b/c');
  assert.equal(normalizePath('/'), '/');
  assert.throws(() => normalizePath('/a/../b'), HttpError);
  assert.throws(() => normalizePath('/a\0b'), HttpError);
});

test('http: Content-Disposition carries an ASCII fallback and the UTF-8 name', () => {
  assert.equal(contentDisposition('attachment', 'cat.jpg'), "attachment; filename=\"cat.jpg\"; filename*=UTF-8''cat.jpg");
  const russian = contentDisposition('inline', 'кот.jpg');
  assert.ok(russian.startsWith("inline; filename=\"___.jpg\"; filename*=UTF-8''"), russian);
  assert.ok(russian.endsWith(encodeURIComponent('кот.jpg')), russian);
  assert.ok(!/[^\x20-\x7e]/.test(russian), 'header must stay ASCII');
});

test('keys: generated key has a prefix, real entropy, and only its hash is comparable', () => {
  const a = generateApiKey();
  const b = generateApiKey();
  assert.match(a.key, /^disc_[A-Za-z0-9_-]{32}$/);
  assert.notEqual(a.key, b.key);
  assert.equal(a.hash, sha256Hex(a.key));
  assert.equal(a.prefix, a.key.slice(0, 12));
  assert.equal(safeEqual('x', 'x'), true);
  assert.equal(safeEqual('x', 'y'), false);
  assert.equal(safeEqual('x', 'xx'), false);
});

test('oauth state: single use, unknown and expired states refused', () => {
  const store = new OauthStateStore(60_000);
  const state = store.issue();
  assert.equal(store.consume('never-issued'), false);
  assert.equal(store.consume(state), true);
  assert.equal(store.consume(state), false, 'replay');
  const shortLived = new OauthStateStore(-1);
  const expired = shortLived.issue();
  assert.equal(shortLived.consume(expired), false);
});

test('filename: a name, not a path, and never empty', () => {
  assert.equal(sanitizeFilename('cat.jpg'), 'cat.jpg');
  assert.equal(sanitizeFilename('C:\\fakepath\\cat.jpg'), 'cat.jpg');
  assert.equal(sanitizeFilename('/tmp/cat.jpg'), 'cat.jpg');
  assert.equal(sanitizeFilename('a\u0000b\u001fc.txt'), 'abc.txt');
  assert.equal(sanitizeFilename('.\\'), 'file');
  assert.equal(sanitizeFilename('x'.repeat(400)).length, 255);
});

test('registry: only registered disc types are served', () => {
  const registry = new ProviderRegistry();
  const provider = {} as StorageProvider;
  registry.register('google', provider);
  assert.equal(registry.get('google'), provider);
  assert.equal(registry.get('yandex'), undefined);
  assert.deepEqual(registry.types(), ['google']);
});
