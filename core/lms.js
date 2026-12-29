// LMS: loan accounts, repayments, eNACH, charges, day-end, asset classification and a double-entry ledger.
import { check, fail, sum, r2, addDays, addMonths, daysBetween, monthsBetween, isMonthEnd, rng, fmtDate } from './util.js';
import { schedule, emi, accruedOn, smaClass, bucketOf, BUCKETS } from './finance.js';

export const ACCOUNTS = { 1000: 'Bank and funding', 1100: 'Loan principal', 1200: 'Interest receivable', 1300: 'Charges receivable', 2100: 'GST payable', 2200: 'Customer advances', 2300: 'Interest suspense (NPA)', 2400: 'Provision for loan losses', 4000: 'Interest income', 4100: 'Processing fee income', 4200: 'Charges income', 4300: 'Recovery of written-off loans', 5000: 'Loans written off', 5100: 'Provision expense' };
export const DEFAULT_POLICY = { id: 'lms', bounceCharge: 500, latePct: 2, lateMin: 250, lateAfter: 5, coolingOff: 3, provStandard: 0.4, provSma2: 5, provNpa: 25, provNpa12: 100 };
export const CHARGES = ['Bounce charge', 'Late payment charge', 'Statement charge', 'Swap charge', 'Legal expenses'];
export const PAY_MODES = ['eNACH', 'UPI', 'NEFT/RTGS', 'Cheque', 'Cash', 'Payment link'];
const GST = 18, active = l => l.status === 'Active', getPolicy = async ctx => await ctx.db.get('policy', 'lms') || { ...DEFAULT_POLICY };

// ---- position of a loan, always derived from its rows ----
export const pos = l => sum(l.rows, r => r.p - r.pp);
export const interestPaid = l => sum(l.rows, r => r.pi);
export const chargesDue = l => sum(l.charges, c => c.amount + c.gst - c.paid - c.waived);
export const dueRows = (l, date) => l.rows.filter(r => r.due <= date && r2(r.p + r.i - r.pp - r.pi) > 0);
export const accruedTo = (l, date) => sum(l.rows.filter(r => r.from < date), r => accruedOn(r, date));
/** Days past due as reported at the last day-end before `date` (an instalment unpaid at its own day-end counts as day 1). */
export const dpdOn = (l, date) => { const r = l.rows.find(r => r.due < date && r2(r.p + r.i - r.pp - r.pi) > 0); return r ? daysBetween(r.due, date) : 0; };
export function position(l, date) {
  const d = dueRows(l, date), next = l.rows.find(r => r.due > date && r2(r.p + r.i - r.pp - r.pi) > 0), on = active(l);
  const overdue = on ? sum(d, r => r.p + r.i - r.pp - r.pi) : 0, charges = on ? chargesDue(l) : 0;
  return { pos: on ? pos(l) : 0, overdue, overduePrincipal: on ? sum(d, r => r.p - r.pp) : 0, overdueInterest: on ? sum(d, r => r.i - r.pi) : 0, charges, totalDue: r2(Math.max(0, overdue + charges - l.excess)), excess: l.excess, dpd: on ? dpdOn(l, date) : 0, dueCount: d.length, nextDue: next?.due, nextAmount: next ? r2(next.p + next.i) : 0, paidCount: l.rows.filter(r => r2(r.p + r.i - r.pp - r.pi) <= 0).length };
}
const account = (l, date) => { const p = position(l, date); return { loanId: l.id, appId: l.appId, product: l.product, name: l.name, contact: l.contact, phone: l.phone, city: l.city, dpd: p.dpd, overdue: p.overdue, charges: p.charges, pos: p.pos, emi: l.emi, cls: l.cls, lastPaid: l.lastPaid, profile: l.profile }; };
export function classify(l, date) {
  if (l.restructuredOn && monthsBetween(l.restructuredOn, date) < 12) return 'NPA';
  const dpd = dpdOn(l, date);
  // Once NPA, an account is upgraded only when every overdue rupee is cleared.
  if (l.cls === 'NPA' && dpd > 0) return 'NPA';
  return smaClass(dpd);
}

// ---- ledger ----
async function post(ctx, date, ref, narration, lines) {
  const ls = lines.map(([ac, dr, cr]) => ({ ac, dr: r2(dr || 0), cr: r2(cr || 0) })).filter(l => l.dr || l.cr); if (!ls.length) return;
  if (Math.abs(sum(ls, l => l.dr) - sum(ls, l => l.cr)) > 0.004) throw new Error(`Journal out of balance: ${narration} ${JSON.stringify(ls)}`);
  await ctx.db.put('journals', { id: await ctx.nextId('JV'), date, ref, narration, lines: ls });
  for (const l of ls) { const g = await ctx.db.get('gl', l.ac) || { id: String(l.ac), dr: 0, cr: 0 }; g.dr = r2(g.dr + l.dr); g.cr = r2(g.cr + l.cr); await ctx.db.put('gl', g); }
}
const txn = async (ctx, l, type, amount, extra) => { const t = { id: await ctx.nextId('TX'), loanId: l.id, date: ctx.today, at: ctx.now.stamp, type, amount: r2(amount), by: ctx.user.name, ...extra }; await ctx.db.put('txns', t); return t; };
const save = (ctx, l) => ctx.db.put('loans', l);
/** Bring one loan's accrued interest up to date before money moves on it. */
async function accrue(ctx, l, date) {
  const d = r2(accruedTo(l, date) - l.accrued); if (d <= 0) return; l.accrued = r2(l.accrued + d); if (l.cls === 'NPA') l.susp = r2(l.susp + d);
  await post(ctx, date, l.id, 'Interest accrued', [[1200, d, 0], [l.cls === 'NPA' ? 2300 : 4000, 0, d]]);
}
function setClass(l, cls, date, j) {
  if (cls === l.cls) return; const was = l.cls; l.cls = cls; l.clsLog = [...(l.clsLog || []), { date, cls }];
  if (cls === 'NPA') { l.npaSince = date; const x = r2(Math.max(0, l.accrued - interestPaid(l) - l.susp)); l.susp = r2(l.susp + x); j.push([4000, x, 0], [2300, 0, x]); }
  else if (was === 'NPA') { l.npaSince = null; j.push([2300, l.susp, 0], [4000, 0, l.susp]); l.susp = 0; }
}

