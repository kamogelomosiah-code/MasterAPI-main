// AI service: chat through small open models on Hugging Face.
// Only this server holds the Hugging Face token; apps just ask it to chat.
const config = require('../config');
const { ApiError, bad } = require('./errors');

const ROLES = new Set(['system', 'user', 'assistant']);
const MAX_MESSAGES = 20;
const MAX_CONTENT = 6000;
const MAX_TOTAL = 30000;

const providers = require('./providers');
/** True when at least one model can be called (a token for Hugging Face, a free key, or the keyless free provider). */
const enabled = () => models().some((m) => providers.ready(providers.parse(m).provider));
const NOT_CONFIGURED = 'AI is not configured on this server. Add a free key (GROQ_API_KEY or GEMINI_API_KEY), turn on the free keyless provider (FREE_AI=on), or set HF_TOKEN.';

/**
 * Message content is text, or (for models that can see images) the OpenAI / Hugging Face list form:
 * [{ type: 'text', text }, { type: 'image_url', image_url: { url: 'https://…' | 'data:image/png;base64,…' } }]
 */
function checkContent(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c) || !c.length || c.length > 10) throw bad('content must be text, or a list of up to 10 parts ({type:"text"} or {type:"image_url"})');
  return c.map((p) => {
    if (p?.type === 'text' && typeof p.text === 'string') return { type: 'text', text: p.text };
    if (p?.type === 'image_url') {
      const url = typeof p.image_url === 'string' ? p.image_url : p.image_url?.url;
      if (typeof url !== 'string' || !(/^https?:\/\//i.test(url) || /^data:image\/(png|jpeg|webp|gif);base64,/i.test(url))) throw bad('image_url.url must be an http(s) link or a data:image/… URL');
      if (url.length > 7_000_000) throw bad('The image is too large (about 5 MB at most)');
      return { type: 'image_url', image_url: { url } };
    }
    throw bad('Each content part needs type "text" (with text) or "image_url" (with image_url.url)');
  });
}
const textOf = (c) => (typeof c === 'string' ? c : c.filter((p) => p.type === 'text').map((p) => p.text).join('\n'));

/** The reason Hugging Face gave for a failed call, short enough to show. */
async function hfReason(r) {
  const body = await r.text().catch(() => '');
  let msg = '';
  try { const j = JSON.parse(body); msg = typeof j.error === 'string' ? j.error : j.error?.message || j.message || ''; } catch { msg = body; }
  msg = String(msg).replace(/\s+/g, ' ').trim().slice(0, 220);
  return `HTTP ${r.status}${msg ? ': ' + msg : ''}`;
}
/** One readable line per model that was tried. */
const summary = (attempts) => attempts.map((a) => `${a.model} → ${a.error}`).join('; ');
const allFailed = (attempts) => new ApiError(502, `No AI model could answer. ${summary(attempts) || 'No models are set.'}`, { attempts });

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
    if (!m || !ROLES.has(m.role)) throw bad('Each message needs a role (system, user, assistant) and content');
    const content = checkContent(m.content);
    if (!textOf(content).trim() && typeof content === 'string') continue; // empty turns are dropped, not an error
    out.push({ role: m.role, content });
  }
  // Keep the most recent turns if a long history was sent.
  const system0 = out[0]?.role === 'system' ? [out.shift()] : [];
  const recent = out.slice(-MAX_MESSAGES);
  if (!recent.length || recent[recent.length - 1].role !== 'user') throw bad('The last message must be from the user');
  const all = [...system0, ...recent];
  if (all.some((m) => textOf(m.content).length > MAX_CONTENT)) throw bad(`A message is too long (max ${MAX_CONTENT} characters)`);
  if (all.reduce((n, m) => n + textOf(m.content).length, 0) > MAX_TOTAL) throw bad('The conversation is too long');
  return all;
}

