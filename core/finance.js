// Loan mathematics. Pure functions, shared by server, sandbox and the UI calculators.
import { r2, addMonths, daysBetween, sum } from './util.js';

/** Equated monthly instalment, rounded up to the whole rupee so the last instalment is never larger. */
export function emi(principal, ratePa, months) {
  const r = ratePa / 1200;
  return Math.ceil(r2(r ? principal * r / (1 - Math.pow(1 + r, -months)) : principal / months));
}
/** Largest principal an EMI budget can service. */
export function principalFor(emiAmt, ratePa, months) {
  const r = ratePa / 1200;
  return Math.max(0, Math.floor(r ? emiAmt * (1 - Math.pow(1 + r, -months)) / r : emiAmt * months));
}
/**
 * Reducing-balance schedule. Rows: n, due, from (period start), op (opening), p, i, pp/pi (paid).
 * Give `emiAmt` to hold the EMI and let the tenor fall out of it.
 */
export function schedule({ principal, rate, months, start, day, emiAmt, startN = 1 }) {
  const E = emiAmt || emi(principal, rate, months), rows = [], dd = day || Math.min(28, +start.slice(8, 10));
  let op = r2(principal), from = start;
  for (let k = 1; op > 0 && k <= 600; k++) {
    const due = addMonths(start, k, dd), i = r2(op * rate / 1200);
    let p = r2(E - i);
    if (p <= 0) throw new Error('The EMI does not cover the monthly interest');
    if (p >= op || (!emiAmt && k === months)) p = op;
    rows.push({ n: startN + k - 1, due, from, op, p, i, pp: 0, pi: 0 });
    op = r2(op - p); from = due;
  }
  return rows;
}
/** Annual percentage rate by IRR on what the borrower actually receives and pays (monthly IRR x 12). */
export function apr(netReceived, flows) {
  let lo = 0, hi = 1;
  const pv = r => flows.reduce((s, f, k) => s + f / Math.pow(1 + r, k + 1), 0);
  if (pv(0) <= netReceived) return 0;
  for (let k = 0; k < 100; k++) { const m = (lo + hi) / 2; pv(m) > netReceived ? lo = m : hi = m; }
  return r2((lo + hi) / 2 * 1200);
}
/** Key Facts Statement numbers for an offer. */
export function keyFacts({ amount, rate, months, feePct, insurance = 0, start, gst = 18 }) {
  const rows = schedule({ principal: amount, rate, months, start });
  const fee = r2(amount * feePct / 100), feeGst = r2(fee * gst / 100), net = r2(amount - fee - feeGst - insurance);
  const flows = rows.map(x => r2(x.p + x.i));
  return { amount, rate, months, emi: emi(amount, rate, months), fee, feeGst, insurance, net, interest: sum(rows, x => x.i),
    totalPayable: sum(flows), apr: apr(net, flows), firstDue: rows[0].due, lastDue: rows.at(-1).due, rows };
}
/** Interest earned on one instalment up to and including `date`. abase/afrom hold a mid-period rebase after a prepayment. */
export function accruedOn(row, date) {
  if (date >= row.due) return row.i;
  const from = row.afrom || row.from, base = row.abase || 0;
  if (date <= from) return base;
  return r2(base + (row.i - base) * daysBetween(from, date) / daysBetween(from, row.due));
}
/** Regulatory day-end buckets: SMA-0 1-30, SMA-1 31-60, SMA-2 61-90, NPA beyond 90 days past due. */
export const smaClass = dpd => dpd <= 0 ? 'Standard' : dpd <= 30 ? 'SMA-0' : dpd <= 60 ? 'SMA-1' : dpd <= 90 ? 'SMA-2' : 'NPA';
export const BUCKETS = ['Current', '1-30', '31-60', '61-90', '90+'];
export const bucketOf = dpd => dpd <= 0 ? BUCKETS[0] : dpd <= 30 ? BUCKETS[1] : dpd <= 60 ? BUCKETS[2] : dpd <= 90 ? BUCKETS[3] : BUCKETS[4];
