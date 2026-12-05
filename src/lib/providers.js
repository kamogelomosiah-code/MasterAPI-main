// Where AI requests go. Every provider speaks the same OpenAI-style chat API, so one request format works for all.
// A model is written "provider:model" (e.g. "groq:llama-3.1-8b-instant"); a plain "owner/model" is Hugging Face.
// Free options: llm7 needs no key at all; Groq, Gemini, OpenRouter and Cerebras have free tiers that need only a free key.
const config = require('../config');
const env = process.env;

const PROVIDERS = {
  hf: { name: 'Hugging Face', url: () => config.hfUrl, key: () => config.hfToken, envKey: 'HF_TOKEN', signup: 'https://huggingface.co/settings/tokens',
    note: 'Since 15 Oct 2026 free Hugging Face accounts have no monthly credits: calls need PRO or bought credits.' },
  // xAI Grok (paid, your own key). When XAI_API_KEY is set, Grok is tried before the free providers.
  xai: { name: 'xAI Grok', url: () => env.XAI_API_URL || 'https://api.x.ai/v1/chat/completions', key: () => env.XAI_API_KEY, envKey: 'XAI_API_KEY', signup: 'https://console.x.ai', preferred: true,
    defaults: [env.XAI_MODEL || 'grok-4.7'] },
  groq: { name: 'Groq', url: () => env.GROQ_API_URL || 'https://api.groq.com/openai/v1/chat/completions', key: () => env.GROQ_API_KEY, envKey: 'GROQ_API_KEY', signup: 'https://console.groq.com/keys', free: true,
    defaults: ['llama-3.1-8b-instant', 'openai/gpt-oss-20b'] },
  gemini: { name: 'Google Gemini', url: () => env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', key: () => env.GEMINI_API_KEY, envKey: 'GEMINI_API_KEY', signup: 'https://aistudio.google.com/apikey', free: true,
    defaults: ['gemini-flash-latest'] },
  openrouter: { name: 'OpenRouter', url: () => env.OPENROUTER_API_URL || 'https://openrouter.ai/api/v1/chat/completions', key: () => env.OPENROUTER_API_KEY, envKey: 'OPENROUTER_API_KEY', signup: 'https://openrouter.ai/keys', free: true,
    defaults: ['meta-llama/llama-3.3-70b-instruct:free'] },
  cerebras: { name: 'Cerebras', url: () => env.CEREBRAS_API_URL || 'https://api.cerebras.ai/v1/chat/completions', key: () => env.CEREBRAS_API_KEY, envKey: 'CEREBRAS_API_KEY', signup: 'https://cloud.cerebras.ai', free: true,
    defaults: ['llama3.1-8b'] },
  ollama: { name: 'Ollama (your own computer or server)', url: () => String(env.OLLAMA_URL || '').replace(/\/+$/, '') + '/v1/chat/completions', key: () => (env.OLLAMA_URL ? 'ollama' : ''), envKey: 'OLLAMA_URL', signup: 'https://ollama.com/download', free: true,
    defaults: [env.OLLAMA_MODEL || 'llama3.2'] },
  // Free with no key and no account (about 30 requests a minute). Messages go to llm7.io, a third party: turn it off with FREE_AI=off.
  llm7: { name: 'LLM7 (free, no key)', url: () => env.LLM7_API_URL || 'https://api.llm7.io/v1/chat/completions', key: () => (keylessOn() ? env.LLM7_API_KEY || 'unused' : ''), envKey: 'FREE_AI', signup: 'https://llm7.io', free: true, keyless: true,
    defaults: ['default', 'fast'] },
};
const keylessOn = () => !/^(off|false|0|no)$/i.test(String(env.FREE_AI || 'on'));
const PREFIX = new RegExp(`^(${Object.keys(PROVIDERS).join('|')}):(.+)$`);

/** "groq:llama-3.1-8b-instant" → { provider: 'groq', id: 'llama-3.1-8b-instant' }. Anything else is a Hugging Face model id. */
function parse(model) {
  const m = PREFIX.exec(String(model));
  return m ? { provider: m[1], id: m[2] } : { provider: 'hf', id: String(model) };
}
const ready = (provider) => Boolean(PROVIDERS[provider]?.key());
/** URL and headers for one model. */
function endpoint(model) {
  const { provider, id } = parse(model);
  const p = PROVIDERS[provider];
  const headers = { authorization: `Bearer ${p.key()}`, 'content-type': 'application/json' };
  if (provider === 'openrouter') headers['x-title'] = 'MasterAPI';
  return { provider, id, name: p.name, url: p.url(), headers };
}
/** The models of every provider that is set up, best first: your preferred paid provider (Grok), then the free ones. */
function freeDefaults() {
  const out = [];
  for (const [id, p] of Object.entries(PROVIDERS)) if (p.preferred && ready(id)) out.push(...p.defaults.map((m) => `${id}:${m}`));
  for (const [id, p] of Object.entries(PROVIDERS)) if (p.free && !p.keyless && ready(id)) out.push(...p.defaults.map((m) => `${id}:${m}`));
  if (ready('llm7')) out.push(...PROVIDERS.llm7.defaults.map((m) => `llm7:${m}`));
  return out;
}
/** For the console: each provider, whether it is set up, and how to set it up. */
const status = () => Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.name, ready: ready(id), free: Boolean(p.free), keyless: Boolean(p.keyless), env: p.envKey, signup: p.signup, example: id === 'hf' ? 'Qwen/Qwen3-4B-Instruct-2507' : `${id}:${(p.defaults || [])[0]}`, ...(p.note ? { note: p.note } : {}) }));

module.exports = { PROVIDERS, parse, ready, endpoint, freeDefaults, status, keylessOn };
