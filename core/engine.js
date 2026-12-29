// The engine runs commands and queries for every module, in the server and in the browser sandbox.
// Rules it enforces: a module only ever sees its own records; modules talk through events;
// every command is atomic and audited; roles and module subscriptions are checked first.
import { AppError, fail, istNow } from './util.js';
import platform from './platform.js';
import crm from './crm.js';
import los from './los.js';
import lms from './lms.js';
import collections from './collections.js';

export const MODULES = { crm, los, lms, collections };
const ALL = { platform, ...MODULES };

/** Unit of work: reads see this command's own writes; nothing is stored until flush. */
class Work {
  constructor(tx, tenant) { this.tx = tx; this.tenant = tenant; this.dirty = new Map(); }
  scope(mod, tenant = this.tenant) {
    const key = (c, id) => `${tenant}|${mod}|${c}|${id}`;
    return {
      get: async (c, id) => { const k = key(c, id); return this.dirty.has(k) ? this.dirty.get(k).data : this.tx.get(tenant, mod, c, String(id)); },
      list: async (c, where) => {
        const rows = new Map((await this.tx.list(tenant, mod, c, where)).map(r => [r.id, r]));
        for (const d of this.dirty.values()) if (d.tenant === tenant && d.mod === mod && d.coll === c) {
          if (d.data && (!where || Object.entries(where).every(([k, v]) => d.data[k] === v))) rows.set(d.id, d.data); else rows.delete(d.id);
        }
        return [...rows.values()];
      },
      put: async (c, obj) => { if (!obj.id) throw new Error('Record without id'); this.dirty.set(key(c, obj.id), { tenant, mod, coll: c, id: String(obj.id), data: obj }); return obj; },
      del: async (c, id) => { this.dirty.set(key(c, id), { tenant, mod, coll: c, id: String(id), data: null }); },
    };
  }
  async flush() { if (this.dirty.size) await this.tx.putAll([...this.dirty.values()]); }
}

export class Engine {
  /** store.tx(tenant, readOnly, fn); hooks: {hash(password), tempPassword()} are supplied by the server only. */
  constructor(store, { clock = () => Date.now(), hooks = {} } = {}) { this.store = store; this.clock = clock; this.hooks = hooks; }

  async context(tx, modName, session) {
    const work = new Work(tx, session.tenantId), plat = work.scope('platform');
    const tenant = await work.scope('platform', '_').get('tenants', session.tenantId) || fail('Workspace not found', 'not_found');
    const real = istNow(this.clock());
    // A demo workspace lives on its own business date, so its history never goes stale.
    const now = tenant.demo ? { date: tenant.businessDate, time: real.time, stamp: tenant.businessDate + real.stamp.slice(10) } : real;
    const db = work.scope(modName), pending = [];
    const ctx = {
      db, tenant, now, calendar: real.date,
      // LMS and Collections run on the business date, which only day-end moves. Everything else runs on the calendar.
      today: (modName === 'lms' || modName === 'collections') && tenant.modules.includes('lms') ? tenant.businessDate : now.date,
      user: { id: session.userId, name: session.name, role: session.role }, hooks: this.hooks, work, pending,
      fail,
      need: (cond, msg) => cond || fail(msg),
      load: async (c, id, label = 'Record') => await db.get(c, id) || fail(`${label} ${id} was not found`, 'not_found'),
      nextId: async (prefix, start = 1000) => { const c = await db.get('counters', prefix) || { id: prefix, n: start }; c.n++; await db.put('counters', c); return `${prefix}-${c.n}`; },
      emit: async (type, payload) => { const id = await nextGlobal('EV'); const ev = { id, type, from: modName, at: now.stamp, by: session.name, payload, status: 'pending', deliveries: [] }; await plat.put('events', ev); pending.push(id); },
      audit: async (action, ref, detail = '') => { const id = await nextGlobal('AU'); await plat.put('audit', { id, at: now.stamp, user: session.name, role: session.role, module: modName, action, ref, detail }); },
      userName: async id => (await plat.get('users', id))?.name || '–',
      people: async roles => (await plat.list('users')).filter(u => u.active && (!roles || roles.includes(u.role))).map(({ id, name, role }) => ({ id, name, role })),
    };
    if (modName === 'platform') ctx.global = work.scope('platform', '_');
    if (modName === 'platform' || modName === 'lms') ctx.saveTenant = t => work.scope('platform', '_').put('tenants', t);
    const nextGlobal = async p => { const c = await plat.get('counters', p) || { id: p, n: 0 }; c.n++; await plat.put('counters', c); return `${p}-${String(c.n).padStart(7, '0')}`; };
    return ctx;
  }

