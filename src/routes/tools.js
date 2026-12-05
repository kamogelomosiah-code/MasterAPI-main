// Small everyday services:
//   Encryption & hashing   POST /crypto/encrypt { text | json }  → { ciphertext }      POST /crypto/decrypt { ciphertext } → { text | json }
//                          POST /crypto/hash { text, algorithm?, encoding? }           POST /crypto/hmac { text, secret, algorithm? }
//                          POST /crypto/password/hash { password } → { hash }          POST /crypto/password/verify { password, hash } → { valid }
//                          GET  /crypto/random?bytes=32&encoding=hex|base64url
//   IDs & QR codes         GET  /ids/uuid?count=1   GET /ids/short?length=12&count=1   POST /ids/sequence/:name { prefix?, pad? } → INV-0001
//                          GET  /qr?text=…&format=svg|png&size=256  (an image; use it as <img src>), or POST /qr { text, format?, size? } → { dataUrl }
//   One-time codes         POST /otp/send { to, purpose?, deliver?: "email" | "none", minutes?, company?, website?, logoUrl?, color?, template?, timezone? }  POST /otp/verify { to, code, purpose? } → { valid }
const crypto = require('crypto');
const router = require('express').Router();
const { ah, bad, ApiError } = require('../lib/errors');
const { getStore, now } = require('../lib/store');
const { hashPassword, verifyPassword } = require('../lib/security');
const config = require('../config');
const mail = require('../lib/mail');
const { limiter } = require('../lib/limits');

const MAX_TEXT = 1_000_000;
const str = (v, name, max = MAX_TEXT) => {
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  if (v.length > max) throw bad(`${name} is too long (max ${max.toLocaleString()} characters)`);
  return v;
};

// ---------------- Encryption & hashing ----------------
// Each app gets its own key, derived from one server key, so one app can never read another app's ciphertext.
// The server key is ENCRYPTION_KEY if set; otherwise one is made once and kept in the database (so it survives restarts with MongoDB).
let rootKey = null;
async function serverKey() {
  if (rootKey) return rootKey;
  if (config.encryptionKey) return (rootKey = crypto.createHash('sha256').update(config.encryptionKey).digest());
  const store = getStore();
  let d = await store.findOne('_system:settings', { id: 'crypto' });
  if (!d) {
    d = { id: 'crypto', key: crypto.randomBytes(32).toString('base64'), createdAt: now(), updatedAt: now() };
    await store.insert('_system:settings', [d]);
  }
  return (rootKey = Buffer.from(d.key, 'base64'));
}
const appKey = async (appId) => Buffer.from(crypto.hkdfSync('sha256', await serverKey(), Buffer.alloc(0), `masterapi:app:${appId}`, 32));

