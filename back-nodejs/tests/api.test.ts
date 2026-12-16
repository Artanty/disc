import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { RowDataPacket } from 'mysql2/promise';
import { buildApp } from '../src/app.js';
import { ProviderError } from '../src/providers/errors.js';
import { applyMigrations, openMigrationConnection } from '../src/migrate.js';
import {
  call, closeHarness, fakeFeatHost, isDbConfigured, makeHarness, PING_FEATURE, startServer,
  TEST_ADMIN_TOKEN, TEST_DISC_TYPE, uploadForm,
} from './helpers.js';

const skip = isDbConfigured() ? false : 'needs PRJ_DB_* rows (back/.env)';
const ADMIN = TEST_ADMIN_TOKEN;

type Disc = { id: number; accEmail: string; status: string };
type File = { publicId: string; discId: number };

const discOf = (res: Awaited<ReturnType<typeof call>>, accEmail: string): Disc => {
  const disc = res.json.discs.find((d: Disc) => d.accEmail === accEmail);
  assert.ok(disc, `disc ${accEmail} is listed`);
  return disc;
};

/** Start the Google connect as an admin and return the state Google would echo back. */
async function beginConnect(base: string): Promise<string> {
  const start = await call(base, 'GET', `/auth/google/start?token=${ADMIN}`);
  assert.equal(start.status, 302, start.text);
  const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');
  assert.ok(state, 'the consent URL carries the state');
  return state;
}

