// Free AI: keyless and free-key providers, Hugging Face without credits, and the web answer for simple questions.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let server, base, dir, key, groq, llm7, hf, webSrc, xai;
const call = client(() => base);
const calls = [];
const reply = (res, text) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: text } }] })); };

before(async () => {
  groq = await mockServer((req, b, res) => {
    const j = JSON.parse(b); calls.push({ to: 'groq', model: j.model, auth: req.headers.authorization });
    if (j.messages.at(-1).content === 'GROQ_DOWN') { res.writeHead(429, { 'content-type': 'application/json' }); return res.end('{"error":{"message":"Rate limit reached"}}'); }
    reply(res, `groq says hi (${j.model})`);
  });
  xai = await mockServer((req, b, res) => { const j = JSON.parse(b); calls.push({ to: 'xai', model: j.model, auth: req.headers.authorization }); reply(res, `grok here (${j.model})`); });
  llm7 = await mockServer((req, b, res) => { const j = JSON.parse(b); calls.push({ to: 'llm7', model: j.model, auth: req.headers.authorization }); reply(res, 'llm7 says hi'); });
  hf = await mockServer((req, b, res) => { calls.push({ to: 'hf' }); res.writeHead(402, { 'content-type': 'application/json' }); res.end('{"error":"You have exceeded your monthly included credits for Inference Providers."}'); });
  webSrc = await mockServer((req, b, res) => {
    const u = new URL(req.url, 'http://x');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (u.pathname === '/') return res.end(JSON.stringify({ AbstractText: '', Answer: '' }));          // DuckDuckGo: nothing
    if (u.pathname === '/w/api.php') return res.end(JSON.stringify({ query: { search: u.searchParams.get('srsearch').includes('nothingatall') ? [] : [{ title: 'Paris' }] } }));
    if (u.pathname.startsWith('/api/rest_v1/page/summary/')) return res.end(JSON.stringify({ type: 'standard', extract: 'Paris is the capital and largest city of France.', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Paris' } } }));
    res.end('{}');
  });
  dir = setupEnv({ HF_TOKEN: 'hf-nocredits', HF_MODEL: 'deepseek-ai/DeepSeek-V4-Flash', HF_API_URL: hf.url + '/v1/chat/completions',
    GROQ_API_KEY: 'gsk_test', GROQ_API_URL: groq.url + '/v1/chat/completions', FREE_AI: 'on', LLM7_API_URL: llm7.url + '/v1/chat/completions',
    AI_WEB_FALLBACK: 'on', DDG_API_URL: webSrc.url, WIKIPEDIA_URL: webSrc.url });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Free' } })).body.apiKey;
});
after(async () => {
  for (const k of ['XAI_API_KEY', 'XAI_API_URL', 'GROQ_API_KEY', 'GROQ_API_URL', 'LLM7_API_URL', 'DDG_API_URL', 'WIKIPEDIA_URL']) delete process.env[k];
  process.env.FREE_AI = 'off'; process.env.AI_WEB_FALLBACK = 'off';
  for (const s of [server, groq.server, llm7.server, hf.server, webSrc.server, xai.server]) s.close();
  await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('the model list: your HF_MODEL, then the free providers, then Hugging Face defaults', async () => {
  const s = (await call('GET', '/api/v1/ai/status', { key })).body;
  assert.equal(s.configured, true);
  assert.deepEqual(s.models.slice(0, 5), ['deepseek-ai/DeepSeek-V4-Flash', 'groq:llama-3.1-8b-instant', 'groq:openai/gpt-oss-20b', 'llm7:default', 'llm7:fast']);
  const p = (await call('GET', '/api/admin/ai/models', { admin: true })).body.providers;
  assert.equal(p.find((x) => x.id === 'groq').ready, true);
  assert.equal(p.find((x) => x.id === 'gemini').ready, false);
  assert.match(p.find((x) => x.id === 'hf').note, /no monthly credits/);
});

test('Hugging Face out of credits: the next free model answers, and the reason is kept', async () => {
  calls.length = 0;
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'hi' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.model, 'groq:llama-3.1-8b-instant');
  assert.match(r.body.reply, /groq says hi \(llama-3.1-8b-instant\)/, 'the provider gets the model id without the prefix');
  assert.deepEqual(calls.map((c) => c.to), ['hf', 'groq']);
  assert.equal(calls[1].auth, 'Bearer gsk_test');
});

test('the keyless provider answers when the others cannot', async () => {
  calls.length = 0;
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'GROQ_DOWN' } });
  assert.equal(r.body.model, 'llm7:default');
  assert.equal(calls.at(-1).auth, 'Bearer unused');
  assert.equal(calls.at(-1).model, 'default');
});

test('pick a free model directly, also when streaming', async () => {
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'hi', model: 'groq:openai/gpt-oss-20b' } });
  assert.equal(r.body.model, 'groq:openai/gpt-oss-20b');
  const s = await fetch(base + '/api/v1/ai/chat', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'hi', model: 'llm7:fast', stream: true }) });
  assert.match(await s.text(), /"done":true.*"model":"llm7:fast"/);
});