// ---- Which models, in which order ----
// The console can change the list without a redeploy (saved in the database); otherwise HF_MODEL / HF_MODELS / the defaults.
let saved = null;
const SETTINGS = '_system:settings';
const MODEL_ID = /^(?:(?:hf|xai|groq|gemini|openrouter|cerebras|ollama|llm7):[\w./:-]{1,120}|[A-Za-z0-9][\w.-]{0,80}\/[\w.-]{1,100}(:[\w-]{1,40})?)$/;
/** The models in use, in order. */
const models = () => (saved && saved.length ? saved : config.aiModels());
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
  if (badOne) throw bad(`"${badOne}" does not look like a model id: use owner/model for Hugging Face (optionally :provider), or provider:model, e.g. groq:llama-3.1-8b-instant`);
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
  if (!enabled()) throw new ApiError(503, NOT_CONFIGURED);
  const started = Date.now();
  const attempts = [];
  const refused = new Map();   // provider → HTTP status: a refused key is refused for all its models
  for (const model of models) {
    const left = config.aiDeadlineMs - (Date.now() - started);
    if (left < 1500) {
      attempts.push({ model, error: 'skipped: out of time' });
      break;
    }
    const ep = providers.endpoint(model);
    if (!providers.ready(ep.provider)) { attempts.push({ model, error: `skipped: ${providers.PROVIDERS[ep.provider].envKey} is not set` }); continue; }
    if (refused.has(ep.provider)) { attempts.push({ model, error: `skipped: ${ep.name} refused the key` }); continue; }
    try {
      const r = await fetch(ep.url, {
        method: 'POST',
        headers: ep.headers,
        body: JSON.stringify({ model: ep.id, messages, max_tokens: maxTokens, temperature }),
        signal: AbortSignal.timeout(Math.min(config.hfTimeoutMs, left)),
      });
      if (r.status === 401 || r.status === 403) {
        refused.set(ep.provider, r.status);
        attempts.push({ model, error: keyReason(ep, r.status) });
        continue;
      }
      if (!r.ok) {
        attempts.push({ model, error: await hfReason(r) });
        continue;
      }
      const j = await r.json().catch(() => null);
      const msg = j?.choices?.[0]?.message;
      const text = typeof msg?.content === 'string' ? msg.content : Array.isArray(msg?.content) ? textOf(msg.content) : '';
      if (text.trim()) {
        return { reply: text.trim(), model, usage: j.usage, ms: Date.now() - started, tried: attempts.length + 1, ...(attempts.length ? { skipped: attempts } : {}) };
      }
      attempts.push({ model, error: msg?.reasoning_content || msg?.reasoning ? 'only "thinking" came back, no answer (raise maxTokens)' : 'empty reply' });
    } catch (e) {
      if (e instanceof ApiError) throw e;
      attempts.push({ model, error: e.name === 'TimeoutError' ? `timed out after ${Math.round(Math.min(config.hfTimeoutMs, left) / 1000)} s` : `could not reach ${hostOf(ep.url)}` });
    }
  }
  throw failure(attempts, refused);
}
const hostOf = (u) => { try { return new URL(u).host; } catch { return u; } };
/** Why a key was refused, in words. */
function keyReason(ep, status) {
  if (ep.provider !== 'hf') return `HTTP ${status}: ${ep.name} refused the key (check ${providers.PROVIDERS[ep.provider].envKey})`;
  return status === 401 ? `HTTP 401: the Hugging Face token is wrong or was deleted` : `HTTP 403: the Hugging Face token may not call models (tick "Make calls to Inference Providers")`;
}
/** When every model failed: a refused Hugging Face token gets its own clear message (if nothing else was tried). */
function failure(attempts, refused) {
  const others = attempts.some((a) => !/^skipped/.test(a.error) && providers.parse(a.model).provider !== 'hf');
  if (refused.has('hf') && !others) return tokenRefused(refused.get('hf'), attempts);
  return allFailed(attempts);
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
  if (!enabled()) throw new ApiError(503, NOT_CONFIGURED);
  const started = Date.now();
  const attempts = [];
  const refused = new Map();
  for (const model of list) {
    if (signal?.aborted) break;
    const ep = providers.endpoint(model);
    if (!providers.ready(ep.provider)) { attempts.push({ model, error: `skipped: ${providers.PROVIDERS[ep.provider].envKey} is not set` }); continue; }
    if (refused.has(ep.provider)) { attempts.push({ model, error: `skipped: ${ep.name} refused the key` }); continue; }
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    signal?.addEventListener('abort', stop);
    const firstByte = setTimeout(stop, config.hfTimeoutMs);
    const total = setTimeout(stop, config.aiStreamMs);
    let text = '';
    try {
      const r = await fetch(ep.url, {
        method: 'POST',
        headers: { ...ep.headers, accept: 'text/event-stream' },
        body: JSON.stringify({ model: ep.id, messages, max_tokens: maxTokens, temperature, stream: true }),
        signal: ctrl.signal,
      });
      if (r.status === 401 || r.status === 403) { refused.set(ep.provider, r.status); attempts.push({ model, error: keyReason(ep, r.status) }); continue; }
      if (!r.ok) { attempts.push({ model, error: await hfReason(r) }); continue; }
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
      attempts.push({ model, error: e.name === 'AbortError' || e.name === 'TimeoutError' ? 'timed out' : `could not reach ${hostOf(ep.url)}` });
    } finally {
      clearTimeout(firstByte); clearTimeout(total);
      signal?.removeEventListener('abort', stop);
    }
  }
  throw failure(attempts, refused);
}

/** Where the model list comes from: the console's saved list, or the server's HF_MODEL / HF_MODELS / defaults. */
const modelSource = () => (saved && saved.length ? 'console' : 'server');

module.exports = { textOf, enabled, buildMessages, pickModels, chat, chatStream, models, modelSource, loadSettings, saveModels };
