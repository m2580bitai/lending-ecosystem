// CRM: leads, follow-ups, campaigns and partners. Hands qualified leads to LOS with 'lead.converted'.
import { check, fail, sum, clamp } from './util.js';
import { emi, principalFor } from './finance.js';

export const LEAD_STAGES = ['New', 'Contacted', 'Qualified', 'Documents', 'Converted', 'Lost'];
export const SOURCES = ['Website', 'Google Ads', 'Meta Ads', 'Partner', 'Referral', 'Walk-in', 'Call centre', 'Existing customer'];
export const LOST = ['Not interested', 'Low income', 'Went to competitor', 'Rate too high', 'Not reachable', 'Duplicate', 'Out of service area'];
export const PURPOSES = { PL: ['Medical', 'Wedding', 'Education', 'Home renovation', 'Travel', 'Debt consolidation', 'Other'], BL: ['Working capital', 'Equipment', 'Inventory', 'Expansion', 'Debt consolidation', 'Other'] };
export const LIMITS = { PL: { min: 50000, max: 2500000, tmin: 6, tmax: 60, rate: 15 }, BL: { min: 100000, max: 7500000, tmin: 12, tmax: 60, rate: 17.5 } };
const leadSpec = {
  product: ['PL', 'BL'], name: 'str!', phone: 'phone!', email: 'email', city: 'str', businessName: 'str', amount: 'num! >=10000 <=100000000', tenor: 'num >=3 <=120',
  purpose: 'str', source: SOURCES, campaignId: 'str', partnerId: 'str', owner: 'str', employment: ['Salaried', 'Self-employed', 'Business'],
  monthlyIncome: 'num >=0', turnover: 'num >=0', vintageMonths: 'num >=0', existingEmi: 'num >=0', nextActionAt: 'date',
};

export function scoreLead(l) {
  const why = []; let s = 30; const add = (n, t) => { s += n; why.push([n, t]); };
  const monthly = l.product === 'BL' ? (l.turnover || 0) * 0.12 / 12 : l.monthlyIncome || 0;
  if (monthly) {
    const load = ((l.existingEmi || 0) + emi(l.amount, LIMITS[l.product].rate, l.tenor || 36)) / monthly;
    load <= .4 ? add(25, 'Comfortable repayment capacity') : load <= .55 ? add(12, 'Moderate repayment capacity') : add(-15, 'EMI is heavy for the stated income');
  } else add(-5, 'Income not captured');
  if (l.product === 'BL') l.vintageMonths >= 36 ? add(15, '3+ years in business') : l.vintageMonths >= 24 ? add(8, '2+ years in business') : add(-10, 'Young or unknown business vintage');
  else if (l.employment === 'Salaried') add(12, 'Salaried');
  if (['Referral', 'Existing customer', 'Walk-in'].includes(l.source)) add(12, `High-intent source: ${l.source}`); else if (l.source === 'Partner') add(6, 'Partner sourced');
  if (l.email) add(4, 'Email available');
  if (['Qualified', 'Documents', 'Converted'].includes(l.stage)) add(12, 'Qualified by sales');
  return { score: clamp(s, 1, 99), why };
}
export function indicativeOffer(l) {
  const lim = LIMITS[l.product], monthly = l.product === 'BL' ? (l.turnover || 0) * 0.12 / 12 : l.monthlyIncome || 0, months = clamp(l.tenor || 36, lim.tmin, lim.tmax);
  const room = Math.max(0, monthly * 0.5 - (l.existingEmi || 0)), max = Math.floor(clamp(principalFor(room, lim.rate, months), 0, lim.max) / 5000) * 5000;
  const amount = Math.min(l.amount, max);
  return { eligible: max >= lim.min && !!monthly, max, amount, months, rate: lim.rate, emi: amount ? emi(amount, lim.rate, months) : 0 };
}
const rescore = l => Object.assign(l, { score: scoreLead(l).score });
const act = async (ctx, leadId, type, note, extra = {}) => ctx.db.put('activities', { id: await ctx.nextId('AC'), leadId, type, note, by: ctx.user.name, at: ctx.now.stamp, ...extra });

async function create(ctx, v, how) {
  if (!v.product) fail('Product is required');
  const dup = (await ctx.db.list('leads', { phone: v.phone })).find(l => l.stage !== 'Lost' && l.product === v.product);
  const lead = rescore({ ...v, id: await ctx.nextId('LD'), tenor: v.tenor || 36, source: v.source || 'Walk-in', stage: 'New', createdAt: ctx.now.stamp, stageAt: ctx.now.stamp, duplicateOf: dup?.id || null, consent: v.consentAt ? { at: v.consentAt, via: how } : null });
  delete lead.consentAt;
  await ctx.db.put('leads', lead); await act(ctx, lead.id, 'System', `Lead created (${how})`);
  return lead;
}
const setStage = (ctx, l, stage) => rescore(Object.assign(l, { stage, stageAt: ctx.now.stamp }));
const closeTasks = async (ctx, leadId) => { for (const t of await ctx.db.list('tasks', { leadId })) if (!t.done) await ctx.db.put('tasks', { ...t, done: true, doneAt: ctx.now.stamp }); };
const open = l => !['Converted', 'Lost'].includes(l.stage);

