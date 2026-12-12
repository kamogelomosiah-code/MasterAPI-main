// Mail service: sends email through whichever of these is set up, trying them in order.
//   1. Gmail (or any SMTP) with nodemailer: EMAIL_USER + EMAIL_PASS (a Gmail App Password). EMAIL_SERVICE (default gmail),
//      or SMTP_HOST / SMTP_PORT for another provider. Note: Render's FREE plan blocks SMTP ports, so this only works on a
//      paid Render plan or another host. On the free plan use 2 or 3.
//   2. Gmail over HTTPS through a tiny Google Apps Script you deploy (GMAIL_SCRIPT_URL + GMAIL_SCRIPT_SECRET):
//      sends from your own Gmail and works on Render's free plan. The script is shown in the console (Services → Mail).
//   3. Resend's HTTPS API: RESEND_API_KEY.
//   Mailtrap's Email Sending API (MAILTRAP_API_TOKEN) is tried before all of them when set: HTTPS, so it works on Render's free plan.
//   Mailtrap's SMTP works through 1 instead (SMTP_HOST=live.smtp.mailtrap.io, see .env.example), on hosts that allow SMTP.
const config = require('../config');
const env = process.env;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const htmlToText = (h) => String(h).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li|tr)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

// ---- 1. SMTP (Gmail by default) ----
const smtpReady = () => Boolean(env.EMAIL_USER && env.EMAIL_PASS);
let transport = null, transportKey = '';
let smtpBlockedUntil = 0;   // after a network failure (e.g. Render free plan), skip SMTP for a while instead of waiting each time
function smtp() {
  const key = [env.EMAIL_USER, env.EMAIL_PASS, env.EMAIL_SERVICE, env.SMTP_HOST, env.SMTP_PORT].join('|');
  if (transport && transportKey === key) return transport;
  const nodemailer = require('nodemailer');
  const common = { auth: { user: env.EMAIL_USER, pass: String(env.EMAIL_PASS).replace(/\s+/g, '') }, connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000 };
  transport = env.SMTP_HOST
    ? nodemailer.createTransport({ host: env.SMTP_HOST, port: Number(env.SMTP_PORT) || 587, secure: Number(env.SMTP_PORT) === 465, ...common, ...(env.SMTP_INSECURE === '1' ? { tls: { rejectUnauthorized: false } } : {}) })
    : nodemailer.createTransport({ service: env.EMAIL_SERVICE || 'gmail', ...common });
  transportKey = key;
  return transport;
}
const fromAddress = () => env.MAIL_FROM || (env.EMAIL_USER ? `${env.MAIL_FROM_NAME || 'MasterAPI'} <${env.EMAIL_USER}>` : config.mailFrom);
async function viaSmtp(m) {
  try {
    await smtp().sendMail({ from: fromAddress(), to: m.to, cc: m.cc, bcc: m.bcc, replyTo: m.replyTo, subject: m.subject, text: m.text, html: m.html });
  } catch (e) {
    if (/ETIMEDOUT|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ESOCKET|ECONNECTION|Greeting never received|timeout/i.test(`${e.code} ${e.message}`)) {
      smtpBlockedUntil = Date.now() + 10 * 60e3;
      throw new Error('Could not connect to the Gmail/SMTP server. Render’s free plan blocks SMTP: use the Gmail script (GMAIL_SCRIPT_URL) or Resend instead');
    }
    if (e.code === 'EAUTH' || e.responseCode === 535) throw new Error('Gmail refused the login. EMAIL_PASS must be a 16-letter Google App Password (Google Account → Security → 2-Step Verification → App passwords), not your normal password');
    throw new Error(`Gmail/SMTP: ${e.message}`);
  }
}

