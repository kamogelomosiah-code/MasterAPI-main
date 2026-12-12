// All settings come from environment variables (see .env.example).
require('dotenv').config();

const env = process.env;
const config = {
  port: Number(env.PORT) || 3000,
  nodeEnv: env.NODE_ENV || 'development',
  /** Admin key for managing apps. Required in production. */
  masterKey: env.MASTER_KEY || '',
  /** Secret used to sign end-user login tokens. */
  tokenSecret: env.TOKEN_SECRET || env.MASTER_KEY || '',
  tokenTtlHours: Number(env.TOKEN_TTL_HOURS) || 24 * 7,
  mongoUri: env.MONGODB_URI || '',
  mongoDb: env.MONGODB_DB || 'masterapi',
  dataFile: env.DATA_FILE || require('path').join(__dirname, '..', 'data', 'store.json'),
  /** Comma-separated list of allowed browser origins, or * for any. */
  corsOrigins: (env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  defaultRateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE) || 120,
  version: require('../package.json').version,

  // --- AI service (Hugging Face) ---
  hfToken: env.HF_TOKEN || '',
  hfUrl: env.HF_API_URL || 'https://router.huggingface.co/v1/chat/completions',
  /** Models tried in order: HF_MODEL first, then HF_MODELS (comma-separated), then these defaults. */
  // Small, free, good at following instructions and writing JSON (Apache-2.0): Qwen3 4B first, then smaller/larger Qwen and Llama as fallbacks.
  hfModels: [env.HF_MODEL, ...(env.HF_MODELS || '').split(','), 'Qwen/Qwen4-35B-A3B:cheapest', 'Qwen/Qwen3-4B-Instruct-2507', 'Qwen/Qwen2.5-3B-Instruct', 'Qwen/Qwen2.5-7B-Instruct', 'meta-llama/Llama-3.2-3B-Instruct', 'deepseek-ai/DeepSeek-V4-Flash']
    .map((m) => (m || '').trim()).filter((m, i, all) => m && all.indexOf(m) === i),
  /** Every model in use, in order: HF_MODEL / HF_MODELS / AI_MODELS first, then the free providers that are set up, then the Hugging Face defaults (only with HF_TOKEN). */
  aiModels: () => {
    const free = require('./lib/providers').freeDefaults();
    const chosen = [env.HF_MODEL, ...(env.HF_MODELS || '').split(','), ...(env.AI_MODELS || '').split(',')].map((m) => (m || '').trim()).filter(Boolean);
    const hfDefaults = config.hfToken ? config.hfModels.filter((m) => !chosen.includes(m)) : [];
    return [...chosen, ...free, ...hfDefaults].filter((m, i, all) => all.indexOf(m) === i);
  },
  hfTimeoutMs: Number(env.HF_TIMEOUT_MS) || 45000,   // bigger models (DeepSeek, Qwen 35B) can take a while
  /** Total time one chat request may take across all models. */
  aiDeadlineMs: Number(env.AI_DEADLINE_MS) || 90000,
  /** How long one streamed reply may take in total. */
  aiStreamMs: Number(env.AI_STREAM_MS) || 120000,
  aiPerMinute: Number(env.AI_PER_MINUTE) || 20,
  docsPerMinute: Number(env.DOCS_PER_MINUTE) || 20,
  writePerMinute: Number(env.WRITE_PER_MINUTE) || 15,

  /** Server key for the encryption service. Optional: without it a key is made once and kept in the database. */
  encryptionKey: env.ENCRYPTION_KEY || '',

  // --- File storage ---
  fileMaxBytes: Math.round(Number(env.FILE_MAX_MB || 10) * 1024 * 1024),
  fileQuotaBytes: Math.round(Number(env.FILE_QUOTA_MB || 100) * 1024 * 1024),
  fileMaxCount: Number(env.FILE_MAX_COUNT) || 2000,

  // --- Web access and automation agent ---
  webPerMinute: Number(env.WEB_PER_MINUTE) || 30,
  agentPerMinute: Number(env.AGENT_PER_MINUTE) || 6,
  agentDeadlineMs: Number(env.AGENT_DEADLINE_MS) || 85000,

  // --- Mail service: Mailtrap Email Sending API (HTTPS, works on Render's free plan, which blocks SMTP) ---
  mailtrapToken: env.MAILTRAP_API_TOKEN || '',
  mailtrapUrl: env.MAILTRAP_API_URL || 'https://send.api.mailtrap.io/api/send',
  /** Sender. Mailtrap only sends from a domain you have verified in Mailtrap (or its demo domain, which only delivers to your own address). */
  mailtrapFromEmail: env.MAILTRAP_FROM_EMAIL || 'hello@demomailtrap.com',
  mailtrapFromName: env.MAILTRAP_FROM_NAME || env.MAIL_FROM_NAME || 'MasterAPI',
  /** Groups emails in Mailtrap's logs and stats. */
  mailtrapCategory: env.MAILTRAP_CATEGORY || 'MasterAPI',

  // --- Mail service (Resend, over HTTPS: works on Render's free plan, which blocks SMTP) ---
  resendKey: env.RESEND_API_KEY || '',
  resendUrl: env.RESEND_API_URL || 'https://api.resend.com/emails',
  mailFrom: env.MAIL_FROM || 'MasterAPI <onboarding@resend.dev>',
  /** Where contact messages are emailed unless an app has its own contactEmail. */
  mailTo: env.MAIL_TO || '',
  mailPerHour: Number(env.MAIL_PER_HOUR) || 30,
};

// Missing secrets in production: start anyway (so /setup and /api/health can say what is wrong), but keep the console locked.
config.warnings = [];
if (config.nodeEnv === 'production') {
  if (!config.masterKey || config.masterKey.length < 16) {
    config.masterKey = '';
    config.warnings.push('MASTER_KEY is not set (or is shorter than 16 characters), so the console is locked. Add it in Render → your service → Environment, then redeploy.');
  }
  if (!env.TOKEN_SECRET || env.TOKEN_SECRET.length < 16) {
    config.warnings.push('TOKEN_SECRET is not set (16+ characters). User logins in your apps reset whenever the server restarts until you add it in Render → Environment.');
    config.tokenSecret = '';
  }
  for (const w of config.warnings) console.error(`⚠️  ${w}`);
}
// Data in a file disappears when a host like Render restarts. Say so loudly instead of failing quietly.
if (config.nodeEnv === 'production' && !config.mongoUri) {
  config.warnings.push('MONGODB_URI is not set: data is kept in a file and will be LOST when the server restarts.');
  console.error(`⚠️  ${config.warnings[config.warnings.length - 1]}`);
}
if (!config.tokenSecret) {
  config.tokenSecret = require('crypto').randomBytes(32).toString('hex');
  console.warn('⚠️  TOKEN_SECRET not set — using a random one; user logins reset on restart.');
}

module.exports = config;
