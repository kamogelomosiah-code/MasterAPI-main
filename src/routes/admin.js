// The console's API: manage apps and their keys.
// The server owner (MASTER_KEY) sees every app; a signed-in account (X-Account-Token) sees and changes only its own apps.
const router = require('express').Router();
const { ah, bad, notFound } = require('../lib/errors');
const { requireConsole, adminOnly } = require('../lib/middleware');
const apps = require('../lib/apps');
const accounts = require('../lib/accounts');
const { getStore } = require('../lib/store');

router.use(requireConsole);

/** Who is signed in: { role: 'admin' } or { role: 'account', account }. */
router.get('/whoami', (req, res) => res.json(req.admin ? { role: 'admin' } : { role: 'account', account: req.account }));

/** An app the caller may manage (404 for someone else's app, so ids can't be probed). */
async function ownApp(req, id) {
  const a = await apps.getApp(id);
  if (!req.admin && a.ownerId !== req.account.id) throw notFound('App not found');
  return a;
}

/** Sends one tiny chat through Hugging Face, so you know AI really works (and why not, if it doesn't). */
router.post('/ai/test', adminOnly, ah(async (req, res) => {
  const ai = require('../lib/ai');
  if (!ai.enabled()) return res.json({ ok: false, error: 'HF_TOKEN is not set on this server.', hint: 'Render → your service → Environment → add HF_TOKEN → Save, rebuild and deploy.' });
  // { all: true }: try every model on its own, at the same time, and report each one.
  if ((req.body || {}).all) {
    const results = await Promise.all(ai.models().map(async (model) => {
      const t = Date.now();
      try {
        const r = await ai.chat({ messages: [{ role: 'user', content: 'Reply with one short friendly sentence saying you are ready.' }], models: [model], maxTokens: 60, temperature: 0.3 });
        return { model, ok: true, reply: r.reply, ms: Date.now() - t };
      } catch (e) {
        return { model, ok: false, error: e.details?.attempts?.[0]?.error || e.message, ms: Date.now() - t };
      }
    }));
    return res.json({ ok: results.some((r) => r.ok), results });
  }
  const t0 = Date.now();
  try {
    const r = await ai.chat({ messages: [{ role: 'user', content: 'Reply with one short friendly sentence saying you are ready.' }], models: ai.models(), maxTokens: 60, temperature: 0.3 });
    res.json({ ok: true, model: r.model, reply: r.reply, ms: Date.now() - t0, ...(r.skipped ? { skipped: r.skipped } : {}) });
  } catch (e) {
    res.json({ ok: false, error: e.message, attempts: e.details?.attempts, hint: e.details?.hfStatus ? 'Fix the token on huggingface.co, update HF_TOKEN in Render, then redeploy.' : 'Hugging Face may be busy. Try again in a minute.' });
  }
}));

/** Every service an app can use, and whether this server is set up for it. */
router.get('/services', (req, res) => res.json({ data: require('../lib/catalog').list() }));

/** The AI models in use, in order (the first is the default). PUT { models: [...] } changes them without a redeploy; [] goes back to the server's defaults. */
router.get('/ai/models', ah(async (req, res) => {
  const ai = require('../lib/ai');
  await ai.loadSettings();
  res.json({ models: ai.models(), source: ai.modelSource(), serverDefaults: require('../config').aiModels(), providers: require('../lib/providers').status(), webFallback: require('../lib/webanswer').enabled(), configured: ai.enabled() });
}));
router.put('/ai/models', adminOnly, ah(async (req, res) => {
  const ai = require('../lib/ai');
  res.json({ models: await ai.saveModels((req.body || {}).models), serverDefaults: require('../config').aiModels() });
}));

/** OpenRouter's free models, so the console can offer them as a list to pick from. */
router.get('/ai/openrouter-models', ah(async (req, res) => {
  try { res.json({ data: await require('../lib/providers').openrouterFree(), ready: require('../lib/providers').ready('openrouter') }); }
  catch (e) { res.status(502).json({ error: `Could not load OpenRouter's model list (${e.message}). Type a model id instead, e.g. openrouter:openrouter/free.` }); }
}));

