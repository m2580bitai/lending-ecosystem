// HTTP server: static pages, sign-in, the module API, document files and the automatic day-end.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Engine } from '../core/engine.js';
import { AppError, istNow } from '../core/util.js';
import { PgStore } from './pg-store.js';
import { hooks, hashPassword, verifyPassword, newToken, tokenHash } from './auth.js';
import { ensureOperator, OPERATOR } from './bootstrap.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url))), FILES = process.env.FILES_DIR && resolve(process.env.FILES_DIR), PROD = process.env.NODE_ENV === 'production', IP_HEADER = process.env.CLIENT_IP_HEADER?.toLowerCase(), PARTNER_SITES = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'", ...(PROD && { 'Strict-Transport-Security': 'max-age=31536000' }) };
const STATUS = { invalid: 400, forbidden: 403, not_found: 404, unauthorised: 401, busy: 429 };
const deny = (msg, code) => { throw new AppError(msg, code); };

export function createApp({ store, engine }) {
  const hits = new Map(); // Per-process limiter. Put a shared one in front if you run several instances.
  const limit = (key, max, minutes) => { const now = Date.now(), h = (hits.get(key) || []).filter(t => t > now - minutes * 6e4); if (h.length >= max) deny('Too many attempts. Please try again later.', 'busy'); h.push(now); hits.set(key, h); if (hits.size > 50000) hits.clear(); };
  const ip = req => IP_HEADER && req.headers[IP_HEADER] || process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress;
  const cookie = (token, age) => `vp_session=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${PROD ? '; Secure' : ''}`;
  const send = (res, status, body, extra) => { res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(body ?? null)); };
  const raw = (req, max) => new Promise((ok, no) => { const parts = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(new AppError('That is too large')); req.destroy(); } else parts.push(d); }); req.on('end', () => ok(Buffer.concat(parts))); req.on('error', no); });
  const json = async (req, max = 3e6) => { if (!/^application\/json/.test(req.headers['content-type'] || '')) deny('Send JSON'); try { return JSON.parse(await raw(req, max) || '{}'); } catch (e) { if (e instanceof AppError) throw e; deny('That is not valid JSON'); } };
  const login = (email, fn) => store.tx('_', !fn, async tx => { const l = await tx.get('_', 'platform', 'logins', String(email || '').trim().toLowerCase()); if (fn && l) { fn(l); await tx.putAll([{ tenant: '_', mod: 'platform', coll: 'logins', id: l.id, data: l }]); } return l; });

  async function session(req) {
    const t = /(?:^|; )vp_session=([\w-]+)/.exec(req.headers.cookie || '')?.[1]; if (!t) return null;
    const s = (await store.pool.query('SELECT * FROM platform.sessions WHERE token_hash=$1 AND expires_at > now()', [tokenHash(t)])).rows[0]; if (!s) return null;
    const [u, l] = await Promise.all([store.tx(s.tenant, true, tx => tx.get(s.tenant, 'platform', 'users', s.user_id)), login(s.email)]);
    return u?.active && (l?.epoch || 0) === s.epoch ? { tenantId: s.tenant, userId: u.id, name: u.name, role: u.role, email: s.email, mustChange: !!l.mustChange, hash: s.token_hash } : null;
  }
  const need = async req => await session(req) || deny('Please sign in', 'unauthorised');

  const routes = {
    'GET /healthz': async () => { await store.pool.query('SELECT 1'); return { ok: true }; },
    'POST /api/login': async (req, res) => {
      const b = await json(req, 1e4); limit(`ip ${ip(req)}`, 40, 15); limit(`login ${String(b.email).toLowerCase()}`, 10, 15);
      const l = await login(b.email); if (!await verifyPassword(b.password ?? '', l?.pw)) deny('That email and password do not match', 'unauthorised');
      const u = await store.tx(l.tenantId, true, tx => tx.get(l.tenantId, 'platform', 'users', l.userId)); if (!u?.active) deny('This account is not active', 'unauthorised');
      const token = newToken(); await store.pool.query("INSERT INTO platform.sessions (token_hash, tenant, user_id, email, epoch, expires_at) VALUES ($1,$2,$3,$4,$5, now() + interval '12 hours')", [tokenHash(token), l.tenantId, u.id, l.id, l.epoch || 0]); await store.pool.query('DELETE FROM platform.sessions WHERE expires_at < now()');
      send(res, 200, { mustChange: !!l.mustChange }, { 'Set-Cookie': cookie(token, 43200) });
    },
    'POST /api/logout': async (req, res) => { const s = await session(req); if (s) await store.pool.query('DELETE FROM platform.sessions WHERE token_hash=$1', [s.hash]); send(res, 200, {}, { 'Set-Cookie': cookie('', 0) }); },
    'POST /api/password': async (req, res) => {
      const s = await need(req), b = await json(req, 1e4); limit(`pw ${s.email}`, 10, 15); if (!await verifyPassword(b.current ?? '', (await login(s.email)).pw)) deny('Your current password is not right'); if (typeof b.next !== 'string' || b.next.length < 10 || b.next.length > 200) deny('Use at least 10 characters'); if (b.next === b.current) deny('Choose a different password');
      const pw = await hashPassword(b.next); let epoch; await login(s.email, l => { l.pw = pw; l.mustChange = false; l.epoch = epoch = (l.epoch || 0) + 1; }); await store.pool.query('UPDATE platform.sessions SET epoch=$1 WHERE token_hash=$2', [epoch, s.hash]); send(res, 200, {});
    },
    'POST /api/call': async req => { const s = await need(req), b = await json(req); if (s.mustChange) deny('Set your own password first', 'forbidden'); return engine.call(s, b.action, b.input); },
    'POST /api/public/book-demo': async req => {
      limit(`book ${ip(req)}`, 8, 60); const b = await json(req, 2e4), out = await engine.call({ tenantId: OPERATOR, userId: 'public', name: 'Website', role: 'public' }, 'platform.bookDemo', b);
      if (process.env.BOOKING_WEBHOOK_URL) fetch(process.env.BOOKING_WEBHOOK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `New demo request ${out.id}: ${b.company}, ${b.date} ${b.slot}` }), signal: AbortSignal.timeout(8000) }).catch(e => console.error('Booking webhook failed:', e.message));
      return out;
    },
    'POST /api/public/apply': async (req, _res, url) => { limit(`apply ${ip(req)}`, 10, 60); return engine.call({ tenantId: String(url.searchParams.get('workspace') || OPERATOR), userId: 'public', name: 'Website', role: 'public' }, 'crm.apply', await json(req, 2e4)); },
    // Borrower documents: PDF, JPEG or PNG up to 10 MB, checked by their first bytes, readable only inside the workspace.
    'POST /api/files': async (req, _res, url) => {
      const s = await need(req); if (s.mustChange) deny('Set your own password first', 'forbidden'); const appId = url.searchParams.get('app'), doc = url.searchParams.get('doc'), name = (url.searchParams.get('name') || 'document').replace(/[^\w .()-]/g, '_').slice(0, 100); await engine.call(s, 'los.application', { id: appId });
      const body = await raw(req, 10e6), sig = body.subarray(0, 4).toString('hex'), mime = sig === '25504446' ? 'application/pdf' : sig.startsWith('ffd8ff') ? 'image/jpeg' : sig === '89504e47' ? 'image/png' : deny('Upload a PDF, JPEG or PNG'), id = randomUUID();
      if (FILES) { await mkdir(FILES, { recursive: true }); await writeFile(join(FILES, id), body, { mode: 0o600 }); } await store.pool.query('INSERT INTO platform.files (id, tenant, app_id, name, mime, size, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id, s.tenantId, appId, name, mime, body.length, s.userId]);
      if (!FILES) await store.pool.query('INSERT INTO platform.file_data (id, body) VALUES ($1, $2)', [id, body]);
      return engine.call(s, 'los.uploadDoc', { id: appId, doc, file: name, size: body.length, fileId: id });
    },
  };
  async function file(req, res, id) {
    const s = await need(req), f = (await store.pool.query('SELECT * FROM platform.files WHERE id=$1 AND tenant=$2', [id, s.tenantId])).rows[0] || deny('File not found', 'not_found'); await engine.call(s, 'los.application', { id: f.app_id });
    const body = FILES ? null : (await store.pool.query('SELECT body FROM platform.file_data WHERE id=$1', [f.id])).rows[0]?.body || deny('File not found', 'not_found');
    res.writeHead(200, { ...HEADERS, 'Content-Type': f.mime, 'Content-Length': f.size, 'Cache-Control': 'private, no-store', 'Content-Disposition': `attachment; filename="${f.name}"` }); if (body) return res.end(body); createReadStream(join(FILES, f.id)).on('error', () => res.destroy()).pipe(res);
  }
  async function page(req, res, path) {
    if (path.endsWith('/')) path += 'index.html'; else if (!extname(path)) { res.writeHead(302, { Location: path + '/' }); return res.end(); }
    const inCore = path.startsWith('/core/'), base = join(ROOT, inCore ? 'core' : 'web'), full = normalize(join(base, inCore ? path.slice(5) : path)), type = MIME[extname(full)]; if (!full.startsWith(base) || !type) deny('Page not found', 'not_found');
    let body; try { body = await readFile(full); } catch { deny('Page not found', 'not_found'); }
    if (type.startsWith('text/html')) body = String(body).replace('<html ', '<html data-live="1" ');
    res.writeHead(200, { ...HEADERS, 'Content-Type': type, 'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=300' }); res.end(req.method === 'HEAD' ? undefined : body);
  }
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x'), path = decodeURIComponent(url.pathname), h = routes[`${req.method} ${path}`];
      // A website hosted elsewhere may use the public forms only, and only if its origin is listed in ALLOWED_ORIGINS.
      const outside = path.startsWith('/api/public/') && PARTNER_SITES.includes(req.headers.origin);
      if (outside) { res.setHeader('Access-Control-Allow-Origin', req.headers.origin); res.setHeader('Vary', 'Origin'); if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Accept', 'Access-Control-Max-Age': '600' }); return res.end(); } }
      if (!outside && req.method === 'POST' && req.headers.origin && new URL(req.headers.origin).host !== (process.env.TRUST_PROXY === '1' && req.headers['x-forwarded-host'] || req.headers.host)) deny('Cross-site request refused', 'forbidden');
      if (h) { const out = await h(req, res, url); if (!res.headersSent) send(res, 200, out); }
      else if (req.method === 'GET' && /^\/api\/files\/[\w-]{36}$/.test(path)) await file(req, res, path.slice(11));
      else if (path.startsWith('/api/')) deny('Unknown address', 'not_found');
      else if (['GET', 'HEAD'].includes(req.method)) await page(req, res, path); else deny('Unknown address', 'not_found');
    } catch (e) { const known = e instanceof AppError; if (!known) console.error(req.method, req.url.split('?')[0], e); if (res.headersSent) return res.destroy(); send(res, known ? STATUS[e.code] || 400 : 500, { error: known ? e.message : 'Something went wrong on our side. Please try again.' }); }
  });
}

