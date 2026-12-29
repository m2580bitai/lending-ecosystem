// LOS: application, verification, assessment, credit decision, offer, agreement and disbursal.
// Works from CRM leads or from its own applications. Hands disbursed cases to LMS with 'loan.disbursed'.
import { check, fail, sum, monthsBetween, daysBetween, clamp, addDays } from './util.js';
import { emi, principalFor, keyFacts } from './finance.js';
import * as vendor from './adapters.js';

export const STAGES = ['Application', 'Verification', 'Assessment', 'Decision', 'Offer', 'Agreement', 'Disbursal', 'Disbursed'];
export const SLA_DAYS = { Application: 1, Verification: 2, Assessment: 2, Decision: 1, Offer: 3, Agreement: 2, Disbursal: 1 };
export const REJECT_REASONS = ['Low credit score', 'High obligations', 'Insufficient income', 'Adverse repayment history', 'Documents not genuine', 'Negative field report', 'Outside policy'];
export const DOCS = {
  PL: [['pan', 'PAN card'], ['address', 'Address proof'], ['photo', 'Photograph'], ['income', 'Salary slips, last 3 months'], ['bank', 'Bank statement, last 6 months']],
  BL: [['pan', 'PAN of business or proprietor'], ['address', 'Address proof of applicant'], ['registration', 'Business registration or Udyam certificate'], ['gst', 'GST returns, last 12 months'], ['itr', 'ITR and financials, last 2 years'], ['bank', 'Current account statement, last 6 months'], ['premises', 'Business premises proof']],
};
export const DEFAULT_POLICY = {
  PL: { id: 'PL', version: 1, minScore: 700, referScore: 740, maxFoir: 50, referFoir: 45, minIncome: 25000, minAge: 21, maxAge: 60, minAmount: 50000, maxAmount: 2500000, minTenor: 6, maxTenor: 60, maxEnquiries: 6, maxBounces: 2, feePct: 2, foreclosurePct: 4, authority: 1000000, grades: [{ grade: 'A', min: 780, rate: 12.5 }, { grade: 'B', min: 740, rate: 14.5 }, { grade: 'C', min: 700, rate: 17 }, { grade: 'D', min: 0, rate: 21 }] },
  BL: { id: 'BL', version: 1, minScore: 690, referScore: 730, maxFoir: 60, referFoir: 55, minAge: 23, maxAge: 65, minAmount: 100000, maxAmount: 7500000, minTenor: 12, maxTenor: 60, maxEnquiries: 6, maxBounces: 3, minVintage: 24, minTurnover: 1200000, minDscr: 1.25, maxTurnoverPct: 25, feePct: 2.5, foreclosurePct: 4, authority: 1500000, grades: [{ grade: 'A', min: 780, rate: 15 }, { grade: 'B', min: 740, rate: 17 }, { grade: 'C', min: 690, rate: 19.5 }, { grade: 'D', min: 0, rate: 24 }] },
};
const policyOf = async (ctx, p) => await ctx.db.get('policy', p) || structuredClone(DEFAULT_POLICY[p]);
const applicantSpec = { name: 'str', phone: 'phone', email: 'email', dob: 'date', pan: 'pan', aadhaarLast4: 'last4', address: 'str', city: 'str', pincode: 'pin', employment: ['Salaried', 'Self-employed', 'Business'], employer: 'str', monthlyIncome: 'num >=0', existingEmi: 'num >=0' };
const businessSpec = { businessName: 'str', constitution: ['Proprietorship', 'Partnership', 'LLP', 'Private limited'], gstin: 'gstin', udyam: 'str', industry: 'str', vintageMonths: 'num >=0', turnover: 'num >=0', profit: 'num' };
const askSpec = { amount: 'num! >=10000 <=100000000', tenor: 'num! >=3 <=120', purpose: 'str' };
const live = a => !['Disbursed', 'Rejected', 'Withdrawn'].includes(a.stage);

