// AI service: chat through small open models on Hugging Face.
// Only this server holds the Hugging Face token; apps just ask it to chat.
const config = require('../config');
const { ApiError, bad } = require('./errors');

const ROLES = new Set(['system', 'user', 'assistant']);
const MAX_MESSAGES = 20;
const MAX_CONTENT = 6000;
const MAX_TOTAL = 30000;

const enabled = () => Boolean(config.hfToken);

/** Builds the message list from { messages } or { prompt }, plus optional { system } and { history }. */
function buildMessages(body) {
  const { messages, prompt, system, history } = body || {};
  const out = [];
  if (system !== undefined) {
    if (typeof system !== 'string' || !system.trim()) throw bad('system must be a non-empty string');
    out.push({ role: 'system', content: system });
  }
  const turns = [];
  if (Array.isArray(history)) turns.push(...history);
  if (Array.isArray(messages)) turns.push(...messages);
  else if (typeof prompt === 'string' && prompt.trim()) turns.push({ role: 'user', content: prompt });
  if (!turns.length) throw bad('Send { prompt } or { messages: [{ role, content }] }');
  for (const m of turns) {
    if (!m || !ROLES.has(m.role) || typeof m.content !== 'string') throw bad('Each message needs a role (system, user, assistant) and text content');
    if (!m.content.trim()) continue; // empty turns are dropped, not an error
    out.push({ role: m.role, content: m.content });
  }
  // Keep the most recent turns if a long history was sent.
  const system0 = out[0]?.role === 'system' ? [out.shift()] : [];
  const recent = out.slice(-MAX_MESSAGES);
  if (!recent.length || recent[recent.length - 1].role !== 'user') throw bad('The last message must be from the user');
  const all = [...system0, ...recent];
  if (all.some((m) => m.content.length > MAX_CONTENT)) throw bad(`A message is too long (max ${MAX_CONTENT} characters)`);
  if (all.reduce((n, m) => n + m.content.length, 0) > MAX_TOTAL) throw bad('The conversation is too long');
  return all;
}

// ---- Which models, in which order ----
// The console can change the list without a redeploy (saved in the database); otherwise HF_MODEL / HF_MODELS / the defaults.
let saved = null;
const SETTINGS = '_system:settings';
const MODEL_ID = /^[A-Za-z0-9][\w.-]{0,80}\/[\w.-]{1,100}(:[\w-]{1,40})?$/;
/** The models in use, in order. */
const models = () => (saved && saved.length ? saved : config.hfModels);
async function loadSettings() {
  const { getStore } = require('./store');
  const d = await getStore().findOne(SETTINGS, { id: 'ai' }).catch(() => null);
  saved = Array.isArray(d?.models) && d.models.length ? d.models : null;
  return models();
}
/** Saves the model order (first is the default). An empty list goes back to the server's HF_MODEL / defaults. */
async function saveModels(list) {
  if (!Array.isArray(list)) throw bad('models must be a list of Hugging Face model ids, e.g. ["deepseek-ai/DeepSeek-V4-Flash"]');
  const clean = [...new Set(list.map((m) => String(m || '').trim()).filter(Boolean))];
  const badOne = clean.find((m) => !MODEL_ID.test(m));
  if (badOne) throw bad(`"${badOne}" does not look like a Hugging Face model id (owner/model, optionally :provider)`);
  if (clean.length > 12) throw bad('Up to 12 models');
  const { getStore, now } = require('./store');
  const store = getStore();
  if (!(await store.update(SETTINGS, { id: 'ai' }, { models: clean, updatedAt: now() }))) await store.insert(SETTINGS, [{ id: 'ai', models: clean, createdAt: now(), updatedAt: now() }]);
  saved = clean.length ? clean : null;
  return models();
}

/** Models to try, in order. A requested model must be one of the models in use. */
function pickModels(requested) {
  const list = models();
  if (requested === undefined || requested === null || requested === '') return list;
  if (!list.includes(requested)) throw bad(`Unknown model. Available: ${list.join(', ')}. Add more in the console (Services → AI chat & writing → Models).`);
  return [requested, ...list.filter((m) => m !== requested)];
}