// ---- 2. Gmail through Google Apps Script (HTTPS) ----
const scriptReady = () => Boolean(env.GMAIL_SCRIPT_URL && env.GMAIL_SCRIPT_SECRET);
async function viaScript(m) {
  let r;
  try {
    r = await fetch(env.GMAIL_SCRIPT_URL, { method: 'POST', headers: { 'content-type': 'text/plain' }, redirect: 'follow', signal: AbortSignal.timeout(20000),
      body: JSON.stringify({ secret: env.GMAIL_SCRIPT_SECRET, to: [].concat(m.to).join(','), cc: m.cc && [].concat(m.cc).join(','), bcc: m.bcc && [].concat(m.bcc).join(','), replyTo: m.replyTo, subject: m.subject, text: m.text || htmlToText(m.html || ''), html: m.html, name: env.MAIL_FROM_NAME || 'MasterAPI' }) });
  } catch (e) { throw new Error(`The Gmail script did not answer (${e.name === 'TimeoutError' ? 'timed out' : e.message})`); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.ok) throw new Error(`Gmail script: ${j?.error || `answered HTTP ${r.status} (is it deployed as a web app that "Anyone" can access?)`}`);
}

// ---- Mailtrap Email Sending API ----
const mailtrapReady = () => Boolean(config.mailtrapToken);
/** "Jo <jo@x.co>" or "jo@x.co" -> { email, name? } as Mailtrap wants it. */
function mtAddress(a) {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(String(a));
  return m ? { email: m[2].trim(), ...(m[1] ? { name: m[1].replace(/^"|"$/g, '') } : {}) } : { email: String(a).trim() };
}
const mtList = (v) => (v ? [].concat(v).filter(Boolean).map(mtAddress) : undefined);
async function viaMailtrap(m) {
  const cc = mtList(m.cc), bcc = mtList(m.bcc);
  const body = {
    from: { email: config.mailtrapFromEmail, name: config.mailtrapFromName },
    to: mtList(m.to),
    ...(cc?.length ? { cc } : {}),
    ...(bcc?.length ? { bcc } : {}),
    ...(m.replyTo ? { reply_to: mtAddress(m.replyTo) } : {}),
    subject: m.subject,
    text: m.text || htmlToText(m.html || ''),
    ...(m.html ? { html: m.html } : {}),
    category: config.mailtrapCategory,
  };
  let r;
  try {
    r = await fetch(config.mailtrapUrl, { method: 'POST', headers: { authorization: `Bearer ${config.mailtrapToken}`, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  } catch (e) { throw new Error(`Mailtrap did not answer (${e.name === 'TimeoutError' ? 'timed out' : e.message})`); }
  const j = await r.json().catch(() => null);
  if (r.ok && j?.success !== false) return;
  const why = Array.isArray(j?.errors) ? j.errors.join('; ') : j?.error || j?.message || `HTTP ${r.status}`;
  if (r.status === 401 || r.status === 403) throw new Error(`Mailtrap refused the token or sender (${why}). Check MAILTRAP_API_TOKEN, and that MAILTRAP_FROM_EMAIL is on a domain verified in Mailtrap`);
  throw new Error(`Mailtrap: ${why}`);
}

// ---- 3. Resend ----
const resendReady = () => Boolean(config.resendKey);
async function viaResend(m) {
  const r = await fetch(config.resendUrl, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.resendKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: config.mailFrom, to: [].concat(m.to), cc: m.cc, bcc: m.bcc, reply_to: m.replyTo, subject: m.subject, text: m.text, html: m.html }),
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`Resend answered HTTP ${r.status}`);
}

const PROVIDERS = [
  { id: 'mailtrap', name: 'Mailtrap (Email Sending API)', ready: mailtrapReady, send: viaMailtrap, env: 'MAILTRAP_API_TOKEN' },
  { id: 'gmail', name: 'Gmail (SMTP)', ready: smtpReady, send: viaSmtp, env: 'EMAIL_USER + EMAIL_PASS' },
  { id: 'gmail-script', name: 'Gmail (Apps Script, works on Render free)', ready: scriptReady, send: viaScript, env: 'GMAIL_SCRIPT_URL + GMAIL_SCRIPT_SECRET' },
  { id: 'resend', name: 'Resend', ready: resendReady, send: viaResend, env: 'RESEND_API_KEY' },
];
const enabled = () => PROVIDERS.some((p) => p.ready());
const status = () => PROVIDERS.map((p) => ({ id: p.id, name: p.name, ready: p.ready(), env: p.env, ...(p.id === 'gmail' && smtpBlockedUntil > Date.now() ? { note: 'Could not connect recently (Render free plan blocks SMTP). Skipped for now.' } : {}) }));

/** Sends one email. Tries each provider that is set up; returns { provider }. Throws with every reason if all fail. */
async function send(m) {
  const errors = [];
  for (const p of PROVIDERS) {
    if (!p.ready()) continue;
    if (p.id === 'gmail' && smtpBlockedUntil > Date.now() && PROVIDERS.some((q) => q.id !== 'gmail' && q.ready())) { errors.push(`${p.name}: skipped (could not connect a moment ago)`); continue; }
    try { await p.send(m); return { provider: p.id }; } catch (e) { errors.push(e.message); }
  }
  if (!errors.length) throw new Error('Email is not set up on this server. Add MAILTRAP_API_TOKEN, EMAIL_USER and EMAIL_PASS (Gmail), GMAIL_SCRIPT_URL, or RESEND_API_KEY');
  throw new Error(errors.join('; '));
}

/** The email an owner gets when someone uses a contact form. Visitor text is escaped. */
function contactEmail({ name, email, subject, message, appName }) {
  const subj = `[${appName}] ${subject || 'New message'} from ${name}`.slice(0, 200);
  const text = `From: ${name} <${email}>\nSubject: ${subject || 'N/A'}\n\n${message}`;
  const html = `<div style="font-family:system-ui,sans-serif;max-width:600px;padding:20px;border:1px solid #e2e8f0;border-radius:14px">
<h2 style="margin:0 0 12px;font-size:18px">New message from ${esc(appName)}</h2>
<p style="margin:4px 0"><b>Name:</b> ${esc(name)}</p>
<p style="margin:4px 0"><b>Email:</b> <a href="mailto:${esc(email)}">${esc(email)}</a></p>
<p style="margin:4px 0"><b>Subject:</b> ${esc(subject || 'N/A')}</p>
<hr style="border:none;border-top:1px solid #e2e8f0;margin:14px 0">
<div style="white-space:pre-wrap;line-height:1.6">${esc(message)}</div></div>`;
  return { subject: subj, text, html };
}

/** Google Apps Script that sends mail from your Gmail. Deploy → New deployment → Web app → Execute as: Me, Who has access: Anyone. */
const SCRIPT = `// MasterAPI mail relay: sends email from your Gmail over HTTPS.
// 1. Go to script.google.com → New project, paste this, and change SECRET.
// 2. Deploy → New deployment → type "Web app" → Execute as: Me → Who has access: Anyone → Deploy, allow access.
// 3. On Render add GMAIL_SCRIPT_URL (the web app URL) and GMAIL_SCRIPT_SECRET (the same secret).
const SECRET = 'change-me-to-a-long-random-secret';

function doPost(e) {
  const out = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.secret !== SECRET) return out({ ok: false, error: 'Wrong secret' });
    const opts = { name: d.name || 'MasterAPI' };
    if (d.html) opts.htmlBody = d.html;
    if (d.replyTo) opts.replyTo = d.replyTo;
    if (d.cc) opts.cc = d.cc;
    if (d.bcc) opts.bcc = d.bcc;
    GmailApp.sendEmail(d.to, d.subject || '(no subject)', d.text || '', opts);
    return out({ ok: true, remaining: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}
`;

module.exports = { enabled, send, status, contactEmail, esc, htmlToText, SCRIPT, fromAddress };
