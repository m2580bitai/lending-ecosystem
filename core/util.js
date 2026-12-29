// Dates are 'YYYY-MM-DD' strings, money is rupees rounded to 2 decimals.
export const r2 = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100 + 0;
export const sum = (a, f = x => x) => r2(a.reduce((s, x) => s + (Number(f(x)) || 0), 0));
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

const DAY = 864e5;
const utc = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
const iso = t => new Date(t).toISOString().slice(0, 10);
export const addDays = (d, n) => iso(utc(d) + n * DAY);
export const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / DAY);
export function addMonths(d, n, day) {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + n, want = day || +d.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(Date.UTC(y, m, Math.min(want, last)));
}
export const monthsBetween = (a, b) =>
  (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7)) - (+b.slice(8, 10) < +a.slice(8, 10) ? 1 : 0);
export const isMonthEnd = d => addDays(d, 1).slice(8) === '01';
/** Clock time in India, whatever the host's time zone. */
export function istNow(ms = Date.now()) {
  const s = new Date(ms + 5.5 * 36e5).toISOString();
  return { date: s.slice(0, 10), time: s.slice(11, 16), stamp: s.slice(0, 19) };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fmtDate = d => !d ? '–' : `${+d.slice(8, 10)} ${MON[+d.slice(5, 7) - 1]} ${d.slice(0, 4)}`;
export const fmtMonth = d => `${MON[+d.slice(5, 7) - 1]} ${d.slice(2, 4)}`;
export const inr = (n, dec) => {
  if (n == null || isNaN(n)) return '–';
  const frac = dec ?? (Math.round(n * 100) % 100 ? 2 : 0);
  return (n < 0 ? '−₹' : '₹') + Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: frac, maximumFractionDigits: frac });
};
export const inrShort = n => {
  const a = Math.abs(n), s = n < 0 ? '−₹' : '₹', t = (v, u) => s + (v >= 100 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)).replace(/\.0+$|(\.\d)0$/, '$1') + ' ' + u;
  return a >= 1e7 ? t(a / 1e7, 'Cr') : a >= 1e5 ? t(a / 1e5, 'L') : s + Math.round(a).toLocaleString('en-IN');
};

/** FNV-1a: stable pseudo-random numbers from a string, for sandbox adapters and seeds. */
export function hash(str) { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
export function rng(seed) {
  let a = hash(seed);
  const f = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  f.int = (lo, hi) => lo + Math.floor(f() * (hi - lo + 1));
  f.pick = a => a[Math.floor(f() * a.length)];
  f.weighted = pairs => { let t = f() * pairs.reduce((s, p) => s + p[1], 0); for (const [v, w] of pairs) if ((t -= w) < 0) return v; return pairs[0][0]; };
  return f;
}

export class AppError extends Error { constructor(msg, code = 'invalid') { super(msg); this.code = code; } }
export const fail = (msg, code) => { throw new AppError(msg, code); };

// Numbers starting with 5 are never issued in India; they are accepted so sample data can use them safely.
const PATTERNS = {
  phone: [/^[5-9]\d{9}$/, 'must be a 10-digit mobile number'],
  email: [/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/, 'must be a valid email address'],
  pan: [/^[A-Z]{5}\d{4}[A-Z]$/, 'must look like ABCDE1234F'],
  gstin: [/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/, 'must be a 15-character GSTIN'],
  ifsc: [/^[A-Z]{4}0[A-Z\d]{6}$/, 'must be an 11-character IFSC'],
  pin: [/^[1-9]\d{5}$/, 'must be a 6-digit PIN code'],
  last4: [/^\d{4}$/, 'must be the last 4 digits only'],
  date: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'must be a date'],
  time: [/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time'],
};
/**
 * Validate and pick known fields. Spec: {amount:'num! >0 <=5000000', name:'str!', pan:'pan', stage:['A','B']}.
 * '!' = required. Unknown fields are dropped so callers cannot write fields they should not.
 */
export function check(input, spec) {
  const out = {};
  for (const [k, rule] of Object.entries(spec)) {
    let v = input?.[k];
    const label = k.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, c => c.toUpperCase());
    if (Array.isArray(rule)) {
      if (v === undefined || v === '' || v === null) continue;
      if (!rule.includes(v)) fail(`${label} must be one of ${rule.join(', ')}`);
      out[k] = v; continue;
    }
    const [head, ...tests] = rule.split(' '), req = head.endsWith('!'), type = head.replace('!', '');
    if (typeof v === 'string') v = v.trim();
    if (v === undefined || v === null || v === '') { if (req) fail(`${label} is required`); if (v !== undefined) out[k] = type === 'num' ? null : ''; continue; }
    if (type === 'num') {
      v = Number(v); if (!isFinite(v)) fail(`${label} must be a number`);
      for (const t of tests) {
        const [, op, n] = t.match(/^([<>]=?)(.+)$/);
        if (!(op === '>' ? v > n : op === '>=' ? v >= n : op === '<' ? v < n : v <= n)) fail(`${label} must be ${{ '>': 'more than', '>=': 'at least', '<': 'less than', '<=': 'at most' }[op]} ${(+n).toLocaleString('en-IN')}`);
      }
    } else if (type === 'bool') v = v === true || v === 'true';
    else if (type === 'arr') { if (!Array.isArray(v)) fail(`${label} must be a list`); }
    else {
      if (typeof v !== 'string') fail(`${label} must be text`);
      if (v.length > 2000) fail(`${label} is too long`);
      if (PATTERNS[type]) { if (/pan|gstin|ifsc/.test(type)) v = v.toUpperCase(); if (!PATTERNS[type][0].test(v)) fail(`${label} ${PATTERNS[type][1]}`); }
    }
    out[k] = v;
  }
  return out;
}

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const clean = rows.filter(r => r.some(c => c.trim()));
  if (clean.length < 2) return [];
  const head = clean[0].map(h => h.trim());
  return clean.slice(1).map(r => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? '').trim()])));
}
export function toCsv(rows, cols) {
  // A leading = + - @ would run as a formula when opened in Excel, so it is quoted off.
  const esc = v => { let s = v == null ? '' : String(v); if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.map(c => esc(c[1])).join(','), ...rows.map(r => cols.map(c => esc(typeof c[0] === 'function' ? c[0](r) : r[c[0]])).join(','))].join('\n');
}