test('the console can save free models; ids are checked', async () => {
  assert.equal((await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['groq:llama-3.1-8b-instant', 'gemini:gemini-flash-latest', 'Qwen/Qwen3-4B-Instruct-2507'] } })).status, 200);
  assert.equal((await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['nope:x y'] } })).status, 400);
  await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: [] } });
});

test('web answer: a simple question is answered from the web when no model can', async () => {
  await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['deepseek-ai/DeepSeek-V4-Flash'] } });   // only the model without credits
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'What is the capital of France?' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.model, 'web:wikipedia');
  assert.match(r.body.reply, /Paris is the capital/);
  assert.deepEqual(r.body.sources, ['https://en.wikipedia.org/wiki/Paris']);
  assert.equal(r.body.fallback, true);
  assert.match(r.body.note, /exceeded your monthly included credits/, 'says why the AI did not answer');
  const s = await fetch(base + '/api/v1/ai/chat', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'Who is Paris?', stream: true }) });
  assert.match(await s.text(), /"delta":"Paris is the capital/);
  const off = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'What is the capital of France?', webFallback: false } });
  assert.equal(off.status, 502);
  assert.match(off.body.error, /exceeded your monthly included credits/);
  const none = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'nothingatall' } });
  assert.equal(none.status, 502);
  await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: [] } });
});

test('web answer on request: model "web"', async () => {
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'Tell me about Paris', model: 'web' } });
  assert.equal(r.body.model, 'web:wikipedia');
  assert.equal(require('../src/lib/webanswer').topic('What is the capital of France?'), 'capital of France');
});

test('xAI Grok: tried first when XAI_API_KEY is set, with grok-4.7 by default', async () => {
  process.env.XAI_API_KEY = 'xai-test'; process.env.XAI_API_URL = xai.url + '/v1/chat/completions';
  try {
    const s = (await call('GET', '/api/v1/ai/status', { key })).body;
    assert.deepEqual(s.models.slice(0, 2), ['deepseek-ai/DeepSeek-V4-Flash', 'xai:grok-4.7']);
    calls.length = 0;
    const r = await call('POST', '/api/v1/ai/chat', { key, body: { system: 'You are Grok.', prompt: 'What is the meaning of life?' } });
    assert.equal(r.body.model, 'xai:grok-4.7');
    assert.equal(r.body.reply, 'grok here (grok-4.7)');
    assert.deepEqual(calls.map((c) => c.to), ['hf', 'xai']);
    assert.equal(calls[1].auth, 'Bearer xai-test');
    const p = (await call('GET', '/api/admin/ai/models', { admin: true })).body.providers.find((x) => x.id === 'xai');
    assert.equal(p.ready, true);
  } finally { delete process.env.XAI_API_KEY; delete process.env.XAI_API_URL; }
});

test('OpenRouter: tried first when OPENROUTER_API_KEY is set (openrouter/free by default), and its free models can be listed', async () => {
  const or = await mockServer((req, b, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url === '/api/v1/models') return res.end(JSON.stringify({ data: [
      { id: 'openai/gpt-paid', name: 'Paid', pricing: { prompt: '0.000002', completion: '0.000008' } },
      { id: 'meta-llama/llama-3.3-70b-instruct:free', name: 'Llama 3.3 70B (free)', context_length: 131072, pricing: { prompt: '0', completion: '0' } },
      { id: 'openrouter/free', name: 'Free Models Router', pricing: { prompt: '0', completion: '0' } }] }));
    const j = JSON.parse(b); calls.push({ to: 'openrouter', model: j.model, auth: req.headers.authorization, title: req.headers['x-openrouter-title'] });
    res.end(JSON.stringify({ choices: [{ message: { content: `openrouter here (${j.model})` } }] }));
  });
  process.env.OPENROUTER_API_KEY = 'sk-or-test'; process.env.OPENROUTER_API_URL = or.url + '/api/v1/chat/completions';
  try {
    const s = (await call('GET', '/api/v1/ai/status', { key })).body;
    assert.deepEqual(s.models.slice(0, 3), ['deepseek-ai/DeepSeek-V4-Flash', 'openrouter:openrouter/free', 'openrouter:meta-llama/llama-3.3-70b-instruct:free']);
    calls.length = 0;
    const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'What is the meaning of life?' } });
    assert.equal(r.body.model, 'openrouter:openrouter/free');
    assert.equal(r.body.reply, 'openrouter here (openrouter/free)');
    assert.equal(calls.at(-1).auth, 'Bearer sk-or-test');
    assert.equal(calls.at(-1).title, 'MasterAPI');
    const list = (await call('GET', '/api/admin/ai/openrouter-models', { admin: true })).body;
    assert.deepEqual(list.data.map((m) => m.id), ['openrouter/free', 'meta-llama/llama-3.3-70b-instruct:free']);
    assert.equal(list.ready, true);
  } finally { delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_API_URL; or.server.close(); }
});
