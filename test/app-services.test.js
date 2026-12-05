// Each app chooses which services it can use; the console turns them on and off.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, client } = require('./helpers');

let server, base, dir;
const call = client(() => base);
const ALL = ['data', 'accounts', 'settings', 'files', 'docs', 'ai', 'mail', 'web', 'weather', 'currency', 'geo', 'links', 'utils', 'functions', 'crypto', 'ids', 'otp', 'agent'];

before(async () => {
  dir = setupEnv({ HF_TOKEN: '', RESEND_API_KEY: '' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the service catalog lists every service and says which need setup', async () => {
  const r = await call('GET', '/api/admin/services', { admin: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((s) => s.id), ALL);
  const ai = r.body.data.find((s) => s.id === 'ai');
  assert.equal(ai.ready, false);
  assert.match(ai.hint, /AI key/);
  assert.equal(r.body.data.find((s) => s.id === 'data').ready, true);
  assert.equal((await call('GET', '/api/admin/services')).status, 401);
});

test('a new app has every service on unless it chooses', async () => {
  const r = await call('POST', '/api/admin/apps', { admin: true, body: { name: 'All' } });
  assert.deepEqual(r.body.data.services, ALL);
  const list = (await call('GET', '/api/admin/apps', { admin: true })).body.data;
  assert.deepEqual(list.find((a) => a.id === r.body.data.id).services, ALL);
});

test('a service that is off answers 403 with a clear message; turning it on works at once', async () => {
  const r = await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Shop', services: ['data', 'settings'] } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.services, ['data', 'settings']);
  const key = r.body.apiKey, id = r.body.data.id;

  assert.equal((await call('POST', '/api/v1/data/products', { key, body: { name: 'Pen' } })).status, 201);
  assert.equal((await call('GET', '/api/data/products', { key })).status, 200);   // old path
  assert.equal((await call('PUT', '/api/v1/kv/theme', { key, body: { value: 'dark' } })).status, 200);
  assert.equal((await call('GET', '/api/v1/me', { key })).status, 200);

  const off = await call('POST', '/api/v1/auth/register', { key, body: { email: 'a@b.co', password: 'abcd1234' } });
  assert.equal(off.status, 403);
  assert.match(off.body.error, /User accounts service is turned off/);
  assert.equal((await call('GET', '/api/v1/files', { key })).status, 403);
  assert.equal((await call('POST', '/api/v1/ai/extract', { key, body: { text: 'x', schema: 'resume' } })).body.details.service, 'docs');

  // The console acts as the app with the master key: the same rule applies.
  const viaConsole = await call('GET', '/api/v1/files', { admin: false, headers: { 'x-master-key': process.env.MASTER_KEY, 'x-app-id': id } });
  assert.equal(viaConsole.status, 403);

  const p = await call('PATCH', `/api/admin/apps/${id}`, { admin: true, body: { services: ['data', 'settings', 'accounts', 'files'] } });
  assert.deepEqual(p.body.data.services, ['data', 'accounts', 'settings', 'files']);
  assert.equal((await call('POST', '/api/v1/auth/register', { key, body: { email: 'a@b.co', password: 'abcd1234' } })).status, 201);
  assert.equal((await call('GET', '/api/v1/files', { key })).status, 200);

  await call('PATCH', `/api/admin/apps/${id}`, { admin: true, body: { services: ['settings'] } });
  assert.equal((await call('GET', '/api/data/products', { key })).status, 403);
});

test('unknown services are refused', async () => {
  const r = await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Bad', services: ['data', 'teleport'] } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Unknown service: teleport/);
  assert.equal((await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Bad', services: 'data' } })).status, 400);
});

test('apps can have an icon: an emoji or a small picture', async () => {
  const png = 'data:image/png;base64,' + Buffer.from('fakepng').toString('base64');
  const a = await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Iconic', icon: '🛒' } });
  assert.equal(a.body.data.icon, '🛒');
  const p = await call('PATCH', `/api/admin/apps/${a.body.data.id}`, { admin: true, body: { icon: png } });
  assert.equal(p.body.data.icon, png);
  assert.equal((await call('GET', '/api/v1/me', { key: a.body.apiKey })).body.data.icon, png, 'apps can read their own icon');
  assert.equal((await call('PATCH', `/api/admin/apps/${a.body.data.id}`, { admin: true, body: { icon: 'data:image/svg+xml;base64,PHN2Zz4=' } })).status, 400, 'no SVG (it can carry scripts)');
  assert.equal((await call('PATCH', `/api/admin/apps/${a.body.data.id}`, { admin: true, body: { icon: 'https://x.y/z.png' } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/apps/${a.body.data.id}`, { admin: true, body: { icon: '' } })).body.data.icon, '');
});

test('the console name and icon can be changed, and are served for the browser tab and home screen', async () => {
  const def = await fetch(base + '/icon');
  assert.match(def.headers.get('content-type'), /svg/);
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');
  assert.equal((await call('PUT', '/api/admin/branding', { body: { name: 'X' } })).status, 401);
  const r = await call('PUT', '/api/admin/branding', { admin: true, body: { name: 'Duduzile API', icon: png } });
  assert.equal(r.body.data.name, 'Duduzile API');
  const icon = await fetch(base + '/icon');
  assert.equal(icon.headers.get('content-type'), 'image/png');
  const b = (await call('GET', '/api/branding')).body;
  assert.equal(b.name, 'Duduzile API');
  assert.match(b.icon, /^\/icon\?v=\d+/);
  const m = await (await fetch(base + '/manifest.webmanifest')).json();
  assert.equal(m.short_name, 'Duduzile API');
  assert.equal(m.icons[0].type, 'image/png');
  await call('PUT', '/api/admin/branding', { admin: true, body: { name: '', icon: null } });
  assert.equal((await call('GET', '/api/branding')).body.name, 'MasterAPI');
});
