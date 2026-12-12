// Email through EmailJS (over HTTPS), against a stand-in for api.emailjs.com.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let ej, server, base, dir, key, mode = 'ok';
const sent = [];
const call = client(() => base);

before(async () => {
  ej = await mockServer((req, b, res) => {
    if (mode === 'browser-only') { res.writeHead(403); return res.end('API calls are disabled for non-browser applications'); }
    sent.push(JSON.parse(b)); res.writeHead(200); res.end('OK');
  });
  dir = setupEnv({ EMAILJS_PUBLIC_KEY: 'pub_123', EMAILJS_SERVICE_ID: 'service_x', EMAILJS_TEMPLATE_ID: 'template_y', EMAILJS_FROM_EMAIL: 'owner@site.test', EMAILJS_API_URL: ej.url, MAIL_TO: '' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Shop' } })).body.apiKey;
});
after(async () => {
  for (const k of ['EMAILJS_SERVICE_ID', 'EMAILJS_TEMPLATE_ID', 'EMAILJS_FROM_EMAIL', 'EMAILJS_API_URL']) delete process.env[k];
  server.close(); ej.server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('mail/send goes through EmailJS with the template values filled in', async () => {
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 'Welcome', html: '<p>Hi <b>Jo</b></p>', replyTo: 'help@site.test' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.sent, r.body.via], [true, 'emailjs']);
  const m = sent.at(-1);
  assert.deepEqual([m.service_id, m.template_id, m.user_id], ['service_x', 'template_y', 'pub_123']);
  assert.equal(m.template_params.to_email, 'jo@example.com');
  assert.equal(m.template_params.subject, 'Welcome');
  assert.equal(m.template_params.html, '<p>Hi <b>Jo</b></p>');
  assert.equal(m.template_params.message, 'Hi Jo');
  assert.equal(m.template_params.reply_to, 'help@site.test');
  assert.equal(m.template_params.from_email, 'owner@site.test');
  assert.equal((await call('GET', '/api/health')).body.services.mail.configured, true);
});

test('templates and contact forms use EmailJS; contact mail goes to the EmailJS address by default', async () => {
  const t = await call('POST', '/api/v1/mail/send', { key, body: { template: 'welcome', to: 'amy@example.com', data: { name: 'Amy' } } });
  assert.equal(t.status, 200);
  assert.match(sent.at(-1).template_params.html, /Amy/);
  const c = await call('POST', '/api/v1/mail/contact', { key, body: { name: 'Thabo', email: 'thabo@example.com', message: 'Do you deliver?' } });
  assert.equal(c.body.emailed, true);
  assert.equal(sent.at(-1).template_params.to_email, 'owner@site.test');
  assert.equal(sent.at(-1).template_params.reply_to, 'thabo@example.com');
});

test('a browser gets the public EmailJS settings, and a clear reason when server calls are off', async () => {
  const s = await call('GET', '/api/v1/mail/emailjs', { key });
  assert.deepEqual([s.body.configured, s.body.publicKey, s.body.serviceId, s.body.templateId], [true, 'pub_123', 'service_x', 'template_y']);
  assert.equal(s.body.privateKey, undefined);
  mode = 'browser-only';
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 'x', text: 'y' } });
  mode = 'ok';
  assert.equal(r.status, 502);
  assert.match(r.body.error, /non-browser applications/);
  assert.equal(r.body.details.emailjs.params.to_email, 'jo@example.com');
});

test('the console lists EmailJS first and its test email works', async () => {
  const st = await call('GET', '/api/admin/mail', { admin: true });
  assert.equal(st.body.providers[0].id, 'emailjs');
  assert.equal(st.body.providers[0].ready, true);
  const r = await call('POST', '/api/admin/mail/test', { admin: true, body: { to: 'me@example.com' } });
  assert.deepEqual([r.body.ok, r.body.via], [true, 'emailjs']);
});
