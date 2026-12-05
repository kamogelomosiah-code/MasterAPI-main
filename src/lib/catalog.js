// The services an app can use. Each app turns them on or off (console → Apps → Details, or PATCH /api/admin/apps/:id { services }).
// An app with no `services` list has every service on, so apps created before this existed keep working.
const config = require('../config');

const starts = (...prefixes) => (p) => prefixes.some((x) => p === x || p.startsWith(x + '/'));

const SERVICES = [
  { id: 'data', name: 'Data', description: 'Save, search and edit documents in any collection. Sends webhooks.', routes: ['/data'], match: starts('/data') },
  { id: 'accounts', name: 'User accounts', description: 'Sign-up, log-in and profiles for the people using the app.', routes: ['/auth'], match: starts('/auth') },
  { id: 'settings', name: 'Settings & counters', description: 'Key-value settings, feature flags and counters.', routes: ['/kv', '/counters'], match: starts('/kv', '/counters') },
  { id: 'files', name: 'Files', description: 'Upload, download and organise any file in folders.', routes: ['/files'], match: starts('/files') },
  { id: 'docs', name: 'Documents', description: 'Read PDF and Word files and pull out fields (CV, bank statement, receipt).', routes: ['/docs', '/ai/extract'], match: starts('/docs', '/ai/extract') },
  { id: 'ai', name: 'AI chat & writing', description: 'Chat, write, summarise, analyse, and make Word or PowerPoint files.', routes: ['/ai'], match: starts('/ai'), needs: 'ai' },
  { id: 'mail', name: 'Contact mail', description: 'Contact-form messages are saved and emailed to you.', routes: ['/mail'], match: starts('/mail'), needs: 'mail' },
  { id: 'web', name: 'Web reader', description: 'Read a web page, JSON or PDF from a link.', routes: ['/web'], match: starts('/web') },
  { id: 'crypto', name: 'Encryption & hashing', description: 'Encrypt and decrypt text or JSON, hash, sign (HMAC), hash and check passwords, random secrets.', routes: ['/crypto'], match: starts('/crypto') },
  { id: 'ids', name: 'IDs & QR codes', description: 'UUIDs, short readable IDs, numbered sequences (INV-0001) and QR code images.', routes: ['/ids', '/qr'], match: starts('/ids', '/qr') },
  { id: 'otp', name: 'One-time codes', description: '6-digit codes to confirm an email or phone (sign-up, password reset). Emailed for you, or returned to send by SMS.', routes: ['/otp'], match: starts('/otp') },
  { id: 'agent', name: 'Automation agent', description: 'Give a goal; it reads the web and files and reports back. Save goals to run again.', routes: ['/agent', '/automations'], match: starts('/agent', '/automations'), needs: 'ai' },
];
const IDS = SERVICES.map((s) => s.id);

/** Which service a /api/v1 path belongs to (null for /me and anything not tied to a service). The first match wins, so /ai/extract is Documents. */
const serviceFor = (path) => SERVICES.find((s) => s.match(path)) || null;

/** The services an app has on. */
const enabledFor = (app) => (Array.isArray(app?.services) ? app.services.filter((id) => IDS.includes(id)) : IDS.slice());

/** Whether the server itself is set up for a service (AI needs HF_TOKEN, mail needs RESEND_API_KEY). */
function readiness(s) {
  if (s.needs === 'ai' && !config.hfToken) return { ready: false, hint: 'Set HF_TOKEN on the server to use this.' };
  if (s.needs === 'mail' && !config.resendKey) return { ready: true, hint: 'Messages are saved. They are also emailed once RESEND_API_KEY is set on the server.' };
  return { ready: true };
}

const list = () => SERVICES.map(({ match, needs, ...s }) => ({ ...s, ...readiness({ needs }) }));

module.exports = { SERVICES, IDS, serviceFor, enabledFor, list };