function allocate(l, amount, date) {
  let left = r2(amount); const a = { items: [], charges: [], interest: 0, principal: 0, charge: 0, excess: 0, susp: 0 };
  const take = need => { const x = r2(Math.min(left, Math.max(0, need))); left = r2(left - x); return x; };
  for (const r of dueRows(l, date)) { if (!left) break; const i = take(r.i - r.pi), p = take(r.p - r.pp); r.pi = r2(r.pi + i); r.pp = r2(r.pp + p); a.items.push([r.n, i, p]); a.interest = r2(a.interest + i); a.principal = r2(a.principal + p); }
  for (const c of l.charges) { const x = take(c.amount + c.gst - c.paid - c.waived); if (x) { c.paid = r2(c.paid + x); a.charges.push([c.id, x]); a.charge = r2(a.charge + x); } }
  a.excess = left; l.excess = r2(l.excess + left);
  a.susp = r2(Math.min(a.interest, l.susp)); l.susp = r2(l.susp - a.susp);
  return a;
}
const allocLines = (a, s = 1) => [[1200, 0, a.interest], [1100, 0, a.principal], [1300, 0, a.charge], [2200, 0, a.excess], [2300, a.susp, 0], [4000, 0, a.susp]].map(([ac, d, c]) => s > 0 ? [ac, d, c] : [ac, c, d]);

