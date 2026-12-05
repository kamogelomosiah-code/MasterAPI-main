// Runs one custom function in its own thread, with a memory cap (set by the parent) and no access to the server:
// no require, no process, no files, no environment. The code runs in a fresh JavaScript context that holds only its own
// built-ins plus small helpers made inside that context. The one link out is a function that passes plain text (JSON)
// to the parent, which does the work (database, AI, web) for the calling app. Nothing from this thread's own realm is
// handed to the code, so it cannot climb back out through an object's constructor.
const { parentPort, workerData } = require('worker_threads');
const vm = require('vm');

let seq = 0;
const waiting = new Map();
parentPort.on('message', (m) => {
  const w = waiting.get(m.id);
  if (!w) return;
  waiting.delete(m.id);
  // Only strings cross into the sandbox.
  m.error ? w(String(m.error), null) : w(null, JSON.stringify(m.result === undefined ? null : m.result));
});
const logs = [];
const timers = new Map();
let timerSeq = 0;
// bridge(kind, a, b, done): kind 'call' (a = method, b = JSON args), 'log' (a = text), 'timer' (a = ms) or 'clear' (a = id).
function bridge(kind, a, b, done) {
  kind = String(kind);
  if (kind === 'log') { if (logs.length < 100) logs.push(String(a).slice(0, 2000)); return 0; }
  if (kind === 'timer') { const id = ++timerSeq; timers.set(id, setTimeout(() => { timers.delete(id); done(); }, Math.min(Number(a) || 0, 30000))); return id; }
  if (kind === 'clear') { clearTimeout(timers.get(Number(a))); timers.delete(Number(a)); return 0; }
  if (kind === 'call') {
    const id = ++seq;
    waiting.set(id, (err, json) => done(err, json));
    parentPort.postMessage({ type: 'call', id, method: String(a), args: JSON.parse(String(b)) });
    return id;
  }
  return 0;
}

// Made inside the sandbox, so every object the user's code can reach belongs to the sandbox.
const PRELUDE = `
(() => {
  'use strict';
  const bridge = globalThis.__bridge; delete globalThis.__bridge;
  const input = JSON.parse(globalThis.__input); delete globalThis.__input;
  const appInfo = JSON.parse(globalThis.__app); delete globalThis.__app;
  const text = (x) => typeof x === 'string' ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })();
  const log = (...a) => { bridge('log', a.map(text).join(' ')); };
  const call = (method, args) => new Promise((resolve, reject) => {
    bridge('call', method, JSON.stringify(args === undefined ? null : args), (err, json) => err ? reject(new Error(err)) : resolve(JSON.parse(json)));
  });
  globalThis.console = { log, error: log, warn: log, info: log };
  globalThis.setTimeout = (f, ms) => bridge('timer', ms, null, () => { f(); });
  globalThis.clearTimeout = (id) => { bridge('clear', id); };
  globalThis.sleep = (ms) => new Promise((r) => globalThis.setTimeout(r, ms));
  const collection = (name) => ({
    list: (filter, opts) => call('db.list', [name, filter, opts]),
    get: (id) => call('db.get', [name, id]),
    create: (doc) => call('db.create', [name, doc]),
    update: (id, patch) => call('db.update', [name, id, patch]),
    remove: (id) => call('db.remove', [name, id]),
    count: (filter) => call('db.count', [name, filter]),
  });
  const helpers = Object.freeze({
    db: Object.assign(collection, { collection }),
    kv: { get: (k) => call('kv.get', [k]), set: (k, v) => call('kv.set', [k, v]) },
    ai: { ask: (prompt, o) => call('ai.ask', [prompt, o]) },
    fetch: (url, o) => call('fetch', [url, o]),
    utils: (path, body) => call('utils', [path, body]),
    app: appInfo,
    log,
  });
  return { input, helpers };
})()`;

(async () => {
  const send = (msg) => parentPort.postMessage(msg);
  try {
    const sandbox = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
    sandbox.__bridge = bridge;
    sandbox.__input = JSON.stringify(workerData.input ?? {});
    sandbox.__app = JSON.stringify(workerData.app);
    const { input, helpers } = vm.runInContext(PRELUDE, sandbox, { timeout: 1000 });
    vm.runInContext(`${workerData.code}\n;globalThis.__handler = typeof handler === 'function' ? handler : undefined;`, sandbox, { timeout: 1000, filename: `${workerData.name}.js` });
    const handler = sandbox.__handler;
    if (typeof handler !== 'function') throw new Error('The code must define a function called handler: async function handler(input, { db, ai, fetch, app, log }) { … }');
    sandbox.__run = () => handler(input, helpers);
    // Run inside the sandbox and turn the answer into text there, so only a string comes back out.
    const out = await vm.runInContext('Promise.resolve(__run()).then((r) => JSON.stringify(r === undefined ? null : r))', sandbox, { timeout: 2000 });
    send({ type: 'done', result: JSON.parse(String(out)), logs });
  } catch (e) {
    const msg = String((e && e.message) || e);
    send({ type: 'done', error: /Script execution timed out/.test(msg) ? 'The function kept the processor busy for too long without pausing and was stopped (check for endless loops)' : msg, logs });
  }
})();
