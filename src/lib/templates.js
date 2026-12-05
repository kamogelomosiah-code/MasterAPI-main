// Email templates: HTML with {{fields}} that are filled in when the email is sent.
//   {{name}}               the value, made safe for HTML
//   {{#name}} … {{/name}}  only shown when name has a value      {{^name}} … {{/name}}  only shown when it has none
// Built-in templates (an app can save its own with the same name to replace one): otp, welcome, message.
// Each app can also save its own templates (console → Services → Email → Templates, or PUT /api/v1/mail/templates/:name).
const { getStore, now } = require('./store');
const { bad, notFound } = require('./errors');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const get = (data, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), data);
const has = (v) => !(v === undefined || v === null || v === false || v === '' || (Array.isArray(v) && !v.length));

/** Fills {{fields}} in a template. Values are escaped, so data can never add HTML. */
function render(tpl, data = {}, { html = true } = {}) {
  let out = String(tpl);
  // Sections, innermost first, so they can be nested.
  for (let i = 0; i < 20; i++) {
    const next = out.replace(/\{\{([#^])\s*([\w.]+)\s*\}\}((?:(?!\{\{[#^]\s*\2\s*\}\})[\s\S])*?)\{\{\/\s*\2\s*\}\}/g, (m, kind, key, inner) => ((kind === '#') === has(get(data, key)) ? inner : ''));
    if (next === out) break;
    out = next;
  }
  return out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => { const v = get(data, key); return v === undefined || v === null ? '' : html ? esc(v) : String(v); });
}
/** The {{fields}} a template uses. */
const fields = (...parts) => [...new Set(parts.join('\n').match(/\{\{\s*[#^/]?\s*[\w.]+\s*\}\}/g)?.map((m) => m.replace(/[{}#^/\s]/g, '')) || [])];

// A clean, mobile-friendly frame that works in Gmail, Outlook and phone mail apps (tables and inline styles only).
const frame = (body) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>{{subject}}</title></head>
<body style="margin:0;padding:0;background:#f4f5f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:14px;border:1px solid #e6e8ec;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:15px;line-height:1.6;color:#1f2430">
<tr><td style="padding:22px 28px 16px;border-bottom:1px solid #eef0f3">
  {{#website}}<a href="{{website}}" target="_blank" style="text-decoration:none;color:#1f2430">{{/website}}{{#logoUrl}}<img src="{{logoUrl}}" alt="{{company}}" height="32" style="height:32px;vertical-align:middle;border:0;margin-right:8px">{{/logoUrl}}<b style="font-size:16px;vertical-align:middle">{{company}}</b>{{#website}}</a>{{/website}}
</td></tr>
<tr><td style="padding:24px 28px 8px">
${body}
</td></tr>
<tr><td style="padding:16px 28px 22px;border-top:1px solid #eef0f3;font-size:12px;color:#8a91a0">
  {{company}}{{#website}} · <a href="{{website}}" target="_blank" style="color:#8a91a0">{{website}}</a>{{/website}}
</td></tr>
</table></td></tr></table></body></html>`;

const BUILT_IN = {
  otp: {
    description: 'A one-time passcode (OTP) for signing in or confirming an email. Sent for you by POST /otp/send.',
    subject: '{{passcode}} is your {{company}} code',
    sample: { passcode: '482913', minutes: 15, time: '14:45', company: 'My Shop', website: 'https://myshop.co.za', logoUrl: '', color: '#2563eb' },
    html: frame(`  <p style="margin:0 0 12px">To authenticate, please use the following One Time Password (OTP):</p>
  <p style="margin:0 0 16px"><span style="display:inline-block;font-size:30px;font-weight:700;letter-spacing:8px;padding:12px 18px;border-radius:10px;background:#f4f6fb;color:{{color}};border:1px dashed {{color}};font-family:'SFMono-Regular',Menlo,Consolas,monospace">{{passcode}}</span></p>
  <p style="margin:0 0 12px">This OTP will be valid for <b>{{minutes}} minutes</b>{{#time}}, until <b>{{time}}</b>{{/time}}.</p>
  <p style="margin:0 0 12px;color:#5b6271;font-size:14px">Do not share this OTP with anyone. If you didn't make this request, you can safely ignore this email. {{company}} will never contact you about this email or ask for any login codes or links. Beware of phishing scams.</p>
  <p style="margin:0 0 4px">Thanks for visiting {{company}}!</p>`),
    text: 'Your {{company}} code is {{passcode}}. It is valid for {{minutes}} minutes{{#time}}, until {{time}}{{/time}}. Do not share it with anyone. If you did not ask for it, ignore this email.',
  },
  welcome: {
    description: 'A welcome email after someone signs up, with a button.',
    subject: 'Welcome to {{company}}, {{name}}!',
    sample: { name: 'Thabo', company: 'My Shop', website: 'https://myshop.co.za', buttonText: 'Start shopping', buttonUrl: 'https://myshop.co.za', logoUrl: '', color: '#2563eb' },
    html: frame(`  <h1 style="margin:0 0 12px;font-size:22px">Welcome, {{name}}!</h1>
  <p style="margin:0 0 16px">Thanks for joining {{company}}. Your account is ready.</p>
  {{#buttonUrl}}<p style="margin:0 0 18px"><a href="{{buttonUrl}}" target="_blank" style="display:inline-block;background:{{color}};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:10px">{{buttonText}}</a></p>{{/buttonUrl}}
  <p style="margin:0 0 4px;color:#5b6271;font-size:14px">If you have any questions, just reply to this email.</p>`),
    text: 'Welcome to {{company}}, {{name}}! Your account is ready.{{#buttonUrl}} {{buttonText}}: {{buttonUrl}}{{/buttonUrl}}',
  },
  message: {
    description: 'A simple branded message: a heading, your text, and an optional button.',
    subject: '{{title}}',
    sample: { title: 'Your order has shipped', message: 'Good news! Your order #1042 is on its way.', company: 'My Shop', website: 'https://myshop.co.za', buttonText: 'Track order', buttonUrl: 'https://myshop.co.za/orders/1042', logoUrl: '', color: '#2563eb' },
    html: frame(`  <h1 style="margin:0 0 12px;font-size:22px">{{title}}</h1>
  <p style="margin:0 0 16px;white-space:pre-line">{{message}}</p>
  {{#buttonUrl}}<p style="margin:0 0 8px"><a href="{{buttonUrl}}" target="_blank" style="display:inline-block;background:{{color}};color:#ffffff;text-decoration:none;font-weight:600;padding:12px 22px;border-radius:10px">{{buttonText}}</a></p>{{/buttonUrl}}`),
    text: '{{title}}\n\n{{message}}{{#buttonUrl}}\n\n{{buttonText}}: {{buttonUrl}}{{/buttonUrl}}',
  },
};
const DEFAULTS = { color: '#2563eb', buttonText: 'Open' };

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const ns = (app) => `app:${app.id}:_mailtemplates`;
const view = (t, builtIn) => ({ name: t.id || t.name, builtIn: Boolean(builtIn), description: t.description || '', subject: t.subject, html: t.html, text: t.text || '', fields: fields(t.subject, t.html, t.text || ''), ...(t.sample ? { sample: t.sample } : {}), ...(t.updatedAt ? { updatedAt: t.updatedAt } : {}) });

async function list(app) {
  const own = await getStore().find(ns(app), {}, { sort: [['id', 1]], limit: 200 });
  const names = new Set(own.map((t) => t.id));
  return [...own.map((t) => ({ ...view(t), overridesBuiltIn: Boolean(BUILT_IN[t.id]) })), ...Object.entries(BUILT_IN).filter(([n]) => !names.has(n)).map(([n, t]) => view({ ...t, name: n }, true))];
}
/** The app's own template with that name, else the built-in one. */
async function find(app, name) {
  const n = String(name || '').toLowerCase();
  const own = await getStore().findOne(ns(app), { id: n });
  if (own) return own;
  if (BUILT_IN[n]) return { id: n, ...BUILT_IN[n] };
  throw notFound(`No email template called “${name}”`);
}
async function save(app, name, body = {}) {
  const n = String(name || '').toLowerCase();
  if (!NAME.test(n)) throw bad('Template names use lowercase letters, numbers and - (2 to 40 characters), e.g. order-shipped');
  const subject = String(body.subject || '').trim(), html = String(body.html || '');
  if (!subject || subject.length > 300) throw bad('subject is required (max 300 characters)');
  if (!html.trim() || html.length > 200000) throw bad('html is required (max 200,000 characters)');
  const t = { id: n, subject, html, text: String(body.text || '').slice(0, 50000), description: String(body.description || '').slice(0, 300), sample: body.sample && typeof body.sample === 'object' ? body.sample : undefined, updatedAt: now() };
  const store = getStore();
  if (!(await store.update(ns(app), { id: n }, t, { replace: true }))) await store.insert(ns(app), [{ ...t, createdAt: now() }]);
  return view(t);
}
async function remove(app, name) {
  if (!(await getStore().delete(ns(app), { id: String(name).toLowerCase() }))) throw notFound('That template is not saved for this app (built-in ones cannot be deleted)');
}
/** { subject, html, text } for a template and its data. */
function fill(t, data = {}) {
  const d = { ...DEFAULTS, ...data };
  const subject = render(t.subject, d, { html: false }).replace(/\s+/g, ' ').trim();
  const html = render(t.html, { ...d, subject });
  const text = t.text ? render(t.text, d, { html: false }) : require('./mail').htmlToText(html);
  return { subject, html, text };
}

module.exports = { render, fields, list, find, save, remove, fill, BUILT_IN };