export default {
  roles: ['sales'],
  queries: {
    dashboard: { run: async ctx => {
      const leads = await ctx.db.list('leads'), tasks = await ctx.db.list('tasks', { done: false }), people = await ctx.people(['sales']);
      const reached = s => leads.filter(l => LEAD_STAGES.indexOf(l.stage === 'Lost' ? l.lostFrom || 'New' : l.stage) >= LEAD_STAGES.indexOf(s)).length;
      const by = (key, vals) => vals.map(v => { const x = leads.filter(l => l[key] === (v.id || v)); return { key: v.name || v, leads: x.length, converted: x.filter(l => l.stage === 'Converted').length, disbursed: x.filter(l => l.loanAmount).length, amount: sum(x, l => l.loanAmount || 0) }; });
      const months = [...new Set(leads.map(l => l.createdAt.slice(0, 7)))].sort().slice(-12);
      return { total: leads.length, open: leads.filter(open).length, unassigned: leads.filter(l => open(l) && !l.owner).length, newToday: leads.filter(l => l.createdAt.slice(0, 10) === ctx.today).length,
        pipeline: sum(leads.filter(open), l => l.amount), converted: leads.filter(l => l.stage === 'Converted').length, disbursedAmount: sum(leads, l => l.loanAmount || 0), disbursedCount: leads.filter(l => l.loanAmount).length,
        overdueTasks: tasks.filter(t => t.due < ctx.today).length, todayTasks: tasks.filter(t => t.due === ctx.today).length,
        funnel: [...LEAD_STAGES.slice(0, 5).map(s => ({ key: s === 'New' ? 'All leads' : s, n: reached(s) })), { key: 'Disbursed', n: leads.filter(l => l.loanAmount).length }],
        bySource: by('source', SOURCES).filter(x => x.leads), byOwner: by('owner', people), monthly: months.map(m => ({ key: m, n: leads.filter(l => l.createdAt.startsWith(m)).length })),
        lost: LOST.map(r => ({ key: r, n: leads.filter(l => l.lostReason === r).length })).filter(x => x.n) };
    } },
    leads: { run: async ctx => ({ rows: (await ctx.db.list('leads')).sort((a, b) => a.createdAt < b.createdAt ? 1 : -1), people: await ctx.people(['sales']) }) },
    lead: { run: async (ctx, { id }) => {
      const lead = await ctx.load('leads', id, 'Lead'), byId = (a, b) => a.at < b.at || (a.at === b.at && +a.id.slice(3) < +b.id.slice(3)) ? 1 : -1;
      return { lead, scoring: scoreLead(lead), offer: indicativeOffer(lead), activities: (await ctx.db.list('activities', { leadId: id })).sort(byId), tasks: (await ctx.db.list('tasks', { leadId: id })).sort((a, b) => a.due < b.due ? -1 : 1),
        people: await ctx.people(['sales']), campaign: lead.campaignId && await ctx.db.get('campaigns', lead.campaignId), partner: lead.partnerId && await ctx.db.get('partners', lead.partnerId), losEnabled: ctx.tenant.modules.includes('los') };
    } },
    tasks: { run: async ctx => { const names = new Map((await ctx.db.list('leads')).map(l => [l.id, l])); return { today: ctx.today, rows: (await ctx.db.list('tasks')).map(t => ({ ...t, lead: names.get(t.leadId)?.name, phone: names.get(t.leadId)?.phone })).sort((a, b) => a.due < b.due ? -1 : 1) }; } },
    campaigns: { run: async ctx => { const leads = await ctx.db.list('leads'); return (await ctx.db.list('campaigns')).map(c => { const x = leads.filter(l => l.campaignId === c.id), d = x.filter(l => l.loanAmount); return { ...c, leads: x.length, converted: x.filter(l => l.stage === 'Converted').length, disbursed: d.length, amount: sum(d, l => l.loanAmount), cpl: x.length ? c.spend / x.length : null, cpd: d.length ? c.spend / d.length : null }; }); } },
    partners: { run: async ctx => { const leads = await ctx.db.list('leads'); return (await ctx.db.list('partners')).map(p => { const x = leads.filter(l => l.partnerId === p.id), amount = sum(x, l => l.loanAmount || 0); return { ...p, leads: x.length, converted: x.filter(l => l.stage === 'Converted').length, disbursed: x.filter(l => l.loanAmount).length, amount, payout: Math.round(amount * p.payoutPct / 100), due: Math.round(amount * p.payoutPct / 100) - (p.paid || 0) }; }); } },
  },
  commands: {
    createLead: { run: async (ctx, inp) => {
      const v = check(inp, leadSpec); if (ctx.user.role === 'sales' && !v.owner) v.owner = ctx.user.id;
      const l = await create(ctx, { ...v, consentAt: inp.consent ? ctx.now.stamp : null }, 'entered by sales'); await ctx.audit('Lead created', l.id, l.name); return { id: l.id, duplicateOf: l.duplicateOf };
    } },
    // Borrower-facing application form.
    apply: { roles: ['public'], run: async (ctx, inp) => {
      ctx.need(inp?.consent === true, 'Consent is required to process your application');
      const v = check({ ...inp, source: 'Website', owner: undefined, partnerId: undefined, campaignId: undefined }, { ...leadSpec, monthlyIncome: inp.product === 'BL' ? 'num' : 'num! >0', turnover: inp.product === 'BL' ? 'num! >0' : 'num' });
      const l = await create(ctx, { ...v, consentAt: ctx.now.stamp }, 'online application'); await ctx.audit('Online application', l.id, l.name);
      const o = indicativeOffer(l); return { id: l.id, offer: { eligible: o.eligible, amount: o.amount, months: o.months, rate: o.rate, emi: o.emi } };
    } },
    importLeads: { run: async (ctx, { rows }) => {
      ctx.need(Array.isArray(rows) && rows.length, 'The file has no rows'); ctx.need(rows.length <= 2000, 'Import at most 2,000 leads at a time');
      const errors = []; let ok = 0;
      for (const [i, r] of rows.entries()) try { await create(ctx, check(r, leadSpec), 'imported'); ok++; } catch (e) { errors.push({ row: i + 2, error: e.message }); }
      await ctx.audit('Leads imported', '', `${ok} added, ${errors.length} rejected`); return { ok, errors };
    } },
    updateLead: { run: async (ctx, inp) => {
      const l = await ctx.load('leads', inp.id, 'Lead'); if (l.stage === 'Converted') fail('This lead is with LOS. Edit the application there.');
      const v = check({ ...l, ...inp }, leadSpec); await ctx.db.put('leads', rescore({ ...l, ...v })); await ctx.audit('Lead updated', l.id);
    } },
    assign: { run: async (ctx, { ids, owner }) => {
      const name = await ctx.userName(owner); ctx.need(name !== '–', 'Choose who to assign to');
      for (const id of ids || []) { const l = await ctx.load('leads', id, 'Lead'); l.owner = owner; await ctx.db.put('leads', l); await act(ctx, id, 'System', `Assigned to ${name}`); }
      await ctx.audit('Leads assigned', (ids || []).join(', ').slice(0, 80), name);
    } },
    setStage: { run: async (ctx, { id, stage }) => {
      ctx.need(LEAD_STAGES.slice(0, 4).includes(stage), 'Use Convert or Mark lost for that stage'); const l = await ctx.load('leads', id, 'Lead'); if (l.stage === 'Converted') fail('This lead is already with LOS');
      const from = l.stage; await ctx.db.put('leads', Object.assign(setStage(ctx, l, stage), { lostReason: null })); await act(ctx, id, 'Stage', `${from} to ${stage}`); await ctx.audit('Lead stage changed', id, stage);
    } },
    logActivity: { run: async (ctx, inp) => {
      const v = check(inp, { leadId: 'str!', type: ['Call', 'WhatsApp', 'Email', 'Meeting', 'Note'], outcome: 'str', note: 'str', followUp: 'date' }), l = await ctx.load('leads', v.leadId, 'Lead');
      ctx.need(v.type, 'Type is required'); ctx.need(v.note || v.outcome, 'Add an outcome or a note');
      await act(ctx, l.id, v.type, v.note || '', { outcome: v.outcome });
      if (l.stage === 'New' && v.type !== 'Note') setStage(ctx, l, 'Contacted');
      if (v.followUp) { l.nextActionAt = v.followUp; await ctx.db.put('tasks', { id: await ctx.nextId('TK'), leadId: l.id, title: `Follow up: ${v.outcome || v.type}`, due: v.followUp, owner: l.owner || ctx.user.id, done: false }); }
      l.lastTouch = ctx.now.stamp; await ctx.db.put('leads', l); await ctx.audit(`${v.type} logged`, l.id, v.outcome || '');
    } },
    addTask: { run: async (ctx, inp) => { const v = check(inp, { leadId: 'str!', title: 'str!', due: 'date!' }), l = await ctx.load('leads', v.leadId, 'Lead'); await ctx.db.put('tasks', { id: await ctx.nextId('TK'), ...v, owner: l.owner || ctx.user.id, done: false }); } },
    completeTask: { run: async (ctx, { id }) => { const t = await ctx.load('tasks', id, 'Task'); await ctx.db.put('tasks', { ...t, done: !t.done, doneAt: ctx.now.stamp }); if (!t.done) await act(ctx, t.leadId, 'Task', `Done: ${t.title}`); } },
    recordConsent: { run: async (ctx, { id, via }) => { const l = await ctx.load('leads', id, 'Lead'); l.consent = { at: ctx.now.stamp, via: via || 'recorded call' }; await ctx.db.put('leads', l); await act(ctx, id, 'Consent', `Consent recorded (${l.consent.via})`); await ctx.audit('Consent recorded', id); } },
    markLost: { run: async (ctx, { id, reason }) => { ctx.need(LOST.includes(reason), 'Choose a reason'); const l = await ctx.load('leads', id, 'Lead'); if (l.stage === 'Converted') fail('This lead is already with LOS'); l.lostFrom = l.stage; setStage(ctx, l, 'Lost'); l.lostReason = reason; await ctx.db.put('leads', l); await closeTasks(ctx, id); await act(ctx, id, 'Stage', `Lost: ${reason}`); await ctx.audit('Lead lost', id, reason); } },
    convert: { run: async (ctx, { id }) => {
      const l = await ctx.load('leads', id, 'Lead'); if (!open(l)) fail(`Lead is already ${l.stage.toLowerCase()}`);
      ctx.need(l.consent, 'Record the customer’s consent before sending their data for credit assessment');
      ctx.need(l.product === 'PL' ? l.monthlyIncome : l.turnover, l.product === 'PL' ? 'Add monthly income first' : 'Add annual turnover first');
      ctx.need(l.product !== 'BL' || l.businessName, 'Add the business name first');
      setStage(ctx, l, 'Converted'); await ctx.db.put('leads', l); await closeTasks(ctx, id); await act(ctx, id, 'Stage', 'Sent to LOS'); await ctx.audit('Lead converted', id, l.name);
      await ctx.emit('lead.converted', { leadId: l.id, product: l.product, name: l.name, phone: l.phone, email: l.email, city: l.city, businessName: l.businessName, amount: l.amount, tenor: l.tenor, purpose: l.purpose, employment: l.employment, monthlyIncome: l.monthlyIncome, turnover: l.turnover, vintageMonths: l.vintageMonths, existingEmi: l.existingEmi, source: l.source, consentAt: l.consent.at });
    } },
    saveCampaign: { run: async (ctx, inp) => { const v = check(inp, { id: 'str', name: 'str!', channel: SOURCES, spend: 'num! >=0', start: 'date!', end: 'date', status: ['Running', 'Paused', 'Ended'] }), id = v.id || await ctx.nextId('CP'); await ctx.db.put('campaigns', { ...(v.id && await ctx.db.get('campaigns', v.id)), status: 'Running', ...v, id }); await ctx.audit('Campaign saved', id, v.name); return { id }; } },
    savePartner: { run: async (ctx, inp) => { const v = check(inp, { id: 'str', name: 'str!', contact: 'str', phone: 'phone', city: 'str', payoutPct: 'num! >=0 <=10', status: ['Active', 'Paused'] }), id = v.id || await ctx.nextId('PR'); await ctx.db.put('partners', { ...(v.id && await ctx.db.get('partners', v.id)), status: 'Active', ...v, id }); await ctx.audit('Partner saved', id, v.name); return { id }; } },
    payPartner: { run: async (ctx, inp) => { const v = check(inp, { id: 'str!', amount: 'num! >0', ref: 'str!' }), p = await ctx.load('partners', v.id, 'Partner'), earned = Math.round(sum(await ctx.db.list('leads', { partnerId: p.id }), l => l.loanAmount || 0) * p.payoutPct / 100); ctx.need((p.paid || 0) + v.amount <= earned, 'That is more than the payout due'); p.paid = (p.paid || 0) + v.amount; p.payments = [...(p.payments || []), { at: ctx.today, amount: v.amount, ref: v.ref }]; await ctx.db.put('partners', p); await ctx.audit('Partner payout', p.id, `₹${v.amount} ref ${v.ref}`); } },
  },
  on: {
    'application.updated': async (ctx, p) => {
      if (!p.leadId) return; const l = await ctx.db.get('leads', p.leadId); if (!l) return;
      l.appId = p.appId; l.losStage = p.stage; if (p.loanAmount) l.loanAmount = p.loanAmount;
      await ctx.db.put('leads', l); await act(ctx, l.id, 'LOS', p.note || `Application ${p.appId}: ${p.stage}`);
    },
    'loan.booked': async (ctx, p) => { const l = p.leadId && await ctx.db.get('leads', p.leadId); if (!l) return; l.loanId = p.loanId; await ctx.db.put('leads', l); },
  },
};