async function closeIfDone(ctx, l, how = 'Closed') {
  if (!active(l) || pos(l) > 0 || l.rows.some(r => r2(r.i - r.pi) > 0) || chargesDue(l) > 0) return false;
  await accrue(ctx, l, ctx.today);
  if (l.excess > 0) { await post(ctx, ctx.today, l.id, 'Excess refunded on closure', [[2200, l.excess, 0], [1000, 0, l.excess]]); await txn(ctx, l, 'Refund', l.excess, {}); l.excess = 0; }
  const j = []; setClass(l, 'Standard', ctx.today, j); await post(ctx, ctx.today, l.id, 'Suspense released on closure', j);
  l.status = how; l.closedOn = ctx.today; await ctx.emit('loan.closed', { loanId: l.id, leadId: l.leadId, how, date: ctx.today }); return true;
}
async function waiveBalance(ctx, l, status, narration) {
  await accrue(ctx, l, ctx.today); const P = pos(l), I = r2(l.accrued - interestPaid(l)), C = chargesDue(l), x = l.excess, S = l.susp;
  await post(ctx, ctx.today, l.id, narration, [[5000, r2(P + I + C - S - x), 0], [2300, S, 0], [2200, x, 0], [1100, 0, P], [1200, 0, I], [1300, 0, C]].map(([a, d, c]) => d < 0 ? [a, 0, -d] : [a, d, c]));
  l.susp = 0; l.excess = 0; l.status = status; l.closedOn = ctx.today; l.waived = { principal: P, interest: I, charges: C, date: ctx.today };
  await txn(ctx, l, status, P + I + C, {}); await ctx.emit('loan.closed', { loanId: l.id, leadId: l.leadId, how: status, date: ctx.today, amount: P });
}
async function receive(ctx, l, amount, mode, ref, extra = {}) {
  if (l.status === 'Written off') { await post(ctx, ctx.today, l.id, `Recovery by ${mode}`, [[1000, amount, 0], [4300, 0, amount]]); l.recovered = r2((l.recovered || 0) + amount); l.lastPaid = ctx.today; const t = await txn(ctx, l, 'Recovery', amount, { mode, ref }); await save(ctx, l); return t; }
  if (!active(l)) fail(`${l.id} is ${l.status.toLowerCase()} and cannot take payments`);
  const before = position(l, ctx.today), alloc = allocate(l, amount, ctx.today);
  await post(ctx, ctx.today, l.id, `Payment by ${mode}`, [[1000, amount, 0], ...allocLines(alloc)]); l.lastPaid = ctx.today;
  const t = await txn(ctx, l, 'Payment', amount, { mode, ref, alloc, ...extra });
  const j = []; setClass(l, classify(l, ctx.today), ctx.today, j); await post(ctx, ctx.today, l.id, 'Asset class updated', j);
  if (l.settlement) { l.settlement.paid = r2(l.settlement.paid + amount); if (l.settlement.paid >= l.settlement.amount) await waiveBalance(ctx, l, 'Settled', 'Balance waived on settlement'); }
  if (active(l) && !await closeIfDone(ctx, l) && (before.dpd > 0 || before.charges > 0)) await ctx.emit('loan.updated', account(l, ctx.today));
  await save(ctx, l); return t;
}
async function addCharge(ctx, l, type, amount, gst = 0, note) {
  const c = { id: await ctx.nextId('CH'), type, date: ctx.today, amount: r2(amount), gst: r2(gst), paid: 0, waived: 0, note }; l.charges.push(c);
  await post(ctx, ctx.today, l.id, type, [[1300, c.amount + c.gst, 0], [4200, 0, c.amount], [2100, 0, c.gst]]); await txn(ctx, l, 'Charge', c.amount + c.gst, { ref: type, chargeId: c.id }); return c;
}
export function foreclosureQuote(l, date, pol) {
  const P = pos(l), interest = r2(accruedTo(l, date) - interestPaid(l)), charges = chargesDue(l), cooling = daysBetween(l.disbursedOn, date) <= pol.coolingOff;
  const fee = cooling ? 0 : r2(P * l.foreclosurePct / 100), gst = r2(fee * GST / 100);
  return { date, principal: P, interest, charges, fee, gst, excess: l.excess, cooling, total: r2(P + interest + charges + fee + gst - l.excess) };
}
async function book(ctx, p) {
  const start = p.date || ctx.today, rows = schedule({ principal: p.amount, rate: p.rate, months: p.months, start });
  const l = { id: await ctx.nextId('LN', 10000), appId: p.appId || null, leadId: p.leadId || null, product: p.product, name: p.name, contact: p.contact || p.name, phone: p.phone, email: p.email, city: p.city, address: p.address, pan: p.pan ? p.pan.slice(0, 2) + 'XXXXXX' + p.pan.slice(-2) : null,
    principal: p.amount, rate: p.rate, months: p.months, emi: emi(p.amount, p.rate, p.months), apr: p.apr, disbursedOn: start, account: p.account, umrn: p.umrn, utr: p.utr, grade: p.grade, score: p.score, foreclosurePct: p.foreclosurePct ?? 4,
    rows, charges: [], excess: 0, accrued: 0, susp: 0, status: 'Active', cls: 'Standard', profile: ctx.tenant.demo ? p.profile : undefined };
  const fee = p.fee || 0, gst = p.feeGst || 0; await save(ctx, l);
  await post(ctx, ctx.today, l.id, 'Loan disbursed', [[1100, p.amount, 0], [1000, 0, r2(p.amount - fee - gst)], [4100, 0, fee], [2100, 0, gst]]);
  await txn(ctx, l, 'Disbursal', p.amount, { ref: p.utr, net: r2(p.amount - fee - gst) }); await ctx.emit('loan.booked', { loanId: l.id, appId: l.appId, leadId: l.leadId }); return l;
}
/** Rebuild the unpaid part of a schedule after a part-prepayment, keeping the EMI or the end date. */
function rebuild(l, date, newP, keep) {
  const k = l.rows.findIndex(r => r.due > date), cur = l.rows[k], left = l.rows.length - k, acc = accruedOn(cur, date), day = +cur.due.slice(8);
  const rows = schedule({ principal: newP, rate: l.rate, months: left, start: cur.from, day, emiAmt: keep === 'emi' ? l.emi : undefined, startN: cur.n });
  const f = rows[0]; f.i = r2(acc + f.i * daysBetween(date, f.due) / daysBetween(f.from, f.due)); f.afrom = date; f.abase = acc;
  l.rows = [...l.rows.slice(0, k), ...rows]; if (keep !== 'emi') l.emi = emi(newP, l.rate, left); l.months = l.rows.length; l.rebuiltAt = date;
}
const loadActive = async (ctx, id) => { const l = await ctx.load('loans', id, 'Loan'); if (!active(l)) fail(`${id} is ${l.status.toLowerCase()}`); return l; };
const REQ = { waiver: 'Charge waiver', restructure: 'Restructure', writeoff: 'Write-off', reversal: 'Payment reversal' };
const request = async (ctx, type, loanId, params, reason) => { const id = await ctx.nextId('RQ'); await ctx.db.put('requests', { id, type, label: REQ[type], loanId, params, reason, by: ctx.user.name, byId: ctx.user.id, at: ctx.now.stamp, status: 'Pending' }); await ctx.audit(`${REQ[type]} requested`, loanId, reason); return { id }; };
export const provisionPct = (l, date, p) => l.cls === 'NPA' ? (l.npaSince && monthsBetween(l.npaSince, date) >= 12 ? p.provNpa12 : p.provNpa) : l.cls === 'SMA-2' ? p.provSma2 : p.provStandard;
const slim = (l, today) => ({ id: l.id, product: l.product, name: l.name, contact: l.contact, phone: l.phone, city: l.city, principal: l.principal, rate: l.rate, emi: l.emi, months: l.months, disbursedOn: l.disbursedOn, status: l.status, cls: l.cls, umrn: l.umrn, grade: l.grade, ...position(l, today) });
const loanSpec = { product: ['PL', 'BL'], name: 'str!', contact: 'str', phone: 'phone!', email: 'email', city: 'str', pan: 'pan', amount: 'num! >=1000 <=100000000', rate: 'num! >0 <=60', months: 'num! >=1 <=360', date: 'date', fee: 'num >=0', umrn: 'str', account: 'str', foreclosurePct: 'num >=0 <=10' };

async function applyResult(ctx, m, ok, reason, pol) {
  if (m.status !== 'Presented') fail(`${m.id} already has a result`); const l = await ctx.load('loans', m.loanId, 'Loan');
  if (ok) { m.status = 'Success'; m.txnId = (await receive(ctx, l, m.amount, 'eNACH', m.id)).id; }
  else { m.status = 'Bounced'; m.reason = reason || 'Insufficient funds'; await addCharge(ctx, l, 'Bounce charge', pol.bounceCharge); await save(ctx, l); await ctx.emit('mandate.bounced', { ...account(l, ctx.today), amount: m.amount, reason: m.reason, date: ctx.today }); }
  await ctx.db.put('mandates', m);
}

