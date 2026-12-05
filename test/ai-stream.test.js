// Streaming chat (the same Hugging Face endpoint and format as @huggingface/inference chatCompletionStream) and the model list the console edits.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { setupEnv, mockServer, client } = require('./helpers');

let hf, server, base, dir, key;
const call = client(() => base);
const seen = [];

before(async () => {
  hf = await mockServer((req, b, res) => {
    const body = JSON.parse(b);
    seen.push({ model: body.model, stream: body.stream, content: body.messages.at(-1).content });
    if (body.model === 'down/model') { res.writeHead(503); return res.end('{}'); }
    if (body.model === 'missing/model') { res.writeHead(400, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Model missing/model is not supported by any provider you have enabled.' } })); }
    if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ choices: [{ message: { content: 'whole reply' } }] })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const piece of ['The capital ', 'of France ', 'is Paris.']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  dir = setupEnv({ HF_TOKEN: 'hf-x', HF_API_URL: hf.url + '/v1/chat/completions', HF_MODEL: 'down/model' });
  await require('../src/lib/store').initStore();
  server = require('../src/app').createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  key = (await call('POST', '/api/admin/apps', { admin: true, body: { name: 'Streamer' } })).body.apiKey;
});
after(async () => { server.close(); hf.server.close(); await require('../src/lib/store').getStore().close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('DeepSeek-V4-Flash is one of the default models', async () => {
  const r = await call('GET', '/api/v1/ai/status', { key });
  assert.ok(r.body.models.includes('deepseek-ai/DeepSeek-V4-Flash'));
});

test('stream: true sends the reply piece by piece, skipping a model that is down', async () => {
  seen.length = 0;
  const r = await fetch(base + '/api/v1/ai/chat', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'What is the capital of France?', model: 'deepseek-ai/DeepSeek-V4-Flash', stream: true }) });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /event-stream/);
  const events = (await r.text()).split('\n\n').filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, '')));
  assert.deepEqual(events.filter((e) => e.delta).map((e) => e.delta), ['The capital ', 'of France ', 'is Paris.']);
  const done = events.at(-1);
  assert.equal(done.done, true);
  assert.equal(done.reply, 'The capital of France is Paris.');
  assert.equal(done.model, 'deepseek-ai/DeepSeek-V4-Flash');
  assert.deepEqual({ model: seen[0].model, stream: seen[0].stream }, { model: 'deepseek-ai/DeepSeek-V4-Flash', stream: true });
});

test('stream: falls back past a failing first model', async () => {
  seen.length = 0;
  const r = await fetch(base + '/api/v1/ai/chat', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'hi', stream: true }) });
  const text = await r.text();
  assert.match(text, /"done":true/);
  assert.equal(seen[0].model, 'down/model');
  assert.equal(seen.length, 2);
});

test('the SDK streams too', async () => {
  const api = require('../public/sdk.js').connect({ url: base, key });
  const pieces = [];
  const full = await api.ai.stream('capital of France?', (p) => pieces.push(p));
  assert.equal(full, 'The capital of France is Paris.');
  assert.equal(pieces.length, 3);
});

test('the console can set the model order; [] goes back to the defaults', async () => {
  const bad = await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['not a model'] } });
  assert.equal(bad.status, 400);
  const r = await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['deepseek-ai/DeepSeek-V4-Flash', 'Qwen/Qwen3-4B-Instruct-2507'] } });
  assert.deepEqual(r.body.models, ['deepseek-ai/DeepSeek-V4-Flash', 'Qwen/Qwen3-4B-Instruct-2507']);
  assert.equal((await call('GET', '/api/v1/ai/status', { key })).body.default, 'deepseek-ai/DeepSeek-V4-Flash');
  seen.length = 0;
  const chat = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'hi' } });
  assert.equal(chat.body.model, 'deepseek-ai/DeepSeek-V4-Flash');
  assert.equal((await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'hi', model: 'down/model' } })).status, 400, 'only listed models');
  const back = await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: [] } });
  assert.equal(back.body.models[0], 'down/model');
  assert.equal((await call('GET', '/api/admin/ai/models', { key })).status, 401);
});

test('Hugging Face\'s own reason is shown when a model fails', async () => {
  await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: ['missing/model', 'down/model'] } });
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { prompt: 'hi' } });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /missing\/model → HTTP 400: Model missing\/model is not supported by any provider/);
  assert.match(r.body.error, /down\/model → HTTP 503/);
  const all = await call('POST', '/api/admin/ai/test', { admin: true, body: { all: true } });
  assert.equal(all.body.ok, false);
  assert.deepEqual(all.body.results.map((x) => x.model), ['missing/model', 'down/model']);
  assert.match(all.body.results[0].error, /not supported/);
  await call('PUT', '/api/admin/ai/models', { admin: true, body: { models: [] } });
});

test('images can be sent, like the Hugging Face router expects', async () => {
  const content = [{ type: 'text', text: 'Describe this image in one sentence.' }, { type: 'image_url', image_url: { url: 'https://example.com/statue.jpg' } }];
  const r = await call('POST', '/api/v1/ai/chat', { key, body: { messages: [{ role: 'user', content }], model: 'Qwen/Qwen4-35B-A3B:cheapest' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.model, 'Qwen/Qwen4-35B-A3B:cheapest');
  assert.deepEqual(seen.at(-1).content, content);
  assert.equal((await call('POST', '/api/v1/ai/chat', { key, body: { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'javascript:alert(1)' } }] }] } })).status, 400);
});
