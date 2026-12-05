// Custom functions: the server owner writes a small JavaScript function in the console, and every app can call it:
//   POST /api/v1/fn/<name> { ...input }  →  whatever the function returns
// Each run is its own thread with a time limit and a memory cap, and no access to the server, files or environment.
// Inside, the function can use: db (this app's data), kv, ai.ask, fetch (public web only), utils, log.
const path = require('path');
const { Worker } = require('worker_threads');
const { getStore, newId, now } = require('./store');
const { bad, notFound, ApiError } = require('./errors');
const { validateFilter, FIELD } = require('./query');

const NS = '_system:functions';
const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const TIMEOUT = () => Number(process.env.FN_TIMEOUT_MS) || 10000;
const MEMORY_MB = () => Number(process.env.FN_MEMORY_MB) || 64;
const EXAMPLE = `// Called with POST /api/v1/fn/<name> and a JSON body (input).
// Whatever you return is sent back to the app as JSON.
// Helpers: db('collection').list/get/create/update/remove/count, kv.get/set,
//          ai.ask('question'), fetch(url), utils('/text/slug', { text }), app, log(...)
async function handler(input, { db, ai, fetch, app, log }) {
  const name = input.name || 'friend';
  return { message: \`Hello, \${name}!\`, app: app.name };
}
`;

function check(body, partial) {
  const out = {};
  if (!partial || 'name' in body) {
    const n = String(body.name || '').trim().toLowerCase();
    if (!NAME.test(n)) throw bad('name: lowercase letters, numbers and - (2 to 40 characters, starting with a letter), e.g. order-total');
    out.name = n;
  }
  if (!partial || 'code' in body) {
    const c = String(body.code || '');
    if (!c.trim()) throw bad('code is required');
    if (c.length > 50000) throw bad('code is too long (max 50,000 characters)');
    try { new (require('vm').Script)(c); } catch (e) { throw bad(`The code has a syntax error: ${e.message}`); }
    out.code = c;
  }
  if ('description' in body) out.description = String(body.description || '').slice(0, 300);
  if ('enabled' in body) out.enabled = Boolean(body.enabled);
  return out;
}

const view = (f, withCode) => ({ name: f.name, description: f.description || '', enabled: f.enabled !== false, calls: f.calls || 0, lastRunAt: f.lastRunAt || null, createdAt: f.createdAt, updatedAt: f.updatedAt, ...(withCode ? { code: f.code } : {}) });
const list = async (withCode) => (await getStore().find(NS, {}, { sort: [['name', 1]], limit: 500 })).map((f) => view(f, withCode));
async function get(name) {
  const f = await getStore().findOne(NS, { name: String(name).toLowerCase() });
  if (!f) throw notFound(`No function called “${name}”`);
  return f;
}
async function save(body) {
  const f = check(body, false);
  const store = getStore();
  const old = await store.findOne(NS, { name: f.name });
  if (old) return view(await store.update(NS, { name: f.name }, { ...f, updatedAt: now() }), true);
  const doc = { id: newId(), description: '', enabled: true, calls: 0, ...f, createdAt: now(), updatedAt: now() };
  await store.insert(NS, [doc]);
  return view(doc, true);
}
async function remove(name) {
  if (!(await getStore().delete(NS, { name: String(name).toLowerCase() }))) throw notFound(`No function called “${name}”`);
}