export default {
  roles: ['ops', 'ops_head'],
  queries: {
    dashboard: { run: async ctx => {
      const loans = await ctx.db.list('loans'), live = loans.filter(active), P = live.map(l => ({ l, ...position(l, ctx.today) })), days = (await ctx.db.list('daily')).sort((a, b) => a.id < b.id ? -1 : 1), total = sum(P, x => x.pos);
      const months = [...new Set(days.map(d => d.id.slice(0, 7)))].slice(-12), over = n => sum(P.filter(x => x.dpd > n), x => x.pos), npa = sum(P.filter(x => x.l.cls === 'NPA'), x => x.pos), pol = await getPolicy(ctx);
      return { today: ctx.today, live: live.length, pos: total, disbursed: sum(loans, l => l.principal), overdue: sum(live, l => sum(dueRows(l, addDays(ctx.today, -1)), r => r.p + r.i - r.pp - r.pi)), par30: over(30), npa, npaCount: P.filter(x => x.l.cls === 'NPA').length, avgRate: total ? P.reduce((s, x) => s + x.pos * x.l.rate, 0) / total : 0,
        dueToday: sum(live, l => sum(l.rows.filter(r => r.due === ctx.today), r => r.p + r.i - r.pp - r.pi)), dueTodayCount: live.filter(l => l.rows.some(r => r.due === ctx.today && r2(r.p + r.i - r.pp - r.pi) > 0)).length,
        pending: (await ctx.db.list('requests', { status: 'Pending' })).length, presented: (await ctx.db.list('mandates', { status: 'Presented' })).length, provision: sum(P, x => x.pos * provisionPct(x.l, ctx.today, pol) / 100),
        buckets: BUCKETS.map(b => { const x = P.filter(y => bucketOf(y.dpd) === b); return { key: b, n: x.length, amount: sum(x, y => y.pos) }; }), products: ['PL', 'BL'].map(p => ({ key: p, n: P.filter(x => x.l.product === p).length, amount: sum(P.filter(x => x.l.product === p), x => x.pos) })),
        trend: months.map(m => { const x = days.filter(d => d.id.startsWith(m)), z = x.at(-1); return { key: m, pos: z.pos, par30: z.pos ? z.par30 / z.pos * 100 : 0, npa: z.pos ? z.npa / z.pos * 100 : 0, due: sum(x, d => d.due), collected: sum(x, d => d.collected) }; }) };
    } },
    loans: { run: async ctx => ({ today: ctx.today, rows: (await ctx.db.list('loans')).map(l => slim(l, ctx.today)).sort((a, b) => a.id < b.id ? 1 : -1) }) },
    loan: { run: async (ctx, { id }) => { const l = await ctx.load('loans', id, 'Loan'); const by = (a, b) => +a.id.slice(3) - +b.id.slice(3); return { today: ctx.today, loan: l, position: position(l, ctx.today), quote: active(l) ? foreclosureQuote(l, ctx.today, await getPolicy(ctx)) : null, txns: (await ctx.db.list('txns', { loanId: id })).sort(by), journals: (await ctx.db.list('journals', { ref: id })).sort(by).reverse(), mandates: (await ctx.db.list('mandates', { loanId: id })).sort(by).reverse(), requests: (await ctx.db.list('requests', { loanId: id })).sort(by).reverse() }; } },
    mandates: { run: async (ctx, q) => { const date = q.date || ctx.today, rows = (await ctx.db.list('mandates', { date })), loans = (await ctx.db.list('loans')).filter(active); const due = loans.filter(l => l.umrn && l.rows.some(r => r.due === ctx.today && r2(r.p + r.i - r.pp - r.pi) > 0) && !rows.some(m => m.loanId === l.id)); return { today: ctx.today, date, rows, toPresent: date === ctx.today ? due.map(l => ({ loanId: l.id, name: l.name, amount: position(l, ctx.today).overdue })) : [], sandbox: !!ctx.tenant.demo, dates: [...new Set((await ctx.db.list('mandates')).map(m => m.date))].sort().reverse().slice(0, 60) }; } },
    requests: { run: async ctx => (await ctx.db.list('requests')).sort((a, b) => +b.id.slice(3) - +a.id.slice(3)) },
    ledger: { run: async (ctx, q) => { const gl = await ctx.db.list('gl'), j = (await ctx.db.list('journals')).sort((a, b) => +b.id.slice(3) - +a.id.slice(3)); return { today: ctx.today, trial: Object.entries(ACCOUNTS).map(([id, name]) => { const g = gl.find(x => x.id === id) || { dr: 0, cr: 0 }, n = r2(g.dr - g.cr); return { id, name, dr: Math.max(0, n), cr: Math.max(0, -n) }; }), journals: j.filter(x => !q.account || x.lines.some(l => String(l.ac) === String(q.account))).slice(0, 300), total: j.length }; } },
    reports: { run: async (ctx, q) => {
      const loans = await ctx.db.list('loans'), live = loans.filter(active), pol = await getPolicy(ctx), t = ctx.today, from = q.from || t, to = q.to || addDays(t, 30);
      return { today: t, from, to, demand: live.flatMap(l => l.rows.filter(r => r.due >= from && r.due <= to).map(r => ({ loanId: l.id, name: l.name, product: l.product, n: r.n, due: r.due, principal: r.p, interest: r.i, total: r2(r.p + r.i), paid: r2(r.pp + r.pi) }))).sort((a, b) => a.due < b.due ? -1 : 1),
        delinquency: live.map(l => slim(l, t)).filter(x => x.dpd > 0).sort((a, b) => b.dpd - a.dpd),
        provisions: ['Standard', 'SMA-0', 'SMA-1', 'SMA-2', 'NPA'].map(c => { const x = live.filter(l => l.cls === c); return { cls: c, n: x.length, pos: sum(x, pos), suspense: sum(x, l => l.susp), provision: sum(x, l => pos(l) * provisionPct(l, t, pol) / 100) }; }),
        bureau: loans.map(l => { const p = position(l, t); return { loanId: l.id, name: l.contact, phone: l.phone, pan: l.pan, type: l.product === 'PL' ? 'Personal loan' : 'Business loan', opened: l.disbursedOn, sanctioned: l.principal, balance: p.pos, overdue: p.overdue, dpd: p.dpd, status: l.status, asset: l.cls, closed: l.closedOn || '', lastPaid: l.lastPaid || '' }; }) };
    } },
    policy: { run: getPolicy },
  },
  commands: {
    bookLoan: { run: async (ctx, inp) => { const v = check(inp, loanSpec); ctx.need(v.product, 'Product is required'); ctx.need(!v.date || v.date === ctx.today, 'Loans are booked on the current business date'); const fee = v.fee || 0, l = await book(ctx, { ...v, feeGst: r2(fee * GST / 100), account: v.account?.slice(-4) }); await ctx.audit('Loan booked', l.id, l.name); return { id: l.id }; } },
    importLoans: { run: async (ctx, { rows }) => { ctx.need(Array.isArray(rows) && rows.length, 'The file has no rows'); ctx.need(rows.length <= 1000, 'Import at most 1,000 loans at a time'); const errors = []; let ok = 0; for (const [i, r] of rows.entries()) try { const v = check(r, loanSpec); ctx.need(v.product, 'Product is required'); await book(ctx, { ...v, date: ctx.today, feeGst: r2((v.fee || 0) * GST / 100) }); ok++; } catch (e) { errors.push({ row: i + 2, error: e.message }); } await ctx.audit('Loans imported', '', `${ok} added, ${errors.length} rejected`); return { ok, errors }; } },
    postPayment: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', amount: 'num! >0', mode: PAY_MODES, ref: 'str!' }), l = await ctx.load('loans', v.id, 'Loan'); if ((await ctx.db.list('txns', { loanId: l.id })).some(t => t.type === 'Payment' && t.ref === v.ref && !t.reversed)) fail(`Reference ${v.ref} is already posted on this loan`); const t = await receive(ctx, l, r2(v.amount), v.mode || 'UPI', v.ref); await ctx.audit('Payment posted', l.id, `₹${v.amount} ${v.mode || 'UPI'}`); return { id: t.id }; } },
    addCharge: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', type: CHARGES, amount: 'num! >0 <=100000', gst: 'bool', note: 'str' }), l = await loadActive(ctx, v.id); ctx.need(v.type, 'Choose a charge'); await addCharge(ctx, l, v.type, v.amount, v.gst ? v.amount * GST / 100 : 0, v.note); await save(ctx, l); await ctx.audit('Charge added', l.id, `${v.type} ₹${v.amount}`); } },
    presentMandates: { run: async (ctx, inp) => {
      let n = 0, total = 0; const done = new Set((await ctx.db.list('mandates', { date: ctx.today })).map(m => m.loanId));
      for (const l of (await ctx.db.list('loans')).filter(active)) { const p = position(l, ctx.today), hit = l.rows.some(r => r.due === ctx.today && r2(r.p + r.i - r.pp - r.pi) > 0) || (inp.overdue && p.overdue > 0), amt = r2(p.overdue - l.excess); if (!l.umrn || !hit || amt <= 0 || done.has(l.id)) continue; await ctx.db.put('mandates', { id: await ctx.nextId('NP', 100000), date: ctx.today, loanId: l.id, name: l.name, umrn: l.umrn, amount: amt, status: 'Presented' }); n++; total += amt; }
      if (n) await ctx.audit('eNACH file presented', ctx.today, `${n} mandates, ₹${Math.round(total)}`); return { n, total };
    } },
    mandateResult: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', ok: 'bool', reason: 'str' }); await applyResult(ctx, await ctx.load('mandates', v.id, 'Presentation'), !!v.ok, v.reason, await getPolicy(ctx)); await ctx.audit('eNACH result', v.id, v.ok ? 'Success' : 'Bounced'); } },
    importMandateResults: { run: async (ctx, { rows }) => { ctx.need(Array.isArray(rows) && rows.length, 'The file has no rows'); const pol = await getPolicy(ctx), errors = []; let ok = 0; for (const [i, r] of rows.entries()) try { const s = String(r.status || '').toLowerCase(); ctx.need(/^(success|bounced?)$/.test(s), 'Status must be Success or Bounced'); await applyResult(ctx, await ctx.load('mandates', r.id, 'Presentation'), s === 'success', r.reason, pol); ok++; } catch (e) { errors.push({ row: i + 2, error: e.message }); } await ctx.audit('eNACH response imported', ctx.today, `${ok} applied`); return { ok, errors }; } },
    sandboxResults: { run: async ctx => { if (!ctx.tenant.demo) fail('Import the bank response file instead'); const pol = await getPolicy(ctx); let ok = 0, bad = 0; for (const m of await ctx.db.list('mandates', { status: 'Presented' })) { const l = await ctx.db.get('loans', m.loanId), pass = willPay(l, ctx.today); await applyResult(ctx, m, pass, null, pol); pass ? ok++ : bad++; } await ctx.audit('Sample bank response applied', ctx.today, `${ok} paid, ${bad} bounced`); return { ok, bad }; } },
    prepay: { run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', amount: 'num! >0', keep: ['emi', 'tenor'], mode: PAY_MODES, ref: 'str!' }), l = await loadActive(ctx, v.id); if (position(l, ctx.today).overdue > 0 || chargesDue(l) > 0) fail('Clear the overdue amount and charges before a part-prepayment'); const P = pos(l); ctx.need(v.amount < P, 'Use foreclosure to pay the full balance');
      await accrue(ctx, l, ctx.today); const old = { emi: l.emi, end: l.rows.at(-1).due }; rebuild(l, ctx.today, r2(P - v.amount), v.keep || 'emi');
      // The prepaid principal is held as its own settled row so the account always adds up.
      const k = l.rows.findIndex(r => r.due > ctx.today); l.rows.splice(k, 0, { n: 0, due: ctx.today, from: ctx.today, op: P, p: r2(v.amount), i: 0, pp: r2(v.amount), pi: 0, pre: true });
      await post(ctx, ctx.today, l.id, 'Part-prepayment', [[1000, v.amount, 0], [1100, 0, v.amount]]); await txn(ctx, l, 'Prepayment', v.amount, { mode: v.mode, ref: v.ref }); l.lastPaid = ctx.today; await save(ctx, l); await ctx.audit('Part-prepayment', l.id, `₹${v.amount}`); return { old, emi: l.emi, end: l.rows.at(-1).due };
    } },
    foreclose: { run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', mode: PAY_MODES, ref: 'str!' }), l = await loadActive(ctx, v.id); await accrue(ctx, l, ctx.today); const q = foreclosureQuote(l, ctx.today, await getPolicy(ctx)), S = l.susp;
      await post(ctx, ctx.today, l.id, 'Loan foreclosed', [[1000, q.total, 0], [2200, l.excess, 0], [1100, 0, q.principal], [1200, 0, q.interest], [1300, 0, q.charges], [4200, 0, q.fee], [2100, 0, q.gst], [2300, S, 0], [4000, 0, S]].map(([a, d, c]) => d < 0 ? [a, 0, -d] : c < 0 ? [a, -c, 0] : [a, d, c]));
      const cur = l.rows.find(r => r.due > ctx.today); l.rows = l.rows.filter(r => r.due <= ctx.today); for (const r of l.rows) { r.pp = r.p; r.pi = r.i; }
      const rest = r2(l.principal + (l.capitalised || 0) - sum(l.rows, r => r.p)); if (rest > 0) { const i = r2(l.accrued - sum(l.rows, r => r.i)); l.rows.push({ n: cur?.n, due: ctx.today, from: cur?.from, op: rest, p: rest, i, pp: rest, pi: i, fc: true }); }
      for (const c of l.charges) c.paid = r2(c.amount + c.gst - c.waived); l.excess = 0; l.susp = 0; l.cls = 'Standard'; l.status = 'Foreclosed'; l.closedOn = l.lastPaid = ctx.today;
      await txn(ctx, l, 'Foreclosure', q.total, { mode: v.mode, ref: v.ref, quote: q }); await save(ctx, l); await ctx.emit('loan.closed', { loanId: l.id, leadId: l.leadId, how: 'Foreclosed', date: ctx.today }); await ctx.audit('Loan foreclosed', l.id, `₹${q.total}`);
    } },
    requestWaiver: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', chargeId: 'str!', reason: 'str!' }), l = await loadActive(ctx, v.id), c = l.charges.find(x => x.id === v.chargeId) || fail('Charge not found'); ctx.need(r2(c.amount + c.gst - c.paid - c.waived) > 0, 'Nothing left to waive'); return request(ctx, 'waiver', l.id, { chargeId: c.id, type: c.type, amount: r2(c.amount + c.gst - c.paid - c.waived) }, v.reason); } },
    requestRestructure: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', rate: 'num! >0 <=60', months: 'num! >=3 <=120', reason: 'str!' }), l = await loadActive(ctx, v.id); return request(ctx, 'restructure', l.id, { rate: v.rate, months: v.months }, v.reason); } },
    requestWriteOff: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', reason: 'str!' }), l = await loadActive(ctx, v.id); if (l.cls !== 'NPA') fail('Only NPA accounts can be written off'); return request(ctx, 'writeoff', l.id, { amount: pos(l) }, v.reason); } },
    requestReversal: { run: async (ctx, inp) => { const v = check(inp, { txnId: 'str!', reason: 'str!' }), t = await ctx.load('txns', v.txnId, 'Transaction'); ctx.need(t.type === 'Payment' && !t.reversed, 'Only a live payment can be reversed'); return request(ctx, 'reversal', t.loanId, { txnId: t.id, amount: t.amount }, v.reason); } },
    decideRequest: { roles: ['ops_head'], run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', ok: 'bool', remarks: 'str' }), q = await ctx.load('requests', v.id, 'Request'); if (q.status !== 'Pending') fail('This request is already decided'); if (q.byId === ctx.user.id) fail('A different person must decide this request', 'forbidden');
      Object.assign(q, { status: v.ok ? 'Approved' : 'Rejected', decidedBy: ctx.user.name, decidedAt: ctx.now.stamp, remarks: v.remarks }); await ctx.db.put('requests', q);
      if (v.ok) { const l = await ctx.load('loans', q.loanId, 'Loan'); if (q.type !== 'reversal' && !active(l)) fail(`${l.id} is ${l.status.toLowerCase()}`); const wasDue = position(l, ctx.today).dpd > 0; await EXEC[q.type](ctx, l, q.params); await save(ctx, l); if (active(l) && (wasDue || dpdOn(l, ctx.today) > 0)) await ctx.emit('loan.updated', account(l, ctx.today)); }
      await ctx.audit(`${q.label} ${q.status.toLowerCase()}`, q.loanId, v.remarks || '');
    } },
    runDayEnd: { run: async ctx => {
      const D = ctx.today, pol = await getPolicy(ctx), loans = (await ctx.db.list('loans')).filter(active), tot = { std: 0, npa: 0 }, cls = [], bad = [], day = { id: D, pos: 0, live: 0, overdue: 0, par30: 0, npa: 0, due: 0, collected: 0, bounced: 0 }; let need = 0;
      if (D > ctx.now.date) fail('Today’s day-end is already done. The next one can run tomorrow.');
      if ((await ctx.db.list('mandates', { status: 'Presented' })).some(m => m.date === D)) fail('Record the bank results for today’s eNACH presentations first');
      for (const l of loans) {
        if (l.excess > 0 && (dueRows(l, D).length || chargesDue(l) > 0)) { const x = l.excess; l.excess = 0; const a = allocate(l, x, D); await post(ctx, D, l.id, 'Advance adjusted against dues', [[2200, x, 0], ...allocLines(a)]); await txn(ctx, l, 'Advance adjusted', r2(x - a.excess), { alloc: a }); if (await closeIfDone(ctx, l)) { await save(ctx, l); continue; } }
        const d = r2(accruedTo(l, D) - l.accrued); if (d) { l.accrued = r2(l.accrued + d); if (l.cls === 'NPA') { l.susp = r2(l.susp + d); tot.npa += d; } else tot.std += d; }
        for (const r of l.rows) if (!r.late && r.due <= D && r2(r.p + r.i - r.pp - r.pi) > 0 && daysBetween(r.due, D) + 1 >= pol.lateAfter) { r.late = 1; await addCharge(ctx, l, 'Late payment charge', Math.max(pol.lateMin, Math.round((r.p + r.i - r.pp - r.pi) * pol.latePct / 100)), 0, `Instalment ${r.n}`); }
        if (l.settlement && D > l.settlement.validTill) l.settlement = null;
        const next = addDays(D, 1); setClass(l, classify(l, next), D, cls); const p = position(l, D); l.dpd = dpdOn(l, next);
        day.pos += p.pos; day.live++; day.overdue += p.overdue; if (l.dpd > 30) day.par30 += p.pos; if (l.cls === 'NPA') day.npa += p.pos; day.due += sum(l.rows.filter(r => r.due === D && !r.pre), r => r.p + r.i); need += p.pos * provisionPct(l, D, pol) / 100;
        if (l.dpd > 0) bad.push({ ...account(l, next) }); await save(ctx, l);
      }
      await post(ctx, D, 'DAY-END', 'Daily interest accrual', [[1200, tot.std + tot.npa, 0], [4000, 0, tot.std], [2300, 0, r2(r2(tot.std + tot.npa) - r2(tot.std))]]);
      const net = {}; for (const [ac, dr, cr] of cls) net[ac] = r2((net[ac] || 0) + dr - cr); await post(ctx, D, 'DAY-END', 'Interest moved between income and suspense', Object.entries(net).map(([ac, n]) => [+ac, Math.max(0, n), Math.max(0, -n)]));
      if (isMonthEnd(D)) { const g = await ctx.db.get('gl', 2400) || { dr: 0, cr: 0 }, diff = r2(need - (g.cr - g.dr)); await post(ctx, D, 'DAY-END', 'Month-end provision', diff > 0 ? [[5100, diff, 0], [2400, 0, diff]] : [[2400, -diff, 0], [5100, 0, -diff]]); }
      const pays = (await ctx.db.list('txns', { date: D })).filter(t => t.alloc && !t.reversed); day.collected = sum(pays, t => t.alloc.interest + t.alloc.principal); day.bounced = (await ctx.db.list('mandates', { date: D })).filter(m => m.status === 'Bounced').length;
      for (const k of ['pos', 'overdue', 'par30', 'npa', 'due']) day[k] = r2(day[k]); await ctx.db.put('daily', day);
      ctx.tenant.businessDate = addDays(D, 1); await ctx.saveTenant(ctx.tenant); await ctx.audit('Day-end completed', D, `${loans.length} loans, ${bad.length} past due`);
      await ctx.emit('portfolio.delinquency', { date: D, accounts: bad }); return { date: D, next: ctx.tenant.businessDate, loans: loans.length, pastDue: bad.length, accrued: r2(tot.std + tot.npa) };
    } },
    savePolicy: { roles: ['ops_head'], run: async (ctx, inp) => { const v = check(inp, { bounceCharge: 'num! >=0 <=2000', latePct: 'num! >=0 <=5', lateMin: 'num! >=0 <=2000', lateAfter: 'num! >=1 <=30', coolingOff: 'num! >=1 <=30', provStandard: 'num! >=0 <=100', provSma2: 'num! >=0 <=100', provNpa: 'num! >=0 <=100', provNpa12: 'num! >=0 <=100' }); await ctx.db.put('policy', { id: 'lms', ...v }); await ctx.audit('Servicing policy changed', 'lms'); } },
  },
  on: {
    'loan.disbursed': async (ctx, p) => { if ((await ctx.db.list('loans', { appId: p.appId })).length) return; await book(ctx, { ...p, date: ctx.today }); },
    'collection.received': async (ctx, p) => { const l = await ctx.db.get('loans', p.loanId); if (l) await receive(ctx, l, p.amount, p.mode, p.ref, { via: 'Collections' }); },
    'settlement.approved': async (ctx, p) => { const l = await ctx.db.get('loans', p.loanId); if (l && active(l)) { l.settlement = { amount: p.amount, validTill: p.validTill, paid: 0, ref: p.ref }; await save(ctx, l); await txn(ctx, l, 'Settlement agreed', p.amount, { ref: p.ref }); } },
  },
};

