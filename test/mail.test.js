// Email: Gmail/SMTP with nodemailer (EMAIL_USER + EMAIL_PASS), the Gmail Apps Script relay over HTTPS, and falling back between them.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, smtpSrv, smtpPort, script, acct;
const call = client(() => base);
const smtpMail = [];
const scriptMail = [];
let smtpPass = 'abcdefghijklmnop';

// A tiny SMTP server: AUTH PLAIN/LOGIN, no TLS. Keeps each message it receives.
function startSmtp() {
  return new Promise((resolve) => {
    const s = net.createServer((sock) => {
      let data = false, buf = '', msg = { rcpt: [] }, authStep = 0, user = '';
      const say = (l) => sock.write(l + '\r\n');
      say('220 test ESMTP');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          if (data) { if (line === '.') { data = false; smtpMail.push(msg); msg = { rcpt: [] }; say('250 OK queued'); } else msg.body = (msg.body || '') + line + '\n'; continue; }
          if (authStep === 1) { user = Buffer.from(line, 'base64').toString(); authStep = 2; say('334 UGFzc3dvcmQ6'); continue; }
          if (authStep === 2) { authStep = 0; Buffer.from(line, 'base64').toString() === smtpPass ? say('235 OK') : say('535 5.7.8 Username and Password not accepted'); continue; }
          const cmd = line.toUpperCase();
          if (cmd.startsWith('EHLO')) { sock.write('250-test\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n'); }
          else if (cmd.startsWith('AUTH PLAIN')) { const parts = Buffer.from(line.split(' ')[2] || '', 'base64').toString().split('\0'); parts[2] === smtpPass ? say('235 OK') : say('535 5.7.8 Username and Password not accepted'); }
          else if (cmd.startsWith('AUTH LOGIN')) { authStep = 1; say('334 VXNlcm5hbWU6'); }
          else if (cmd.startsWith('MAIL FROM')) { msg.from = line.slice(10); say('250 OK'); }
          else if (cmd.startsWith('RCPT TO')) { msg.rcpt.push(line.slice(8)); say('250 OK'); }
          else if (cmd === 'DATA') { data = true; say('354 go'); }
          else if (cmd === 'QUIT') { say('221 bye'); sock.end(); }
          else say('250 OK');
        }
      });
      sock.on('error', () => {});
    }).listen(0, '127.0.0.1', () => resolve(s));
  });
}

before(async () => {
  smtpSrv = await startSmtp(); smtpPort = smtpSrv.address().port;
  script = await mockServer((req, b, res) => {
    const j = JSON.parse(b);
    res.writeHead(200, { 'content-type': 'application/json' });
    if (j.secret !== 'script-secret') return res.end(JSON.stringify({ ok: false, error: 'Wrong secret' }));
    scriptMail.push(j); res.end(JSON.stringify({ ok: true }));
  });
  dir = setupEnv({ EMAIL_USER: 'me@gmail.test', EMAIL_PASS: 'abcd efgh ijkl mnop', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(smtpPort) });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Shop', contactEmail: 'owner@shop.test' } })).body.apiKey;
  acct = (await call('POST', '/api/account/signup', { body: { email: 'm@example.com', password: 'secret123' } })).body.token;
});
after(async () => {
  for (const k of ['EMAIL_USER', 'EMAIL_PASS', 'SMTP_HOST', 'SMTP_PORT', 'GMAIL_SCRIPT_URL', 'GMAIL_SCRIPT_SECRET', 'MAIL_SEND_FOR_ALL']) delete process.env[k];
  server.close(); smtpSrv.close(); script.server.close();
  await require('../src/lib/store').getStore().close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an app sends an email through Gmail/SMTP (EMAIL_USER + EMAIL_PASS)', async () => {
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 'Welcome', html: '<p>Hi <b>Jo</b></p>' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.sent, r.body.via], [true, 'gmail']);
  const m = smtpMail.at(-1);
  assert.match(m.from, /me@gmail\.test/);
  assert.deepEqual(m.rcpt, ['<jo@example.com>']);
  assert.match(m.body, /Subject: Welcome/);
  assert.equal((await call('GET', '/api/health')).body.services.mail.configured, true);
});

test('the contact form and one-time codes are emailed through Gmail too', async () => {
  const c = await call('POST', '/api/v1/mail/contact', { key, body: { name: 'Thabo', email: 'thabo@example.com', message: 'Do you deliver?' } });
  assert.equal(c.body.emailed, true);
  assert.deepEqual(smtpMail.at(-1).rcpt, ['<owner@shop.test>']);
  const o = await call('POST', '/api/v1/otp/send', { key, body: { to: 'lindi@example.com' } });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.deepEqual(smtpMail.at(-1).rcpt, ['<lindi@example.com>']);
});