const log = (ctx, a, text) => { a.history.push({ at: ctx.now.stamp, by: ctx.user.name, text }); };
async function move(ctx, a, stage, note) { a.stage = stage; a.stageAt = ctx.now.stamp; a.timeline.push({ stage, at: ctx.now.stamp }); log(ctx, a, note || `Moved to ${stage}`); await ctx.emit('application.updated', { appId: a.id, leadId: a.leadId, stage, note: `Application ${a.id}: ${note || stage}`, loanAmount: stage === 'Disbursed' ? a.offer.amount : undefined }); }
const save = (ctx, a) => ctx.db.put('applications', a);
const at = (a, ...s) => s.includes(a.stage) || fail(`This step is not available at the ${a.stage} stage`);

async function create(ctx, v) {
  const a = { id: await ctx.nextId('AP'), leadId: v.leadId || null, product: v.product, source: v.source || 'Direct', applicant: v.applicant, business: v.product === 'BL' ? v.business : null, ask: v.ask, consentAt: v.consentAt,
    docs: DOCS[v.product].map(([id, name]) => ({ id, name, status: 'Pending' })), kyc: {}, bureau: null, bank: null, field: null, rules: null, decision: null, offer: null, agreement: null, account: null, mandate: null, payout: null,
    stage: 'Application', stageAt: ctx.now.stamp, createdAt: ctx.now.stamp, timeline: [{ stage: 'Application', at: ctx.now.stamp }], history: [], owner: v.owner || null };
  log(ctx, a, v.leadId ? `Received from CRM, lead ${v.leadId}` : 'Application created'); await save(ctx, a);
  await ctx.emit('application.updated', { appId: a.id, leadId: a.leadId, stage: a.stage, note: `Application ${a.id} opened` });
  return a;
}
const missing = a => {
  const m = [], p = a.applicant, b = a.business || {};
  for (const [k, t] of [['name', 'name'], ['phone', 'phone'], ['dob', 'date of birth'], ['pan', 'PAN'], ['aadhaarLast4', 'last 4 digits of Aadhaar'], ['address', 'address'], ['pincode', 'PIN code']]) if (!p[k]) m.push(t);
  if (a.product === 'PL' && !p.monthlyIncome) m.push('monthly income');
  if (a.product === 'BL') for (const [k, t] of [['businessName', 'business name'], ['constitution', 'constitution'], ['turnover', 'annual turnover'], ['profit', 'net profit'], ['vintageMonths', 'business vintage']]) if (b[k] == null || b[k] === '') m.push(t);
  return m;
};
const verified = a => a.kyc.pan?.ok && a.kyc.aadhaar?.ok && (a.product === 'PL' || a.kyc.business?.ok) && a.docs.every(d => d.status === 'Verified');
const assessed = a => a.bureau && a.bank && (a.product === 'PL' || a.field);

