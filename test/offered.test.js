// The default is the three services that matter: data, AI and email. Everything else answers 404.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, client } = require('./helpers');

let server, base, dir, key;
const call = client(() => base);

before(async () => {
  dir = setupEnv({ MASTERAPI_SERVICES: '' });
  delete process.env.MASTERAPI_SERVICES;   // the default: data, ai, mail
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Core' } })).body.apiKey;
});
after(async () => { server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('only data, AI and email are offered by default', async () => {
  const s = (await call('GET', '/api/admin/services', { admin: true })).body.data.map((x) => x.id);
  assert.deepEqual(s, ['data', 'ai', 'mail']);
  const h = (await call('GET', '/api/health')).body;
  assert.equal(h.status, 'ok');
});

test('data works; other services answer 404 with what is offered', async () => {
  assert.equal((await call('POST', '/api/v1/data/notes', { key, body: { text: 'hi' } })).status, 201);
  const kv = await call('GET', '/api/v1/kv/theme', { key });
  assert.equal(kv.status, 404);
  assert.match(kv.body.error, /Offered: data, ai, mail/);
  assert.equal((await call('POST', '/api/v1/crypto/hash', { key, body: { text: 'x' } })).status, 404);
  assert.equal((await call('GET', '/api/v1/weather?city=Cape%20Town', { key })).status, 404);
});

test('the default app has data, AI and email switched on', async () => {
  const me = (await call('GET', '/api/v1/me', { key })).body.data;
  assert.equal(me.name, 'Core');
  assert.equal(require('../src/lib/catalog').IDS.join(), 'data,ai,mail');
});
