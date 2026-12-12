// Mail service.
//   POST /api/v1/mail/contact { name, email, subject?, message } — a contact form: always saved (collection "contact_messages"), and emailed to the app's contact address.
//   POST /api/v1/mail/send { to, subject, text | html, cc?, bcc?, replyTo? } — send any email (welcome mails, receipts, alerts).
//     Sent from the server's Gmail (or Resend), so only the server owner's apps can use it, unless MAIL_SEND_FOR_ALL=on.
const router = require('express').Router();
const { ah, bad, ApiError } = require('../lib/errors');
const mail = require('../lib/mail');
const config = require('../config');
const { limiter } = require('../lib/limits');
const { getStore, newId, now } = require('../lib/store');

const allow = limiter(config.mailPerHour, 3600e3);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text = (v, name, max, required) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s && required) throw bad(`${name} is required`);
  if (s.length > max) throw bad(`${name} must be ${max} characters or fewer`);
  return s;
};

/** EmailJS settings a browser can use to send by itself (public values only). */
router.get('/mail/emailjs', (req, res) => {
  const ej = mail.emailjsPublic();
  res.json(ej ? { configured: true, ...ej } : { configured: false });
});

router.post('/mail/contact', ah(async (req, res) => {
  const b = req.body || {};
  const name = text(b.name, 'name', 100, true);
  const email = text(b.email, 'email', 255, true);
  if (!EMAIL.test(email)) throw bad('A valid email address is required');
  const subject = text(b.subject, 'subject', 200, false);
  const message = text(b.message, 'message', 5000, true);
  if (!allow(req.client.id)) {
    res.set('Retry-After', '600');
    throw new ApiError(429, 'Too many messages. Please try again later.');
  }

  const ns = `app:${req.client.id}:contact_messages`;
  const doc = { id: newId(), name, email, subject, message, read: false, emailed: false, createdAt: now(), updatedAt: now() };
  await getStore().insert(ns, [doc]);

  const to = req.client.contactEmail || config.mailTo || mail.emailjsPublic()?.fromEmail;
  let note = '';
  if (!mail.enabled()) note = 'Email is not configured on this server (set up EmailJS, EMAIL_USER + EMAIL_PASS for Gmail, or RESEND_API_KEY). The message was saved.';
  else if (!to) note = 'No contact email is set for this app (set MAIL_TO). The message was saved.';
  else {
    try {
      await mail.send({ to, replyTo: email, ...mail.contactEmail({ name, email, subject, message, appName: req.client.name }) });
      doc.emailed = true;
      await getStore().update(ns, { id: doc.id }, { emailed: true });
    } catch (e) {
      note = `${e.name === 'TimeoutError' ? 'The mail provider timed out' : e.message}. The message was saved.`;
    }
  }
  res.status(201).json({ ok: true, id: doc.id, saved: true, emailed: doc.emailed, ...(note ? { note } : {}) });
}));

// ---- Templates ----
//   GET /mail/templates  ·  GET|PUT|DELETE /mail/templates/:name { subject, html, text?, description?, sample? }
//   POST /mail/templates/:name/preview { data } (or POST /mail/preview { subject, html, data }) → { subject, html, text }
const templates = require('../lib/templates');
router.get('/mail/templates', ah(async (req, res) => res.json({ data: await templates.list(req.client) })));
router.get('/mail/templates/:name', ah(async (req, res) => { const t = await templates.find(req.client, req.params.name); res.json({ data: (await templates.list(req.client)).find((x) => x.name === t.id) }); }));
router.put('/mail/templates/:name', ah(async (req, res) => res.json({ data: await templates.save(req.client, req.params.name, req.body || {}) })));
router.delete('/mail/templates/:name', ah(async (req, res) => { await templates.remove(req.client, req.params.name); res.json({ deleted: true }); }));
router.post('/mail/templates/:name/preview', ah(async (req, res) => {
  const t = await templates.find(req.client, req.params.name);
  res.json(templates.fill(t, { company: req.client.name, ...((req.body || {}).data || t.sample || {}) }));
}));
router.post('/mail/preview', ah(async (req, res) => {
  const b = req.body || {};
  if (!b.html) throw bad('Send { subject, html, data }');
  res.json(templates.fill({ subject: String(b.subject || ''), html: String(b.html).slice(0, 200000), text: b.text ? String(b.text) : '' }, { company: req.client.name, ...(b.data || {}) }));
}));

const allowSend = limiter(Number(process.env.MAIL_SEND_PER_HOUR) || 50, 3600e3);
const list = (v, name) => {
  const a = (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  const badOne = a.find((x) => !EMAIL.test(x) || x.length > 255);
  if (badOne) throw bad(`${name}: “${badOne}” is not an email address`);
  return a;
};
router.post('/mail/send', ah(async (req, res) => {
  if (req.client.ownerId && !/^(on|true|1|yes)$/i.test(process.env.MAIL_SEND_FOR_ALL || '')) {
    throw new ApiError(403, 'Sending any email is only for the server owner’s apps (it uses the server’s Gmail). Use /mail/contact, or ask the owner to set MAIL_SEND_FOR_ALL=on.');
  }
  const b = req.body || {};
  const to = list(b.to, 'to'), cc = list(b.cc, 'cc'), bcc = list(b.bcc, 'bcc');
  if (!to.length) throw bad('to is required: an email address, or a list of them');
  if (to.length + cc.length + bcc.length > 20) throw bad('At most 20 recipients per email');
  let subject, html, body;
  if (b.template) {
    // { template: 'welcome', data: { name: 'Thabo', … } }: one of the app's templates (or a built-in one), filled in.
    const f = templates.fill(await templates.find(req.client, b.template), { company: req.client.name, ...(b.data && typeof b.data === 'object' ? b.data : {}) });
    subject = b.subject ? text(b.subject, 'subject', 300, true) : f.subject; html = f.html; body = f.text;
  } else {
    subject = text(b.subject, 'subject', 300, true);
    html = typeof b.html === 'string' ? b.html.slice(0, 200000) : '';
    body = text(b.text, 'text', 100000, !html) || mail.htmlToText(html);
  }
  const replyTo = b.replyTo ? list(b.replyTo, 'replyTo')[0] : undefined;
  if (!mail.enabled()) throw new ApiError(503, 'Email is not set up on this server. Add EmailJS (EMAILJS_PUBLIC_KEY, EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID), EMAIL_USER and EMAIL_PASS (a Gmail App Password), GMAIL_SCRIPT_URL, or RESEND_API_KEY on the server.');
  if (!allowSend(req.client.id)) { res.set('Retry-After', '600'); throw new ApiError(429, 'Too many emails from this app. Please try again later.'); }
  let r;
  try { r = await mail.send({ to, cc: cc.length ? cc : undefined, bcc: bcc.length ? bcc : undefined, replyTo, subject, text: body, html: html || undefined }); }
  catch (e) {
    // Browsers can still send through EmailJS directly: the SDK uses these to try that once.
    const ej = mail.emailjsPublic();
    throw new ApiError(502, `The email was not sent: ${e.message}`, ej ? { emailjs: { ...ej, params: mail.emailjsParams({ to, cc, bcc, replyTo, subject, text: body, html }) } } : undefined);
  }
  const day = now().slice(0, 10);
  getStore().inc('_system:usage', { id: `${req.client.id}:${day}` }, 'emails', 1, { id: `${req.client.id}:${day}`, appId: req.client.id, day, createdAt: now() }).catch(() => {});
  res.json({ sent: true, to, via: r.provider });
}));

module.exports = router;
