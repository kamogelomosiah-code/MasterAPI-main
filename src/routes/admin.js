// Admin: manage the apps that may use this API. Protected by MASTER_KEY.
const router = require('express').Router();
const { ah } = require('../lib/errors');
const { requireAdmin } = require('../lib/middleware');
const apps = require('../lib/apps');
const { getStore } = require('../lib/store');

router.use(requireAdmin);

/** Sends one tiny chat through Hugging Face, so you know AI really works (and why not, if it doesn't). */
router.post('/ai/test', ah(async (req, res) => {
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
router.put('/ai/models', ah(async (req, res) => {
  const ai = require('../lib/ai');
  res.json({ models: await ai.saveModels((req.body || {}).models), serverDefaults: require('../config').aiModels() });
}));

/** The console's name and icon. PUT { name?, icon?: data URL | null }. */
router.get('/branding', ah(async (req, res) => res.json({ data: await require('../lib/branding').get() })));
router.put('/branding', ah(async (req, res) => res.json({ data: await require('../lib/branding').set(req.body) })));

router.get('/apps', ah(async (req, res) => res.json({ data: await apps.listApps() })));
router.post('/apps', ah(async (req, res) => {
  const { app, apiKey } = await apps.createApp(req.body || {});
  res.status(201).json({ data: app, apiKey, note: 'Save this API key now — it is not shown again.' });
}));
router.get('/apps/:id', ah(async (req, res) => {
  const app = await apps.getApp(req.params.id);
  const store = getStore();
  const collections = (await store.namespaces(`app:${app.id}:`)).map((ns) => ns.split(':')[2]).filter((c) => !c.startsWith('_'));
  const usage = await store.find('_system:usage', { appId: app.id }, { sort: [['day', -1]], limit: 30 });
  res.json({ data: { ...apps.view(app), webhookSecret: app.webhookSecret, collections, usage: usage.map((u) => ({ day: u.day, requests: u.requests, aiChats: u.aiChats || 0 })) } });
}));
router.patch('/apps/:id', ah(async (req, res) => res.json({ data: await apps.updateApp(req.params.id, req.body || {}) })));
router.post('/apps/:id/rotate-key', ah(async (req, res) => {
  const { app, apiKey } = await apps.rotateKey(req.params.id);
  res.json({ data: app, apiKey, note: 'The old key stops working immediately.' });
}));
router.delete('/apps/:id', ah(async (req, res) => {
  await apps.deleteApp(req.params.id, { purge: req.query.purge === 'true' });
  res.json({ deleted: true });
}));

module.exports = router;
