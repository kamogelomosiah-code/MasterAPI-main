// Easier ways to connect, and the speed and phone-friendly extras.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, hf;
const call = client(() => base);

before(async () => {
  hf = await mockServer((req, b, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Hello from the model' } }] }));
  });
  dir = setupEnv({ HF_TOKEN: 'hf-good', HF_API_URL: hf.url + '/v1/chat/completions', HF_MODEL: 'test/model' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Connect app' } })).body.apiKey;
});
after(async () => { server.close(); hf.server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('the app key works as Authorization: Bearer, ?key= and on the short /v1 path', async () => {
  let r = await fetch(base + '/api/v1/me', { headers: { authorization: `Bearer ${key}` } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).data.name, 'Connect app');
  r = await fetch(`${base}/v1/data/notes?key=${key}`);
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).data, []);
  r = await fetch(base + '/v1/me');
  assert.equal(r.status, 401);
});

test('a user token goes in X-User-Token when Authorization carries the app key', async () => {
  const reg = await call('POST', '/api/v1/auth/register', { key, body: { email: 'kim@example.com', password: 'secret123' } });
  const h = { authorization: `Bearer ${key}`, 'x-user-token': reg.body.token, 'content-type': 'application/json' };
  let r = await fetch(base + '/v1/auth/me', { headers: h });
  assert.equal(r.status, 200);
  await fetch(base + '/v1/data/diary', { method: 'POST', headers: h, body: JSON.stringify({ text: 'mine' }) });
  r = await fetch(base + '/v1/data/diary?mine=true', { headers: h });
  assert.equal((await r.json()).data.length, 1);
});

test('form posts and JSON sent as text/plain are read', async () => {
  let r = await fetch(`${base}/v1/data/leads?key=${key}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Jo&email=jo%40example.com' });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).data.email, 'jo@example.com');
  r = await fetch(`${base}/v1/data/leads?key=${key}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ name: 'Sam' }) });
  assert.equal(r.status, 201);
  assert.equal((await r.json()).data.name, 'Sam');
  r = await fetch(`${base}/v1/data/leads?key=${key}`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{oops' });
  assert.equal(r.status, 400);
});

test('PUT ?upsert=true creates a missing document and updates it after', async () => {
  let r = await call('PUT', '/api/v1/data/prefs/user-1?upsert=true', { key, body: { theme: 'dark' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.id, 'user-1');
  r = await call('PUT', '/api/v1/data/prefs/user-1?upsert=true', { key, body: { theme: 'light' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.theme, 'light');
  r = await call('PUT', '/api/v1/data/prefs/user-2', { key, body: { theme: 'dark' } });
  assert.equal(r.status, 404);
});

test('preflights are cached and big responses are compressed, AI streams are not', async () => {
  let r = await fetch(base + '/api/v1/data/x', { method: 'OPTIONS', headers: { origin: 'https://site.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-api-key,content-type' } });
  assert.equal(r.headers.get('access-control-max-age'), '86400');
  r = await fetch(base + '/docs', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  r = await fetch(base + '/api/v1/ai/chat', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json', 'accept-encoding': 'gzip' }, body: JSON.stringify({ prompt: 'hi', stream: true }) });
  assert.match(r.headers.get('content-type'), /event-stream/);
  assert.equal(r.headers.get('content-encoding'), null);
  assert.match(await r.text(), /Hello from the model/);
});

test('sdk: connect shorthands, first, save, ready, stream and cancel', async () => {
  const MasterAPI = require('../public/sdk.js');
  const api = MasterAPI.connect(base + '/v1', key);
  assert.equal(api.url, base);
  process.env.MASTERAPI_URL = base; process.env.MASTERAPI_KEY = key;
  const fromEnv = MasterAPI.connect();
  delete process.env.MASTERAPI_URL; delete process.env.MASTERAPI_KEY;
  assert.equal((await fromEnv.me()).name, 'Connect app');
  assert.equal((await api.ready()).status, 'ok');

  const todos = api.data('todos');
  await todos.save('t1', { title: 'Milk', done: false });
  await todos.save('t1', { title: 'Milk', done: true });
  assert.equal((await todos.get('t1')).done, true);
  assert.equal((await todos.first({ title: 'Milk' })).id, 't1');
  assert.equal(await todos.first({ title: 'Bread' }), null);

  const pieces = [];
  const reply = await api.ai.stream('hi', (p) => pieces.push(p));
  assert.equal(reply, 'Hello from the model');
  assert.ok(pieces.length >= 1);
  assert.equal(await api.ai.ask('hi'), 'Hello from the model');

  const ctrl = new AbortController(); ctrl.abort();
  await assert.rejects(api.data('todos').list({}, { signal: ctrl.signal }), /Cancelled/);
  await assert.rejects(api.request('GET', '/data/todos', undefined, { signal: ctrl.signal }), /Cancelled/);
});
