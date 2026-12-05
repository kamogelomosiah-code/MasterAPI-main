// Answers simple questions from the web when no AI model can: DuckDuckGo instant answers, then Wikipedia.
// No key, no cost. Good for "what is…", "who was…", "capital of…"; not for writing or reasoning.
const UA = 'MasterAPI/3 (web answer; +https://github.com)';
const enabled = () => !/^(off|false|0|no)$/i.test(String(process.env.AI_WEB_FALLBACK || 'on'));
const get = async (url) => {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
};
const clip = (s, n = 1200) => (s.length > n ? s.slice(0, s.lastIndexOf(' ', n)) + '…' : s);

/** Turns "What is the capital of France?" into "capital of France". */
function topic(q) {
  return String(q).replace(/[?!.]+$/g, '')
    .replace(/^\s*(please\s+)?(can you\s+)?(tell me|explain|describe|define|who|what|when|where|which|how)\b(\s+(is|are|was|were|does|do|did|many|much|the|a|an))*\s+/i, '')
    .replace(/^(the|a|an)\s+/i, '').trim().slice(0, 200) || String(q).slice(0, 200);
}

async function duckduckgo(q) {
  const j = await get(`${process.env.DDG_API_URL || 'https://api.duckduckgo.com'}/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1&no_redirect=1`);
  const text = j.Answer || j.AbstractText || j.Definition || '';
  if (!String(text).trim()) return null;
  return { reply: clip(String(text)), source: j.AbstractURL || j.DefinitionURL || `https://duckduckgo.com/?q=${encodeURIComponent(q)}`, via: 'DuckDuckGo' };
}
async function wikipedia(q) {
  const s = await get(`${process.env.WIKIPEDIA_URL || 'https://en.wikipedia.org'}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=1&format=json&origin=*`);
  const title = s?.query?.search?.[0]?.title;
  if (!title) return null;
  const p = await get(`${process.env.WIKIPEDIA_URL || 'https://en.wikipedia.org'}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}`);
  if (!p?.extract || p.type === 'disambiguation') return null;
  return { reply: clip(p.extract), source: p.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(title)}`, via: 'Wikipedia' };
}

/** { reply, model: 'web:wikipedia', sources } or null when nothing useful was found. */
async function answer(question) {
  const q = String(question || '').trim();
  if (!q) return null;
  const t = topic(q);
  for (const [fn, arg] of [[duckduckgo, q], [duckduckgo, t], [wikipedia, t]]) {
    try { const r = await fn(arg); if (r) return { reply: r.reply, model: `web:${r.via.toLowerCase()}`, sources: [r.source] }; } catch { /* try the next source */ }
  }
  return null;
}

module.exports = { answer, enabled, topic };
