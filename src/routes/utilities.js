// Everyday data services for apps. None of them needs an API key: they use free, open sources.
//   Weather            GET  /weather?city=Johannesburg | ?lat=-26.2&lon=28.04  &days=1-7 &units=metric|imperial   (Open-Meteo)
//   Currency           GET  /currency/rates?base=USD&symbols=ZAR,EUR   GET /currency/convert?from=USD&to=ZAR&amount=100   GET /currency/list   (Frankfurter, European Central Bank rates)
//   Places & IP        GET  /geo/search?q=Pretoria&count=5   (place → coordinates)    GET /geo/ip?ip=8.8.8.8  (country / city of an IP; the caller's own IP without ?ip)
//   Web scraper        POST /web/scrape { url, select?, items?, include? }   (part of the Web reader service)
// Every source URL can be changed with an environment variable (WEATHER_API_URL, GEOCODE_API_URL, CURRENCY_API_URL, IP_API_URL).
const router = require('express').Router();
const net = require('net');
const { ah, bad, ApiError } = require('../lib/errors');
const { limiter } = require('../lib/limits');
const { fetchUrl } = require('../lib/web');

const env = process.env;
const src = {
  weather: () => env.WEATHER_API_URL || 'https://api.open-meteo.com/v1/forecast',
  geocode: () => env.GEOCODE_API_URL || 'https://geocoding-api.open-meteo.com/v1/search',
  currency: () => (env.CURRENCY_API_URL || 'https://api.frankfurter.dev/v1').replace(/\/$/, ''),
  ip: () => (env.IP_API_URL || 'https://ipwho.is').replace(/\/$/, ''),
};
const allow = limiter(Number(env.UTILITIES_PER_MINUTE) || 60, 60000);
const limit = (req, res) => { if (!allow(req.client.id)) { res.set('Retry-After', '30'); throw new ApiError(429, 'Too many requests to this service. Please wait a moment.'); } };

// Small cache so popular lookups (a city's weather, today's rates) don't hit the source every time.
const cache = new Map();
async function getJson(url, what, ttlMs) {
  const hit = cache.get(url);
  if (hit && hit.until > Date.now()) return hit.value;
  let r;
  try { r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'MasterAPI/1.0' }, signal: AbortSignal.timeout(12000) }); }
  catch (e) { throw new ApiError(502, `The ${what} source did not answer${e.name === 'TimeoutError' ? ' in time' : ''}. Try again in a moment.`); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) throw new ApiError(r.status === 404 || r.status === 422 ? 400 : 502, j?.message || j?.reason || j?.error || `The ${what} source answered ${r.status}`);
  cache.set(url, { value: j, until: Date.now() + ttlMs });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return j;
}
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')).toString();

// ---------------- Places ----------------
async function places(q, count = 5) {
  q = String(q || '').trim();
  if (!q) throw bad('Say which place, e.g. ?city=Cape Town');
  if (q.length > 100) throw bad('That place name is too long');
  const j = await getJson(`${src.geocode()}?${qs({ name: q, count, language: 'en', format: 'json' })}`, 'places', 24 * 3600e3);
  return (j.results || []).map((p) => ({ name: p.name, region: p.admin1 || '', country: p.country || '', countryCode: p.country_code || '', lat: p.latitude, lon: p.longitude, timezone: p.timezone || '', population: p.population || null }));
}
router.get('/geo/search', ah(async (req, res) => {
  limit(req, res);
  const n = Math.min(20, Math.max(1, Number(req.query.count) || 5));
  res.json({ data: await places(req.query.q || req.query.city, n), source: 'Open-Meteo geocoding' });
}));

router.get('/geo/ip', ah(async (req, res) => {
  limit(req, res);
  const ip = String(req.query.ip || req.ip || '').replace(/^::ffff:/, '');
  if (!net.isIP(ip)) throw bad('ip must be an IPv4 or IPv6 address');
  if (require('../lib/web').privateAddress(ip)) throw bad(`${ip} is a private or local address, so it has no location. Pass ?ip= with a public address.`);
  const j = await getJson(`${src.ip()}/${encodeURIComponent(ip)}`, 'IP lookup', 3600e3);
  if (j.success === false) throw bad(j.message || 'That IP address could not be looked up');
  res.json({ ip, country: j.country || '', countryCode: j.country_code || '', region: j.region || '', city: j.city || '', lat: j.latitude ?? null, lon: j.longitude ?? null,
    timezone: j.timezone?.id || j.timezone || '', isp: j.connection?.isp || j.isp || '', source: 'ipwho.is' });
}));

