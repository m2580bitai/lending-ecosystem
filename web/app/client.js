// One call() for every page. Live pages talk to the server; everywhere else the same engine runs in this browser.
const D = document.documentElement.dataset;
export const DEMO = /[?&]demo\b/.test(location.search);
export const LIVE = !!D.live && !DEMO;      // served by our server
export const SINGLE = !!D.single;            // one-page preview: pages are chosen by #name
const root = new URL('../', import.meta.url).href, APPS = ['crm', 'los', 'lms', 'collections', 'admin', 'apply'];

/** Address of a page inside a module, for example href('los', 'app', 'AP-1001'). */
export const href = (app, view = '', id = '') => { const tail = [view, id].filter(Boolean).join('-'); return SINGLE ? `#${[app, tail].filter(Boolean).join('-')}` : app ? `${root}${app}/${DEMO ? '?demo' : ''}${tail ? '#' + tail : ''}` : `${root}${DEMO ? '?demo' : ''}`; };
export function route() { let s = decodeURIComponent(location.hash.slice(1)), app = null; if (SINGLE) { [app] = s.split('-'); app = APPS.includes(app) ? app : null; s = app ? s.slice(app.length + 1) : ''; } const k = s.indexOf('-'); return { app, view: k < 0 ? s : s.slice(0, k), id: k < 0 ? '' : s.slice(k + 1) }; }
export const local = { get: k => { try { return localStorage.getItem('vp-' + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem('vp-' + k, v); } catch { /* storage is optional */ } } };

// ---- sandbox sign-in: one per module, so each behaves as its own product ----
export const DEMO_LOGIN = { id: '1234', password: '1234' };
let current = null; const memory = {}; export const setApp = a => { current = a; };
const isIn = {}; export const signedIn = app => LIVE || isIn[app] === true || (isIn[app] !== false && local.get(`in-${app}`) === '1');
export const signIn = (app, id, password) => { const ok = id === DEMO_LOGIN.id && password === DEMO_LOGIN.password; if (ok) { isIn[app] = true; local.set(`in-${app}`, '1'); } return ok; };
export const signOut = app => { isIn[app] = false; local.set(`in-${app}`, '0'); };
/** The sample person you are working as, remembered separately for each module. */
export const setUser = id => { memory[current] = id; local.set(`user-${current}`, id); };
const userId = () => memory[current] || local.get(`user-${current}`);

// ---- live ----
async function post(path, body) {
  let r; try { r = await fetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error('No connection to the server. Check your network and try again.'); }
  const data = await r.json().catch(() => null); if (r.status === 401 && !path.endsWith('login')) { location.href = root + 'login/'; await new Promise(() => {}); } if (!r.ok) throw new Error(data?.error || 'Something went wrong. Please try again.'); return data;
}
// ---- sandbox ----
let box; export const progress = { listeners: new Set(), text: '' }; const say = t => { progress.text = t; progress.listeners.forEach(f => f(t)); };
const idb = (name, mode, fn) => new Promise((ok, no) => { const o = indexedDB.open(name, 1); o.onupgradeneeded = () => o.result.createObjectStore('rows'); o.onerror = () => no(o.error); o.onsuccess = () => { const t = o.result.transaction('rows', mode), q = fn(t.objectStore('rows')); t.oncomplete = () => { ok(q?.result); o.result.close(); }; t.onerror = () => { no(t.error); o.result.close(); }; }; });
async function sandbox() {
  const [{ Engine }, { MemoryStore }] = await Promise.all([import('../core/engine.js'), import('../core/memory-store.js')]);
  say('Loading the sample workspace'); const res = await fetch(root + 'seed.json'); if (!res.ok) throw new Error('The sample data did not load'); const parts = []; let n = 0; const rd = res.body.getReader(); for (let x; !(x = await rd.read()).done;) { parts.push(x.value); n += x.value.length; say(`Loading the sample workspace, ${(n / 1e6).toFixed(1)} MB`); }
  const rows = JSON.parse(await new Blob(parts).text()).map(([tenant, mod, coll, id, data]) => ({ tenant, mod, coll, id, data })), db = `vedic-${n}`; let saved = Promise.resolve();
  // Your changes are kept in this browser only and are laid over the sample data on the next visit.
  const store = new MemoryStore(rows, ch => { saved = saved.then(() => idb(db, 'readwrite', s => { for (const r of ch) s.put(r, `${r.tenant}|${r.mod}|${r.coll}|${r.id}`); })).catch(() => {}); });
  try { store.load(await idb(db, 'readonly', s => s.getAll()) || []); } catch { /* private windows may refuse storage */ }
  const engine = new Engine(store), users = await store.api.list('demo', 'platform', 'users'), who = () => users.find(u => u.id === userId()) || users[0];
  return { call: async (a, i, pub) => { const u = pub ? { id: 'public', name: 'Website', role: 'public' } : who(), out = await engine.call({ tenantId: 'demo', userId: u.id, name: u.name, role: u.role }, a, i); await saved; return out; }, reset: () => new Promise(ok => { const q = indexedDB.deleteDatabase(db); q.onsuccess = q.onerror = q.onblocked = ok; }) };
}
const getBox = () => box ||= sandbox().catch(e => { box = null; throw e; });

export const call = async (action, input) => LIVE ? post('api/call', { action, input }) : (await getBox()).call(action, input);
export const publicCall = async (name, input) => LIVE ? post(`api/public/${name}${location.search && name === 'apply' ? location.search : ''}`, input) : (await getBox()).call({ 'book-demo': 'platform.bookDemo', apply: 'crm.apply' }[name], input, true);
export const auth = { login: (email, password) => post('api/login', { email, password }), logout: async () => { await post('api/logout', {}); location.href = root + 'login/'; }, password: (current, next) => post('api/password', { current, next }) };
export async function uploadDoc(appId, doc, file) {
  if (!LIVE) return call('los.uploadDoc', { id: appId, doc, file: file.name, size: file.size });
  const r = await fetch(`${root}api/files?app=${encodeURIComponent(appId)}&doc=${encodeURIComponent(doc)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file }), d = await r.json().catch(() => null); if (!r.ok) throw new Error(d?.error || 'The upload failed');
}
export const fileUrl = id => `${root}api/files/${id}`;
export async function resetSandbox() { await (await getBox()).reset(); box = null; location.reload(); }

/** Save a generated file. In a preview frame that blocks downloads, falls back to the clipboard and says so. */
export async function saveFile(filename, data) {
  if (window.claude?.use) { const d = await claude.use('downloads'); if (d) { await d.save({ filename, data: new Blob([data]) }); return 'Saved'; } await navigator.clipboard.writeText(data); return 'Downloads are off here, so the file’s text was copied instead'; }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([data])), download: filename }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); return 'Downloaded';
}
