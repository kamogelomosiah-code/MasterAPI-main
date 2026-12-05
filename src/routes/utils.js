// Handy utilities every app needs. GET /utils lists them all, with an example for each.
// Call any of them with POST /api/v1/utils/<name> and a JSON body (or GET with the same fields in the query string).
// Custom functions can use them too: await utils('/text/slug', { text: 'Hello World' }).
const router = require('express').Router();
const dns = require('dns').promises;
const { ah, bad, notFound, ApiError } = require('../lib/errors');
const { limiter } = require('../lib/limits');

const str = (v, name, max = 100000) => { if (v === undefined || v === null || v === '') throw bad(`${name} is required`); const s = String(v); if (s.length > max) throw bad(`${name} is too long`); return s; };
const num = (v, name) => { const n = Number(v); if (v === undefined || v === '' || !Number.isFinite(n)) throw bad(`${name} must be a number`); return n; };
const luhn = (digits) => { let sum = 0; for (let i = 0; i < digits.length; i++) { let d = Number(digits[digits.length - 1 - i]); if (i % 2) { d *= 2; if (d > 9) d -= 9; } sum += d; } return sum % 10 === 0; };
const words = (t) => String(t).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter(Boolean);

// Unit conversion: each unit as a factor of its base unit (metre, kilogram, litre, metre/second, square metre, byte).
const UNITS = {
  length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, yd: 0.9144, ft: 0.3048, in: 0.0254 },
  mass: { kg: 1, g: 0.001, mg: 1e-6, t: 1000, lb: 0.45359237, oz: 0.028349523125 },
  volume: { l: 1, ml: 0.001, m3: 1000, gal: 3.785411784, qt: 0.946352946, cup: 0.2365882365, floz: 0.0295735295625 },
  speed: { ms: 1, kmh: 1 / 3.6, mph: 0.44704, knot: 0.514444 },
  area: { m2: 1, km2: 1e6, ha: 1e4, acre: 4046.8564224, ft2: 0.09290304 },
  data: { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1048576, gib: 1073741824 },
};
const toKelvin = { c: (v) => v + 273.15, f: (v) => (v - 32) * 5 / 9 + 273.15, k: (v) => v };
const fromKelvin = { c: (v) => v - 273.15, f: (v) => (v - 273.15) * 9 / 5 + 32, k: (v) => v };

function parseCsv(text, delim = ',') {
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; } else field += c; continue; }
    if (c === '"') q = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}
