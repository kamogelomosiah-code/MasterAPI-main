// Short links: POST /links { url, slug? } → https://YOUR-API/s/<slug>, with a click count.
//   GET /links  ·  GET /links/:slug  ·  PATCH /links/:slug { url }  ·  DELETE /links/:slug        Public: GET /s/:slug → redirects
const crypto = require('crypto');
const router = require('express').Router();
const { ah, bad, notFound, ApiError } = require('../lib/errors');
const { getStore, now } = require('../lib/store');

const NS = '_system:links';
const SLUG = /^[A-Za-z0-9_-]{3,40}$/;
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const randomSlug = () => Array.from(crypto.randomBytes(7), (b) => ALPHABET[b % ALPHABET.length]).join('');
const base = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const view = (req, l) => ({ slug: l.id, url: l.url, shortUrl: `${base(req)}/s/${l.id}`, clicks: l.clicks || 0, lastClickAt: l.lastClickAt || null, createdAt: l.createdAt });
function checkTarget(u) {
  let x;
  try { x = new URL(String(u || '')); } catch { throw bad('url must be a full link, e.g. https://example.com/page'); }
  if (!/^https?:$/.test(x.protocol)) throw bad('Only http and https links can be shortened');
  if (x.toString().length > 2000) throw bad('That link is too long (max 2000 characters)');
  return x.toString();
}
async function mine(req) {
  const l = await getStore().findOne(NS, { id: String(req.params.slug) });
  if (!l || l.appId !== req.client.id) throw notFound('Short link not found');
  return l;
}

router.get('/links', ah(async (req, res) => {
  const rows = await getStore().find(NS, { appId: req.client.id }, { sort: [['createdAt', -1]], limit: Math.min(500, Number(req.query.limit) || 100) });
  res.json({ data: rows.map((l) => view(req, l)) });
}));
router.post('/links', ah(async (req, res) => {
  const b = req.body || {};
  const url = checkTarget(b.url);
  const store = getStore();
  if ((await store.count(NS, { appId: req.client.id })) >= (Number(process.env.LINKS_MAX) || 5000)) throw bad('This app has too many short links. Delete some first.');
  let slug = b.slug ? String(b.slug).trim() : '';
  if (slug) {
    if (!SLUG.test(slug)) throw bad('slug can use letters, numbers, - and _ (3 to 40 characters)');
    if (await store.findOne(NS, { id: slug })) throw new ApiError(409, `The short name “${slug}” is taken. Choose another.`);
  } else {
    do slug = randomSlug(); while (await store.findOne(NS, { id: slug }));
  }
  const l = { id: slug, appId: req.client.id, url, clicks: 0, createdAt: now(), updatedAt: now() };
  await store.insert(NS, [l]);
  res.status(201).json({ data: view(req, l) });
}));
router.get('/links/:slug', ah(async (req, res) => res.json({ data: view(req, await mine(req)) })));
router.patch('/links/:slug', ah(async (req, res) => {
  await mine(req);
  const l = await getStore().update(NS, { id: req.params.slug }, { url: checkTarget((req.body || {}).url), updatedAt: now() });
  res.json({ data: view(req, l) });
}));
router.delete('/links/:slug', ah(async (req, res) => {
  await mine(req);
  await getStore().delete(NS, { id: req.params.slug });
  res.json({ deleted: true });
}));

/** GET /s/:slug — public redirect. */
const redirect = ah(async (req, res) => {
  const slug = String(req.params.slug);
  const l = SLUG.test(slug) && (await getStore().findOne(NS, { id: slug }));
  if (!l) return res.status(404).type('text/plain').send('This short link does not exist.');
  getStore().update(NS, { id: slug }, { clicks: (l.clicks || 0) + 1, lastClickAt: now() }).catch(() => {});
  res.set('Cache-Control', 'no-store').redirect(302, l.url);
});

module.exports = { router, redirect };
