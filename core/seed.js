// Builds the sample workspace by running a year of business through the real engine, day by day.
import { Engine } from './engine.js';
import { MemoryStore } from './memory-store.js';
import { rng, addDays, addMonths, daysBetween } from './util.js';
import { willPay } from './lms.js';

const FIRST = 'Aarav Aditi Akash Amrita Anil Anjali Arnav Asha Bhavna Chetan Deepa Dinesh Divya Ekta Farah Gaurav Geeta Harish Ishaan Jaya Jyoti Karan Kavita Kiran Kunal Lakshmi Lalit Madhuri Mahesh Manoj Maya Mohit Nandini Naveen Neeraj Nisha Omkar Pallavi Pooja Pradeep Rahul Rajesh Rekha Ritu Sachin Sameer Sana Sanjay Seema Shalini Shweta Siddharth Sneha Sunita Swati Tanvi Tarun Uma Varun Vidya Yash Zoya'.split(' ');
const LAST = 'Agarwal Bansal Bhat Chauhan Chopra Das Desai Dubey Fernandes Ghosh Gill Hegde Jain Joshi Kapoor Kaur Khanna Kulkarni Kumar Mehta Mishra Mukherjee Naidu Nair Pandey Patel Patil Pillai Prasad Qureshi Rao Reddy Saxena Sethi Sharma Shetty Singh Sinha Srinivasan Thakur Tiwari Trivedi Varma Yadav'.split(' ');
const CITY = [['Delhi', '110001'], ['Gurugram', '122001'], ['Noida', '201301'], ['Pune', '411001'], ['Jaipur', '302001'], ['Lucknow', '226001'], ['Indore', '452001'], ['Nagpur', '440001']];
const BIZ_A = 'Kaveri Sahyadri Narmada Neelam Tulsi Chandan Surya Godavari Saffron Lotus Peepal Banyan Indus Malhar Amber Coral Triveni Aravali Deccan Vindhya'.split(' ');
const BIZ_B = [['Textiles', 'Textiles'], ['Foods', 'Food processing'], ['Hardware', 'Hardware retail'], ['Pharma', 'Pharmacy'], ['Packaging', 'Packaging'], ['Auto Parts', 'Auto components'], ['Furnishings', 'Furniture'], ['Electricals', 'Electricals'], ['Printers', 'Printing'], ['Logistics', 'Transport']];

export const DEMO_USERS = [['Aditi Verma', 'admin'], ['Ananya Rao', 'sales'], ['Vikram Shah', 'sales'], ['Farhan Ali', 'sales'], ['Meera Iyer', 'credit'], ['Rohan Deshpande', 'credit_head'], ['Kavya Nair', 'ops'], ['Arjun Malhotra', 'ops_head'], ['Suresh Pillai', 'collector'], ['Neha Gupta', 'collector'], ['Imtiaz Shaikh', 'collector'], ['Priya Menon', 'coll_head']];
const mail = n => n.toLowerCase().replace(/ /g, '.') + '@demo.example';