test('disc API over HTTP: real database, fake storage provider', { skip }, async (t) => {
  const h = await makeHarness(); // purges leftover test rows; closeHarness purges again
  try {
    const migrationConn = await openMigrationConnection(h.config.db);
    await applyMigrations(migrationConn);
    await migrationConn.end();
    const app = await buildApp(h.ctx, { mountFeat: false });
    const server = await startServer(app);
    const base = server.url;

    const bytes = Buffer.from('hello disc — привет\n');
    const sha = createHash('sha256').update(bytes).digest('hex');
    let key = '';
    let keyId = 0;
    let discId = 0;
    let googleDiscId = 0;
    let bravoDiscId = 0;
    let publicId = '';

    try {
      await t.test('without a key every API route answers 401', async () => {
        const res = await call(base, 'GET', '/discs');
        assert.equal(res.status, 401);
        assert.equal(res.json.error, 'api_key_required');
        assert.equal((await call(base, 'GET', '/discs', { key: 'disc_wrong' })).json.error, 'api_key_invalid');
        assert.equal((await call(base, 'GET', '/nope')).status, 401, 'unknown routes sit behind the key too');
      });

      await t.test('an admin creates an API key; it is shown once and then works', async () => {
        const created = await call(base, 'POST', '/api-keys', { admin: ADMIN, body: { name: 'test-app', host: 'app.test' } });
        assert.equal(created.status, 201, created.text);
        assert.match(created.json.apiKey.key, /^disc_[A-Za-z0-9_-]{32}$/);
        key = created.json.apiKey.key;
        keyId = created.json.apiKey.id;
        const list = await call(base, 'GET', '/api-keys', { admin: ADMIN });
        assert.equal(list.json.apiKeys.find((k: { id: number }) => k.id === keyId).keyPrefix, key.slice(0, 12));
        assert.ok(!list.text.includes(key), 'listings never echo the plaintext key');
        assert.equal((await call(base, 'GET', '/discs', { key })).status, 200);
        assert.equal((await call(base, 'GET', '/api-keys', { key })).json.error, 'admin_unauthorized', 'a plain key is not an admin');
        assert.equal((await call(base, 'GET', '/api-keys', { key, admin: 'wrong' })).json.error, 'admin_unauthorized');
      });

      await t.test('a disc added by hand: the provider names the account', async () => {
        const res = await call(base, 'POST', '/discs', {
          admin: ADMIN,
          body: {
            discType: TEST_DISC_TYPE,
            authType: 'service_account',
            creds: { client_email: 'robot@test.invalid', private_key: 'SUPER-SECRET-KEY' },
            priority: 3,
          },
        });
        assert.equal(res.status, 201, res.text);
        const disc = res.json.disc;
        discId = disc.id;
        assert.equal(disc.accEmail, 'robot@test.invalid');
        assert.equal(disc.name, 'robot');
        assert.equal(disc.status, 'active');
        assert.equal(disc.authType, 'service_account');
        assert.equal(disc.accPassSet, false);
        assert.equal(disc.quota.totalBytes, 4096);
        assert.equal(disc.rootFolderId, null, 'a service account is not given an app folder');
        assert.ok(disc.createdAt.endsWith('Z'));
        assert.ok(Math.abs(Date.now() - Date.parse(disc.createdAt as string)) < 60_000, 'timestamps are UTC instants');

        const unknown = await call(base, 'POST', '/discs', { admin: ADMIN, body: { discType: 'yandex', creds: { refresh_token: 'x' } } });
        assert.equal(unknown.json.error, 'unknown_disc_type');
        const missing = await call(base, 'POST', '/discs', { admin: ADMIN, body: { discType: TEST_DISC_TYPE, authType: 'oauth2', creds: {} } });
        assert.equal(missing.status, 400);
      });

      await t.test('upload: stored on the disc, stamped with the host, hashed', async () => {
        const res = await call(base, 'POST', '/files', { key, raw: uploadForm(bytes, 'hello.txt', 'text/plain', { path: '/notes' }) });
        assert.equal(res.status, 201, res.text);
        const file = res.json.file;
        publicId = file.publicId;
        assert.equal(file.discId, discId);
        assert.equal(file.filename, 'hello.txt');
        assert.equal(file.path, '/notes');
        assert.equal(file.host, 'app.test');
        assert.equal(file.sizeBytes, bytes.length);
        assert.equal(file.sha256, sha);
        assert.equal(file.visibility, 'private');
        assert.match(file.publicId, /^[0-9a-f-]{36}$/);
        assert.equal(file.downloadUrl, `/files/${publicId}/download`);
        assert.ok(!('remoteFileId' in file), 'provider ids stay internal');
        assert.equal(h.provider.calls.at(-1), 'upload:/hello.txt');

        const disc = (await call(base, 'GET', `/discs/${discId}`, { key })).json.disc;
        assert.equal(disc.quota.usedBytes, bytes.length);
        assert.equal(disc.quota.freeBytes, 4096 - bytes.length);

        assert.equal((await call(base, 'POST', '/files', { key, raw: uploadForm('x', 'x.txt', 'text/plain', { discId: 'abc' }) })).status, 400);
        assert.equal((await call(base, 'POST', '/files', { key, raw: uploadForm('x', 'x.txt', 'text/plain', { discId: '999999' }) })).status, 404);
        assert.deepEqual(await readdir(h.tmpDir), [], 'the temp upload is removed');
      });

      await t.test('download returns the same bytes', async () => {
        const res = await call(base, 'GET', `/files/${publicId}/download`, { key });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-type'), 'text/plain');
        assert.equal(res.headers.get('content-disposition'), "attachment; filename=\"hello.txt\"; filename*=UTF-8''hello.txt");
        assert.equal(res.headers.get('content-length'), String(bytes.length));
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(res.headers.get('cache-control'), 'private, no-store');
        assert.ok(bytes.equals(res.bytes));
      });

      await t.test('a private file needs a key', async () => {
        assert.equal((await call(base, 'GET', `/files/${publicId}/download`)).status, 401);
        assert.equal((await call(base, 'GET', `/files/${publicId}`)).status, 401);
      });

      await t.test('another host cannot see, fetch or delete it — an admin can', async () => {
        const other = (await call(base, 'POST', '/api-keys', { admin: ADMIN, body: { name: 'test-other', host: 'other.test' } })).json.apiKey.key;
        assert.equal((await call(base, 'GET', '/files', { key: other })).json.total, 0);
        assert.equal((await call(base, 'GET', `/files/${publicId}`, { key: other })).status, 403);
        assert.equal((await call(base, 'GET', `/files/${publicId}/download`, { key: other })).status, 403);
        assert.equal((await call(base, 'DELETE', `/files/${publicId}`, { key: other })).status, 403);
        assert.equal((await call(base, 'GET', `/files/${publicId}/download`, { key: other, admin: ADMIN })).status, 200);
        assert.equal((await call(base, 'GET', '/files?host=app.test', { key: other })).json.total, 0, 'the host filter needs admin');
        assert.equal((await call(base, 'GET', '/files?host=app.test', { key: other, admin: ADMIN })).json.total, 1);
      });

      await t.test('a public file: no key to download; inline only when asked and only for safe types', async () => {
        const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        const created = await call(base, 'POST', '/files', { key, raw: uploadForm(png, 'pik.png', 'image/png', { visibility: 'public', path: '/img' }) });
        assert.equal(created.status, 201, created.text);
        const pub = created.json.file;
        assert.equal(pub.visibility, 'public');

        const res = await call(base, 'GET', `/files/${pub.publicId}/download?inline=1`);
        assert.equal(res.status, 200);
        assert.equal(res.headers.get('content-type'), 'image/png');
        assert.ok(res.headers.get('content-disposition')?.startsWith('inline;'));
        assert.match(res.headers.get('cache-control') ?? '', /public/);
        assert.ok(png.equals(res.bytes));

        const forced = await call(base, 'GET', `/files/${pub.publicId}/download`);
        assert.ok(forced.headers.get('content-disposition')?.startsWith('attachment;'));
        assert.equal((await call(base, 'GET', `/files/${pub.publicId}`)).status, 401, 'metadata still needs a key');

        const html = (await call(base, 'POST', '/files', { key, raw: uploadForm('<script>1</script>', 'a.html', 'text/html', { visibility: 'public' }) })).json.file as File;
        const evil = await call(base, 'GET', `/files/${html.publicId}/download?inline=1`);
        assert.ok(evil.headers.get('content-disposition')?.startsWith('attachment;'), 'html is never rendered inline');
      });

      await t.test('list: own host only, folder filter, bad input refused', async () => {
        assert.equal((await call(base, 'GET', '/files', { key })).json.total, 3);
        assert.equal((await call(base, 'GET', '/files?path=/notes', { key })).json.total, 1);
        assert.equal((await call(base, 'GET', '/files?path=/img', { key })).json.total, 1);
        assert.equal((await call(base, 'GET', '/files?path=/nope', { key })).json.total, 0);
        assert.equal((await call(base, 'GET', '/files?limit=2', { key })).json.files.length, 2);
        assert.equal((await call(base, 'GET', '/files?path=/a%2F..%2Fb', { key })).status, 400);
        assert.equal((await call(base, 'GET', '/files?limit=x', { key })).status, 400);
      });

      await t.test('credentials and account passwords are sealed at rest', async () => {
        const [rows] = await h.pool.query<RowDataPacket[]>('SELECT creds_enc, acc_pass_enc FROM discs WHERE id = ?', [discId]);
        assert.ok(String(rows[0]?.creds_enc).startsWith('v1.'));
        assert.ok(!String(rows[0]?.creds_enc).includes('SUPER-SECRET-KEY'));
        const sealed = await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: { accPass: 'hunter2' } });
        assert.equal(sealed.json.disc.accPassSet, true);
        assert.ok(!sealed.text.includes('hunter2'));
        const [after] = await h.pool.query<RowDataPacket[]>('SELECT acc_pass_enc FROM discs WHERE id = ?', [discId]);
        assert.ok(!String(after[0]?.acc_pass_enc).includes('hunter2'));
      });

      await t.test('Google connect: start → callback makes an oauth2 disc with an app folder', async () => {
        assert.equal((await call(base, 'GET', '/auth/google/start')).status, 401, 'the admin token is required to start');
        const forged = await call(base, 'GET', '/auth/google/callback?code=evil@test.invalid&state=forged');
        assert.equal(forged.json.error, 'invalid_oauth_state');

        const state = await beginConnect(base);
        const denied = await call(base, 'GET', `/auth/google/callback?code=alpha@test.invalid&state=${state}&error=access_denied`);
        assert.equal(denied.json.error, 'access_denied');

        const used = await call(base, 'GET', `/auth/google/callback?code=bad&state=${state}`);
        assert.equal(used.status, 400);
        assert.equal(used.json.error, 'invalid_oauth_code');

        const connect = async (code: string, json = true) => call(
          base,
          'GET',
          `/auth/google/callback?code=${code}&state=${await beginConnect(base)}`,
          { headers: json ? { accept: 'application/json' } : {} },
        );
        const first = await connect('alpha@test.invalid');
        assert.equal(first.status, 200, first.text);
        const disc = first.json.disc;
        googleDiscId = disc.id;
        assert.equal(disc.accEmail, 'alpha@test.invalid');
        assert.equal(disc.discType, 'google');
        assert.equal(disc.authType, 'oauth2');
        assert.equal(disc.status, 'active');
        assert.equal(disc.name, 'alpha');
        assert.ok(disc.rootFolderId, 'the app folder was made sure of');
        assert.ok(!first.text.includes('rt:'), 'the refresh token never leaves the database');
        assert.equal(h.oauth.exchanges, 2);

        // the same account again: the disc is refreshed, not duplicated
        assert.equal(((await connect('alpha@test.invalid')).json.disc as Disc).id, googleDiscId);

        // a browser gets a page with the account name on it
        const page = await connect('bravo@test.invalid', false);
        assert.equal(page.status, 200);
        assert.ok(page.text.startsWith('<!doctype html>'));
        assert.ok(page.text.includes('bravo@test.invalid connected'));
        bravoDiscId = discOf(await call(base, 'GET', '/discs', { key }), 'bravo@test.invalid').id;
      });

      await t.test('uploads without discId go to the highest-priority active disc', async () => {
        const res = await call(base, 'POST', '/files', { key, raw: uploadForm('auto', 'auto.txt', 'text/plain') });
        assert.equal(res.status, 201, res.text);
        assert.equal(res.json.file.discId, discId);
        assert.equal(res.json.file.path, '/');

        const explicit = await call(base, 'POST', '/files', { key, raw: uploadForm('x', 'on-google.txt', 'text/plain', { discId: String(googleDiscId) }) });
        assert.equal((explicit.json.file as File).discId, googleDiscId);
        assert.equal(h.provider.calls.at(-1), 'upload:folder:alpha@test.invalid:DISC/on-google.txt', 'goes into the app folder');
      });

      await t.test('a dead token parks the disc as auth_error, a full one as full', async () => {
        const dead = await call(base, 'GET', `/auth/google/callback?code=dead-gamma@test.invalid&state=${await beginConnect(base)}`);
        assert.equal(dead.status, 502);
        assert.equal(dead.json.error, 'disc_auth_error');
        const afterDead = await call(base, 'GET', '/discs', { key });
        assert.equal(afterDead.json.discs.some((d: Disc) => d.accEmail === 'dead-gamma@test.invalid'), false, 'nothing was stored');

        await call(base, 'PATCH', `/discs/${googleDiscId}`, { admin: ADMIN, body: { creds: { refresh_token: 'rt:dead-alpha@test.invalid' } } });
        const synced = await call(base, 'POST', `/discs/${googleDiscId}/sync`, { admin: ADMIN });
        assert.equal(synced.status, 200);
        assert.equal(synced.json.disc.status, 'auth_error');
        assert.match(synced.json.disc.lastError, /rejected/);
        assert.equal(discOf(await call(base, 'GET', '/discs', { key }), 'alpha@test.invalid').status, 'auth_error');

        h.provider.failWith = new ProviderError(507, 'disc_full', 'upload: the account has no storage left.', 'full');
        const full = await call(base, 'POST', '/files', { key, raw: uploadForm('y', 'big.bin', 'application/octet-stream') });
        assert.equal(full.status, 507);
        assert.equal(full.json.error, 'disc_full');
        const disc = (await call(base, 'GET', `/discs/${discId}`, { key })).json.disc;
        assert.equal(disc.status, 'full');
        assert.match(disc.lastError, /no storage left/);

        // full and auth_error discs are skipped: the upload lands on the one still active
        const auto = await call(base, 'POST', '/files', { key, raw: uploadForm('w', 'elsewhere.txt', 'text/plain') });
        assert.equal((auto.json.file as File).discId, bravoDiscId);

        // an admin brings a disc back by hand
        assert.equal((await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: { status: 'active' } })).json.disc.status, 'active');
        assert.equal((await call(base, 'POST', '/files', { key, raw: uploadForm('back', 'back.txt', 'text/plain', { discId: String(discId) }) })).status, 201);
      });

      await t.test('PATCH disc: name, priority, avatar, validation', async () => {
        const avatar = (await call(base, 'POST', '/files', {
          key,
          raw: uploadForm(Buffer.from('av'), 'av.png', 'image/png', { visibility: 'public', discId: String(bravoDiscId) }),
        })).json.file as File;
        const res = await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: { name: 'renamed', priority: 9, avatarId: avatar.publicId } });
        assert.equal(res.status, 200, res.text);
        assert.equal(res.json.disc.name, 'renamed');
        assert.equal(res.json.disc.priority, 9);
        assert.equal(res.json.disc.avatarId, avatar.publicId);
        assert.equal(res.json.disc.avatarUrl, `/files/${avatar.publicId}/download?inline=1`);
        assert.equal((await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: { avatarId: 'nope' } })).status, 400);
        assert.equal((await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: {} })).status, 400);
        assert.equal((await call(base, 'PATCH', `/discs/${discId}`, { admin: ADMIN, body: { status: 'bogus' } })).status, 400);
        assert.equal((await call(base, 'PATCH', `/discs/${discId}`, { body: { name: 'x' } })).status, 401);
        assert.equal((await call(base, 'PATCH', '/discs/abc', { admin: ADMIN, body: { name: 'x' } })).status, 400);
      });

      await t.test('delete: gone on the provider and in the API', async () => {
        const stored = h.provider.store.size;
        const res = await call(base, 'DELETE', `/files/${publicId}`, { key });
        assert.equal(res.status, 200);
        assert.deepEqual(res.json, { deleted: true, publicId });
        assert.equal(h.provider.store.size, stored - 1);
        assert.equal((await call(base, 'GET', `/files/${publicId}`, { key })).status, 404);
        assert.equal((await call(base, 'GET', `/files/${publicId}/download`, { key })).status, 404);
        assert.equal((await call(base, 'DELETE', `/files/${publicId}`, { key })).status, 404);
        assert.equal((await call(base, 'GET', '/files', { key })).json.files.some((f: File) => f.publicId === publicId), false);
        assert.equal((await call(base, 'GET', '/files?status=deleted', { key })).json.files.some((f: File) => f.publicId === publicId), true);
        // the quota estimate always equals the bytes of the disc's live files
        const live = await call(base, 'GET', `/files?discId=${discId}&limit=200`, { key });
        const liveBytes = live.json.files.reduce((sum: number, f: { sizeBytes: number }) => sum + f.sizeBytes, 0);
        assert.ok(live.json.total > 0, 'the disc still holds files');
        assert.equal((await call(base, 'GET', `/discs/${discId}`, { key })).json.disc.quota.usedBytes, liveBytes);
      });

      await t.test('a disc holding files cannot be removed; an empty one can', async () => {
        const blocked = await call(base, 'DELETE', `/discs/${discId}`, { admin: ADMIN });
        assert.equal(blocked.status, 409);
        assert.equal(blocked.json.error, 'disc_not_empty');

        const made = await call(base, 'POST', '/discs', {
          admin: ADMIN,
          body: { discType: TEST_DISC_TYPE, authType: 'oauth2', creds: { refresh_token: 'rt:spare@test.invalid' }, status: 'disabled' },
        });
        assert.equal(made.status, 201, made.text);
        const spare = made.json.disc as Disc;
        assert.equal(spare.status, 'disabled', 'a disc can be parked on creation');
        assert.equal((await call(base, 'POST', `/discs/${spare.id}/sync`, { admin: ADMIN })).json.disc.status, 'disabled', 'and a sync does not wake it');
        assert.equal((await call(base, 'POST', '/files', { key, raw: uploadForm('q', 'q.txt', 'text/plain', { discId: String(spare.id) }) })).status, 409);

        assert.equal((await call(base, 'DELETE', `/discs/${spare.id}`, { admin: ADMIN })).status, 200);
        assert.deepEqual(h.provider.disconnected, ['spare@test.invalid'], 'the provider is told to let go');
        assert.equal((await call(base, 'GET', `/discs/${spare.id}`, { key })).status, 404);
        assert.equal((await call(base, 'DELETE', `/discs/${spare.id}`, { admin: ADMIN })).status, 404);
      });

      await t.test('the audit trail records what happened', async () => {
        const res = await call(base, 'GET', `/events?discId=${discId}`, { admin: ADMIN });
        assert.equal(res.status, 200);
        const actions = res.json.events.map((e: { action: string }) => e.action);
        for (const action of ['connect', 'upload', 'download', 'delete']) assert.ok(actions.includes(action), action);
        assert.ok(res.json.events.every((e: { createdAt: string }) => e.createdAt.endsWith('Z')));
        assert.equal((await call(base, 'GET', '/events', { key })).status, 401);
      });

      await t.test('every route carries its openapi metadata', async () => {
        // the same walk the feat openapi feature does over app._router.stack
        const undocumented: string[] = [];
        let total = 0;
        for (const layer of app._router.stack) {
          if (!layer.route) continue;
          for (const method of Object.keys(layer.route.methods)) {
            if (method === 'head' || method === 'options') continue;
            total += 1;
            const documented = (layer.route.stack as { handle?: { openapi?: { summary?: string } } }[]).some((l) => l.handle?.openapi?.summary);
            if (!documented) undocumented.push(`${method.toUpperCase()} ${layer.route.path}`);
          }
        }
        assert.ok(total >= 16, `expected the full route table, saw ${total}`);
        assert.deepEqual(undocumented, []);
        assert.equal(app.get('openapi title'), 'disc@back');
      });

      await t.test('the MySQL session is strict: a bad ENUM value is an error, not a silent blank', async () => {
        await assert.rejects(
          h.pool.query("INSERT INTO discs (acc_email, disc_type, auth_type, creds_enc, status) VALUES ('strict@test.invalid', 'gfake', 'oauth2', 'x', 'bogus')"),
          (err: Error & { errno?: number }) => err.errno === 1265 && /Data truncated for column 'status'/.test(err.message),
        );
      });

      await t.test('revoking the key locks the door', async () => {
        assert.deepEqual((await call(base, 'DELETE', `/api-keys/${keyId}`, { admin: ADMIN })).json, { revoked: true, id: keyId });
        assert.deepEqual((await call(base, 'DELETE', `/api-keys/${keyId}`, { admin: ADMIN })).json, { revoked: false, id: keyId });
        assert.equal((await call(base, 'DELETE', '/api-keys/999999', { admin: ADMIN })).status, 404);
        assert.equal((await call(base, 'GET', '/discs', { key })).json.error, 'api_key_invalid');
      });
    } finally {
      await server.close();
    }
  } finally {
    await closeHarness(h);
  }
});

