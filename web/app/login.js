import { html, render, useState, Mark, Fields, href } from './kit.js';
import { auth } from './client.js';
function Login() {
  const [v, set] = useState({}), [err, setErr] = useState(''), [change, setC] = useState(false), [busy, setB] = useState(false);
  const go = async e => { e.preventDefault(); setB(true); setErr(''); try { if (!change) { if ((await auth.login(v.email, v.password)).mustChange) setC(true); else location.href = '../suite/'; } else { await auth.password(v.password, v.next); location.href = '../suite/'; } } catch (x) { setErr(x.message); } setB(false); };
  return html`<div class="app" data-m="los" style="display:block"><div class="solo" style="max-width:420px"><a class="brand2" href=${href('')}><${Mark} />Vedicplatforms</a><h1>${change ? 'Choose your password' : 'Sign in'}</h1><p class="note" style="margin-top:10px">${change ? 'Replace the temporary password you were given.' : 'Use the email your administrator registered.'}</p><form onSubmit=${go}><${Fields} fields=${change ? [{ k: 'next', t: 'New password', type: 'password', req: 1, auto: 'new-password', hint: 'At least 10 characters', wide: 1 }] : [{ k: 'email', t: 'Email', type: 'email', req: 1, auto: 'username', wide: 1 }, { k: 'password', t: 'Password', type: 'password', req: 1, auto: 'current-password', wide: 1 }]} value=${v} on=${set} pre="login" />${err && html`<p class="err" role="alert">${err}</p>`}<div class="foot"><button class="btn main" disabled=${busy}>${change ? 'Save and continue' : 'Sign in'}</button></div></form></div></div>`;
}
document.getElementById('root').replaceChildren();
render(html`<${Login} />`, document.getElementById('root'));
