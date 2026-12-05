// The console's own name and icon (the icon on the browser tab, on a phone's home screen when installed, and on the sign-in page).
// Change them in the console (sidebar → Name & icon). Apps have their own icons too (see apps.js).
const { getStore, now } = require('./store');
const { bad } = require('./errors');

const NS = '_system:settings';
const DEFAULT = { name: 'MasterAPI', icon: null };
let cache = null;

/** A small image sent as a data: URL. SVG is not accepted: it can carry scripts. */
function checkImage(v, maxKB, what) {
  const m = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(String(v));
  if (!m) throw bad(`${what} must be a PNG, JPEG, WebP or GIF image`);
  const bytes = Math.floor(m[2].length * 0.75);
  if (bytes > maxKB * 1024) throw bad(`${what} is too large (max ${maxKB} KB). Use a smaller picture, e.g. 256×256.`);
  return v;
}

async function get() {
  if (cache) return cache;
  const d = await getStore().findOne(NS, { id: 'branding' }).catch(() => null);
  return (cache = { name: d?.name || DEFAULT.name, icon: d?.icon || null, updatedAt: d?.updatedAt || null });
}
async function set(body) {
  const b = body || {};
  const out = {};
  if ('name' in b) {
    const n = String(b.name || '').trim();
    if (n.length > 40) throw bad('name must be 40 characters or fewer');
    out.name = n || DEFAULT.name;
  }
  if ('icon' in b) out.icon = b.icon ? checkImage(b.icon, 300, 'icon') : null;
  const store = getStore();
  const t = now();
  if (!(await store.update(NS, { id: 'branding' }, { ...out, updatedAt: t }))) await store.insert(NS, [{ id: 'branding', ...DEFAULT, ...out, createdAt: t, updatedAt: t }]);
  cache = null;
  return get();
}
const clearCache = () => { cache = null; };

module.exports = { get, set, checkImage, clearCache };
