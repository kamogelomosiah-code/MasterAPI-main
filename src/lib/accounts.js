// Console accounts: anyone can sign up, create their own apps, get API keys and use every service.
// The server owner still signs in with MASTER_KEY (hidden "Admin" link on the sign-in page) and sees every app.
const crypto = require('crypto');
const config = require('../config');
const { getStore, newId, now } = require('./store');
const { hashPassword, verifyPassword, safeEqual } = require('./security');
const { bad, unauthorized, forbidden, ApiError } = require('./errors');
const { limiter } = require('./limits');

const NS = '_system:accounts';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const view = ({ passwordHash, ...a }) => a;
const signupsOpen = () => !/^(off|false|0|no)$/i.test(process.env.SIGNUPS || '');
const maxApps = () => Number(process.env.ACCOUNT_MAX_APPS) || 10;

// Console tokens are signed with their own derived key, so they can never pass as an app user's token (or the other way round).
const key = () => crypto.createHmac('sha256', config.tokenSecret).update('masterapi:console').digest();
function sign(a) {
  const body = Buffer.from(JSON.stringify({ sub: a.id, email: a.email, exp: Date.now() + 30 * 24 * 3600e3 })).toString('base64url');
  return `ca.${body}.${crypto.createHmac('sha256', key()).update(body).digest('base64url')}`;
}
function verify(token) {
  const [p, body, sig] = String(token || '').split('.');
  if (p !== 'ca' || !body || !sig) return null;
  if (!safeEqual(sig, crypto.createHmac('sha256', key()).update(body).digest('base64url'))) return null;
  try { const j = JSON.parse(Buffer.from(body, 'base64url').toString()); return j.exp > Date.now() ? j : null; } catch { return null; }
}

function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw bad('Password must be at least 8 characters');
  if (pw.length > 200) throw bad('Password is too long');
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) throw bad('Password needs at least one letter and one number');
}

const signupsPerIp = limiter(Number(process.env.SIGNUPS_PER_HOUR) || 5, 3600e3);
const loginsPerIp = limiter(30, 600e3);
const failsPerEmail = limiter(10, 900e3);

async function signup({ email, password, name } = {}, ip) {
  if (!signupsOpen()) throw forbidden('Sign-ups are closed on this server. Ask the owner for an account.');
  const e = String(email || '').trim().toLowerCase();
  if (!EMAIL.test(e) || e.length > 200) throw bad('Enter a valid email address');
  checkPassword(password);
  if (!signupsPerIp(ip)) throw new ApiError(429, 'Too many sign-ups from this network. Try again later.');
  const store = getStore();
  if (await store.findOne(NS, { email: e })) throw new ApiError(409, 'An account with this email already exists. Sign in instead.');
  const a = { id: newId(), email: e, name: String(name || '').trim().slice(0, 80), passwordHash: hashPassword(password), disabled: false, createdAt: now(), updatedAt: now() };
  await store.insert(NS, [a]);
  return { token: sign(a), account: view(a) };
}

async function login({ email, password } = {}, ip) {
  const e = String(email || '').trim().toLowerCase();
  if (!e || typeof password !== 'string') throw bad('Enter your email and password');
  if (!loginsPerIp(ip)) throw new ApiError(429, 'Too many sign-in attempts. Wait a few minutes.');
  const a = await getStore().findOne(NS, { email: e });
  if (!a || !verifyPassword(password, a.passwordHash)) {
    if (!failsPerEmail(e)) throw new ApiError(429, 'Too many wrong passwords. Wait 15 minutes.');
    throw unauthorized('Wrong email or password');
  }
  if (a.disabled) throw forbidden('This account is disabled');
  return { token: sign(a), account: view(a) };
}

/** The account behind a console token, or null. */
async function fromToken(token) {
  const p = verify(token);
  if (!p) return null;
  const a = await getStore().findOne(NS, { id: p.sub });
  return a && !a.disabled ? view(a) : null;
}

const list = async () => (await getStore().find(NS, {}, { limit: 1000 })).map(view);
async function setDisabled(id, disabled) {
  const a = await getStore().update(NS, { id }, { disabled: Boolean(disabled), updatedAt: now() });
  if (!a) throw new ApiError(404, 'Account not found');
  return view(a);
}
async function changePassword(id, { currentPassword, newPassword } = {}) {
  const a = await getStore().findOne(NS, { id });
  if (!a || !verifyPassword(String(currentPassword || ''), a.passwordHash)) throw unauthorized('Your current password is not right');
  checkPassword(newPassword);
  await getStore().update(NS, { id }, { passwordHash: hashPassword(newPassword), updatedAt: now() });
  return true;
}

module.exports = { signup, login, fromToken, list, setDisabled, changePassword, signupsOpen, maxApps, verify };
