// The client library (public/sdk.js), the setup page and the admin AI test, against a real running server.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let hf, server, base, dir, api, key;
const call = client(() => base);

before(async () => {
  hf = await mockServer((req, b, res) => {
    if (req.headers.authorization !== 'Bearer hf-good') { res.writeHead(401); return res.end('{}'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Ready when you are!' } }] }));
  });
  dir = setupEnv({ HF_TOKEN: 'hf-good', HF_API_URL: hf.url + '/v1/chat/completions', HF_MODEL: 'test/model' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'SDK app' } })).body.apiKey;
  const MasterAPI = require('../public/sdk.js');
  api = MasterAPI.connect({ url: base + '/api/v1', key }); // a pasted /api/v1 address works too
});
after(async () => { server.close(); hf.server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('sdk: connect checks its inputs', () => {
  const MasterAPI = require('../public/sdk.js');
  assert.throws(() => MasterAPI.connect({ key: 'mk_live_x' }), /needs \{ url \}/);
  assert.throws(() => MasterAPI.connect({ url: base }), /needs \{ key \}/);
});

test('sdk: data create, list, get, update, count, remove', async () => {
  assert.equal((await api.me()).name, 'SDK app');
  const pen = await api.data('products').create({ name: 'Pen', price: 10 });
  await api.data('products').create([{ name: 'Book', price: 80 }, { name: 'Cup', price: 30 }]);
  const { data, pagination } = await api.data('products').list({ sort: '-price', limit: 2 });
  assert.deepEqual(data.map((d) => d.name), ['Book', 'Cup']);
  assert.equal(pagination.total, 3);
  const cheap = await api.data('products').list({ where: { price: { $lt: 50 } }, sort: 'price' });
  assert.deepEqual(cheap.data.map((d) => d.name), ['Pen', 'Cup']);
  assert.equal((await api.data('products').get(pen.id)).name, 'Pen');
  assert.equal((await api.data('products').update(pen.id, { price: 12 })).price, 12);
  assert.equal(await api.data('products').count({ price: { $gt: 11 } }), 3);
  assert.equal((await api.data('products').all({}, 10)).length, 3);
  await api.data('products').remove(pen.id);
  await assert.rejects(api.data('products').get(pen.id), (e) => e.status === 404 && e.name === 'MasterAPIError');
});

test('sdk: user accounts remember the signed-in user', async () => {
  assert.equal(await api.auth.me(), null);
  const u = await api.auth.register({ email: 'amy@example.com', password: 'secret123', name: 'Amy' });
  assert.equal(u.email, 'amy@example.com');
  assert.ok(api.auth.isSignedIn());
  assert.equal((await api.auth.me()).name, 'Amy');
  await api.data('notes').create({ text: 'mine' });
  assert.equal((await api.data('notes').list({ mine: true })).data.length, 1);
  await api.auth.logout();
  assert.equal(await api.auth.me(), null);
  await api.auth.login({ email: 'amy@example.com', password: 'secret123' });
  assert.equal((await api.auth.me()).email, 'amy@example.com');
  await assert.rejects(api.auth.login({ email: 'amy@example.com', password: 'wrong-pass1' }), (e) => e.status === 401);
});

test('sdk: settings, counters, files, AI', async () => {
  await api.kv.set('theme', { mode: 'dark' });
  assert.deepEqual(await api.kv.get('theme'), { mode: 'dark' });
  assert.equal(await api.kv.get('missing'), undefined);
  assert.deepEqual(Object.keys(await api.kv.list('the')), ['theme']);
  assert.equal(await api.counters.increment('views'), 1);
  assert.equal(await api.counters.increment('views', 4), 5);
  assert.equal(await api.counters.get('views'), 5);
  await api.files.saveJson('cfg/app.json', { beta: true });
  assert.deepEqual(await api.files.readJson('cfg/app.json'), { beta: true });
  await api.files.upload('notes/hi.txt', 'hello there', { type: 'text/plain' });
  assert.equal(await (await api.files.download('notes/hi.txt')).text(), 'hello there');
  assert.ok((await api.files.list('notes/')).some((f) => f.path === 'notes/hi.txt'));
  assert.equal(await api.ai.ask('hello'), 'Ready when you are!');
});

test('sdk: a wrong key gives a clear error', async () => {
  const bad = require('../public/sdk.js').connect({ url: base, key: 'mk_live_nope' });
  await assert.rejects(bad.me(), (e) => e.status === 401 && /check the key/.test(e.message));
});

test('setup page, sdk.js and sdk.mjs are served', async () => {
  const page = await fetch(base + '/setup');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Set up your API in 4 steps/);
  assert.ok(!/<\/script>[\s\S]*const tabs/.test(html.slice(html.indexOf('const LANGS'))), 'samples do not close the page script');
  const js = await fetch(base + '/sdk.js');
  assert.equal(js.headers.get('access-control-allow-origin'), '*');
  const mjs = await fetch(base + '/sdk.mjs');
  assert.match(mjs.headers.get('content-type'), /javascript/);
  assert.match(await mjs.text(), /export default MasterAPI/);
});

test('health reports what is set up, never the values', async () => {
  const h = (await call('GET', '/api/health')).body;
  assert.equal(h.setup.hfToken, true);
  assert.equal(h.setup.masterKey, true);
  assert.equal(h.setup.mongoUri, Boolean(process.env.TEST_MONGODB_URI));
  assert.ok(!JSON.stringify(h).includes('hf-good') && !JSON.stringify(h).includes(process.env.MASTER_KEY));
});

test('admin AI test: works, and needs the master key', async () => {
  const ok = await call('POST', '/api/admin/ai/test', { admin: true });
  assert.equal(ok.body.ok, true);
  assert.equal(ok.body.reply, 'Ready when you are!');
  assert.equal((await call('POST', '/api/admin/ai/test', { key })).status, 401);
});
