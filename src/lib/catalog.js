// The services an app can use. Each app turns them on or off (console → Apps → Details, or PATCH /api/admin/apps/:id { services }).
// An app with no `services` list has every service on, so apps created before this existed keep working.
const config = require('../config');

const starts = (...prefixes) => (p) => prefixes.some((x) => p === x || p.startsWith(x + '/'));

const ALL_SERVICES = [
  { id: 'data', name: 'Data', description: 'Save, search and edit documents in any collection. Sends webhooks.', routes: ['/data'], match: starts('/data') },
  { id: 'accounts', name: 'User accounts', description: 'Sign-up, log-in and profiles for the people using the app.', routes: ['/auth'], match: starts('/auth') },
  { id: 'settings', name: 'Settings & counters', description: 'Key-value settings, feature flags and counters.', routes: ['/kv', '/counters'], match: starts('/kv', '/counters') },
  { id: 'files', name: 'Files', description: 'Upload, download and organise any file in folders.', routes: ['/files'], match: starts('/files') },
  { id: 'docs', name: 'Documents', description: 'Read PDF and Word files and pull out fields (CV, bank statement, receipt).', routes: ['/docs', '/ai/extract'], match: starts('/docs', '/ai/extract') },
  { id: 'ai', name: 'AI chat & writing', description: 'Chat, write, summarise, analyse, and make Word or PowerPoint files.', routes: ['/ai'], match: starts('/ai'), needs: 'ai' },
  { id: 'mail', name: 'Email', description: 'Send emails through EmailJS or your Gmail (welcome mails, receipts, alerts), and contact-form messages that are saved and emailed to you.', routes: ['/mail'], match: starts('/mail'), needs: 'mail' },
  { id: 'web', name: 'Web reader & scraper', description: 'Read a web page, JSON or PDF from a link, or scrape it: pick out text, links, prices and tables with CSS selectors.', routes: ['/web'], match: starts('/web') },
  { id: 'weather', name: 'Weather', description: 'Current weather and a 7-day forecast for any city or coordinates.', routes: ['/weather'], match: starts('/weather') },
  { id: 'currency', name: 'Currency exchange', description: 'Daily exchange rates and conversions for 30+ currencies (ZAR, USD, EUR…).', routes: ['/currency'], match: starts('/currency') },
  { id: 'geo', name: 'Places & IP lookup', description: 'Find a place’s coordinates, or the country and city of an IP address.', routes: ['/geo'], match: starts('/geo') },
  { id: 'links', name: 'Short links', description: 'Make short links (your-api/s/abc) that redirect anywhere, and count the clicks.', routes: ['/links'], match: starts('/links') },
  { id: 'utils', name: 'Utilities', description: 'Check emails, phones, SA ID and card numbers; slugs, word counts, case; CSV ↔ JSON, units; time zones, public holidays, VAT, money format.', routes: ['/utils'], match: starts('/utils') },
  { id: 'functions', name: 'Custom functions', description: 'Call functions the server owner wrote in the console: POST /fn/<name>.', routes: ['/fn'], match: starts('/fn') },
  { id: 'crypto', name: 'Encryption & hashing', description: 'Encrypt and decrypt text or JSON, hash, sign (HMAC), hash and check passwords, random secrets.', routes: ['/crypto'], match: starts('/crypto') },
  { id: 'ids', name: 'IDs & QR codes', description: 'UUIDs, short readable IDs, numbered sequences (INV-0001) and QR code images.', routes: ['/ids', '/qr'], match: starts('/ids', '/qr') },
  { id: 'otp', name: 'One-time codes', description: '6-digit codes to confirm an email or phone (sign-up, password reset). Emailed for you, or returned to send by SMS.', routes: ['/otp'], match: starts('/otp') },
  { id: 'agent', name: 'Automation agent', description: 'Give a goal; it reads the web and files and reports back. Save goals to run again.', routes: ['/agent', '/automations'], match: starts('/agent', '/automations'), needs: 'ai' },
];
// Only the services this server offers (MASTERAPI_SERVICES, default: data, ai, mail).
const offered = config.services.includes('all') ? ALL_SERVICES.map((s) => s.id) : config.services;
const SERVICES = ALL_SERVICES.filter((s) => offered.includes(s.id));
const IDS = SERVICES.map((s) => s.id);
/** Paths of services this server does not offer: they answer 404 instead of working. */
const notOffered = (path) => ALL_SERVICES.some((s) => !offered.includes(s.id) && s.match(path));

/** Which service a /api/v1 path belongs to (null for /me and anything not tied to a service). The first match wins, so /ai/extract is Documents. */
const serviceFor = (path) => SERVICES.find((s) => s.match(path)) || null;

/** The services an app has on. */
const enabledFor = (app) => (Array.isArray(app?.services) ? app.services.filter((id) => IDS.includes(id)) : IDS.slice());

/** Whether the server itself is set up for a service (AI needs a model provider, mail needs Gmail or Resend). */
function readiness(s) {
  if (s.needs === 'ai' && !require('./ai').enabled()) return { ready: false, hint: 'Add a free AI key on the server (e.g. GROQ_API_KEY or GEMINI_API_KEY) to use this.' };
  if (s.needs === 'mail' && !require('./mail').enabled()) return { ready: true, hint: 'Contact messages are saved. To send email, add EMAIL_USER + EMAIL_PASS (Gmail App Password) or RESEND_API_KEY on the server.' };
  return { ready: true };
}

const list = () => SERVICES.map(({ match, needs, ...s }) => ({ ...s, ...readiness({ needs }) }));

module.exports = { SERVICES, IDS, ALL_SERVICES, serviceFor, enabledFor, list, notOffered, offered };
