import test from 'node:test'; import assert from 'node:assert/strict';
import { workspace, reconcile, ZERO, lead, disburse } from './helpers.js';
import { buildSeed } from '../core/seed.js';
import { addDays, r2 } from '../core/util.js';
import { position } from '../core/lms.js';

async function booked(product = 'PL') {
  const w = await workspace(), { id } = await w.as('sales', 'crm.createLead', product === 'PL' ? lead : { ...lead, product: 'BL', businessName: 'Test Traders', turnover: 9000000, vintageMonths: 60, amount: 1000000 });
  await w.as('sales', 'crm.convert', { id }); const [app] = await w.list('los', 'applications'); await disburse(w, app.id, product === 'BL' ? { constitution: 'Proprietorship', profit: 1500000 } : {});
  await w.as('ops_head', 'los.approveDisbursal', { id: app.id }); const [loan] = await w.list('lms', 'loans'); return { w, id: loan.id, appId: app.id, leadId: id };
}
const loan = (w, id) => w.get('lms', 'loans', id);
async function days(w, n, { pay = false } = {}) { for (let k = 0; k < n; k++) { await w.as('ops', 'lms.presentMandates', {}); for (const m of await w.list('lms', 'mandates', { status: 'Presented' })) await w.as('ops', 'lms.mandateResult', { id: m.id, ok: pay }); await w.as('ops', 'lms.runDayEnd', {}); } }

for (const p of ['PL', 'BL']) test(`${p}: lead to loan, with status flowing back to CRM`, async () => {
  const { w, id, leadId } = await booked(p), l = await loan(w, id), ld = await w.get('crm', 'leads', leadId);
  assert.equal(l.status, 'Active'); assert.equal(ld.losStage, 'Disbursed'); assert.equal(ld.loanAmount, l.principal); assert.equal(ld.loanId, id); assert.ok(l.apr > l.rate); assert.deepEqual(await reconcile(w.store), ZERO);
});
test('maker and checker must be different people', async () => {
  const w = await workspace(), { id } = await w.as('credit', 'los.createApplication', { ...lead }); await disburse(w, id); await assert.rejects(w.as('ops', 'los.approveDisbursal', { id }), /different person/); assert.equal((await w.list('lms', 'loans')).length, 0);
});
test('roles, subscriptions and consent are enforced', async () => {
  const w = await workspace(['crm', 'lms']); await assert.rejects(w.as('sales', 'lms.loans'), /role/); await assert.rejects(w.as('credit', 'los.applications'), /subscription/); const { id } = await w.as('sales', 'crm.createLead', { ...lead, consent: false }); await assert.rejects(w.as('sales', 'crm.convert', { id }), /consent/); await assert.rejects(w.as('sales', 'crm.constructor'), /Unknown/); await assert.rejects(w.as('sales', '__proto__.x'), /Unknown/);
});
test('an analyst cannot approve above the authority limit or off-policy', async () => {
  const w = await workspace(), { id } = await w.as('credit', 'los.createApplication', { ...lead, monthlyIncome: 400000, amount: 2000000, tenor: 60 }); await w.as('credit', 'los.updateApplication', { id, dob: '1990-04-02', pan: 'ABCPT1234K', aadhaarLast4: '1234', address: 'x', pincode: '411001' }); const a = await w.get('los', 'applications', id); a.stage = 'Decision'; a.rules = { eligible: 2000000, rate: 12.5, months: 60, outcome: 'Approve', grade: 'A' }; await w.put('los', 'applications', a);
  await assert.rejects(w.as('credit', 'los.decide', { id, action: 'approve', remarks: 'x' }), /credit head/); await w.as('credit_head', 'los.decide', { id, action: 'approve', remarks: 'x' });
});
test('a failed command stores nothing', async () => { const w = await workspace(), n = w.store.dump().length; await assert.rejects(w.as('sales', 'crm.createLead', { ...lead, phone: '123' })); assert.equal(w.store.dump().length, n); });

