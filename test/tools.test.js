// Encryption & hashing, IDs & QR codes, one-time codes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, key2, mailbox;
const sent = [];
const call = client(() => base);

before(async () => {
  mailbox = await mockServer((req, b, res) => { sent.push(JSON.parse(b)); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"m1"}'); });
  dir = setupEnv({ RESEND_API_KEY: 're_test', RESEND_API_URL: mailbox.url + '/emails' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Vault' } })).body.apiKey;
  key2 = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Other' } })).body.apiKey;
});
after(async () => { server.close(); mailbox.server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('encrypt and decrypt text and JSON; other apps and tampering are refused', async () => {
  const e = await call('POST', '/api/v1/crypto/encrypt', { key, body: { text: 'my secret' } });
  assert.equal(e.status, 200);
  assert.match(e.body.ciphertext, /^v1\.t\./);
  assert.ok(!e.body.ciphertext.includes('my secret'));
  assert.equal((await call('POST', '/api/v1/crypto/decrypt', { key, body: { ciphertext: e.body.ciphertext } })).body.text, 'my secret');
  const again = await call('POST', '/api/v1/crypto/encrypt', { key, body: { text: 'my secret' } });
  assert.notEqual(again.body.ciphertext, e.body.ciphertext, 'a fresh IV every time');

  const j = await call('POST', '/api/v1/crypto/encrypt', { key, body: { json: { card: '4111', n: 2 } } });
  assert.deepEqual((await call('POST', '/api/v1/crypto/decrypt', { key, body: { ciphertext: j.body.ciphertext } })).body.json, { card: '4111', n: 2 });

  assert.equal((await call('POST', '/api/v1/crypto/decrypt', { key: key2, body: { ciphertext: e.body.ciphertext } })).status, 400, 'another app cannot read it');
  const parts = e.body.ciphertext.split('.'); parts[4] = (parts[4][0] === 'A' ? 'Q' : 'A') + parts[4].slice(1); // the first character always carries real bits
  assert.equal((await call('POST', '/api/v1/crypto/decrypt', { key, body: { ciphertext: parts.join('.') } })).status, 400, 'tampering is caught');
  assert.equal((await call('POST', '/api/v1/crypto/encrypt', { key, body: {} })).status, 400);
});

test('hash, hmac, passwords and random values', async () => {
  const h = await call('POST', '/api/v1/crypto/hash', { key, body: { text: 'abc' } });
  assert.equal(h.body.hash, crypto.createHash('sha256').update('abc').digest('hex'));
  assert.equal((await call('POST', '/api/v1/crypto/hash', { key, body: { text: 'abc', algorithm: 'SHA-512', encoding: 'base64' } })).body.hash, crypto.createHash('sha512').update('abc').digest('base64'));
  assert.equal((await call('POST', '/api/v1/crypto/hash', { key, body: { text: 'abc', algorithm: 'crc' } })).status, 400);
  assert.equal((await call('POST', '/api/v1/crypto/hmac', { key, body: { text: 'body', secret: 's' } })).body.hmac, crypto.createHmac('sha256', 's').update('body').digest('hex'));
  const ph = (await call('POST', '/api/v1/crypto/password/hash', { key, body: { password: 'hunter22' } })).body.hash;
  assert.equal((await call('POST', '/api/v1/crypto/password/verify', { key, body: { password: 'hunter22', hash: ph } })).body.valid, true);
  assert.equal((await call('POST', '/api/v1/crypto/password/verify', { key, body: { password: 'nope', hash: ph } })).body.valid, false);
  assert.equal((await call('POST', '/api/v1/crypto/password/verify', { key, body: { password: 'nope', hash: 'garbage' } })).body.valid, false);
  assert.equal((await call('GET', '/api/v1/crypto/random?bytes=16', { key })).body.value.length, 32);
});

test('ids: uuid, short ids and numbered sequences', async () => {
  const u = await call('GET', '/api/v1/ids/uuid?count=3', { key });
  assert.equal(u.body.ids.length, 3);
  assert.match(u.body.id, /^[0-9a-f-]{36}$/);
  const s = await call('GET', '/api/v1/ids/short?length=10', { key });
  assert.match(s.body.id, /^[A-Za-z2-9]{10}$/);
  assert.equal((await call('POST', '/api/v1/ids/sequence/invoice', { key, body: { prefix: 'INV-' } })).body.id, 'INV-0001');
  assert.equal((await call('POST', '/api/v1/ids/sequence/invoice', { key, body: { prefix: 'INV-' } })).body.id, 'INV-0002');
  assert.equal((await call('POST', '/api/v1/ids/sequence/invoice', { key: key2, body: {} })).body.id, '0001', 'each app has its own sequences');
});

test('qr codes as an image or a data URL', async () => {
  const r = await fetch(`${base}/api/v1/qr?text=${encodeURIComponent('https://example.com')}&apiKey=${key}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /svg/);
  assert.match(await r.text(), /^<svg/);
  const png = await fetch(`${base}/api/v1/qr?format=png&text=hi`, { headers: { 'x-api-key': key } });
  assert.equal(png.headers.get('content-type'), 'image/png');
  assert.deepEqual([...Buffer.from(await png.arrayBuffer()).subarray(1, 4)], [0x50, 0x4e, 0x47]);
  const d = await call('POST', '/api/v1/qr', { key, body: { text: 'hello', format: 'png' } });
  assert.match(d.body.dataUrl, /^data:image\/png;base64,/);
  assert.equal((await call('POST', '/api/v1/qr', { key, body: {} })).status, 400);
});

test('one-time codes: emailed, checked once, wrong tries counted', async () => {
  const s = await call('POST', '/api/v1/otp/send', { key, body: { to: 'Jo@Example.com' } });
  assert.equal(s.status, 200);
  assert.equal(s.body.sent, true);
  assert.equal(s.body.code, undefined, 'an emailed code is never returned');
  const code = sent.at(-1).subject.slice(0, 6);
  assert.match(code, /^\d{6}$/);
  const wrong = await call('POST', '/api/v1/otp/verify', { key, body: { to: 'jo@example.com', code: code === '000000' ? '111111' : '000000' } });
  assert.equal(wrong.body.valid, false);
  assert.equal(wrong.body.triesLeft, 4);
  assert.equal((await call('POST', '/api/v1/otp/verify', { key: key2, body: { to: 'jo@example.com', code } })).body.valid, false, 'another app cannot use it');
  assert.equal((await call('POST', '/api/v1/otp/verify', { key, body: { to: 'jo@example.com', code } })).body.valid, true);
  assert.equal((await call('POST', '/api/v1/otp/verify', { key, body: { to: 'jo@example.com', code } })).body.valid, false, 'a code works once');
});

test('one-time codes for phones are returned to send yourself; 5 wrong tries end it', async () => {
  const s = await call('POST', '/api/v1/otp/send', { key, body: { to: '+27 82 555 1234', deliver: 'none', purpose: 'reset' } });
  assert.match(s.body.code, /^\d{6}$/);
  assert.equal((await call('POST', '/api/v1/otp/send', { key, body: { to: '+27 82 555 1234' } })).status, 400, 'phones cannot be emailed');
  const other = s.body.code === '123456' ? '654321' : '123456';
  for (let i = 0; i < 5; i++) await call('POST', '/api/v1/otp/verify', { key, body: { to: '+27 82 555 1234', code: other, purpose: 'reset' } });
  const r = await call('POST', '/api/v1/otp/verify', { key, body: { to: '+27 82 555 1234', code: s.body.code, purpose: 'reset' } });
  assert.equal(r.body.valid, false);
  assert.match(r.body.reason, /Too many/);
});