test('clear errors: bad addresses, wrong Gmail password', async () => {
  assert.equal((await call('POST', '/api/v1/mail/send', { key, body: { to: 'nope', subject: 'x', text: 'y' } })).status, 400);
  assert.equal((await call('POST', '/api/v1/mail/send', { key, body: { to: 'a@b.co', text: 'y' } })).status, 400);
  smtpPass = 'something-else';
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 'x', text: 'y' } });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /App Password/);
  smtpPass = 'abcdefghijklmnop';
});

test('only the server owner’s apps can send any email (unless MAIL_SEND_FOR_ALL=on)', async () => {
  const mine = (await call('POST', '/api/admin/apps', { headers: { 'x-account-token': acct }, body: { name: 'Someone' } })).body.apiKey;
  assert.equal((await call('POST', '/api/v1/mail/send', { key: mine, body: { to: 'x@example.com', subject: 's', text: 't' } })).status, 403);
  process.env.MAIL_SEND_FOR_ALL = 'on';
  assert.equal((await call('POST', '/api/v1/mail/send', { key: mine, body: { to: 'x@example.com', subject: 's', text: 't' } })).status, 200);
  delete process.env.MAIL_SEND_FOR_ALL;
});

test('when SMTP is blocked (Render free plan), the Gmail script over HTTPS sends instead', async () => {
  process.env.SMTP_PORT = '1';   // nothing listens there: like a blocked port
  process.env.GMAIL_SCRIPT_URL = script.url; process.env.GMAIL_SCRIPT_SECRET = 'script-secret';
  const r = await call('POST', '/api/v1/mail/send', { key, body: { to: ['a@example.com', 'b@example.com'], subject: 'Receipt', text: 'Thanks!' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.via, 'gmail-script');
  assert.deepEqual([scriptMail.at(-1).to, scriptMail.at(-1).subject, scriptMail.at(-1).text], ['a@example.com,b@example.com', 'Receipt', 'Thanks!']);
  // The console shows what is set up, and the owner can send a test.
  const st = (await call('GET', '/api/admin/mail', { admin: true })).body;
  assert.deepEqual(st.providers.map((p) => [p.id, p.ready]), [['emailjs', false], ['gmail', true], ['gmail-script', true], ['resend', false]]);
  assert.match(st.script, /function doPost/);
  assert.equal((await call('POST', '/api/admin/mail/test', { admin: true, body: { to: 'me@example.com' } })).body.via, 'gmail-script');
  assert.equal((await call('POST', '/api/admin/mail/test', { headers: { 'x-account-token': acct }, body: { to: 'me@example.com' } })).status, 403);
  // Wrong script secret: the reason comes back.
  process.env.GMAIL_SCRIPT_SECRET = 'wrong';
  const bad = await call('POST', '/api/v1/mail/send', { key, body: { to: 'a@example.com', subject: 's', text: 't' } });
  assert.equal(bad.status, 502);
  assert.match(bad.body.error, /Wrong secret/);
});

test('templates: fill-in fields are escaped, and sections show only with a value', () => {
  const { render } = require('../src/lib/templates');
  assert.equal(render('Hi {{name}}{{#vip}} (VIP){{/vip}}{{^vip}} (guest){{/vip}}', { name: '<b>Jo</b>', vip: true }), 'Hi &lt;b&gt;Jo&lt;/b&gt; (VIP)');
  assert.equal(render('Hi {{user.name}}{{#vip}} (VIP){{/vip}}{{^vip}} (guest){{/vip}}', { user: { name: 'Jo' } }), 'Hi Jo (guest)');
});

test('templates: the OTP email uses the otp template, and an app can save its own', async () => {
  process.env.SMTP_PORT = String(smtpPort); delete process.env.GMAIL_SCRIPT_URL; delete process.env.GMAIL_SCRIPT_SECRET;
  require('../src/lib/mail');
  const list = (await call('GET', '/api/v1/mail/templates', { key })).body.data;
  assert.deepEqual(list.map((t) => t.name), ['otp', 'welcome', 'message']);
  assert.ok(list[0].fields.includes('passcode'));
  // Preview with sample data.
  const p = (await call('POST', '/api/v1/mail/templates/otp/preview', { key, body: { data: { passcode: '123456', minutes: 15, time: '14:45', company: 'Acme <Ltd>' } } })).body;
  assert.equal(p.subject, '123456 is your Acme <Ltd> code');
  assert.match(p.html, /123456/);
  assert.match(p.html, /Acme &lt;Ltd&gt;/);
  assert.match(p.html, /until <b>14:45<\/b>/);
  assert.doesNotMatch(p.html, /\{\{/);
  // One-time code emails use it, with the app's company details.
  const before = smtpMail.length;
  await new Promise((r) => setTimeout(r, 10));
  const o = await call('POST', '/api/v1/otp/send', { key, body: { to: 'ayanda@example.com', minutes: 15, company: 'Acme', website: 'https://acme.co.za' } });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal(smtpMail.length, before + 1);
  const raw = smtpMail.at(-1).body.replace(/=\r?\n/g, '').replace(/=3D/g, '=');
  assert.match(raw, /is your Acme code/);
  assert.match(raw, /valid for <b>15 minutes<\/b>/);
  assert.match(raw, /href="https:\/\/acme\.co\.za"/);
  // Save your own template and send with it.
  const saved = await call('PUT', '/api/v1/mail/templates/order-shipped', { key, body: { subject: 'Order {{order}} shipped', html: '<p>Hi {{name}}, order {{order}} is on its way.</p>' } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.data.fields, ['order', 'name']);
  const sent = await call('POST', '/api/v1/mail/send', { key, body: { template: 'order-shipped', to: 'jo@example.com', data: { name: 'Jo', order: '#1042' } } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.match(smtpMail.at(-1).body, /Order #1042 shipped/);
  // Your own "otp" replaces the built-in one; deleting it goes back.
  await call('PUT', '/api/v1/mail/templates/otp', { key, body: { subject: 'Code: {{passcode}}', html: '<p>{{passcode}}</p>' } });
  await call('POST', '/api/v1/otp/send', { key, body: { to: 'zola@example.com' } });
  assert.match(smtpMail.at(-1).body, /Subject: Code: \d{6}/);
  assert.equal((await call('DELETE', '/api/v1/mail/templates/otp', { key })).status, 200);
  assert.equal((await call('DELETE', '/api/v1/mail/templates/welcome', { key })).status, 404);
  assert.equal((await call('POST', '/api/v1/mail/send', { key, body: { template: 'nope', to: 'jo@example.com' } })).status, 404);
  assert.equal((await call('PUT', '/api/v1/mail/templates/Bad Name', { key, body: { subject: 's', html: 'h' } })).status, 400);
});

test('EmailJS: tried first when set up, with the fields your EmailJS template uses', async () => {
  const got = [];
  let mode = 'ok';
  const ejs = await mockServer((req, b, res) => {
    got.push(JSON.parse(b));
    if (mode === 'blocked') { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('API calls are disabled for non-browser applications'); }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('OK');
  });
  Object.assign(process.env, { EMAILJS_SERVICE_ID: 'service_test', EMAILJS_TEMPLATE_ID: 'template_test', EMAILJS_PUBLIC_KEY: 'pub_key', EMAILJS_PRIVATE_KEY: 'priv_key', EMAILJS_API_URL: ejs.url + '/api/v1.0/email/send' });
  try {
    const r = await call('POST', '/api/v1/mail/send', { key, body: { to: 'jo@example.com', subject: 'Hi', html: '<p>Hello <b>Jo</b></p>' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.via, 'emailjs');
    const p = got.at(-1);
    assert.deepEqual([p.service_id, p.template_id, p.user_id, p.accessToken], ['service_test', 'template_test', 'pub_key', 'priv_key']);
    assert.deepEqual([p.template_params.email, p.template_params.subject, p.template_params.message, p.template_params.html], ['jo@example.com', 'Hi', 'Hello Jo', '<p>Hello <b>Jo</b></p>']);
    // One-time codes: the passcode and expiry time go to the template too.
    const o = await call('POST', '/api/v1/otp/send', { key, body: { to: 'kamo@example.com', minutes: 15 } });
    assert.equal(o.status, 200, JSON.stringify(o.body));
    const q = got.at(-1).template_params;
    assert.equal(q.email, 'kamo@example.com');
    assert.match(q.passcode, /^\d{6}$/);
    assert.equal(q.minutes, 15);
    assert.ok(q.time);
    assert.match(q.html, new RegExp(q.passcode));
    // Server calls not allowed yet in EmailJS: a clear reason, and Gmail sends it instead.
    mode = 'blocked';
    process.env.GMAIL_SCRIPT_URL = script.url; process.env.GMAIL_SCRIPT_SECRET = 'script-secret';
    const st = (await call('POST', '/api/admin/mail/test', { admin: true, body: { to: 'me@example.com' } })).body;
    assert.ok(['gmail', 'gmail-script'].includes(st.via), JSON.stringify(st));
    delete process.env.EMAIL_USER; delete process.env.GMAIL_SCRIPT_URL; delete process.env.GMAIL_SCRIPT_SECRET;
    const fail = (await call('POST', '/api/admin/mail/test', { admin: true, body: { to: 'me@example.com' } })).body;
    assert.equal(fail.ok, false);
    assert.match(fail.error, /non-browser applications/);
    process.env.EMAIL_USER = 'me@gmail.test';
    assert.equal((await call('GET', '/api/admin/mail', { admin: true })).body.providers[0].id, 'emailjs');
  } finally {
    for (const k of ['EMAILJS_SERVICE_ID', 'EMAILJS_TEMPLATE_ID', 'EMAILJS_PUBLIC_KEY', 'EMAILJS_PRIVATE_KEY', 'EMAILJS_API_URL']) delete process.env[k];
    ejs.server.close();
  }
});
