// SANDBOX ADAPTERS. They return stable made-up results derived from the input, so journeys can be run end to end
// without vendor contracts. To go live, replace each function body with a call to your vendor and keep the shape.
import { rng, addMonths } from './util.js';

export const SANDBOX = true;

export async function bureauReport({ pan, today, hint }) {
  const r = rng('bureau' + pan), tier = hint || r.weighted([['good', 62], ['fair', 26], ['poor', 12]]);
  const score = tier === 'good' ? r.int(748, 832) : tier === 'fair' ? r.int(690, 747) : r.int(560, 672);
  const active = r.int(tier === 'good' ? 0 : 1, tier === 'poor' ? 6 : 4);
  const accounts = Array.from({ length: active }, () => { const type = r.pick(['Credit card', 'Two-wheeler loan', 'Personal loan', 'Consumer durable', 'Home loan', 'Business loan']), sanctioned = r.int(3, 40) * (type === 'Home loan' ? 100000 : 10000);
    return { type, lender: `Lender ${r.pick(['A', 'B', 'C', 'D', 'E'])}`, sanctioned, outstanding: Math.round(sanctioned * r() / 100) * 100, emi: Math.round(sanctioned * (type === 'Home loan' ? .009 : type === 'Credit card' ? .02 : .035) / 10) * 10, opened: addMonths(today, -r.int(4, 48)), dpdMax: tier === 'poor' && r() < .5 ? r.pick([30, 60, 90]) : 0 }; });
  return { ref: `BR${r.int(1e7, 9e7)}`, score, tier, accounts, activeLoans: active, monthlyEmi: accounts.reduce((s, a) => s + a.emi, 0), enquiries90d: tier === 'poor' ? r.int(4, 10) : r.int(0, 4), maxDpd12m: Math.max(0, ...accounts.map(a => a.dpdMax)), writeOffs: tier === 'poor' && r() < .25 ? 1 : 0, vintageMonths: r.int(14, 130), pulledAt: today };
}
export async function bankAnalysis({ pan, declaredMonthly, product, today }) {
  const r = rng('bank' + pan), base = declaredMonthly * (product === 'BL' ? 1 : 1) * (0.88 + r() * 0.2);
  const months = Array.from({ length: 6 }, (_, k) => { const credits = Math.round(base * (0.9 + r() * 0.22) / 100) * 100, avg = Math.round(credits * (0.12 + r() * 0.25) / 100) * 100; return { month: addMonths(today, k - 6, 1).slice(0, 7), credits, avgBalance: avg, bounces: r() < .07 ? 1 : 0 }; });
  const mean = f => Math.round(months.reduce((s, m) => s + f(m), 0) / 6);
  return { ref: `BS${r.int(1e7, 9e7)}`, source: 'Account aggregator', months, avgCredits: mean(m => m.credits), avgBalance: mean(m => m.avgBalance), bounces: months.reduce((s, m) => s + m.bounces, 0), salaryDetected: product === 'PL', analysedAt: today };
}
export async function verifyPan({ pan, name }) { return { ok: true, nameMatch: 88 + rng('pan' + pan + name).int(0, 12), ref: `PN${rng(pan).int(1e6, 9e6)}` }; }
export async function verifyAadhaar({ last4 }) { return { ok: true, method: 'DigiLocker', masked: `XXXX XXXX ${last4}`, ref: `AD${rng(last4).int(1e6, 9e6)}` }; }
export async function verifyBusiness({ gstin, udyam }) { return { ok: true, gstStatus: 'Active', filing: 'Filed on time in 11 of last 12 months', ref: `GS${rng((gstin || '') + (udyam || '')).int(1e6, 9e6)}` }; }
export async function pennyDrop({ account, ifsc, name }) { return { ok: true, nameAtBank: name.toUpperCase(), nameMatch: 90 + rng(account + ifsc).int(0, 10), utr: `PD${rng(account).int(1e8, 9e8)}` }; }
export async function registerMandate({ account, maxAmount }) { return { umrn: `VEDX${String(rng('um' + account).int(1e9, 9e9))}`, maxAmount, status: 'Active' }; }
export async function payout({ appId }) { return { utr: `VEDP${rng('po' + appId).int(1e9, 9e9)}` }; }