async function chat({ messages, models, maxTokens, temperature }) {
  if (!enabled()) throw new ApiError(503, 'AI is not configured on this server. Set HF_TOKEN.');
  const started = Date.now();
  const attempts = [];
  for (const model of models) {
    const left = config.aiDeadlineMs - (Date.now() - started);
    if (left < 1500) {
      attempts.push({ model, error: 'skipped: out of time' });
      break;
    }
    try {
      const r = await fetch(config.hfUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.hfToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature }),
        signal: AbortSignal.timeout(Math.min(config.hfTimeoutMs, left)),
      });
      if (r.status === 401 || r.status === 403) {
        // The same token would be refused for every model, so stop here.
        throw tokenRefused(r.status, [...attempts, { model, error: `HTTP ${r.status}` }]);
      }
      if (!r.ok) {
        attempts.push({ model, error: `HTTP ${r.status}` });
        continue;
      }
      const j = await r.json().catch(() => null);
      const text = j?.choices?.[0]?.message?.content;
      if (typeof text === 'string' && text.trim()) {
        return { reply: text.trim(), model, usage: j.usage, ms: Date.now() - started, tried: attempts.length + 1 };
      }
      attempts.push({ model, error: 'empty reply' });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      attempts.push({ model, error: e.name === 'TimeoutError' ? 'timed out' : 'unreachable' });
    }
  }
  throw new ApiError(502, 'No AI model could answer right now. Please try again.', { attempts });
}

/** Explains a refused token (the same token is refused for every model, so callers stop at once). */
function tokenRefused(status, attempts) {
  const why = status === 401
    ? 'Hugging Face says the token is wrong or was deleted. Make a new one at huggingface.co/settings/tokens and paste it as HF_TOKEN.'
    : 'Hugging Face accepted the token but it may not call models. Edit the token and tick "Make calls to Inference Providers" (or use a "Read" token).';
  return new ApiError(502, why, { attempts, hfStatus: status });
}

/**
 * Streams a reply, calling onDelta(text) for each piece as it arrives (the same Hugging Face endpoint and
 * format as @huggingface/inference's chatCompletionStream). Models are tried in order until one starts answering;
 * once text has started, that model finishes the reply. `signal` stops it (e.g. when the caller hangs up).
 */
async function chatStream({ messages, models: list, maxTokens, temperature, onDelta, signal }) {
  if (!enabled()) throw new ApiError(503, 'AI is not configured on this server. Set HF_TOKEN.');
  const started = Date.now();
  const attempts = [];
  for (const model of list) {
    if (signal?.aborted) break;
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    signal?.addEventListener('abort', stop);
    const firstByte = setTimeout(stop, config.hfTimeoutMs);
    const total = setTimeout(stop, config.aiStreamMs);
    let text = '';
    try {
      const r = await fetch(config.hfUrl, {
        method: 'POST',
        headers: { authorization: `Bearer ${config.hfToken}`, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ model, messages, max_tokens: maxTokens, temperature, stream: true }),
        signal: ctrl.signal,
      });
      if (r.status === 401 || r.status === 403) throw tokenRefused(r.status, [...attempts, { model, error: `HTTP ${r.status}` }]);
      if (!r.ok) { attempts.push({ model, error: `HTTP ${r.status}` }); continue; }
      if (!/event-stream/i.test(r.headers.get('content-type') || '')) {
        // A provider that ignores stream: true sends the whole reply at once.
        clearTimeout(firstByte);
        const j = await r.json().catch(() => null);
        text = j?.choices?.[0]?.message?.content || '';
        if (text.trim()) { onDelta(text); return { reply: text, model, ms: Date.now() - started }; }
        attempts.push({ model, error: 'empty reply' });
        continue;
      }
      const decoder = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        clearTimeout(firstByte);
        buf += decoder.decode(chunk, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') break;
          let j; try { j = JSON.parse(data); } catch { continue; }
          const piece = j?.choices?.[0]?.delta?.content;
          if (typeof piece === 'string' && piece) { text += piece; onDelta(piece); }
        }
      }
      if (text) return { reply: text, model, ms: Date.now() - started };
      attempts.push({ model, error: 'empty reply' });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (text) return { reply: text, model, ms: Date.now() - started, cut: true };   // stopped part-way: keep what arrived
      attempts.push({ model, error: e.name === 'AbortError' || e.name === 'TimeoutError' ? 'timed out' : 'unreachable' });
    } finally {
      clearTimeout(firstByte); clearTimeout(total);
      signal?.removeEventListener('abort', stop);
    }
  }
  throw new ApiError(502, 'No AI model could answer right now. Please try again.', { attempts });
}

module.exports = { enabled, buildMessages, pickModels, chat, chatStream, models, loadSettings, saveModels };