// ---------------- Weather ----------------
const WMO = { 0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Violent showers',
  85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with heavy hail' };
const ICON = (c) => (c === 0 ? '☀️' : c <= 2 ? '🌤️' : c === 3 ? '☁️' : c <= 48 ? '🌫️' : c <= 67 || (c >= 80 && c <= 82) ? '🌧️' : c <= 77 || c >= 85 && c <= 86 ? '❄️' : '⛈️');
router.get('/weather', ah(async (req, res) => {
  limit(req, res);
  const days = Math.min(7, Math.max(1, Number(req.query.days) || 3));
  const imperial = req.query.units === 'imperial';
  let place;
  if (req.query.lat !== undefined && req.query.lon !== undefined) {
    const lat = Number(req.query.lat), lon = Number(req.query.lon);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) throw bad('lat must be -90 to 90 and lon -180 to 180');
    place = { name: '', region: '', country: '', lat, lon };
  } else {
    [place] = await places(req.query.city || req.query.q, 1);
    if (!place) throw bad(`No place called “${req.query.city || req.query.q}” was found`);
  }
  const j = await getJson(`${src.weather()}?${qs({
    latitude: place.lat, longitude: place.lon, timezone: 'auto', forecast_days: days,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,precipitation,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
    ...(imperial ? { temperature_unit: 'fahrenheit', wind_speed_unit: 'mph', precipitation_unit: 'inch' } : {}),
  })}`, 'weather', 10 * 60e3);
  const c = j.current || {}, d = j.daily || {};
  res.json({
    place: { ...place, timezone: j.timezone || place.timezone || '' },
    current: { time: c.time, temperature: c.temperature_2m, feelsLike: c.apparent_temperature, humidity: c.relative_humidity_2m, windSpeed: c.wind_speed_10m, precipitation: c.precipitation, isDay: c.is_day === 1, code: c.weather_code, condition: WMO[c.weather_code] || 'Unknown', icon: ICON(c.weather_code) },
    daily: (d.time || []).map((date, i) => ({ date, min: d.temperature_2m_min?.[i], max: d.temperature_2m_max?.[i], rainChance: d.precipitation_probability_max?.[i] ?? null, sunrise: d.sunrise?.[i], sunset: d.sunset?.[i], code: d.weather_code?.[i], condition: WMO[d.weather_code?.[i]] || 'Unknown', icon: ICON(d.weather_code?.[i]) })),
    units: imperial ? { temperature: '°F', wind: 'mph', precipitation: 'in' } : { temperature: '°C', wind: 'km/h', precipitation: 'mm' },
    source: 'Open-Meteo',
  });
}));

// ---------------- Currency ----------------
const CODE = /^[A-Z]{3}$/;
const code = (v, name) => { const c = String(v || '').trim().toUpperCase(); if (!CODE.test(c)) throw bad(`${name} must be a 3-letter currency code, e.g. USD or ZAR`); return c; };
router.get('/currency/list', ah(async (req, res) => {
  limit(req, res);
  res.json({ data: await getJson(`${src.currency()}/currencies`, 'currency', 24 * 3600e3), source: 'Frankfurter (European Central Bank)' });
}));
router.get('/currency/rates', ah(async (req, res) => {
  limit(req, res);
  const base = code(req.query.base || 'USD', 'base');
  const symbols = req.query.symbols ? String(req.query.symbols).split(',').map((s) => code(s, 'symbols')).join(',') : undefined;
  const j = await getJson(`${src.currency()}/latest?${qs({ base, symbols })}`, 'currency', 3600e3);
  res.json({ base: j.base, date: j.date, rates: j.rates, source: 'Frankfurter (European Central Bank)' });
}));
router.get('/currency/convert', ah(async (req, res) => {
  limit(req, res);
  const from = code(req.query.from, 'from'), to = code(req.query.to, 'to');
  const amount = req.query.amount === undefined ? 1 : Number(req.query.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) throw bad('amount must be a positive number');
  let rate = 1, date = new Date().toISOString().slice(0, 10);
  if (from !== to) {
    const j = await getJson(`${src.currency()}/latest?${qs({ base: from, symbols: to })}`, 'currency', 3600e3);
    rate = j.rates?.[to];
    if (rate === undefined) throw bad(`No rate from ${from} to ${to}`);
    date = j.date;
  }
  res.json({ from, to, amount, rate, result: Math.round(amount * rate * 10000) / 10000, date, source: 'Frankfurter (European Central Bank)' });
}));

