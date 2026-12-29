// Workspace administration: users, subscriptions, demo requests, audit trail and the event log.
import { check, fail } from './util.js';

export const ROLES = {
  admin: 'Administrator', sales: 'Sales officer', credit: 'Credit analyst', credit_head: 'Credit head',
  ops: 'Operations officer', ops_head: 'Operations head', collector: 'Collections officer', coll_head: 'Collections head',
};
export const MODULE_IDS = ['crm', 'los', 'lms', 'collections'];
const roleIds = Object.keys(ROLES);
const pub = ({ pw, ...u }) => u;
const operator = ctx => ctx.tenant.operator || fail('Only the platform operator can do this', 'forbidden');
const latest = (rows, n) => rows.sort((a, b) => a.id < b.id ? 1 : -1).slice(0, n);

export async function createUser(ctx, tenantId, { name, email, role }) {
  const g = ctx.global, key = email.toLowerCase();
  if (await g.get('logins', key)) fail('That email already has a login');
  const db = ctx.work.scope('platform', tenantId);
  const c = await db.get('counters', 'US') || { id: 'US', n: 0 }; c.n++; await db.put('counters', c);
  const id = `US-${c.n}`, password = ctx.hooks.tempPassword?.();
  await db.put('users', { id, name, email: key, role, active: true, createdAt: ctx.now.stamp });
  await g.put('logins', { id: key, tenantId, userId: id, pw: password ? await ctx.hooks.hash(password) : null, mustChange: true });
  return { id, password };
}

export async function createTenant(ctx, { name, modules, adminName, adminEmail, demo = false, operator = false, businessDate }) {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace', id = base;
  for (let k = 2; await ctx.global.get('tenants', id); k++) id = `${base}-${k}`;
  await ctx.global.put('tenants', { id, name, modules, demo, operator, businessDate: businessDate || ctx.now.date, createdAt: ctx.now.stamp });
  const admin = await createUser(ctx, id, { name: adminName, email: adminEmail, role: 'admin' });
  return { id, admin };
}

export default {
  roles: ['admin'],
  queries: {
    me: { roles: 'any', run: async ctx => ({ user: ctx.user, roleName: ROLES[ctx.user.role], tenant: { id: ctx.tenant.id, name: ctx.tenant.name, modules: ctx.tenant.modules, businessDate: ctx.tenant.businessDate, demo: !!ctx.tenant.demo, operator: !!ctx.tenant.operator }, users: ctx.tenant.demo ? (await ctx.db.list('users')).filter(u => u.active).map(pub) : undefined }) },
    users: { run: async ctx => (await ctx.db.list('users')).map(pub) },
    events: { run: async (ctx, q) => latest(await ctx.db.list('events', q.status ? { status: q.status } : undefined), 300) },
    audit: { run: async (ctx, q) => latest(await ctx.db.list('audit', q.module ? { module: q.module } : undefined), 400) },
    demoRequests: { run: async ctx => { operator(ctx); return latest(await ctx.db.list('demoRequests'), 500); } },
    workspaces: { run: async ctx => { operator(ctx); return ctx.global.list('tenants'); } },
  },
  commands: {
    createUser: { run: async (ctx, inp) => {
      const v = check(inp, { name: 'str!', email: 'email!', role: roleIds });
      ctx.need(v.role, 'Role is required');
      const res = await createUser(ctx, ctx.tenant.id, v);
      await ctx.audit('User created', res.id, `${v.name}, ${ROLES[v.role]}`); return res;
    } },
    updateUser: { run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', name: 'str', role: roleIds, active: 'bool' }), u = await ctx.load('users', v.id, 'User');
      if (u.id === ctx.user.id && (v.active === false || (v.role && v.role !== 'admin'))) fail('You cannot remove your own administrator access');
      await ctx.db.put('users', { ...u, ...v }); await ctx.audit('User updated', u.id, [v.role && ROLES[v.role], v.active === false && 'deactivated', v.active === true && 'active'].filter(Boolean).join(', '));
    } },
    resetPassword: { run: async (ctx, { id }) => {
      const u = await ctx.load('users', id, 'User'), l = await ctx.global.get('logins', u.email), password = ctx.hooks.tempPassword?.();
      if (!password) fail('Passwords are not used in the sandbox');
      await ctx.global.put('logins', { ...l, pw: await ctx.hooks.hash(password), mustChange: true, epoch: (l.epoch || 0) + 1 });
      await ctx.audit('Password reset', id); return { password };
    } },
    setModules: { run: async (ctx, { modules }) => {
      ctx.need(Array.isArray(modules) && modules.length && modules.every(m => MODULE_IDS.includes(m)), 'Keep at least one module');
      ctx.need(ctx.tenant.demo || ctx.tenant.operator, 'Ask your account manager to change the subscription');
      await ctx.saveTenant({ ...ctx.tenant, modules: MODULE_IDS.filter(m => modules.includes(m)) }); await ctx.audit('Subscription changed', ctx.tenant.id, modules.join(', '));
    } },
    retryEvent: { run: async (ctx, { id }) => { const e = await ctx.load('events', id, 'Event'); await ctx.db.put('events', { ...e, status: 'pending' }); ctx.pending.push(id); await ctx.audit('Event retried', id, e.type); } },
    bookDemo: { roles: ['admin', 'public'], run: async (ctx, inp) => {
      operator(ctx);
      const v = check(inp, { name: 'str!', email: 'email!', phone: 'phone!', company: 'str!', lenderType: 'str', products: 'arr', modules: 'arr', volume: 'str', date: 'date!', slot: 'str!', notes: 'str', consent: 'bool!' });
      ctx.need(v.consent, 'Please agree to be contacted about the demo');
      ctx.need(v.date > ctx.calendar, 'Pick a date from tomorrow onwards');
      v.modules = (v.modules || []).filter(m => MODULE_IDS.includes(m)); v.products = (v.products || []).filter(p => ['PL', 'BL'].includes(p));
      const id = await ctx.nextId('DM'); await ctx.db.put('demoRequests', { id, ...v, status: 'New', createdAt: ctx.now.stamp });
      await ctx.audit('Demo requested', id, v.company); return { id, date: v.date, slot: v.slot };
    } },
    updateDemoRequest: { run: async (ctx, inp) => {
      operator(ctx); const v = check(inp, { id: 'str!', status: ['New', 'Confirmed', 'Done', 'Won', 'Dropped'], remark: 'str' });
      await ctx.db.put('demoRequests', { ...await ctx.load('demoRequests', v.id, 'Request'), ...v }); await ctx.audit('Demo request updated', v.id, v.status || '');
    } },
    createWorkspace: { run: async (ctx, inp) => {
      operator(ctx); const v = check(inp, { name: 'str!', modules: 'arr!', adminName: 'str!', adminEmail: 'email!', requestId: 'str' });
      const mods = MODULE_IDS.filter(m => v.modules.includes(m)); ctx.need(mods.length, 'Choose at least one module');
      const res = await createTenant(ctx, { ...v, modules: mods });
      if (v.requestId) await ctx.db.put('demoRequests', { ...await ctx.load('demoRequests', v.requestId, 'Request'), status: 'Won', workspace: res.id });
      await ctx.audit('Workspace created', res.id, mods.join(', ')); return { id: res.id, password: res.admin.password };
    } },
  },
};
