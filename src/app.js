// Builds the Express app (no listening here, so tests can use it directly).
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const config = require('./config');
const { requireApp, requireService } = require('./lib/middleware');
const { ApiError } = require('./lib/errors');
const { getStore } = require('./lib/store');
const apps = require('./lib/apps');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    next();
  });
  // Smaller responses on slow phone networks. AI streams (Server-Sent Events) are never buffered.
  app.use(compression({
    threshold: 1024,
    filter: (req, res) => !/event-stream/.test(String(res.getHeader('Content-Type') || '')) && !(req.body && req.body.stream === true) && compression.filter(req, res),
  }));
  app.use(cors({
    origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key', 'X-User-Token', 'X-Master-Key', 'X-Account-Token', 'X-App-Id', 'X-Filename', 'If-Match', 'If-None-Match'],
    exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'Retry-After', 'ETag', 'Content-Disposition'],
    // Browsers remember the preflight for a day, so each call from a phone is one round trip, not two.
    maxAge: 86400,
  }));
  app.use(express.json({ limit: '5mb' }));
  // HTML forms and the simplest clients work too: form fields, or JSON sent as text/plain (no CORS preflight).
  // (Not for uploads: files and documents read the raw bytes themselves.)
  const isUpload = (req) => /^\/(api\/)?v1\/(files|docs)(\/|$)/.test(req.path);
  const forms = express.urlencoded({ extended: true, limit: '5mb' });
  const text = express.text({ type: 'text/plain', limit: '5mb' });
  app.use((req, res, next) => (isUpload(req) ? next() : forms(req, res, (e) => (e ? next(e) : text(req, res, next)))));
  app.use((req, res, next) => {
    if (isUpload(req)) return next();
    if (typeof req.body === 'string') {
      const t = req.body.trim();
      if (!t) req.body = {};
      else if (/^[[{]/.test(t)) { try { req.body = JSON.parse(t); } catch (e) { return res.status(400).json({ error: 'Request body is not valid JSON' }); } }
    }
    next();
  });

  // Public
  app.get('/api/health', async (req, res) => {
    const ai = require('./lib/ai'), mail = require('./lib/mail');
    const info = {
      version: config.version,
      storage: getStore().kind,
      persistent: getStore().kind === 'mongodb',
      services: { ai: { configured: ai.enabled(), models: ai.enabled() ? ai.models() : [] }, mail: { configured: mail.enabled() }, docs: { pdf: true, docx: true, extract: Object.keys(require('./lib/schemas').SCHEMAS) }, files: { maxMB: config.fileMaxBytes / 1048576, quotaMB: config.fileQuotaBytes / 1048576 }, agent: { enabled: ai.enabled() } },
      // What is configured (yes/no only, never the values): the setup guide reads this.
      setup: {
        masterKey: Boolean(config.masterKey),
        signups: require('./lib/accounts').signupsOpen(),
        tokenSecret: Boolean(config.tokenSecret) && config.tokenSecret !== config.masterKey,
        mongoUri: Boolean(config.mongoUri),
        database: getStore().kind === 'mongodb' ? config.mongoDb : null,
        hfToken: Boolean(config.hfToken),
        mail: require('./lib/mail').enabled(),
        corsOpen: config.corsOrigins.includes('*'),
        production: config.nodeEnv === 'production',
      },
      warnings: config.warnings,
      uptime: Math.round(process.uptime()),
      time: new Date().toISOString(),
    };
    try {
      await getStore().ping();
      res.json({ status: 'ok', ...info });
    } catch (e) {
      res.status(503).json({ status: 'error', ...info, error: 'Database unreachable' });
    }
  });
  app.get('/api', (req, res) => res.json(require('./docs')));
  // Lists for the docs page (no key needed): the services and the utilities.
  app.get('/api/catalog', (req, res) => res.json({ services: require('./lib/catalog').list(), utils: require('./routes/utils').catalog() }));
  app.get('/api/docs', (req, res) => res.json(require('./docs')));

  // Console accounts (sign up / sign in), and the console's API (apps and keys: own apps for accounts, all for the master key)
  app.use('/api/account', require('./routes/account'));
  app.use('/api/admin', require('./routes/admin'));
  // Short links made with the links service: anyone can open them.
  app.get('/s/:slug', require('./routes/links').redirect);

  // App (API key) routes — versioned under /api/v1
  const v1 = express.Router();
  v1.use(requireApp, requireService());
  // Services this server does not offer (see MASTERAPI_SERVICES) are not there at all.
  v1.use((req, res, next) => {
    if (require('./lib/catalog').notOffered(req.path)) return next(new ApiError(404, `This service is not offered on this server. Offered: ${require('./lib/catalog').offered.join(', ')}.`));
    next();
  });
  v1.get('/me', (req, res) => res.json({ data: apps.view(req.client) }));
  v1.use('/data', require('./routes/data'));
  v1.use('/auth', require('./routes/users'));
  v1.use('/', require('./routes/services'));
  v1.use('/', require('./routes/ai'));
  v1.use('/', require('./routes/mail'));
  v1.use('/', require('./routes/docs'));
  v1.use('/', require('./routes/files'));
  v1.use('/', require('./routes/assist'));
  v1.use('/', require('./routes/agent'));
  v1.use('/', require('./routes/tools'));
  v1.use('/', require('./routes/utilities'));
  v1.use('/', require('./routes/links').router);
  v1.use('/', require('./routes/utils'));
  v1.use('/', require('./routes/fn'));
  app.use('/api/v1', v1);
  app.use('/v1', v1); // short form: https://YOUR-API/v1/data/todos
  // Old paths keep working for existing clients.
  app.use('/api/data', requireApp, requireService('data'), require('./routes/data'));

  // The client library as an ES module: import MasterAPI from 'https://YOUR-API/sdk.mjs'
  app.get('/sdk.mjs', (req, res) => {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'sdk.js'), 'utf8');
    res.set({ 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' });
    const url = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.send(`${src}\nconst MasterAPI = globalThis.MasterAPI;\nMasterAPI.defaults.url = MasterAPI.defaults.url || ${JSON.stringify(url)};\nexport default MasterAPI;\nexport const connect = MasterAPI.connect;\n`);
  });
  // The easiest way in: <script src="https://YOUR-API/sdk.js?key=mk_live_…"></script> and `api` is ready on the page (window.api).
  app.get('/sdk.js', (req, res, next) => {
    res.set({ 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=300' });
    const key = String(req.query.key || '');
    if (!key) return next();
    if (!/^mk_live_[a-f0-9]{48}$/.test(key)) return res.status(400).type('text/javascript').send('console.error("MasterAPI: the key in sdk.js?key= is not a valid app key (it starts with mk_live_).");');
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'sdk.js'), 'utf8');
    const url = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.type('text/javascript; charset=utf-8').send(`${src}\nwindow.api = MasterAPI.connect(${JSON.stringify({ url, key })});\n`);
  });
  // The console's icon and install manifest (change them in the console: sidebar → Name & icon).
  app.get('/icon', async (req, res, next) => {
    try {
      const b = await require('./lib/branding').get();
      res.set('Cache-Control', 'public, max-age=300');
      if (!b.icon) return res.sendFile(path.join(__dirname, '..', 'public', 'icon.svg'));
      const [, type, data] = /^data:([^;]+);base64,(.*)$/.exec(b.icon);
      res.type(type).send(Buffer.from(data, 'base64'));
    } catch (e) { next(e); }
  });
  app.get('/api/branding', async (req, res) => {
    const b = await require('./lib/branding').get().catch(() => ({ name: 'MasterAPI' }));
    res.json({ name: b.name, icon: '/icon' + (b.updatedAt ? '?v=' + Date.parse(b.updatedAt) : '') });
  });
  app.get('/manifest.webmanifest', async (req, res) => {
    const b = await require('./lib/branding').get().catch(() => ({ name: 'MasterAPI' }));
    const v = b.updatedAt ? '?v=' + Date.parse(b.updatedAt) : '';
    const icons = b.icon ? [{ src: '/icon' + v, sizes: 'any', type: /^data:([^;]+)/.exec(b.icon)[1] }]
      : [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }, { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }];
    res.type('application/manifest+json').send(JSON.stringify({ name: b.name + ' Console', short_name: b.name, start_url: '/', display: 'standalone', background_color: '#0f1115', theme_color: '#f59e0b', icons }));
  });

  // Easy-to-read guide: connect an app, save and read any kind of data, every service with examples.
  app.get('/docs', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'docs.html')));

  // Step-by-step setup: MongoDB → Render → Hugging Face → connect your first app.
  app.get('/setup', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'setup.html')));

  // One-page tester: check the API, save data, try services, copy code for your app.
  app.get('/try', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'try.html')));

  // Landing page / docs UI
  app.use(express.static(path.join(__dirname, '..', 'public'), {
    setHeaders: (res, file) => res.set('Cache-Control', /\.(png|svg|ico)$/.test(file) ? 'public, max-age=86400' : 'public, max-age=0, must-revalidate'),
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.originalUrl}`, docs: '/api/docs' }));

  // Errors: always JSON, no stack traces to clients.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large (JSON up to 5 MB, files up to 10 MB)' });
    if (err instanceof ApiError) return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}

module.exports = { createApp };