// ---------------- Web scraper ----------------
// select: { "title": "h1", "prices": [".price"], "image": "img.main@src" }  → first match, [all matches], @attribute
// items:  { selector: ".product", fields: { "name": ".name", "price": ".price", "link": "a@href" } }  → one object per match
const absolute = (v, base) => { try { return new URL(v, base).toString(); } catch { return v; } };
function pick($, ctx, spec, base) {
  const all = Array.isArray(spec);
  const s = String(all ? spec[0] : spec);
  const at = s.lastIndexOf('@');
  const [sel, attr] = at > 0 && !/[\]'"]/.test(s.slice(at)) ? [s.slice(0, at), s.slice(at + 1)] : [s, ''];
  let found;
  try { found = sel.trim() ? $(ctx).find(sel) : $(ctx); } catch { throw bad(`“${sel}” is not a valid CSS selector`); }
  const val = (el) => {
    if (!attr) return $(el).text().replace(/\s+/g, ' ').trim();
    const v = $(el).attr(attr);
    return v && /^(href|src|action|data-src)$/i.test(attr) ? absolute(v, base) : v ?? null;
  };
  return all ? found.toArray().slice(0, 500).map(val) : found.length ? val(found[0]) : null;
}
router.post('/web/scrape', ah(async (req, res) => {
  limit(req, res);
  const b = req.body || {};
  if (b.select && (typeof b.select !== 'object' || Array.isArray(b.select))) throw bad('select must be an object, e.g. { "title": "h1", "links": ["a@href"] }');
  if (b.items && (typeof b.items !== 'object' || !b.items.selector || typeof b.items.fields !== 'object')) throw bad('items needs { selector, fields }, e.g. { "selector": ".product", "fields": { "name": ".name" } }');
  const r = await fetchUrl(String(b.url || ''), { headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' } });
  if (r.status >= 400) throw new ApiError(502, `The website answered ${r.status}`);
  if (!/html|xml/.test(r.type) && !/^\s*</.test(r.buf.slice(0, 200).toString())) throw bad(`That link is not a web page (${r.type || 'unknown type'}). Use /web/fetch for JSON, text and PDFs.`);
  const $ = require('cheerio').load(r.buf.toString('utf8'));
  const base = r.url;
  const out = { url: r.url, status: r.status, title: $('title').first().text().trim() };
  const root = $.root();
  if (b.select) out.data = Object.fromEntries(Object.entries(b.select).slice(0, 50).map(([k, spec]) => [k, pick($, root, spec, base)]));
  if (b.items) {
    let rows;
    try { rows = $(String(b.items.selector)).toArray(); } catch { throw bad(`“${b.items.selector}” is not a valid CSS selector`); }
    out.items = rows.slice(0, Math.min(500, Number(b.items.limit) || 200)).map((el) => Object.fromEntries(Object.entries(b.items.fields).slice(0, 30).map(([k, spec]) => [k, pick($, el, spec, base)])));
  }
  // Without select/items (or with include), describe the page: meta, headings, links, images, tables, structured data, contacts.
  const include = Array.isArray(b.include) ? b.include : (b.select || b.items) ? [] : ['meta', 'headings', 'links', 'images', 'tables', 'jsonld', 'contacts'];
  const want = (k) => include.includes(k) || include.includes('all');
  if (want('meta')) {
    const meta = {};
    $('meta[name], meta[property]').each((_, m) => { const k = $(m).attr('property') || $(m).attr('name'); const v = $(m).attr('content'); if (k && v && /^(description|keywords|author|og:|twitter:)/i.test(k)) meta[k] = v; });
    out.meta = meta;
  }
  if (want('headings')) out.headings = Object.fromEntries(['h1', 'h2', 'h3'].map((t) => [t, $(t).toArray().slice(0, 50).map((e) => $(e).text().replace(/\s+/g, ' ').trim()).filter(Boolean)]));
  if (want('links')) { const seen = new Set(); out.links = $('a[href]').toArray().map((a) => ({ text: $(a).text().replace(/\s+/g, ' ').trim().slice(0, 120), url: absolute($(a).attr('href'), base) })).filter((l) => /^https?:/.test(l.url) && !seen.has(l.url) && seen.add(l.url)).slice(0, 200); }
  if (want('images')) out.images = $('img[src]').toArray().slice(0, 100).map((i) => ({ src: absolute($(i).attr('src'), base), alt: $(i).attr('alt') || '' }));
  if (want('tables')) out.tables = $('table').toArray().slice(0, 10).map((t) => $(t).find('tr').toArray().slice(0, 200).map((tr) => $(tr).find('th,td').toArray().map((c) => $(c).text().replace(/\s+/g, ' ').trim())));
  if (want('jsonld')) out.jsonLd = $('script[type="application/ld+json"]').toArray().slice(0, 10).map((s) => { try { return JSON.parse($(s).text()); } catch { return null; } }).filter(Boolean);
  if (want('contacts')) {
    const text = $('body').text();
    out.emails = [...new Set([...(text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []), ...$('a[href^="mailto:"]').toArray().map((a) => $(a).attr('href').slice(7).split('?')[0])])].slice(0, 50);
    out.phones = [...new Set($('a[href^="tel:"]').toArray().map((a) => $(a).attr('href').slice(4)))].slice(0, 50);
  }
  if (want('text')) out.text = $('body').text().replace(/\s+/g, ' ').trim().slice(0, 20000);
  res.json(out);
}));

module.exports = router;
