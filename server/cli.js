// npm run migrate | npm run seed -- [password] | npm run tenant -- "Company" "Admin name" admin@company.com crm,los,lms,collections [--operator]
import { PgStore } from './pg-store.js';
import { hooks, hashPassword, tempPassword } from './auth.js';
import { Engine } from '../core/engine.js';
import { createTenant, MODULE_IDS } from '../core/platform.js';
import { check, istNow } from '../core/util.js';
import { buildSeed } from '../core/seed.js';

const [cmd, ...a] = process.argv.slice(2), store = new PgStore(process.env.DATABASE_URL); await store.migrate();
if (cmd === 'migrate') console.log('Database is ready.');
else if (cmd === 'seed-demo') {
  if (await store.tx('demo', true, tx => tx.get('_', 'platform', 'tenants', 'demo'))) { console.error('The demo workspace already exists.'); process.exit(1); }
  const password = a[0] || tempPassword(), { rows, users } = await buildSeed(), pw = await hashPassword(password);
  for (const r of rows) if (r.coll === 'tenants') r.data = { ...r.data, operator: false }; const keep = rows.filter(r => r.coll !== 'demoRequests');
  for (const u of Object.values(users)) keep.push({ tenant: '_', mod: 'platform', coll: 'logins', id: u.email, data: { id: u.email, tenantId: 'demo', userId: u.id, pw, mustChange: false } });
  await store.tx('demo', false, tx => tx.putAll(keep)); console.log(`Demo workspace created. Password for every demo user: ${password}\n${Object.values(users).map(u => `  ${u.role.padEnd(12)} ${u.email}`).join('\n')}`);
} else if (cmd === 'create-tenant') {
  const operator = a.includes('--operator'), [name, adminName, adminEmail, mods] = a.filter(x => x !== '--operator'), v = check({ name, adminName, adminEmail }, { name: 'str!', adminName: 'str!', adminEmail: 'email!' }), modules = mods ? MODULE_IDS.filter(m => mods.split(',').includes(m)) : MODULE_IDS, E = new Engine(store, { hooks }), id0 = operator ? (process.env.OPERATOR_WORKSPACE || 'vedicplatforms') : null, d = istNow();
  if (operator && v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') !== id0) { console.error(`Name the operator workspace so its id is "${id0}", or set OPERATOR_WORKSPACE.`); process.exit(1); }
  const out = await store.tx('_', false, async tx => { await tx.putAll([{ tenant: '_', mod: 'platform', coll: 'tenants', id: '_', data: { id: '_', name: 'system', modules: [], demo: true, businessDate: d.date } }]); const ctx = await E.context(tx, 'platform', { tenantId: '_', userId: 'cli', name: 'CLI', role: 'system' }); const r = await createTenant(ctx, { ...v, modules, operator }); await ctx.work.scope('platform', '_').del('tenants', '_'); await ctx.work.flush(); return r; });
  console.log(`Workspace ${out.id} created.\nSign in as ${v.adminEmail} with ${out.admin.password} (you will be asked to change it).`);
} else console.log('Commands: migrate, seed-demo, create-tenant');
await store.pool.end();
