// Calling the server owner's custom functions from an app.
//   GET  /api/v1/fn          → the functions you can call
//   POST /api/v1/fn/:name    { ...input } → { data: <what the function returned>, ms }
const router = require('express').Router();
const { ah, ApiError } = require('../lib/errors');
const { limiter } = require('../lib/limits');
const functions = require('../lib/functions');

const allow = limiter(Number(process.env.FN_PER_MINUTE) || 60, 60000);
router.get('/fn', ah(async (req, res) => res.json({ data: (await functions.list(false)).filter((f) => f.enabled).map(({ name, description }) => ({ name, description, path: `/api/v1/fn/${name}` })) })));
router.post('/fn/:name', ah(async (req, res) => {
  if (!allow(req.client.id)) { res.set('Retry-After', '30'); throw new ApiError(429, 'Too many function calls. Please wait a moment.'); }
  const r = await functions.run(req.params.name, req.body || {}, req.client);
  res.json({ data: r.result, ms: r.ms });
}));
module.exports = router;
