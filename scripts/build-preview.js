// Builds the static site: dist/site has one page per module (for GitHub Pages or any host), dist/preview is the single-page version.
import { cpSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname, out = root + 'dist/';
for (const kind of ['site', 'preview']) {
  const d = out + kind; rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); cpSync(root + 'web', d, { recursive: true });
  for (const x of ['login', 'suite', 'app/login.js', 'app/suite.js']) rmSync(`${d}/${x}`, { recursive: true, force: true }); cpSync(root + 'core', d + '/core', { recursive: true });
  if (kind === 'preview') { for (const m of ['crm', 'los', 'lms', 'collections', 'admin', 'apply']) rmSync(`${d}/${m}`, { recursive: true }); writeFileSync(d + '/index.html', readFileSync(d + '/index.html', 'utf8').replace('<html ', '<html data-single="1" ')); }
  else writeFileSync(d + '/.nojekyll', '');
}
console.log('Built dist/site and dist/preview');
