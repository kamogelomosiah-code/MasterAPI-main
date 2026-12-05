// Utilities, and custom functions written by the server owner that every app can call.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, appId, src, acct;
const call = client(() => base);
const u = (name, body) => call('POST', `/api/v1/utils/${name}`, { key, body });

before(async () => {
  src = await mockServer((req, b, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/PublicHolidays/2026/ZA') return res.end(JSON.stringify([{ date: '2026-01-01', name: "New Year's Day", localName: "New Year's Day" }, { date: '2026-04-27', name: 'Freedom Day', localName: 'Freedom Day' }]));
    res.end(JSON.stringify({ hello: 'from the web' }));
  });
  dir = setupEnv({ HOLIDAYS_API_URL: src.url, WEB_ALLOW_PRIVATE: '1', FN_TIMEOUT_MS: '3000' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Shop' } });
  key = r.body.apiKey; appId = r.body.data.id;
  acct = (await call('POST', '/api/account/signup', { body: { email: 'f@example.com', password: 'secret123' } })).body.token;
});
after(async () => {
  for (const k of ['HOLIDAYS_API_URL', 'WEB_ALLOW_PRIVATE', 'FN_TIMEOUT_MS']) delete process.env[k];
  server.close(); src.server.close();
  await require('../src/lib/store').getStore().close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('utilities: listed with examples, and every example works', async () => {
  const list = (await call('GET', '/api/v1/utils', { key })).body.data;
  assert.ok(list.length >= 20);
  for (const x of list) {
    const body = x.name === 'validate/email' ? { ...x.example, checkDomain: false } : x.example;
    const r = await u(x.name, body);
    assert.equal(r.status, 200, `${x.name}: ${JSON.stringify(r.body)}`);
  }
});

test('utilities: checks', async () => {
  assert.equal((await u('validate/email', { email: 'not an email' })).body.valid, false);
  assert.equal((await u('validate/email', { email: 'Jo@Example.com', checkDomain: false })).body.email, 'jo@example.com');
  assert.equal((await u('validate/phone', { phone: '082 123 4567' })).body.e164, '+27821234567');
  assert.equal((await u('validate/phone', { phone: '12' })).body.valid, false);
  const id = (await u('validate/za-id', { id: '8001015009087' })).body;
  assert.deepEqual([id.valid, id.birthDate, id.gender, id.citizen], [true, '1980-01-01', 'male', 'SA citizen']);
  assert.equal((await u('validate/za-id', { id: '8001015009088' })).body.valid, false);
  assert.deepEqual((await u('validate/card', { number: '4242 4242 4242 4242' })).body, { valid: true, brand: 'visa', last4: '4242' });
  assert.equal((await u('password/strength', { password: 'password1' })).body.score <= 1, true);
  assert.equal((await u('password/strength', { password: 'Tr0ub4dor&3-horse' })).body.label, 'strong');
});

test('utilities: text, convert, dates and money', async () => {
  assert.equal((await u('text/slug', { text: 'Héllo World: My First Post!' })).body.slug, 'hello-world-my-first-post');
  assert.equal((await u('text/case', { text: 'order total amount', to: 'camel' })).body.text, 'orderTotalAmount');
  assert.equal((await u('text/case', { text: 'orderTotal', to: 'snake' })).body.text, 'order_total');
  assert.equal((await u('text/stats', { text: 'One two three. Four!' })).body.words, 4);
  assert.equal((await u('text/mask', { text: '0821234567' })).body.text, '••••••4567');
  assert.equal((await u('convert/units', { value: 100, from: 'c', to: 'f' })).body.result, 212);
  assert.equal((await u('convert/units', { value: 1, from: 'mi', to: 'km' })).body.result, 1.609344);
  assert.equal((await u('convert/units', { value: 1, from: 'kg', to: 'km' })).status, 400);
  const rows = (await u('convert/csv-to-json', { csv: 'name,price,note\nPen,12.5,"a, b"\n"Big ""Book""",80,' })).body.rows;
  assert.deepEqual(rows, [{ name: 'Pen', price: 12.5, note: 'a, b' }, { name: 'Big "Book"', price: 80, note: '' }]);
  assert.equal((await u('convert/json-to-csv', { rows })).body.csv, 'name,price,note\nPen,12.5,"a, b"\n"Big ""Book""",80,');
  assert.deepEqual((await u('money/vat', { amount: 115, includesVat: true })).body, { net: 100, vat: 15, gross: 115, rate: 15 });
  assert.equal((await u('time/convert', { time: '2026-12-25T10:00:00Z', to: 'Africa/Johannesburg' })).body.time, '12:00:00');
  assert.equal((await u('time/now', { timezone: 'Mars/Base' })).status, 400);
  assert.equal((await u('time/diff', { from: '2026-12-01', to: '2026-12-08' })).body.businessDays, 5);
  assert.equal((await u('time/holidays', { country: 'ZA', year: 2026 })).body.holidays[1].name, 'Freedom Day');
  assert.equal((await call('GET', '/api/v1/utils/text/slug?text=Hi%20there', { key })).body.slug, 'hi-there');
  assert.equal((await u('nope/nothing', {})).status, 404);
});

test('functions: the owner writes one, any app calls it, and it can use the app\'s data', async () => {
  const code = `async function handler(input, { db, utils, app, log }) {
    const order = await db('orders').create({ item: input.item, qty: input.qty, price: input.price });
    const all = await db('orders').list();
    const total = all.reduce((s, o) => s + o.qty * o.price, 0);
    log('orders so far', all.length);
    const { slug } = await utils('/text/slug', { text: input.item });
    return { id: order.id, slug, total, app: app.name };
  }`;
  const saved = await call('PUT', '/api/admin/functions/place-order', { admin: true, body: { code, description: 'Saves an order and returns the running total' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const r = await call('POST', '/api/v1/fn/place-order', { key, body: { item: 'Blue Pen', qty: 2, price: 10 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.total, 20);
  assert.equal(r.body.data.slug, 'blue-pen');
  assert.equal(r.body.data.app, 'Shop');
  // The order really is in the app's data.
  assert.equal((await call('GET', '/api/v1/data/orders', { key })).body.data[0].item, 'Blue Pen');
  assert.deepEqual((await call('GET', '/api/v1/fn', { key })).body.data.map((f) => f.name), ['place-order']);
  const t = await call('POST', '/api/admin/functions/place-order/test', { admin: true, body: { appId, input: { item: 'Book', qty: 1, price: 5 } } });
  assert.equal(t.body.ok, true);
  assert.deepEqual(t.body.logs, ['orders so far 2']);
  assert.equal((await call('GET', '/api/admin/functions', { admin: true })).body.data[0].calls >= 1, true);
});

test('functions: only the owner can write them; accounts see the list without code', async () => {
  assert.equal((await call('PUT', '/api/admin/functions/evil', { headers: { 'x-account-token': acct }, body: { code: 'async function handler(){}' } })).status, 403);
  const list = (await call('GET', '/api/admin/functions', { headers: { 'x-account-token': acct } })).body.data;
  assert.equal(list[0].name, 'place-order');
  assert.equal(list[0].code, undefined);
  assert.equal((await call('PUT', '/api/admin/functions/Bad Name', { admin: true, body: { code: 'x' } })).status, 400);
  assert.equal((await call('PUT', '/api/admin/functions/broken', { admin: true, body: { code: 'function handler( {' } })).status, 400);
});

test('functions: sandboxed, with time and memory limits', async () => {
  const tryCode = async (code, input = {}) => (await call('POST', '/api/admin/functions/try/test', { admin: true, body: { appId, input, code } })).body;
  // No way out to the server.
  for (const code of [
    'async function handler() { return typeof require + typeof process + typeof globalThis.fetch; }',
  ]) assert.equal((await tryCode(code)).result, 'undefinedundefinedundefined');
  const escape = await tryCode('async function handler(i, h) { return h.db.constructor.constructor("return typeof process")(); }');
  assert.equal(escape.ok, false);   // code generation from strings is off, and the helpers belong to the sandbox
  const esc2 = await tryCode('async function handler(i, h) { const p = h.fetch("http://x"); return p.constructor.constructor === Function; }');
  assert.equal(esc2.ok ? esc2.result : true, true);   // the promise is the sandbox's own, so its Function is the sandbox's
  // Endless loop: stopped.
  const loop = await tryCode('async function handler() { await null; while (true) {} }');
  assert.equal(loop.ok, false);
  assert.match(loop.error, /too long|longer than 3 seconds/);
  // Too much memory: stopped.
  const mem = await tryCode('async function handler() { const a = []; while (true) a.push(new Array(100000).fill("xxxxxxxx")); }');
  assert.equal(mem.ok, false);
  assert.match(mem.error, /memory|too long|longer than/);
  // Errors in the code come back clearly.
  const err = await tryCode('async function handler() { throw new Error("out of stock"); }');
  assert.deepEqual([err.ok, err.error], [false, 'Function error: out of stock']);
  // Web access goes through the guarded fetch.
  assert.deepEqual((await tryCode(`async function handler(i, { fetch }) { return (await fetch(${JSON.stringify(src.url + '/x')})).json; }`)).result, { hello: 'from the web' });
  // The server still works after all that.
  assert.equal((await call('POST', '/api/v1/fn/place-order', { key, body: { item: 'Pen', qty: 1, price: 1 } })).status, 200);
});

test('functions: can be turned off per app and per function', async () => {
  await call('PUT', '/api/admin/functions/place-order', { admin: true, body: { enabled: false, code: (await call('GET', '/api/admin/functions', { admin: true })).body.data[0].code } });
  assert.equal((await call('POST', '/api/v1/fn/place-order', { key, body: {} })).status, 403);
  await call('PATCH', `/api/admin/apps/${appId}`, { admin: true, body: { services: ['data'] } });
  assert.equal((await call('POST', '/api/v1/fn/place-order', { key, body: {} })).status, 403);
  assert.equal((await call('POST', '/api/v1/utils/text/slug', { key, body: { text: 'x' } })).status, 403);
});
