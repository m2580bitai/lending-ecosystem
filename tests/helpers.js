import { Engine } from '../core/engine.js';
import { MemoryStore } from '../core/memory-store.js';
import { sum, r2 } from '../core/util.js';
import { pos, interestPaid, chargesDue } from '../core/lms.js';

export async function workspace(modules = ['crm', 'los', 'lms', 'collections'], opts = {}) {
  const store = new MemoryStore([{ tenant: '_', mod: 'platform', coll: 'tenants', id: 't', data: { id: 't', name: 'T', modules, demo: true, operator: true, businessDate: '2026-01-31', ...opts } },
    ...['admin', 'sales', 'credit', 'credit_head', 'ops', 'ops_head', 'collector', 'coll_head'].map(role => ({ tenant: 't', mod: 'platform', coll: 'users', id: role, data: { id: role, name: role, role, active: true } }))]);
  const E = new Engine(store, { clock: () => Date.parse('2026-01-31T05:30:00Z') });
  const as = (role, name, input) => E.call({ tenantId: 't', userId: role, name: role, role }, name, input);
  return { store, E, as, list: (m, c, w) => store.api.list('t', m, c, w), get: (m, c, id) => store.api.get('t', m, c, id), put: (m, c, d) => store.api.putAll([{ tenant: 't', mod: m, coll: c, id: d.id, data: d }]) };
}
/** The books must balance, and every control account must equal the sum of the loans behind it. */
export async function reconcile(store, t = 't') {
  const loans = (await store.api.list(t, 'lms', 'loans')).filter(l => l.status === 'Active'), gl = Object.fromEntries((await store.api.list(t, 'lms', 'gl')).map(g => [g.id, r2(g.dr - g.cr)]));
  return { trial: sum(Object.values(gl)), principal: r2((gl[1100] || 0) - sum(loans, pos)), interest: r2((gl[1200] || 0) - sum(loans, l => l.accrued - interestPaid(l))), charges: r2((gl[1300] || 0) - sum(loans, chargesDue)), advances: r2(-(gl[2200] || 0) - sum(loans, l => l.excess)), suspense: r2(-(gl[2300] || 0) - sum(loans, l => l.susp)) };
}
export const ZERO = { trial: 0, principal: 0, interest: 0, charges: 0, advances: 0, suspense: 0 };
export const lead = { product: 'PL', name: 'Test Person', phone: '5555512345', city: 'Pune', amount: 300000, tenor: 24, source: 'Website', employment: 'Salaried', monthlyIncome: 90000, consent: true };
/** Drives an application from the LOS inbox to disbursal. */
export async function disburse(w, appId, extra = {}) {
  await w.as('credit', 'los.updateApplication', { id: appId, dob: '1990-04-02', pan: 'ABCPT1234K', aadhaarLast4: '1234', address: '1 Test Road', pincode: '411001', ...extra });
  await w.put('los', 'applications', { ...await w.get('los', 'applications', appId), hint: 'good' });
  await w.as('credit', 'los.submit', { id: appId }); const a = await w.get('los', 'applications', appId);
  for (const kind of ['pan', 'aadhaar', ...(a.business ? ['business'] : [])]) await w.as('credit', 'los.verifyKyc', { id: appId, kind });
  for (const d of a.docs) { await w.as('credit', 'los.uploadDoc', { id: appId, doc: d.id, file: 'x.pdf' }); await w.as('credit', 'los.reviewDoc', { id: appId, doc: d.id, ok: true }); }
  await w.as('credit', 'los.pullBureau', { id: appId }); await w.as('credit', 'los.analyseBank', { id: appId }); if (a.business) await w.as('credit', 'los.recordField', { id: appId, result: 'Positive', person: 'x', remarks: 'ok' });
  await w.as('credit', 'los.runRules', { id: appId }); await w.as('credit_head', 'los.decide', { id: appId, action: 'approve', remarks: 'ok' }); await w.as('credit', 'los.acceptOffer', { id: appId });
  await w.as('ops', 'los.signAgreement', { id: appId }); await w.as('ops', 'los.verifyAccount', { id: appId, account: '1234567890', ifsc: 'DEMO0123456', holder: 'Test Person' }); await w.as('ops', 'los.registerMandate', { id: appId }); await w.as('ops', 'los.requestDisbursal', { id: appId });
}
