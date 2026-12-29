// Creates workspaces outside a signed-in session: from the command line, and the operator's own on first start.
import { Engine } from '../core/engine.js';
import { createTenant, MODULE_IDS } from '../core/platform.js';
import { check, istNow } from '../core/util.js';
import { hooks } from './auth.js';

export const OPERATOR = process.env.OPERATOR_WORKSPACE || 'vedicplatforms';
export async function createWorkspace(store, { name, adminName, adminEmail, modules = MODULE_IDS, operator = false, password }) {
  const v = check({ name, adminName, adminEmail }, { name: 'str!', adminName: 'str!', adminEmail: 'email!' });
  const engine = new Engine(store, { hooks: password ? { ...hooks, tempPassword: () => password } : hooks });
  return store.tx('_', false, async tx => {
    // The engine needs a workspace to run in, so a system one exists for the length of this transaction.
    await tx.putAll([{ tenant: '_', mod: 'platform', coll: 'tenants', id: '_', data: { id: '_', name: 'system', modules: [], demo: true, businessDate: istNow().date } }]);
    const ctx = await engine.context(tx, 'platform', { tenantId: '_', userId: 'cli', name: 'Setup', role: 'system' });
    const out = await createTenant(ctx, { ...v, modules, operator });
    await ctx.work.scope('platform', '_').del('tenants', '_'); await ctx.work.flush(); return out;
  });
}
/** On first start, makes the operator workspace from OPERATOR_EMAIL and OPERATOR_PASSWORD. The password must be changed at first sign-in. */
export async function ensureOperator(store, env = process.env) {
  if (await store.tx('_', true, tx => tx.get('_', 'platform', 'tenants', OPERATOR))) return 'exists';
  const adminEmail = env.OPERATOR_EMAIL?.trim(), password = env.OPERATOR_PASSWORD;
  if (!adminEmail || !password) { console.warn('No operator workspace yet, so sign-in and demo booking are off. Set OPERATOR_EMAIL and OPERATOR_PASSWORD and restart.'); return 'missing'; }
  await createWorkspace(store, { name: OPERATOR === 'vedicplatforms' ? 'Vedicplatforms' : OPERATOR, adminName: env.OPERATOR_NAME?.trim() || 'Administrator', adminEmail, operator: true, password });
  console.log('Operator workspace created. Sign in and choose your own password.'); return 'created';
}
