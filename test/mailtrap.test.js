// Email through Mailtrap's Email Sending API (MAILTRAP_API_TOKEN), over HTTPS.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, mailtrap;
const call = client(() => base);
const sent = [];
let answer = null;   // set to { status, body } to make the mock fail

before(async () => {
  mailtrap = await mockServer((req, b, res) => {
    sent.push({ auth: req.headers.authorization, path: req.url, body: JSON.parse(b) });
    const a = answer || { status: 200, body: { success: true, message_ids: ['abc-123'] } };
    res.writeHead(a.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(a.body));
  });
  dir = setupEnv({ MAILTRAP_API_TOKEN: 'mt-token', MAILTRAP_API_URL: mailtrap.url + '/api/send', MAILTRAP_FROM_EMAIL: 'hello@shop.test', MAILTRAP_FROM_NAME: 'Shop', MAILTRAP_CATEGORY: 'Integration Test' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Shop', contactEmail: 'owner@shop.test' } })).body.apiKey;
});
after(async () => {
  for (const k of ['MAILTRAP_API_TOKEN', 'MAILTRAP_API_URL', 'MAILTRAP_FROM_EMAIL', 'MAILTRAP_FROM_NAME', 'MAILTRAP_CATEGORY']) delete process.env[k];
  server.close(); mailtrap.server.close();
  await require('../src/lib/store').getStore().close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an app sends an email through Mailtrap, in the shape of its Sending API', async () => {
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: ['jo@example.com', 'sam@example.com'], bcc: 'audit@example.com', replyTo: 'help@shop.test', subject: 'You are awesome!', html: '<p>Congrats for sending <b>test email</b> with Mailtrap!</p>' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.sent, r.body.via], [true, 'mailtrap']);
  const m = sent.at(-1);
  assert.equal(m.auth, 'Bearer mt-token');
  assert.equal(m.path, '/api/send');
  assert.deepEqual(m.body.from, { email: 'hello@shop.test', name: 'Shop' });
  assert.deepEqual(m.body.to, [{ email: 'jo@example.com' }, { email: 'sam@example.com' }]);
  assert.deepEqual(m.body.bcc, [{ email: 'audit@example.com' }]);
  assert.deepEqual(m.body.reply_to, { email: 'help@shop.test' });
  assert.equal(m.body.subject, 'You are awesome!');
  assert.equal(m.body.text, 'Congrats for sending test email with Mailtrap!');
  assert.match(m.body.html, /<b>test email<\/b>/);
  assert.equal(m.body.category, 'Integration Test');
  assert.equal((await call('GET', '/api/health')).body.services.mail.configured, true);
});

test('the contact form is emailed through Mailtrap, with the visitor as reply-to', async () => {
  const c = await call('POST', '/api/v1/mail/contact', { key, body: { name: 'Thabo', email: 'thabo@example.com', message: 'Do you deliver?' } });
  assert.equal(c.body.emailed, true, JSON.stringify(c.body));
  const m = sent.at(-1).body;
  assert.deepEqual(m.to, [{ email: 'owner@shop.test' }]);
  assert.deepEqual(m.reply_to, { email: 'thabo@example.com' });
  assert.match(m.text, /Do you deliver\?/);
});

test('Mailtrap errors come back readable', async () => {
  answer = { status: 401, body: { success: false, errors: ['Unauthorized'] } };
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 's', text: 't' } });
  assert.equal(r.status, 502);
  assert.match(r.body.error.message || r.body.error, /Unauthorized.*MAILTRAP_API_TOKEN/);
  answer = { status: 422, body: { success: false, errors: ["'from' address domain is not verified"] } };
  const r2 = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 's', text: 't' } });
  assert.match(JSON.stringify(r2.body), /not verified/);
  answer = null;
});
