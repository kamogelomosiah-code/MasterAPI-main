// AI service. POST /api/v1/ai/chat { prompt | messages, system?, history?, model?, maxTokens?, temperature? }
const router = require('express').Router();
const { ah, bad, ApiError } = require('../lib/errors');
const ai = require('../lib/ai');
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

router.get('/ai/status', (req, res) => res.json({ configured: ai.enabled(), models: ai.models(), default: ai.models()[0], skills: ['chat', 'write', 'analyze', 'generate', 'extract', 'agent'] }));

router.post('/ai/chat', ah(async (req, res) => {
  if (!ai.enabled()) throw new ApiError(503, 'AI is not configured on this server. Set HF_TOKEN.');
  const b = req.body || {};
  const messages = ai.buildMessages(b);          // validate first, so bad requests never use up the allowance
  const models = ai.pickModels(b.model);
  const maxTokens = num(b.maxTokens, 512, 16, 1024, 'maxTokens');
  const temperature = num(b.temperature, 0.5, 0, 1.5, 'temperature');
  if (!allow(req.client.id)) {
    res.set('Retry-After', '30');
    throw new ApiError(429, 'Too many AI requests. Please wait a moment.');
  }
  if (b.stream === true) return stream(req, res, { messages, models, maxTokens, temperature });
  const out = await ai.chat({ messages, models, maxTokens, temperature });
  const day = now().slice(0, 10);
  getStore().inc('_system:usage', { id: `${req.client.id}:${day}` }, 'aiChats', 1, { id: `${req.client.id}:${day}`, appId: req.client.id, day, createdAt: now() }).catch(() => {});
  res.json({ reply: out.reply, model: out.model, usage: out.usage, ms: out.ms });
}));

/**
 * { stream: true } answers with Server-Sent Events as the text arrives:
 *   data: {"delta":"Par"}   data: {"delta":"is"}   …   data: {"done":true,"reply":"Paris","model":"…","ms":900}
 * A failure after the stream started is sent as data: {"error":"…"}.
 */
async function stream(req, res, opts) {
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
    if (!open) throw e;   // nothing sent yet: a normal JSON error
    send({ error: e.message });
  }
  res.end();
}

module.exports = router;