// ---- What the function's helpers do, for the calling app ----
const colNs = (app, c) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(String(c))) throw new Error('Collection names use letters, numbers, _ and - (max 64)');
  return `app:${app.id}:${c}`;
};
const clean = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Send a JSON object');
  return Object.fromEntries(Object.entries(raw).filter(([k]) => !['id', 'createdAt', 'updatedAt', 'ownerId'].includes(k) && !k.startsWith('$') && !k.startsWith('_') && FIELD.test(k)));
};
function helpers(app) {
  const store = getStore();
  return {
    'db.list': async (c, filter, o = {}) => store.find(colNs(app, c), validateFilter(filter || {}), { limit: Math.min(Number(o?.limit) || 50, 500), skip: Math.max(0, Number(o?.offset) || 0), ...(o?.sort ? { sort: [[String(o.sort).replace(/^-/, ''), String(o.sort).startsWith('-') ? -1 : 1]] } : {}) }),
    'db.get': async (c, id) => store.findOne(colNs(app, c), { id: String(id) }),
    'db.create': async (c, doc) => { const t = now(); const d = { id: newId(), ...clean(doc), createdAt: t, updatedAt: t }; await store.insert(colNs(app, c), [d]); return d; },
    'db.update': async (c, id, patch) => store.update(colNs(app, c), { id: String(id) }, { ...clean(patch), updatedAt: now() }),
    'db.remove': async (c, id) => (await store.delete(colNs(app, c), { id: String(id) })) > 0,
    'db.count': async (c, filter) => store.count(colNs(app, c), validateFilter(filter || {})),
    'kv.get': async (k) => (await store.findOne(`app:${app.id}:_kv`, { id: String(k) }))?.value ?? null,
    'kv.set': async (k, v) => {
      const t = now(), ns = `app:${app.id}:_kv`;
      if (!(await store.update(ns, { id: String(k) }, { value: v, updatedAt: t }))) await store.insert(ns, [{ id: String(k), value: v, createdAt: t, updatedAt: t }]);
      return true;
    },
    'ai.ask': async (prompt, o = {}) => {
      const ai = require('./ai');
      if (!ai.enabled()) throw new Error('AI is not set up on this server');
      return (await ai.chat({ messages: [...(o?.system ? [{ role: 'system', content: String(o.system) }] : []), { role: 'user', content: String(prompt) }], models: ai.models(), maxTokens: Math.min(Number(o?.maxTokens) || 500, 2000) })).reply;
    },
    fetch: async (url, o = {}) => {
      const r = await require('./web').fetchUrl(String(url), { method: o?.method || 'GET', headers: o?.headers || {}, body: o?.body === undefined ? undefined : typeof o.body === 'string' ? o.body : JSON.stringify(o.body), timeoutMs: 8000, maxBytes: 1024 * 1024 });
      const text = r.buf.toString('utf8');
      let json = null;
      if (/json/.test(r.type)) try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: r.status, type: r.type, text: json ? undefined : text.slice(0, 200000), json };
    },
    // utils('/text/slug', { text }) runs one of the built-in utilities.
    utils: async (p, input) => require('../routes/utils').run(String(p), input || {}),
  };
}

/** Runs a function for an app. Returns { result, logs, ms } or throws an ApiError. */
async function run(name, input, app, { code } = {}) {
  let fnDoc = null;
  if (code === undefined) {
    fnDoc = await get(name);
    if (fnDoc.enabled === false) throw new ApiError(403, `The function “${name}” is turned off`);
    code = fnDoc.code;
  }
  const t0 = Date.now();
  const api = helpers(app);
  const out = await new Promise((resolve) => {
    const w = new Worker(path.join(__dirname, 'fn-worker.js'), {
      workerData: { code, input: input ?? {}, name, app: { id: app.id, name: app.name } },
      resourceLimits: { maxOldGenerationSizeMb: MEMORY_MB(), maxYoungGenerationSizeMb: 16, codeRangeSizeMb: 16, stackSizeMb: 4 },
      env: {}, stdout: true, stderr: true,
    });
    let done = false, pending = 0;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); w.terminate(); resolve(v); };
    const timer = setTimeout(() => finish({ error: `The function took longer than ${TIMEOUT() / 1000} seconds and was stopped` }), TIMEOUT());
    w.on('message', async (m) => {
      if (m.type === 'done') return finish(m);
      if (m.type !== 'call') return;
      if (++pending > 200) return finish({ error: 'The function made too many helper calls (max 200 per run)' });
      try {
        if (!api[m.method]) throw new Error(`Unknown helper ${m.method}`);
        const result = await api[m.method](...(m.args || []));
        if (!done) w.postMessage({ id: m.id, result: result === undefined ? null : result });
      } catch (e) { if (!done) w.postMessage({ id: m.id, error: e.message }); }
    });
    w.on('error', (e) => finish({ error: /memory/i.test(e.message) || e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? `The function used more than ${MEMORY_MB()} MB of memory and was stopped` : e.message }));
    w.on('exit', () => finish({ error: 'The function stopped without returning' }));
  });
  const ms = Date.now() - t0;
  if (fnDoc) getStore().update(NS, { name: fnDoc.name }, { calls: (fnDoc.calls || 0) + 1, lastRunAt: now() }).catch(() => {});
  if (out.error) throw new ApiError(422, `Function error: ${out.error}`, { logs: out.logs || [], ms });
  return { result: out.result, logs: out.logs || [], ms };
}

module.exports = { list, get, save, remove, run, view, EXAMPLE };