router.post('/crypto/encrypt', ah(async (req, res) => {
  const b = req.body || {};
  let plain, kind;
  if (typeof b.text === 'string') { plain = str(b.text, 'text'); kind = 't'; }
  else if ('json' in b) { plain = JSON.stringify(b.json); kind = 'j'; if (plain.length > MAX_TEXT) throw bad('json is too large'); }
  else throw bad('Send { "text": "..." } or { "json": {...} }');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', await appKey(req.client.id), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  // v1.<kind>.<iv>.<tag>.<data>, all base64url: safe to store anywhere and to put in a URL.
  res.json({ ciphertext: ['v1', kind, iv.toString('base64url'), c.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.'), algorithm: 'AES-256-GCM' });
}));
router.post('/crypto/decrypt', ah(async (req, res) => {
  const parts = str((req.body || {}).ciphertext ?? '', 'ciphertext', MAX_TEXT * 2).split('.');
  if (parts.length !== 5 || parts[0] !== 'v1') throw bad('That is not a ciphertext from /crypto/encrypt');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', await appKey(req.client.id), Buffer.from(parts[2], 'base64url'));
    d.setAuthTag(Buffer.from(parts[3], 'base64url'));
    const plain = Buffer.concat([d.update(Buffer.from(parts[4], 'base64url')), d.final()]).toString('utf8');
    res.json(parts[1] === 'j' ? { json: JSON.parse(plain) } : { text: plain });
  } catch {
    throw bad('Could not decrypt: the ciphertext was changed, or it was made by another app or another server key');
  }
}));

const HASHES = ['sha256', 'sha512', 'sha384', 'sha1', 'md5'];
const algo = (a = 'sha256') => { a = String(a).toLowerCase().replace('-', ''); if (!HASHES.includes(a)) throw bad(`algorithm must be one of ${HASHES.join(', ')}`); return a; };
const encoding = (e = 'hex') => { if (!['hex', 'base64', 'base64url'].includes(e)) throw bad('encoding must be hex, base64 or base64url'); return e; };
router.post('/crypto/hash', ah(async (req, res) => {
  const b = req.body || {};
  const a = algo(b.algorithm), e = encoding(b.encoding);
  res.json({ hash: crypto.createHash(a).update(str(b.text, 'text')).digest(e), algorithm: a, encoding: e, ...(a === 'md5' || a === 'sha1' ? { note: `${a} is fine for checksums but not for security` } : {}) });
}));
router.post('/crypto/hmac', ah(async (req, res) => {
  const b = req.body || {};
  const a = algo(b.algorithm), e = encoding(b.encoding);
  res.json({ hmac: crypto.createHmac(a, str(b.secret, 'secret', 10000)).update(str(b.text, 'text')).digest(e), algorithm: a, encoding: e });
}));
router.post('/crypto/password/hash', ah(async (req, res) => {
  const pw = str((req.body || {}).password, 'password', 1000);
  if (!pw) throw bad('password is required');
  res.json({ hash: hashPassword(pw), algorithm: 'scrypt' });
}));
router.post('/crypto/password/verify', ah(async (req, res) => {
  const b = req.body || {};
  let valid = false;
  try { valid = verifyPassword(str(b.password, 'password', 1000), str(b.hash, 'hash', 1000)); } catch (e) { if (e instanceof ApiError) throw e; }
  res.json({ valid });
}));
router.get('/crypto/random', (req, res) => {
  const n = Math.min(1024, Math.max(1, Number(req.query.bytes) || 32));
  const e = encoding(req.query.encoding || 'hex');
  res.json({ value: crypto.randomBytes(n).toString(e), bytes: n, encoding: e });
});

// ---------------- IDs & QR codes ----------------
const count = (v, max = 100) => Math.min(max, Math.max(1, Number(v) || 1));
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';   // no 0/O, 1/l/I: easy to read aloud
function shortId(len) {
  let out = '';
  while (out.length < len) for (const byte of crypto.randomBytes(len * 2)) if (byte < 228 && out.length < len) out += ALPHABET[byte % 57];
  return out;
}
router.get('/ids/uuid', (req, res) => {
  const ids = Array.from({ length: count(req.query.count) }, () => crypto.randomUUID());
  res.json({ id: ids[0], ids });
});
router.get('/ids/short', (req, res) => {
  const len = Math.min(64, Math.max(4, Number(req.query.length) || 12));
  const ids = Array.from({ length: count(req.query.count) }, () => shortId(len));
  res.json({ id: ids[0], ids });
});
const SEQ = /^[A-Za-z0-9_.:-]{1,64}$/;
router.post('/ids/sequence/:name', ah(async (req, res) => {
  if (!SEQ.test(req.params.name)) throw bad('Sequence names use letters, numbers and _ . : - (max 64)');
  const b = req.body || {};
  const prefix = typeof b.prefix === 'string' ? b.prefix.slice(0, 20) : '';
  const pad = Math.min(12, Math.max(0, Number(b.pad ?? 4)));
  const r = await getStore().inc(`app:${req.client.id}:_sequences`, { id: req.params.name }, 'value', 1, { id: req.params.name, createdAt: now() });
  res.json({ id: prefix + String(r.value).padStart(pad, '0'), number: r.value, sequence: req.params.name });
}));

async function qr(b) {
  const QRCode = require('qrcode');
  const text = str(b.text, 'text', 2000);
  if (!text) throw bad('text is required (a link or any text up to 2000 characters)');
  const format = b.format === 'png' ? 'png' : 'svg';
  const size = Math.min(1024, Math.max(64, Number(b.size) || 256));
  const opts = { margin: 2, width: size, errorCorrectionLevel: ['L', 'M', 'Q', 'H'].includes(b.level) ? b.level : 'M',
    color: { dark: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#000000', light: /^#[0-9a-f]{6}$/i.test(b.background || '') ? b.background : '#ffffff' } };
  try {
    if (format === 'png') return { format, buf: await QRCode.toBuffer(text, { ...opts, type: 'png' }) };
    return { format, buf: Buffer.from(await QRCode.toString(text, { ...opts, type: 'svg' })) };
  } catch { throw bad('That text is too long for a QR code'); }
}
router.get('/qr', ah(async (req, res) => {
  const out = await qr(req.query);
  res.set({ 'Content-Type': out.format === 'png' ? 'image/png' : 'image/svg+xml', 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
  res.send(out.buf);
}));
router.post('/qr', ah(async (req, res) => {
  const out = await qr(req.body || {});
  res.json({ format: out.format, dataUrl: `data:${out.format === 'png' ? 'image/png' : 'image/svg+xml'};base64,${out.buf.toString('base64')}` });
}));

// ---------------- One-time codes ----------------
// A 6-digit code for checking an email address or phone number (sign-up, password reset, confirming an action).
// The code is stored hashed, lasts 10 minutes, allows 5 tries, and a new one replaces the old one.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const allowTo = limiter(5, 600e3);                                             // per person: 5 codes in 10 minutes
const allowApp = limiter(Number(process.env.OTP_PER_HOUR) || 100, 3600e3);   // per app: 100 an hour
const otpNs = (req) => `app:${req.client.id}:_otp`;
const target = (b) => {
  const to = String(b.to || '').trim().toLowerCase();
  if (!EMAIL.test(to) && !PHONE.test(to)) throw bad('to must be an email address or a phone number');
  const purpose = String(b.purpose || 'verify').slice(0, 40);
  return { to, purpose, id: crypto.createHash('sha256').update(`${purpose}\n${to}`).digest('hex') };
};
const codeHash = (req, id, code) => crypto.createHmac('sha256', `${config.tokenSecret}:${req.client.id}`).update(`${id}:${code}`).digest('hex');

router.post('/otp/send', ah(async (req, res) => {
  const b = req.body || {};
  const t = target(b);
  const deliver = b.deliver === 'none' ? 'none' : 'email';
  if (deliver === 'email' && !EMAIL.test(t.to)) throw bad('Only email addresses can be sent a code by this server. For a phone, use "deliver": "none" and send the code with your SMS provider.');
  if (deliver === 'email' && !mail.enabled()) throw new ApiError(503, 'Email is not set up on this server (EMAIL_USER + EMAIL_PASS for Gmail, or RESEND_API_KEY). Use "deliver": "none" to get the code back and send it yourself.');
  if (!allowTo(`${req.client.id}:${t.to}`) || !allowApp(req.client.id)) { res.set('Retry-After', '600'); throw new ApiError(429, 'Too many codes sent. Please wait a few minutes.'); }
  const minutes = Math.min(60, Math.max(1, Number(b.minutes) || 10));
  const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  const doc = { id: t.id, purpose: t.purpose, hash: codeHash(req, t.id, code), tries: 0, expiresAt: new Date(Date.now() + minutes * 60e3).toISOString(), createdAt: now(), updatedAt: now() };
  const store = getStore();
  await store.delete(otpNs(req), { id: t.id });
  await store.insert(otpNs(req), [doc]);
  if (deliver === 'email') {
    // Uses the "otp" email template: the app's own if it saved one (console → Services → Email → Templates), else the built-in one.
    const templates = require('../lib/templates');
    const tz = String(b.timezone || process.env.TIMEZONE || 'Africa/Johannesburg');
    let time;
    try { time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }).format(new Date(doc.expiresAt)); } catch { time = new Date(doc.expiresAt).toUTCString(); }
    const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    const data = { passcode: code, minutes, time, company: str(b.company, 80) || req.client.name, website: str(b.website), logoUrl: str(b.logoUrl), color: /^#[0-9a-f]{3,8}$/i.test(b.color || '') ? b.color : undefined };
    try {
      const f = templates.fill(await templates.find(req.client, b.template || 'otp'), Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)));
      await mail.send({ to: t.to, subject: f.subject, text: f.text, html: f.html, params: { ...data, passcode: code, minutes, time }, emailjsTemplate: process.env.EMAILJS_OTP_TEMPLATE_ID || undefined });
    } catch (e) {
      await store.delete(otpNs(req), { id: t.id });
      if (e.status === 404) throw e;
      throw new ApiError(502, `The code could not be emailed: ${e.message}`);
    }
    return res.json({ sent: true, to: t.to, expiresAt: doc.expiresAt });
  }
  res.json({ sent: false, code, to: t.to, expiresAt: doc.expiresAt, note: 'Send this code to the person yourself (SMS, WhatsApp...). Never show it in the browser of the person being checked.' });
}));

router.post('/otp/verify', ah(async (req, res) => {
  const b = req.body || {};
  const t = target(b);
  const code = String(b.code || '').replace(/\s/g, '');
  const store = getStore();
  const d = await store.findOne(otpNs(req), { id: t.id });
  if (!d) return res.json({ valid: false, reason: 'No code was sent, or it was already used' });
  if (Date.parse(d.expiresAt) < Date.now()) { await store.delete(otpNs(req), { id: t.id }); return res.json({ valid: false, reason: 'The code has expired' }); }
  if (d.tries >= 5) { await store.delete(otpNs(req), { id: t.id }); return res.json({ valid: false, reason: 'Too many wrong tries. Ask for a new code' }); }
  const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(codeHash(req, t.id, code)), Buffer.from(d.hash));
  if (!ok) { await store.update(otpNs(req), { id: t.id }, { tries: d.tries + 1, updatedAt: now() }); return res.json({ valid: false, reason: 'Wrong code', triesLeft: 4 - d.tries }); }
  await store.delete(otpNs(req), { id: t.id });   // a code works once
  res.json({ valid: true, to: t.to, purpose: t.purpose });
}));

module.exports = router;
