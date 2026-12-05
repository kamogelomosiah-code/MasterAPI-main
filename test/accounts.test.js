// Console accounts (anyone can sign up and manage their own apps) and the new everyday services.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, src;
const call = client(() => base);
const as = (token) => ({ 'x-account-token': token });
const seen = [];

before(async () => {
  src = await mockServer((req, b, res) => {
    const u = new URL(req.url, 'http://x');
    seen.push(u.pathname + u.search);
    const json = (code, j) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (u.pathname === '/geo') return json(200, u.searchParams.get('name') === 'Nowhereville' ? {} : { results: [{ name: 'Johannesburg', admin1: 'Gauteng', country: 'South Africa', country_code: 'ZA', latitude: -26.2, longitude: 28.04, timezone: 'Africa/Johannesburg', population: 4434827 }] });
    if (u.pathname === '/wx') return json(200, { timezone: 'Africa/Johannesburg', current: { time: '2026-12-05T14:00', temperature_2m: 27.1, apparent_temperature: 28, relative_humidity_2m: 40, weather_code: 2, wind_speed_10m: 12, precipitation: 0, is_day: 1 },
      daily: { time: ['2026-12-05', '2026-12-06'], weather_code: [2, 95], temperature_2m_max: [29, 25], temperature_2m_min: [16, 15], precipitation_probability_max: [10, 80], sunrise: ['05:10', '05:10'], sunset: ['18:50', '18:51'] } });
    if (u.pathname === '/fx/latest') return json(200, { amount: 1, base: u.searchParams.get('base'), date: '2026-12-04', rates: { ZAR: 18.25, EUR: 0.93 } });
    if (u.pathname === '/fx/currencies') return json(200, { USD: 'United States Dollar', ZAR: 'South African Rand' });
    if (u.pathname === '/ip/8.8.8.8') return json(200, { success: true, ip: '8.8.8.8', country: 'United States', country_code: 'US', region: 'California', city: 'Mountain View', latitude: 37.4, longitude: -122.1, timezone: { id: 'America/Los_Angeles' }, connection: { isp: 'Google LLC' } });
    if (u.pathname === '/shop') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<html><head><title>Shop</title><meta name="description" content="Best pens"><meta property="og:image" content="/og.png"></head><body>
        <h1>Pens</h1><div class="p"><a href="/p/1"><span class="n">Blue pen</span></a><span class="price">R 12.50</span></div>
        <div class="p"><a href="/p/2"><span class="n">Red pen</span></a><span class="price">R 14.00</span></div>
        <table><tr><th>Size</th><th>Price</th></tr><tr><td>S</td><td>10</td></tr></table>
        <a href="mailto:sales@shop.test">Email us</a> <img src="/logo.png" alt="Logo"></body></html>`);
    }
    json(404, { message: 'not found' });
  });
  dir = setupEnv({ WEATHER_API_URL: src.url + '/wx', GEOCODE_API_URL: src.url + '/geo', CURRENCY_API_URL: src.url + '/fx', IP_API_URL: src.url + '/ip', WEB_ALLOW_PRIVATE: '1', SIGNUPS_PER_HOUR: '50' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  for (const k of ['WEATHER_API_URL', 'GEOCODE_API_URL', 'CURRENCY_API_URL', 'IP_API_URL', 'WEB_ALLOW_PRIVATE', 'SIGNUPS', 'SIGNUPS_PER_HOUR']) delete process.env[k];
  server.close(); src.server.close();
  await require('../src/lib/store').getStore().close?.();
  fs.rmSync(dir, { recursive: true, force: true });
});

let ann, ben, annApp, annKey;
test('anyone can sign up, sign in and see who they are', async () => {
  assert.equal((await call('GET', '/api/account')).body.signups, true);
  const r = await call('POST', '/api/account/signup', { body: { email: 'Ann@Example.com', password: 'secret123', name: 'Ann' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.account.email, 'ann@example.com');
  assert.equal(r.body.account.passwordHash, undefined);
  ann = r.body.token;
  assert.equal((await call('POST', '/api/account/signup', { body: { email: 'ann@example.com', password: 'secret123' } })).status, 409);
  assert.equal((await call('POST', '/api/account/signup', { body: { email: 'x@y.z', password: 'short' } })).status, 400);
  assert.equal((await call('POST', '/api/account/login', { body: { email: 'ann@example.com', password: 'wrong1234' } })).status, 401);
  const login = await call('POST', '/api/account/login', { body: { email: 'ann@example.com', password: 'secret123' } });
  assert.equal(login.status, 200);
  assert.equal((await call('GET', '/api/account/me', { headers: as(login.body.token) })).body.account.name, 'Ann');
  assert.deepEqual((await call('GET', '/api/admin/whoami', { headers: as(ann) })).body.role, 'account');
  ben = (await call('POST', '/api/account/signup', { body: { email: 'ben@example.com', password: 'secret456' } })).body.token;
});

test('accounts only see and change their own apps; the master key sees all', async () => {
  const c = await call('POST', '/api/admin/apps', { headers: as(ann), body: { name: 'Ann shop' } });
  assert.equal(c.status, 201);
  annApp = c.body.data; annKey = c.body.apiKey;
  assert.ok(annApp.ownerId);
  await call('POST', '/api/admin/apps', { headers: as(ben), body: { name: 'Ben blog' } });
  assert.deepEqual((await call('GET', '/api/admin/apps', { headers: as(ann) })).body.data.map((a) => a.name), ['Ann shop']);
  assert.deepEqual((await call('GET', '/api/admin/apps', { headers: as(ben) })).body.data.map((a) => a.name), ['Ben blog']);
  assert.equal((await call('GET', '/api/admin/apps', { admin: true })).body.data.length, 2);
  // Ben can't read, change, rotate or delete Ann's app.
  assert.equal((await call('GET', `/api/admin/apps/${annApp.id}`, { headers: as(ben) })).status, 404);
  assert.equal((await call('PATCH', `/api/admin/apps/${annApp.id}`, { headers: as(ben), body: { name: 'mine' } })).status, 404);
  assert.equal((await call('POST', `/api/admin/apps/${annApp.id}/rotate-key`, { headers: as(ben) })).status, 404);
  assert.equal((await call('DELETE', `/api/admin/apps/${annApp.id}`, { headers: as(ben) })).status, 404);
  // Acting as an app from the console: only your own.
  assert.equal((await call('GET', '/api/v1/me', { headers: { ...as(ann), 'x-app-id': annApp.id } })).body.data.name, 'Ann shop');
  assert.equal((await call('GET', '/api/v1/me', { headers: { ...as(ben), 'x-app-id': annApp.id } })).status, 403);
  // The app key works for other apps exactly as before.
  assert.equal((await call('POST', '/api/v1/data/notes', { key: annKey, body: { text: 'hi' } })).status, 201);
  // Accounts can't raise their rate limit past the server default, or change server-wide settings.
  assert.equal((await call('PATCH', `/api/admin/apps/${annApp.id}`, { headers: as(ann), body: { rateLimitPerMinute: 999999 } })).status, 400);
  assert.equal((await call('PATCH', `/api/admin/apps/${annApp.id}`, { headers: as(ann), body: { rateLimitPerMinute: 50 } })).status, 200);
  assert.equal((await call('PUT', '/api/admin/branding', { headers: as(ann), body: { name: 'Hacked' } })).status, 403);
  assert.equal((await call('PUT', '/api/admin/ai/models', { headers: as(ann), body: { models: [] } })).status, 403);
  assert.equal((await call('GET', '/api/admin/accounts', { headers: as(ann) })).status, 403);
  const accts = await call('GET', '/api/admin/accounts', { admin: true });
  assert.equal(accts.body.data.length, 2);
  assert.equal(accts.body.data.find((a) => a.email === 'ann@example.com').apps, 1);
  assert.equal((await call('GET', '/api/admin/apps', { headers: as('ca.bad.token') })).status, 401);
});

test('a disabled account is signed out', async () => {
  const accts = (await call('GET', '/api/admin/accounts', { admin: true })).body.data;
  const benId = accts.find((a) => a.email === 'ben@example.com').id;
  await call('PATCH', `/api/admin/accounts/${benId}`, { admin: true, body: { disabled: true } });
  assert.equal((await call('GET', '/api/admin/apps', { headers: as(ben) })).status, 401);
  assert.equal((await call('POST', '/api/account/login', { body: { email: 'ben@example.com', password: 'secret456' } })).status, 403);
});

test('weather for a city, with a forecast', async () => {
  const r = await call('GET', '/api/v1/weather?city=Johannesburg&days=2', { key: annKey });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.place.name, 'Johannesburg');
  assert.equal(r.body.current.temperature, 27.1);
  assert.equal(r.body.current.condition, 'Partly cloudy');
  assert.equal(r.body.daily[1].condition, 'Thunderstorm');
  assert.equal(r.body.daily[1].rainChance, 80);
  assert.equal(r.body.units.temperature, '°C');
  assert.equal((await call('GET', '/api/v1/weather?city=Nowhereville', { key: annKey })).status, 400);
  assert.equal((await call('GET', '/api/v1/weather?lat=999&lon=0', { key: annKey })).status, 400);
  assert.equal((await call('GET', '/api/v1/weather?lat=-33.9&lon=18.4&units=imperial', { key: annKey })).body.units.temperature, '°F');
});

test('currency rates and conversion', async () => {
  const c = await call('GET', '/api/v1/currency/convert?from=usd&to=ZAR&amount=10', { key: annKey });
  assert.equal(c.status, 200);
  assert.equal(c.body.result, 182.5);
  assert.equal(c.body.rate, 18.25);
  assert.equal((await call('GET', '/api/v1/currency/convert?from=USD&to=USD&amount=3', { key: annKey })).body.result, 3);
  assert.equal((await call('GET', '/api/v1/currency/rates?base=USD&symbols=ZAR,EUR', { key: annKey })).body.rates.ZAR, 18.25);
  assert.equal((await call('GET', '/api/v1/currency/list', { key: annKey })).body.data.ZAR, 'South African Rand');
  assert.equal((await call('GET', '/api/v1/currency/convert?from=dollars&to=ZAR', { key: annKey })).status, 400);
});

test('places and IP lookup', async () => {
  assert.equal((await call('GET', '/api/v1/geo/search?q=Johannesburg', { key: annKey })).body.data[0].countryCode, 'ZA');
  const ip = await call('GET', '/api/v1/geo/ip?ip=8.8.8.8', { key: annKey });
  assert.equal(ip.body.city, 'Mountain View');
  assert.equal(ip.body.timezone, 'America/Los_Angeles');
  assert.equal((await call('GET', '/api/v1/geo/ip?ip=192.168.1.1', { key: annKey })).status, 400);
});

test('web scraper: selectors, repeated items and a page summary', async () => {
  const r = await call('POST', '/api/v1/web/scrape', { key: annKey, body: { url: src.url + '/shop', select: { heading: 'h1', prices: ['.price'], first: '.p a@href' }, items: { selector: '.p', fields: { name: '.n', price: '.price', link: 'a@href' } } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.heading, 'Pens');
  assert.deepEqual(r.body.data.prices, ['R 12.50', 'R 14.00']);
  assert.equal(r.body.data.first, src.url + '/p/1');
  assert.deepEqual(r.body.items[1], { name: 'Red pen', price: 'R 14.00', link: src.url + '/p/2' });
  const all = await call('POST', '/api/v1/web/scrape', { key: annKey, body: { url: src.url + '/shop' } });
  assert.equal(all.body.title, 'Shop');
  assert.equal(all.body.meta.description, 'Best pens');
  assert.deepEqual(all.body.headings.h1, ['Pens']);
  assert.deepEqual(all.body.tables[0], [['Size', 'Price'], ['S', '10']]);
  assert.deepEqual(all.body.emails, ['sales@shop.test']);
  assert.equal(all.body.images[0].src, src.url + '/logo.png');
  assert.equal((await call('POST', '/api/v1/web/scrape', { key: annKey, body: { url: src.url + '/shop', select: { x: '<<<' } } })).status, 400);
});

test('short links redirect and count clicks', async () => {
  const c = await call('POST', '/api/v1/links', { key: annKey, body: { url: 'https://example.com/a/long/page', slug: 'promo' } });
  assert.equal(c.status, 201);
  assert.equal(c.body.data.shortUrl, `${base}/s/promo`);
  assert.equal((await call('POST', '/api/v1/links', { key: annKey, body: { url: 'https://example.com', slug: 'promo' } })).status, 409);
  assert.equal((await call('POST', '/api/v1/links', { key: annKey, body: { url: 'javascript:alert(1)' } })).status, 400);
  const auto = await call('POST', '/api/v1/links', { key: annKey, body: { url: 'https://example.com/b' } });
  assert.match(auto.body.data.slug, /^[A-Za-z0-9]{7}$/);
  const go = await fetch(`${base}/s/promo`, { redirect: 'manual' });
  assert.equal(go.status, 302);
  assert.equal(go.headers.get('location'), 'https://example.com/a/long/page');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await call('GET', '/api/v1/links/promo', { key: annKey })).body.data.clicks, 1);
  assert.equal((await call('GET', '/api/v1/links', { key: annKey })).body.data.length, 2);
  assert.equal((await fetch(`${base}/s/nope-nope`, { redirect: 'manual' })).status, 404);
  assert.equal((await call('DELETE', '/api/v1/links/promo', { key: annKey })).status, 200);
  assert.equal((await fetch(`${base}/s/promo`, { redirect: 'manual' })).status, 404);
});

test('new services can be turned off per app', async () => {
  await call('PATCH', `/api/admin/apps/${annApp.id}`, { headers: as(ann), body: { services: ['data'] } });
  assert.equal((await call('GET', '/api/v1/weather?city=Johannesburg', { key: annKey })).status, 403);
  assert.equal((await call('POST', '/api/v1/links', { key: annKey, body: { url: 'https://example.com' } })).status, 403);
});

test('sign-ups can be closed with SIGNUPS=off', async () => {
  process.env.SIGNUPS = 'off';
  assert.equal((await call('POST', '/api/account/signup', { body: { email: 'cy@example.com', password: 'secret789' } })).status, 403);
  assert.equal((await call('POST', '/api/account/login', { body: { email: 'ann@example.com', password: 'secret123' } })).status, 200);
  delete process.env.SIGNUPS;
});

test('one-line setup: sdk.js?key= gives the page a ready `api`', async () => {
  const r = await fetch(`${base}/sdk.js?key=${annKey}`);
  assert.equal(r.status, 200);
  const js = await r.text();
  assert.ok(js.trim().endsWith(`window.api = MasterAPI.connect(${JSON.stringify({ url: base, key: annKey })});`));
  assert.equal((await fetch(`${base}/sdk.js?key=nope`)).status, 400);
  assert.ok(!(await (await fetch(`${base}/sdk.js`)).text()).includes('window.api ='));
});
