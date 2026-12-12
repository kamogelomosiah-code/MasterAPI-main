/*!
 * MasterAPI client — connect any app in one line.
 *
 *   <script src="https://YOUR-API/sdk.js"></script>
 *   const api = MasterAPI.connect('mk_live_…');                  // the address is taken from where sdk.js came from
 *   const api = MasterAPI.connect({ url: 'https://YOUR-API', key: 'mk_live_…' });
 *   const api = MasterAPI.connect();                             // Node: reads MASTERAPI_URL and MASTERAPI_KEY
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
 * Any call takes { signal } (an AbortSignal) as its last option to cancel it, e.g. when a screen closes.
 */
(function (root, factory) {
  // Remember where this file was loaded from: that is the API's address.
  var here = '';
  try { if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) here = new URL(document.currentScript.src).origin; } catch (e) { /* ignore */ }
  var lib = factory(here);
  if (typeof module === 'object' && module && module.exports) module.exports = lib;
  else (typeof globalThis !== 'undefined' ? globalThis : root).MasterAPI = lib;
})(this, function (scriptOrigin) {
  'use strict';
  var defaults = { url: scriptOrigin || '' };
  var env = (typeof process !== 'undefined' && process && process.env) || {};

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

  /** connect('mk_live_…') · connect('https://YOUR-API', 'mk_live_…') · connect({ url, key, timeout, rememberUser, fetch, wake }) · connect() in Node (env vars) */
  function connect(opts, maybeKey) {
    if (typeof opts === 'string') opts = maybeKey ? { url: opts, key: maybeKey } : /^mk_/.test(opts) ? { key: opts } : { url: opts };
    opts = opts || {};
    var url = String(opts.url || env.MASTERAPI_URL || defaults.url || (typeof location !== 'undefined' && /^https?:/.test(location.protocol) ? location.origin : '')).replace(/\/+$/, '').replace(/\/(api\/)?v1$/, '').replace(/\/api$/, '');
    var key = opts.key || opts.apiKey || env.MASTERAPI_KEY;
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
        var t0 = linkSignal(o.signal);
        return fetchImpl(url + '/api/v1' + path, { method: method, headers: headers, body: payload, signal: t0.signal })
          .then(function (res) {
            t0.done();
            // Busy (429) or a gateway that never reached the API (502/504) is safe to repeat for any call;
            // 503 (waking up) only for reads. Wait as long as the server asks, then try once more.
            if (n === 0 && (res.status === 429 || res.status === 502 || res.status === 504 || (res.status === 503 && method === 'GET'))) {
              var wait = Math.min(30, Number(res.headers.get('Retry-After')) || 3) * 1000;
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
            t0.done();
            if (o.signal && o.signal.aborted) throw MasterAPIError('Cancelled', 0);
            if (n === 0 && method === 'GET' && !t0.timedOut()) return sleep(3000).then(function () { return attempt(1); });
            throw networkError(err, t0.timedOut());
          });
      };
      return attempt(0);
    }

    /** A signal that fires on our timeout or on the caller's own signal. */
    function linkSignal(outer) {
      if (typeof AbortController === 'undefined') return { signal: outer, done: function () {}, timedOut: function () { return false; } };
      var ctrl = new AbortController(), timedOut = false;
      var timer = setTimeout(function () { timedOut = true; ctrl.abort(); }, timeout);
      var onAbort = function () { ctrl.abort(); };
      if (outer) { if (outer.aborted) ctrl.abort(); else if (outer.addEventListener) outer.addEventListener('abort', onAbort); }
      return { signal: ctrl.signal, timedOut: function () { return timedOut; }, done: function () { clearTimeout(timer); if (outer && outer.removeEventListener) outer.removeEventListener('abort', onAbort); } };
    }
    function networkError(err, timedOut) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return MasterAPIError('You are offline. Check your connection and try again.', 0);
      return MasterAPIError(timedOut || (err && err.name === 'AbortError') ? 'The API took too long to answer (it may be waking up — try again)' : 'Could not reach the API at ' + url + ' (check the address, your connection, and the app\'s allowed websites)', 0);
    }

    // Wake a sleeping free server as soon as the page loads, so the first real call is quick.
    var readyPromise = null;
    function ready() {
      if (!readyPromise) readyPromise = fetchImpl(url + '/api/health').then(function (r) { return r.json(); }).catch(function (e) { readyPromise = null; throw networkError(e, false); });
      return readyPromise;
    }
    if (opts.wake !== false && typeof window !== 'undefined') ready().catch(function () {});

    function collection(name) {
      if (!name || /[\/?#]/.test(name)) throw MasterAPIError('Collection names are simple words like "products"');
      var base = '/data/' + enc(name);
      return {
        /** list({ where, sort, limit, page, offset, fields, mine, ...exactMatches }, { signal }) → { data, pagination } */
        list: function (q, o) { return request('GET', base + qs(q), undefined, o); },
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
        query: function (body, o) { return request('POST', base + '/query', body || {}, o); },
        count: function (where) { return request('GET', base + '/count' + qs({ where: where })).then(function (r) { return r.count; }); },
        get: function (id, o) { return request('GET', base + '/' + enc(id), undefined, o).then(function (r) { return r.data; }); },
        /** The first match, or null: first({ email: 'jo@example.com' }) or first({ where, sort }) */
        first: function (q, o) {
          q = q || {};
          var params = q.where || q.sort || q.mine ? Object.assign({}, q, { limit: 1 }) : { where: q, limit: 1 };
          return request('GET', base + qs(params), undefined, o).then(function (r) { return (r.data && r.data[0]) || null; });
        },
        /** Saves the document with this id: updates it if it exists, creates it if not. */
        save: function (id, doc) { return request('PUT', base + '/' + enc(id) + '?upsert=true', doc).then(function (r) { return r.data; }); },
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

    /** Posts one email to EmailJS from this browser. */
    function sendEmailjs(c, params) {
      return fetchImpl('https://api.emailjs.com/api/v1.0/email/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ service_id: c.serviceId, template_id: c.templateId, user_id: c.publicKey, template_params: params }) })
        .then(function (r) { return r.ok ? { sent: true, via: 'emailjs-browser' } : r.text().then(function (t) { throw MasterAPIError('EmailJS: ' + (t || 'HTTP ' + r.status), r.status); }); });
    }
    /** When the server could not send (e.g. EmailJS blocks server calls), a browser tries EmailJS itself once. */
    function viaEmailjs(e) {
      var ej = e && e.details && e.details.emailjs;
      if (!ej || typeof window === 'undefined') throw e;
      return sendEmailjs(ej, ej.params).catch(function () { throw e; });
    }

    var api = {
      url: url,
      request: request,
      /** Resolves when the server is awake (the health check). Call it on your loading screen. */
      ready: ready,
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
        chat: function (b, o) { return request('POST', '/ai/chat', typeof b === 'string' ? { prompt: b } : b, { signal: o && o.signal }); },
        /** ask('question', { system, history, model, signal }) → the reply text */
        ask: function (prompt, o) {
          o = Object.assign({}, o); var signal = o.signal; delete o.signal;
          return request('POST', '/ai/chat', Object.assign({ prompt: prompt }, o), { signal: signal }).then(function (r) { return r.reply; });
        },
        write: function (b) { return request('POST', '/ai/write', b); },
        analyze: function (b) { return request('POST', '/ai/analyze', b); },
        generate: function (b) { return request('POST', '/ai/generate', b); },
        status: function () { return request('GET', '/ai/status'); },
        /**
         * stream('question' | { prompt, system?, history?, model? }, onText, { signal }) → the whole reply.
         * onText(piece, soFar) gets each piece as it arrives. Works on older phones too (falls back to one piece at the end).
         */
        stream: function (b, onText, o) {
          o = o || {};
          var body = Object.assign({}, typeof b === 'string' ? { prompt: b } : b, { stream: true });
          if (body.signal) { o.signal = o.signal || body.signal; delete body.signal; }
          var headers = { 'X-API-Key': key, 'Content-Type': 'application/json', Accept: 'text/event-stream' };
          var t = getToken(); if (t) headers.Authorization = 'Bearer ' + t;
          var full = '', result = null;
          var handle = function (chunk) {
            var line = chunk.replace(/^data:\s*/, ''), j;
            try { j = JSON.parse(line); } catch (e) { return; }
            if (j.delta) { full += j.delta; if (onText) onText(j.delta, full); }
            if (j.error) throw MasterAPIError(j.error, 502);
            if (j.done) result = j;
          };
          var attempt = function (n) {
            var t0 = linkSignal(o.signal);
            return fetchImpl(url + '/api/v1/ai/chat', { method: 'POST', headers: headers, body: JSON.stringify(body), signal: t0.signal }).then(function (res) {
              if (n === 0 && (res.status === 429 || res.status === 502 || res.status === 504)) {
                t0.done();
                return sleep(Math.min(30, Number(res.headers.get('Retry-After')) || 3) * 1000).then(function () { return attempt(1); });
              }
              if (!res.ok) { t0.done(); return res.json().catch(function () { return {}; }).then(function (j) { throw MasterAPIError(j.error || 'HTTP ' + res.status, res.status, j.details); }); }
              var finish = function () { t0.done(); return result ? result.reply : full; };
              // A plain JSON answer, or no streaming support in this browser: read it all at once.
              if (!/event-stream/.test(res.headers.get('content-type') || '') || !res.body || !res.body.getReader || typeof TextDecoder === 'undefined') {
                return res.text().then(function (text) {
                  if (/^\s*\{/.test(text)) { var j = JSON.parse(text); if (j.reply) { full = j.reply; if (onText) onText(j.reply, full); } result = j; }
                  else text.split('\n\n').forEach(handle);
                  return finish();
                });
              }
              var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
              var pump = function () {
                return reader.read().then(function (r) {
                  if (r.value) buf += dec.decode(r.value, { stream: true });
                  var i;
                  while ((i = buf.indexOf('\n\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 2); }
                  if (r.done) { if (buf.trim()) handle(buf); return finish(); }
                  return pump();
                });
              };
              return pump().catch(function (e) { t0.done(); if (o.signal && o.signal.aborted) return full; throw e.name === 'MasterAPIError' ? e : networkError(e, t0.timedOut()); });
            }, function (err) {
              t0.done();
              if (o.signal && o.signal.aborted) throw MasterAPIError('Cancelled', 0);
              throw networkError(err, t0.timedOut());
            });
          };
          return attempt(0);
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
        send: function (b) { return request('POST', '/mail/send', b).catch(viaEmailjs); },
        /** sendTemplate('welcome', 'jo@example.com', { name: 'Jo' }) → uses a saved or built-in template (otp, welcome, message) */
        sendTemplate: function (name, to, data) { return request('POST', '/mail/send', { template: name, to: to, data: data || {} }).catch(viaEmailjs); },
        /** emailjs({ to_email, subject, message }) sends straight from the browser through the server's EmailJS account. */
        emailjs: function (params) {
          return request('GET', '/mail/emailjs').then(function (c) {
            if (!c.configured) throw MasterAPIError('EmailJS is not set up on this server', 503);
            return sendEmailjs(c, params);
          });
        },
        templates: function () { return request('GET', '/mail/templates').then(function (r) { return r.data; }); },
      },
    };
    return api;
  }

  return { connect: connect, Error: MasterAPIError, defaults: defaults, version: '1.1.0' };
});
