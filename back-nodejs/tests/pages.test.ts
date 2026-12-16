import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';
import { call, closeHarness, isDbConfigured, makeHarness, startServer } from './helpers.js';

const skip = isDbConfigured() ? false : 'needs PRJ_DB_* rows (back/.env)';

const LIMITED_USE = 'adhere to the Google API Services User Data Policy, including the Limited Use requirements';

/** What a reader sees: tags dropped, line breaks inside the source collapsed. */
const visibleText = (html: string): string => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

test('public pages: home and privacy are HTML, need no key, and honour the prefix', { skip }, async () => {
  const h = await makeHarness({ prefix: '/disc' });
  try {
    const app = await buildApp(h.ctx, { mountFeat: false });
    const server = await startServer(app);
    const base = server.url;
    try {
      const home = await call(base, 'GET', '/disc/');
      assert.equal(home.status, 200, home.text);
      assert.match(home.headers.get('content-type') ?? '', /^text\/html/);
      assert.match(home.text, /<h1>disc<\/h1>/);
      assert.ok(home.text.includes('href="/disc/privacy"'), 'links to the privacy policy under the prefix');
      assert.ok(!home.text.includes('{{base}}'), 'no placeholder left in the page');

      // the prefix without its trailing slash is the same page
      const bare = await call(base, 'GET', '/disc');
      assert.equal(bare.status, 200, bare.text);
      assert.equal(bare.text, home.text);

      const privacy = await call(base, 'GET', '/disc/privacy');
      assert.equal(privacy.status, 200, privacy.text);
      assert.match(privacy.headers.get('content-type') ?? '', /^text\/html/);
      assert.ok(visibleText(privacy.text).includes(LIMITED_USE), 'carries the Limited Use disclosure');
      assert.ok(privacy.text.includes('href="/disc/"'), 'links back home under the prefix');

      // around the pages the API contract is unchanged: outside the prefix is a JSON 404, and an
      // unknown route under it still sits behind the key
      const outside = await call(base, 'GET', '/');
      assert.equal(outside.status, 404);
      assert.equal(outside.json.error, 'not_found');
      const unknown = await call(base, 'GET', '/disc/nope');
      assert.equal(unknown.status, 401);
      assert.equal(unknown.json.error, 'api_key_required');
    } finally {
      await server.close();
    }
  } finally {
    await closeHarness(h);
  }
});
