// After sign-in: goes straight to the module when a role has one, otherwise shows the choice.
import { html, render, useQuery, Mark, Loading, MODS, href, fmtDate } from './kit.js';
const HOME = { sales: ['crm'], credit: ['los'], credit_head: ['los'], ops: ['lms', 'los'], ops_head: ['lms', 'los'], collector: ['collections'], coll_head: ['collections'] };
function Suite() {
  const q = useQuery('platform.me'), d = q.data; if (!d) return html`<div class="app" style="display:block"><div class="solo"><${Loading} q=${q} /></div></div>`; const mine = (HOME[d.user.role] || Object.keys(MODS)).filter(m => m === 'admin' || d.tenant.modules.includes(m)); if (mine.length === 1) { location.replace(href(mine[0], 'home')); return null; }
  return html`<div class="app" data-m="los" style="display:block"><div class="solo"><span class="brand2"><${Mark} />${d.tenant.name}</span><h1>Where to, ${d.user.name.split(' ')[0]}?</h1><p class="note" style="margin-top:10px">Business date ${fmtDate(d.tenant.businessDate)}</p><ul class="todo">${mine.map(m => html`<li><i style=${{ width: '18px', height: '18px', background: `var(--${m})` }}></i><div><b>${MODS[m][0]}</b><small>${MODS[m][1]}</small></div><a class="btn main" href=${href(m, 'home')}>Open</a></li>`)}</ul></div></div>`;
}
document.getElementById('root').replaceChildren();
render(html`<${Suite} />`, document.getElementById('root'));
