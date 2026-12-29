// Shared interface pieces: page shell, tables, forms, dialogs, charts.
import { html, render, useState, useEffect, useMemo, useRef } from '../vendor/preact-htm.js';
import { call, href, route, local, LIVE, SINGLE, auth, resetSandbox, saveFile, progress, setApp, setUser, signedIn, signOut } from './client.js';
import { ModuleSite, SignIn } from './module-site.js';
import { inr, inrShort, fmtDate, fmtMonth, toCsv, parseCsv } from '../core/util.js';
export { html, render, useState, useEffect, useMemo, useRef, call, href, route, local, LIVE, saveFile, inr, inrShort, fmtDate, fmtMonth };

export const MODS = { crm: ['CRM', 'Leads and sales'], los: ['LOS', 'Loan origination'], lms: ['LMS', 'Loan management'], collections: ['Collections', 'Recovery'], admin: ['Admin', 'Workspace settings'] };
export const PRODUCT = { PL: 'Personal loan', BL: 'Business loan' };
export const pct = (n, d = 1) => n == null || isNaN(n) ? '–' : `${(n * 100).toFixed(d)}%`;
export const when = s => !s ? '–' : `${fmtDate(s)}${s.length > 10 ? `, ${s.slice(11, 16)}` : ''}`;
export const plural = (n, w, ws = w + 's') => `${n.toLocaleString('en-IN')} ${n === 1 ? w : ws}`;

// ---- small global state: toast, dialog, data version ----
const bus = { subs: new Set(), toast: null, dialog: null, v: 0 }, ping = () => bus.subs.forEach(f => f({}));
const useBus = () => { const [, f] = useState(); useEffect(() => { bus.subs.add(f); return () => bus.subs.delete(f); }, []); return bus; };
let tt; export const toast = (text, bad) => { bus.toast = { text, bad }; ping(); clearTimeout(tt); tt = setTimeout(() => { bus.toast = null; ping(); }, bad ? 7000 : 3500); };
export const dialog = d => { bus.dialog = d; ping(); };
export const close = () => dialog(null);
export async function run(action, input, ok) { try { const r = await call(action, input); bus.v++; ping(); if (ok) toast(typeof ok === 'function' ? ok(r) : ok); return r ?? true; } catch (e) { toast(e.message + (!LIVE && /different person|role does not/.test(e.message) ? '. Switch user at the top right to continue.' : ''), true); return null; } }
export function useQuery(action, input) {
  const b = useBus(), [s, set] = useState({}), key = action + JSON.stringify(input || {}), last = useRef();
  useEffect(() => { let on = true; const fresh = last.current !== key; last.current = key; if (fresh) set({}); call(action, input).then(data => on && set({ data }), e => on && set({ error: e.message })); return () => { on = false; }; }, [key, b.v]);
  return s;
}
export const Loading = ({ q }) => q.error ? html`<h1>${/role/.test(q.error) ? 'This page is not part of your role' : 'This could not be opened'}</h1><p class="empty">${/role/.test(q.error) ? (LIVE ? 'Ask your administrator if you need access.' : 'Choose another user under “Working as” to continue. The administrator can see everything.') : q.error}</p>` : html`<p class="empty" role="status"><${Progress} /></p>`;
const Progress = () => { const [t, f] = useState(progress.text); useEffect(() => { progress.listeners.add(f); return () => progress.listeners.delete(f); }, []); return t && !LIVE ? t : 'Loading'; };