export async function buildSeed({ tenantId = 'demo', from = '2026-01-02', to = '2026-12-28', log = () => {} } = {}) {
  let ms = Date.parse(from + 'T04:00:00Z'); const store = new MemoryStore(), E = new Engine(store, { clock: () => ms }), T = tenantId, r = rng('vedic-seed-7'), users = {}, U = {};
  const raw = store.api, rows = [];
  rows.push({ tenant: '_', mod: 'platform', coll: 'tenants', id: T, data: { id: T, name: 'Sample Finance Ltd', modules: ['crm', 'los', 'lms', 'collections'], demo: true, operator: true, businessDate: from, createdAt: from + 'T09:00:00' } });
  DEMO_USERS.forEach(([name, role], i) => { const id = `US-${i + 1}`; users[id] = { id, name, email: mail(name), role, active: true, createdAt: from + 'T09:00:00' }; (U[role] ||= []).push(id); rows.push({ tenant: T, mod: 'platform', coll: 'users', id, data: users[id] }); });
  rows.push({ tenant: T, mod: 'platform', coll: 'counters', id: 'US', data: { id: 'US', n: DEMO_USERS.length } });
  await raw.putAll(rows);
  const as = (id, name, input) => { ms += 1000 * r.int(8, 80); return E.call({ tenantId: T, userId: id, name: users[id].name, role: users[id].role }, name, input); };
  const get = (m, c, id) => raw.get(T, m, c, id), put = (m, c, d) => raw.putAll([{ tenant: T, mod: m, coll: c, id: d.id, data: d }]);

  const camps = []; for (const [name, channel, spend, start, status] of [['Salary day personal loans', 'Google Ads', 186000, '2026-01-05', 'Running'], ['Festive cash offer', 'Meta Ads', 142000, '2026-09-01', 'Ended'], ['MSME working capital', 'Google Ads', 224000, '2026-03-01', 'Running'], ['Refer a friend', 'Referral', 48000, '2026-02-01', 'Running']]) camps.push([(await as(U.admin[0], 'crm.saveCampaign', { name, channel, spend, start, status })).id, channel, start]);
  const partners = []; for (const [name, contact, city, payoutPct] of [['North Star Associates', 'Harish Gill', 'Delhi', 1.5], ['Metro Loan Point', 'Seema Patil', 'Pune', 1.25], ['Udyog Mitra Services', 'Lalit Jain', 'Jaipur', 1.75], ['Capital Connect', 'Tarun Sethi', 'Noida', 1.5]]) partners.push([(await as(U.admin[0], 'crm.savePartner', { name, contact, city, payoutPct })).id, city]);
  for (const [name, city, commissionPct] of [['Sampark Recovery Services', 'Pune', 14], ['Nyaya Field Partners', 'All India', 18]]) await as(U.coll_head[0], 'collections.saveAgency', { name, city, commissionPct });

  const todo = new Map(), plan = (date, fn) => { const l = todo.get(date) || []; l.push(fn); todo.set(date, l); }; let day = from, phone = 0;
  const letters = k => Array.from({ length: k }, () => String.fromCharCode(65 + r.int(0, 25))).join('');
  const growth = d => (.75 + daysBetween(from, d) / daysBetween(from, to) * .7) * (daysBetween(d, to) < 15 ? 2.7 : 1);

  async function newLead() {
    const product = r() < .6 ? 'PL' : 'BL', name = `${r.pick(FIRST)} ${r.pick(LAST)}`, [city, pin] = r.pick(CITY), biz = r.pick(BIZ_B), bizName = `${r.pick(BIZ_A)} ${biz[0]}`;
    let source = r.weighted([['Google Ads', 24], ['Meta Ads', 14], ['Partner', 22], ['Website', 14], ['Referral', 10], ['Walk-in', 7], ['Call centre', 6], ['Existing customer', 3]]); const camp = camps.find(c => c[1] === source && c[2] <= day && (source !== 'Google Ads' || (product === 'PL') === (c[0] === camps[0][0]))), partner = source === 'Partner' ? r.pick(partners)[0] : undefined;
    const tier = r.weighted([['good', 64], ['fair', 25], ['poor', 11]]), monthlyIncome = product === 'PL' ? r.int(28, 140) * 1000 : r.int(60, 200) * 1000, turnover = product === 'BL' ? r.int(18, 260) * 100000 : undefined;
    const amount = product === 'PL' ? Math.max(1, Math.round(monthlyIncome * r.int(4, 11) / 50000)) * 50000 : Math.max(4, Math.round(turnover * r.int(8, 22) / 100 / 50000)) * 50000;
    const owner = r.pick(U.sales), { id } = await as(owner, 'crm.createLead', { product, name, phone: '55555' + String(10000 + phone++), email: r() < .7 ? mail(name).replace('demo.example', 'example.com') : '', city, businessName: product === 'BL' ? bizName : undefined, amount: Math.min(amount, product === 'PL' ? 2000000 : 6000000), tenor: r.pick(product === 'PL' ? [12, 24, 24, 36, 36, 48] : [12, 18, 24, 24, 36]), purpose: r.pick(product === 'PL' ? ['Medical', 'Wedding', 'Education', 'Home renovation', 'Debt consolidation'] : ['Working capital', 'Equipment', 'Inventory', 'Expansion']), source, campaignId: camp?.[0], partnerId: partner, owner, employment: product === 'PL' ? (r() < .8 ? 'Salaried' : 'Self-employed') : 'Business', monthlyIncome, turnover, vintageMonths: product === 'BL' ? r.int(26, 160) : undefined, existingEmi: r() < .5 ? r.int(1, 7) * 1000 : 0, consent: r() < .8 });
    const x = { id, product, name, owner, city, pin, tier, turnover, industry: biz[1], profile: r.weighted(tier === 'good' ? [['good', 76], ['slow', 12], ['stressed', 6], ['default', 6]] : [['good', 42], ['slow', 24], ['stressed', 17], ['default', 17]]) };
    const fate = r.weighted([['convert', 46], ['lost', 38], ['linger', 16]]), t1 = addDays(day, r.int(0, 1)), t2 = addDays(t1, r.int(1, 3)), t3 = addDays(t2, r.int(1, 3));
    plan(t1, () => as(owner, 'crm.logActivity', { leadId: id, type: r.pick(['Call', 'Call', 'WhatsApp']), outcome: r.pick(['Interested', 'Asked for rates', 'Call back later', 'Wants higher amount']), note: r.pick(['Explained rate range and documents needed.', 'Prefers evening calls.', 'Comparing with one bank offer.', '']), followUp: fate === 'linger' ? addDays(t1, r.int(2, 9)) : undefined }));
    if (fate === 'linger') { if (r() < .5) plan(t2, () => as(owner, 'crm.setStage', { id, stage: 'Qualified' })); plan(addDays(day, r.int(14, 30)), () => as(owner, 'crm.markLost', { id, reason: 'Not reachable' })); return; }
    if (fate === 'lost') { if (r() < .4) plan(t2, () => as(owner, 'crm.setStage', { id, stage: 'Qualified' })); plan(t3, () => as(owner, 'crm.markLost', { id, reason: r.weighted([['Not interested', 30], ['Rate too high', 22], ['Went to competitor', 18], ['Low income', 15], ['Not reachable', 15]]) })); return; }
    plan(t2, async () => { await as(owner, 'crm.setStage', { id, stage: 'Qualified' }); if (!(await get('crm', 'leads', id)).consent) await as(owner, 'crm.recordConsent', { id, via: 'OTP link' }); });
    plan(t3, async () => { if (r() < .4) await as(owner, 'crm.setStage', { id, stage: 'Documents' }); await as(owner, 'crm.convert', { id }); const app = (await raw.list(T, 'los', 'applications', { leadId: id }))[0]; app.hint = tier; app.profile = x.profile; app.owner = U.credit[0]; await put('los', 'applications', app); await losJourney(app.id, x); });
  }
  async function losJourney(id, x) {
    const slow = daysBetween(day, to) < 9 ? 2 : 0; // recent files move slower, so every stage has work waiting
    const cr = U.credit[0], ch = U.credit_head[0], op = U.ops[0], oh = U.ops_head[0], d1 = addDays(day, r.int(0, 1 + slow)), d2 = addDays(d1, r.int(0, 2 + slow)), d3 = addDays(d2, r.int(0, 1 + slow)), d4 = addDays(d3, r.int(0, 2 + slow)), d5 = addDays(d4, r.int(0, 1 + slow)), d6 = addDays(d5, r.int(0, 1 + slow)), BL = x.product === 'BL', L = x.name.split(' ')[1][0].toUpperCase();
    const fin = BL ? { constitution: r.pick(['Proprietorship', 'Partnership', 'Private limited', 'LLP']), industry: x.industry, profit: Math.round(x.turnover * r.int(9, 17) / 100), udyam: `UDYAM-XX-00-${r.int(1000000, 9999999)}` } : { employer: r.pick(['Private company', 'Public sector unit', 'IT services firm', 'Hospital', 'School']) };
    plan(d1, async () => { await as(cr, 'los.updateApplication', { id, ...fin, dob: `${r.int(1972, 1999)}-0${r.int(1, 9)}-1${r.int(0, 9)}`, pan: `${letters(3)}P${L}${r.int(1000, 9999)}${letters(1)}`, aadhaarLast4: String(r.int(1000, 9999)), address: `${r.int(1, 240)}, Sector ${r.int(1, 60)}`, pincode: x.pin }); await as(cr, 'los.submit', { id }); for (const d of (await get('los', 'applications', id)).docs) if (r() < .9) await as(cr, 'los.uploadDoc', { id, doc: d.id, file: `${d.id}.pdf`, size: r.int(90, 2400) * 1000 }); });
    plan(d2, async () => { for (const k of ['pan', 'aadhaar', ...(BL ? ['business'] : [])]) await as(cr, 'los.verifyKyc', { id, kind: k }); for (const d of (await get('los', 'applications', id)).docs) { if (d.status === 'Pending') await as(cr, 'los.uploadDoc', { id, doc: d.id, file: `${d.id}.pdf`, size: r.int(90, 2400) * 1000 }); await as(cr, 'los.reviewDoc', { id, doc: d.id, ok: true }); } });
    plan(d3, async () => { await as(cr, 'los.pullBureau', { id }); await as(cr, 'los.analyseBank', { id }); if (BL) await as(cr, 'los.recordField', { id, result: r.weighted([['Positive', 88], ['Neutral', 9], ['Negative', 3]]), person: 'Proprietor', remarks: r.pick(['Stock and staff seen, unit is running.', 'Premises match documents. Good footfall.', 'Machinery operational, orders on hand.']) }); });
    plan(d4, async () => {
      await as(cr, 'los.runRules', { id }); const a = await get('los', 'applications', id), R = a.rules;
      if (R.outcome === 'Decline' || R.eligible < 50000) { const f = R.checks.find(c => c.result === 'fail')?.rule || ''; return as(ch, 'los.decide', { id, action: 'reject', reason: /score/.test(f) ? 'Low credit score' : /delinq|Write/.test(f) ? 'Adverse repayment history' : /income|Eligible/i.test(f) ? 'High obligations' : /Field/.test(f) ? 'Negative field report' : 'Outside policy', remarks: 'Does not meet policy.' }); }
      await as(ch, 'los.decide', { id, action: 'approve', remarks: R.outcome === 'Refer' ? 'Reviewed the referred rules. Acceptable with verified income.' : 'Within policy.' });
      if (r() < .07) return plan(d5, () => as(cr, 'los.withdraw', { id, remarks: 'Borrower took another offer' }));
      plan(d5, async () => { await as(cr, 'los.acceptOffer', { id, via: 'OTP' }); });
      plan(d6, async () => { await as(op, 'los.signAgreement', { id }); await as(op, 'los.verifyAccount', { id, account: String(r.int(1e9, 9e9)) + r.int(10, 99), ifsc: 'DEMO0' + String(r.int(100000, 999999)), holder: x.name }); await as(op, 'los.registerMandate', { id }); });
      const d7 = addDays(d6, r.int(0, 1)); plan(d7, () => as(op, 'los.requestDisbursal', { id })); plan(d7 === d6 ? addDays(d6, 1) : d7, () => as(oh, 'los.approveDisbursal', { id }));
    });
  }
  async function collect() {
    const cases = (await raw.list(T, 'collections', 'cases')).filter(c => !['Resolved', 'Closed'].includes(c.status)); let n = 0;
    for (const c of cases.sort((a, b) => b.dpd - a.dpd)) {
      const l = await get('lms', 'loans', c.loanId), who = c.owner || U.collector[0], due = Math.round((c.overdue + c.charges) * 100) / 100, pays = { good: .34, slow: .15, stressed: .02, default: .004 }[c.profile] ?? .1;
      const kept = c.status === 'Promised' && c.nextActionAt === day && r() < ({ good: .9, slow: .68, stressed: .34, default: .03 }[c.profile] ?? .5);
      if ((kept || r() < pays) && l.status === 'Active') { const part = !kept && c.profile === 'stressed' && r() < .5; await as(who, 'collections.recordPayment', { id: c.id, amount: part ? Math.round(due / 2) : due, mode: r.weighted([['UPI', 6], ['Payment link', 3], ['NEFT/RTGS', 2], ['Cash', 1]]), ref: `UT${r.int(1e8, 9e8)}` }); continue; }
      if ((!c.nextActionAt || c.nextActionAt <= day) && n < 9) { n++; const promise = r() < ({ default: .05, stressed: .2 }[c.profile] ?? .42); await as(who, 'collections.logContact', { id: c.id, time: `${r.pick(['09', '10', '11', '14', '16', '17'])}:${r.int(10, 59)}`, disposition: promise ? 'Promise to pay' : r.weighted([['No answer', 30], ['Call back later', 20], ['Switched off', 9], ['Financial hardship', c.dpd > 40 ? 20 : 5], ['Refuses to pay', c.dpd > 60 ? 10 : 2], ['Dispute', 3], ['Left message', 12]]), amount: promise ? Math.round(due) : undefined, date: promise ? addDays(day, r.int(1, 5)) : undefined, note: r.pick(['', 'Salary delayed.', 'Payment stuck with a customer.', 'Will confirm by evening.', 'Asked for a payment link.']) }); }
      if (c.dpd === 64) await as(who, 'collections.scheduleVisit', { id: c.id, date: addDays(day, 2), agent: users[who].name, purpose: 'Meet borrower, assess ability to pay' });
      if (c.dpd === 92) await as(who, 'collections.addLegal', { id: c.id, step: 'Demand notice', date: day, ref: `DN/${c.id.slice(3)}`, remarks: 'Sent by registered post' });
      if (c.dpd === 104 && r() < .6) { const total = Math.max(c.pos, c.overdue) + c.charges, s = await as(who, 'collections.proposeSettlement', { id: c.id, amount: Math.round(total * r.int(68, 82) / 100), validTill: addDays(day, 45), reason: 'Business income has dropped, family will support a one-time payment' }); if (r() < .7) plan(addDays(day, 2), async () => { await as(U.coll_head[0], 'collections.decideSettlement', { id: s.id, ok: true }); if (r() < .6) plan(addDays(day, r.int(5, 20)), async () => { const c2 = await get('collections', 'cases', c.id), st = await get('collections', 'settlements', s.id); if (c2.status !== 'Closed') await as(who, 'collections.recordPayment', { id: c.id, amount: st.amount, mode: 'NEFT/RTGS', ref: `UT${r.int(1e8, 9e8)}` }); }); }); }
      if (c.dpd === 130) await as(who, 'collections.addLegal', { id: c.id, step: 'Section 25 notice (eNACH bounce)', date: day, ref: `S25/${c.id.slice(3)}`, nextDate: addDays(day, 30), counsel: 'Panel advocate' });
      if (c.dpd === 185 && l.status === 'Active') { const q = await as(U.ops[0], 'lms.requestWriteOff', { id: c.loanId, reason: 'No recovery in 180 days, legal in progress' }); plan(addDays(day, 1), () => as(U.ops_head[0], 'lms.decideRequest', { id: q.id, ok: true })); }
    }
    for (const v of await raw.list(T, 'collections', 'visits', { status: 'Planned' })) if (v.date < day) await as(U.collector[0], 'collections.completeVisit', { id: v.id, result: r.pick(['Met borrower', 'Met family member', 'Door locked']), remarks: r.pick(['Income is down, asked for two weeks.', 'Shop open, promised part payment.', 'Neighbour confirmed address.']) });
  }

  for (; day <= to; day = addDays(day, 1)) {
    ms = Date.parse(day + 'T03:45:00Z'); const sunday = new Date(day + 'T00:00:00Z').getUTCDay() === 0, last = day === to;
    const n = Math.floor((sunday ? .3 : 1.25) * growth(day) + r()); for (let k = 0; k < n; k++) await newLead();
    for (let list; (list = todo.get(day))?.length;) { todo.set(day, []); for (const f of list) await f(); }
    if (last) break;
    await as(U.ops[0], 'lms.presentMandates', {}); await as(U.ops[0], 'lms.sandboxResults', {});
    if (!sunday) await collect();
    // A few customers prepay or close early.
    if (day.endsWith('-17')) { const good = (await raw.list(T, 'lms', 'loans', { status: 'Active' })).filter(l => l.profile === 'good' && daysBetween(l.disbursedOn, day) > 95 && !l.rows.some(x => x.due <= day && x.pp + x.pi < x.p + x.i - .01) && !l.charges.some(c => c.amount + c.gst > c.paid + c.waived)); if (good.length > 4) { await as(U.ops[0], 'lms.foreclose', { id: r.pick(good).id, mode: 'NEFT/RTGS', ref: `UT${r.int(1e8, 9e8)}` }); const l = await get('lms', 'loans', r.pick(good).id); if (l.status === 'Active') await as(U.ops[0], 'lms.prepay', { id: l.id, amount: Math.round(l.principal * .15 / 1000) * 1000, keep: 'emi', mode: 'UPI', ref: `UT${r.int(1e8, 9e8)}` }); } }
    await as(U.ops[0], 'lms.runDayEnd', {});
    if (day.endsWith('01') || day.slice(8) === '15') await as(U.coll_head[0], 'collections.autoAllocate', {});
    if (day.endsWith('-01')) log(day);
  }
  await as(U.coll_head[0], 'collections.autoAllocate', {});
  // Leave some decisions waiting so every approval screen has work in it.
  const cr = U.credit[0], op = U.ops[0], ch = U.credit_head[0]; let k = 0;
  for (const a of await raw.list(T, 'los', 'applications', { stage: 'Assessment' })) {
    if (k > 5) break; a.hint = 'good'; await put('los', 'applications', a);
    await as(cr, 'los.pullBureau', { id: a.id }); await as(cr, 'los.analyseBank', { id: a.id }); if (a.business) await as(cr, 'los.recordField', { id: a.id, result: 'Positive', person: 'Proprietor', remarks: 'Unit running, stock matches the statement.' });
    await as(cr, 'los.runRules', { id: a.id }); const x = await get('los', 'applications', a.id); k++; if (k <= 2 || x.rules.outcome === 'Decline' || x.rules.eligible < 100000) continue;
    await as(ch, 'los.decide', { id: a.id, action: 'approve', remarks: 'Within policy.' }); await as(cr, 'los.acceptOffer', { id: a.id }); await as(op, 'los.signAgreement', { id: a.id }); if (k === 3) continue;
    await as(op, 'los.verifyAccount', { id: a.id, account: String(r.int(1e9, 9e9)), ifsc: 'DEMO0123456', holder: a.applicant.name }); await as(op, 'los.registerMandate', { id: a.id }); if (k === 4) await as(op, 'los.requestDisbursal', { id: a.id });
  }
  const live = (await raw.list(T, 'lms', 'loans', { status: 'Active' })), withCharge = live.find(l => l.charges.some(c => c.amount + c.gst > c.paid + c.waived)); if (withCharge) await as(U.ops[0], 'lms.requestWaiver', { id: withCharge.id, chargeId: withCharge.charges.find(c => c.amount + c.gst > c.paid + c.waived).id, reason: 'Bank holiday caused the bounce' });
  const npa = live.find(l => l.cls === 'NPA'); if (npa) await as(U.ops[0], 'lms.requestRestructure', { id: npa.id, rate: npa.rate, months: 36, reason: 'Borrower’s shop reopened, can pay a lower EMI' });
  const sett = (await raw.list(T, 'collections', 'cases')).filter(c => c.dpd > 60 && ['Open', 'Legal', 'Promised'].includes(c.status)); for (const c of sett) if (!(await raw.list(T, 'collections', 'settlements', { caseId: c.id })).length) { await as(U.collector[1], 'collections.proposeSettlement', { id: c.id, amount: Math.round((Math.max(c.pos, c.overdue) + c.charges) * .75), validTill: addDays(day, 30), reason: 'One-time offer from the borrower’s family' }); break; }
  for (const [name, company, modules, products, volume, slot] of [['Harsh Vora', 'Suvarna Microfin', ['los', 'lms'], ['BL'], '₹5 Cr to ₹25 Cr', '11:00'], ['Leena Thomas', 'Coastal Credit Co-op', ['crm', 'los', 'lms', 'collections'], ['PL', 'BL'], 'Under ₹5 Cr', '15:00']]) await as(U.admin[0], 'platform.bookDemo', { name, company, email: mail(name).replace('demo.example', 'example.com'), phone: '5555540' + r.int(100, 999), modules, products, volume, date: addDays(day, r.int(2, 6)), slot, lenderType: 'NBFC', consent: true });

  // Keep the shipped file small: recent audit and events only; delivery inbox rows are not needed once delivered.
  const recent = (rows, n) => new Set(rows.sort((a, b) => a.id < b.id ? 1 : -1).slice(0, n).map(x => x.id)); const ev = recent(await raw.list(T, 'platform', 'events'), 250), au = recent(await raw.list(T, 'platform', 'audit'), 350);
  const bad = (await raw.list(T, 'platform', 'events')).filter(e => e.status !== 'done'); if (bad.length) throw new Error('Undelivered events: ' + JSON.stringify(bad[0]));
  return { rows: store.dump().filter(x => x.coll !== 'inbox' && !(x.mod === 'platform' && x.coll === 'events' && !ev.has(x.id)) && !(x.mod === 'platform' && x.coll === 'audit' && !au.has(x.id))), store, engine: E, users };
}
