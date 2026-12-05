// Console accounts: sign up, sign in, and your own details. Apps are managed under /api/admin with the token from here.
const router = require('express').Router();
const { ah, unauthorized } = require('../lib/errors');
const accounts = require('../lib/accounts');

const token = (req) => req.get('x-account-token') || (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
const me = async (req) => {
  const a = await accounts.fromToken(token(req));
  if (!a) throw unauthorized('Sign in first');
  return a;
};

router.get('/', (req, res) => res.json({ signups: accounts.signupsOpen(), maxApps: accounts.maxApps() }));
router.post('/signup', ah(async (req, res) => res.status(201).json(await accounts.signup(req.body, req.ip))));
router.post('/login', ah(async (req, res) => res.json(await accounts.login(req.body, req.ip))));
router.get('/me', ah(async (req, res) => res.json({ account: await me(req) })));
router.post('/me/password', ah(async (req, res) => { await accounts.changePassword((await me(req)).id, req.body); res.json({ changed: true }); }));

module.exports = router;
