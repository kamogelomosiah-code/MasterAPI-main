// AI service. POST /api/v1/ai/chat { prompt | messages, system?, history?, model?, maxTokens?, temperature? }
const router = require('express').Router();
const { ah, bad, ApiError } = require('../lib/errors');
const ai = require('../lib/ai');
const web = require('../lib/webanswer');
const config = require('../config');
const { limiter } = require('../lib/limits');
const { getStore, now } = require('../lib/store');

const allow = limiter(config.aiPerMinute, 60000);
const num = (v, def, min, max, name) => {
  if (v === undefined || v === null) return def;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${name} must be a number`);
  return Math.min(max, Math.max(min, n));
};

router.get('/ai/status', (req, res) => res.json({ configured: ai.enabled(), webFallback: web.enabled(), models: ai.models(), default: ai.models()[0], skills: ['chat', 'write', 'analyze', 'generate', 'extract', 'agent'] }));

/** The last question the user asked, as plain text (for the web answer). */
const lastQuestion = (messages) => ai.textOf([...messages].reverse().find((m) => m.role === 'user')?.content || '');
/**
 * When no AI model answers (or none is set up), simple questions are answered from the web (DuckDuckGo, Wikipedia).
 * Turn it off per request with { webFallback: false }, or for the server with AI_WEB_FALLBACK=off.
 */
async function webInstead(b, messages, aiError) {
  if (!web.enabled() || b.webFallback === false) return null;
  const started = Date.now();
  const r = await web.answer(lastQuestion(messages));
  if (!r) return null;
  return { reply: r.reply, model: r.model, sources: r.sources, ms: Date.now() - started, fallback: true,
    note: aiError === null ? 'Answered from the web (no AI).' : 'No AI model answered, so this answer comes from the web.' + (aiError ? ` AI: ${aiError}` : '') };
}

router.post('/ai/chat', ah(async (req, res) => {
  const b = req.body || {};
  const webOnly = b.model === 'web';
  if (!ai.enabled() && !webOnly && !web.enabled()) throw new ApiError(503, 'AI is not configured on this server. Add a free key (GROQ_API_KEY or GEMINI_API_KEY), turn on the free keyless provider (FREE_AI=on), or set HF_TOKEN.');
  const messages = ai.buildMessages(b);          // validate first, so bad requests never use up the allowance
  const models = webOnly || !ai.enabled() ? [] : ai.pickModels(b.model);
  const maxTokens = num(b.maxTokens, 512, 16, 1024, 'maxTokens');
  const temperature = num(b.temperature, 0.5, 0, 1.5, 'temperature');
  if (!allow(req.client.id)) {
    res.set('Retry-After', '30');
    throw new ApiError(429, 'Too many AI requests. Please wait a moment.');
  }
  if (!models.length) {
    // No AI model to call: answer from the web, or say clearly why not.
    const w = await webInstead({ ...b, webFallback: true }, messages, webOnly ? null : 'no AI model is set up');
    if (!w) throw new ApiError(webOnly ? 404 : 503, webOnly ? 'Nothing was found on the web for that question.' : 'No AI model is set up and nothing was found on the web for that question. Add a free key (GROQ_API_KEY or GEMINI_API_KEY), or turn on FREE_AI.');
    return b.stream === true ? sendOnce(res, w) : res.json(w);
  }
  if (b.stream === true) return stream(req, res, { messages, models, maxTokens, temperature }, b);
  let out;
  try { out = await ai.chat({ messages, models, maxTokens, temperature }); }
  catch (e) {
    const w = e instanceof ApiError && e.status >= 502 ? await webInstead(b, messages, e.message) : null;
    if (!w) throw e;
    return res.json(w);
  }
  const day = now().slice(0, 10);
  getStore().inc('_system:usage', { id: `${req.client.id}:${day}` }, 'aiChats', 1, { id: `${req.client.id}:${day}`, appId: req.client.id, day, createdAt: now() }).catch(() => {});
  res.json({ reply: out.reply, model: out.model, usage: out.usage, ms: out.ms });
}));

/**
 * { stream: true } answers with Server-Sent Events as the text arrives:
 *   data: {"delta":"Par"}   data: {"delta":"is"}   …   data: {"done":true,"reply":"Paris","model":"…","ms":900}
 * A failure after the stream started is sent as data: {"error":"…"}.
 */
/** Sends a ready answer as a one-piece stream. */
function sendOnce(res, w) {
  res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.write(`data: ${JSON.stringify({ delta: w.reply })}\n\n`);
  res.write(`data: ${JSON.stringify({ done: true, ...w })}\n\n`);
  res.end();
}

async function stream(req, res, opts, b = {}) {
  const ctrl = new AbortController();
  res.on('close', () => ctrl.abort());
  let open = false;
  const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const start = () => {
    if (open) return;
    open = true;
    res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' });
    res.flushHeaders();
  };
  try {
    const out = await ai.chatStream({ ...opts, signal: ctrl.signal, onDelta: (d) => { start(); send({ delta: d }); } });
    start();
    send({ done: true, reply: out.reply, model: out.model, ms: out.ms, ...(out.cut ? { cut: true } : {}) });
    const day = now().slice(0, 10);
    getStore().inc('_system:usage', { id: `${req.client.id}:${day}` }, 'aiChats', 1, { id: `${req.client.id}:${day}`, appId: req.client.id, day, createdAt: now() }).catch(() => {});
  } catch (e) {
    if (!open) {
      // Nothing sent yet: answer from the web if we can, otherwise a normal JSON error.
      const w = e instanceof ApiError && e.status >= 502 ? await webInstead(b, opts.messages, e.message) : null;
      if (w) return sendOnce(res, w);
      throw e;
    }
    send({ error: e.message });
  }
  res.end();
}

module.exports = router;