  async call(session, name, input = {}) {
    const [modName, action] = String(name).split('.'), mod = Object.hasOwn(ALL, modName) ? ALL[modName] : fail('Unknown module', 'not_found');
    const isCmd = Object.hasOwn(mod.commands, action), def = isCmd ? mod.commands[action] : Object.hasOwn(mod.queries, action) ? mod.queries[action] : fail(`Unknown action ${name}`, 'not_found');
    let pending = [];
    const out = await this.store.tx(session.tenantId, !isCmd, async tx => {
      const ctx = await this.context(tx, modName, session);
      if (modName !== 'platform' && !ctx.tenant.modules.includes(modName)) fail(`${modName.toUpperCase()} is not part of this workspace's subscription`, 'forbidden');
      const roles = def.roles || mod.roles;
      if (roles !== 'any' && session.role !== 'admin' && session.role !== 'system' && !roles.includes(session.role)) fail('Your role does not allow this action', 'forbidden');
      const res = await def.run(ctx, input || {});
      if (isCmd) await ctx.work.flush();
      pending = ctx.pending;
      return res;
    });
    for (const id of pending) await this.dispatch(session.tenantId, id);
    return out;
  }

  /** Deliver one event to each subscribed module, each in its own transaction, so one failing module never blocks another. */
  async dispatch(tenantId, eventId) {
    const system = { tenantId, userId: 'system', name: 'System', role: 'system' };
    const ev = await this.store.tx(tenantId, true, tx => tx.get(tenantId, 'platform', 'events', eventId));
    if (!ev) return;
    const next = [];
    const done = new Set(ev.deliveries.filter(d => d.status === 'done').map(d => d.module)), deliveries = ev.deliveries.filter(d => d.status === 'done');
    for (const [name, mod] of Object.entries(MODULES)) {
      const handler = mod.on?.[ev.type];
      if (!handler || name === ev.from || done.has(name)) continue;
      try {
        const res = await this.store.tx(tenantId, false, async tx => {
          const ctx = await this.context(tx, name, system);
          if (!ctx.tenant.modules.includes(name)) return 'skipped';
          // The inbox row makes delivery exactly-once even if we crash before marking the event.
          if (await ctx.db.get('inbox', ev.id)) return 'done';
          await handler(ctx, ev.payload, ev);
          await ctx.db.put('inbox', { id: ev.id });
          await ctx.work.flush(); next.push(...ctx.pending);
          return 'done';
        });
        deliveries.push({ module: name, status: res });
      } catch (e) { deliveries.push({ module: name, status: 'failed', error: e.message }); if (!(e instanceof AppError)) console.error('Event', ev.id, ev.type, name, e); }
    }
    const failed = deliveries.some(d => d.status === 'failed');
    await this.store.tx(tenantId, false, async tx => {
      const payload = { ...ev.payload };
      if (!failed && Array.isArray(payload.accounts)) { payload.count = payload.accounts.length; delete payload.accounts; }
      await tx.putAll([{ tenant: tenantId, mod: 'platform', coll: 'events', id: ev.id, data: { ...ev, payload, deliveries, status: failed ? 'failed' : 'done' } }]);
    });
    for (const id of next) await this.dispatch(tenantId, id);
  }

  /** Pick up events left pending by a crash, and give failed ones another go. */
  async sweep(tenantId, statuses = ['pending']) {
    for (const status of statuses) for (const e of await this.store.tx(tenantId, true, tx => tx.list(tenantId, 'platform', 'events', { status }))) await this.dispatch(tenantId, e.id);
  }
}