/** Email: which ways of sending are set up, the Gmail script to deploy, and a test send (owner only). */
router.get('/mail', (req, res) => { const mail = require('../lib/mail'); res.json({ providers: mail.status(), from: req.admin ? mail.fromAddress() : undefined, script: req.admin ? mail.SCRIPT : undefined }); });
router.post('/mail/test', adminOnly, ah(async (req, res) => {
  const to = String((req.body || {}).to || process.env.EMAIL_USER || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad('Say where to send the test: { "to": "you@example.com" }');
  try { const r = await require('../lib/mail').send({ to, subject: 'MasterAPI test email', text: 'It works! Your API can send email.', html: '<p>It works! Your API can send email.</p>' }); res.json({ ok: true, to, via: r.provider }); }
  catch (e) { res.json({ ok: false, error: e.message }); }
}));

/** The console's name and icon. PUT { name?, icon?: data URL | null }. */
router.get('/branding', ah(async (req, res) => res.json({ data: await require('../lib/branding').get() })));
router.put('/branding', adminOnly, ah(async (req, res) => res.json({ data: await require('../lib/branding').set(req.body) })));

router.get('/apps', ah(async (req, res) => res.json({ data: await apps.listApps(req.admin ? {} : { ownerId: req.account.id }) })));
router.post('/apps', ah(async (req, res) => {
  if (!req.admin && (await apps.listApps({ ownerId: req.account.id })).length >= accounts.maxApps()) throw bad(`You can have up to ${accounts.maxApps()} apps. Delete one first.`);
  const { app, apiKey } = await apps.createApp(req.body || {}, { ownerId: req.admin ? undefined : req.account.id });
  res.status(201).json({ data: app, apiKey, note: 'Save this API key now — it is not shown again.' });
}));
router.get('/apps/:id', ah(async (req, res) => {
  const app = await ownApp(req, req.params.id);
  const store = getStore();
  const collections = (await store.namespaces(`app:${app.id}:`)).map((ns) => ns.split(':')[2]).filter((c) => !c.startsWith('_'));
  const usage = await store.find('_system:usage', { appId: app.id }, { sort: [['day', -1]], limit: 30 });
  res.json({ data: { ...apps.view(app), webhookSecret: app.webhookSecret, collections, usage: usage.map((u) => ({ day: u.day, requests: u.requests, aiChats: u.aiChats || 0 })) } });
}));
router.patch('/apps/:id', ah(async (req, res) => {
  await ownApp(req, req.params.id);
  res.json({ data: await apps.updateApp(req.params.id, req.body || {}, { admin: Boolean(req.admin) }) });
}));
router.post('/apps/:id/rotate-key', ah(async (req, res) => {
  await ownApp(req, req.params.id);
  const { app, apiKey } = await apps.rotateKey(req.params.id);
  res.json({ data: app, apiKey, note: 'The old key stops working immediately.' });
}));
router.delete('/apps/:id', ah(async (req, res) => {
  await ownApp(req, req.params.id);
  await apps.deleteApp(req.params.id, { purge: req.query.purge === 'true' });
  res.json({ deleted: true });
}));

// Custom functions: the owner writes them; every app can call them (POST /api/v1/fn/:name). Accounts can see the list.
const functions = require('../lib/functions');
router.get('/functions', ah(async (req, res) => res.json({ data: await functions.list(Boolean(req.admin)), example: req.admin ? functions.EXAMPLE : undefined })));
router.put('/functions/:name', adminOnly, ah(async (req, res) => res.json({ data: await functions.save({ ...(req.body || {}), name: req.params.name }) })));
router.delete('/functions/:name', adminOnly, ah(async (req, res) => { await functions.remove(req.params.name); res.json({ deleted: true }); }));
/** Try a function as one of your apps: { appId, input, code? } (code: try unsaved code). */
router.post('/functions/:name/test', ah(async (req, res) => {
  const b = req.body || {};
  if (b.code !== undefined && !req.admin) throw require('../lib/errors').forbidden('Only the server owner can run unsaved code');
  const app = await ownApp(req, String(b.appId || ''));
  try { res.json({ ok: true, ...(await functions.run(req.params.name, b.input || {}, app, b.code !== undefined ? { code: String(b.code) } : {})) }); }
  catch (e) { if (e.status === 422) return res.json({ ok: false, error: e.message, logs: e.details?.logs || [], ms: e.details?.ms }); throw e; }
}));

// Server owner only: the accounts that signed up, and turning one off.
router.get('/accounts', adminOnly, ah(async (req, res) => {
  const all = await apps.listApps();
  res.json({ data: (await accounts.list()).map((a) => ({ ...a, apps: all.filter((x) => x.ownerId === a.id).length })), signups: accounts.signupsOpen() });
}));
router.patch('/accounts/:id', adminOnly, ah(async (req, res) => res.json({ data: await accounts.setDisabled(req.params.id, (req.body || {}).disabled) })));

module.exports = router;