// ---- marks ----
/** Four bricks laid around one centre: the four modules and the loan they share. */
export const Mark = ({ size = 28, on }) => html`<svg width=${size} height=${size} viewBox="0 0 30 30" aria-hidden="true">${[['crm', 0, 0, 19, 9], ['los', 21, 0, 9, 19], ['lms', 11, 21, 19, 9], ['collections', 0, 11, 9, 19]].map(([m, x, y, w, h]) => html`<rect x=${x} y=${y} width=${w} height=${h} fill=${on === 'mono' ? 'currentColor' : `var(--${m})`} />`)}<rect x="11" y="11" width="8" height="8" fill="#f5a800" /></svg>`;
const TONE = { good: 'Verified Success Active Kept Approved Disbursed Converted Closed Paid Resolved Standard Running Done done pass Approve Positive Won Confirmed Foreclosed Current A', warn: 'SMA-0 SMA-1 Refer refer Pending Proposed Presented Promised Uploaded Planned Neutral pending Settlement Contacted Qualified Documents Open B C 1-30 31-60 Part skipped', bad: 'SMA-2 NPA Rejected Bounced Broken Lost Decline fail failed Written Withdrawn Legal Negative Dropped 61-90 90+ D' };
const toneOf = s => { const w = String(s).split(' ')[0]; for (const [t, l] of Object.entries(TONE)) if (l.split(' ').includes(w)) return t; return 'plain'; };
export const Badge = ({ s, tone }) => s == null || s === '' ? '–' : html`<span class="badge ${tone || toneOf(s)}">${s}</span>`;
export const Stats = ({ items }) => html`<div class="stats">${items.filter(Boolean).map(([label, value, note, link]) => html`<div><span>${label}</span><b>${value}</b>${note && html`<small>${link ? html`<a href=${link}>${note}</a>` : note}</small>`}</div>`)}</div>`;
export const Facts = ({ rows }) => html`<dl class="facts">${rows.filter(Boolean).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v == null || v === '' ? '–' : v}</dd></div>`)}</dl>`;
export const Panel = ({ title, action, children, cls = '' }) => html`<section class="panel ${cls}">${title && html`<header><h2>${title}</h2>${action}</header>`}${children}</section>`;
export const Head = ({ title, sub, back, children }) => html`<div class="head"><div>${back && html`<a class="back" href=${back[0]}>${back[1]}</a>`}<h1>${title}</h1>${sub && html`<p>${sub}</p>`}</div><div class="acts">${children}</div></div>`;
export const Btn = ({ on, kind = '', children, busy, ...p }) => { const [b, set] = useState(false); return html`<button type="button" class="btn ${kind}" disabled=${b || p.disabled} ...${p} onClick=${async e => { set(true); try { await on(e); } finally { set(false); } }}>${children}</button>`; };
export const Tabs = ({ items, value, on }) => html`<div class="tabs" role="tablist">${items.filter(Boolean).map(([k, t, n]) => html`<button type="button" role="tab" aria-selected=${k === value} onClick=${() => on(k)}>${t}${n ? html` <i>${n}</i>` : ''}</button>`)}</div>`;
export const Log = ({ rows }) => rows.length ? html`<ol class="log">${rows.map(r => html`<li><time>${when(r.at)}</time><div><b>${r.title}</b>${r.text && html`<p>${r.text}</p>`}<small>${r.by || ''}</small></div></li>`)}</ol>` : html`<p class="empty">Nothing recorded yet.</p>`;
export const Steps = ({ items, at, ended }) => html`<ol class="steps">${items.map((s, i) => html`<li class=${i < at || (ended && i === at) ? 'done' : i === at ? 'now' : ''} aria-current=${i === at ? 'step' : null}>${s}</li>`)}</ol>`;

// ---- table ----
/** cols: {k, t (title), r (render), v (value for sort, search and CSV), num, link(row)}; filters: [{k, t, v?}] build their choices from the rows. */
export function Table({ rows, cols, filters = [], search = true, sort, csv, pick, bulk, empty = 'Nothing here yet.', size = 25, id = 'q', init = {} }) {
  const [q, setQ] = useState(''), [f, setF] = useState(init), [s, setS] = useState(sort || null), [page, setPage] = useState(0), [sel, setSel] = useState(new Set());
  const val = (c, r) => c.v ? c.v(r) : r[c.k], cell = c => c.filter || (r => r[c.k]);
  const shown = useMemo(() => { let x = rows; for (const g of filters) if (f[g.k]) x = x.filter(r => String((g.v || cell(g))(r)) === f[g.k]); if (q) { const n = q.toLowerCase(); x = x.filter(r => cols.some(c => String(val(c, r) ?? '').toLowerCase().includes(n)) || Object.values(r).some(v => typeof v === 'string' && v.toLowerCase().includes(n))); } if (s) { const c = cols.find(c => c.k === s[0]); if (c) x = [...x].sort((a, b) => { const A = val(c, a) ?? '', B = val(c, b) ?? ''; return (A < B ? -1 : A > B ? 1 : 0) * s[1]; }); } return x; }, [rows, q, f, s]);
  const pages = Math.max(1, Math.ceil(shown.length / size)), p = Math.min(page, pages - 1), view = shown.slice(p * size, p * size + size), ids = [...sel].filter(i => shown.some(r => r.id === i)), all = view.length > 0 && view.every(r => sel.has(r.id));
  const flip = (list, on) => { const n = new Set(sel); list.forEach(i => on ? n.add(i) : n.delete(i)); setSel(n); };
  return html`<div class="tbl">
    ${(search || filters.length > 0 || csv) && html`<div class="bar">
      ${search && html`<input type="search" id=${id} aria-label="Search" placeholder="Search" value=${q} onInput=${e => { setQ(e.target.value); setPage(0); }} />`}
      ${filters.map(g => html`<select id=${`${id}-${g.k}`} aria-label=${g.t} value=${f[g.k] || ''} onChange=${e => { setF({ ...f, [g.k]: e.target.value }); setPage(0); }}><option value="">${g.t}: all</option>${(g.opts || [...new Set(rows.map(g.v || cell(g)).filter(v => v != null && v !== ''))].sort()).map(o => html`<option value=${String(o)}>${g.name ? g.name(o) : o}</option>`)}</select>`)}
      <span class="count">${plural(shown.length, 'row')}</span>
      ${csv && html`<${Btn} kind="quiet" on=${async () => { try { toast(await saveFile(`${csv}.csv`, toCsv(shown, cols.filter(c => c.t).map(c => [r => val(c, r), c.t])))); } catch { toast('The file was not saved', true); } }}>Export CSV<//>`}
    </div>`}
    ${pick && ids.length > 0 && html`<div class="bulk"><b>${ids.length} selected</b>${bulk(ids, () => setSel(new Set()))}</div>`}
    ${view.length ? html`<div class="scroll"><table class="stack"><thead><tr>${pick && html`<th class="ck"><input type="checkbox" aria-label="Select this page" checked=${all} onChange=${e => flip(view.map(r => r.id), e.target.checked)} /></th>`}${cols.map(c => html`<th class=${c.num ? 'num' : ''} aria-sort=${s?.[0] === c.k ? (s[1] > 0 ? 'ascending' : 'descending') : null}>${c.t && html`<button type="button" onClick=${() => setS([c.k, s?.[0] === c.k ? -s[1] : c.num ? -1 : 1])}>${c.t}</button>`}</th>`)}</tr></thead>
      <tbody>${view.map(r => html`<tr key=${r.id}>${pick && html`<td class="ck"><input type="checkbox" aria-label=${`Select ${r.id}`} checked=${sel.has(r.id)} onChange=${e => flip([r.id], e.target.checked)} /></td>`}${cols.map(c => { const v = c.r ? c.r(r) : r[c.k]; return html`<td class=${c.num ? 'num' : ''} data-l=${c.t || ''}>${c.link ? html`<a href=${c.link(r)}>${v}</a>` : v === '' || v == null ? '–' : v}</td>`; })}</tr>`)}</tbody></table></div>` : html`<p class="empty">${rows.length ? 'No rows match these filters.' : empty}</p>`}
    ${pages > 1 && html`<nav class="pager" aria-label="Pages"><button type="button" class="btn quiet" disabled=${p === 0} onClick=${() => setPage(p - 1)}>Previous</button><span>Page ${p + 1} of ${pages}</span><button type="button" class="btn quiet" disabled=${p >= pages - 1} onClick=${() => setPage(p + 1)}>Next</button></nav>`}
  </div>`;
}

