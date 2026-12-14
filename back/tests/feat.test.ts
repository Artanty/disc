import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { call, closeHarness, fakeFeatHost, isDbConfigured, makeHarness, PING_FEATURE, startServer, TEST_ADMIN_TOKEN } from './helpers.js';

const skip = isDbConfigured() ? false : 'needs PRJ_DB_* rows (back/.env)';

const GATE_FEATURE = `
export const kind = 'middleware';
export const middleware = (req, res, next) =>
  req.headers['x-gate'] === 'open' ? next() : res.status(402).json({ error: 'gated' });`;

test('feat backend-slots: FEAT_* rows fill the route slot and the host anchors', { skip }, async () => {
  const h = await makeHarness();
  try {
    const app = await buildApp(h.ctx, {
      featLoader: {
        env: {
          FEAT_URL: 'https://feat.test',
          FEAT_GATE_SLOT: 'pre-auth',
          FEAT_PING_SLOT: 'route',
          FEAT_BROKEN_SLOT: 'route',
          FEAT_NEVER_MOUNTS_SLOT: 'route',
        },
        fetchImpl: fakeFeatHost({
          gate: { src: GATE_FEATURE },
          ping: { src: PING_FEATURE },
          broken: { src: 'export const kind = "route"; export const routes = {};' },
          // a feature whose catalog entry demands an env row that is not set
          'never-mounts': { src: PING_FEATURE, requiredEnvs: ['FEAT_NEVER_MOUNTS_TOKEN'] },
        }),
      },
    });
    const server = await startServer(app);
    const base = server.url;
    try {
      // route slot: fetched from the feat host and registered like any host route
      const ping = await call(base, 'GET', '/ping', { headers: { 'x-gate': 'open' } });
      assert.equal(ping.status, 200, ping.text);
      assert.deepEqual(ping.json, { pong: true });

      // pre-auth anchor: the gate runs before everything that needs a token
      const gated = await call(base, 'GET', '/discs');
      assert.equal(gated.status, 402);
      assert.equal(gated.json.error, 'gated');

      const open = { 'x-gate': 'open' };
      const key = (await call(base, 'POST', '/api-keys', { admin: TEST_ADMIN_TOKEN, headers: open, body: { name: 'test-feat', host: 'app.test' } })).json.apiKey?.key;
      assert.ok(key, 'an open gate lets admin traffic through');
      assert.equal((await call(base, 'GET', '/discs', { key, headers: open })).status, 200);

      // silent-fail: the broken feature and the one with a missing env row were skipped, the host is fine
      assert.equal((await call(base, 'GET', '/ping', { headers: open })).status, 200);
    } finally {
      await server.close();
    }
  } finally {
    await closeHarness(h);
  }
});