test('missed instalment: charges, case, promise, payment and closure of the case', async () => {
  const { w, id } = await booked(); await days(w, 40); let l = await loan(w, id), p = position(l, (await w.get('platform', 'x', 'x'))?.y || addDays('2026-01-31', 40)); assert.ok(p.dpd > 0 && p.charges > 0);
  let [c] = await w.list('collections', 'cases'); assert.equal(c.dpd, p.dpd); assert.equal(r2(c.overdue + c.charges), p.totalDue); const today = addDays('2026-01-31', 40);
  await assert.rejects(w.as('collector', 'collections.logContact', { id: c.id, time: '20:15', disposition: 'No answer' }), /between 08:00 and 19:00/);
  await w.as('collector', 'collections.logContact', { id: c.id, time: '11:00', disposition: 'Promise to pay', amount: p.totalDue, date: addDays(today, 2) }); await w.as('collector', 'collections.recordPayment', { id: c.id, amount: p.totalDue, mode: 'UPI', ref: 'U1' });
  [c] = await w.list('collections', 'cases'); assert.equal(c.status, 'Resolved'); assert.equal((await w.list('collections', 'ptps'))[0].status, 'Kept'); assert.equal(position(await loan(w, id), today).totalDue, 0); await assert.rejects(w.as('collector', 'collections.recordPayment', { id: c.id, amount: 1, ref: 'U1' })); assert.deepEqual(await reconcile(w.store), ZERO);
});
test('NPA after 90 days, income to suspense, upgrade only when fully cleared', async () => {
  const { w, id } = await booked(); let cls = {}, d = 0; while (d < 125) { await days(w, 1); d++; const l = await loan(w, id); cls[l.cls] ??= l.dpd; } assert.deepEqual(cls, { Standard: 0, 'SMA-0': 1, 'SMA-1': 31, 'SMA-2': 61, NPA: 91 });
  let l = await loan(w, id), today = addDays('2026-01-31', d); assert.ok(l.susp > 0); assert.deepEqual(await reconcile(w.store), ZERO);
  await w.as('ops', 'lms.postPayment', { id, amount: l.emi, mode: 'UPI', ref: 'A' }); assert.equal((await loan(w, id)).cls, 'NPA'); await assert.rejects(w.as('ops', 'lms.postPayment', { id, amount: 5, mode: 'UPI', ref: 'A' }), /already posted/);
  await w.as('ops', 'lms.postPayment', { id, amount: position(await loan(w, id), today).totalDue, mode: 'UPI', ref: 'B' }); l = await loan(w, id); assert.equal(l.cls, 'Standard'); assert.equal(l.susp, 0); assert.deepEqual(await reconcile(w.store), ZERO);
});
test('part-prepayment, both ways, then foreclosure', async () => {
  for (const keep of ['emi', 'tenor']) {
    const { w, id } = await booked(); await days(w, 45, { pay: true }); const a = await loan(w, id); await w.as('ops', 'lms.prepay', { id, amount: 60000, keep, mode: 'UPI', ref: 'P' }); const b = await loan(w, id); assert.deepEqual(await reconcile(w.store), ZERO);
    keep === 'emi' ? assert.ok(b.emi === a.emi && b.rows.at(-1).due < a.rows.at(-1).due) : assert.ok(b.emi < a.emi && b.rows.at(-1).due === a.rows.at(-1).due);
    await days(w, 30, { pay: true }); assert.deepEqual(await reconcile(w.store), ZERO); await w.as('ops', 'lms.foreclose', { id, mode: 'NEFT/RTGS', ref: 'F' }); assert.equal((await loan(w, id)).status, 'Foreclosed'); assert.deepEqual(await reconcile(w.store), ZERO);
  }
});
test('no foreclosure charge inside the cooling-off period', async () => { const { w, id } = await booked(); await days(w, 1); const q = (await w.as('ops', 'lms.loan', { id })).quote; assert.equal(q.fee, 0); assert.ok(q.cooling); });
test('advance payment waits, then adjusts against the next instalment', async () => { const { w, id } = await booked(), e = (await loan(w, id)).emi; await w.as('ops', 'lms.postPayment', { id, amount: e, mode: 'UPI', ref: 'X' }); assert.equal((await loan(w, id)).excess, e); await days(w, 40); const l = await loan(w, id); assert.equal(l.excess, 0); assert.equal(l.dpd, 0); assert.equal((await w.list('lms', 'mandates')).length, 0); assert.deepEqual(await reconcile(w.store), ZERO); });
test('reversal, waiver, restructure and write-off go through approval and keep the books straight', async () => {
  const { w, id } = await booked(); await days(w, 40); const l = await loan(w, id), today = addDays('2026-01-31', 40), before = position(l, today);
  const t = await w.as('ops', 'lms.postPayment', { id, amount: before.totalDue, mode: 'Cheque', ref: 'C1' }), q = await w.as('ops', 'lms.requestReversal', { txnId: t.id, reason: 'Cheque returned' }); await assert.rejects(w.as('ops', 'lms.decideRequest', { id: q.id, ok: true }), /role/); await w.as('ops_head', 'lms.decideRequest', { id: q.id, ok: true }); assert.deepEqual(position(await loan(w, id), today), before); assert.deepEqual(await reconcile(w.store), ZERO);
  const q2 = await w.as('ops', 'lms.requestWaiver', { id, chargeId: l.charges[0].id, reason: 'Goodwill' }); await w.as('ops_head', 'lms.decideRequest', { id: q2.id, ok: true }); assert.deepEqual(await reconcile(w.store), ZERO);
  const q3 = await w.as('ops', 'lms.requestRestructure', { id, rate: 14, months: 36, reason: 'Job loss' }); await w.as('ops_head', 'lms.decideRequest', { id: q3.id, ok: true }); const r = await loan(w, id); assert.equal(r.cls, 'NPA'); assert.deepEqual(await reconcile(w.store), ZERO); await days(w, 70); assert.deepEqual(await reconcile(w.store), ZERO);
  const q4 = await w.as('ops', 'lms.requestWriteOff', { id, reason: 'No recovery' }); await w.as('ops_head', 'lms.decideRequest', { id: q4.id, ok: true }); assert.equal((await loan(w, id)).status, 'Written off'); assert.deepEqual(await reconcile(w.store), ZERO);
  const [c] = await w.list('collections', 'cases'); assert.equal(c.cls, 'Written off'); await days(w, 1); await w.as('collector', 'collections.recordPayment', { id: c.id, amount: 5000, mode: 'UPI', ref: 'R1' }); assert.equal((await loan(w, id)).recovered, 5000); assert.deepEqual(await reconcile(w.store), ZERO);
});
test('settlement agreed in Collections closes the loan in LMS', async () => {
  const { w, id } = await booked(); await days(w, 100); const [c] = await w.list('collections', 'cases'), today = addDays('2026-01-31', 100), amount = Math.round((c.pos + c.charges) * .7); await assert.rejects(w.as('collector', 'collections.proposeSettlement', { id: c.id, amount: amount / 2, validTill: addDays(today, 20), reason: 'x' }), /waiver/);
  const s = await w.as('collector', 'collections.proposeSettlement', { id: c.id, amount, validTill: addDays(today, 20), reason: 'x' }); await w.as('coll_head', 'collections.decideSettlement', { id: s.id, ok: true }); await w.as('collector', 'collections.recordPayment', { id: c.id, amount, mode: 'UPI', ref: 'S1' }); assert.equal((await loan(w, id)).status, 'Settled'); assert.equal((await w.get('collections', 'cases', c.id)).status, 'Closed'); assert.equal((await w.list('collections', 'settlements'))[0].status, 'Paid'); assert.deepEqual(await reconcile(w.store), ZERO);
});
test('a loan paid on schedule closes itself with zero balances', async () => { const w = await workspace(['lms']), { id } = await w.as('ops', 'lms.bookLoan', { product: 'PL', name: 'Solo', phone: '5555500000', amount: 60000, rate: 18, months: 6, fee: 1000, umrn: 'U' }); await days(w, 185, { pay: true }); assert.equal((await loan(w, id)).status, 'Closed'); assert.deepEqual(await reconcile(w.store), ZERO); });
test('Collections works alone with uploaded cases', async () => {
  const w = await workspace(['collections']); const res = await w.as('collector', 'collections.importCases', { rows: [{ loanId: 'X1', product: 'PL', name: 'A', phone: '5555500001', dpd: '45', overdue: '9000', pos: '80000', emi: '4500' }, { loanId: 'X2', phone: 'bad' }] }); assert.equal(res.ok, 1); assert.equal(res.errors.length, 1); await w.as('coll_head', 'collections.autoAllocate', {}); const [c] = await w.list('collections', 'cases'); assert.equal(c.owner, 'collector'); await w.as('collector', 'collections.recordPayment', { id: c.id, amount: 9000, mode: 'UPI', ref: 'Z' }); assert.equal((await w.get('collections', 'cases', c.id)).status, 'Resolved');
});
test('a failing module does not block the others, and the event can be retried', async () => {
  const w = await workspace(), { id } = await w.as('sales', 'crm.createLead', lead); await w.as('sales', 'crm.convert', { id }); const [app] = await w.list('los', 'applications'); await disburse(w, app.id); const { default: lms } = await import('../core/lms.js'), real = lms.on['loan.disbursed']; const err = console.error; console.error = () => {}; lms.on['loan.disbursed'] = async () => { throw new Error('down'); };
  await w.as('ops_head', 'los.approveDisbursal', { id: app.id }); lms.on['loan.disbursed'] = real; console.error = err; assert.equal((await w.get('crm', 'leads', id)).losStage, 'Disbursed'); assert.equal((await w.list('lms', 'loans')).length, 0); const [ev] = await w.list('platform', 'events', { status: 'failed' }); await w.as('admin', 'platform.retryEvent', { id: ev.id }); await w.as('admin', 'platform.retryEvent', { id: ev.id }); assert.equal((await w.list('lms', 'loans')).length, 1);
});
test('a full simulated year reconciles to the rupee', async () => { const { store } = await buildSeed(); assert.deepEqual(await reconcile(store, 'demo'), ZERO); });
