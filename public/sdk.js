/*!
 * MasterAPI client — connect any app in one line.
 *
 *   <script src="https://YOUR-API/sdk.js"></script>
 *   const api = MasterAPI.connect({ url: 'https://YOUR-API', key: 'mk_live_…' });
 *
 *   import MasterAPI from 'https://YOUR-API/sdk.mjs';          // browsers and Deno (ES modules)
 *   const MasterAPI = require('./masterapi-sdk.js');           // Node 18+ (save this file next to your code)
 *
 *   await api.data('products').create({ name: 'Pen', price: 10 });
 *   const { data } = await api.data('products').list({ sort: '-price', limit: 20 });
 *   await api.auth.login({ email, password });                 // remembers the user's token
 *   const reply = await api.ai.ask('Write a tagline for a coffee shop');
 *
 * Every call returns a Promise. Errors are thrown as MasterAPI.Error with .status, .message and .details.
 * The free Render plan sleeps when idle: the first request can take ~30 s, so calls wait up to 90 s and retry once.
 */
(function (root, factory) {
  var lib = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else (typeof globalThis !== 'undefined' ? globalThis : root).MasterAPI = lib;
})(this, function () {
  'use strict';

  function MasterAPIError(message, status, details) {
    var e = new Error(message);
    e.name = 'MasterAPIError';
    e.status = status || 0;
    if (details !== undefined) e.details = details;
    Object.setPrototypeOf(e, MasterAPIError.prototype);
    return e;
  }
  MasterAPIError.prototype = Object.create(Error.prototype);
  MasterAPIError.prototype.constructor = MasterAPIError;

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var enc = encodeURIComponent;
  var hasStorage = (function () { try { return typeof localStorage !== 'undefined' && !!localStorage; } catch (e) { return false; } })();

  function qs(params) {
    var out = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === '') return;
      if (k === 'where' && typeof v === 'object') v = JSON.stringify(v);
      if (Array.isArray(v)) v = v.join(',');
      out.push(enc(k) + '=' + enc(String(v)));
    });
    return out.length ? '?' + out.join('&') : '';
  }

  function connect(opts) {
    opts = opts || {};
    var url = String(opts.url || (typeof location !== 'undefined' ? location.origin : '')).replace(/\/+$/, '').replace(/\/api(\/v1)?$/, '');
    var key = opts.key || opts.apiKey;
    if (!url) throw MasterAPIError('MasterAPI.connect needs { url } (your API address, e.g. https://masterapi.onrender.com)');
    if (!key) throw MasterAPIError('MasterAPI.connect needs { key } (the app key from the console, starting mk_live_)');
    if (!/^mk_(live|test)_/.test(key) && typeof console !== 'undefined') console.warn('MasterAPI: that does not look like an app key (mk_live_…). Never put your MASTER_KEY in an app.');
    var timeout = opts.timeout || 90000;
    var tokenKey = 'masterapi:' + key.slice(0, 16) + ':token';
    var memToken = opts.token || null;
    var getToken = function () { if (memToken) return memToken; if (hasStorage && opts.rememberUser !== false) { try { return localStorage.getItem(tokenKey); } catch (e) {} } return null; };
    var setToken = function (t) { memToken = t || null; if (hasStorage && opts.rememberUser !== false) { try { t ? localStorage.setItem(tokenKey, t) : localStorage.removeItem(tokenKey); } catch (e) {} } };
    var fetchImpl = opts.fetch || (typeof fetch !== 'undefined' ? fetch.bind(typeof globalThis !== 'undefined' ? globalThis : this) : null);
    if (!fetchImpl) throw MasterAPIError('No fetch() here. Use Node 18+ or pass { fetch }.');

    /** One request to /api/v1. body: object (sent as JSON), or Blob/ArrayBuffer/string with { raw: true }. */
    function request(method, path, body, o) {
      o = o || {};
      var headers = { 'X-API-Key': key };
      var t = getToken();
      if (t && o.auth !== false) headers.Authorization = 'Bearer ' + t;
      var payload;
      if (body !== undefined) {
        if (o.raw) { payload = body; if (o.type) headers['Content-Type'] = o.type; if (o.filename) headers['X-Filename'] = o.filename; }
        else { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      }
      var attempt = function (n) {
        var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeout) : null;
        return fetchImpl(url + '/api/v1' + path, { method: method, headers: headers, body: payload, signal: ctrl ? ctrl.signal : undefined })
          .then(function (res) {
            if (timer) clearTimeout(timer);
            // The server is waking up (Render free plan) or busy: wait and try once more.
            if ((res.status === 502 || res.status === 503 || res.status === 429) && n === 0 && method === 'GET') {
              var wait = Math.min(30, Number(res.headers.get('Retry-After')) || 5) * 1000;
              return sleep(wait).then(function () { return attempt(1); });
            }
            if (o.as === 'blob') return res.ok ? res.blob() : res.json().then(function (j) { throw MasterAPIError(j.error || 'HTTP ' + res.status, res.status, j.details); });
            if (o.as === 'text') return res.ok ? res.text() : res.json().then(function (j) { throw MasterAPIError(j.error || 'HTTP ' + res.status, res.status, j.details); });
            return res.text().then(function (text) {
              var json = null;
              try { json = text ? JSON.parse(text) : null; } catch (e) { /* not JSON */ }
              if (!res.ok) {
                var msg = (json && json.error) || ('HTTP ' + res.status);
                if (res.status === 401 && /token|log/i.test(msg)) setToken(null);
                if (res.status === 401 && /key/i.test(msg)) msg += ' — check the key in MasterAPI.connect({ key })';
                throw MasterAPIError(msg, res.status, json && json.details);
              }
              return json;
            });
          }, function (err) {
            if (timer) clearTimeout(timer);
            if (n === 0 && method === 'GET') return sleep(3000).then(function () { return attempt(1); });
            var why = err && err.name === 'AbortError' ? 'The API took too long to answer (it may be waking up — try again)' : 'Could not reach the API at ' + url + ' (check the address, your connection, and the app\'s allowed websites)';
            throw MasterAPIError(why, 0);
          });
      };
      return attempt(0);
    }

    function collection(name) {
      if (!name || /[\/?#]/.test(name)) throw MasterAPIError('Collection names are simple words like "products"');
      var base = '/data/' + enc(name);
      return {
        /** list({ where, sort, limit, page, offset, fields, mine, ...exactMatches }) → { data, pagination } */
        list: function (q) { return request('GET', base + qs(q)); },
        /** All matching documents, page by page (up to `max`, default 1000). */
        all: function (q, max) {
          max = max || 1000; var out = [];
          var step = function (page) {
            return request('GET', base + qs(Object.assign({}, q, { limit: 100, page: page }))).then(function (r) {
              out = out.concat(r.data || []);
              var more = r.pagination && r.pagination.page < r.pagination.pages;
              return more && out.length < max ? step(page + 1) : out.slice(0, max);
            });
          };
          return step(1);
        },
        query: function (body) { return request('POST', base + '/query', body || {}); },
        count: function (where) { return request('GET', base + '/count' + qs({ where: where })).then(function (r) { return r.count; }); },
        get: function (id) { return request('GET', base + '/' + enc(id)).then(function (r) { return r.data; }); },
        /** create(doc) → doc;  create([docs]) → docs */
        create: function (doc) { return request('POST', base, doc).then(function (r) { return r.data; }); },
        update: function (id, patch) { return request('PATCH', base + '/' + enc(id), patch).then(function (r) { return r.data; }); },
        replace: function (id, doc) { return request('PUT', base + '/' + enc(id), doc).then(function (r) { return r.data; }); },
        remove: function (id) { return request('DELETE', base + '/' + enc(id)); },
        updateMany: function (filter, set) { return request('PATCH', base, { filter: filter, set: set }); },
        removeMany: function (filter) { return request('DELETE', base, { filter: filter }); },
      };
    }

    var auth = {
      /** register({ email, password, name?, profile? }) → user (and signs them in) */
      register: function (b) { return request('POST', '/auth/register', b, { auth: false }).then(function (r) { setToken(r.token); return r.user; }); },
      login: function (b) { return request('POST', '/auth/login', b, { auth: false }).then(function (r) { setToken(r.token); return r.user; }); },
      logout: function () { setToken(null); return Promise.resolve(); },
      /** The signed-in user, or null. */
      me: function () { return getToken() ? request('GET', '/auth/me').then(function (r) { return r.data || r.user || r; }, function (e) { if (e.status === 401) return null; throw e; }) : Promise.resolve(null); },
      update: function (b) { return request('PATCH', '/auth/me', b).then(function (r) { return r.data || r.user || r; }); },
      changePassword: function (currentPassword, newPassword) { return request('POST', '/auth/me/password', { currentPassword: currentPassword, newPassword: newPassword }); },
      deleteAccount: function () { return request('DELETE', '/auth/me').then(function (r) { setToken(null); return r; }); },
      get token() { return getToken(); },
      set token(t) { setToken(t); },
      isSignedIn: function () { return !!getToken(); },
    };

    var api = {
      url: url,
      request: request,
      /** Checks the key and returns this app's details. */
      me: function () { return request('GET', '/me').then(function (r) { return r.data; }); },
      /** { status, storage, persistent, services } — no key needed. */
      health: function () { return fetchImpl(url + '/api/health').then(function (r) { return r.json(); }); },
      data: collection,
      collections: function () { return request('GET', '/data').then(function (r) { return r.data; }); },
      auth: auth,
      kv: {
        get: function (k) { return request('GET', '/kv/' + enc(k)).then(function (r) { return r.value !== undefined ? r.value : r.data && r.data.value; }, function (e) { if (e.status === 404) return undefined; throw e; }); },
        set: function (k, value) { return request('PUT', '/kv/' + enc(k), { value: value }); },
        remove: function (k) { return request('DELETE', '/kv/' + enc(k)); },
        list: function (prefix) { return request('GET', '/kv' + qs({ prefix: prefix })).then(function (r) { return r.data; }); },
      },
      counters: {
        get: function (n) { return request('GET', '/counters/' + enc(n)).then(function (r) { return r.value !== undefined ? r.value : r.data && r.data.value; }); },
        increment: function (n, by) { return request('POST', '/counters/' + enc(n) + '/increment', { by: by || 1 }).then(function (r) { return r.value !== undefined ? r.value : r.data && r.data.value; }); },
        reset: function (n) { return request('DELETE', '/counters/' + enc(n)); },
      },
      ai: {
        /** chat({ prompt, system?, history? }) → { reply, model, ms } */
        chat: function (b) { return request('POST', '/ai/chat', typeof b === 'string' ? { prompt: b } : b); },
        /** ask('question', { system }) → the reply text */
        ask: function (prompt, o) { return request('POST', '/ai/chat', Object.assign({ prompt: prompt }, o)).then(function (r) { return r.reply; }); },
        write: function (b) { return request('POST', '/ai/write', b); },
        analyze: function (b) { return request('POST', '/ai/analyze', b); },
        generate: function (b) { return request('POST', '/ai/generate', b); },
        status: function () { return request('GET', '/ai/status'); },
        /** stream('question' | { prompt, system?, history?, model? }, onText) → the whole reply. onText gets each piece as it arrives. */
        stream: function (b, onText) {
          var body = Object.assign(typeof b === 'string' ? { prompt: b } : b, { stream: true });
          var headers = { 'X-API-Key': key, 'Content-Type': 'application/json' };
          var t = getToken(); if (t) headers.Authorization = 'Bearer ' + t;
          return fetchImpl(url + '/api/v1/ai/chat', { method: 'POST', headers: headers, body: JSON.stringify(body) }).then(function (res) {
            if (!res.ok) return res.json().catch(function () { return {}; }).then(function (j) { throw MasterAPIError(j.error || 'HTTP ' + res.status, res.status, j.details); });
            var reader = res.body.getReader(), dec = new TextDecoder(), buf = '', full = '', result = null;
            var pump = function () {
              return reader.read().then(function (r) {
                if (r.value) buf += dec.decode(r.value, { stream: true });
                var i;
                while ((i = buf.indexOf('\n\n')) >= 0) {
                  var line = buf.slice(0, i).replace(/^data:\s*/, ''); buf = buf.slice(i + 2);
                  var j; try { j = JSON.parse(line); } catch (e) { continue; }
                  if (j.delta) { full += j.delta; if (onText) onText(j.delta, full); }
                  if (j.error) throw MasterAPIError(j.error, 502);
                  if (j.done) result = j;
                }
                return r.done ? (result ? result.reply : full) : pump();
              });
            };
            return pump();
          });
        },
      },
      files: {
        /** upload('folder/name.ext', Blob | File | ArrayBuffer | string, { type }) */
        upload: function (path, content, o) { o = o || {}; return request('POST', '/files' + qs({ path: path }), content, { raw: true, type: o.type || (content && content.type) || 'application/octet-stream', filename: path.split('/').pop() }).then(function (r) { return r.data; }); },
        saveJson: function (path, json) { return request('POST', '/files', { path: path, json: json }).then(function (r) { return r.data; }); },
        readJson: function (path) { return request('GET', '/files/' + enc(path) + '/json').then(function (r) { return r.data !== undefined ? r.data : r; }); },
        list: function (prefix) { return request('GET', '/files' + qs({ prefix: prefix })).then(function (r) { return r.data; }); },
        download: function (path) { return request('GET', '/files/' + enc(path) + '/content', undefined, { as: 'blob' }); },
        remove: function (path) { return request('DELETE', '/files/' + enc(path)); },
      },
      crypto: {
        /** encrypt('text' | anyJson) → ciphertext string (only this app can decrypt it) */
        encrypt: function (v) { return request('POST', '/crypto/encrypt', typeof v === 'string' ? { text: v } : { json: v }).then(function (r) { return r.ciphertext; }); },
        /** decrypt(ciphertext) → the original text or JSON */
        decrypt: function (c) { return request('POST', '/crypto/decrypt', { ciphertext: c }).then(function (r) { return r.json !== undefined ? r.json : r.text; }); },
        hash: function (text, algorithm) { return request('POST', '/crypto/hash', { text: text, algorithm: algorithm }).then(function (r) { return r.hash; }); },
        hmac: function (text, secret, algorithm) { return request('POST', '/crypto/hmac', { text: text, secret: secret, algorithm: algorithm }).then(function (r) { return r.hmac; }); },
        hashPassword: function (pw) { return request('POST', '/crypto/password/hash', { password: pw }).then(function (r) { return r.hash; }); },
        checkPassword: function (pw, hash) { return request('POST', '/crypto/password/verify', { password: pw, hash: hash }).then(function (r) { return r.valid; }); },
        random: function (bytes) { return request('GET', '/crypto/random' + qs({ bytes: bytes })).then(function (r) { return r.value; }); },
      },
      ids: {
        uuid: function () { return request('GET', '/ids/uuid').then(function (r) { return r.id; }); },
        short: function (length) { return request('GET', '/ids/short' + qs({ length: length })).then(function (r) { return r.id; }); },
        /** next('invoice', { prefix: 'INV-', pad: 4 }) → 'INV-0001', 'INV-0002', … */
        next: function (name, o) { return request('POST', '/ids/sequence/' + enc(name), o || {}).then(function (r) { return r.id; }); },
      },
      /** qr('https://…', { format: 'png' | 'svg', size }) → a data: URL you can put in <img src> */
      qr: function (text, o) { return request('POST', '/qr', Object.assign({ text: text }, o)).then(function (r) { return r.dataUrl; }); },
      otp: {
        /** send('person@example.com') emails a 6-digit code. send(phone, { deliver: 'none' }) returns { code } to send yourself. */
        send: function (to, o) { return request('POST', '/otp/send', Object.assign({ to: to }, o)); },
        /** verify(to, code) → true / false (a code works once) */
        verify: function (to, code, o) { return request('POST', '/otp/verify', Object.assign({ to: to, code: code }, o)).then(function (r) { return r.valid; }); },
      },
      /** weather('Johannesburg', { days: 5, units: 'metric' }) or weather({ lat, lon }) → { place, current, daily[] } */
      weather: function (place, o) { var p = typeof place === 'string' ? { city: place } : place; return request('GET', '/weather' + qs(Object.assign({}, p, o))); },
      currency: {
        /** convert(100, 'USD', 'ZAR') → { result, rate, date } */
        convert: function (amount, from, to) { return request('GET', '/currency/convert' + qs({ amount: amount, from: from, to: to })); },
        rates: function (base, symbols) { return request('GET', '/currency/rates' + qs({ base: base, symbols: symbols && symbols.join ? symbols.join(',') : symbols })); },
      },
      geo: {
        search: function (q) { return request('GET', '/geo/search' + qs({ q: q })).then(function (r) { return r.data; }); },
        /** ip('8.8.8.8') → { country, city, lat, lon, timezone }; ip() looks up the caller */
        ip: function (ip) { return request('GET', '/geo/ip' + qs({ ip: ip })); },
      },
      web: {
        fetch: function (url, o) { return request('POST', '/web/fetch', Object.assign({ url: url }, o)); },
        /** scrape(url, { select: { title: 'h1', prices: ['.price'] }, items: { selector, fields } }) */
        scrape: function (url, o) { return request('POST', '/web/scrape', Object.assign({ url: url }, o)); },
      },
      links: {
        /** shorten('https://…', 'sale') → { shortUrl, slug, clicks } */
        shorten: function (url, slug) { return request('POST', '/links', { url: url, slug: slug }).then(function (r) { return r.data; }); },
        list: function () { return request('GET', '/links').then(function (r) { return r.data; }); },
        remove: function (slug) { return request('DELETE', '/links/' + enc(slug)); },
      },
      /** utils('text/slug', { text: 'Hello World' }) → { slug: 'hello-world' }. utils() lists them all. */
      utils: function (name, input) { return name ? request('POST', '/utils/' + String(name).replace(/^\/+/, ''), input || {}) : request('GET', '/utils').then(function (r) { return r.data; }); },
      /** fn('place-order', { item: 'Pen' }) → what the server owner's custom function returns */
      fn: function (name, input) { return request('POST', '/fn/' + enc(name), input || {}).then(function (r) { return r.data; }); },
      mail: {
        /** contact({ name, email, subject?, message }) → { saved, emailed } */
        contact: function (b) { return request('POST', '/mail/contact', b); },
        /** send({ to, subject, text | html, cc?, bcc?, replyTo? }) → { sent, via }. Server owner's apps only. */
        send: function (b) { return request('POST', '/mail/send', b); },
        /** sendTemplate('welcome', 'jo@example.com', { name: 'Jo' }) → uses a saved or built-in template (otp, welcome, message) */
        sendTemplate: function (name, to, data) { return request('POST', '/mail/send', { template: name, to: to, data: data || {} }); },
        templates: function () { return request('GET', '/mail/templates').then(function (r) { return r.data; }); },
      },
    };
    return api;
  }

  return { connect: connect, Error: MasterAPIError, version: '1.0.0' };
});