test('with HST_API_PREFIX the whole API lives under the prefix', { skip }, async () => {
  const h = await makeHarness({ prefix: '/disc' });
  try {
    // a real feat route (fetched through the vendored loader from a fake feat host) is the
    // kind of route that gets registered after the prefix middleware and must still match
    const app = await buildApp(h.ctx, {
      featLoader: {
        env: { FEAT_URL: 'https://feat.test', FEAT_PING_SLOT: 'route' },
        fetchImpl: fakeFeatHost({ ping: { src: PING_FEATURE } }),
      },
    });
    const server = await startServer(app);
    const base = server.url;
    try {
      assert.equal(h.config.google.redirectUri, 'http://localhost:3021/disc/auth/google/callback');

      const outside = await call(base, 'GET', '/ping');
      assert.equal(outside.status, 404);
      assert.equal(outside.json.error, 'not_found');
      const ping = await call(base, 'GET', '/disc/ping');
      assert.equal(ping.status, 200, ping.text);
      assert.deepEqual(ping.json, { pong: true });
      assert.equal((await call(base, 'GET', '/disc/ping?x=1')).status, 200, 'the query string survives the strip');
      // the bare prefix maps to the root, where the public home page sits: HTML, no key needed
      const home = await call(base, 'GET', '/disc/');
      assert.equal(home.status, 200, home.text);
      assert.match(home.text, /<h1>disc<\/h1>/);
      assert.equal((await call(base, 'GET', '/disc')).text, home.text);

      const key = (await call(base, 'POST', '/disc/api-keys', { admin: ADMIN, body: { name: 'test-prefix', host: 'app.test' } })).json.apiKey.key;
      assert.equal((await call(base, 'GET', '/disc/discs', { key })).status, 200);
      // every other unknown route still sits behind the key
      assert.equal((await call(base, 'GET', '/disc/nope')).status, 401);
      assert.equal((await call(base, 'GET', '/disc/nope', { key })).json.error, 'not_found');
      assert.equal((await call(base, 'GET', '/discs', { key })).status, 404, 'no sibling-prefix match');
      assert.equal((await call(base, 'GET', '/discx/discs', { key })).status, 404);
      assert.equal((await call(base, 'GET', `/disc/auth/google/start?token=${ADMIN}`)).status, 302);
    } finally {
      await server.close();
    }
  } finally {
    await closeHarness(h);
  }
});
