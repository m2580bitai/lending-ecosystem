import { writeFileSync, existsSync } from 'node:fs';
import { buildSeed } from '../core/seed.js';
const target = new URL('../web/seed.json', import.meta.url); if (process.argv.includes('--if-missing') && existsSync(target)) process.exit(0);
console.time('seed'); const { rows } = await buildSeed({ log: d => process.stdout.write(d.slice(0, 7) + ' ') }); console.log(); console.timeEnd('seed');
const text = '[\n' + rows.map(r => JSON.stringify([r.tenant, r.mod, r.coll, r.id, r.data])).join(',\n') + '\n]\n';
writeFileSync(target, text);
const n = {}; for (const r of rows) n[`${r.mod}.${r.coll}`] = (n[`${r.mod}.${r.coll}`] || 0) + 1; console.log(n, (text.length / 1e6).toFixed(2) + ' MB');