const EXEC = {
  waiver: async (ctx, l, p) => { const c = l.charges.find(x => x.id === p.chargeId), x = r2(c.amount + c.gst - c.paid - c.waived); if (x <= 0) fail('Nothing left to waive'); const g = r2(Math.min(x, c.gst)); c.waived = r2(c.waived + x); await post(ctx, ctx.today, l.id, `${c.type} waived`, [[4200, r2(x - g), 0], [2100, g, 0], [1300, 0, x]]); await txn(ctx, l, 'Waiver', x, { ref: c.type }); await closeIfDone(ctx, l); },
  writeoff: (ctx, l) => waiveBalance(ctx, l, 'Written off', 'Loan written off'),
  reversal: async (ctx, l, p) => {
    const t = await ctx.load('txns', p.txnId, 'Transaction'), a = t.alloc; if (t.reversed) fail('Already reversed'); if (l.rebuiltAt && t.date <= l.rebuiltAt) fail('The schedule was rebuilt after this payment, so it cannot be reversed'); if (!active(l) && l.status !== 'Closed') fail(`${l.id} is ${l.status.toLowerCase()}`);
    if (l.excess < a.excess) fail('The advance from this payment has already been used');
    if (l.status === 'Closed') { l.status = 'Active'; l.closedOn = null; }
    for (const [n, i, pr] of a.items) { const r = l.rows.find(x => x.n === n && !x.pre); r.pi = r2(r.pi - i); r.pp = r2(r.pp - pr); } for (const [id, x] of a.charges) { const c = l.charges.find(y => y.id === id); c.paid = r2(c.paid - x); }
    // Suspense may already have been released by an upgrade; put back only what an NPA account needs.
    l.excess = r2(l.excess - a.excess); l.susp = r2(l.susp + a.susp); t.reversed = ctx.today; await ctx.db.put('txns', t);
    await post(ctx, ctx.today, l.id, `Payment ${t.id} reversed`, [[1000, 0, t.amount], ...allocLines(a, -1)]); await txn(ctx, l, 'Reversal', t.amount, { ref: t.id });
    const j = []; setClass(l, classify(l, ctx.today), ctx.today, j); await post(ctx, ctx.today, l.id, 'Asset class updated', j);
  },
  restructure: async (ctx, l, p) => {
    await accrue(ctx, l, ctx.today); const U = r2(l.accrued - interestPaid(l)), P = pos(l), newP = r2(P + U); await post(ctx, ctx.today, l.id, 'Unpaid interest capitalised on restructure', [[1100, U, 0], [1200, 0, U]]);
    const kept = l.rows.filter(r => r.pp || r.pi).map(r => ({ ...r, p: r.pp, i: r.pi })), n = Math.max(0, ...kept.map(r => r.n)); l.capitalised = r2((l.capitalised || 0) + U);
    l.rate = p.rate; l.rows = [...kept, ...schedule({ principal: newP, rate: p.rate, months: p.months, start: ctx.today, startN: n + 1 })]; l.emi = emi(newP, p.rate, p.months); l.months = l.rows.length; l.accrued = interestPaid(l); l.rebuiltAt = l.restructuredOn = ctx.today;
    await txn(ctx, l, 'Restructured', newP, { ref: `${p.months} months at ${p.rate}%` }); const j = []; setClass(l, 'NPA', ctx.today, j); await post(ctx, ctx.today, l.id, 'Asset class updated', j);
  },
};
/** Sandbox only: decides whether a sample borrower's mandate clears, from their behaviour profile. */
export function willPay(l, date) { const r = rng(`${l.id}${date.slice(0, 7)}`)(), age = daysBetween(l.disbursedOn, date) / 30; return { good: r < .985, slow: r < .62, stressed: age < 3 ? r < .85 : r < .25, default: age < 1.8 ? r < .9 : false }[l.profile || 'good']; }
/** Statement of account lines with a running balance of what the borrower owes. */
export function statement(loan, txns, today) {
  const L = []; const add = (date, text, dr, cr) => L.push({ date, text, dr, cr });
  for (const r of loan.rows) if (r.due <= today && !r.pre && !r.fc && r2(r.p + r.i)) add(r.due, `Instalment ${r.n} due`, r2(r.p + r.i), 0);
  for (const t of txns) { if (t.type === 'Payment') add(t.date, `Payment received, ${t.mode} ${t.ref || ''}`, 0, t.amount); else if (t.type === 'Charge') add(t.date, t.ref, t.amount, 0); else if (t.type === 'Waiver') add(t.date, `${t.ref} waived`, 0, t.amount); else if (t.type === 'Reversal') add(t.date, `Payment ${t.ref} reversed`, t.amount, 0); else if (['Prepayment', 'Foreclosure'].includes(t.type)) { add(t.date, `${t.type}, amount payable`, t.amount, 0); add(t.date, `${t.type}, ${t.mode || ''} ${t.ref || ''}`, 0, t.amount); } else if (t.type === 'Refund') add(t.date, 'Excess refunded', t.amount, 0); }
  L.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : b.dr - a.dr); let bal = 0; for (const x of L) x.bal = bal = r2(bal + x.dr - x.cr); return L;
}