// ---- forms ----
/** fields: {k, t, type: text|num|money|date|time|select|area|check|email|tel, opts, req, hint, if(values)} */
export function Fields({ fields, value, on, pre = 'f' }) {
  return html`<div class="fields">${fields.filter(f => !f.if || f.if(value)).map(f => {
    const id = `${pre}-${f.k}`, v = value[f.k] ?? '', set = x => on({ ...value, [f.k]: x }), base = { id, name: f.k, required: !!f.req, 'aria-describedby': f.hint ? id + '-h' : null };
    if (f.type === 'check') return html`<label class="check wide"><input type="checkbox" ...${base} checked=${!!v} onChange=${e => set(e.target.checked)} /><span>${f.t}</span></label>`;
    return html`<div class=${f.wide || f.type === 'area' ? 'wide' : ''}><label for=${id}>${f.t}${f.req ? '' : html` <i>optional</i>`}</label>
      ${f.type === 'select' ? html`<select ...${base} value=${v} onChange=${e => set(e.target.value)}><option value="">Choose</option>${(typeof f.opts === 'function' ? f.opts(value) : f.opts).map(o => { const [a, b] = Array.isArray(o) ? o : [o, o]; return html`<option value=${a} selected=${String(a) === String(v)}>${b}</option>`; })}</select>`
      : f.type === 'area' ? html`<textarea ...${base} rows="3" value=${v} onInput=${e => set(e.target.value)}></textarea>`
      : html`<input ...${base} type=${{ num: 'text', money: 'text' }[f.type] || f.type || 'text'} inputmode=${/num|money/.test(f.type) ? 'decimal' : null} min=${f.min} max=${f.max} autocomplete=${f.auto || 'off'} value=${v} onInput=${e => set(/num|money/.test(f.type) ? e.target.value.replace(/[^\d.-]/g, '') : e.target.value)} />`}
      ${(f.hint || (f.type === 'money' && +v >= 1e5)) && html`<small id=${id + '-h'}>${f.type === 'money' && +v >= 1e5 ? inrShort(+v) : f.hint}</small>`}</div>`; })}</div>`;
}
/** Opens a dialog with a form. submit(values) returns truthy to close. */
export const form = (title, fields, submit, { init = {}, cta = 'Save', note, danger } = {}) => dialog({ title, body: () => html`<${FormBody} ...${{ fields, submit, init, cta, note, danger }} />` });
function FormBody({ fields, submit, init, cta, note, danger }) { const [v, set] = useState({ ...Object.fromEntries(fields.filter(f => f.def != null).map(f => [f.k, f.def])), ...init }), [busy, setBusy] = useState(false); return html`<form onSubmit=${async e => { e.preventDefault(); setBusy(true); const ok = await submit(v); setBusy(false); if (ok) close(); }}>${note && html`<p class="note">${typeof note === 'function' ? note(v) : note}</p>`}<${Fields} fields=${fields} value=${v} on=${set} /><div class="foot"><button type="button" class="btn quiet" onClick=${close}>Cancel</button><button class="btn ${danger ? 'danger' : 'main'}" disabled=${busy}>${cta}</button></div></form>`; }
export const ask = (title, note, cta, go, danger) => form(title, [], go, { note, cta, danger });
export const importer = (title, sample, action) => dialog({ title, body: () => html`<${ImportBody} ...${{ sample, action }} />` });
function ImportBody({ sample, action }) {
  const [text, set] = useState(''), [res, setRes] = useState(null); const rows = useMemo(() => parseCsv(text), [text]);
  return html`<p class="note">Use a CSV with these column names. Rows with errors are skipped and listed; the rest are saved.</p><pre class="code">${sample}</pre><label class="btn quiet file">Choose a CSV file<input type="file" id="imp-file" accept=".csv,text/csv" onChange=${async e => e.target.files[0] && set(await e.target.files[0].text())} /></label><div class="fields"><div class="wide"><label for="imp-text">Or paste the rows</label><textarea id="imp-text" rows="5" value=${text} onInput=${e => set(e.target.value)}></textarea></div></div>
    ${res && html`<p class="note"><b>${plural(res.ok, 'row')} saved.</b> ${res.errors.length ? `${plural(res.errors.length, 'row')} skipped:` : ''}</p>${res.errors.slice(0, 8).map(e => html`<p class="err">Row ${e.row}: ${e.error}</p>`)}`}
    <div class="foot"><button type="button" class="btn quiet" onClick=${close}>${res ? 'Close' : 'Cancel'}</button><button type="button" class="btn quiet" onClick=${() => set(sample)}>Fill with the example</button><${Btn} kind="main" disabled=${!rows.length} on=${async () => { const r = await run(action, { rows }); if (r) { setRes(r); set(''); } }}>Import ${rows.length ? plural(rows.length, 'row') : ''}<//></div>`;
}
/** Paper-style document with a download. `body` is a trusted template, values go in as text. */
export const paper = (title, file, body) => { const ref = { current: null }; dialog({ title, wide: true, body: () => html`<div class="paper" ref=${ref}>${body}</div><div class="foot"><button type="button" class="btn quiet" onClick=${close}>Close</button><${Btn} kind="main" on=${async () => { try { toast(await saveFile(`${file}.html`, `<!DOCTYPE html><meta charset="utf-8"><title>${title.replace(/[<&]/g, '')}</title><style>body{font:14px/1.5 Georgia,serif;max-width:760px;margin:40px auto;padding:0 20px;color:#14161a}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border-bottom:1px solid #ccc;padding:5px 6px;text-align:left}.num{text-align:right}</style>${ref.current.innerHTML}`)); } catch { toast('The file was not saved', true); } }}>Download<//></div>` }); };

function Dialog() {
  const { dialog: d } = useBus(), ref = useRef(); useEffect(() => { const el = ref.current; if (!el) return; if (d && !el.open) { el.showModal(); (el.querySelector('.fields input, .fields select, .fields textarea') || el).focus?.(); } if (!d && el.open) el.close(); }, [d]);
  return html`<dialog ref=${ref} class=${d?.wide ? 'big' : ''} onClose=${() => bus.dialog && close()} onClick=${e => e.target === ref.current && close()}>${d && html`<div class="dlg"><header><h2>${d.title}</h2><button type="button" class="x" aria-label="Close" onClick=${close}>×</button></header>${d.body()}</div>`}</dialog>`;
}

// ---- charts: each has hover or focus values and a table view ----
const Chart = ({ title, note, table, children }) => { const [t, set] = useState(false); return html`<figure class="chart"><figcaption><b>${title}</b>${note && html`<span>${note}</span>`}<button type="button" onClick=${() => set(!t)}>${t ? 'Chart' : 'Table'}</button></figcaption>${t ? html`<div class="scroll"><table><thead><tr>${table[0].map((h, i) => html`<th class=${i ? 'num' : ''}>${h}</th>`)}</tr></thead><tbody>${table[1].map(r => html`<tr>${r.map((c, i) => html`<td class=${i ? 'num' : ''}>${c}</td>`)}</tr>`)}</tbody></table></div>` : children}</figure>`; };
/** Horizontal bars. rows: {key, value, tip, link}; ramp: ordered categories get darker steps. */
export function Bars({ title, note, rows, fmt = n => n.toLocaleString('en-IN'), ramp, unit = 'Value' }) {
  const max = Math.max(1, ...rows.map(r => r.value)); return html`<${Chart} title=${title} note=${note} table=${[['', unit], rows.map(r => [r.key, fmt(r.value)])]}>${rows.length ? html`<div class="bars">${rows.map((r, i) => { const inner = html`<span class="k">${r.key}</span><span class="t"><i style=${{ width: `calc((100% - 80px) * ${Math.max(r.value ? .008 : 0, r.value / max)})`, opacity: ramp ? .4 + .6 * (i + 1) / rows.length : 1 }}></i><em>${fmt(r.value)}</em></span>${r.tip && html`<span class="tip">${r.tip}</span>`}`; return r.link ? html`<a class="row" href=${r.link}>${inner}</a>` : html`<div class="row" tabindex="0">${inner}</div>`; })}</div>` : html`<p class="empty">No data yet.</p>`}<//>`;
}
/** Columns by month. series: [{k, t}], one or two; two series sit side by side. */
export function Cols({ title, note, rows, series, fmt = inrShort, label = r => fmtMonth(r.key + '-01') }) {
  const max = Math.max(1, ...rows.flatMap(r => series.map(s => r[s.k] || 0))), step = nice(max / 3), top = Math.ceil(max / step) * step, ticks = []; for (let t = top; t >= 0; t -= step) ticks.push(t);
  return html`<${Chart} title=${title} note=${note} table=${[['', ...series.map(s => s.t)], rows.map(r => [label(r), ...series.map(s => fmt(r[s.k] || 0))])]}>${series.length > 1 && html`<div class="legend">${series.map((s, i) => html`<span><i class="s${i + 1}"></i>${s.t}</span>`)}</div>`}<div class="cols"><div class="ax" aria-hidden="true">${ticks.map(t => html`<span>${fmt(t)}</span>`)}</div><div class="plot">${ticks.map((t, i) => html`<hr style=${{ top: `${i / (ticks.length - 1) * 100}%` }} />`)}${rows.map(r => html`<div class="c" tabindex="0" aria-label=${`${label(r)}: ${series.map(s => `${s.t} ${fmt(r[s.k] || 0)}`).join(', ')}`}>${series.map((s, i) => html`<i class="s${i + 1}" style=${{ height: `${(r[s.k] || 0) / top * 100}%` }}></i>`)}<span class="tip"><b>${label(r)}</b>${series.map(s => html`<br />${s.t}: ${fmt(r[s.k] || 0)}`)}</span></div>`)}</div><div class="lab" aria-hidden="true">${rows.map((r, i) => html`<span class=${rows.length > 6 && i % 2 ? 'alt' : ''}>${label(r).slice(0, 3)}</span>`)}</div></div><//>`;
}
const nice = n => { const p = 10 ** Math.floor(Math.log10(n)), f = n / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
/** Lines over time. series: [{k, t}] one or two on one axis. */
export function Line({ title, note, rows, series, fmt = inrShort, label = r => fmtMonth(r.key + '-01') }) {
  const box = useRef(), [w, setW] = useState(600), [hov, setH] = useState(null), H = 200, L = 58, B = 22; useEffect(() => { const ro = new ResizeObserver(() => box.current && setW(box.current.clientWidth)); if (box.current) ro.observe(box.current); return () => ro.disconnect(); }, []);
  const max = Math.max(1e-9, ...rows.flatMap(r => series.map(s => r[s.k]))), step = nice(max / 3), top = Math.ceil(max / step) * step, x = i => L + i * (w - L - 14) / Math.max(1, rows.length - 1), y = v => 8 + (H - B - 8) * (1 - v / top), ticks = []; for (let t = 0; t <= top + 1e-9; t += step) ticks.push(t); const every = Math.ceil(rows.length / Math.max(2, Math.floor(w / 80)));
  return html`<${Chart} title=${title} note=${note} table=${[['', ...series.map(s => s.t)], rows.map(r => [label(r), ...series.map(s => fmt(r[s.k]))])]}>${series.length > 1 && html`<div class="legend">${series.map((s, i) => html`<span><i class="s${i + 1}"></i>${s.t}</span>`)}</div>`}<div class="line" ref=${box} tabindex="0" aria-label=${title} onPointerMove=${e => { const b = box.current.getBoundingClientRect(); setH(Math.max(0, Math.min(rows.length - 1, Math.round((e.clientX - b.left - L) / ((w - L - 14) / Math.max(1, rows.length - 1)))))); }} onPointerLeave=${() => setH(null)} onKeyDown=${e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); setH(Math.max(0, Math.min(rows.length - 1, (hov ?? rows.length - 1) + d))); } }} onBlur=${() => setH(null)}>
    <svg width=${w} height=${H} aria-hidden="true">${ticks.map(t => html`<g><line x1=${L} x2=${w} y1=${y(t)} y2=${y(t)} class="grid" /><text x=${L - 8} y=${y(t) + 4} text-anchor="end">${fmt(t)}</text></g>`)}${rows.map((r, i) => i % every === 0 && html`<text x=${x(i)} y=${H - 4} text-anchor=${i ? 'middle' : 'start'}>${label(r)}</text>`)}${series.map((s, k) => html`<path d=${rows.map((r, i) => `${i ? 'L' : 'M'}${x(i)},${y(r[s.k])}`).join('')} class="ln s${k + 1}" />`)}${hov != null && html`<line x1=${x(hov)} x2=${x(hov)} y1="8" y2=${H - B} class="grid" />`}${series.map((s, k) => rows.length && html`<circle cx=${x(hov ?? rows.length - 1)} cy=${y(rows[hov ?? rows.length - 1][s.k])} r="4.5" class="dot s${k + 1}" />`)}</svg>
    ${hov != null && html`<span class="tip on" style=${{ left: `${Math.min(w - 150, Math.max(0, x(hov) - 60))}px` }}><b>${label(rows[hov])}</b>${series.map(s => html`<br />${s.t}: ${fmt(rows[hov][s.k])}`)}</span>`}</div><//>`;
}

// ---- page shell ----
export function mount(app, nav, views) { const el = document.getElementById('root'); setApp(app); render(html`<${Gate} key=${app} ...${{ app, nav, views }} />`, el); }
/** Chooses what a module address shows: its public page, its sign-in, or the module itself. */
function Gate({ app, nav, views }) {
  const [r, setR] = useState(route()), [, again] = useState(0); useEffect(() => { const f = () => { const n = route(); if (!SINGLE || n.app === app) setR(n); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, [app]);
  if (!r.view && app !== 'admin') return html`<${ModuleSite} app=${app} />`;
  if (!signedIn(app)) return html`<${SignIn} app=${app} onDone=${() => { if (r.view === 'login' || !r.view) location.hash = href(app, 'home').split('#')[1]; again(n => n + 1); }} />`;
  if (r.view === 'login') { location.replace(href(app, 'home')); return null; }
  return html`<${Shell} ...${{ app, nav, views }} />`;
}
function Shell({ app, nav, views }) {
  const b = useBus(), [r, setR] = useState(route()), me = useQuery('platform.me'), [name, sub] = MODS[app];
  useEffect(() => { const f = () => { const n = route(); if (!SINGLE || n.app === app) { setR(n); scrollTo(0, 0); if (bus.dialog) close(); } }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, [app]);
  useEffect(() => { document.title = `${name} | Vedicplatforms`; }, [app]);
  const view = views[r.view || 'home'] || views.home, M = me.data, allowed = m => LIVE && M && !(ACCESS[m] || []).concat('admin').includes(M.user.role) ? false : m === 'admin' ? ['admin'].includes(M?.user.role) : M?.tenant.modules.includes(m);
  return html`<div class="app" data-m=${app}>
    <aside><a class="brand" href=${href(app === 'admin' ? '' : app)}><${Mark} on="mono" size="26" /><span><b>${name}</b><small>${sub}</small></span></a><nav aria-label=${`${name} pages`}>${nav.map(([v, t, also]) => { const on = (r.view || 'home') === v || also === r.view; return html`<a href=${href(app, v)} aria-current=${on ? 'page' : null}>${t}</a>`; })}</nav></aside>
    <div class="main"><div class="top"><details class="menu" onClick=${e => { if (e.target.closest('a')) e.currentTarget.open = false; }}><summary><${Mark} size="18" /> Modules</summary><div>${Object.entries(MODS).filter(([m]) => allowed(m)).map(([m, [n, s]]) => html`<a href=${href(m, 'home')} aria-current=${m === app ? 'page' : null}><i style=${{ background: `var(--${m})` }}></i><b>${n}</b><small>${s}</small></a>`)}</div></details>
      <span class="ws">${M?.tenant.name}</span><span class="bd">${M && html`Business date <b>${fmtDate(M.tenant.businessDate)}</b>`}</span>
      ${M && (LIVE ? html`<details class="menu right"><summary>${M.user.name}</summary><div><p>${M.roleName}</p><button type="button" onClick=${() => form('Change password', [{ k: 'current', t: 'Current password', type: 'password', req: 1, auto: 'current-password', wide: 1 }, { k: 'next', t: 'New password', type: 'password', req: 1, auto: 'new-password', hint: 'At least 10 characters', wide: 1 }], async v => { try { await auth.password(v.current, v.next); toast('Password changed'); return true; } catch (e) { toast(e.message, true); } })}>Change password</button><button type="button" onClick=${auth.logout}>Sign out</button></div></details>`
      : html`<label class="who"><span>Working as</span><select id="who" value=${M.user.id} onChange=${e => { setUser(e.target.value); bus.v++; ping(); toast(`You are now ${e.target.selectedOptions[0].text}`); }}>${M.users.map(u => html`<option value=${u.id}>${u.name}, ${ROLE[u.role]}</option>`)}</select></label><${Btn} kind="quiet small" on=${() => { signOut(app); location.hash = href(app, 'login').split('#')[1]; }}>Sign out<//>`)}</div>
    ${!LIVE && html`<p class="demo">Sample data in a private sandbox. Your changes stay in this browser. <button type="button" onClick=${() => ask('Reset the sandbox?', 'This removes every change you made and restores the original sample data.', 'Reset sandbox', resetSandbox, true)}>Reset</button></p>`}
    <main>${me.error ? html`<p class="empty">${me.error}</p>` : !M ? html`<${Loading} q=${me} />` : !allowed(app) ? html`<${Head} title=${`${name} is not available to you`} sub="It is either switched off for this workspace or not part of your role." />` : html`<${view} key=${r.view + r.id} id=${r.id} me=${M} />`}</main></div>
    <${Dialog} />${b.toast && html`<div class="toast ${b.toast.bad ? 'bad' : ''}" role=${b.toast.bad ? 'alert' : 'status'}>${b.toast.text}<button type="button" aria-label="Dismiss" onClick=${() => { bus.toast = null; ping(); }}>×</button></div>`}</div>`;
}
const ACCESS = { crm: ['sales'], los: ['credit', 'credit_head', 'ops', 'ops_head'], lms: ['ops', 'ops_head'], collections: ['collector', 'coll_head'] };
const ROLE = { admin: 'administrator', sales: 'sales', credit: 'credit analyst', credit_head: 'credit head', ops: 'operations', ops_head: 'operations head', collector: 'collections', coll_head: 'collections head' };