/** Business rules engine: each rule passes, refers to an underwriter, or fails. */
export function evaluate(a, pol, today) {
  const age = Math.floor(monthsBetween(a.applicant.dob, today) / 12), b = a.business, B = a.bureau, S = a.bank, checks = [];
  const add = (rule, actual, limit, result) => checks.push({ rule, actual, limit, result });
  const tri = (ok, soft) => ok ? 'pass' : soft ? 'refer' : 'fail';
  const g = pol.grades.find(x => B.score >= x.min), rate = g.rate, months = clamp(a.ask.tenor, pol.minTenor, pol.maxTenor);
  const obligations = Math.max(B.monthlyEmi, a.applicant.existingEmi || 0);
  // Personal: lower of declared and banked income. Business: yearly profit plus depreciation proxy, spread monthly.
  const income = a.product === 'PL' ? Math.min(a.applicant.monthlyIncome, S.avgCredits) : Math.round(Math.max(b.profit * 1.15, 0) / 12);
  const newEmi = emi(a.ask.amount, rate, months), foir = income ? (obligations + newEmi) / income * 100 : 999;
  const room = Math.max(0, income * pol.maxFoir / 100 - obligations), caps = [['Requested amount', a.ask.amount], ['Product maximum', pol.maxAmount], ['Repayment capacity', principalFor(room, rate, months)]];
  add('Credit score', B.score, `${pol.minScore} or more, refer below ${pol.referScore}`, tri(B.score >= pol.referScore, B.score >= pol.minScore));
  add('Applicant age', `${age} years`, `${pol.minAge} to ${pol.maxAge} at loan maturity`, tri(age >= pol.minAge && age + months / 12 <= pol.maxAge));
  add('Worst delinquency, 12 months', `${B.maxDpd12m} days`, 'None; refer up to 30 days', tri(B.maxDpd12m === 0, B.maxDpd12m <= 30));
  add('Write-offs or settlements', B.writeOffs, 'None', tri(B.writeOffs === 0));
  add('Enquiries, 90 days', B.enquiries90d, `Refer above ${pol.maxEnquiries}`, tri(B.enquiries90d <= pol.maxEnquiries, true));
  add('Bounces, 6 months', S.bounces, `Refer above ${pol.maxBounces}`, tri(S.bounces <= pol.maxBounces, true));
  add('Requested amount', a.ask.amount, `₹${pol.minAmount.toLocaleString('en-IN')} to ₹${pol.maxAmount.toLocaleString('en-IN')}`, tri(a.ask.amount >= pol.minAmount && a.ask.amount <= pol.maxAmount, a.ask.amount > pol.maxAmount));
  let dscr = null;
  if (a.product === 'PL') add('Monthly income', income, `₹${pol.minIncome.toLocaleString('en-IN')} or more`, tri(income >= pol.minIncome));
  else {
    dscr = Math.round(income / (obligations + newEmi) * 100) / 100; caps.push([`${pol.maxTurnoverPct}% of turnover`, b.turnover * pol.maxTurnoverPct / 100]);
    add('Business vintage', `${b.vintageMonths} months`, `${pol.minVintage} months or more`, tri(b.vintageMonths >= pol.minVintage));
    add('Annual turnover', b.turnover, `₹${pol.minTurnover.toLocaleString('en-IN')} or more`, tri(b.turnover >= pol.minTurnover));
    add('DSCR at requested amount', dscr, `${pol.minDscr} or more, else reduce amount`, tri(dscr >= pol.minDscr, true));
    add('Field visit', a.field.result, 'Positive', tri(a.field.result === 'Positive', a.field.result === 'Neutral'));
  }
  add('FOIR at requested amount', `${foir.toFixed(1)}%`, `Up to ${pol.referFoir}%, refer to ${pol.maxFoir}%, else reduce amount`, tri(foir <= pol.referFoir, true));
  const capped = caps.reduce((m, c) => c[1] < m[1] ? c : m), eligible = Math.max(0, Math.floor(capped[1] / 5000) * 5000);
  if (eligible < pol.minAmount) add('Eligible amount', eligible, `₹${pol.minAmount.toLocaleString('en-IN')} or more`, 'fail');
  const outcome = checks.some(c => c.result === 'fail') ? 'Decline' : checks.some(c => c.result === 'refer') ? 'Refer' : 'Approve';
  return { checks, outcome, grade: g.grade, rate, months, income, obligations, foir: Math.round(foir * 10) / 10, dscr, eligible, cappedBy: capped[0], caps, policyVersion: pol.version, at: today };
}