const csvCell = (v) => { const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
function zone(tz) { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return tz; } catch { throw bad(`Unknown time zone “${tz}”. Use names like Africa/Johannesburg or Europe/London.`); } }
function inZone(d, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'long' }).formatToParts(d).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}`, weekday: parts.weekday, timezone: tz };
}
const holidayCache = new Map();

// name → { group, description, example, run(input) }
const UTILS = {
  // ---- Checks ----
  'validate/email': { group: 'Checks', description: 'Is this a real-looking email address? Also checks the domain can receive mail.', example: { email: 'jo@gmail.com' },
    async run({ email, checkDomain = true }) {
      const e = str(email, 'email', 320).trim().toLowerCase();
      const ok = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(e) && !e.includes('..');
      if (!ok) return { email: e, valid: false, reason: 'The address is not written correctly' };
      let mx = null;
      if (checkDomain !== false && checkDomain !== 'false') {
        try { mx = (await Promise.race([dns.resolveMx(e.split('@')[1]), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 3000))])).length > 0; } catch (err) { mx = err.message === 'slow' ? null : false; }
      }
      return { email: e, valid: mx !== false, domainAcceptsMail: mx, ...(mx === false ? { reason: 'That domain cannot receive email' } : {}) };
    } },
  'validate/phone': { group: 'Checks', description: 'Cleans a phone number into international format (+27…). Local numbers starting with 0 use the country you give (default ZA).', example: { phone: '082 123 4567', country: 'ZA' },
    run({ phone, country = 'ZA' }) {
      const CODES = { ZA: '27', US: '1', CA: '1', GB: '44', NG: '234', KE: '254', BW: '267', NA: '264', ZW: '263', MZ: '258', LS: '266', SZ: '268', GH: '233', IN: '91', AU: '61', DE: '49', FR: '33' };
      const raw = str(phone, 'phone', 40);
      let d = raw.replace(/[^\d+]/g, '');
      if (d.startsWith('00')) d = '+' + d.slice(2);
      if (!d.startsWith('+')) {
        const cc = CODES[String(country).toUpperCase()];
        if (!cc) throw bad(`Unknown country ${country}. Give the number with its + code instead.`);
        d = '+' + cc + d.replace(/^0/, '');
      }
      const digits = d.slice(1);
      const valid = /^\d{8,15}$/.test(digits) && (!digits.startsWith('27') || digits.length === 11);
      return { input: raw, valid, e164: valid ? d : null, ...(valid ? {} : { reason: 'That does not look like a phone number' }) };
    } },
  'validate/za-id': { group: 'Checks', description: 'Checks a South African ID number and reads the birth date, gender and citizenship from it.', example: { id: '8001015009087' },
    run({ id }) {
      const n = str(id, 'id', 20).replace(/\s/g, '');
      if (!/^\d{13}$/.test(n)) return { id: n, valid: false, reason: 'An SA ID number has 13 digits' };
      const yy = Number(n.slice(0, 2)), mm = Number(n.slice(2, 4)), dd = Number(n.slice(4, 6));
      const nowYY = new Date().getFullYear() % 100;
      const year = (yy <= nowYY ? 2000 : 1900) + yy;
      const date = new Date(Date.UTC(year, mm - 1, dd));
      const dateOk = date.getUTCMonth() === mm - 1 && date.getUTCDate() === dd;
      const valid = dateOk && luhn(n) && ['0', '1'].includes(n[10]);
      return { id: n, valid, ...(valid ? { birthDate: date.toISOString().slice(0, 10), gender: Number(n[6]) >= 5 ? 'male' : 'female', citizen: n[10] === '0' ? 'SA citizen' : 'permanent resident' } : { reason: dateOk ? 'The check digit is wrong' : 'The birth date in the number is not a real date' }) };
    } },
  'validate/card': { group: 'Checks', description: 'Checks a card number with the Luhn check and says the brand. (Never store card numbers yourself.)', example: { number: '4242 4242 4242 4242' },
    run({ number }) {
      const n = str(number, 'number', 30).replace(/[\s-]/g, '');
      if (!/^\d{12,19}$/.test(n)) return { valid: false, reason: 'A card number has 12 to 19 digits' };
      const brand = /^4/.test(n) ? 'visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'mastercard' : /^3[47]/.test(n) ? 'amex' : /^6(011|5)/.test(n) ? 'discover' : /^35/.test(n) ? 'jcb' : /^3(0[0-5]|[68])/.test(n) ? 'diners' : 'unknown';
      return { valid: luhn(n), brand, last4: n.slice(-4) };
    } },
  'validate/url': { group: 'Checks', description: 'Is this a valid web address? Returns its parts.', example: { url: 'https://shop.example.com/pens?page=2' },
    run({ url }) {
      try { const u = new URL(str(url, 'url', 4000)); return { valid: /^https?:$/.test(u.protocol), protocol: u.protocol.replace(':', ''), host: u.hostname, path: u.pathname, query: Object.fromEntries(u.searchParams) }; }
      catch { return { valid: false, reason: 'Not a full web address (it should start with https://)' }; }
    } },
  'password/strength': { group: 'Checks', description: 'Scores a password from 0 (weak) to 4 (strong), with tips to improve it.', example: { password: 'sunshine1' },
    run({ password }) {
      const p = str(password, 'password', 500);
      const tips = [];
      let score = 0;
      if (p.length >= 8) score++; else tips.push('Use at least 8 characters');
      if (p.length >= 12) score++; else tips.push('12 or more characters is much stronger');
      if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++; else tips.push('Mix lower and upper case');
      if (/\d/.test(p) && /[^A-Za-z0-9]/.test(p)) score++; else tips.push('Add numbers and symbols');
      if (/^(password|123456|qwerty|letmein|admin|welcome|sunshine|iloveyou)/i.test(p) || /(.)\1{3,}/.test(p)) { score = Math.min(score, 1); tips.unshift('Avoid common words and repeated characters'); }
      return { score, label: ['very weak', 'weak', 'fair', 'good', 'strong'][score], tips };
    } },

  // ---- Text ----
  'text/slug': { group: 'Text', description: 'Turns a title into a URL-friendly slug.', example: { text: 'Hello World: My First Post!' },
    run({ text }) { return { slug: str(text, 'text', 2000).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120) }; } },
  'text/stats': { group: 'Text', description: 'Counts words, characters and sentences, and estimates reading time.', example: { text: 'MasterAPI is a backend for all your apps. It is easy to use.' },
    run({ text }) {
      const t = str(text, 'text', 2000000);
      const w = (t.match(/\S+/g) || []).length;
      return { words: w, characters: t.length, charactersNoSpaces: t.replace(/\s/g, '').length, sentences: (t.match(/[^.!?]+[.!?]+/g) || []).length || (t.trim() ? 1 : 0), paragraphs: t.split(/\n\s*\n/).filter((x) => x.trim()).length, readingMinutes: Math.max(1, Math.round(w / 230)) };
    } },
  'text/case': { group: 'Text', description: 'Changes case: upper, lower, title, sentence, camel, pascal, snake, kebab.', example: { text: 'order total amount', to: 'camel' },
    run({ text, to }) {
      const t = str(text, 'text', 100000), w = words(t);
      const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
      const out = { upper: () => t.toUpperCase(), lower: () => t.toLowerCase(), title: () => t.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()), sentence: () => cap(t),
        camel: () => w.map((x, i) => (i ? cap(x) : x.toLowerCase())).join(''), pascal: () => w.map(cap).join(''), snake: () => w.map((x) => x.toLowerCase()).join('_'), kebab: () => w.map((x) => x.toLowerCase()).join('-') }[to];
      if (!out) throw bad('to must be upper, lower, title, sentence, camel, pascal, snake or kebab');
      return { text: out() };
    } },
  'text/strip-html': { group: 'Text', description: 'Removes HTML tags and returns plain text.', example: { html: '<p>Hello <b>world</b></p>' },
    run({ html }) { return { text: require('../lib/web').readableHtml(str(html, 'html', 2000000), 'http://x/').text }; } },
  'text/mask': { group: 'Text', description: 'Hides all but the last few characters (for card numbers, phones, IDs).', example: { text: '0821234567', keep: 4 },
    run({ text, keep = 4 }) { const t = str(text, 'text', 1000), k = Math.max(0, Math.min(Number(keep) || 0, t.length)); return { text: '•'.repeat(t.length - k) + t.slice(t.length - k) }; } },

  // ---- Convert ----
  'convert/units': { group: 'Convert', description: 'Converts length, mass, volume, speed, area, data size and temperature (c, f, k).', example: { value: 10, from: 'km', to: 'mi' },
    run({ value, from, to }) {
      const v = num(value, 'value'), f = String(from || '').toLowerCase(), t = String(to || '').toLowerCase();
      if (toKelvin[f] && fromKelvin[t]) return { value: v, from: f, to: t, result: Math.round(fromKelvin[t](toKelvin[f](v)) * 1e6) / 1e6, kind: 'temperature' };
      const kind = Object.keys(UNITS).find((k) => f in UNITS[k] && t in UNITS[k]);
      if (!kind) throw bad(`Cannot convert ${f || '?'} to ${t || '?'}. Units: ${Object.entries(UNITS).map(([k, u]) => `${k}: ${Object.keys(u).join(' ')}`).join('; ')}; temperature: c f k`);
      return { value: v, from: f, to: t, result: Math.round((v * UNITS[kind][f]) / UNITS[kind][t] * 1e6) / 1e6, kind };
    } },
  'convert/csv-to-json': { group: 'Convert', description: 'Turns CSV text (first row = headings) into a list of objects.', example: { csv: 'name,price\nPen,12.5\nBook,80' },
    run({ csv, delimiter = ',', numbers = true }) {
      const rows = parseCsv(str(csv, 'csv', 5000000), String(delimiter || ',')[0]);
      if (!rows.length) return { rows: [], columns: [] };
      const [head, ...body] = rows;
      const val = (s) => (numbers !== false && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s);
      return { columns: head, rows: body.slice(0, 50000).map((r) => Object.fromEntries(head.map((h, i) => [h, val(r[i] ?? '')]))) };
    } },
  'convert/json-to-csv': { group: 'Convert', description: 'Turns a list of objects into CSV text (for Excel or Google Sheets).', example: { rows: [{ name: 'Pen', price: 12.5 }, { name: 'Book', price: 80 }] },
    run({ rows }) {
      if (!Array.isArray(rows)) throw bad('rows must be a list of objects');
      const cols = [...new Set(rows.slice(0, 50000).flatMap((r) => (r && typeof r === 'object' ? Object.keys(r) : [])))];
      return { csv: [cols.map(csvCell).join(','), ...rows.slice(0, 50000).map((r) => cols.map((c) => csvCell(r?.[c])).join(','))].join('\n') };
    } },
  'convert/base64': { group: 'Convert', description: 'Encodes text to Base64, or decodes Base64 back to text.', example: { text: 'Hello', action: 'encode' },
    run({ text, action = 'encode' }) {
      const t = str(text, 'text', 5000000);
      return action === 'decode' ? { text: Buffer.from(t, 'base64').toString('utf8') } : { base64: Buffer.from(t, 'utf8').toString('base64') };
    } },

  // ---- Dates & money ----
  'time/now': { group: 'Dates & money', description: 'The current date and time, in any time zone.', example: { timezone: 'Africa/Johannesburg' },
    run({ timezone = 'UTC' }) { const d = new Date(); return { iso: d.toISOString(), unix: Math.floor(d / 1000), ...inZone(d, zone(String(timezone))) }; } },
  'time/convert': { group: 'Dates & money', description: 'Shows a moment in another time zone.', example: { time: '2026-12-25T10:00:00Z', to: 'America/New_York' },
    run({ time, to }) { const d = new Date(str(time, 'time', 100)); if (isNaN(d)) throw bad('time must be a date, e.g. 2026-12-25T10:00:00Z'); return { iso: d.toISOString(), ...inZone(d, zone(str(to, 'to', 60))) }; } },
  'time/diff': { group: 'Dates & money', description: 'How long between two dates (days, hours, minutes), and business days.', example: { from: '2026-12-01', to: '2026-12-25' },
    run({ from, to }) {
      const a = new Date(str(from, 'from', 100)), b = to ? new Date(String(to)) : new Date();
      if (isNaN(a) || isNaN(b)) throw bad('from and to must be dates, e.g. 2026-12-01');
      const ms = b - a;
      let business = 0;
      if (Math.abs(ms) < 3650 * 864e5) for (let d = new Date(Math.min(a, b)); d < new Date(Math.max(a, b)); d.setUTCDate(d.getUTCDate() + 1)) if (d.getUTCDay() % 6) business++;
      return { milliseconds: ms, minutes: Math.round(ms / 6e4), hours: Math.round(ms / 36e5 * 100) / 100, days: Math.round(ms / 864e5 * 100) / 100, businessDays: business };
    } },
  'time/holidays': { group: 'Dates & money', description: 'Public holidays for a country and year (from Nager.Date).', example: { country: 'ZA', year: 2026 },
    async run({ country = 'ZA', year = new Date().getFullYear() }) {
      const c = String(country).toUpperCase(), y = Number(year);
      if (!/^[A-Z]{2}$/.test(c)) throw bad('country must be a 2-letter code, e.g. ZA');
      if (!(y >= 1975 && y <= 2100)) throw bad('year must be between 1975 and 2100');
      const url = `${(process.env.HOLIDAYS_API_URL || 'https://date.nager.at/api/v3').replace(/\/$/, '')}/PublicHolidays/${y}/${c}`;
      let list = holidayCache.get(url);
      if (!list) {
        const r = await fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
        if (!r) throw new ApiError(502, 'The holidays source did not answer. Try again in a moment.');
        if (r.status === 404 || r.status === 204) throw bad(`No holiday list for ${c}`);
        if (!r.ok) throw new ApiError(502, `The holidays source answered ${r.status}`);
        list = (await r.json()).map((h) => ({ date: h.date, name: h.name, localName: h.localName }));
        holidayCache.set(url, list);
      }
      return { country: c, year: y, holidays: list };
    } },
  'money/vat': { group: 'Dates & money', description: 'Adds or removes VAT (South Africa: 15%, the default).', example: { amount: 100, rate: 15, includesVat: false },
    run({ amount, rate = 15, includesVat = false }) {
      const a = num(amount, 'amount'), r = num(rate, 'rate') / 100, inc = includesVat === true || includesVat === 'true';
      const net = inc ? a / (1 + r) : a, round = (x) => Math.round(x * 100) / 100;
      return { net: round(net), vat: round(net * r), gross: round(net * (1 + r)), rate: r * 100 };
    } },
  'money/format': { group: 'Dates & money', description: 'Writes an amount as money for a currency and language, e.g. R 1 234,50.', example: { amount: 1234.5, currency: 'ZAR', locale: 'en-ZA' },
    run({ amount, currency = 'ZAR', locale = 'en-ZA' }) {
      try { return { text: new Intl.NumberFormat(String(locale), { style: 'currency', currency: String(currency).toUpperCase() }).format(num(amount, 'amount')) }; }
      catch (e) { if (e instanceof ApiError) throw e; throw bad('Unknown currency or locale'); }
    } },
  'random/number': { group: 'Dates & money', description: 'A random whole number between min and max (inclusive), or several.', example: { min: 1, max: 100, count: 1 },
    run({ min = 1, max = 100, count = 1 }) {
      const lo = Math.ceil(num(min, 'min')), hi = Math.floor(num(max, 'max')), n = Math.min(1000, Math.max(1, Number(count) || 1));
      if (hi < lo) throw bad('max must be at least min');
      const nums = Array.from({ length: n }, () => require('crypto').randomInt(lo, hi + 1));
      return n === 1 ? { number: nums[0] } : { numbers: nums };
    } },
};

/** Runs a utility by name ('text/slug' or '/text/slug'). Used by the route and by custom functions. */
async function run(name, input) {
  const u = UTILS[String(name).replace(/^\/+|\/+$/g, '').replace(/^utils\//, '')];
  if (!u) throw notFound(`No utility called “${name}”. GET /api/v1/utils lists them.`);
  return u.run(input && typeof input === 'object' ? input : {});
}
const catalog = () => Object.entries(UTILS).map(([name, u]) => ({ name, group: u.group, description: u.description, example: u.example, path: `/api/v1/utils/${name}` }));

const allow = limiter(Number(process.env.UTILS_PER_MINUTE) || 300, 60000);
router.get('/utils', (req, res) => res.json({ data: catalog() }));
router.all('/utils/:a/:b', ah(async (req, res) => {
  if (!['GET', 'POST'].includes(req.method)) throw new ApiError(405, 'Use GET or POST');
  if (!allow(req.client.id)) { res.set('Retry-After', '20'); throw new ApiError(429, 'Too many requests. Please wait a moment.'); }
  res.json(await run(`${req.params.a}/${req.params.b}`, req.method === 'GET' ? req.query : req.body));
}));

module.exports = router;
module.exports.run = run;
module.exports.catalog = catalog;