/** Closes past business days for live workspaces and re-delivers anything a crash left behind. */
export async function housekeeping(store, engine) {
  const today = istNow().date;
  for (const t of await store.tx('_', true, tx => tx.list('_', 'platform', 'tenants'))) try {
    await engine.sweep(t.id);
    if (t.demo || !t.modules.includes('lms') || process.env.AUTO_DAY_END === '0') continue;
    for (let d = t.businessDate, k = 0; d < today && k < 400; k++) d = (await engine.call({ tenantId: t.id, userId: 'system', name: 'System', role: 'system' }, 'lms.runDayEnd')).next;
  } catch (e) { console.error(`Housekeeping for ${t.id}:`, e.message); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.env.DATABASE_URL) { console.error('Set DATABASE_URL, for example postgres://vedic_app:secret@localhost:5432/vedic'); process.exit(1); }
  const store = new PgStore(process.env.DATABASE_URL), engine = new Engine(store, { hooks }); await store.migrate(); await ensureOperator(store);
  const server = createApp({ store, engine }), port = +process.env.PORT || 8080; server.listen(port, () => console.log(`Vedicplatforms is running on http://localhost:${port}`));
  let busy = false; const tick = async () => { if (busy) return; busy = true; try { await housekeeping(store, engine); } catch (e) { console.error('Housekeeping:', e.message); } busy = false; }; tick(); setInterval(tick, 10 * 6e4);
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => store.pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); });
}