export default {
  roles: ['credit', 'credit_head', 'ops', 'ops_head'],
  queries: {
    dashboard: { run: async ctx => {
      const all = await ctx.db.list('applications'), open = all.filter(live), done = all.filter(a => a.stage === 'Disbursed'), decided = all.filter(a => a.decision && ['Approved', 'Rejected'].includes(a.decision.result));
      const late = a => daysBetween(a.stageAt.slice(0, 10), ctx.today) > SLA_DAYS[a.stage], tat = done.map(a => daysBetween(a.createdAt.slice(0, 10), a.payout.at.slice(0, 10)));
      const months = [...new Set(done.map(a => a.payout.at.slice(0, 7)))].sort().slice(-12);
      return { open: open.length, breached: open.filter(late).length, value: sum(open, a => a.ask.amount), decided: decided.length, approvalRate: decided.length ? decided.filter(a => a.decision.result === 'Approved').length / decided.length : 0, avgTat: tat.length ? tat.reduce((x, y) => x + y, 0) / tat.length : 0, disbursed: sum(done, a => a.offer.amount), disbursedCount: done.length,
        byStage: STAGES.slice(0, 7).map(s => ({ key: s, n: open.filter(a => a.stage === s).length, late: open.filter(a => a.stage === s && late(a)).length, amount: sum(open.filter(a => a.stage === s), a => a.ask.amount) })),
        monthly: months.map(m => { const x = done.filter(a => a.payout.at.startsWith(m)); return { key: m, n: x.length, amount: sum(x, a => a.offer.amount), PL: sum(x.filter(a => a.product === 'PL'), a => a.offer.amount), BL: sum(x.filter(a => a.product === 'BL'), a => a.offer.amount) }; }),
        grades: ['A', 'B', 'C', 'D'].map(g => ({ key: `Grade ${g}`, n: decided.filter(a => a.rules?.grade === g).length, ok: decided.filter(a => a.rules?.grade === g && a.decision.result === 'Approved').length })),
        rejects: REJECT_REASONS.map(r => ({ key: r, n: all.filter(a => a.decision?.reason === r).length })).filter(x => x.n),
        waiting: open.filter(late).sort((a, b) => a.stageAt < b.stageAt ? -1 : 1).slice(0, 8).map(a => ({ id: a.id, name: a.business?.businessName || a.applicant.name, stage: a.stage, days: daysBetween(a.stageAt.slice(0, 10), ctx.today), amount: a.ask.amount })) };
    } },
    applications: { run: async ctx => ({ today: ctx.today, people: await ctx.people(['credit', 'credit_head', 'ops']), rows: (await ctx.db.list('applications')).map(a => ({ id: a.id, leadId: a.leadId, product: a.product, name: a.applicant.name, businessName: a.business?.businessName, phone: a.applicant.phone, city: a.applicant.city, amount: a.offer?.amount || a.ask.amount, tenor: a.ask.tenor, stage: a.stage, stageAt: a.stageAt, createdAt: a.createdAt, score: a.bureau?.score, grade: a.rules?.grade, outcome: a.rules?.outcome, owner: a.owner, source: a.source, late: live(a) && daysBetween(a.stageAt.slice(0, 10), ctx.today) > SLA_DAYS[a.stage] })).sort((a, b) => a.createdAt < b.createdAt ? 1 : -1) }) },
    application: { run: async (ctx, { id }) => {
      const app = await ctx.load('applications', id, 'Application'), pol = await policyOf(ctx, app.product), o = app.offer;
      const facts = o && keyFacts({ amount: o.amount, rate: o.rate, months: o.months, feePct: o.feePct, start: app.payout?.at?.slice(0, 10) || ctx.today });
      return { app, policy: pol, facts, missing: missing(app), people: await ctx.people(['credit', 'credit_head', 'ops']), sla: SLA_DAYS[app.stage], days: daysBetween(app.stageAt.slice(0, 10), ctx.today), lmsEnabled: ctx.tenant.modules.includes('lms') };
    } },
    policy: { run: async ctx => ({ PL: await policyOf(ctx, 'PL'), BL: await policyOf(ctx, 'BL'), history: (await ctx.db.list('policyHistory')).sort((a, b) => a.id < b.id ? 1 : -1) }) },
  },
  commands: {
    createApplication: { run: async (ctx, inp) => {
      const { product } = check(inp, { product: ['PL', 'BL'] }); if (!product) fail('Product is required'); ctx.need(inp.consent === true, 'Applicant consent is required');
      const applicant = check(inp, { ...applicantSpec, name: 'str!', phone: 'phone!' }), a = await create(ctx, { product, applicant, business: check(inp, businessSpec), ask: check(inp, askSpec), consentAt: ctx.now.stamp, owner: ctx.user.id });
      await ctx.audit('Application created', a.id, applicant.name); return { id: a.id };
    } },
    updateApplication: { run: async (ctx, inp) => {
      const a = await ctx.load('applications', inp.id, 'Application'); at(a, 'Application', 'Verification', 'Assessment', 'Decision');
      const before = a.applicant.pan; Object.assign(a.applicant, check(inp, applicantSpec)); if (a.business) Object.assign(a.business, check(inp, businessSpec));
      if (inp.amount || inp.tenor) a.ask = check({ ...a.ask, ...inp }, askSpec);
      if (before && before !== a.applicant.pan) { a.kyc = {}; a.bureau = null; a.bank = null; log(ctx, a, 'PAN changed: verification and credit data cleared'); if (a.stage !== 'Application') await move(ctx, a, 'Verification', 'Returned to verification because PAN changed'); }
      a.rules = null; if (a.stage === 'Decision') await move(ctx, a, 'Assessment', 'Details edited, rules must run again');
      log(ctx, a, 'Details updated'); await save(ctx, a); await ctx.audit('Application updated', a.id);
    } },
    assign: { run: async (ctx, { id, owner }) => { const a = await ctx.load('applications', id, 'Application'), n = await ctx.userName(owner); a.owner = owner; log(ctx, a, `Assigned to ${n}`); await save(ctx, a); await ctx.audit('Application assigned', id, n); } },
    addNote: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', note: 'str!' }), a = await ctx.load('applications', v.id, 'Application'); log(ctx, a, v.note); await save(ctx, a); } },
    submit: { run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Application'); const m = missing(a); if (m.length) fail(`Still needed: ${m.join(', ')}`); if (!a.owner) a.owner = ctx.user.id; await move(ctx, a, 'Verification', 'Application complete, verification started'); await save(ctx, a); await ctx.audit('Application submitted', id); } },
    verifyKyc: { run: async (ctx, { id, kind }) => {
      const a = await ctx.load('applications', id, 'Application'); at(a, 'Verification');
      if (kind === 'pan') a.kyc.pan = await vendor.verifyPan({ pan: a.applicant.pan, name: a.applicant.name });
      else if (kind === 'aadhaar') a.kyc.aadhaar = await vendor.verifyAadhaar({ last4: a.applicant.aadhaarLast4 });
      else if (kind === 'business' && a.business) a.kyc.business = await vendor.verifyBusiness(a.business); else fail('Unknown check');
      a.kyc[kind].at = ctx.now.stamp; log(ctx, a, `${{ pan: 'PAN', aadhaar: 'Aadhaar', business: 'Business registration' }[kind]} verified`);
      if (verified(a)) await move(ctx, a, 'Assessment', 'Verification complete'); await save(ctx, a); await ctx.audit('KYC check', id, kind);
    } },
    // Only file details are recorded here. The server stores the file itself in your object storage.
    uploadDoc: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', doc: 'str!', file: 'str!', size: 'num', fileId: 'str' }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Application', 'Verification'); const d = a.docs.find(x => x.id === v.doc) || fail('Unknown document'); Object.assign(d, { status: 'Uploaded', file: v.file.slice(0, 120), size: v.size, fileId: v.fileId || null, at: ctx.now.stamp, remark: null }); log(ctx, a, `${d.name} uploaded`); await save(ctx, a); } },
    reviewDoc: { run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', doc: 'str!', ok: 'bool', remark: 'str' }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Verification'); const d = a.docs.find(x => x.id === v.doc) || fail('Unknown document');
      ctx.need(d.status !== 'Pending', 'Upload the document first'); if (!v.ok) ctx.need(v.remark, 'Say why it is rejected');
      Object.assign(d, { status: v.ok ? 'Verified' : 'Rejected', remark: v.remark, by: ctx.user.name }); log(ctx, a, `${d.name} ${v.ok ? 'verified' : `rejected: ${v.remark}`}`);
      if (verified(a)) await move(ctx, a, 'Assessment', 'Verification complete'); await save(ctx, a); await ctx.audit('Document reviewed', a.id, `${d.name}: ${d.status}`);
    } },
    pullBureau: { roles: ['credit', 'credit_head'], run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Assessment'); a.bureau = await vendor.bureauReport({ pan: a.applicant.pan, today: ctx.today, hint: ctx.tenant.demo ? a.hint : undefined }); a.rules = null; log(ctx, a, `Credit report pulled: ${a.bureau.score}`); await save(ctx, a); await ctx.audit('Credit report pulled', id, `consent ${a.consentAt}`); } },
    analyseBank: { roles: ['credit', 'credit_head'], run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Assessment'); a.bank = await vendor.bankAnalysis({ pan: a.applicant.pan, product: a.product, today: ctx.today, declaredMonthly: a.product === 'PL' ? a.applicant.monthlyIncome : a.business.turnover / 12 }); a.rules = null; log(ctx, a, 'Bank statement analysed'); await save(ctx, a); await ctx.audit('Bank statement analysed', id); } },
    recordField: { roles: ['credit', 'credit_head'], run: async (ctx, inp) => { const v = check(inp, { id: 'str!', result: ['Positive', 'Neutral', 'Negative'], person: 'str!', remarks: 'str!' }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Assessment'); ctx.need(v.result, 'Choose a result'); a.field = { result: v.result, person: v.person, remarks: v.remarks, at: ctx.now.stamp, by: ctx.user.name }; a.rules = null; log(ctx, a, `Field visit: ${v.result}`); await save(ctx, a); await ctx.audit('Field visit recorded', a.id, v.result); } },
    runRules: { roles: ['credit', 'credit_head'], run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Assessment', 'Decision'); if (!assessed(a)) fail(`Complete the credit report, bank statement${a.product === 'BL' ? ' and field visit' : ''} first`); a.rules = evaluate(a, await policyOf(ctx, a.product), ctx.today); log(ctx, a, `Rules run: ${a.rules.outcome}`); if (a.stage === 'Assessment') await move(ctx, a, 'Decision', `Rules engine says ${a.rules.outcome.toLowerCase()}`); await save(ctx, a); await ctx.audit('Rules run', id, a.rules.outcome); return { outcome: a.rules.outcome }; } },
    decide: { roles: ['credit', 'credit_head'], run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', action: ['approve', 'reject', 'return'], amount: 'num >0', months: 'num >=3', rate: 'num >0 <=36', feePct: 'num >=0 <=10', reason: REJECT_REASONS, remarks: 'str!' }), a = await ctx.load('applications', v.id, 'Application'), pol = await policyOf(ctx, a.product); at(a, 'Decision');
      if (v.action === 'return') { a.rules = null; a.decision = null; await move(ctx, a, 'Assessment', `Sent back: ${v.remarks}`); await save(ctx, a); return ctx.audit('Sent back', a.id, v.remarks); }
      if (v.action === 'reject') { ctx.need(v.reason, 'Choose a reason'); a.decision = { result: 'Rejected', reason: v.reason, remarks: v.remarks, by: ctx.user.name, byId: ctx.user.id, at: ctx.now.stamp }; await move(ctx, a, 'Rejected', `Rejected: ${v.reason}`); await save(ctx, a); return ctx.audit('Application rejected', a.id, v.reason); }
      ctx.need(v.action === 'approve', 'Choose an action'); if (!a.rules) fail('Run the rules first');
      const head = ['credit_head', 'admin', 'system'].includes(ctx.user.role), amount = v.amount || a.rules.eligible, rate = v.rate ?? a.rules.rate, months = v.months || a.rules.months, feePct = v.feePct ?? pol.feePct;
      ctx.need(amount >= pol.minAmount && amount <= pol.maxAmount, 'The amount is outside product limits'); ctx.need(months >= pol.minTenor && months <= pol.maxTenor, 'The tenor is outside product limits');
      const why = [amount > pol.authority && `above ₹${pol.authority.toLocaleString('en-IN')}`, amount > a.rules.eligible && 'above the eligible amount', rate < a.rules.rate && 'below the grade rate', a.rules.outcome === 'Decline' && 'a policy decline'].filter(Boolean);
      if (why.length && !head) fail(`Needs the credit head: this is ${why.join(', ')}`, 'forbidden');
      a.decision = { result: 'Approved', deviations: why, remarks: v.remarks, by: ctx.user.name, byId: ctx.user.id, at: ctx.now.stamp }; a.offer = { amount, rate, months, feePct, foreclosurePct: pol.foreclosurePct, emi: emi(amount, rate, months), validTill: addDays(ctx.today, 30), accepted: null };
      await move(ctx, a, 'Offer', `Approved ₹${amount.toLocaleString('en-IN')} at ${rate}% for ${months} months`); await save(ctx, a); await ctx.audit('Application approved', a.id, `₹${amount}${why.length ? ` with deviation: ${why.join(', ')}` : ''}`);
    } },
    acceptOffer: { run: async (ctx, inp) => {
      const v = check(inp, { id: 'str!', amount: 'num >0', via: ['OTP', 'Branch', 'Email'] }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Offer'); if (ctx.today > a.offer.validTill) fail('This offer has expired. Send it back for a fresh decision.');
      if (v.amount) { ctx.need(v.amount <= a.offer.amount, 'The borrower can accept up to the sanctioned amount'); ctx.need(v.amount >= (await policyOf(ctx, a.product)).minAmount, 'Below the product minimum'); a.offer.amount = v.amount; a.offer.emi = emi(v.amount, a.offer.rate, a.offer.months); }
      a.offer.accepted = { at: ctx.now.stamp, via: v.via || 'OTP' }; await move(ctx, a, 'Agreement', 'Key facts statement shared and offer accepted'); await save(ctx, a); await ctx.audit('Offer accepted', a.id, a.offer.accepted.via);
    } },
    signAgreement: { run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Agreement'); a.agreement = { signedAt: ctx.now.stamp, method: 'Aadhaar e-sign', ref: `ES${a.id.slice(3)}` }; log(ctx, a, 'Loan agreement e-signed'); await readyToPay(ctx, a); await save(ctx, a); await ctx.audit('Agreement signed', id); } },
    verifyAccount: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', account: 'str!', ifsc: 'ifsc!', holder: 'str!' }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Agreement'); ctx.need(/^\d{9,18}$/.test(v.account), 'Account number must be 9 to 18 digits'); a.account = { account: v.account, ifsc: v.ifsc, holder: v.holder, check: await vendor.pennyDrop({ account: v.account, ifsc: v.ifsc, name: v.holder }) }; a.mandate = null; log(ctx, a, 'Bank account verified by penny drop'); await save(ctx, a); await ctx.audit('Bank account verified', a.id); } },
    registerMandate: { run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Agreement'); if (!a.account) fail('Verify the bank account first'); a.mandate = { ...await vendor.registerMandate({ account: a.account.account, maxAmount: Math.ceil(a.offer.emi * 1.5 / 1000) * 1000 }), at: ctx.now.stamp }; log(ctx, a, `eNACH mandate ${a.mandate.umrn} active`); await readyToPay(ctx, a); await save(ctx, a); await ctx.audit('Mandate registered', id); } },
    requestDisbursal: { roles: ['ops', 'ops_head'], run: async (ctx, { id }) => { const a = await ctx.load('applications', id, 'Application'); at(a, 'Disbursal'); if (a.payout) fail('Disbursal has already been requested'); a.payout = { status: 'Awaiting approval', by: ctx.user.name, byId: ctx.user.id, requestedAt: ctx.now.stamp }; log(ctx, a, 'Disbursal requested'); await save(ctx, a); await ctx.audit('Disbursal requested', id); } },
    approveDisbursal: { roles: ['ops_head', 'ops'], run: async (ctx, { id }) => {
      const a = await ctx.load('applications', id, 'Application'); at(a, 'Disbursal'); if (a.payout?.status !== 'Awaiting approval') fail('Request the disbursal first'); if (a.payout.byId === ctx.user.id) fail('A different person must approve the disbursal', 'forbidden');
      const f = keyFacts({ ...a.offer, start: ctx.today }), { utr } = await vendor.payout({ appId: a.id });
      Object.assign(a.payout, { status: 'Paid', approvedBy: ctx.user.name, at: ctx.now.stamp, utr, net: f.net }); await move(ctx, a, 'Disbursed', `₹${f.net.toLocaleString('en-IN')} paid, UTR ${utr}`); await save(ctx, a); await ctx.audit('Disbursal approved', id, utr);
      const p = a.applicant, b = a.business;
      await ctx.emit('loan.disbursed', { appId: a.id, leadId: a.leadId, product: a.product, name: b?.businessName || p.name, contact: p.name, phone: p.phone, email: p.email, city: p.city, address: p.address, pan: p.pan, amount: a.offer.amount, rate: a.offer.rate, months: a.offer.months, fee: f.fee, feeGst: f.feeGst, net: f.net, apr: f.apr, foreclosurePct: a.offer.foreclosurePct, date: ctx.today, account: a.account.account.slice(-4), umrn: a.mandate.umrn, utr, grade: a.rules.grade, score: a.bureau.score, profile: a.profile });
    } },
    rejectDisbursal: { roles: ['ops_head', 'ops'], run: async (ctx, inp) => { const v = check(inp, { id: 'str!', remarks: 'str!' }), a = await ctx.load('applications', v.id, 'Application'); at(a, 'Disbursal'); if (!a.payout) fail('Nothing to reject'); a.payout = null; log(ctx, a, `Disbursal returned: ${v.remarks}`); await save(ctx, a); await ctx.audit('Disbursal returned', a.id, v.remarks); } },
    withdraw: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', remarks: 'str!' }), a = await ctx.load('applications', v.id, 'Application'); if (!live(a)) fail(`Application is already ${a.stage.toLowerCase()}`); await move(ctx, a, 'Withdrawn', `Withdrawn: ${v.remarks}`); await save(ctx, a); await ctx.audit('Application withdrawn', a.id, v.remarks); } },
    savePolicy: { roles: ['credit_head'], run: async (ctx, inp) => {
      const { id } = check(inp, { id: ['PL', 'BL'] }), old = await policyOf(ctx, id), spec = Object.fromEntries(Object.entries(old).filter(([, v]) => typeof v === 'number').map(([k]) => [k, 'num! >=0'])); delete spec.version;
      const v = check(inp, spec), grades = old.grades.map((g, i) => ({ ...g, ...check(inp.grades?.[i] || g, { min: 'num! >=0 <=900', rate: 'num! >0 <=36' }) }));
      ctx.need(v.minScore <= v.referScore, 'The refer score must not be below the minimum score'); ctx.need(v.referFoir <= v.maxFoir, 'The refer FOIR must not exceed the maximum');
      const next = { ...old, ...v, id, grades, version: old.version + 1 }, changed = Object.keys(v).filter(k => v[k] !== old[k]).map(k => `${k}: ${old[k]} to ${v[k]}`); grades.forEach((g, i) => { if (g.rate !== old.grades[i].rate) changed.push(`grade ${g.grade} rate: ${old.grades[i].rate} to ${g.rate}`); if (g.min !== old.grades[i].min) changed.push(`grade ${g.grade} score: ${old.grades[i].min} to ${g.min}`); });
      if (!changed.length) fail('Nothing has changed'); await ctx.db.put('policy', next); await ctx.db.put('policyHistory', { id: await ctx.nextId('PV'), product: id, version: next.version, by: ctx.user.name, at: ctx.now.stamp, changed }); await ctx.audit('Credit policy changed', id, changed.join('; '));
    } },
  },
  on: {
    'lead.converted': async (ctx, p) => {
      if ((await ctx.db.list('applications', { leadId: p.leadId })).length) return;
      const { name, phone, email, city, employment, monthlyIncome, existingEmi, businessName, turnover, vintageMonths } = p;
      await create(ctx, { product: p.product, leadId: p.leadId, source: p.source, applicant: { name, phone, email, city, employment, monthlyIncome, existingEmi }, business: { businessName, turnover, vintageMonths }, ask: { amount: p.amount, tenor: p.tenor, purpose: p.purpose }, consentAt: p.consentAt });
    },
  },
};
async function readyToPay(ctx, a) { if (a.agreement && a.account && a.mandate) await move(ctx, a, 'Disbursal', 'Agreement and mandate complete, ready to disburse'); }
