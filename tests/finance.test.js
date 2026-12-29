import test from 'node:test'; import assert from 'node:assert/strict';
import { emi, schedule, apr, principalFor, keyFacts, smaClass, accruedOn } from '../core/finance.js';
import { sum, addMonths, daysBetween, check, parseCsv, toCsv, inrShort } from '../core/util.js';

test('EMI matches the standard formula', () => { assert.equal(emi(100000, 12, 12), 8885); assert.equal(emi(120000, 0, 12), 10000); });
test('schedule repays exactly the principal and the last instalment is not larger', () => {
  for (const [p, r, m] of [[300000, 14.5, 24], [5000000, 17, 60], [50000, 21, 6], [99999, 12.5, 36]]) {
    const s = schedule({ principal: p, rate: r, months: m, start: '2026-01-31' }); assert.equal(sum(s, x => x.p), p); assert.equal(s.length, m); assert.ok(s.at(-1).p + s.at(-1).i <= emi(p, r, m)); assert.equal(s[0].due, '2026-02-28');
  }
});
test('APR is the IRR on net proceeds and rises with fees', () => {
  const flows = Array(24).fill(emi(200000, 15, 24)); assert.ok(Math.abs(apr(200000, flows) - 15) < .02);
  const k = keyFacts({ amount: 200000, rate: 15, months: 24, feePct: 2, start: '2026-01-10' }); assert.equal(k.fee, 4000); assert.equal(k.feeGst, 720); assert.equal(k.net, 195280); assert.ok(k.apr > 17 && k.apr < 18);
});
test('affordable principal inverts the EMI', () => { const p = principalFor(10000, 16, 36); assert.ok(Math.abs(emi(p, 16, 36) - 10000) <= 1); });
test('asset class boundaries', () => { assert.deepEqual([0, 1, 30, 31, 60, 61, 90, 91].map(smaClass), ['Standard', 'SMA-0', 'SMA-0', 'SMA-1', 'SMA-1', 'SMA-2', 'SMA-2', 'NPA']); });
test('interest accrues evenly and lands on the instalment interest', () => { const r = schedule({ principal: 100000, rate: 12, months: 12, start: '2026-01-10' })[0]; assert.equal(accruedOn(r, r.from), 0); assert.equal(accruedOn(r, r.due), r.i); assert.ok(accruedOn(r, '2026-01-25') < r.i / 1.9); });
test('dates, input checks and CSV', () => {
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29'); assert.equal(daysBetween('2026-02-27', '2026-03-01'), 2);
  assert.throws(() => check({ pan: 'BAD' }, { pan: 'pan' }), /ABCDE1234F/); assert.throws(() => check({ a: -1 }, { a: 'num! >0' }), /more than 0/); assert.deepEqual(check({ a: '5', evil: 1 }, { a: 'num!' }), { a: 5 });
  assert.deepEqual(parseCsv('a,b\n"x, ""y""",2\n'), [{ a: 'x, "y"', b: '2' }]); assert.match(toCsv([{ a: '=cmd()' }], [['a', 'A']]), /'=cmd/); assert.equal(inrShort(12500000), '₹1.25 Cr');
});
